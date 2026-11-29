const asyncWrapper = require("../utils/asyncWrapper");
const httpStatusText = require("../utils/httpStatusText");

const {
  getWishlistsService,
  toggleWishlistService,
  AddToWishlistService,
  addWishlistItemsToCartService,
  deleteFromWishlistService,
} = require("../services/wishlist.service");

const getWishlists = asyncWrapper(async (req, res, next) => {
  const { wishlists, paginatedResults } = await getWishlistsService(req.query);

  res.status(200).json({
    status: httpStatusText.SUCCESS,
    ...paginatedResults,
    data: { wishlists },
  });
});

const toggleWishlist = asyncWrapper(async (req, res, next) => {
  const { productId } = req.params;
  const userId = req.user._id;

  const { message, wishlist } = await toggleWishlistService(userId, productId);

  res.status(200).json({
    status: httpStatusText.SUCCESS,
    message,
    data: { wishlist },
  });
});

const addToWishlist = asyncWrapper(async (req, res, next) => {
  const { productId } = req.params;
  const userId = req.user._id;

  const { message, wishlist } = await AddToWishlistService(userId, productId);

  res.status(200).json({
    status: httpStatusText.SUCCESS,
    message,
    data: { wishlist },
  });
});

const addWishlistItemsToCart = asyncWrapper(async (req, res) => {
  const cartItems = await addWishlistItemsToCartService(req.user._id);

  res.status(200).json({
    status: httpStatusText.SUCCESS,
    message: "Wishlist items added to cart successfully",
    data: { cartItems },
  });
});

const removeFromWishlist = asyncWrapper(async (req, res, next) => {
  const { productId } = req.params;
  const userId = req.user._id;

  const { message, wishlist } = await deleteFromWishlistService(
    userId,
    productId,
  );

  res.status(200).json({
    status: httpStatusText.SUCCESS,
    message,
    data: { wishlist },
  });
});

module.exports = {
  getWishlists,
  toggleWishlist,
  addToWishlist,
  addWishlistItemsToCart,
  removeFromWishlist,
};
