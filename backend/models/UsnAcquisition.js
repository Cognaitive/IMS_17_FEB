const mongoose = require("mongoose");

/**
 * Acquisition history for Longines / Rado / Tissot USNs.
 * Survives sold → rebuy cycles (availableUsns stays string[]; this keeps dates).
 *
 * source: stock_excel | purchase_invoice | manual | busy_sync | other
 */
const usnAcquisitionSchema = new mongoose.Schema(
  {
    product: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Product",
      required: true,
      index: true,
    },
    brand: { type: String, trim: true, default: "", index: true },
    sku: { type: String, trim: true, default: "", index: true },
    usn: { type: String, trim: true, required: true, index: true },

    acquiredAt: { type: Date, required: true, index: true },
    source: { type: String, trim: true, default: "manual", index: true },
    invoiceNo: { type: String, trim: true, default: "" },
    note: { type: String, trim: true, default: "" },
  },
  { timestamps: true }
);

// One acquisition row per product+usn+source (idempotent imports / backfills).
usnAcquisitionSchema.index(
  { product: 1, usn: 1, source: 1 },
  { unique: true }
);
usnAcquisitionSchema.index({ product: 1, usn: 1, acquiredAt: -1 });

module.exports = mongoose.model("UsnAcquisition", usnAcquisitionSchema);
