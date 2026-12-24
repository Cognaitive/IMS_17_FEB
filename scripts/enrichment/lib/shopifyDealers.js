"use strict";

/**
 * Extra India Shopify watch dealers.
 * Search uses /search/suggest.json, which still works when product JSON is 429.
 * Never publishes.
 */

const { fetchText } = require("./http");
const { shopifyProductFromSuggest, noteShopifyStatus } = require("./shopifyGate");
const { mapJustInTimeProduct } = require("./justintime");

const SOURCE_ID = "shopifydealers";

const DEALERS = [
  { id: "swisstimehouse", origin: "https://swiss-time-house-2.myshopify.com" },
  { id: "ramawatches", origin: "https://ramawatches.com" },
  { id: "ramawatch", origin: "https://ramawatchcompany.co.in" },
  { id: "sethiwatch", origin: "https://sethiwatch.com" },
  { id: "citywatches", origin: "https://www.citywatches.in" },
  { id: "giordanotimewear", origin: "https://www.giordanotimewear.com" },
  { id: "justwatches", origin: "https://www.justwatches.com" },
];

function compactSku(raw) {
  return String(raw || "")
    .trim()
    .toUpperCase()
    .replace(/[.\-_\s]/g, "");
}

function hayHasSku(hit, compact) {
  const path = String(hit.url || "").split("?")[0];
  const hay = `${hit.handle || ""} ${hit.title || ""} ${path} ${hit.sku || ""}`
    .toUpperCase()
    .replace(/[.\-_\s]/g, "");
  return hay.includes(compact);
}

async function suggestDealer(origin, sku, options = {}) {
  const compact = compactSku(sku);
  const queries = [sku, compact, `${options.brandHint || ""} ${compact}`.trim()].filter(Boolean);
  for (const q of [...new Set(queries)]) {
    const url =
      `${origin}/search/suggest.json?q=${encodeURIComponent(q)}` +
      "&resources%5Btype%5D=product&resources%5Blimit%5D=8";
    try {
      const res = await fetchText(url, {
        timeoutMs: options.timeoutMs || 15000,
        retries: 0,
        headers: { Accept: "application/json" },
      });
      if (!res.ok || !res.text) continue;
      const data = JSON.parse(res.text);
      const products = data?.resources?.results?.products || [];
      const hit = products.find((p) => hayHasSku(p, compact));
      if (hit && hit.handle) return hit;
    } catch {
      /* next query / dealer */
    }
  }
  return null;
}

async function fetchDealerProduct(origin, handle, options = {}) {
  const jsonUrl = `${origin}/products/${handle}.json`;
  try {
    const res = await fetchText(jsonUrl, {
      timeoutMs: options.timeoutMs || 15000,
      retries: 0,
      headers: { Accept: "application/json" },
    });
    noteShopifyStatus(res.status, origin);
    if (res.ok && res.text) {
      const data = JSON.parse(res.text);
      if (data && data.product && data.product.handle) return data.product;
    }
  } catch {
    /* fall back to suggest payload */
  }
  return null;
}

async function enrichFromShopifyDealers(sku, options = {}) {
  const compact = compactSku(sku);
  const brandHint = options.brandHint || "Watch";
  for (const dealer of DEALERS) {
    const hit = await suggestDealer(dealer.origin, sku, options);
    if (!hit) continue;
    const live = await fetchDealerProduct(dealer.origin, hit.handle, options);
    const shopifyProduct = live || shopifyProductFromSuggest(hit);
    if (!shopifyProduct) continue;
    const sourceUrl = `${dealer.origin}/products/${hit.handle}`;
    const product = mapJustInTimeProduct(shopifyProduct, sku, sourceUrl, {
      ...options,
      brandHint,
      resolveVia: dealer.id,
    });
    product.source = SOURCE_ID;
    product.sourceUrl = sourceUrl;
    const hay = `${product.title || ""} ${shopifyProduct.handle || ""} ${hit.title || ""}`
      .toUpperCase()
      .replace(/[.\-_\s]/g, "");
    if (!hay.includes(compact)) continue;
    if (product.status === "ok") return product;
  }
  return {
    status: "not_found",
    sku: compact,
    brand: brandHint,
    source: SOURCE_ID,
    reason: `shopify dealers: no PDP for ${compact}`,
    scrapedAt: new Date().toISOString(),
  };
}

module.exports = {
  SOURCE_ID,
  DEALERS,
  enrichFromShopifyDealers,
};
