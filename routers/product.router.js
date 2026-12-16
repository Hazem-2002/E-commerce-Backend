const express = require("express");

const reviewRouter = require("./review.router");

const authenticate = require("../middlewares/authenticate");
const authorize = require("../middlewares/authorize");
const { doubleCsrfProtection } = require("../config/csrf");

const parseJsonFields = require("../middlewares/parseJsonFields");

const uploadFields = require("../middlewares/upload/uploadFields");

const {
  createProductValidators,
  getProductsValidators,
  getProductByIdValidators,
  getRelatedProductsValidators,
  updateProductValidators,
  deleteProductValidators,
} = require("../middlewares/validators/product.validator");

const validate = require("../middlewares/validators/validate");

const {
  createProduct,
  getProducts,
  getProductById,
  getRelatedProducts,
  updateProduct,
  deleteProduct,
  getProductPriceRange,
} = require("../controllers/product.controller");

const router = express.Router();

router.use("/:productId/reviews", reviewRouter);

router
  .route("/")
  .get(getProductsValidators, validate, getProducts)
  .post(
    authenticate,
    doubleCsrfProtection,
    authorize("super-admin", "admin"),
    uploadFields(
      [
        { name: "productCover", maxCount: 1 },
        { name: "productImages", maxCount: 5 },
        { name: "variantsImages", maxCount: 20 },
      ],
      true,
      ["variantsImages"],
    ),
    parseJsonFields("variants", "subcategories", "tags"),
    createProductValidators,
    validate,
    createProduct,
  );

router.route("/price-range").get(getProductPriceRange);

router
  .route("/:id")
  .get(getProductByIdValidators, validate, getProductById)
  .patch(
    authenticate,
    doubleCsrfProtection,
    authorize("super-admin", "admin"),
    uploadFields(
      [
        { name: "productCover", maxCount: 1 },
        { name: "productImages", maxCount: 5 },
        { name: "variantsImages", maxCount: 20 },
      ],
      false,
    ),
    parseJsonFields("variants", "subcategories", "deletedImages", "tags"),
    updateProductValidators,
    validate,
    updateProduct,
  )
  .delete(
    authenticate,
    doubleCsrfProtection,
    authorize("super-admin", "admin"),
    deleteProductValidators,
    validate,
    deleteProduct,
  );

router
  .route("/:productId/related")
  .get(getRelatedProductsValidators, validate, getRelatedProducts);

module.exports = router;
