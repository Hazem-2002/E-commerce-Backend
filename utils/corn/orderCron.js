const cron = require("node-cron");
const OrderModel = require("../../models/order.model");

const expirePendingOrders = () => {
  cron.schedule(
    process.env.EXPIRE_PENDING_ORDERS_CRON || "*/1 * * * *",
    async () => {
      try {
        const now = new Date();

        const result = await OrderModel.updateMany(
          {
            orderStatus: "pending",
            paymentStatus: "pending",
            pendingExpiresAt: { $lte: now },
          },
          {
            $set: {
              orderStatus: "cancelled",
              paymentStatus: "cancelled",
            },
          },
        );

        if (result.modifiedCount > 0) {
          console.log(`[Cron] Expired ${result.modifiedCount} pending orders.`);
        }
      } catch (error) {
        console.error("[Cron] Failed to expire pending orders:", error);
      }
    },
    {
      timezone: "Africa/Cairo",
    },
  );
};

module.exports = expirePendingOrders;
