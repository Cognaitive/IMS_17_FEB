const mongoose = require("mongoose");

/**
 * Sold USN history for Longines / Rado / Tissot.
 * Query by product, usn, order, or date — “which USNs were sold?”
 */
const usnSaleSchema = new mongoose.Schema(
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

    order: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Order",
      default: null,
      index: true,
    },
    orderNumber: { type: String, trim: true, default: "" },
    // store_order | ims_sale | stock_sheet_reconcile | other
    source: { type: String, trim: true, default: "store_order" },

    // Copied from UsnAcquisition at sale time (survives after USN leaves availableUsns)
    acquiredAt: { type: Date, default: null, index: true },

    soldAt: { type: Date, default: Date.now, index: true },
    soldBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
      index: true,
    },
    soldByName: { type: String, trim: true, default: "" },
    soldByEmail: { type: String, trim: true, default: "" },

    // Soft void when order cancelled after USNs were recorded
    voided: { type: Boolean, default: false, index: true },
    voidedAt: { type: Date, default: null },
  },
  { timestamps: true }
);

usnSaleSchema.index({ product: 1, usn: 1, soldAt: -1 });
usnSaleSchema.index({ order: 1, usn: 1 });

module.exports = mongoose.model("UsnSale", usnSaleSchema);
