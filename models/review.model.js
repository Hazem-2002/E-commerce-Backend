const mongoose = require("mongoose");

const reviewSchema = new mongoose.Schema(
  {
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: [true, "Review must belong to a user"],
    },
    productId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Product",
      required: [true, "Review must belong to a product"],
    },
    rating: {
      type: Number,
      required: [true, "Rating is required"],
      min: [1, "Rating must be at least 1"],
      max: [5, "Rating cannot exceed 5"],
      validate: {
        validator: (value) => Number.isInteger(value * 2),
        message: "Rating must be in 0.5 increments",
      },
    },
    comment: {
      type: String,
      trim: true,
    },
  },
  { timestamps: true },
);

// Ensure that a user can only leave one review per product
reviewSchema.index({ productId: 1, user: 1 }, { unique: true });

reviewSchema.set("toJSON", {
  transform: (doc, ret) => {
    delete ret.__v;
    if (ret.productId) {
      ret.product = ret.productId;
      delete ret.productId;
    }
    return ret;
  },
});

reviewSchema.statics.calculateRatings = async function (
  productId,
  session = null,
) {
  const query = this.aggregate([
    {
      $match: { productId },
    },
    {
      $group: {
        _id: "$productId",
        ratingsAverage: { $avg: "$rating" },
        ratingsQuantity: { $sum: 1 },
        ratings: { $push: "$rating" },
      },
    },
  ]);

  if (session) {
    query.session(session);
  }

  const [result] = await query;

  const ratingsValues = [1, 1.5, 2, 2.5, 3, 3.5, 4, 4.5, 5];

  const distribution = new Map(ratingsValues.map((rating) => [rating, 0]));

  result?.ratings.forEach((rating) => {
    if (distribution.has(rating)) {
      distribution.set(rating, distribution.get(rating) + 1);
    }
  });

  return {
    ratingsAverage: Math.round((result?.ratingsAverage || 0) * 10) / 10,

    ratingsQuantity: result?.ratingsQuantity || 0,

    ratingsDistribution: ratingsValues.map((rating) => ({
      rating,
      count: distribution.get(rating),
    })),
  };
};

const ReviewModel = mongoose.model("Review", reviewSchema);

module.exports = ReviewModel;
