const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const {
  inferBrandFromSku,
  detectBrandSkuAnomaly,
  evaluateBrandSkuAnomaly,
  gateBrandSkuWrite,
  CODE_CONFIRM,
} = require("../utils/brandSkuAnomaly");

describe("brand ↔ SKU anomaly detection", () => {
  it("infers Timex from TW* / TWEG* / TW2Y*", () => {
    assert.equal(inferBrandFromSku("TW2Y99000UJ"), "Timex");
    assert.equal(inferBrandFromSku("TWEG26300"), "Timex");
    assert.equal(inferBrandFromSku("tw2y81500ik"), "Timex");
  });

  it("infers Titan from NU/NT/NL/159 prefixes", () => {
    assert.equal(inferBrandFromSku("NU95198WM01"), "Titan");
    assert.equal(inferBrandFromSku("NT1234"), "Titan");
    assert.equal(inferBrandFromSku("NL3092WM01"), "Titan");
    assert.equal(inferBrandFromSku("1593WM01"), "Titan");
  });

  it("infers Busy compact prefixes (MK/AX/AR/FS/Rado)", () => {
    assert.equal(inferBrandFromSku("MK9251I"), "Michael Kors");
    assert.equal(inferBrandFromSku("AX2458I"), "Armani Exchange");
    assert.equal(inferBrandFromSku("AR11702I"), "Emporio Armani");
    assert.equal(inferBrandFromSku("FS6106I"), "Fossil");
    assert.equal(inferBrandFromSku("R12166159"), "Rado");
  });

  it("returns null for ambiguous SKUs", () => {
    assert.equal(inferBrandFromSku("ABC123"), null);
    assert.equal(inferBrandFromSku(""), null);
  });

  it("soft-flags Timex SKU filed as Titan (the Yograj case)", () => {
    const a = detectBrandSkuAnomaly("Titan", "TW2Y99000UJ");
    assert.equal(a.level, "soft");
    assert.equal(a.code, CODE_CONFIRM);
    assert.equal(a.inferredBrand, "Timex");
    assert.equal(a.selectedBrand, "Titan");
    assert.match(a.message, /TW2Y99000UJ/);
    assert.match(a.message, /Timex/);
    assert.match(a.message, /Titan/);
  });

  it("allows matching brand/SKU and confirmed overrides", () => {
    assert.equal(detectBrandSkuAnomaly("Timex", "TW2Y99000UJ"), null);
    assert.equal(detectBrandSkuAnomaly("Titan", "NU95198WM01"), null);

    const blocked = evaluateBrandSkuAnomaly(
      { brand: "Titan", sku: "TWEG26300" },
      { confirmBrandSkuAnomaly: false }
    );
    assert.equal(blocked.ok, false);
    assert.equal(blocked.httpStatus, 409);

    const allowed = evaluateBrandSkuAnomaly(
      { brand: "Titan", sku: "TWEG26300" },
      { confirmBrandSkuAnomaly: true }
    );
    assert.equal(allowed.ok, true);
    assert.equal(allowed.confirmed, true);
  });

  it("gateBrandSkuWrite skips when brand and sku are not in the write", () => {
    assert.equal(
      gateBrandSkuWrite(
        { inventory: 3 },
        { brand: "Titan", sku: "TW2Y99000UJ" },
        {}
      ).ok,
      true
    );
  });

  it("gateBrandSkuWrite flags brand-only or sku-only writes against merged context", () => {
    const brandWrite = gateBrandSkuWrite(
      { brand: "Titan" },
      { brand: "Timex", sku: "TW2Y99000UJ" },
      {}
    );
    assert.equal(brandWrite.ok, false);
    assert.equal(brandWrite.payload.code, CODE_CONFIRM);

    const skuWrite = gateBrandSkuWrite(
      { sku: "TW2Y99000UJ" },
      { brand: "Titan", sku: "OLD" },
      {}
    );
    assert.equal(skuWrite.ok, false);
  });
});
