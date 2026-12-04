const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const {
  USN_MANDATORY,
  isUsnBrand,
  normalizeUsnList,
  sanitizeProductUsns,
} = require("../utils/usn");

describe("usn helpers", () => {
  it("recognizes Longines / Rado / Tissot only", () => {
    assert.equal(isUsnBrand("Longines"), true);
    assert.equal(isUsnBrand("RADO"), true);
    assert.equal(isUsnBrand("tissot"), true);
    assert.equal(isUsnBrand("Titan"), false);
    assert.equal(isUsnBrand(""), false);
  });

  it("normalizes and de-dupes USNs", () => {
    assert.deepEqual(normalizeUsnList([" A1 ", "a1", "B2", "", null]), [
      "A1",
      "B2",
    ]);
  });

  it("clears USNs for non-USN brands", () => {
    const payload = { availableUsns: ["X1"], inventory: 1 };
    const gate = sanitizeProductUsns(payload, "Casio");
    assert.equal(gate.ok, true);
    assert.deepEqual(payload.availableUsns, []);
  });

  it("keeps optional mode soft (USN_MANDATORY false)", () => {
    assert.equal(USN_MANDATORY, false);
    const payload = { inventory: 2 };
    const gate = sanitizeProductUsns(payload, "Longines");
    assert.equal(gate.ok, true);
  });
});
