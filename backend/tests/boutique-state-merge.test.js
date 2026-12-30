const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { mergeBoutiqueState } = require("../utils/boutiqueStateMerge");

describe("boutique state merge", () => {
  it("keeps the server value when both sides edit the same field", () => {
    const base = {
      customers: [{ id: "c1", name: "Asha", phone: "9811100001", address: "Old" }],
      visits: [],
      brandExperts: {},
      staffCodes: {},
      regSeq: 1,
    };
    const local = {
      ...base,
      customers: [{ id: "c1", name: "Asha", phone: "9811100001", address: "Local street" }],
    };
    const server = {
      ...base,
      customers: [{ id: "c1", name: "Asha", phone: "9811100001", address: "Server street" }],
    };
    const merged = mergeBoutiqueState(base, local, server);
    assert.equal(merged.customers[0].address, "Server street");
  });

  it("keeps independent field edits from both sides", () => {
    const base = {
      customers: [{ id: "c1", name: "Asha", phone: "9811100001", address: "Old" }],
      visits: [],
      brandExperts: {},
      staffCodes: {},
      regSeq: 1,
    };
    const local = {
      ...base,
      customers: [{ id: "c1", name: "Asha Local", phone: "9811100001", address: "Old" }],
    };
    const server = {
      ...base,
      customers: [{ id: "c1", name: "Asha", phone: "9811100001", address: "Server street" }],
    };
    const merged = mergeBoutiqueState(base, local, server);
    assert.equal(merged.customers[0].name, "Asha Local");
    assert.equal(merged.customers[0].address, "Server street");
  });

  it("keeps sales added to the same visit by both sides", () => {
    const visit = { id: "v1", customerId: "c1", sales: [] };
    const merged = mergeBoutiqueState(
      { visits: [visit] },
      { visits: [{ ...visit, sales: [{ id: "s1" }] }] },
      { visits: [{ ...visit, sales: [{ id: "s2" }] }] }
    );
    assert.deepEqual(merged.visits[0].sales.map((sale) => sale.id).sort(), ["s1", "s2"]);
  });

  it("does not bring back a field removed on the server", () => {
    const merged = mergeBoutiqueState(
      { staffCodes: { "a@x.com": "STF-1" } },
      { staffCodes: { "a@x.com": "STF-1", "b@x.com": "STF-2" } },
      { staffCodes: {} }
    );
    assert.deepEqual(merged.staffCodes, { "b@x.com": "STF-2" });
  });

  it("gives concurrently registered customers distinct numbers", () => {
    const merged = mergeBoutiqueState(
      { regSeq: 1 },
      { regSeq: 2, customers: [{ id: "c2", registrationNumber: "SW-2026-00002" }] },
      { regSeq: 2, customers: [{ id: "c1", registrationNumber: "SW-2026-00002" }] }
    );
    assert.deepEqual(
      merged.customers.map((row) => row.registrationNumber),
      ["SW-2026-00002", "SW-2026-00003"]
    );
    assert.equal(merged.regSeq, 3);
  });
});
