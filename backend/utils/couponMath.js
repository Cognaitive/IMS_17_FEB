const CHRISTMAS10_CODE = "CHRISTMAS10";
const CHRISTMAS10_PERCENT = 10;
const CHRISTMAS10_MAX_DISCOUNT = 2000;

function roundInr(value) {
  return Math.round((Number(value) || 0) * 100) / 100;
}

function normalizeCouponCode(code) {
  return String(code || "").trim().toUpperCase();
}

function isChristmas10(code) {
  return normalizeCouponCode(code) === CHRISTMAS10_CODE;
}

/**
 * Product-subtotal discount. Shipping is never part of the eligible base.
 * CHRISTMAS10 is always 10% of eligible amount, capped at ₹2000, even if
 * the stored coupon document is later edited.
 */
function computeCouponDiscount({ coupon, eligibleAmount }) {
  const eligible = roundInr(Math.max(0, Number(eligibleAmount) || 0));
  if (!coupon || eligible <= 0) return 0;

  const code = normalizeCouponCode(coupon.code);
  let discount = 0;

  if (isChristmas10(code)) {
    discount = eligible * (CHRISTMAS10_PERCENT / 100);
    discount = Math.min(discount, CHRISTMAS10_MAX_DISCOUNT);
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

function christmas10CouponDoc() {
  return {
    code: CHRISTMAS10_CODE,
    discountPercentage: CHRISTMAS10_PERCENT,
    discountType: "percentage",
    discountValue: CHRISTMAS10_PERCENT,
    maxDiscountAmount: CHRISTMAS10_MAX_DISCOUNT,
    method: "code",
    eligibility: "all",
    appliesTo: "all",
    minOrderAmount: 0,
    // 1 Jan 2027 23:59:59 IST
    validUntil: new Date("2027-01-01T18:29:59.000Z"),
    isActive: true,
  };
}

module.exports = {
  CHRISTMAS10_CODE,
  CHRISTMAS10_PERCENT,
  CHRISTMAS10_MAX_DISCOUNT,
  roundInr,
  normalizeCouponCode,
  isChristmas10,
  computeCouponDiscount,
  christmas10CouponDoc,
};
