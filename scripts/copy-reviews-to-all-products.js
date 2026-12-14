require("dotenv").config({
  path: require("path").resolve(__dirname, "../.env"),
});

const mongoose = require("mongoose");

// Models
const ProductModel = require("../models/product.model");
const ReviewModel = require("../models/review.model");

// Database
const connectDB = require("../config/db_config");

const copyReviewsToAllProducts = async () => {
  try {
    await connectDB();

    console.log("\nStarting reviews migration...\n");

    // 1. Fetch all products and existing reviews
    const [products, sourceReviews] = await Promise.all([
      ProductModel.find().select("_id").lean(),
      ReviewModel.find().sort({ updatedAt: -1 }).lean(),
    ]);

    if (!products.length) {
      console.log("No products found.");
      return;
    }

    if (!sourceReviews.length) {
      console.log("No reviews found.");
      return;
    }

    // 2. Keep only the latest review for each user
    const uniqueReviews = new Map();

    sourceReviews.forEach((review) => {
      const userId = review.user.toString();

      if (!uniqueReviews.has(userId)) {
        uniqueReviews.set(userId, review);
      }
    });

    const reviewsToCopy = [...uniqueReviews.values()];

    console.log(`Products found: ${products.length}`);
    console.log(`Existing reviews: ${sourceReviews.length}`);
    console.log(`Unique users: ${reviewsToCopy.length}`);

    let insertedCount = 0;
    let existingCount = 0;

    // 3. Copy reviews to every product
    for (const product of products) {
      const operations = reviewsToCopy.map((review) => ({
        updateOne: {
          filter: {
            productId: product._id,
            user: review.user,
          },
          update: {
            $setOnInsert: {
              productId: product._id,
              user: review.user,
              rating: review.rating,
              comment: review.comment,
              createdAt: review.createdAt,
              updatedAt: review.updatedAt,
            },
          },
          upsert: true,
        },
      }));

      // IMPORTANT: Disable automatic timestamps to avoid updatedAt conflict
      const result = await ReviewModel.bulkWrite(operations, {
        timestamps: false,
      });

      insertedCount += result.upsertedCount;
      existingCount += result.matchedCount;

      // 4. Recalculate product ratings
      const { ratingsAverage, ratingsQuantity, ratingsDistribution } =
        await ReviewModel.calculateRatings(product._id);

      // 5. Update product statistics
      await ProductModel.findByIdAndUpdate(
        product._id,
        {
          $set: {
            ratingsAverage,
            ratingsQuantity,
            ratingsDistribution,
          },
        },
        { runValidators: true },
      );

      console.log(
        `Updated product ${product._id} | Reviews: ${ratingsQuantity}`,
      );
    }

    console.log("\n--------------------------------");
    console.log("Reviews migration completed!");
    console.log("--------------------------------");
    console.log(`Products updated: ${products.length}`);
    console.log(`Reviews inserted: ${insertedCount}`);
    console.log(`Existing reviews skipped: ${existingCount}`);
    console.log("--------------------------------\n");
  } catch (error) {
    console.error("\nReviews migration failed:");
    console.error(error);
  } finally {
    await mongoose.disconnect();
  }
};

copyReviewsToAllProducts();
