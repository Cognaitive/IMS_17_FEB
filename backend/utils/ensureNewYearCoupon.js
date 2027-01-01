const Coupon = require("../models/Coupon");
const { hny10CouponDoc, HNY10_CODE } = require("./couponMath");

async function ensureNewYearCoupon() {
  const doc = hny10CouponDoc();
  await Coupon.findOneAndUpdate(
    { code: HNY10_CODE },
    { $set: doc },
    { upsert: true, new: true, setDefaultsOnInsert: true }
  );
  await Coupon.updateOne({ code: "CHRISTMAS10" }, { $set: { isActive: false } });
}

module.exports = { ensureNewYearCoupon };
