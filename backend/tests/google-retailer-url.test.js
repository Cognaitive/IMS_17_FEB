const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const {
  unwrapRetailerUrl,
  detectRetailerFromUrl,
} = require("../scripts/enrichment/lib/competitorUrlEnrich");
const { mapTataCliqProduct } = require("../scripts/enrichment/lib/tatacliq");

const GIORDANO_PDP =
  "https://www.tatacliq.com/giordano-gz-50138-22-chronograph-analog-watch-for-men/p-mp000000027846830";
const GIORDANO_GOOGLE = `https://www.google.com/url?sa=t&source=web&rct=j&opi=89978449&url=${GIORDANO_PDP}&ved=2ahUKEwjE6JaMqdeYAxWfleEIHQQ_CPwQFnoECC8QAQ&sqi=2&usg=AOvVaw2bDZmpaY1UMLlqPzMEEdfq`;

describe("google wrapped retailer urls", () => {
  it("unwraps a Google /url?url= result to the Tata PDP", () => {
    assert.equal(unwrapRetailerUrl(GIORDANO_GOOGLE), GIORDANO_PDP);
    assert.equal(detectRetailerFromUrl(GIORDANO_GOOGLE), "tatacliq");
  });

  it("unwraps encoded /url?q= and google.co.in hosts", () => {
    const pdp = "https://www.ethoswatches.com/product/longines-l123";
    const encoded = `https://www.google.co.in/url?q=${encodeURIComponent(pdp)}&sa=U`;
    assert.equal(unwrapRetailerUrl(encoded), pdp);
    assert.equal(detectRetailerFromUrl(encoded), "ethos");
  });

  it("unwraps Google AMP shells", () => {
    const wrapped =
      "https://www.google.com/amp/s/www.justintime.in/watches/mk123";
    assert.equal(
      unwrapRetailerUrl(wrapped),
      "https://www.justintime.in/watches/mk123"
    );
    assert.equal(detectRetailerFromUrl(wrapped), "justintime");
  });

  it("leaves a direct retailer URL unchanged and still detects Myntra", () => {
    const myntra =
      "https://www.myntra.com/watches/citizen/citizen-men-watch/1071198/buy";
    assert.equal(unwrapRetailerUrl(myntra), myntra);
    assert.equal(detectRetailerFromUrl(myntra), "myntra");
    assert.equal(detectRetailerFromUrl("https://example.com/pdp"), null);
  });
});

describe("tata cliq regular gallery sizes", () => {
  it("keeps superZoom instead of rewriting it to a luxury size that 404s", () => {
    const zoom =
      "https://img.tatacliq.com/images/i32/1348Wx2000H/MP000000027846830_1348Wx2000H_202607262002571.jpeg";
    const product = mapTataCliqProduct("", "GZ-50138-22", GIORDANO_PDP, {
      brandHint: "Giordano",
      productDescriptionData: {
        productName: "Giordano GZ-50138-22 Chronograph Analog Watch For Men",
        productTitle: "Giordano GZ-50138-22 Chronograph Analog Watch For Men",
        productListingId: "MP000000027846830",
        brandName: "Giordano",
        productDescription: "A chronograph analog watch.",
        details: [{ key: "Model Number", value: "GZ-50138-22" }],
        galleryImagesList: [
          {
            mediaType: "Image",
            galleryImages: [
              {
                key: "product",
                value:
                  "//img.tatacliq.com/images/i32/437Wx649H/MP000000027846830_437Wx649H_202607262002571.jpeg",
              },
              { key: "superZoom", value: zoom },
            ],
          },
        ],
      },
    });
    assert.equal(product.status, "ok");
    assert.deepEqual(product.images, [zoom]);
  });
});
