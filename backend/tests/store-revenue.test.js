const { describe, it, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const { app, request, startDb, stopDb, clearDb, createUser, authHeader } = require("./setup");
const Order = require("../models/Order");
const { Product } = require("../models/Product");

describe("store revenue uses paid orders only", () => {
  let owner;
  let customer;
  let watch;

  before(async () => {
    await startDb();
  });
  after(async () => {
    await stopDb();
  });
  beforeEach(async () => {
    await clearDb();
    owner = await createUser({ role: "Owner", email: "owner@samaywatch.com", name: "Owner" });
    customer = await createUser({
      role: "user",
      email: "buyer@example.com",
      name: "Aman Verma",
      mobile: "9876543210",
    });
    watch = await Product.create({
      brand: "Tissot",
      sku: "T-100",
      title: "Tissot PRX",
      price: 30000,
      inventory: 2,
    });
  });

  async function addOrder(fields) {
    return Order.create({
      user: customer._id,
      items: [{ product: watch._id, name: "Tissot PRX", quantity: 1, price: 30000 }],
      subtotal: fields.total,
      total: fields.total,
      ...fields,
    });
  }

  it("counts only paid uncancelled orders in dashboard revenue", async () => {
    await addOrder({
      orderNumber: "ORD-PAID",
      total: 12000,
      paymentStatus: "paid",
      orderStatus: "confirmed",
    });
    await addOrder({
      orderNumber: "ORD-PENDING",
      total: 44099,
      paymentStatus: "pending",
      orderStatus: "pending",
    });
    await addOrder({
      orderNumber: "ORD-REFUND",
      total: 1899,
      paymentStatus: "refunded",
      orderStatus: "confirmed",
    });
    await addOrder({
      orderNumber: "ORD-CANCEL",
      total: 199,
      paymentStatus: "paid",
      orderStatus: "cancelled",
    });

    const res = await request(app).get("/api/store-admin/dashboard").set(authHeader(owner));
    assert.equal(res.status, 200);
    assert.equal(res.body.data.totalOrders, 4);
    assert.equal(res.body.data.totalRevenue, 12000);
  });
});
