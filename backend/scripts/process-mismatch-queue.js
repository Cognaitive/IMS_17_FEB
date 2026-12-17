#!/usr/bin/env node
/**
 * One-shot mismatch queue run.
 *
 * Production does not need this. The API process runs the same job every day
 * at 06:00 Asia/Kolkata. Use this only when MISMATCH_QUEUE_SCHEDULE=off.
 *
 * Crontab (host clock UTC; 06:00 IST = 00:30 UTC):
 *   30 0 * * * cd /path/to/backend && /usr/bin/node scripts/process-mismatch-queue.js
 *
 * Or the protected endpoint:
 *   curl -fsS -X POST -H "x-cron-token: $MISMATCH_QUEUE_TOKEN" \
 *     https://ims5june-armfy.ondigitalocean.app/api/internal/mismatch-queue/run
 */
const path = require("path");
require("dotenv").config({ path: path.join(__dirname, "..", ".env") });

const mongoose = require("mongoose");
const connectDB = require("../config/database");
const { runMismatchQueueJob } = require("../jobs/mismatchQueue");

async function main() {
  await connectDB();
  const result = await runMismatchQueueJob({ trigger: "script" });
  console.log(JSON.stringify(result));
  await mongoose.disconnect();
  process.exit(0);
}

main().catch(async (err) => {
  console.error("[mismatch-queue] script failed:", err);
  try {
    await mongoose.disconnect();
  } catch {
    /* ignore */
  }
  process.exit(1);
});
