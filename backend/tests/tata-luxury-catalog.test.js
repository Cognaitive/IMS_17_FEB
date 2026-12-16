const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const {
  tataCatalogCodes,
  tataListingIdFromUrl,
} = require("../scripts/enrichment/lib/tatacliq");

describe("tata luxury catalog", () => {
  it("asks the lux product-details API before mpl for luxury PDPs", () => {
    const url =
      "https://luxury.tatacliq.com/alexandre-christie-cosmic-men-43-mm/p-mp000000032622896?srsltid=abc";
    assert.equal(tataListingIdFromUrl(url), "mp000000032622896");
    assert.deepEqual(tataCatalogCodes(url), ["lux", "mpl"]);
  });

  it("keeps regular Tata PDPs on mpl first", () => {
    const url =
      "https://www.tatacliq.com/giordano-gz-50138-22-chronograph-analog-watch-for-men/p-mp000000027846830";
    assert.deepEqual(tataCatalogCodes(url), ["mpl", "lux"]);
  });
});
