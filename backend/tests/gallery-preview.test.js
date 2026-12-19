const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const {
  mergeProductFields,
  firstGalleryUrl,
} = require("../scripts/enrichment/lib/merge");

const OLD = "https://cdn.example.com/cosmic-green.webp";
const BLUE = "https://cdn.example.com/cosmic-blue.webp";
const BLUE2 = "https://cdn.example.com/cosmic-blue-2.webp";

describe("gallery preview follows replaced images", () => {
  it("picks the first non-empty gallery URL", () => {
    assert.equal(firstGalleryUrl(["", "  ", BLUE, BLUE2]), BLUE);
    assert.equal(firstGalleryUrl([]), "");
  });

  it("Get details fill of an empty gallery also writes seoImage", () => {
    const result = mergeProductFields(
      { sku: "3030GALRGBU1", images: [], seoImage: OLD },
      { images: [BLUE, BLUE2], seoImage: OLD }
    );
    assert.deepEqual(result.patch.images, [BLUE, BLUE2]);
    assert.equal(result.patch.seoImage, BLUE);
    assert.ok(result.fill.includes("images"));
    assert.ok(result.fill.includes("seoImage"));
  });

  it("forceOverwrite gallery replace updates a stale seoImage", () => {
    const result = mergeProductFields(
      { sku: "3030GALRGSL1", images: [OLD], seoImage: OLD },
      { images: [BLUE, BLUE2], seoImage: OLD },
      { forceOverwrite: true }
    );
    assert.deepEqual(result.patch.images, [BLUE, BLUE2]);
    assert.equal(result.patch.seoImage, BLUE);
  });

  it("leaves seoImage alone when the staff gallery is kept", () => {
    const result = mergeProductFields(
      { sku: "3030GALRGSL1", images: [BLUE], seoImage: BLUE },
      { images: [OLD], seoImage: OLD }
    );
    assert.equal(result.patch.images, undefined);
    assert.equal(result.patch.seoImage, undefined);
    assert.ok(result.skip.includes("images"));
  });
});

describe("mismatch apply preview", () => {
  it("sets seoImage to the replacement gallery primary", () => {
    const { buildMismatchPatch } = require("../controllers/enrichmentController");
    const { patch, fill } = buildMismatchPatch({
      images: [BLUE, BLUE2],
      title: "Alexandre Christie Cosmic Blue",
    });
    assert.deepEqual(patch.images, [BLUE, BLUE2]);
    assert.equal(patch.seoImage, BLUE);
    assert.ok(fill.includes("images"));
    assert.ok(fill.includes("seoImage"));
  });
});
