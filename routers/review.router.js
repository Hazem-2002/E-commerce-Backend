const express = require("express");

const authenticate = require("../middlewares/authenticate");
const { doubleCsrfProtection } = require("../config/csrf");
const authorize = require("../middlewares/authorize");

const {
  createReview,
  getReviews,
  getReviewById,
  getMyProductReview,
  updateReview,
  deleteReview,
} = require("../controllers/review.controller");

const {
  createReviewValidator,
  getReviewsValidator,
  getReviewByIdValidator,
  getMyProductReviewValidator,
  updateReviewValidator,
  deleteReviewValidator,
} = require("../middlewares/validators/review.validator");

const validate = require("../middlewares/validators/validate");

const router = express.Router({ mergeParams: true });

router
  .route("/")
  .get(getReviewsValidator, validate, getReviews)
  .post(
    authenticate,
    doubleCsrfProtection,
    authorize("user"),
    createReviewValidator,
    validate,
    createReview,
  );

router
  .route("/:id")
  .get(getReviewByIdValidator, validate, getReviewById)
  .patch(
    authenticate,
    doubleCsrfProtection,
    updateReviewValidator,
    authorize("user"),
    validate,
    updateReview,
  )
  .delete(
    authenticate,
    doubleCsrfProtection,
    deleteReviewValidator,
    validate,
    deleteReview,
  );

router
  .route("/:productId/reviews/me")
  .get(authenticate, getMyProductReviewValidator, validate, getMyProductReview);

module.exports = router;
