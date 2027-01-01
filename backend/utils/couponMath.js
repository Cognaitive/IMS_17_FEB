const HNY10_CODE = "HNY10";
const HNY10_PERCENT = 10;
const HNY10_MAX_DISCOUNT = 2000;

function roundInr(value) {
  return Math.round((Number(value) || 0) * 100) / 100;
}

function normalizeCouponCode(code) {
  return String(code || "").trim().toUpperCase();
}

function isHny10(code) {
  return normalizeCouponCode(code) === HNY10_CODE;
}

/**
 * Product-subtotal discount. Shipping is never part of the eligible base.
 * HNY10 is always 10% of eligible amount, capped at ₹2000, even if
 * the stored coupon document is later edited.
 */
function computeCouponDiscount({ coupon, eligibleAmount }) {
  const eligible = roundInr(Math.max(0, Number(eligibleAmount) || 0));
  if (!coupon || eligible <= 0) return 0;

  const code = normalizeCouponCode(coupon.code);
  let discount = 0;

  if (isHny10(code)) {
    discount = eligible * (HNY10_PERCENT / 100);
    discount = Math.min(discount, HNY10_MAX_DISCOUNT);
  } else if (coupon.discountType === "fixed") {
    discount = Math.min(Number(coupon.discountValue) || 0, eligible);
  } else {
    discount = eligible * ((Number(coupon.discountPercentage) || 0) / 100);
    const maxCap = Number(coupon.maxDiscountAmount) || 0;
    if (maxCap > 0) discount = Math.min(discount, maxCap);
  }

  discount = roundInr(discount);
  if (discount > eligible) discount = eligible;
  if (discount < 0) discount = 0;
  return discount;
}

function hny10CouponDoc() {
  return {
    code: HNY10_CODE,
    discountPercentage: HNY10_PERCENT,
    discountType: "percentage",
    discountValue: HNY10_PERCENT,
    maxDiscountAmount: HNY10_MAX_DISCOUNT,
    method: "code",
    eligibility: "all",
    appliesTo: "all",
    minOrderAmount: 0,
    // 31 Jan 2027 23:59:59 IST — coupon schema requires validUntil
    validUntil: new Date("2027-01-31T18:29:59.000Z"),
    isActive: true,
  };
}

module.exports = {
  HNY10_CODE,
  HNY10_PERCENT,
  HNY10_MAX_DISCOUNT,
  roundInr,
  normalizeCouponCode,
  isHny10,
  computeCouponDiscount,
  hny10CouponDoc,
};
