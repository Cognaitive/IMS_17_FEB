const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const {
  haystackNamesSku,
  extractSearchResultUrls,
  enrichFromWebSearch,
  extractHttpUrl,
} = require("../scripts/enrichment/lib/webSearchFallback");
const {
  unwrapRetailerUrl,
  detectRetailerFromUrl,
} = require("../scripts/enrichment/lib/competitorUrlEnrich");

const FAMILY_HTML = `
  <html><head><title>Alexandre Christie Cosmic Men 43 mm</title>
  <meta property="og:image" content="https://cdn.example.com/cosmic-family.jpg">
  </head><body>Cosmic automatic collection</body></html>
`;

const SKU_HTML = `
  <html><head><title>Alexandre Christie Cosmic Blue 3030GALRGBU1</title>
  <meta property="og:image" content="https://cdn.example.com/3030GALRGBU1.jpg">
  </head><body>SKU 3030GALRGBU1 Cosmic Blue</body></html>
`;

describe("web search SKU gate", () => {
  it("rejects a family page that never names the SKU", () => {
    assert.equal(
      haystackNamesSku(
        "3030GALRGBU1",
        "https://luxury.tatacliq.com/alexandre-christie-cosmic-men-43-mm/p-mp000000099",
        FAMILY_HTML
      ),
      false
    );
  });

  it("accepts a page that names the exact SKU, including colour letters", () => {
    assert.equal(haystackNamesSku("3030GALRGBU1", SKU_HTML), true);
    assert.equal(haystackNamesSku("3030GALRGSL1", SKU_HTML), false);
  });

  it("pulls DuckDuckGo result URLs and prefers the SKU PDP", () => {
    const html = `
      <a href="/l/?uddg=${encodeURIComponent("https://www.kamalwatch.com/products/alexandre-christie-cosmic-3030galrgbu1")}">BU1</a>
      <a href="/l/?uddg=${encodeURIComponent("https://luxury.tatacliq.com/alexandre-christie-cosmic-men-43-mm/p-mp000000032624017")}">family</a>
    `;
    const urls = extractSearchResultUrls(html);
    assert.ok(urls.some((url) => url.includes("3030galrgbu1")));
    assert.ok(urls.some((url) => url.includes("p-mp000000032624017")));
  });
});

describe("labeled Google share pastes", () => {
  it("extracts the share URL from a Source: line", () => {
    const paste =
      "Source: TATA CLiQ LUXURY https://share.google/5e1OvmhkQ9SfgXhj1";
    assert.equal(
      extractHttpUrl(paste),
      "https://share.google/5e1OvmhkQ9SfgXhj1"
    );
    assert.equal(
      unwrapRetailerUrl(paste),
      "https://share.google/5e1OvmhkQ9SfgXhj1"
    );
  });
});

describe("web search fallback scrape", () => {
  it("opens candidates and accepts only the PDP that names the SKU", async () => {
    const family = "https://shop.example.com/products/cosmic-men-43-mm";
    const skuPage = "https://shop.example.com/products/cosmic-3030galrgbu1";
    const pages = {
      [family]: FAMILY_HTML,
      [skuPage]: SKU_HTML,
    };
    const result = await enrichFromWebSearch("3030GALRGBU1", {
      brandHint: "Alexandre Christie",
      candidateUrls: [family, skuPage],
      fetchText: async (url) => ({
        ok: true,
        status: 200,
        url,
        text: pages[url] || "",
      }),
    });
    assert.equal(result.status, "ok");
    assert.equal(result.sourceUrl, skuPage);
    assert.ok(result.images.includes("https://cdn.example.com/3030GALRGBU1.jpg"));
  });

  it("leaves the lookup empty when every candidate is a family page", async () => {
    const family = "https://shop.example.com/products/cosmic-men-43-mm";
    const result = await enrichFromWebSearch("3030GALRGBU1", {
      brandHint: "Alexandre Christie",
      candidateUrls: [family],
      fetchText: async (url) => ({
        ok: true,
        status: 200,
        url,
        text: FAMILY_HTML,
      }),
    });
    assert.equal(result.status, "not_found");
  });
});

describe("supported retailer detection still works", () => {
  it("detects Myntra after a direct URL", () => {
    assert.equal(
      detectRetailerFromUrl(
        "https://www.myntra.com/watches/alexandre-christie/3030galrgbu1/buy"
      ),
      "myntra"
    );
  });
});
