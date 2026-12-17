const { describe, it, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const mongoose = require("mongoose");
const {
  app,
  request,
  startDb,
  stopDb,
  clearDb,
  createUser,
} = require("./setup");
const MismatchReport = require("../models/MismatchReport");
const {
  runMismatchQueueJob,
  msUntilNextMismatchQueueRun,
  missedTodaySlot,
  scheduleClock,
} = require("../jobs/mismatchQueue");

function listing(reporter, extra = {}) {
  return {
    productId: new mongoose.Types.ObjectId(),
    sku: extra.sku || "SKU-1",
    competitorUrl: "https://www.tatacliq.com/p/example",
    reporterId: reporter._id,
    kind: "listing",
    status: "pending",
    note: "pasted link",
    ...extra,
  };
}

describe("mismatch queue schedule", () => {
  it("waits until 06:00 IST later the same day", () => {
    const now = new Date("2026-12-17T00:00:00.000Z");
    const next = new Date(now.getTime() + msUntilNextMismatchQueueRun(now, 6, 0));
    assert.equal(next.toISOString(), "2026-12-17T00:30:00.000Z");
  });

  it("rolls to the next day after 06:00 IST", () => {
    const now = new Date("2026-12-17T10:00:00.000Z");
    const next = new Date(now.getTime() + msUntilNextMismatchQueueRun(now, 6, 0));
    assert.equal(next.toISOString(), "2026-12-18T00:30:00.000Z");
  });

  it("does not treat the first boot as a missed run", () => {
    const now = new Date("2026-12-17T10:00:00.000Z");
    assert.equal(missedTodaySlot(now, null, 6, 0), false);
    assert.equal(
      missedTodaySlot(now, new Date("2026-12-16T00:30:00.000Z"), 6, 0),
      true
    );
    assert.equal(
      missedTodaySlot(now, new Date("2026-12-17T00:40:00.000Z"), 6, 0),
      false
    );
    assert.equal(
      missedTodaySlot(
        new Date("2026-12-17T00:00:00.000Z"),
        new Date("2026-12-16T00:30:00.000Z"),
        6,
        0
      ),
      false
    );
  });

  it("reads the hour and minute from the environment", () => {
    process.env.MISMATCH_QUEUE_HOUR = "7";
    process.env.MISMATCH_QUEUE_MINUTE = "15";
    try {
      assert.deepEqual(scheduleClock(), { hour: 7, minute: 15 });
    } finally {
      delete process.env.MISMATCH_QUEUE_HOUR;
      delete process.env.MISMATCH_QUEUE_MINUTE;
    }
  });
});

describe("mismatch queue job", () => {
  before(async () => {
    await startDb();
  });
  after(async () => {
    await stopDb();
  });
  beforeEach(async () => {
    await clearDb();
  });

  it("applies newest pending listing rows and skips applied, attempted, and USN rows", async () => {
    const reporter = await createUser({ role: "staff" });
    const older = await MismatchReport.create(listing(reporter, { sku: "OLD" }));
    const newer = await MismatchReport.create(listing(reporter, { sku: "NEW" }));
    const applied = await MismatchReport.create(
      listing(reporter, { sku: "DONE", status: "applied" })
    );
    const attempted = await MismatchReport.create(
      listing(reporter, {
        sku: "TRIED",
        autoAttemptedAt: new Date("2026-12-01T00:00:00.000Z"),
        errorMessage: "still broken",
      })
    );
    const usn = await MismatchReport.create({
      kind: "usn_sale",
      sku: "USN-SKU",
      usn: "U1",
      reporterId: reporter._id,
      status: "pending",
      reason: "USN not available",
    });

    const seen = [];
    const result = await runMismatchQueueJob({
      trigger: "test",
      limit: 1,
      applyReport: async (report) => {
        seen.push(report.sku);
        await MismatchReport.updateOne(
          { _id: report._id },
          { $set: { status: "applied", errorMessage: "" } }
        );
        return { statusCode: 200, body: { success: true } };
      },
    });

    assert.equal(result.ran, true);
    assert.equal(result.selected, 1);
    assert.equal(result.applied, 1);
    assert.deepEqual(seen, ["NEW"]);
    assert.equal((await MismatchReport.findById(newer._id)).status, "applied");
    assert.equal((await MismatchReport.findById(older._id)).status, "pending");
    assert.equal((await MismatchReport.findById(older._id)).autoAttemptedAt, null);
    assert.equal((await MismatchReport.findById(applied._id)).status, "applied");
    assert.equal((await MismatchReport.findById(attempted._id)).status, "pending");
    assert.equal((await MismatchReport.findById(usn._id)).status, "pending");
    assert.equal((await MismatchReport.findById(usn._id)).autoAttemptedAt, null);
  });

  it("leaves a real failure pending with its error and does not retry it", async () => {
    const reporter = await createUser({ role: "staff" });
    const row = await MismatchReport.create(
      listing(reporter, {
        sku: "FAIL",
        errorMessage: "tatacliq: PDP had no product data",
      })
    );
    let calls = 0;
    const applyReport = async () => {
      calls += 1;
      return {
        statusCode: 200,
        body: {
          success: true,
          queued: true,
          message: "Queued — Tata page had no product data",
        },
      };
    };

    const first = await runMismatchQueueJob({
      trigger: "test",
      applyReport,
    });
    const after = await MismatchReport.findById(row._id);
    assert.equal(first.leftPending, 1);
    assert.equal(first.applied, 0);
    assert.equal(after.status, "pending");
    assert.equal(after.errorMessage, "tatacliq: PDP had no product data");
    assert.ok(after.autoAttemptedAt);

    const second = await runMismatchQueueJob({ trigger: "test", applyReport });
    assert.equal(second.selected, 0);
    assert.equal(calls, 1);
  });

  it("records an error when the apply path did not", async () => {
    const reporter = await createUser({ role: "staff" });
    const row = await MismatchReport.create(listing(reporter, { sku: "EMPTY" }));
    await runMismatchQueueJob({
      trigger: "test",
      applyReport: async () => ({
        statusCode: 404,
        body: { success: false, message: "Product not found" },
      }),
    });
    const after = await MismatchReport.findById(row._id);
    assert.equal(after.status, "pending");
    assert.equal(after.errorMessage, "Product not found");
  });

  it("does not overlap two runs", async () => {
    const reporter = await createUser({ role: "staff" });
    await MismatchReport.create(listing(reporter, { sku: "LOCK" }));
    let release;
    const hold = new Promise((resolve) => {
      release = resolve;
    });
    let started;
    const gate = new Promise((resolve) => {
      started = resolve;
    });
    const applyReport = async (report) => {
      started();
      await hold;
      await MismatchReport.updateOne(
        { _id: report._id },
        { $set: { status: "applied", errorMessage: "" } }
      );
      return { statusCode: 200, body: { success: true } };
    };

    const first = runMismatchQueueJob({ trigger: "test", applyReport });
    await gate;
    const second = await runMismatchQueueJob({
      trigger: "test",
      applyReport,
    });
    assert.equal(second.ran, false);
    assert.equal(second.reason, "already running");
    release();
    const finished = await first;
    assert.equal(finished.applied, 1);
  });

  it("rejects the http trigger without a token and runs it with the right token", async () => {
    delete process.env.MISMATCH_QUEUE_TOKEN;
    const missing = await request(app).post("/api/internal/mismatch-queue/run");
    assert.equal(missing.status, 503);

    process.env.MISMATCH_QUEUE_TOKEN = "queue-secret";
    try {
      const wrong = await request(app)
        .post("/api/internal/mismatch-queue/run")
        .set("x-cron-token", "nope");
      assert.equal(wrong.status, 401);

      const ok = await request(app)
        .post("/api/internal/mismatch-queue/run")
        .set("x-cron-token", "queue-secret");
      assert.equal(ok.status, 200);
      assert.equal(ok.body.success, true);
      assert.equal(ok.body.data.ran, true);
      assert.equal(ok.body.data.selected, 0);
    } finally {
      delete process.env.MISMATCH_QUEUE_TOKEN;
    }
  });
});
