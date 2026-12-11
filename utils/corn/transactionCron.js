const cron = require("node-cron");
const axios = require("axios");
const PaymentModel = require("../../models/payment.model");
const {
  handleTransactionProcessedCallbackService,
} = require("../../services/payment.service");

const reconcilePendingPayments = async () => {
  const payments = await PaymentModel.find({
    provider: "paymob",
    status: "pending",
    transactionId: null,
    nextInquiryAt: { $lte: new Date() },
  });

  for (const payment of payments) {
    await inquirePaymobOrder(payment.paymobOrderId);
  }
};

const inquirePaymobOrder = async (paymobOrderId) => {
  const authToken = await getPaymobAuthToken();

  try {
    const { data } = await axios.post(
      "https://accept.paymob.com/api/ecommerce/orders/transaction_inquiry",
      {
        auth_token: authToken,
        order_id: paymobOrderId,
      },
    );

    await handleTransactionProcessedCallbackService({ obj: data }, null, true);
  } catch (error) {
    const date = new Date();
    await PaymentModel.findOneAndUpdate(
      { paymobOrderId },
      {
        $inc: { reconciliationAttempts: 1 },
        lastInquiryAt: date,
        nextInquiryAt: new Date(
          date.getTime() +
            parseInt(process.env.PAYMENT_NEXT_INQUIRY_INTERVAL) * 60 * 1000,
        ),
      },
    );
  }
};

const getPaymobAuthToken = async () => {
  const { data } = await axios.post(
    "https://accept.paymob.com/api/auth/tokens",
    {
      api_key: process.env.PAYMOB_API_KEY,
    },
  );

  return data.token;
};

// Reconcile pending payments every 2 minutes
const transactionCron = () => {
  cron.schedule(process.env.RECONCILIATION_CRON_INTERVAL, async () => {
    await reconcilePendingPayments();
  });
};

module.exports = transactionCron;
