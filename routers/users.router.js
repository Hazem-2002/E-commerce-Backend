const express = require("express");

const uploadSingle = require("../middlewares/upload/uploadSingle");

const authenticate = require("../middlewares/authenticate");
const authorize = require("../middlewares/authorize");
const { doubleCsrfProtection } = require("../config/csrf");

const {
  getUsers,
  getUserById,
  getUserReviews,
  getMe,
  getMyReviews,
  getMyWishlist,
  getMyOrders,
  getMyOrderStats,
  getUserOrders,
  getUserOrderStats,
  getUserWishlist,
  updateUser,
  updateMe,
  deleteUser,
  deleteUserWishlist,
  deleteMe,
  deleteMyWishlist,
} = require("../controllers/users.controller");

const {
  getUserByIdValidator,
  getUserReviewsValidator,
  getUserWishlistValidator,
  deleteUserWishlistValidator,
  getUserOrdersValidator,
  getUserOrderStatsValidator,
  updateUserValidator,
  updateMeValidator,
  deleteUserValidator,
} = require("../middlewares/validators/users.validator");

const validate = require("../middlewares/validators/validate");

const router = express.Router();

router
  .route("/")
  .get(authenticate, authorize("super-admin", "admin"), getUsers);

router
  .route("/me")
  .get(authenticate, getMe)
  .patch(
    authenticate,
    doubleCsrfProtection,
    uploadSingle("profileImage", false),
    updateMeValidator,
    validate,
    updateMe,
  )
  .delete(authenticate, doubleCsrfProtection, deleteMe);

router.route("/me/reviews").get(authenticate, getMyReviews);

router
  .route("/me/wishlist")
  .get(authenticate, getMyWishlist)
  .delete(authenticate, deleteMyWishlist);

router.route("/me/orders").get(authenticate, getMyOrders);

router.route("/me/order-stats").get(authenticate, getMyOrderStats);

router
  .route("/:userId")
  .get(
    authenticate,
    authorize("super-admin", "admin"),
    getUserByIdValidator,
    validate,
    getUserById,
  )
  .patch(
    authenticate,
    doubleCsrfProtection,
    authorize("super-admin", "admin"),
    uploadSingle("profileImage", false),
    updateUserValidator,
    validate,
    updateUser,
  )
  .delete(
    authenticate,
    doubleCsrfProtection,
    authorize("super-admin", "admin"),
    deleteUserValidator,
    validate,
    deleteUser,
  );

router
  .route("/:userId/reviews")
  .get(getUserReviewsValidator, validate, getUserReviews);

router
  .route("/:userId/wishlist")
  .get(
    authenticate,
    authorize("super-admin", "admin"),
    getUserWishlistValidator,
    validate,
    getUserWishlist,
  )
  .delete(
    authenticate,
    authorize("super-admin", "admin"),
    deleteUserWishlistValidator,
    validate,
    deleteUserWishlist,
  );

router
  .route("/:userId/orders")
  .get(
    authenticate,
    authorize("super-admin", "admin"),
    getUserOrdersValidator,
    validate,
    getUserOrders,
  );

router
  .route("/:userId/order-stats")
  .get(
    authenticate,
    authorize("super-admin", "admin"),
    getUserOrderStatsValidator,
    validate,
    getUserOrderStats,
  );

module.exports = router;
