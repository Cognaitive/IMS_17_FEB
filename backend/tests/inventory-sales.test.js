const { describe, it, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const { app, request, startDb, stopDb, clearDb, createUser, authHeader } = require("./setup");
const { Product } = require("../models/Product");
const ActivityLog = require("../models/ActivityLog");
const { istDateKey, istMidnight, istParts } = require("../utils/istDates");

describe("inventory sales from the activity log", () => {
  let owner;
  let admin;
  let staff;
  let watch;

  before(startDb);
  after(stopDb);
  beforeEach(async () => {
    await clearDb();
    owner = await createUser({ role: "Owner" });
    admin = await createUser({ role: "admin" });
    staff = await createUser({ role: "staff" });
    watch = await Product.create({
      brand: "Tissot",
      sku: "T-100",
      title: "Tissot PRX",
      price: 10000,
      inventory: 2,
      availableUsns: ["USN-1"],
    });
  });

  const log = (fields) =>
    ActivityLog.create({
      actionType: "UPDATE",
      entityType: "PRODUCT",
      brand: watch.brand,
      sku: watch.sku,
      productId: watch._id,
      adminId: owner._id,
      adminName: owner.name,
      adminEmail: owner.email,
      ...fields,
    });

  it("is open to owner and admin only", async () => {
    assert.equal((await request(app).get("/api/owner/inventory-sales")).status, 401);
    assert.equal(
      (await request(app).get("/api/owner/inventory-sales").set(authHeader(staff))).status,
      403
    );
    assert.equal(
      (await request(app).get("/api/owner/inventory-sales").set(authHeader(admin))).status,
      200
    );
    assert.equal(
      (await request(app).get("/api/owner/inventory-sales").set(authHeader(owner))).status,
      200
    );
  });

  it("sums inventory decreases per IST day across the whole log", async () => {
    const { y, m, d } = istParts(new Date());
    const today = istMidnight(y, m, d);
    const yesterday = new Date(today.getTime() - 24 * 60 * 60 * 1000);
    const older = new Date(today.getTime() - 3 * 24 * 60 * 60 * 1000);

    await log({
      actionType: "CREATE",
      createdAt: older,
      changes: null,
    });
    await log({
      createdAt: yesterday,
      changes: { inventory: { old: 4, new: 1 }, price: { old: 10000, new: 8000 } },
    });
    await log({
      createdAt: today,
      changes: { inventory: { old: 1, new: 4 } },
    });
    await log({
      createdAt: today,
      metadata: { blocked: true },
      changes: { inventory: { old: 9, new: 0 } },
    });
    await log({
      createdAt: new Date(today.getTime() + 60 * 1000),
      changes: null,
      metadata: { previousInventory: 3, newInventory: 1 },
    });
    await log({
      createdAt: new Date(today.getTime() + 120 * 1000),
      changes: { inventory: { old: 50, new: 1 } },
    });

    const res = await request(app).get("/api/owner/inventory-sales").set(authHeader(owner));
    assert.equal(res.status, 200);
    const data = res.body.data;
    const yKey = istDateKey(yesterday);
    const tKey = istDateKey(today);
    const oKey = istDateKey(older);

    assert.equal(data.history.firstDay, oKey);
    assert.equal(data.history.lastDay, tKey);
    assert.equal(data.history.calendarDays, 4);
    assert.equal(data.days[0].date, oKey);
    assert.equal(data.days[0].units, 0);
    assert.equal(data.days.at(-1).date, tKey);

    const yRow = data.days.find((row) => row.date === yKey);
    const tRow = data.days.find((row) => row.date === tKey);
    // Yesterday: 3 units at the new price on the log (8000), not the product price.
    assert.equal(yRow.units, 3);
    assert.equal(yRow.value, 24000);
    // Today: metadata drop of 2 at product price 10000, plus a large 49. Increase and blocked are out.
    assert.equal(tRow.units, 51);
    assert.equal(tRow.value, 20000 + 49 * 10000);
    assert.equal(tRow.largeEvents, 1);
    assert.equal(data.totals.units, 54);
    assert.equal(data.totals.events, 3);
    assert.equal(data.totals.largeUnits, 49);
    assert.equal(data.history.daysWithSales, 2);
  });

  it("writes an activity log when Mark USN sold decreases inventory", async () => {
    const res = await request(app)
      .post(`/api/products/${watch._id}/usn-sales`)
      .set(authHeader(owner))
      .send({ usns: ["USN-1"] });
    assert.equal(res.status, 200);
    assert.equal(res.body.data.inventoryDecremented, 1);

    let row = null;
    for (let i = 0; i < 20 && !row; i += 1) {
      row = await ActivityLog.findOne({ "metadata.source": "usn_sale", productId: watch._id }).lean();
      if (!row) await new Promise((r) => setTimeout(r, 25));
    }
    assert.ok(row, "expected a USN sale activity log");
    assert.deepEqual(row.changes.inventory, { old: 2, new: 1 });
    assert.equal(row.metadata.price, 10000);
    assert.equal(row.adminEmail, owner.email);

    const sales = await request(app).get("/api/owner/inventory-sales").set(authHeader(owner));
    assert.equal(sales.body.data.totals.units, 1);
    assert.equal(sales.body.data.totals.value, 10000);
  });
});
