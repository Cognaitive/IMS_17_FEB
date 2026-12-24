"use strict";

/**
 * Per-host Shopify cooldown.
 * Product JSON/HTML can 429 while /search/suggest.json still works, so
 * suggest lookups must not be skipped after a PDP 429.
 */

const blockedUntilByHost = new Map();

function hostKey(host) {
  return String(host || "shopify")
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/\/.*$/, "");
}

function isShopifyBlocked(host) {
  const key = hostKey(host);
  return Date.now() < (blockedUntilByHost.get(key) || 0);
}

function noteShopifyStatus(status, host) {
  if (status === 429 || status === 503) {
    blockedUntilByHost.set(hostKey(host), Date.now() + 2 * 60 * 1000);
  }
}

function shopifyBlockedResult(source, sku, brand) {
  return {
    status: "fetch_failed",
    sku,
    brand,
    source,
    reason: `${source}: Shopify HTTP 429 local_rate_limited`,
    scrapedAt: new Date().toISOString(),
  };
}

function shopifyProductFromSuggest(hit) {
  if (!hit) return null;
  const imageUrl =
    (hit.featured_image && (hit.featured_image.url || hit.featured_image.src)) ||
    hit.image ||
    "";
  const images = imageUrl ? [{ src: String(imageUrl).split("?")[0] }] : [];
  return {
    handle: hit.handle || "",
    title: hit.title || "",
    body_html: hit.body || hit.body_html || "",
    vendor: hit.vendor || "",
    tags: Array.isArray(hit.tags) ? hit.tags.join(", ") : hit.tags || "",
    images,
    image: images[0] || null,
    variants: [
      {
        sku: hit.sku || "",
        price: hit.price || null,
        compare_at_price: hit.compare_at_price_max || hit.compare_at_price || null,
      },
    ],
  };
}

module.exports = {
  isShopifyBlocked,
  noteShopifyStatus,
  shopifyBlockedResult,
  shopifyProductFromSuggest,
};
