const mongoose = require("mongoose");
const ApiError = require("../utils/apiError");
const ApiFeatures = require("../utils/apiFeatures");

const sendEmail = require("../services/sendEmail.service");
const cashOnDeliveryTemplate = require("../templates/emails/cashOnDeliveryTemplate");

const OrderModel = require("../models/order.model");
const CartModel = require("../models/cart.model");
const CartItemModel = require("../models/cartItem.model");
const ProductModel = require("../models/product.model");
const UserModel = require("../models/users.model");
const AddressModel = require("../models/address.model");

const { clearCartService } = require("./cart.service");

const prepareOrderService = async ({
  userId,
  addressId,
  shippingAddress,
  paymentMethod = "cash_on_delivery",
  paymentStatus = "pending",
  session = null,
}) => {
  const cartQuery = CartModel.findOne({ user: userId });

  if (session) {
    cartQuery.session(session);
  }

  const cart = await cartQuery;

  if (!cart) {
    throw new ApiError(
      404,
      "Cart not found. Please add items to your cart before placing an order.",
    );
  }

  const cartItemsQuery = CartItemModel.find({ cart: cart._id });

  if (session) {
    cartItemsQuery.session(session);
  }

  const cartItems = await cartItemsQuery;

  if (cartItems.length === 0) {
    throw new ApiError(
      400,
      "Your cart is empty. Please add items to your cart before placing an order.",
    );
  }

  const address = shippingAddress
    ? shippingAddress
    : addressId
      ? await AddressModel.findOne({ _id: addressId, user: userId })
      : await AddressModel.findOne({ user: userId, isDefault: true });

  if (!address) {
    throw new ApiError(
      404,
      "Address not found. Please add a default address or specify an address for the order.",
    );
  }

  const user = await UserModel.findById(userId).lean();

  const productIds = cartItems.map((item) => item.product);

  const products = await ProductModel.find({
    _id: { $in: productIds },
  }).populate([
    { path: "brand", select: "name" },
    { path: "subcategories", select: "name" },
    { path: "category", select: "name" },
  ]);

  const productsMap = new Map(
    products.map((product) => [product._id.toString(), product]),
  );

  const taxRate = parseFloat(process.env.TAX_RATE) || 0.14;
  const shippingPrice = parseFloat(process.env.SHIPPING_COST) || 70;

  const orderData = {
    user: {
      _id: user._id,
      name: user.name,
      email: user.email,
      phone: user.phone,
    },

    cartItems: cartItems.map((item) => {
      const product = productsMap.get(item.product.toString());

      if (!product) {
        throw new ApiError(
          404,
          `Product with ID ${item.product} not found. Please remove this item from your cart.`,
        );
      }

      return {
        product,
        quantity: item.quantity,
        variants: item.variants,
        totalItemPrice: item.totalItemPrice,
        totalItemDiscount: item.totalItemDiscount,
        totalItemPriceAfterDiscount: item.totalItemPriceAfterDiscount,
      };
    }),

    shippingAddress: address,
    coupon: cart.coupon || null,
    totalPrice: +cart.totalPrice,
    totalPriceAfterDiscount: +cart.totalPriceAfterDiscount,
    totalDiscount: +cart.totalDiscount,
    taxPrice: +(taxRate * cart.totalPriceAfterDiscount),
    shippingPrice: +shippingPrice,
    finalPrice: +(
      cart.totalPriceAfterDiscount +
      taxRate * cart.totalPriceAfterDiscount +
      shippingPrice
    ),
    quantity: cart.quantity,
    paymentMethod: paymentMethod,
    paymentStatus: paymentStatus,
  };

  return { orderData, cartItems, cart };
};

const createOrderService = async (orderData, session = null) => {
  let order = await OrderModel.findOne({
    "user._id": orderData.user._id,
    paymentStatus: "pending",
    orderStatus: "pending",
    pendingExpiresAt: { $gt: new Date() },
  }).session(session);

  if (order) {
    await order.deleteOne({ session });
  }

  order = new OrderModel(orderData);

  await order.save(session ? { session } : undefined);

  return order;
};

const decreaseOrderStockService = async (cartItems, session = null) => {
  const operations = [];

  for (const item of cartItems) {
    operations.push({
      updateOne: {
        filter: {
          _id: item.product,
          quantity: { $gte: item.quantity },
        },
        update: {
          $inc: {
            sold: item.quantity,
            quantity: -item.quantity,
          },
        },
      },
    });

    for (const variant of item.variants) {
      operations.push({
        updateOne: {
          filter: {
            _id: item.product,
            variants: {
              $elemMatch: {
                _id: variant.variantId,
                quantity: { $gte: variant.quantity },
              },
            },
          },
          update: {
            $inc: {
              "variants.$.quantity": -variant.quantity,
            },
          },
        },
      });
    }
  }

  const result = await ProductModel.bulkWrite(
    operations,
    session ? { session } : undefined,
  );

  if (result.modifiedCount !== operations.length) {
    throw new ApiError(
      409,
      "Some products or variants in your order are out of stock or do not have sufficient quantity. Please review your cart and try again.",
    );
  }
};

const createCashOnDeliveryOrderService = async ({
  userId,
  addressId,
  shippingAddress,
}) => {
  const session = await ProductModel.startSession();
  let order;

  try {
    await session.withTransaction(async () => {
      const { orderData, cartItems } = await prepareOrderService({
        userId,
        addressId,
        shippingAddress,
        session,
      });

      order = await createOrderService(
        { ...orderData, paymentStatus: "unpaid", pendingExpiresAt: null },
        session,
      );

      await decreaseOrderStockService(cartItems, session);

      await clearCartService(userId, session);

      await sendEmail(
        orderData.user.email,
        `Order Confirmed - ${process.env.APP_NAME}`,
        cashOnDeliveryTemplate({
          name: orderData.user.name,
          orderId: order._id,
          totalAmount: order.finalPrice,
          currency: "EGP",
        }),
      );
    });
  } finally {
    await session.endSession();
  }

  return order;
};

const getUserOrdersService = async (query, userId) => {
  const user = await UserModel.findById(userId);

  if (!user) {
    throw new ApiError(404, "User not found. Please check the user ID.");
  }

  const apiFeatures = new ApiFeatures(OrderModel.find(), query);

  apiFeatures
    .filter({ "user._id": userId })
    .search("user.name", "user.email", "user.phone", "cartItems.product.name")
    .paginate(await OrderModel.countDocuments(apiFeatures.filters))
    .sort()
    .limitFields()
    .populate([
      { path: "cartItems.product.brand", select: "name" },
      { path: "cartItems.product.subcategories", select: "name" },
      { path: "cartItems.product.category", select: "name" },
    ]);

  const { totalResults, totalPages } = apiFeatures.paginatedResults;

  // Check if the requested page number is valid
  if (apiFeatures.page > totalPages && totalResults > 0) {
    throw new ApiError(
      400,
      "Invalid page number. The requested page exceeds the total number of pages.",
    );
  }

  const orders = await apiFeatures.query;

  return { orders, paginatedResults: apiFeatures.paginatedResults };
};

const getUserOrderStatsService = async (userId) => {
  const ORDER_STATUSES = [
    "pending",
    "processing",
    "shipped",
    "delivered",
    "cancelled",
  ];

  const results = await OrderModel.aggregate([
    {
      $match: {
        "user._id": new mongoose.Types.ObjectId(userId),
      },
    },
    {
      $group: {
        _id: "$orderStatus",
        count: { $sum: 1 },
      },
    },
  ]);

  const statusCounts = Object.fromEntries(
    ORDER_STATUSES.map((status) => [status, 0]),
  );

  results.forEach(({ _id, count }) => {
    if (_id in statusCounts) {
      statusCounts[_id] = count;
    }
  });

  return {
    totalOrders: Object.values(statusCounts).reduce(
      (total, count) => total + count,
      0,
    ),
    statusCounts,
  };
};

const getOrdersService = async (query) => {
  const apiFeatures = new ApiFeatures(OrderModel.find(), query);

  apiFeatures
    .filter()
    .search(
      "_id",
      "user.name",
      "user.email",
      "user.phone",
      "cartItems.product.name",
    )
    .paginate(await OrderModel.countDocuments(apiFeatures.filters))
    .sort()
    .limitFields()
    .populate([
      { path: "cartItems.product.brand", select: "name" },
      { path: "cartItems.product.subcategories", select: "name" },
      { path: "cartItems.product.category", select: "name" },
    ]);

  const { totalResults, totalPages } = apiFeatures.paginatedResults;

  // Check if the requested page number is valid
  if (apiFeatures.page > totalPages && totalResults > 0) {
    throw new ApiError(
      400,
      "Invalid page number. The requested page exceeds the total number of pages.",
    );
  }

  const orders = await apiFeatures.query;

  return { orders, paginatedResults: apiFeatures.paginatedResults };
};

const getOrderByIdService = async (orderId) => {
  const order = await OrderModel.findById(orderId);

  if (!order) {
    throw new ApiError(404, "Order not found. Please check the order ID.");
  }

  await order.populate([
    { path: "cartItems.product.brand", select: "name" },
    { path: "cartItems.product.subcategories", select: "name" },
    { path: "cartItems.product.category", select: "name" },
  ]);

  return order;
};

const updateOrderService = async (orderId, updateData, session = null) => {
  const order = await OrderModel.findById(orderId);

  if (!order) {
    throw new ApiError(404, `Order with ID ${orderId} not found.`);
  }

  Object.assign(order, updateData);

  await order.save(session ? { session } : undefined);
};

module.exports = {
  prepareOrderService,
  createOrderService,
  decreaseOrderStockService,
  createCashOnDeliveryOrderService,
  getUserOrdersService,
  getUserOrderStatsService,
  getOrdersService,
  getOrderByIdService,
  updateOrderService,
};
