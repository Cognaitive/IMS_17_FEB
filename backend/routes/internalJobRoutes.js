const crypto = require("crypto");
const express = require("express");
const { runMismatchQueueJob } = require("../jobs/mismatchQueue");

const router = express.Router();

function tokenOk(provided, expected) {
  const a = Buffer.from(String(provided || ""));
  const b = Buffer.from(String(expected || ""));
  if (!a.length || a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

// Shared secret, not a staff JWT. The in-process daily schedule does not use this.
router.post("/mismatch-queue/run", async (req, res) => {
  const expected = process.env.MISMATCH_QUEUE_TOKEN || "";
  if (!expected) {
    return res.status(503).json({
      success: false,
      message: "Mismatch queue token is not configured",
    });
  }
  if (!tokenOk(req.get("x-cron-token"), expected)) {
    return res.status(401).json({ success: false, message: "Unauthorized" });
  }

  try {
    const data = await runMismatchQueueJob({ trigger: "http" });
    res.json({ success: true, data });
  } catch (error) {
    console.error("[mismatch-queue] http run failed:", error);
    res.status(500).json({
      success: false,
      message: error.message || "Mismatch queue run failed",
    });
  }
});

module.exports = router;
