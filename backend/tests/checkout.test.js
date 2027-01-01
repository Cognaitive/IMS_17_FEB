const { describe, it, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const { app, request, startDb, stopDb, clearDb, createUser } = require("./setup");
const razorpay = require("../config/razorpay");
const { Product } = require("../models/Product");
const Order = require("../models/Order");
const Coupon = require("../models/Coupon");
const { hny10CouponDoc } = require("../utils/couponMath");

describe("store checkout and webhook", () => {
  const razorpayOrders = [];
  const realCreate = razorpay.orders.create;
  let watch;

  before(async () => {
    await startDb();
    razorpay.orders.create = async (options) => {
      const created = { id: `order_test_${razorpayOrders.length + 1}`, amount: options.amount };
      razorpayOrders.push(created);
      return created;
    };
  });
  after(async () => {
    razorpay.orders.create = realCreate;
    await stopDb();
  });
  beforeEach(async () => {
    await clearDb();
    await createUser({ role: "Owner" });
    watch = await Product.create({ brand: "Tissot", sku: "T-100", title: "Tissot PRX", price: 30000, inventory: 2, images: ["https://cdn.example.com/a.webp"] });
  });

  it("charges the database price plus shipping, ignoring a price sent by the browser", async () => {
    const res = await request(app)
      .post("/api/store/create-order")
      .send({ items: [{ productId: watch._id, quantity: 1, price: 1 }] });

    assert.equal(res.status, 200);
    assert.equal(razorpayOrders.at(-1).amount, (30000 + 99) * 100);
    const order = await Order.findOne({ razorpayOrderId: razorpayOrders.at(-1).id });
    assert.equal(order.paymentStatus, "pending");
    assert.equal(order.total, 30099);
  });

  it("refuses more units than are in stock", async () => {
    const res = await request(app)
      .post("/api/store/create-order")
      .send({ items: [{ productId: watch._id, quantity: 3 }] });
    assert.equal(res.status, 400);
  });

  it("no longer accepts the removed TEST1 coupon", async () => {
    const res = await request(app)
      .post("/api/store/create-order")
      .send({ items: [{ productId: watch._id, quantity: 1 }], couponCode: "TEST1" });
    assert.equal(res.status, 400);
  });

  it("applies HNY10 as 10% of product subtotal and charges Razorpay the discounted total", async () => {
    await Coupon.create(hny10CouponDoc());
    const cheap = await Product.create({
      brand: "Titan",
      sku: "T-CHEAP",
      title: "Titan Cheap",
      price: 14995,
      inventory: 2,
      images: ["https://cdn.example.com/b.webp"],
    });

    const validate = await request(app)
      .post("/api/store/validate-coupon")
      .send({
        code: "hny10",
        orderAmount: 1,
        items: [{ productId: cheap._id, quantity: 1 }],
      });
    assert.equal(validate.status, 200);
    assert.equal(validate.body.data.code, "HNY10");
    assert.equal(validate.body.data.discountAmount, 1499.5);

    const res = await request(app)
      .post("/api/store/create-order")
      .send({ items: [{ productId: cheap._id, quantity: 1 }], couponCode: "Hny10" });
    assert.equal(res.status, 200);
    assert.equal(res.body.originalAmount, 14995);
    assert.equal(res.body.discountAmount, 1499.5);
    assert.equal(res.body.finalAmount, 13594.5);
    assert.equal(razorpayOrders.at(-1).amount, 1359450);

    const order = await Order.findOne({ razorpayOrderId: razorpayOrders.at(-1).id });
    assert.equal(order.subtotal, 14995);
    assert.equal(order.discountAmount, 1499.5);
    assert.equal(order.couponCode, "HNY10");
    assert.equal(order.shipping, 99);
    assert.equal(order.total, 13594.5);
    assert.equal(order.paymentStatus, "pending");
  });

  it("caps HNY10 at ₹2000 when 10% would be higher", async () => {
    await Coupon.create(hny10CouponDoc());
    const expensive = await Product.create({
      brand: "Longines",
      sku: "L-CAP",
      title: "Longines Cap",
      price: 170000,
      inventory: 1,
      images: ["https://cdn.example.com/c.webp"],
    });

    const res = await request(app)
      .post("/api/store/create-order")
      .send({ items: [{ productId: expensive._id, quantity: 1 }], couponCode: "HNY10" });
    assert.equal(res.status, 200);
    assert.equal(res.body.originalAmount, 170000);
    assert.equal(res.body.discountAmount, 2000);
    assert.equal(res.body.finalAmount, 168000);
    assert.equal(razorpayOrders.at(-1).amount, 16800000);

    const order = await Order.findOne({ razorpayOrderId: razorpayOrders.at(-1).id });
    assert.equal(order.discountAmount, 2000);
    assert.equal(order.couponCode, "HNY10");
    assert.equal(order.total, 168000);
    assert.equal(order.shipping, 0);
  });

  it("rejects the retired CHRISTMAS10 coupon", async () => {
    await Coupon.create({
      ...hny10CouponDoc(),
      code: "CHRISTMAS10",
      isActive: false,
    });
    const validate = await request(app)
      .post("/api/store/validate-coupon")
      .send({ code: "CHRISTMAS10", orderAmount: 14995 });
    assert.equal(validate.status, 400);
    const order = await request(app)
      .post("/api/store/create-order")
      .send({ items: [{ productId: watch._id, quantity: 1 }], couponCode: "CHRISTMAS10" });
    assert.equal(order.status, 400);
  });

  it("leaves totals unchanged for a wrong coupon and does not apply a removed code", async () => {
    await Coupon.create(hny10CouponDoc());
    const wrong = await request(app)
      .post("/api/store/create-order")
      .send({ items: [{ productId: watch._id, quantity: 1 }], couponCode: "NOTREAL" });
    assert.equal(wrong.status, 400);

    const plain = await request(app)
      .post("/api/store/create-order")
      .send({ items: [{ productId: watch._id, quantity: 1 }] });
    assert.equal(plain.status, 200);
    assert.equal(plain.body.discountAmount, 0);
    assert.equal(plain.body.finalAmount, 30099);
    const order = await Order.findOne({ razorpayOrderId: razorpayOrders.at(-1).id });
    assert.equal(order.couponCode, "");
    assert.equal(order.discountAmount, 0);
    assert.equal(order.total, 30099);
  });

  it("rejects an unsigned payment confirmation", async () => {
    await request(app).post("/api/store/create-order").send({ items: [{ productId: watch._id, quantity: 1 }] });
    const res = await request(app).post("/api/store/verify-payment").send({
      razorpay_order_id: razorpayOrders.at(-1).id,
      razorpay_payment_id: "pay_fake",
      razorpay_signature: "not-a-real-signature",
    });
    assert.equal(res.status, 400);
    assert.equal((await Product.findById(watch._id)).inventory, 2);
  });

  it("rejects Shiprocket webhooks in production when no token is configured", async () => {
    process.env.NODE_ENV = "production";
    try {
      const res = await request(app).post("/api/store/shiprocket/webhook").send({ awb: "123", current_status: "DELIVERED" });
      assert.equal(res.status, 503);
    } finally {
      process.env.NODE_ENV = "test";
    }
  });

  it("rejects Shiprocket webhooks with the wrong token", async () => {
    process.env.SHIPROCKET_WEBHOOK_TOKEN = "right-token";
    try {
      const res = await request(app)
        .post("/api/store/shiprocket/webhook")
        .set("x-api-key", "wrong-token")
        .send({ awb: "123", current_status: "DELIVERED" });
      assert.equal(res.status, 401);
    } finally {
      process.env.SHIPROCKET_WEBHOOK_TOKEN = "";
    }
  });

  it("rejects courier webhook alias with the wrong token (same handler)", async () => {
    process.env.SHIPROCKET_WEBHOOK_TOKEN = "right-token";
    try {
      const res = await request(app)
        .post("/api/store/courier/webhook")
        .set("x-api-key", "wrong-token")
        .send({ awb: "123", current_status: "DELIVERED" });
      assert.equal(res.status, 401);
    } finally {
      process.env.SHIPROCKET_WEBHOOK_TOKEN = "";
    }
  });
});
