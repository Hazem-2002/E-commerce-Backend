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
  const ratingsValues = [1, 1.5, 2, 2.5, 3, 3.5, 4, 4.5, 5];

  const query = this.aggregate([
    {
      $match: {
        productId,
      },
    },
    {
      $group: {
        _id: "$rating",
        count: { $sum: 1 },
        totalRating: { $sum: "$rating" },
      },
    },
    {
      $group: {
        _id: null,
        ratingsQuantity: { $sum: "$count" },
        totalRating: { $sum: "$totalRating" },
        ratingsDistribution: {
          $push: {
            k: { $toString: "$_id" },
            v: "$count",
          },
        },
      },
    },
    {
      $project: {
        _id: 0,
        ratingsQuantity: 1,

        ratingsAverage: {
          $round: [
            {
              $divide: ["$totalRating", "$ratingsQuantity"],
            },
            1,
          ],
        },

        ratingsDistribution: {
          $mergeObjects: [
            Object.fromEntries(
              ratingsValues.map((rating) => [rating.toString(), 0]),
            ),
            {
              $arrayToObject: "$ratingsDistribution",
            },
          ],
        },
      },
    },
  ]);

  if (session) {
    query.session(session);
  }

  const [ratings] = await query;

  return (
    ratings ?? {
      ratingsAverage: 0,
      ratingsQuantity: 0,
      ratingsDistribution: Object.fromEntries(
        ratingsValues.map((rating) => [rating, 0]),
      ),
    }
  );
};

const ReviewModel = mongoose.model("Review", reviewSchema);

module.exports = ReviewModel;
