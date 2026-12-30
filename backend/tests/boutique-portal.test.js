const { describe, it, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const { app, request, startDb, stopDb, clearDb, createUser, authHeader } = require("./setup");
const { Product } = require("../models/Product");
const Order = require("../models/Order");
const BoutiquePortalState = require("../models/BoutiquePortalState");
const { sendCustomerOtp, sendingEnabled } = require("../utils/customerOtpDelivery");

describe("boutique CRM portal", () => {
  let owner;
  let staff;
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
    staff = await createUser({ role: "staff", email: "shabnam@samaywatch.com", name: "Shabnam" });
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
    await Order.create({
      orderNumber: "SW-1001",
      user: customer._id,
      items: [{ product: watch._id, name: "Tissot PRX", quantity: 1, price: 30000 }],
      subtotal: 30000,
      total: 30000,
      paymentStatus: "paid",
      orderStatus: "confirmed",
      paidAt: new Date("2026-12-01T10:00:00.000Z"),
    });
  });

  it("rejects unauthenticated boutique access", async () => {
    const res = await request(app).get("/api/boutique/catalog");
    assert.equal(res.status, 401);
  });

  it("rejects website customers", async () => {
    const res = await request(app).get("/api/boutique/state").set(authHeader(customer));
    assert.equal(res.status, 403);
  });

  it("returns catalog products and IMS staff for boutique users", async () => {
    const res = await request(app).get("/api/boutique/catalog").set(authHeader(staff));
    assert.equal(res.status, 200);
    assert.equal(res.body.success, true);
    assert.equal(res.body.data.products[0].sku, "T-100");
    const names = res.body.data.staff.map((row) => row.name).sort();
    assert.deepEqual(names, ["Owner", "Shabnam"]);
  });

  it("imports old IMS customers and online orders into boutique state", async () => {
    const res = await request(app).get("/api/boutique/state").set(authHeader(owner));
    assert.equal(res.status, 200);
    const imported = res.body.data.customers.find((row) => row.email === "buyer@example.com");
    assert.ok(imported);
    assert.equal(imported.isOldCustomer, true);
    assert.equal(imported.phone, "9876543210");
    const visit = res.body.data.visits.find((row) => row.customerId === imported.id);
    assert.ok(visit);
    assert.equal(visit.outcome, "purchased");
    assert.equal(visit.sales[0].sku, "Tissot PRX");
    assert.equal(visit.orderNumber, "SW-1001");
    assert.equal(visit.source, "website");
    assert.equal(visit.sales[0].channel, "website");
  });

  it("does not import unpaid website orders as boutique purchases", async () => {
    await Order.create({
      orderNumber: "SW-UNPAID",
      user: customer._id,
      items: [{ product: watch._id, name: "Tissot PRX", quantity: 1, price: 30000 }],
      subtotal: 30000,
      total: 30099,
      paymentStatus: "pending",
      orderStatus: "pending",
    });
    const res = await request(app).get("/api/boutique/state").set(authHeader(owner));
    assert.equal(res.status, 200);
    const imported = res.body.data.customers.find((row) => row.email === "buyer@example.com");
    assert.ok(imported);
    assert.equal(
      res.body.data.visits.some((row) => row.orderNumber === "SW-UNPAID"),
      false
    );
    assert.equal(
      res.body.data.visits.some((row) => row.orderNumber === "SW-1001"),
      true
    );
  });

  it("imports a website order after it becomes paid", async () => {
    const pending = await Order.create({
      orderNumber: "SW-LATER",
      user: customer._id,
      items: [{ product: watch._id, name: "Tissot PRX", quantity: 1, price: 30000 }],
      subtotal: 30000,
      total: 30099,
      paymentStatus: "pending",
      orderStatus: "pending",
    });
    const before = await request(app).get("/api/boutique/state").set(authHeader(owner));
    assert.equal(
      before.body.data.visits.some((row) => row.orderNumber === "SW-LATER"),
      false
    );
    pending.paymentStatus = "paid";
    pending.orderStatus = "confirmed";
    pending.paidAt = new Date("2026-12-03T10:00:00.000Z");
    await pending.save();
    const after = await request(app).get("/api/boutique/state").set(authHeader(owner));
    const visit = after.body.data.visits.find((row) => row.orderNumber === "SW-LATER");
    assert.ok(visit);
    assert.equal(visit.outcome, "purchased");
    assert.equal(visit.sales[0].channel, "website");
  });

  it("removes previously imported unpaid website visits and keeps walk-in sales", async () => {
    const unpaid = await Order.create({
      orderNumber: "SW-STALE",
      user: customer._id,
      items: [{ product: watch._id, name: "Tissot PRX", quantity: 1, price: 30000 }],
      subtotal: 30000,
      total: 30099,
      paymentStatus: "pending",
      orderStatus: "pending",
    });
    await request(app).get("/api/boutique/state").set(authHeader(owner));
    const doc = await BoutiquePortalState.findOne({ key: "default" });
    const imported = doc.customers.find((row) => row.email === "buyer@example.com");
    doc.visits.push({
      id: `ims_order_${String(unpaid._id)}`,
      customerId: imported.id,
      visitDate: new Date().toISOString(),
      source: "website",
      orderNumber: "SW-STALE",
      outcome: "purchased",
      sales: [{ id: "stale_sale", soldPrice: 30000, quantity: 1, channel: "website" }],
    });
    doc.visits.push({
      id: "v_walkin_keep",
      customerId: imported.id,
      visitDate: new Date().toISOString(),
      assistingStaffId: String(staff._id),
      outcome: "purchased",
      sales: [{ id: "walkin_sale", soldPrice: 12000, quantity: 1, soldByStaffId: String(staff._id) }],
    });
    await doc.save();

    const res = await request(app).get("/api/boutique/state").set(authHeader(owner));
    assert.equal(
      res.body.data.visits.some((row) => row.orderNumber === "SW-STALE"),
      false
    );
    assert.equal(
      res.body.data.visits.some((row) => row.id === "v_walkin_keep"),
      true
    );
    const walkIn = res.body.data.visits.find((row) => row.id === "v_walkin_keep");
    assert.equal(walkIn.sales[0].soldPrice, 12000);
  });

  it("records website sales at the amount actually paid, including shipping", async () => {
    await Order.create({
      orderNumber: "SW-PAID",
      user: customer._id,
      items: [
        { product: watch._id, name: "Tissot PRX", quantity: 2, price: 30000 },
        { product: watch._id, name: "Strap", quantity: 1, price: 1000 },
      ],
      subtotal: 61000,
      shipping: 99,
      discountAmount: 1000,
      total: 60099,
      paymentStatus: "paid",
      orderStatus: "confirmed",
      paidAt: new Date("2026-12-04T10:00:00.000Z"),
    });
    const res = await request(app).get("/api/boutique/state").set(authHeader(owner));
    const visit = res.body.data.visits.find((row) => row.orderNumber === "SW-PAID");
    assert.ok(visit);
    assert.equal(visit.sales.length, 2);
    assert.equal(visit.sales[0].quantity, 2);
    assert.equal(visit.sales[1].quantity, 1);
    const recorded = visit.sales.reduce((sum, sale) => sum + sale.soldPrice * sale.quantity, 0);
    assert.equal(Math.round(recorded), 60099);
    assert.ok(visit.sales[0].soldPrice < 30000);
  });

  it("corrects previously imported website sale prices and leaves walk-in prices", async () => {
    await request(app).get("/api/boutique/state").set(authHeader(owner));
    const doc = await BoutiquePortalState.findOne({ key: "default" });
    const imported = doc.customers.find((row) => row.email === "buyer@example.com");
    const paidVisit = doc.visits.find((row) => row.orderNumber === "SW-1001");
    paidVisit.sales[0].soldPrice = 63800;
    doc.visits.push({
      id: "v_walkin_price",
      customerId: imported.id,
      visitDate: new Date().toISOString(),
      assistingStaffId: String(staff._id),
      outcome: "purchased",
      sales: [{ id: "walkin_price", soldPrice: 4500, quantity: 2, soldByStaffId: String(staff._id) }],
    });
    const paid = await Order.findOne({ orderNumber: "SW-1001" });
    paid.total = 1;
    await paid.save();
    await doc.save();

    const res = await request(app).get("/api/boutique/state").set(authHeader(owner));
    const corrected = res.body.data.visits.find((row) => row.orderNumber === "SW-1001");
    assert.equal(corrected.sales[0].soldPrice, 1);
    const walkIn = res.body.data.visits.find((row) => row.id === "v_walkin_price");
    assert.equal(walkIn.sales[0].soldPrice, 4500);
    assert.equal(walkIn.sales[0].quantity, 2);
  });

  it("includes IMS staff whose email uses a local preview domain", async () => {
    await createUser({
      role: "staff",
      email: "local.staff@samay.local",
      name: "Local Staff",
    });
    const res = await request(app).get("/api/boutique/catalog").set(authHeader(owner));
    assert.equal(res.status, 200);
    assert.ok(res.body.data.staff.some((row) => row.email === "local.staff@samay.local"));
  });

  it("lets staff save a walk-in visit without dropping imported customers", async () => {
    const loaded = await request(app).get("/api/boutique/state").set(authHeader(staff));
    assert.equal(loaded.body.data.customers.some((row) => row.email === "buyer@example.com"), false);
    const customers = [
      ...loaded.body.data.customers,
      {
        id: "c_walkin",
        registrationNumber: "SW-2026-00002",
        name: "Walk In",
        phone: "9811122233",
        email: "",
        address: "",
      },
    ];
    const visits = [
      ...loaded.body.data.visits,
      {
        id: "v_walkin",
        customerId: "c_walkin",
        visitDate: new Date().toISOString(),
        assistingStaffId: String(staff._id),
        productsViewed: [{ id: String(watch._id), sku: "T-100", title: "Tissot PRX" }],
        customerThoughts: "Liked the dial",
        enquiryNotes: "",
        interestedIn: "Tissot",
        outcome: "viewed_only",
        sales: [],
      },
    ];
    const saved = await request(app)
      .put("/api/boutique/state")
      .set(authHeader(staff))
      .send({
        customers,
        visits,
        brandExperts: {},
        staffCodes: {},
        regSeq: 2,
        base: loaded.body.data,
      });
    assert.equal(saved.status, 200);
    assert.ok(saved.body.data.customers.some((row) => row.id === "c_walkin"));
    assert.equal(saved.body.data.customers.some((row) => row.email === "buyer@example.com"), false);
    assert.ok(saved.body.data.visits.some((row) => row.id === "v_walkin"));
    const stored = await BoutiquePortalState.findOne({ key: "default" });
    assert.ok(stored.customers.some((row) => row.id === "c_walkin"));
    assert.ok(stored.customers.some((row) => row.email === "buyer@example.com"));
  });

  it("hides unassigned website customers from staff and blocks overwrite", async () => {
    const ownerState = await request(app).get("/api/boutique/state").set(authHeader(owner));
    const imported = ownerState.body.data.customers.find((row) => row.email === "buyer@example.com");
    assert.ok(imported);
    const staffState = await request(app).get("/api/boutique/state").set(authHeader(staff));
    assert.equal(staffState.body.data.customers.some((row) => row.id === imported.id), false);

    const overwritten = await request(app)
      .put("/api/boutique/state")
      .set(authHeader(staff))
      .send({
        customers: [{ ...imported, name: "Hacked Name", assignedStaffId: String(staff._id) }],
        visits: ownerState.body.data.visits,
        brandExperts: { Tissot: String(staff._id) },
        staffCodes: { "owner@samaywatch.com": "HACK" },
        regSeq: 9,
        base: ownerState.body.data,
      });
    assert.equal(overwritten.status, 200);
    const stored = await BoutiquePortalState.findOne({ key: "default" }).lean();
    const kept = stored.customers.find((row) => row.id === imported.id);
    assert.equal(kept.name, imported.name);
    assert.equal(kept.assignedStaffId, imported.assignedStaffId);
    assert.deepEqual(stored.brandExperts || {}, {});
    assert.equal((stored.staffCodes || {})["owner@samaywatch.com"], undefined);
  });

  it("limits staff catalog products to allowed brands", async () => {
    await Product.create({
      brand: "Casio",
      sku: "C-100",
      title: "Casio Vintage",
      price: 4000,
      inventory: 1,
    });
    staff.allowedBrands = ["Tissot"];
    await staff.save();
    const res = await request(app).get("/api/boutique/catalog").set(authHeader(staff));
    assert.equal(res.status, 200);
    assert.deepEqual(
      res.body.data.products.map((row) => row.sku),
      ["T-100"]
    );
  });

  it("lets staff log in with email and password", async () => {
    const res = await request(app)
      .post("/api/auth/login")
      .send({ email: "shabnam@samaywatch.com", password: "password123" });
    assert.equal(res.status, 200);
    assert.equal(res.body.user.email, "shabnam@samaywatch.com");
  });

  it("does not accept staff name login", async () => {
    const res = await request(app).post("/api/auth/login").send({ name: "Shabnam", password: "password123" });
    assert.equal(res.status, 400);
  });

  it("does not send customer OTPs while sending is disabled", async () => {
    assert.equal(sendingEnabled(), false);
    await assert.rejects(() => sendCustomerOtp("9876543210", "123456"), /disabled/);
  });

  it("keeps both customers when two staff save at the same time", async () => {
    const loaded = await request(app).get("/api/boutique/state").set(authHeader(owner));
    const base = loaded.body.data;
    const staffSave = request(app)
      .put("/api/boutique/state")
      .set(authHeader(staff))
      .send({
        ...base,
        customers: [...base.customers, { id: "c_staff", name: "Staff Add", phone: "9811100001" }],
        base,
      });
    const ownerSave = request(app)
      .put("/api/boutique/state")
      .set(authHeader(owner))
      .send({
        ...base,
        customers: [...base.customers, { id: "c_owner", name: "Owner Add", phone: "9811100002" }],
        base,
      });
    const [staffRes, ownerRes] = await Promise.all([staffSave, ownerSave]);
    assert.equal(staffRes.status, 200);
    assert.equal(ownerRes.status, 200);
    const stored = await request(app).get("/api/boutique/state").set(authHeader(owner));
    const ids = stored.body.data.customers.map((row) => row.id);
    assert.ok(ids.includes("c_staff"));
    assert.ok(ids.includes("c_owner"));
  });

  it("keeps a record added elsewhere when a stale client saves", async () => {
    const loaded = await request(app).get("/api/boutique/state").set(authHeader(staff));
    const staleBase = loaded.body.data;
    const other = await request(app)
      .put("/api/boutique/state")
      .set(authHeader(owner))
      .send({
        ...staleBase,
        customers: [...staleBase.customers, { id: "c_other", name: "Other Tab", phone: "9811100003" }],
        base: staleBase,
      });
    assert.equal(other.status, 200);
    const stale = await request(app)
      .put("/api/boutique/state")
      .set(authHeader(staff))
      .send({
        ...staleBase,
        customers: [...staleBase.customers, { id: "c_stale", name: "Stale Tab", phone: "9811100004" }],
        base: staleBase,
      });
    assert.equal(stale.status, 200);
    const stored = await request(app).get("/api/boutique/state").set(authHeader(owner));
    const ids = stored.body.data.customers.map((row) => row.id);
    assert.ok(ids.includes("c_other"));
    assert.ok(ids.includes("c_stale"));
  });

  it("keeps an edit and a concurrent add", async () => {
    const loaded = await request(app).get("/api/boutique/state").set(authHeader(owner));
    const seeded = await request(app)
      .put("/api/boutique/state")
      .set(authHeader(owner))
      .send({
        ...loaded.body.data,
        customers: [
          ...loaded.body.data.customers,
          {
            id: "c_edit",
            name: "Original Name",
            phone: "9811100005",
            address: "Old street",
            assignedStaffId: String(staff._id),
            createdByStaffId: String(staff._id),
          },
        ],
        base: loaded.body.data,
      });
    const base = seeded.body.data;
    const editSave = request(app)
      .put("/api/boutique/state")
      .set(authHeader(staff))
      .send({
        ...base,
        customers: base.customers.map((row) =>
          row.id === "c_edit" ? { ...row, address: "New street" } : row
        ),
        base,
      });
    const addSave = request(app)
      .put("/api/boutique/state")
      .set(authHeader(owner))
      .send({
        ...base,
        customers: [...base.customers, { id: "c_added", name: "Added Later", phone: "9811100006" }],
        base,
      });
    const [editRes, addRes] = await Promise.all([editSave, addSave]);
    assert.equal(editRes.status, 200);
    assert.equal(addRes.status, 200);
    const stored = await request(app).get("/api/boutique/state").set(authHeader(owner));
    const edited = stored.body.data.customers.find((row) => row.id === "c_edit");
    assert.equal(edited.address, "New street");
    assert.ok(stored.body.data.customers.some((row) => row.id === "c_added"));
  });

  it("deletes a customer when the client sends the matching base", async () => {
    const loaded = await request(app).get("/api/boutique/state").set(authHeader(owner));
    const seeded = await request(app)
      .put("/api/boutique/state")
      .set(authHeader(owner))
      .send({
        ...loaded.body.data,
        customers: [
          ...loaded.body.data.customers,
          { id: "c_delete", name: "Remove Me", phone: "9811100007" },
        ],
        visits: [
          ...loaded.body.data.visits,
          { id: "v_delete", customerId: "c_delete", visitDate: new Date().toISOString(), sales: [] },
        ],
        base: loaded.body.data,
      });
    const deleted = await request(app)
      .put("/api/boutique/state")
      .set(authHeader(owner))
      .send({
        ...seeded.body.data,
        customers: seeded.body.data.customers.filter((row) => row.id !== "c_delete"),
        visits: seeded.body.data.visits.filter((row) => row.id !== "v_delete"),
        base: seeded.body.data,
      });
    assert.equal(deleted.status, 200);
    assert.equal(
      deleted.body.data.customers.some((row) => row.id === "c_delete"),
      false
    );
    assert.equal(
      deleted.body.data.visits.some((row) => row.id === "v_delete"),
      false
    );
    assert.ok(deleted.body.data.customers.some((row) => row.email === "buyer@example.com"));
  });

  it("does not let staff delete a customer", async () => {
    const loaded = await request(app).get("/api/boutique/state").set(authHeader(owner));
    const seeded = await request(app)
      .put("/api/boutique/state")
      .set(authHeader(owner))
      .send({
        ...loaded.body.data,
        customers: [
          ...loaded.body.data.customers,
          {
            id: "c_keep",
            name: "Keep Me",
            phone: "9811100009",
            assignedStaffId: String(staff._id),
            createdByStaffId: String(staff._id),
          },
        ],
        visits: [
          ...loaded.body.data.visits,
          {
            id: "v_keep",
            customerId: "c_keep",
            visitDate: new Date().toISOString(),
            assistingStaffId: String(staff._id),
            sales: [],
          },
        ],
        base: loaded.body.data,
      });
    const staffLoaded = await request(app).get("/api/boutique/state").set(authHeader(staff));
    const deleted = await request(app)
      .put("/api/boutique/state")
      .set(authHeader(staff))
      .send({
        ...staffLoaded.body.data,
        customers: staffLoaded.body.data.customers.filter((row) => row.id !== "c_keep"),
        visits: staffLoaded.body.data.visits.filter((row) => row.id !== "v_keep"),
        base: staffLoaded.body.data,
      });
    assert.equal(deleted.status, 200);
    const stored = await BoutiquePortalState.findOne({ key: "default" }).lean();
    assert.ok(stored.customers.some((row) => row.id === "c_keep"));
    assert.ok(stored.visits.some((row) => row.id === "v_keep"));
    assert.equal(seeded.status, 200);
  });

  it("does not let a website import clobber a concurrent walk-in save", async (t) => {
    const loaded = await request(app).get("/api/boutique/state").set(authHeader(owner));
    const base = loaded.body.data;
    const importedId = base.customers[0].id;
    const extra = await createUser({
      role: "user",
      email: "newbuyer@example.com",
      name: "New Buyer",
      mobile: "9876500000",
    });
    await Order.create({
      orderNumber: "SW-1002",
      user: extra._id,
      items: [{ product: watch._id, name: "Tissot PRX", quantity: 1, price: 30000 }],
      subtotal: 30000,
      total: 30000,
      paymentStatus: "paid",
      orderStatus: "confirmed",
      paidAt: new Date("2026-12-02T10:00:00.000Z"),
    });

    // Land a staff save after the import has read state and before it writes.
    const original = BoutiquePortalState.findOneAndUpdate.bind(BoutiquePortalState);
    let raced = null;
    t.mock.method(BoutiquePortalState, "findOneAndUpdate", async (...args) => {
      if (!raced) {
        raced = "started";
        raced = await request(app)
          .put("/api/boutique/state")
          .set(authHeader(staff))
          .send({
            ...base,
            customers: [
              ...base.customers,
              { id: "c_race", name: "Race Walk In", phone: "9811100008" },
            ],
            base,
          });
      }
      return original(...args);
    });

    const imported = await request(app).get("/api/boutique/state").set(authHeader(owner));
    assert.equal(raced.status, 200);
    assert.equal(imported.status, 200);
    const stored = await BoutiquePortalState.findOne({ key: "default" }).lean();
    assert.ok(stored.customers.some((row) => row.id === "c_race"));
    assert.equal(stored.customers.find((row) => row.id === importedId).assignedStaffId, null);
    const added = stored.customers.filter((row) => row.email === "newbuyer@example.com");
    assert.equal(added.length, 1);
    assert.ok(stored.visits.some((row) => row.customerId === added[0].id));
  });
});
