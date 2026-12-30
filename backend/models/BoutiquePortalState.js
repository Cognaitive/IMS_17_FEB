"use strict";

const mongoose = require("mongoose");

const boutiquePortalStateSchema = new mongoose.Schema(
  {
    key: { type: String, required: true, unique: true, default: "default" },
    revision: { type: Number, default: 1 },
    customers: { type: Array, default: [] },
    visits: { type: Array, default: [] },
    brandExperts: { type: Object, default: {} },
    staffCodes: { type: Object, default: {} },
    regSeq: { type: Number, default: 1 },
  },
  { timestamps: true }
);

module.exports = mongoose.model("BoutiquePortalState", boutiquePortalStateSchema);
