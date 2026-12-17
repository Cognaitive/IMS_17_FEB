const MismatchReport = require("../models/MismatchReport");
const JobRun = require("../models/JobRun");

const JOB_KEY = "mismatch-queue-daily";
const IST = "Asia/Kolkata";
const LOCK_MS = 60 * 60 * 1000;
const HARD_CAP = 50;

let scheduleStarted = false;
let cachedActor = null;

function scheduleDisabled() {
  const raw = String(process.env.MISMATCH_QUEUE_SCHEDULE || "")
    .trim()
    .toLowerCase();
  return (
    raw === "off" ||
    raw === "false" ||
    raw === "0" ||
    process.env.NODE_ENV === "test"
  );
}

function clockPart(raw, fallback, max) {
  if (raw == null || String(raw).trim() === "") return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 0 || n > max) return fallback;
  return n;
}

function scheduleClock() {
  return {
    hour: clockPart(process.env.MISMATCH_QUEUE_HOUR, 6, 23),
    minute: clockPart(process.env.MISMATCH_QUEUE_MINUTE, 0, 59),
  };
}

function configuredLimit() {
  const raw = process.env.MISMATCH_QUEUE_LIMIT;
  if (raw == null || String(raw).trim() === "") return HARD_CAP;
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0) return HARD_CAP;
  return Math.min(HARD_CAP, n);
}

function istParts(now) {
  const fmt = new Intl.DateTimeFormat("en-US", {
    timeZone: IST,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });
  const bag = {};
  for (const part of fmt.formatToParts(now)) {
    if (part.type !== "literal") bag[part.type] = part.value;
  }
  let hour = Number(bag.hour);
  if (hour === 24) hour = 0;
  return {
    year: Number(bag.year),
    month: Number(bag.month),
    day: Number(bag.day),
    hour,
    minute: Number(bag.minute),
    second: Number(bag.second),
  };
}

/**
 * True when today's slot has passed and the previous run was before that slot.
 * A missing last run (first boot after deploy) is not a miss — wait for the next slot.
 */
function missedTodaySlot(now, lastFinishedAt, hour = 6, minute = 0) {
  if (!lastFinishedAt) return false;
  const p = istParts(now);
  const nowAsUtc = Date.UTC(
    p.year,
    p.month - 1,
    p.day,
    p.hour,
    p.minute,
    p.second
  );
  const todaySlot = Date.UTC(p.year, p.month - 1, p.day, hour, minute, 0);
  if (nowAsUtc < todaySlot) return false;
  const last = istParts(new Date(lastFinishedAt));
  const lastAsUtc = Date.UTC(
    last.year,
    last.month - 1,
    last.day,
    last.hour,
    last.minute,
    last.second
  );
  return lastAsUtc < todaySlot;
}

/** Milliseconds until the next hour:minute in Asia/Kolkata. Never returns a past slot. */
function msUntilNextMismatchQueueRun(now = new Date(), hour = 6, minute = 0) {
  const p = istParts(now);
  const nowAsUtc = Date.UTC(
    p.year,
    p.month - 1,
    p.day,
    p.hour,
    p.minute,
    p.second
  );
  let target = Date.UTC(p.year, p.month - 1, p.day, hour, minute, 0);
  if (nowAsUtc >= target) target += 24 * 60 * 60 * 1000;
  return target - nowAsUtc;
}

function armMismatchQueueSchedule() {
  const { hour, minute } = scheduleClock();
  const delay = msUntilNextMismatchQueueRun(new Date(), hour, minute);
  const nextAt = new Date(Date.now() + delay).toISOString();
  console.log(
    `[mismatch-queue] next run ${nextAt} (${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")} Asia/Kolkata)`
  );
  const timer = setTimeout(async function tick() {
    try {
      await runMismatchQueueJob({ trigger: "schedule" });
    } catch (err) {
      console.error("[mismatch-queue] scheduled run failed:", err);
    }
    armMismatchQueueSchedule();
  }, delay);
  if (typeof timer.unref === "function") timer.unref();
}

function startMismatchQueueSchedule() {
  if (scheduleStarted) return;
  if (scheduleDisabled()) {
    if (process.env.NODE_ENV !== "test") {
      console.log("[mismatch-queue] daily schedule is off");
    }
    return;
  }
  scheduleStarted = true;
  armMismatchQueueSchedule();
  setImmediate(async () => {
    try {
      const { hour, minute } = scheduleClock();
      const state = await JobRun.findOne({ key: JOB_KEY })
        .select("lastFinishedAt")
        .lean();
      if (!missedTodaySlot(new Date(), state?.lastFinishedAt, hour, minute)) {
        return;
      }
      console.log("[mismatch-queue] missed today's slot; running now");
      await runMismatchQueueJob({ trigger: "schedule-catchup" });
    } catch (err) {
      console.error("[mismatch-queue] catch-up check failed:", err);
    }
  });
}

async function acquireLock(now) {
  const until = new Date(now.getTime() + LOCK_MS);
  const held = await JobRun.findOneAndUpdate(
    {
      key: JOB_KEY,
      $or: [{ lockedUntil: { $lte: now } }, { lockedUntil: null }],
    },
    { $set: { lockedUntil: until, lastStartedAt: now } },
    { new: true }
  );
  if (held) return held;
  try {
    return await JobRun.create({
      key: JOB_KEY,
      lockedUntil: until,
      lastStartedAt: now,
    });
  } catch (err) {
    if (err && err.code === 11000) return null;
    throw err;
  }
}

async function releaseLock(counts) {
  await JobRun.updateOne(
    { key: JOB_KEY },
    {
      $set: {
        lockedUntil: new Date(0),
        lastFinishedAt: new Date(),
        lastCounts: counts,
      },
    }
  );
}

async function refreshLock(now) {
  await JobRun.updateOne(
    { key: JOB_KEY },
    { $set: { lockedUntil: new Date(now.getTime() + LOCK_MS) } }
  );
}

async function queueActor(report) {
  if (!cachedActor) {
    const User = require("../models/User");
    const found = await User.findOne({
      role: { $in: ["owner", "Owner", "admin", "Admin"] },
    })
      .sort({ createdAt: 1 })
      .select("email")
      .lean();
    if (found) cachedActor = found;
  }
  const id = cachedActor?._id || report.reporterId;
  return {
    id,
    _id: id,
    name: "Daily mismatch queue",
    email: cachedActor?.email || report.reporterEmail || "",
    role: "owner",
  };
}

/**
 * Same path as the queue Apply button: unwrap/scrape/update images via
 * reportProductMismatch with confirm:true. Does not publish the product.
 */
async function applyQueuedMismatchReport(report) {
  const { applyMismatchReport } = require("../controllers/mismatchReportController");
  const user = await queueActor(report);
  return new Promise((resolve, reject) => {
    let statusCode = 200;
    const req = {
      params: { id: String(report._id) },
      body: {},
      user,
    };
    const res = {
      status(code) {
        statusCode = code;
        return this;
      },
      json(body) {
        resolve({ statusCode, body });
      },
    };
    Promise.resolve(applyMismatchReport(req, res)).catch(reject);
  });
}

function reasonFromOutcome(outcome) {
  const body = outcome?.body || {};
  const reason =
    body.data?.errorMessage || body.message || "Could not apply automatically";
  return String(reason).replace(/\s+/g, " ").trim().slice(0, 2000);
}

async function selectPendingBatch(limit) {
  return MismatchReport.find({
    status: { $in: ["pending", "proposed"] },
    kind: { $ne: "usn_sale" },
    autoAttemptedAt: null,
  })
    .sort({ createdAt: -1, _id: -1 })
    .limit(limit)
    .select("_id sku createdAt");
}

/**
 * Apply up to `limit` listing rows that are still pending and have not been
 * attempted by this job. Applied rows are excluded. Real failures stay pending
 * with errorMessage. Idempotent across overlapping runs via the job lock and
 * autoAttemptedAt.
 */
async function runMismatchQueueJob(options = {}) {
  const trigger = options.trigger || "manual";
  const limit = Math.min(
    HARD_CAP,
    Math.max(1, options.limit || configuredLimit())
  );
  const applyReport = options.applyReport || applyQueuedMismatchReport;
  const now = options.now instanceof Date ? options.now : new Date();

  const lock = await acquireLock(now);
  if (!lock) {
    console.log(`[mismatch-queue] ${trigger} skipped: already running`);
    return { ran: false, reason: "already running", trigger };
  }

  const counts = {
    ran: true,
    trigger,
    limit,
    selected: 0,
    applied: 0,
    leftPending: 0,
    skipped: 0,
  };

  try {
    const batch = await selectPendingBatch(limit);
    counts.selected = batch.length;
    console.log(
      `[mismatch-queue] ${trigger} start limit=${limit} selected=${batch.length}`
    );

    for (const row of batch) {
      await refreshLock(new Date());
      const claimed = await MismatchReport.findOneAndUpdate(
        {
          _id: row._id,
          status: { $in: ["pending", "proposed"] },
          autoAttemptedAt: null,
        },
        { $set: { autoAttemptedAt: new Date() } },
        { new: true }
      );
      if (!claimed) {
        counts.skipped += 1;
        continue;
      }

      let outcome = null;
      try {
        outcome = await applyReport(claimed);
      } catch (err) {
        outcome = {
          statusCode: 500,
          body: { success: false, message: err.message || "Could not apply automatically" },
        };
        console.error(
          `[mismatch-queue] ${claimed.sku || claimed._id} apply threw:`,
          err.message || err
        );
      }

      const fresh = await MismatchReport.findById(claimed._id);
      if (!fresh) {
        counts.skipped += 1;
        continue;
      }
      if (fresh.status === "applied") {
        counts.applied += 1;
        console.log(`[mismatch-queue] ${claimed.sku || claimed._id} applied`);
        continue;
      }

      counts.leftPending += 1;
      if (
        (fresh.status === "pending" || fresh.status === "proposed") &&
        !fresh.errorMessage
      ) {
        fresh.errorMessage = reasonFromOutcome(outcome);
        await fresh.save();
      }
      console.log(
        `[mismatch-queue] ${fresh.sku || fresh._id} pending: ${String(fresh.errorMessage || reasonFromOutcome(outcome)).slice(0, 160)}`
      );
    }

    console.log(
      `[mismatch-queue] ${trigger} done selected=${counts.selected} applied=${counts.applied} leftPending=${counts.leftPending} skipped=${counts.skipped}`
    );
    return counts;
  } finally {
    await releaseLock(counts);
  }
}

module.exports = {
  startMismatchQueueSchedule,
  runMismatchQueueJob,
  msUntilNextMismatchQueueRun,
  missedTodaySlot,
  scheduleClock,
  configuredLimit,
  HARD_CAP,
};
