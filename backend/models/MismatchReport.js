const mongoose = require("mongoose");

const mismatchReportSchema = new mongoose.Schema(
  {
    productId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Product",
      required: function productRequired() {
        return this.kind !== "usn_sale";
      },
      index: true,
    },
    sku: { type: String, trim: true, default: "", index: true },
    brand: { type: String, trim: true, default: "", index: true },
    title: { type: String, trim: true, default: "" },
    competitorUrl: {
      type: String,
      trim: true,
      required: function competitorUrlRequired() {
        return this.kind !== "usn_sale";
      },
    },
    note: { type: String, trim: true, default: "" },
    // listing = competitor PDP report. usn_sale = staff sale the USN could not take.
    kind: {
      type: String,
      enum: ["listing", "usn_sale"],
      default: "listing",
      index: true,
    },
    usn: { type: String, trim: true, default: "" },
    reason: { type: String, trim: true, default: "" },
    requestedSoldAt: { type: Date, default: null },
    reporterId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },
    reporterName: { type: String, trim: true, default: "" },
    reporterEmail: { type: String, trim: true, default: "" },
    status: {
      type: String,
      enum: ["pending", "proposed", "applied", "failed"],
      default: "pending",
      index: true,
    },
    isPublished: { type: Boolean, default: false },
    proposal: { type: mongoose.Schema.Types.Mixed, default: null },
    beforeAfter: { type: mongoose.Schema.Types.Mixed, default: null },
    errorMessage: { type: String, trim: true, default: "" },
    // Set when the daily job has attempted this row. Failures stay pending
    // with errorMessage; the stamp stops the next run from applying them again.
    autoAttemptedAt: { type: Date, default: null },
    appliedAt: { type: Date, default: null },
    appliedById: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },
    appliedByName: { type: String, trim: true, default: "" },
  },
  { timestamps: true }
);

mismatchReportSchema.index({ status: 1, createdAt: -1 });
mismatchReportSchema.index({ status: 1, autoAttemptedAt: 1, createdAt: -1 });
mismatchReportSchema.index({ createdAt: -1 });
mismatchReportSchema.index({ kind: 1, status: 1, sku: 1, usn: 1 });

module.exports = mongoose.model("MismatchReport", mismatchReportSchema);
