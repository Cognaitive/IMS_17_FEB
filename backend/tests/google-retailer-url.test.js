const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const {
  unwrapRetailerUrl,
  resolveRetailerUrl,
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

  it("peels aclk and googleadservices adurl without a request", () => {
    const pdp =
      "https://www.myntra.com/watches/citizen/citizen-men-watch/1071198/buy";
    const aclk = `https://www.google.com/aclk?sa=L&ai=x&adurl=${encodeURIComponent(pdp)}`;
    const ads = `https://www.googleadservices.com/pagead/aclk?sa=L&adurl=${encodeURIComponent(pdp)}`;
    assert.equal(unwrapRetailerUrl(aclk), pdp);
    assert.equal(unwrapRetailerUrl(ads), pdp);
    assert.equal(detectRetailerFromUrl(aclk), "myntra");
  });
});

function scriptedFetch(routes) {
  const calls = [];
  return {
    calls,
    async fetchImpl(url, init) {
      const method = init.method;
      calls.push({ url, method });
      const route = routes.find(
        (item) =>
          !item.used &&
          item.method === method &&
          String(url).includes(item.urlIncludes)
      );
      if (!route) return { status: 200, location: "", headers: { get: () => "" } };
      route.used = true;
      const location = route.location || "";
      return {
        status: route.status,
        location,
        headers: {
          get(name) {
            return String(name).toLowerCase() === "location" ? location : "";
          },
        },
        body: { cancel: async () => {} },
      };
    },
  };
}

describe("google click redirects", () => {
  it("follows share.google when HEAD stops and GET returns the Tata PDP", async () => {
    const share = "https://share.google/3h59hGx6eMBwdNUXo";
    const mid = "https://www.google.com/share.google?q=3h59hGx6eMBwdNUXo";
    const pdp =
      "https://luxury.tatacliq.com/alba-active-men-40-95-mm/p-mp000000026703539";
    const script = scriptedFetch([
      { method: "HEAD", urlIncludes: "share.google/3h59", status: 302, location: mid },
      { method: "HEAD", urlIncludes: "google.com/share.google", status: 200, location: "" },
      { method: "GET", urlIncludes: "google.com/share.google", status: 301, location: pdp },
    ]);
    const resolved = await resolveRetailerUrl(share, { fetchImpl: script.fetchImpl });
    assert.equal(resolved, pdp);
    assert.equal(detectRetailerFromUrl(resolved), "tatacliq");
    assert.deepEqual(
      script.calls.map((call) => call.method),
      ["HEAD", "HEAD", "GET"]
    );
  });

  it("follows an aclk click that has no adurl", async () => {
    const aclk = "https://www.google.com/aclk?sa=L&ai=abc";
    const pdp = "https://www.myntra.com/watches/alba/at3k01x1/buy";
    const script = scriptedFetch([
      { method: "HEAD", urlIncludes: "/aclk", status: 302, location: pdp },
    ]);
    const resolved = await resolveRetailerUrl(aclk, { fetchImpl: script.fetchImpl });
    assert.equal(resolved, pdp);
    assert.equal(detectRetailerFromUrl(resolved), "myntra");
    assert.equal(script.calls.length, 1);
  });

  it("does not request a direct retailer URL", async () => {
    const pdp = "https://www.ethoswatches.com/product/longines-l123";
    const script = scriptedFetch([]);
    const resolved = await resolveRetailerUrl(pdp, { fetchImpl: script.fetchImpl });
    assert.equal(resolved, pdp);
    assert.equal(script.calls.length, 0);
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
