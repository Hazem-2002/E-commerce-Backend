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
      min: [1, "Review rating must be between 1 and 5"],
      max: [5, "Review rating must be between 1 and 5"],
      required: [true, "Review must include a rating"],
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
      $match: {
        productId: productId,
      },
    },
    {
      $group: {
        _id: "$productId",
        ratingsAverage: {
          $avg: "$rating",
        },
        ratingsQuantity: {
          $sum: 1,
        },
        ratingsDistribution: {
          $push: "$rating",
        },
      },
    },
  ]);

  if (session) {
    query.session(session);
  }

  const result = await query;

  const ratings = result[0];

  const ratingsDistribution = {
    1: 0,
    1.5: 0,
    2: 0,
    2.5: 0,
    3: 0,
    3.5: 0,
    4: 0,
    4.5: 0,
    5: 0,
  };

  ratings?.ratingsDistribution.forEach((rating) => {
    ratingsDistribution[rating] += 1;
  });

  return {
    ratingsAverage: Math.round((ratings?.ratingsAverage || 0) * 10) / 10,
    ratingsQuantity: ratings?.ratingsQuantity || 0,
    ratingsDistribution,
  };
};

const ReviewModel = mongoose.model("Review", reviewSchema);

module.exports = ReviewModel;
