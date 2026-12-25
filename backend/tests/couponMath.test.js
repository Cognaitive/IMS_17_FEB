const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { computeCouponDiscount, normalizeCouponCode } = require("../utils/couponMath");

describe("coupon math", () => {
  it("normalizes coupon codes case-insensitively", () => {
    assert.equal(normalizeCouponCode(" christmas10 "), "CHRISTMAS10");
  });

  it("gives 10% when CHRISTMAS10 is under the ₹2000 cap", () => {
    const discount = computeCouponDiscount({
      coupon: { code: "CHRISTMAS10", discountType: "percentage", discountPercentage: 50 },
      eligibleAmount: 14995,
    });
    assert.equal(discount, 1499.5);
  });

  it("caps CHRISTMAS10 at ₹2000", () => {
    const discount = computeCouponDiscount({
      coupon: { code: "christmas10", discountType: "percentage", discountPercentage: 10, maxDiscountAmount: 2000 },
      eligibleAmount: 170000,
    });
    assert.equal(discount, 2000);
  });

  it("does not discount more than the eligible amount", () => {
    const discount = computeCouponDiscount({
      coupon: { code: "FLAT", discountType: "fixed", discountValue: 5000 },
      eligibleAmount: 1200,
    });
    assert.equal(discount, 1200);
  });
});
