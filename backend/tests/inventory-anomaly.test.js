const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const {
  detectInventoryAnomaly,
  evaluateInventoryAnomaly,
  gateInventoryWrite,
  HARD_MAX,
  SOFT_MAX,
  CODE_BLOCK,
  CODE_CONFIRM,
} = require("../utils/inventoryAnomaly");

describe("inventory anomaly detection", () => {
  it("allows normal retail quantities including mid stock 21–50", () => {
    assert.equal(detectInventoryAnomaly(0), null);
    assert.equal(detectInventoryAnomaly(1), null);
    assert.equal(detectInventoryAnomaly(14), null);
    assert.equal(detectInventoryAnomaly(21), null);
    assert.equal(detectInventoryAnomaly(24), null);
    assert.equal(detectInventoryAnomaly(40), null);
    assert.equal(detectInventoryAnomaly(SOFT_MAX), null);
    assert.equal(SOFT_MAX, 50);
  });

  it("soft-flags unusual but possible quantities (51–100)", () => {
    const a = detectInventoryAnomaly(SOFT_MAX + 1);
    assert.equal(a.level, "soft");
    assert.equal(a.code, CODE_CONFIRM);
    assert.equal(a.kind, "too_high");
    assert.match(a.message, /confirm/i);
    assert.doesNotMatch(a.message, /max allowed/i);
  });

  it("hard-blocks absurd quantities including price paste 20495", () => {
    const a = detectInventoryAnomaly(20495);
    assert.equal(a.level, "hard");
    assert.equal(a.code, CODE_BLOCK);
    assert.equal(a.maxAllowed, HARD_MAX);
    assert.match(a.message, /20495/);
    assert.match(a.message, new RegExp(String(HARD_MAX)));
  });

  it("hard-blocks when inventory equals selling price", () => {
    const a = detectInventoryAnomaly(20495, { price: 20495, oldPrice: 20495 });
    assert.equal(a.level, "hard");
    assert.equal(a.kind, "price_paste");
    assert.match(a.message, /price/i);
  });

  it("hard-blocks negative and non-integer inventory", () => {
    assert.equal(detectInventoryAnomaly(-1).kind, "negative");
    assert.equal(detectInventoryAnomaly(1.5).kind, "not_integer");
  });

  it("requires confirm for soft anomalies unless overridden", () => {
    const blocked = evaluateInventoryAnomaly(
      { inventory: SOFT_MAX + 5 },
      { confirmInventoryAnomaly: false }
    );
    assert.equal(blocked.ok, false);
    assert.equal(blocked.httpStatus, 409);

    const allowed = evaluateInventoryAnomaly(
      { inventory: SOFT_MAX + 5 },
      { confirmInventoryAnomaly: true }
    );
    assert.equal(allowed.ok, true);
    assert.equal(allowed.confirmed, true);
  });

  it("never allows hard anomalies even with confirm", () => {
    const blocked = evaluateInventoryAnomaly(
      { inventory: 20495 },
      { confirmInventoryAnomaly: true }
    );
    assert.equal(blocked.ok, false);
    assert.equal(blocked.httpStatus, 400);
  });

  it("gateInventoryWrite skips when inventory not in write", () => {
    assert.equal(gateInventoryWrite({ price: 100 }).ok, true);
  });

  it("gateInventoryWrite returns API payload on hard block", () => {
    const gate = gateInventoryWrite(
      { inventory: 20495 },
      { price: 20495 },
      {}
    );
    assert.equal(gate.ok, false);
    assert.equal(gate.httpStatus, 400);
    assert.equal(gate.payload.code, CODE_BLOCK);
    assert.match(gate.payload.message, /20495/);
  });
});
