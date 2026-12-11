const expirePendingOrders = require("./orderCron");
const transactionCron = require("./transactionCron");

const initializeCronJobs = () => {
  expirePendingOrders();
  transactionCron();
};

module.exports = initializeCronJobs;
