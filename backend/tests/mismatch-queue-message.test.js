const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const {
  queuedMismatchMessage,
} = require("../controllers/enrichmentController");

describe("queued mismatch confirmation", () => {
  it("turns a Tata shell failure into a queued confirmation", () => {
    assert.equal(
      queuedMismatchMessage("tatacliq: PDP had no product data"),
      "Queued — Tata page had no product data"
    );
  });

  it("turns an unsupported retailer into a queued confirmation", () => {
    assert.equal(
      queuedMismatchMessage(
        "Unsupported retailer URL. Paste a PDP from Tata Cliq, Just In Time."
      ),
      "Queued — unsupported retailer link"
    );
  });

  it("keeps other failure reasons after the Queued prefix", () => {
    assert.equal(
      queuedMismatchMessage("Could not pull details from that competitor URL"),
      "Queued — Could not pull details from that competitor URL"
    );
  });
});
