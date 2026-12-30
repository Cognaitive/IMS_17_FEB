export function isPaidRevenueOrder(order) {
  const payment = String(order?.paymentStatus || "").toLowerCase();
  const status = String(order?.orderStatus || order?.status || "").toLowerCase();
  return payment === "paid" && status !== "cancelled";
}

export function paidOrderTotal(order) {
  return isPaidRevenueOrder(order) ? Number(order.total || order.totalAmount || 0) : 0;
}
