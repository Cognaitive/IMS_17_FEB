"use strict";

/**
 * JIT-first India retailer brand module.
 * Same fill rules as DKNY: scrape details only, never publish.
 */

const path = require("path");
const { sleep } = require("./http");
const { buildSeo } = require("./seo");
const {
  enrichFromRetailerChain,
  recoverAfterOfficialMiss,
  SOURCE: RETAILER_SOURCE,
  JUSTINTIME_REF_URLS,
} = require("./retailerFallback");

function createRetailerBrand({
  brand,
  id,
  siteOrigin = "",
  preset = "extra_local",
  sourceOfficial,
}) {
  const BRAND = brand;
  const SOURCE_OFFICIAL = sourceOfficial || id;
  const SOFT_MISS_HINT = `${BRAND} official missing; retailer chain missed — pass --jit-url or save fixtures/`;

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

  function polishRetailerProduct(product, normalized) {
    if (!product || product.status !== "ok") return product;
    product.brand = BRAND;
    product.sku = normalized.compact;
    if (!product.officialSku) product.officialSku = normalized.compact;

    let title = String(product.title || "").trim();
    const escaped = BRAND.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    title = title.replace(new RegExp(`^${escaped}\\b`, "i"), BRAND).trim();
    if (title && !new RegExp(`^${escaped}\\b`, "i").test(title)) {
      title = `${BRAND} ${title}`;
    }
    product.title = title;
    Object.assign(product, buildSeo(product, { metaDescription: "" }));
    return product;
  }

  async function enrichFromRetailerFallback(sku, options = {}) {
    const normalized = normalizeSku(sku);
    const { product } = await enrichFromRetailerChain(sku, {
      ...options,
      brandHint: BRAND,
      preset: options.preset || preset,
      styleCandidates: normalized.styleCandidates,
      justInTimeUrl: options.justInTimeUrl || options.jitUrl || null,
      justInTimeRefUrls: {
        ...JUSTINTIME_REF_URLS,
        ...(options.justInTimeRefUrls || {}),
        ...(options.jitRefUrls || {}),
      },
      fixtureDir: options.fixtureDir || path.join(__dirname, "..", "fixtures"),
    });
    if (!product) return null;
    return polishRetailerProduct(product, normalized);
  }

  async function enrichSku(sku, options = {}) {
    const normalized = normalizeSku(sku);

    if (
      options.collectiveOnly ||
      options.tataCliqOnly ||
      options.tgtLuxeOnly ||
      options.ethosOnly ||
      options.justInTimeOnly ||
      options.jitOnly ||
      options.amazonOnly ||
      options.heliosOnly ||
      options.myntraOnly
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

    if (options.officialUrl || options.htmlPath) {
      const product = await recoverAfterOfficialMiss(
        sku,
        {
          code: "not_found",
          reason: "Official PDP not scraped; using India retailer chain",
          brand: BRAND,
          sku: normalized.compact,
          source: SOURCE_OFFICIAL,
          sourceUrl: options.officialUrl || null,
        },
        {
          ...options,
          brand: BRAND,
          brandHint: BRAND,
          sku: normalized.compact,
          preset,
          styleCandidates: normalized.styleCandidates,
          justInTimeUrl: options.justInTimeUrl || options.jitUrl || null,
          justInTimeRefUrls: {
            ...JUSTINTIME_REF_URLS,
            ...(options.justInTimeRefUrls || {}),
          },
          softMissHint: SOFT_MISS_HINT,
          sourceOfficial: SOURCE_OFFICIAL,
          fixtureDir: options.fixtureDir || path.join(__dirname, "..", "fixtures"),
        }
      );
      return polishRetailerProduct(product, normalized);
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

  return {
    BRAND,
    SITE_ORIGIN: siteOrigin,
    SOURCE_OFFICIAL,
    SOURCE_COLLECTIVE: RETAILER_SOURCE.COLLECTIVE,
    SOURCE_TATA: RETAILER_SOURCE.TATA,
    SOURCE_TGT: RETAILER_SOURCE.TGT,
    SOURCE_ETHOS: RETAILER_SOURCE.ETHOS,
    SOURCE_JUSTINTIME: RETAILER_SOURCE.JUSTINTIME,
    SOURCE_AMAZON: RETAILER_SOURCE.AMAZON,
    REF_URLS: {},
    JIT_REF_URLS: {},
    normalizeSku,
    skuMatchKeys,
    polishRetailerProduct,
    enrichFromRetailerFallback,
    enrichSku,
  };
}

module.exports = { createRetailerBrand };
