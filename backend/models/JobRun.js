const mongoose = require("mongoose");

const jobRunSchema = new mongoose.Schema(
  {
    key: { type: String, required: true, unique: true },
    lockedUntil: { type: Date, default: null },
    lastStartedAt: { type: Date, default: null },
    lastFinishedAt: { type: Date, default: null },
    lastCounts: { type: mongoose.Schema.Types.Mixed, default: null },
  },
  { timestamps: true }
);

module.exports = mongoose.model("JobRun", jobRunSchema);
