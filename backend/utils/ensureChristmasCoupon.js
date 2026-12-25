const Coupon = require("../models/Coupon");
const { christmas10CouponDoc, CHRISTMAS10_CODE } = require("./couponMath");

async function ensureChristmasCoupon() {
  const doc = christmas10CouponDoc();
  await Coupon.findOneAndUpdate(
    { code: CHRISTMAS10_CODE },
    { $set: doc },
    { upsert: true, new: true, setDefaultsOnInsert: true }
  );
}

module.exports = { ensureChristmasCoupon };
