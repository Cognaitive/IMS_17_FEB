"use strict";

/**
 * Guess enrichment — official guesswatches.com (Shopify) first, then retailers.
 *
 * Resolve order:
 *   1. options.officialUrl / CSV / REF_URLS
 *   2. guesswatches.com suggest → handle guess → products.json catalog
 *   3. Retailer chain (JIT → Tata Cliq → Collective → TGT → Ethos)
 *
 * First SKU: GW1061G2 (Mens Gold Tone Analog / Velocity).
 * Cert / warranty-card slides never forward (retailerImageHygiene on every ok).
 */

const path = require("path");
const fs = require("fs");
const { fetchText, sleep } = require("../lib/http");
const { buildSeo } = require("../lib/seo");
const {
  enrichFromRetailerChain,
  recoverAfterOfficialMiss,
  SOURCE: RETAILER_SOURCE,
  JUSTINTIME_REF_URLS,
  TATA_CLIQ_REF_URLS: SHARED_TATA_REF,
} = require("../lib/retailerFallback");
const { auditProductImages } = require("../lib/retailerImageHygiene");
const {
  normalizeProductFields,
  normalizeCaseSize,
  normalizeDialColor,
  normalizeCaseMaterial,
  normalizeStrapMaterial,
  normalizeMovement,
  normalizeGender,
  normalizeStrapColor,
  normalizeWaterResistance,
} = require("../lib/normalize");

const BRAND = "Guess";
const SITE_ORIGIN = "https://guesswatches.com";
const SOURCE_OFFICIAL = "guess";
const SOURCE_COLLECTIVE = RETAILER_SOURCE.COLLECTIVE;
const SOURCE_TATA = RETAILER_SOURCE.TATA;
const SOURCE_TGT = RETAILER_SOURCE.TGT;
const SOURCE_ETHOS = RETAILER_SOURCE.ETHOS;
const SOURCE_JUSTINTIME = RETAILER_SOURCE.JUSTINTIME;

/** Official → JIT → Tata, then remaining luxury recovery. */
const GUESS_RETAILER_ORDER = [
  "justintime",
  "tatacliq",
  "collective",
  "tgtluxe",
  "ethos",
];

const OFFICIAL_FAIL_CODES = new Set([
  "not_found",
  "fetch_failed",
  "error",
]);

const SOFT_MISS_HINT =
  "Guess official missing; retailer chain missed — pass --jit-url / --tatacliq-url or save fixtures/";

/** Known official PDPs (compact → URL). */
const REF_URLS = {
  GW1061G2:
    "https://guesswatches.com/products/guess-mens-gold-tone-analog-watch-gw1061g2",
};

/** Known Just In Time PDPs (compact → URL). */
const JIT_REF_URLS = {
  GW1061G2:
    "https://justintime.in/products/guess-men-quartz-blue-dial-multi-function-stainless-steel-watch-gw1061g2",
};

/** Known Tata Cliq Luxury PDPs (compact → URL). */
const TATA_CLIQ_REF_URLS = {
  GW1061G2:
    "https://luxury.tatacliq.com/guess-velocity-men-43-mm/p-mp000000030856714",
};

/** @type {Map<string, {handle: string, title: string, sku: string}>|null} */
let catalogCache = null;
let catalogCachePromise = null;

function normalizeSku(raw) {
  const original = String(raw || "").trim();
  const compact = original.toUpperCase().replace(/[.\-_\s]/g, "");
  const styleCandidates = [...new Set([compact, original].filter(Boolean))];
  return {
    compact,
    ims: compact,
    style: compact,
    original,
    typoFrom: null,
    nearMatchMethod: null,
    styleCandidates,
  };
}

function skuMatchKeys(raw) {
  const n = normalizeSku(raw);
  return [
    ...new Set(
      n.styleCandidates.map((s) =>
        String(s)
          .toUpperCase()
          .replace(/[.\-_\s]/g, "")
      )
    ),
  ];
}

function absUrl(url, base = SITE_ORIGIN) {
  if (!url) return "";
  const raw = String(url).trim();
  if (!raw) return "";
  if (raw.startsWith("//")) return `https:${raw}`;
  try {
    return new URL(raw, base).href.split("#")[0].split("?")[0];
  } catch {
    return raw;
  }
}

function stripTags(html) {
  return String(html || "")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, " ")
    .trim();
}

function pdpUrlFromHandle(handle) {
  const h = String(handle || "")
    .trim()
    .replace(/^\/+|\/+$/g, "");
  if (!h) return null;
  return `${SITE_ORIGIN}/products/${h}`;
}

function productJsonUrl(handleOrUrl) {
  const raw = String(handleOrUrl || "").trim();
  if (!raw) return null;
  if (/^https?:\/\//i.test(raw)) {
    const u = absUrl(raw);
    const m = u.match(/\/products\/([^/?#]+)/i);
    if (!m) return null;
    return `${SITE_ORIGIN}/products/${m[1]}.json`;
  }
  return `${SITE_ORIGIN}/products/${raw.replace(/^\/+|\/+$/g, "")}.json`;
}

function cleanOfficialUrl(url) {
  if (!url) return null;
  try {
    const u = new URL(url, SITE_ORIGIN);
    u.search = "";
    u.hash = "";
    return u.href.replace(/\/$/, "");
  } catch {
    return String(url).split("?")[0];
  }
}

function normalizeGuessUrl(urlOrHandle) {
  const raw = String(urlOrHandle || "").trim();
  if (!raw) return null;
  if (/^https?:\/\//i.test(raw)) {
    const u = absUrl(raw);
    const m = u.match(/\/products\/([^/?#]+)/i);
    if (m) return pdpUrlFromHandle(m[1]);
    return u;
  }
  if (raw.startsWith("/products/")) return absUrl(raw);
  if (/^[a-z0-9][a-z0-9-]*$/i.test(raw)) return pdpUrlFromHandle(raw);
  return null;
}

function skuInHaystack(sku, ...parts) {
  const compact = String(sku || "")
    .toUpperCase()
    .replace(/[.\-_\s]/g, "");
  if (!compact) return false;
  const hay = String(parts.filter(Boolean).join(" "))
    .toUpperCase()
    .replace(/[.\-_\s]/g, "");
  return hay.includes(compact);
}

async function suggestBySku(sku, options = {}) {
  const compact = String(sku || "")
    .toUpperCase()
    .replace(/[.\-_\s]/g, "");
  if (!compact) return null;
  const suggestUrl =
    `${SITE_ORIGIN}/search/suggest.json?q=${encodeURIComponent(compact)}` +
    "&resources%5Btype%5D=product&resources%5Blimit%5D=10";
  try {
    const res = await fetchText(suggestUrl, {
      timeoutMs: options.timeoutMs || 20000,
      headers: { Accept: "application/json" },
    });
    if (!res.ok || !res.text) return null;
    const data = JSON.parse(res.text);
    const products =
      data?.resources?.results?.products ||
      data?.resources?.products ||
      [];
    for (const p of products) {
      if (skuInHaystack(compact, p.title, p.handle, p.url)) {
        return {
          url: pdpUrlFromHandle(p.handle),
          handle: p.handle,
          via: "guess_suggest",
        };
      }
    }
  } catch {
    /* ignore */
  }
  return null;
}

async function loadCatalogIndex(options = {}) {
  if (catalogCache) return catalogCache;
  if (catalogCachePromise) return catalogCachePromise;

  catalogCachePromise = (async () => {
    const bySku = new Map();
    for (let page = 1; page <= 30; page++) {
      const url = `${SITE_ORIGIN}/products.json?limit=250&page=${page}`;
      try {
        const res = await fetchText(url, {
          timeoutMs: options.timeoutMs || 30000,
          headers: { Accept: "application/json" },
        });
        if (!res.ok || !res.text) break;
        const data = JSON.parse(res.text);
        const products = data.products || [];
        if (!products.length) break;
        for (const p of products) {
          const handle = String(p.handle || "");
          const title = String(p.title || "");
          for (const v of p.variants || []) {
            const variantSku = String(v.sku || "")
              .toUpperCase()
              .replace(/[.\-_\s]/g, "");
            if (!variantSku) continue;
            if (!bySku.has(variantSku)) {
              bySku.set(variantSku, { handle, title, sku: variantSku });
            }
          }
          const handleSku = handle.match(/(?:^|-)((?:gw|w)\d+[a-z0-9]*)$/i);
          if (handleSku) {
            const k = String(handleSku[1])
              .toUpperCase()
              .replace(/[.\-_\s]/g, "");
            if (k && !bySku.has(k)) {
              bySku.set(k, { handle, title, sku: k });
            }
          }
        }
        if (products.length < 250) break;
      } catch {
        break;
      }
      if (options.delayMs) await sleep(Math.min(options.delayMs, 200));
    }
    catalogCache = bySku;
    return bySku;
  })();

  try {
    return await catalogCachePromise;
  } finally {
    catalogCachePromise = null;
  }
}

async function resolveProductUrl(sku, options = {}) {
  const normalized = normalizeSku(sku);
  const compact = normalized.compact;

  const forced = options.officialUrl || options.guessUrl || null;
  if (forced) {
    const url = normalizeGuessUrl(forced);
    if (url) {
      return {
        url,
        handle: (url.split("/products/")[1] || "").split("?")[0],
        via: "official_url",
      };
    }
  }

  const refHit =
    (options.refUrls && options.refUrls[compact]) || REF_URLS[compact];
  if (refHit) {
    const url = normalizeGuessUrl(refHit);
    if (url) {
      return {
        url,
        handle: (url.split("/products/")[1] || "").split("?")[0],
        via: "ref_url",
      };
    }
  }

  const suggested = await suggestBySku(compact, options);
  if (suggested) return suggested;

  const guesses = [
    String(compact).toLowerCase(),
    `guess-${String(compact).toLowerCase()}`,
    `guess-mens-gold-tone-analog-watch-${String(compact).toLowerCase()}`,
  ];
  for (const handle of guesses) {
    try {
      const res = await fetchText(productJsonUrl(handle), {
        timeoutMs: options.timeoutMs || 15000,
        headers: { Accept: "application/json" },
      });
      if (res.ok && res.text && /"product"\s*:/.test(res.text)) {
        return { url: pdpUrlFromHandle(handle), handle, via: "handle_guess" };
      }
    } catch {
      /* next */
    }
  }

  try {
    const catalog = await loadCatalogIndex(options);
    const hit = catalog.get(compact);
    if (hit?.handle) {
      return {
        url: pdpUrlFromHandle(hit.handle),
        handle: hit.handle,
        via: "guess_catalog",
      };
    }
  } catch {
    /* ignore */
  }

  return null;
}

function pickVariant(shopifyProduct, compact) {
  const variants = shopifyProduct.variants || [];
  const hit = variants.find((v) => {
    const vs = String(v.sku || "")
      .toUpperCase()
      .replace(/[.\-_\s]/g, "");
    return vs && vs === compact;
  });
  return hit || variants[0] || {};
}

function skuTokensForImage(compact) {
  const s = String(compact || "")
    .trim()
    .toLowerCase();
  if (!s) return [];
  return [...new Set([s, s.replace(/[.\-_\s]/g, "")])].filter(Boolean);
}

function extractImages(shopifyProduct, compact) {
  const images = Array.isArray(shopifyProduct?.images)
    ? shopifyProduct.images
    : [];
  const urls = [];
  const seen = new Set();
  const tokens = skuTokensForImage(compact);
  const push = (raw) => {
    const src = absUrl(raw);
    if (!src || !/\.(?:png|jpe?g|webp|gif)(?:$|\?)/i.test(src)) return;
    const base = (src.split("/").pop() || "").toLowerCase();
    // Prefer SKU-tagged product shots; allow packaging when no SKU tokens match yet
    const skuHit = !tokens.length || tokens.some((t) => base.includes(t));
    const isPkg = /^pkg_|packaging|box/i.test(base);
    if (!skuHit && !isPkg) return;
    if (seen.has(src)) return;
    seen.add(src);
    urls.push(src);
  };
  for (const img of images) push(img?.src);
  if (!urls.length && shopifyProduct?.image?.src) {
    push(shopifyProduct.image.src);
  }
  // Prefer SKU images first, packaging last
  urls.sort((a, b) => {
    const aPkg = /pkg_|packaging/i.test(a) ? 1 : 0;
    const bPkg = /pkg_|packaging/i.test(b) ? 1 : 0;
    return aPkg - bPkg;
  });
  return urls.slice(0, 12);
}

function inferFromText(...parts) {
  const blob = parts.filter(Boolean).join(" ");
  const out = {};
  if (/\bmen'?s?\b|\bmens\b/i.test(blob)) out.gender = "Men";
  else if (/\bwomen'?s?\b|\bladies\b/i.test(blob)) out.gender = "Women";
  if (/quartz/i.test(blob)) out.movement = "Quartz";
  else if (/automatic/i.test(blob)) out.movement = "Automatic";
  const size = blob.match(/\b(\d{2})\s*mm\b/i);
  if (size) out.caseSize = `${size[1]} mm`;
  if (/blue(?:\s+\w+){0,2}\s*dial|blue\s*face/i.test(blob)) out.dialColor = "Blue";
  else if (/black(?:\s+\w+){0,2}\s*dial/i.test(blob)) out.dialColor = "Black";
  else if (/white(?:\s+\w+){0,2}\s*dial/i.test(blob)) out.dialColor = "White";
  else if (/silver(?:\s+\w+){0,2}\s*dial/i.test(blob)) out.dialColor = "Silver";
  if (/gold\s*tone|gold-tone|yellow\s*gold/i.test(blob)) {
    out.caseMaterial = "Stainless Steel";
    out.strapMaterial = "Stainless Steel";
    out.strapColor = "Gold";
  } else if (/silver\s*tone|stainless/i.test(blob)) {
    out.caseMaterial = "Stainless Steel";
    out.strapMaterial = "Stainless Steel";
    out.strapColor = "Silver";
  } else if (/leather/i.test(blob)) {
    out.strapMaterial = "Leather";
  }
  if (/multi[\s-]*function|chronograph/i.test(blob)) {
    out.category = /chronograph/i.test(blob) ? "Chronograph" : "Multifunction";
  }
  return out;
}

function mapFromShopify(shopifyProduct, skuInput, sourceUrl, options = {}) {
  const normalized = normalizeSku(skuInput);
  const compact = normalized.compact;
  const variant = pickVariant(shopifyProduct, compact);
  const variantSku = String(variant.sku || "")
    .toUpperCase()
    .replace(/[.\-_\s]/g, "");
  const officialSku = variantSku || compact;
  const inferred = inferFromText(
    shopifyProduct.title,
    shopifyProduct.handle,
    shopifyProduct.body_html,
    shopifyProduct.tags
  );

  let title = stripTags(shopifyProduct.title || "");
  title = title.replace(/^GUESS\b/i, BRAND).trim();
  if (title && !new RegExp(`^${BRAND}\\b`, "i").test(title)) {
    title = `${BRAND} ${title}`;
  }
  if (!title) title = `${BRAND} ${officialSku}`;

  let description = stripTags(shopifyProduct.body_html || "");
  if (description.length < 40) {
    description = [title, inferred.movement, inferred.caseSize, inferred.gender]
      .filter(Boolean)
      .join(". ");
  }

  const images = extractImages(shopifyProduct, compact);
  const priceAmount =
    variant.price != null && variant.price !== ""
      ? Number(variant.price)
      : null;
  const currency =
    String(variant.price_currency || "").toUpperCase() || "USD";

  const { product, mapped: fieldMapped, unmapped: fieldUnmapped } =
    normalizeProductFields({
      status: "ok",
      brand: BRAND,
      sku: compact || officialSku,
      officialSku,
      title,
      description,
      caseMaterial:
        normalizeCaseMaterial(inferred.caseMaterial || "") || "",
      caseShape: "",
      caseSize: normalizeCaseSize(inferred.caseSize || "") || "",
      dialColor: normalizeDialColor(inferred.dialColor || "") || "",
      waterResistance: normalizeWaterResistance(""),
      movement: normalizeMovement(inferred.movement || "") || "",
      strapMaterial: normalizeStrapMaterial(inferred.strapMaterial || "") || "",
      strapColor: normalizeStrapColor(inferred.strapColor || "") || "",
      gender: normalizeGender(inferred.gender || "") || "",
      warrantyPeriod: "",
      category: inferred.category || "",
      price: null,
      oldPrice: null,
      priceSource:
        priceAmount != null && Number.isFinite(priceAmount)
          ? {
              amount: priceAmount,
              mrp:
                variant.compare_at_price != null &&
                variant.compare_at_price !== ""
                  ? Number(variant.compare_at_price)
                  : null,
              currency,
              label:
                currency === "USD"
                  ? `$${Number(priceAmount).toLocaleString("en-US")}`
                  : currency === "INR"
                    ? `₹${Number(priceAmount).toLocaleString("en-IN")}`
                    : `${currency} ${Number(priceAmount).toLocaleString("en-US")}`,
            }
          : null,
      images,
      sourceUrl:
        cleanOfficialUrl(sourceUrl) ||
        pdpUrlFromHandle(shopifyProduct.handle) ||
        null,
      source: SOURCE_OFFICIAL,
      scrapedAt: new Date().toISOString(),
      rawAttributes: {
        variantSku: variant.sku || "",
        handle: shopifyProduct.handle || "",
        tags: shopifyProduct.tags || "",
        vendor: shopifyProduct.vendor || "",
      },
      extras: {
        handle: shopifyProduct.handle || "",
        resolveVia: options.resolveVia || "",
        shopifyProductId: shopifyProduct.id || "",
        variantId: variant.id || "",
      },
    });

  product.fieldMapped = fieldMapped;
  product.fieldUnmapped = fieldUnmapped;
  product.warnings = product.warnings || [];
  if (!product.description || product.description.length < 40) {
    product.warnings.push("description_short_or_missing");
  }
  if (!product.images.length) product.warnings.push("no_sku_images");

  Object.assign(product, buildSeo(product, { metaDescription: "" }));
  auditProductImages(product);
  return product;
}

function polishRetailerProduct(product, normalized) {
  if (!product || product.status !== "ok") return product;
  product.brand = BRAND;
  product.sku = normalized.compact;
  if (!product.officialSku) product.officialSku = normalized.compact;

  let title = String(product.title || "").trim();
  title = title.replace(/^GUESS\b/i, BRAND).trim();
  if (title && !new RegExp(`^${BRAND}\\b`, "i").test(title)) {
    title = `${BRAND} ${title}`;
  }
  product.title = title;

  Object.assign(product, buildSeo(product, { metaDescription: "" }));
  auditProductImages(product);
  return product;
}

function retailerOptions(sku, options = {}) {
  const normalized = normalizeSku(sku);
  return {
    ...options,
    brandHint: BRAND,
    order: options.order || GUESS_RETAILER_ORDER,
    styleCandidates: normalized.styleCandidates,
    justInTimeUrl:
      options.justInTimeUrl ||
      options.jitUrl ||
      JIT_REF_URLS[normalized.compact] ||
      null,
    justInTimeRefUrls: {
      ...JUSTINTIME_REF_URLS,
      ...JIT_REF_URLS,
      ...(options.justInTimeRefUrls || {}),
      ...(options.jitRefUrls || {}),
    },
    tataCliqUrl:
      options.tataCliqUrl ||
      TATA_CLIQ_REF_URLS[normalized.compact] ||
      null,
    tataCliqRefUrls: {
      ...SHARED_TATA_REF,
      ...TATA_CLIQ_REF_URLS,
      ...(options.tataCliqRefUrls || {}),
    },
    fixtureDir:
      options.fixtureDir || path.join(__dirname, "..", "fixtures"),
  };
}

async function enrichFromRetailerFallback(sku, options = {}) {
  const normalized = normalizeSku(sku);
  const { product } = await enrichFromRetailerChain(
    sku,
    retailerOptions(sku, options)
  );
  if (!product) return null;
  return polishRetailerProduct(product, normalized);
}

function fixtureJsonPathForSku(fixtureDir, sku) {
  if (!fixtureDir) return null;
  const { compact } = normalizeSku(sku);
  for (const name of [
    `guess-${compact}.json`,
    `guesswatches-${compact}.json`,
    `${compact}.json`,
    `${compact.toLowerCase()}.json`,
  ]) {
    const candidate = path.join(fixtureDir, name);
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

async function enrichFromOfficial(sku, options = {}) {
  const normalized = normalizeSku(sku);
  const jp = options.preferFixture
    ? fixtureJsonPathForSku(options.fixtureDir, sku)
    : null;
  if (jp) {
    const data = JSON.parse(fs.readFileSync(jp, "utf8"));
    const product = data.product || data;
    return mapFromShopify(
      product,
      sku,
      options.officialUrl || REF_URLS[normalized.compact] || null,
      { resolveVia: "fixture_json" }
    );
  }

  const resolved = await resolveProductUrl(sku, {
    ...options,
    refUrls: { ...REF_URLS, ...(options.refUrls || {}) },
  });
  if (!resolved?.url) {
    throw Object.assign(new Error(`not_found: no guesswatches.com URL for ${normalized.compact}`), {
      code: "not_found",
    });
  }

  const jsonUrl = productJsonUrl(resolved.url);
  const res = await fetchText(jsonUrl, {
    timeoutMs: options.timeoutMs || 30000,
    headers: { Accept: "application/json" },
  });
  if (!res.ok || !res.text) {
    throw Object.assign(
      new Error(
        `fetch_failed: HTTP ${res.status || "?"} for ${jsonUrl}`
      ),
      { code: "fetch_failed", sourceUrl: resolved.url }
    );
  }
  let data;
  try {
    data = JSON.parse(res.text);
  } catch {
    throw Object.assign(
      new Error(`not_found: invalid JSON at ${jsonUrl}`),
      { code: "not_found", sourceUrl: resolved.url }
    );
  }
  const product = data && data.product;
  if (!product || !product.handle) {
    throw Object.assign(
      new Error(`not_found: no product payload at ${jsonUrl}`),
      { code: "not_found", sourceUrl: resolved.url }
    );
  }

  if (
    !skuInHaystack(
      normalized.compact,
      product.handle,
      product.title,
      ...(product.variants || []).map((v) => v.sku)
    )
  ) {
    throw Object.assign(
      new Error(`not_found: SKU not present on resolved Guess PDP`),
      { code: "not_found", sourceUrl: resolved.url }
    );
  }

  return mapFromShopify(product, sku, resolved.url, {
    resolveVia: resolved.via || "",
  });
}

async function enrichSku(sku, options = {}) {
  const normalized = normalizeSku(sku);

  if (options.officialOnly || options.guessOnly) {
    try {
      return await enrichFromOfficial(sku, options);
    } catch (err) {
      return {
        status: err.code || "error",
        sku: normalized.compact,
        brand: BRAND,
        source: SOURCE_OFFICIAL,
        reason: err.message,
        sourceUrl: err.sourceUrl || null,
        scrapedAt: new Date().toISOString(),
      };
    }
  }

  if (
    options.collectiveOnly ||
    options.tataCliqOnly ||
    options.tgtLuxeOnly ||
    options.ethosOnly ||
    options.justInTimeOnly ||
    options.jitOnly
  ) {
    const retailer = await enrichFromRetailerFallback(sku, options);
    if (retailer && retailer.status === "ok") return retailer;
    return {
      status: "not_found",
      sku: normalized.compact,
      brand: BRAND,
      source: SOURCE_OFFICIAL,
      reason: "retailer-only scrape failed",
      sourceUrl: null,
      scrapedAt: new Date().toISOString(),
    };
  }

  if (!options.skipOfficial) {
    try {
      const official = await enrichFromOfficial(sku, options);
      if (official && official.status === "ok") {
        if (options.delayMs) await sleep(options.delayMs);
        return official;
      }
    } catch (err) {
      if (
        !options.skipRetailerFallback &&
        OFFICIAL_FAIL_CODES.has(err.code || "error")
      ) {
        return recoverAfterOfficialMiss(
          sku,
          {
            code: err.code || "error",
            reason: err.message,
            brand: BRAND,
            sku: normalized.compact,
            source: SOURCE_OFFICIAL,
            sourceUrl: err.sourceUrl || null,
          },
          {
            ...retailerOptions(sku, options),
            brand: BRAND,
            softMissHint: SOFT_MISS_HINT,
            sourceOfficial: SOURCE_OFFICIAL,
          }
        ).then((product) => polishRetailerProduct(product, normalized));
      }
      return {
        status: err.code || "error",
        sku: normalized.compact,
        brand: BRAND,
        source: SOURCE_OFFICIAL,
        reason: err.message,
        sourceUrl: err.sourceUrl || null,
        scrapedAt: new Date().toISOString(),
      };
    }
  }

  if (!options.skipRetailerFallback) {
    const retailer = await enrichFromRetailerFallback(sku, options);
    if (retailer && retailer.status === "ok") {
      if (options.delayMs) await sleep(options.delayMs);
      return retailer;
    }
  }

  return {
    status: "not_found",
    sku: normalized.compact,
    brand: BRAND,
    source: SOURCE_OFFICIAL,
    reason: SOFT_MISS_HINT,
    sourceUrl: null,
    scrapedAt: new Date().toISOString(),
  };
}

module.exports = {
  BRAND,
  SITE_ORIGIN,
  SOURCE_OFFICIAL,
  SOURCE_COLLECTIVE,
  SOURCE_TATA,
  SOURCE_TGT,
  SOURCE_ETHOS,
  SOURCE_JUSTINTIME,
  GUESS_RETAILER_ORDER,
  REF_URLS,
  JIT_REF_URLS,
  TATA_CLIQ_REF_URLS,
  normalizeSku,
  skuMatchKeys,
  resolveProductUrl,
  mapFromShopify,
  polishRetailerProduct,
  enrichFromRetailerFallback,
  enrichFromOfficial,
  enrichSku,
};
