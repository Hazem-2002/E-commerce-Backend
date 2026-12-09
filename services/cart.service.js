const CartModel = require("../models/cart.model");
const CartItemModel = require("../models/cartItem.model");
const ProductModel = require("../models/product.model");
const CouponModel = require("../models/coupon.model");
const WishListModel = require("../models/wishlist.model");
const WishlistItemModel = require("../models/wishlistItem.model");

const ApiFeatures = require("../utils/apiFeatures");
const ApiError = require("../utils/apiError");

const roundPrice = (price) => Number(price.toFixed(2));

const addToCartService = async ({
  userId,
  productId,
  variants = [],
  quantity = 1,
}) => {
  const product = await ProductModel.findById(productId);

  if (!product) {
    throw new ApiError(
      404,
      "Product not found. Please provide a valid product ID.",
    );
  }

  let cart = null;
  let cartItem = null;

  const session = await CartModel.startSession();

  try {
    await session.withTransaction(async () => {
      cart = await CartModel.findOne({ user: userId })
        .select("-user -__v")
        .session(session);

      if (!cart) {
        cart = new CartModel({
          user: userId,
          quantity: 0,
          totalPrice: 0,
          totalDiscount: 0,
          totalPriceAfterDiscount: 0,
          taxPrice: 0,
          shippingPrice: 0,
          coupon: null,
          finalPrice: 0,
        });

        await cart.save({ session });
      }

      cartItem = await CartItemModel.findOne({
        cart: cart._id,
        product: productId,
      }).session(session);

      if (!cartItem) {
        cartItem = new CartItemModel({
          cart: cart._id,
          product: productId,
          quantity: 0,
          totalItemPrice: 0,
          totalItemPriceAfterDiscount: 0,
          totalItemDiscount: 0,
          variants: [],
        });
      }

      const {
        totalQuantity,
        total_price,
        total_price_after_discount,
        total_discount,
      } = addProductVariantsToCart(cartItem, product, variants, quantity);

      cartItem.quantity += totalQuantity;
      cartItem.totalItemPrice += total_price;
      cartItem.totalItemPriceAfterDiscount += total_price_after_discount;
      cartItem.totalItemDiscount += total_discount;

      await cartItem.save({ session });

      calcCartPriceAndQuantity(
        cart,
        totalQuantity,
        total_price,
        total_price_after_discount,
        total_discount,
      );

      await cart.save({ session });
    });
  } finally {
    await session.endSession();
  }

  await cartItem.populate({
    path: "product",
    select:
      "_id name price priceAfterDiscount sku productCover stock createdAt variants",
  });

  return { cartItem, cart };
};

let cartQueue = Promise.resolve();

const queueAddWishlistToCart = (request) => {
  cartQueue = cartQueue.catch(() => {}).then(() => request);

  return cartQueue;
};

const addWishlistItemsToCartService = async (userId) => {
  const [wishlist, cart] = await Promise.all([
    WishListModel.findOne({ user: userId }),
    CartModel.findOne({ user: userId }).select("-user -__v"),
  ]);

  if (!wishlist) {
    return {
      addedItems: [],
      failedItems: [],
      cart,
    };
  }

  const [wishlistItems, cartProducts] = await Promise.all([
    WishlistItemModel.find({
      wishlist: wishlist._id,
    })
      .sort({ createdAt: 1, _id: 1 })
      .select("product")
      .lean(),

    CartItemModel.find({
      cart: cart?._id,
    })
      .select("product quantity variants")
      .lean(),
  ]);

  const productIds = wishlistItems.map((item) => item.product);

  if (!productIds.length) {
    return {
      addedItems: [],
      failedItems: [],
      cart,
    };
  }

  const productsData = await ProductModel.find({
    _id: { $in: productIds },
  });

  const productsMap = new Map(
    productsData.map((product) => [product._id.toString(), product]),
  );

  const products = productIds
    .map((productId) => productsMap.get(productId.toString()))
    .filter(Boolean);

  const results = await Promise.allSettled(
    products.map(async (product) => {
      const isProductInCart = cartProducts.findIndex(
        (cartItem) => cartItem.product.toString() === product._id.toString(),
      );

      const hasVariants = product.variants?.length > 0;

      let variant = null;

      if (hasVariants) {
        const cartItemVariants =
          isProductInCart === -1
            ? []
            : cartProducts[isProductInCart].variants || [];

        const availableVariants = product.variants
          .map((item) => {
            const cartQuantity =
              cartItemVariants.find(
                (cartVariant) =>
                  cartVariant.variantId.toString() === item._id.toString(),
              )?.quantity || 0;

            return {
              ...item.toObject(),
              availableQuantity: item.quantity - cartQuantity,
            };
          })
          .filter((item) => item.availableQuantity > 0);

        variant = availableVariants.length
          ? availableVariants.reduce((max, current) =>
              current.availableQuantity > max.availableQuantity ? current : max,
            )
          : null;

        if (!variant) {
          throw new Error("No available variants in stock");
        }
      }

      return queueAddWishlistToCart(
        addToCartService({
          userId,
          productId: product._id,
          variants: variant
            ? [
                {
                  variantId: variant._id.toString(),
                  quantity: 1,
                },
              ]
            : [],
          quantity: 1,
        }),
      );
    }),
  );

  const addedItems = [];
  const failedItems = [];

  results.forEach((result, index) => {
    if (result.status === "fulfilled") {
      addedItems.push(result.value.cartItem);
    } else {
      failedItems.push({
        productId: products[index]._id,
        name: products[index].name,
        message: result.reason?.message || "Failed to add product",
      });
    }
  });

  const updatedCart = await CartModel.findOne({ user: userId })
    .select("-user -__v")
    .lean();

  return {
    addedItems,
    failedItems,
    cart: updatedCart,
  };
};

const getCartItemsService = async (query, userId) => {
  const myCart = await CartModel.findOne({ user: userId });

  if (!myCart) {
    throw new ApiError(404, "Cart not found for the user.");
  }

  await recalculateCart(myCart);

  const apiFeatures = new ApiFeatures(CartItemModel.find(), query);

  apiFeatures
    .filter({ cart: myCart._id })
    .search()
    .paginate(await CartItemModel.countDocuments(apiFeatures.filters))
    .sort()
    .limitFields()
    .populate([
      {
        path: "product",
        select:
          "_id name price priceAfterDiscount sku productCover stock createdAt variants",
      },
    ]);

  const { totalResults, totalPages } = apiFeatures.paginatedResults;

  // Check if the requested page number is valid
  if (apiFeatures.page > totalPages && totalResults > 0) {
    throw new ApiError(
      400,
      "Invalid page number. The requested page exceeds the total number of pages.",
    );
  }

  const cartItems = await apiFeatures.query;

  const cart = (
    await myCart.populate({ path: "user", select: "name email" })
  ).toObject();

  cart.cartItems = cartItems;

  delete cart.__v;

  return { cart, paginatedResults: apiFeatures.paginatedResults };
};

const updateCartItemService = async (
  userId,
  productId,
  variantId,
  quantity,
) => {
  const product = await ProductModel.findById(productId);

  if (!product) {
    throw new ApiError(
      404,
      "Product not found. Please provide a valid product ID.",
    );
  }

  let cartItem = null;
  let cart = null;

  const session = await CartModel.startSession();

  try {
    await session.withTransaction(async () => {
      cart = await CartModel.findOne({ user: userId })
        .select("-user -__v")
        .session(session);

      if (!cart) {
        throw new ApiError(404, "Cart not found for the user.");
      }

      cartItem = await CartItemModel.findOne({
        cart: cart._id,
        product: productId,
      }).session(session);

      if (!cartItem) {
        throw new ApiError(
          404,
          "Cart item not found for the specified product in the user's cart.",
        );
      }

      const {
        totalQuantity,
        total_price,
        total_price_after_discount,
        total_discount,
      } = updateProductVariantsInCart(cartItem, product, variantId, quantity);

      cartItem.quantity += totalQuantity;
      cartItem.totalItemPrice += total_price;
      cartItem.totalItemPriceAfterDiscount += total_price_after_discount;
      cartItem.totalItemDiscount += total_discount;

      if (cartItem.quantity <= 0) {
        await CartItemModel.deleteOne({ _id: cartItem._id }).session(session);
      } else {
        await cartItem.save({ session });
      }

      calcCartPriceAndQuantity(
        cart,
        totalQuantity,
        total_price,
        total_price_after_discount,
        total_discount,
      );

      await cart.save({ session });
    });
  } finally {
    await session.endSession();
  }

  if (cartItem.quantity > 0) {
    await cartItem.populate({
      path: "product",
      select:
        "_id name price priceAfterDiscount sku productCover stock createdAt variants",
    });

    return { cartItem, cart };
  }
  return null;
};

const removeFromCartService = async (userId, productId, variantId) => {
  const product = await ProductModel.findById(productId);

  if (!product) {
    throw new ApiError(
      404,
      "Product not found. Please provide a valid product ID.",
    );
  }

  const session = await CartModel.startSession();

  let cart = null;
  let cartItem = null;

  try {
    await session.withTransaction(async () => {
      cart = await CartModel.findOne({ user: userId })
        .select("-user -__v")
        .session(session);

      if (!cart) {
        throw new ApiError(404, "Cart not found for the user.");
      }

      cartItem = await CartItemModel.findOne({
        cart: cart._id,
        product: productId,
      }).session(session);

      if (!cartItem) {
        throw new ApiError(
          404,
          "Cart item not found for the specified product in the user's cart.",
        );
      }

      const {
        totalQuantity,
        total_price,
        total_price_after_discount,
        total_discount,
      } = removeProductVariantsFromCart(cartItem, product, variantId);

      cartItem.quantity -= totalQuantity;
      cartItem.totalItemPrice -= total_price;
      cartItem.totalItemPriceAfterDiscount -= total_price_after_discount;
      cartItem.totalItemDiscount -= total_discount;

      if (cartItem.quantity <= 0) {
        await CartItemModel.deleteOne({ _id: cartItem._id }).session(session);
        cartItem = null;
      } else {
        await cartItem.save({ session });
      }

      calcCartPriceAndQuantity(
        cart,
        -totalQuantity,
        -total_price,
        -total_price_after_discount,
        -total_discount,
      );

      await cart.save({ session });
    });
  } finally {
    await session.endSession();
  }

  if (cartItem) {
    await cartItem.populate({
      path: "product",
      select:
        "_id name price priceAfterDiscount sku productCover stock createdAt variants",
    });
  }

  return { cartItem, cart };
};

const clearCartService = async (userId, session = null) => {
  const cartQuery = CartModel.findOne({ user: userId }).select("-user -__v");

  if (session) {
    cartQuery.session(session);
  }

  const cart = await cartQuery;

  if (!cart) {
    throw new ApiError(404, "Cart not found for the user.");
  }

  const cartItemsQuery = CartItemModel.deleteMany({ cart: cart._id });

  if (session) {
    cartItemsQuery.session(session);
  }

  await cartItemsQuery;

  cart.quantity = 0;
  cart.totalPrice = 0;
  cart.totalPriceAfterDiscount = 0;
  cart.totalDiscount = 0;
  cart.taxPrice = 0;
  cart.shippingPrice = 0;
  cart.finalPrice = 0;
  cart.taxRate = 0;
  cart.coupon = null;

  await cart.save(session ? { session } : undefined);

  return cart;
};

const applyCouponToCartService = async (userId, code) => {
  const coupon = await CouponModel.findOne({ code });

  if (!coupon) {
    throw new ApiError(404, "Coupon not found. Please provide a valid coupon.");
  }

  if (coupon.expiresAt < new Date()) {
    throw new ApiError(
      400,
      "Coupon has expired. Please provide a valid coupon.",
    );
  }

  const cart = await CartModel.findOne({ user: userId });

  if (!cart) {
    throw new ApiError(404, "Cart not found for the user.");
  }

  if (cart.coupon && cart.coupon.couponId) {
    throw new ApiError(
      400,
      "A coupon has already been applied to the cart. Please remove the existing coupon before applying a new one.",
    );
  }

  const priceAfterDiscount = cart.totalPriceAfterDiscount ?? cart.totalPrice;

  cart.coupon = {
    couponId: coupon._id,
    code: coupon.code,
    discount: coupon.discount,
    expiresAt: coupon.expiresAt,
  };

  const discountAmount = roundPrice(
    (priceAfterDiscount * coupon.discount) / 100,
  );

  const totalPriceAfterDiscount = roundPrice(
    priceAfterDiscount - discountAmount,
  );

  const totalDiscount = roundPrice(cart.totalDiscount + discountAmount);

  const taxRate = parseFloat(process.env.TAX_RATE) || 0.14;
  const shippingPrice = parseFloat(process.env.SHIPPING_COST) || 70;

  const taxPrice = roundPrice(taxRate * totalPriceAfterDiscount);

  const updatedShippingPrice = roundPrice(shippingPrice);

  const finalPrice = roundPrice(
    totalPriceAfterDiscount + taxPrice + updatedShippingPrice,
  );

  cart.totalPriceAfterDiscount = totalPriceAfterDiscount;
  cart.totalDiscount = totalDiscount;
  cart.taxPrice = taxPrice;
  cart.shippingPrice = updatedShippingPrice;
  cart.finalPrice = finalPrice;
  cart.taxRate = taxRate;

  await cart.save();

  const { user, __v, ...cartData } = cart.toObject();

  return cartData;
};

const removeCouponFromCartService = async (userId) => {
  const cart = await CartModel.findOne({ user: userId });

  if (!cart) throw new ApiError(404, "Cart not found");

  if (!cart.coupon || !cart.coupon.couponId || !cart.coupon.discount)
    throw new ApiError(400, "No coupon applied to this cart");

  const priceAfterDiscount = await CartItemModel.aggregate([
    {
      $match: { cart: cart._id },
    },
    {
      $group: {
        _id: null,
        totalPriceAfterDiscount: {
          $sum: "$totalItemPriceAfterDiscount",
        },
      },
    },
  ]);

  if (!priceAfterDiscount || priceAfterDiscount.length === 0)
    throw new ApiError(400, "Cart is empty. Cannot apply coupon.");

  const discountAmount =
    (priceAfterDiscount[0].totalPriceAfterDiscount * cart.coupon.discount) /
    100;

  const totalPriceAfterDiscount = cart.totalPriceAfterDiscount + discountAmount;

  const totalDiscount = cart.totalDiscount - discountAmount;

  const taxRate = parseFloat(process.env.TAX_RATE) || 0.14;
  const shippingPrice = parseFloat(process.env.SHIPPING_COST) || 70;

  const taxPrice = +(taxRate * totalPriceAfterDiscount);
  const updatedShippingPrice = +shippingPrice;

  const finalPrice = +(
    totalPriceAfterDiscount +
    taxPrice +
    updatedShippingPrice
  );

  cart.totalPriceAfterDiscount = totalPriceAfterDiscount;
  cart.totalDiscount = totalDiscount;
  cart.taxPrice = taxPrice;
  cart.taxRate = taxRate;
  cart.shippingPrice = updatedShippingPrice;
  cart.finalPrice = finalPrice;
  cart.coupon = null;

  await cart.save();

  const { user, __v, ...cartData } = cart.toObject();

  return cartData;
};

const addProductVariantsToCart = (
  cartItem,
  product,
  variants = [],
  quantity = 1,
) => {
  if (variants.length === 0 && product.variants.length > 0) {
    if (product.variants.length === 1) {
      variants.push(product.variants[0]);
    } else {
      throw new ApiError(
        400,
        `Product '${product.name}' has multiple variants. Please select a variant.`,
      );
    }
  } else if (variants.length > 0 && product.variants.length === 0) {
    throw new ApiError(
      400,
      `Product '${product.name}' does not have any variants. Please do not select any variants.`,
    );
  }

  let totalQuantity = 0;
  let total_price = 0;
  let total_price_after_discount = 0;

  if (product.variants.length > 0) {
    variants.forEach((selectedVariant) => {
      const productVariant = product.variants.find((pv) => {
        return pv._id.toString() === selectedVariant.variantId;
      });

      if (!productVariant) {
        throw new ApiError(
          400,
          `Product '${product.name}' does not have a variant with ID '${selectedVariant.variantId}'`,
        );
      }

      const existingVariant = cartItem.variants.find(
        (variant) => variant.variantId.toString() === selectedVariant.variantId,
      );

      if (
        (existingVariant &&
          existingVariant.quantity + (selectedVariant.quantity || quantity) >
            productVariant.quantity) ||
        (!existingVariant &&
          (selectedVariant.quantity || quantity) > productVariant.quantity)
      ) {
        if (productVariant.color?.color && productVariant.size) {
          throw new ApiError(
            400,
            `Not enough stock for product '${product.name}' with color '${productVariant.color.color}' and size '${productVariant.size}'. Available Stock: ${productVariant.quantity}`,
          );
        } else if (productVariant.color?.color && !productVariant.size) {
          throw new ApiError(
            400,
            `Not enough stock for product '${product.name}' with color '${productVariant.color.color}'. Available Stock: ${productVariant.quantity}`,
          );
        } else if (!productVariant.color?.color && productVariant.size) {
          throw new ApiError(
            400,
            `Not enough stock for product '${product.name}' with size '${productVariant.size}'. Available Stock: ${productVariant.quantity}`,
          );
        } else {
          throw new ApiError(
            400,
            `Not enough stock for product '${product.name}'. Available Stock: ${productVariant.quantity}`,
          );
        }
      }

      if (existingVariant) {
        existingVariant.quantity += selectedVariant.quantity || quantity;
      } else {
        cartItem.variants.push({
          ...productVariant.toObject(),
          variantId: selectedVariant.variantId,
          quantity: selectedVariant.quantity || quantity,
        });
      }

      totalQuantity += selectedVariant.quantity || quantity;

      total_price +=
        (selectedVariant.quantity || quantity) *
        (productVariant.price || product.price);

      total_price_after_discount +=
        (selectedVariant.quantity || quantity) *
        (productVariant.priceAfterDiscount || product.priceAfterDiscount);
    });
  } else {
    if (cartItem.quantity + quantity > product.quantity) {
      throw new ApiError(
        400,
        `Not enough stock for product '${product.name}'. Available Stock: ${product.quantity}`,
      );
    }

    totalQuantity += quantity;
    total_price += quantity * product.price;
    total_price_after_discount += quantity * product.priceAfterDiscount;
  }

  return {
    totalQuantity,
    total_price,
    total_price_after_discount,
    total_discount: total_price - total_price_after_discount,
  };
};

const updateProductVariantsInCart = (
  cartItem,
  product,
  variantId,
  quantity,
) => {
  if (
    product.variants.length > 1 &&
    cartItem.variants.length > 1 &&
    !variantId
  ) {
    throw new ApiError(
      400,
      `Specify the variants you want to update for product '${product.name}' as it has multiple variants in the cart.`,
    );
  } else if (
    product.variants.length > 1 &&
    cartItem.variants.length === 1 &&
    !variantId
  ) {
    variantId = cartItem.variants[0].variantId.toString();
  } else if (
    product.variants.length === 1 &&
    cartItem.variants.length === 1 &&
    !variantId
  ) {
    variantId = cartItem.variants[0].variantId.toString();
  } else if (product.variants.length > 0 && cartItem.variants.length === 0) {
    throw new ApiError(
      400,
      `cartItem does not have any variants for product '${product.name}'.`,
    );
  }

  if (!quantity && quantity !== 0) {
    throw new ApiError(
      400,
      `Please provide a valid quantity for product '${product.name}'.`,
    );
  } else if (quantity < 0) {
    throw new ApiError(400, `Quantity cannot be negative.`);
  }

  let totalQuantity = 0;
  let total_price = 0;
  let total_price_after_discount = 0;

  if (product.variants.length > 0) {
    const productVariant = product.variants.find((pv) => {
      return pv._id.toString() === variantId;
    });

    if (!productVariant) {
      throw new ApiError(
        400,
        `Product '${product.name}' does not have a variant with ID '${variantId}'`,
      );
    }

    const existingVariant = cartItem.variants.find(
      (variant) => variant.variantId.toString() === variantId,
    );

    if (!existingVariant) {
      throw new ApiError(
        400,
        `Product '${product.name}'${getVariantDescription(productVariant)} is not in the cart.`,
      );
    }

    if (quantity > productVariant.quantity) {
      throw new ApiError(
        400,
        `Not enough stock for product '${product.name}'${getVariantDescription(
          productVariant,
        )}. Available Stock: ${productVariant.quantity}`,
      );
    }

    if (quantity === 0) {
      cartItem.variants = cartItem.variants.filter((variant) => {
        const shouldRemove = variant.variantId.toString() === variantId;

        if (shouldRemove) {
          totalQuantity = -variant.quantity;
          total_price = -(variant.price || product.price) * variant.quantity;
          total_price_after_discount =
            -(variant.priceAfterDiscount || product.priceAfterDiscount) *
            variant.quantity;
        }

        return !shouldRemove;
      });
    } else {
      const diff = quantity - existingVariant.quantity;

      existingVariant.quantity = quantity;

      totalQuantity = diff;
      total_price = diff * (productVariant.price || product.price);
      total_price_after_discount =
        diff *
        (productVariant.priceAfterDiscount || product.priceAfterDiscount);
    }
  } else {
    if (quantity > product.quantity) {
      throw new ApiError(
        400,
        `Not enough stock for product '${product.name}'. Available Stock: ${product.quantity}`,
      );
    } else {
      const diff = quantity - cartItem.quantity;

      totalQuantity = diff;
      total_price = diff * product.price;
      total_price_after_discount = diff * product.priceAfterDiscount;
    }
  }

  return {
    totalQuantity,
    total_price,
    total_price_after_discount,
    total_discount: total_price - total_price_after_discount,
  };
};

const removeProductVariantsFromCart = (cartItem, product, variantId) => {
  if (
    product.variants.length > 1 &&
    cartItem.variants.length > 1 &&
    !variantId
  ) {
    throw new ApiError(
      400,
      `Specify the variants you want to remove for product '${product.name}' as it has multiple variants in the cart.`,
    );
  } else if (product.variants.length > 1 && cartItem.variants.length === 0) {
    throw new ApiError(
      400,
      `Product '${product.name}' has multiple variants, but no one in the cart.`,
    );
  } else if (product.variants.length === 0 && variantId) {
    throw new ApiError(
      400,
      `Product '${product.name}' does not have any variants. Please do not specify a variant to remove.`,
    );
  } else if (
    product.variants.length > 1 &&
    cartItem.variants.length === 1 &&
    !variantId
  ) {
    variantId = cartItem.variants[0].variantId.toString();
  } else if (
    product.variants.length === 1 &&
    cartItem.variants.length === 1 &&
    !variantId
  ) {
    variantId = cartItem.variants[0].variantId.toString();
  }

  let totalQuantity = 0;
  let total_price = 0;
  let total_price_after_discount = 0;

  if (product.variants.length > 0) {
    const productVariant = product.variants.find((pv) => {
      return pv._id.toString() === variantId;
    });

    if (!productVariant) {
      throw new ApiError(
        400,
        `Product '${product.name}' does not have a variant with ID '${variantId}'`,
      );
    }

    const existingVariant = cartItem.variants.find(
      (variant) => variant.variantId.toString() === variantId,
    );

    if (!existingVariant) {
      throw new ApiError(
        400,
        `Product '${product.name}'${getVariantDescription(productVariant)} is not in the cart.`,
      );
    }

    cartItem.variants = cartItem.variants.filter((cartVariant) => {
      const shouldRemove = variantId === cartVariant.variantId.toString();

      if (shouldRemove) {
        totalQuantity = cartVariant.quantity;
        total_price =
          (cartVariant.price || product.price) * cartVariant.quantity;
        total_price_after_discount =
          (cartVariant.priceAfterDiscount ||
            cartVariant.price ||
            product.priceAfterDiscount ||
            product.price) * cartVariant.quantity;
      }

      return !shouldRemove;
    });
  } else {
    totalQuantity = cartItem.quantity;
    total_price = cartItem.totalItemPrice;
    total_price_after_discount =
      cartItem.totalItemPriceAfterDiscount || cartItem.totalItemPrice;
  }

  return {
    totalQuantity,
    total_price,
    total_price_after_discount,
    total_discount: total_price - total_price_after_discount,
  };
};

const getVariantDescription = (productVariant) => {
  const attributes = [];

  if (productVariant.color?.color) {
    attributes.push(`color '${productVariant.color.color}'`);
  }

  if (productVariant.size) {
    attributes.push(`size '${productVariant.size}'`);
  }

  return attributes.length ? ` with ${attributes.join(" and ")}` : "";
};

const calcCartPriceAndQuantity = (
  cart,
  totalQuantity,
  total_price,
  total_price_after_discount,
  total_discount,
) => {
  const couponDiscount = cart.coupon?.discount
    ? roundPrice(
        ((total_price_after_discount || total_price) * cart.coupon.discount) /
          100,
      )
    : 0;

  const taxRate = parseFloat(process.env.TAX_RATE) || 0.14;
  const shippingPrice = parseFloat(process.env.SHIPPING_COST) || 70;

  const quantity = cart.quantity + totalQuantity;

  const totalPrice = roundPrice(cart.totalPrice + total_price);

  const totalPriceAfterDiscount = roundPrice(
    cart.totalPriceAfterDiscount + total_price_after_discount - couponDiscount,
  );

  const totalDiscount = roundPrice(
    cart.totalDiscount + total_discount + couponDiscount,
  );

  const taxPrice = roundPrice(taxRate * totalPriceAfterDiscount);

  const updatedShippingPrice = roundPrice(shippingPrice);

  const finalPrice = roundPrice(
    totalPriceAfterDiscount + taxPrice + updatedShippingPrice,
  );

  cart.quantity = quantity;
  cart.totalPrice = totalPrice;
  cart.totalPriceAfterDiscount = totalPriceAfterDiscount;
  cart.totalDiscount = totalDiscount;
  cart.taxPrice = taxPrice;
  cart.taxRate = taxRate;
  cart.shippingPrice = updatedShippingPrice;
  cart.finalPrice = finalPrice;
};

const recalculateCart = async (cart) => {
  const cartItems = await CartItemModel.find({ cart: cart._id });

  let totalQuantity = 0;
  let totalPrice = 0;
  let totalPriceAfterDiscount = 0;
  let totalDiscount = 0;

  for (const cartItem of cartItems) {
    const product = await ProductModel.findById(cartItem.product);

    if (!product) {
      await CartItemModel.findByIdAndDelete(cartItem._id);
      continue;
    }

    let itemQuantity = 0;
    let itemPrice = 0;
    let itemPriceAfterDiscount = 0;
    let itemDiscount = 0;

    if (cartItem.variants.length > 0) {
      const validVariants = [];

      for (const variant of cartItem.variants) {
        const productVariant = product.variants.find(
          (pv) => pv._id.toString() === variant.variantId.toString(),
        );

        if (!productVariant) {
          continue;
        }

        if (variant.quantity > productVariant.quantity) {
          variant.quantity = productVariant.quantity;
        }

        variant.price = productVariant.price ?? product.price;

        variant.priceAfterDiscount =
          productVariant.priceAfterDiscount ?? product.priceAfterDiscount;

        if (productVariant.size) {
          variant.size = productVariant.size;
        } else {
          delete variant.size;
        }

        if (productVariant.color && productVariant.color?.color) {
          variant.color = {
            ...variant.color,
            ...productVariant.color,
          };
        } else {
          delete variant.color;
        }

        validVariants.push(variant);

        itemQuantity += variant.quantity;

        itemPrice += variant.quantity * variant.price;

        itemPriceAfterDiscount += variant.quantity * variant.priceAfterDiscount;

        itemDiscount +=
          variant.quantity * (variant.price - variant.priceAfterDiscount);
      }

      cartItem.variants = validVariants;

      if (cartItem.variants.length === 0) {
        await CartItemModel.findByIdAndDelete(cartItem._id);
        continue;
      }
    } else {
      if (cartItem.quantity > product.quantity) {
        cartItem.quantity = product.quantity;
      }

      if (cartItem.quantity <= 0) {
        await CartItemModel.findByIdAndDelete(cartItem._id);
        continue;
      }

      itemQuantity = cartItem.quantity;

      itemPrice = cartItem.quantity * product.price;

      itemPriceAfterDiscount = cartItem.quantity * product.priceAfterDiscount;

      itemDiscount =
        cartItem.quantity * (product.price - product.priceAfterDiscount);
    }

    // Update CartItem
    cartItem.quantity = itemQuantity;
    cartItem.totalItemPrice = itemPrice;
    cartItem.totalItemPriceAfterDiscount = itemPriceAfterDiscount;
    cartItem.totalItemDiscount = itemDiscount;

    await cartItem.save();

    totalQuantity += itemQuantity;
    totalPrice += itemPrice;
    totalPriceAfterDiscount += itemPriceAfterDiscount;
    totalDiscount += itemDiscount;
  }

  // Update Cart
  cart.quantity = totalQuantity;
  cart.totalPrice = totalPrice;
  cart.totalPriceAfterDiscount = totalPriceAfterDiscount;
  cart.totalDiscount = totalDiscount;

  // Apply Cart Coupon
  if (cart.coupon && cart.coupon?.discount) {
    const couponDiscount =
      (cart.totalPriceAfterDiscount * cart.coupon.discount) / 100;

    cart.totalPriceAfterDiscount -= couponDiscount;

    cart.totalDiscount += couponDiscount;
  }

  await cart.save();
};

module.exports = {
  addToCartService,
  addWishlistItemsToCartService,
  getCartItemsService,
  updateCartItemService,
  removeFromCartService,
  clearCartService,
  applyCouponToCartService,
  removeCouponFromCartService,
};
