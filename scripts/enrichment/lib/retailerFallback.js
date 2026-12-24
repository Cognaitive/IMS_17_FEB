"use strict";

/**
 * Shared India-retailer miss-recovery chain for enrichment brands.
 *
 * Default luxury order (official already missed):
 *   The Collective → Tata Cliq Luxury → TGT Luxe → Ethos
 *
 * Fashion / Armani order typically:
 *   Amazon.in (brand-owned) → Tata Cliq Luxury → Ethos
 *
 * Brands pass enabled steps; Tata Cliq is always included unless skipTataCliq.
 * Official bot-blocks (CF/Akamai/403) must call recoverAfterOfficialMiss —
 * never hard-fail Get details with raw fetch_failed.
 */

const { enrichFromTataCliq, SOURCE_ID: TATA } = require("./tatacliq");
const { enrichFromCollective, SOURCE_ID: COLLECTIVE } = require("./thecollective");
const { enrichFromTgtLuxe, SOURCE_ID: TGT } = require("./tgtluxe");
const { enrichFromEthos, SOURCE_ID: ETHOS } = require("./ethos");
const {
  enrichFromJustInTime,
  SOURCE_ID: JUSTINTIME,
  REF_URLS: JUSTINTIME_REF_URLS,
} = require("./justintime");
const {
  enrichFromHelios,
  SOURCE_ID: HELIOS,
  REF_URLS: HELIOS_REF_URLS,
} = require("./helios");
const {
  enrichFromMyntra,
  SOURCE_ID: MYNTRA,
  REF_URLS: MYNTRA_REF_URLS,
} = require("./myntra");
const { enrichFromAmazon, SOURCE_ID: AMAZON } = require("./amazon");
const { enrichFromWatchbrand, SOURCE_ID: WATCHBRAND } = require("./watchbrand");
const { enrichFromFlipkart, SOURCE_ID: FLIPKART } = require("./flipkart");
const { enrichFromShopifyDealers, SOURCE_ID: SHOPIFYDEALERS } = require("./shopifyDealers");
const { auditProductImages } = require("./retailerImageHygiene");

/** Known Tata Cliq Luxury PDPs for recent miss recoveries (compact SKU → URL). */
const TATA_CLIQ_REF_URLS = {
  R22894153:
    "https://luxury.tatacliq.com/rado-coupole-classic-men-41-mm/p-mp000000010718112",
  AR11123:
    "https://luxury.tatacliq.com/emporio-armani-ar11123-silver-aviator-watch-for-men/p-mp000000004650721",
  AR11170:
    "https://luxury.tatacliq.com/emporio-armani-ar11170-white-gianni-t-bar-watch-for-women/p-mp000000004650736",
  AR1704:
    "https://luxury.tatacliq.com/emporio-armani-ar1704-men-watches/p-mp000000003291693",
  AX2706:
    "https://luxury.tatacliq.com/armani-exchange-ax2706-cayde-analog-watch-for-men/p-mp000000014437942",
  AX2716:
    "https://luxury.tatacliq.com/armani-exchange-ax2716-cayde-multifunction-analog-watch-for-men/p-mp000000014437964",
  AX4301:
    "https://luxury.tatacliq.com/armani-exchange-sync-men-42-mm/p-mp000000030943337",
  "2B58BFBROBO":
    "https://luxury.tatacliq.com/alexandre-christie-passion-quartz-multifunction-women-36-mm-2b58bfbrobo/p-mp000000032996347",
  MK4829:
    "https://luxury.tatacliq.com/michael-kors-mk4829-emery-analog-watch-for-women/p-mp000000022315166",
  MK4846:
    "https://luxury.tatacliq.com/michael-kors-mk4846-harlowe-analog-watch-for-women/p-mp000000023308643",
  MK4926:
    "https://luxury.tatacliq.com/michael-kors-lexington-women-33-mm/p-mp000000027688577",
  MK7573:
    "https://luxury.tatacliq.com/michael-kors-pyper-women-32-mm/p-mp000000029895772",
  MK9220:
    "https://luxury.tatacliq.com/michael-kors-billie-men-44-mm/p-mp000000027688507",
  MK9224:
    "https://luxury.tatacliq.com/michael-kors-lexington-men-44-mm/p-mp000000027688510",
  MK9282:
    "https://luxury.tatacliq.com/michael-kors-hayes-men-40-mm/p-mp000000031884288",
  FS6187:
    "https://luxury.tatacliq.com/fossil-machine-men-41-mm/p-mp000000031884284",
  GW1061G2:
    "https://luxury.tatacliq.com/guess-velocity-men-43-mm/p-mp000000030856714",
};

/** Known TGT Luxe PDPs (compact SKU → URL). */
const TGT_LUXE_REF_URLS = {
  MKO1081:
    "https://tgtluxe.com/products/michael-kors-melissa-rose-gold-dial-quartz-women-watch-mko1081",
  MKO1235:
    "https://tgtluxe.com/products/michael-kors-oversized-lennox-blue-dial-quartz-men-watch-mko1235",
};

/** Known Ethos PDPs (compact SKU → URL). */
const ETHOS_REF_URLS = {
  R22894153:
    "https://www.ethoswatches.com/product-rado-coupole-r22894153.html",
  R22910153:
    "https://www.ethoswatches.com/product-rado-coupole-r22910153.html",
};

const PRESETS = {
  /**
   * Default luxury miss chain (official already missed):
   * Collective → Tata Cliq → Helios → Just In Time → TGT Luxe → Ethos
   */
  luxury: [
    "collective",
    "tatacliq",
    "helios",
    "justintime",
    "myntra",
    "tgtluxe",
    "ethos",
  ],
  /**
   * Casio India codes (ED### / A####): same as luxury; JIT after Tata Cliq.
   * Official casio.com is often CF/Akamai-blocked for Node.
   */
  casio: [
    "collective",
    "tatacliq",
    "helios",
    "justintime",
    "myntra",
    "tgtluxe",
    "ethos",
  ],
  /**
   * Philipp Plein / fashion refs where JIT carries stock: try JIT first.
   */
  jit_first: [
    "justintime",
    "helios",
    "myntra",
    "collective",
    "tatacliq",
    "tgtluxe",
    "ethos",
  ],
  /**
   * Armani / AX: Tata → Helios → Just In Time → Ethos.
   * Helios gallery preferred when fixture/REF available (Node often CF-blocked).
   */
  armani: ["tatacliq", "helios", "justintime", "myntra", "ethos"],
  tatacliq_ethos: ["tatacliq", "helios", "justintime", "myntra", "ethos"],
  /**
   * Extra catalog brands (DW, Boss, Movado, …): same India chain that
   * passed the extra-brand Get details stress test. Core-brand presets stay unchanged.
   */
  extra_local: [
    "tgtluxe",
    "shopifydealers",
    "justintime",
    "watchbrand",
    "flipkart",
    "amazon",
    "helios",
    "myntra",
    "collective",
    "tatacliq",
    "ethos",
  ],
};

/** Official scrape outcomes that should trigger India retailer recovery. */
const OFFICIAL_FAIL_CODES = new Set([
  "not_found",
  "fetch_failed",
  "error",
  "blocked",
]);

function compactSku(raw) {
  return String(raw || "")
    .trim()
    .toUpperCase()
    .replace(/[.\-_\s]/g, "");
}

function isOfficialFailStatus(status) {
  return OFFICIAL_FAIL_CODES.has(status || "error");
}

function resolveTataUrl(compact, options = {}) {
  return (
    options.tataCliqUrl ||
    (options.tataCliqRefUrls && options.tataCliqRefUrls[compact]) ||
    TATA_CLIQ_REF_URLS[compact] ||
    null
  );
}

function resolveEthosUrl(compact, options = {}) {
  return (
    options.ethosUrl ||
    (options.ethosRefUrls && options.ethosRefUrls[compact]) ||
    ETHOS_REF_URLS[compact] ||
    null
  );
}

function resolveTgtLuxeUrl(compact, options = {}) {
  return (
    options.tgtLuxeUrl ||
    (options.tgtLuxeRefUrls && options.tgtLuxeRefUrls[compact]) ||
    TGT_LUXE_REF_URLS[compact] ||
    null
  );
}

function resolveJustInTimeUrl(compact, options = {}) {
  return (
    options.justInTimeUrl ||
    options.jitUrl ||
    (options.justInTimeRefUrls && options.justInTimeRefUrls[compact]) ||
    (options.jitRefUrls && options.jitRefUrls[compact]) ||
    JUSTINTIME_REF_URLS[compact] ||
    null
  );
}

function resolveHeliosUrl(compact, options = {}) {
  return (
    options.heliosUrl ||
    (options.heliosRefUrls && options.heliosRefUrls[compact]) ||
    HELIOS_REF_URLS[compact] ||
    null
  );
}

function resolveMyntraUrl(compact, options = {}) {
  return (
    options.myntraUrl ||
    (options.myntraRefUrls && options.myntraRefUrls[compact]) ||
    MYNTRA_REF_URLS[compact] ||
    null
  );
}

function buildSteps(sku, options = {}) {
  const compact = compactSku(sku);
  const brandHint = options.brandHint || "Watch";
  const preset = options.preset || "luxury";
  let order = Array.isArray(options.order)
    ? options.order.slice()
    : (PRESETS[preset] || PRESETS.luxury).slice();

  // Ensure Just In Time is in the chain for every brand (after Tata Cliq)
  // unless explicitly skipped. Casio/Phillip Plein and other India refs
  // often live on justintime.in when official/Collective miss.
  if (!options.skipJustInTime && !order.includes("justintime")) {
    const tataIdx = order.indexOf("tatacliq");
    if (tataIdx >= 0) order.splice(tataIdx + 1, 0, "justintime");
    else {
      const collIdx = order.indexOf("collective");
      if (collIdx >= 0) order.splice(collIdx + 1, 0, "justintime");
      else order.push("justintime");
    }
  }

  // Hard guarantee: Tata Cliq always present unless explicitly skipped.
  if (!options.skipTataCliq && !order.includes("tatacliq")) {
    const ethosIdx = order.indexOf("ethos");
    if (ethosIdx >= 0) order.splice(ethosIdx, 0, "tatacliq");
    else order.push("tatacliq");
  }
  if (options.skipTataCliq) order = order.filter((s) => s !== "tatacliq");
  if (options.skipCollective) order = order.filter((s) => s !== "collective");
  if (options.skipTgtLuxe) order = order.filter((s) => s !== "tgtluxe");
  if (options.skipEthos) order = order.filter((s) => s !== "ethos");
  if (options.skipJustInTime) order = order.filter((s) => s !== "justintime");
  if (options.skipHelios) order = order.filter((s) => s !== "helios");
  if (options.skipMyntra) order = order.filter((s) => s !== "myntra");
  if (options.skipAmazon) order = order.filter((s) => s !== "amazon");
  if (options.skipWatchbrand) order = order.filter((s) => s !== "watchbrand");
  if (options.skipFlipkart) order = order.filter((s) => s !== "flipkart");
  if (options.skipShopifyDealers) order = order.filter((s) => s !== "shopifydealers");

  if (options.collectiveOnly) order = ["collective"];
  if (options.tataCliqOnly) order = ["tatacliq"];
  if (options.tgtLuxeOnly) order = ["tgtluxe"];
  if (options.ethosOnly) order = ["ethos"];
  if (options.justInTimeOnly || options.jitOnly) order = ["justintime"];
  if (options.heliosOnly) order = ["helios"];
  if (options.myntraOnly) order = ["myntra"];
  if (options.amazonOnly) order = ["amazon"];
  if (options.watchbrandOnly) order = ["watchbrand"];
  if (options.flipkartOnly) order = ["flipkart"];

  const timeoutMs = options.timeoutMs;
  const steps = [];

  for (const id of order) {
    if (id === "collective") {
      steps.push({
        id: COLLECTIVE,
        label: "The Collective",
        run: () =>
          enrichFromCollective(compact, {
            collectiveUrl: options.collectiveUrl || null,
            brandHint,
            timeoutMs,
            resolveBySku: options.resolveCollectiveBySku !== false,
          }),
      });
    } else if (id === "tatacliq") {
      steps.push({
        id: TATA,
        label: "Tata Cliq Luxury",
        run: () =>
          enrichFromTataCliq(compact, {
            tataCliqUrl: resolveTataUrl(compact, options),
            brandHint,
            timeoutMs,
            resolveBySku: options.resolveTataCliqBySku !== false,
            refUrls: { ...TATA_CLIQ_REF_URLS, ...(options.tataCliqRefUrls || {}) },
          }),
      });
    } else if (id === "helios") {
      steps.push({
        id: HELIOS,
        label: "Helios",
        run: () =>
          enrichFromHelios(compact, {
            heliosUrl: resolveHeliosUrl(compact, options),
            heliosHtmlPath: options.heliosHtmlPath || null,
            fixtureDir: options.fixtureDir || null,
            preferFixture: options.preferFixture || false,
            brandHint,
            timeoutMs,
            resolveBySku: options.resolveHeliosBySku !== false,
            heliosRefUrls: {
              ...HELIOS_REF_URLS,
              ...(options.heliosRefUrls || {}),
            },
          }),
      });
    } else if (id === "justintime") {
      steps.push({
        id: JUSTINTIME,
        label: "Just In Time",
        run: () =>
          enrichFromJustInTime(compact, {
            justInTimeUrl: resolveJustInTimeUrl(compact, options),
            brandHint,
            timeoutMs,
            resolveBySku: options.resolveJustInTimeBySku !== false,
            justInTimeRefUrls: {
              ...JUSTINTIME_REF_URLS,
              ...(options.justInTimeRefUrls || {}),
              ...(options.jitRefUrls || {}),
            },
            model: options.model || null,
            styleCandidates: options.styleCandidates || [],
            fixtureDir: options.fixtureDir || null,
            preferFixture: options.preferFixture || false,
          }),
      });
    } else if (id === "tgtluxe") {
      steps.push({
        id: TGT,
        label: "TGT Luxe",
        run: () =>
          enrichFromTgtLuxe(compact, {
            tgtLuxeUrl: resolveTgtLuxeUrl(compact, options),
            brandHint,
            timeoutMs,
            resolveBySku: options.resolveTgtLuxeBySku !== false,
          }),
      });
    } else if (id === "ethos") {
      steps.push({
        id: ETHOS,
        label: "Ethos",
        run: () =>
          enrichFromEthos(compact, {
            ethosUrl: resolveEthosUrl(compact, options),
            ethosHtmlPath: options.ethosHtmlPath || null,
            fixtureDir: options.fixtureDir || null,
            preferFixture: options.preferFixture || false,
            brandHint,
            timeoutMs,
            resolveBySku: options.resolveEthosBySku !== false,
            refUrls: { ...ETHOS_REF_URLS, ...(options.ethosRefUrls || {}) },
          }),
      });
    } else if (id === "myntra") {
      steps.push({
        id: MYNTRA,
        label: "Myntra",
        run: () =>
          enrichFromMyntra(compact, {
            myntraUrl: resolveMyntraUrl(compact, options),
            fixtureDir: options.fixtureDir || null,
            preferFixture: options.preferFixture || false,
            brandHint,
            timeoutMs,
            resolveBySku: options.resolveMyntraBySku !== false,
            myntraRefUrls: {
              ...MYNTRA_REF_URLS,
              ...(options.myntraRefUrls || {}),
            },
            styleCandidates: options.styleCandidates || [],
            model: options.model || null,
          }),
      });
    } else if (id === "amazon") {
      steps.push({
        id: AMAZON,
        label: "Amazon.in",
        run: () =>
          enrichFromAmazon(compact, {
            amazonUrl: options.amazonUrl || null,
            amazonHtmlPath: options.amazonHtmlPath || null,
            amazonRefUrls: options.amazonRefUrls || options.refAmazon || null,
            fixtureDir: options.fixtureDir || null,
            preferFixture: options.preferFixture || false,
            brandHint,
            timeoutMs,
            resolveBySku: options.resolveAmazonBySku !== false,
            delayMs: options.delayMs,
          }),
      });
    } else if (id === "watchbrand") {
      steps.push({
        id: WATCHBRAND,
        label: "WatchBrand.in",
        run: () =>
          enrichFromWatchbrand(compact, {
            watchbrandUrl: options.watchbrandUrl || null,
            brandHint,
            timeoutMs,
          }),
      });
    } else if (id === "flipkart") {
      steps.push({
        id: FLIPKART,
        label: "Flipkart",
        run: () =>
          enrichFromFlipkart(compact, {
            flipkartUrl: options.flipkartUrl || null,
            brandHint,
            timeoutMs,
          }),
      });
    } else if (id === "shopifydealers") {
      steps.push({
        id: SHOPIFYDEALERS,
        label: "India Shopify dealers",
        run: () =>
          enrichFromShopifyDealers(compact, {
            brandHint,
            timeoutMs,
          }),
      });
    }
  }
  return steps;
}

/**
 * Run the retailer chain until the first ok product.
 * @returns {{ product: object|null, attempts: object }}
 */
async function enrichFromRetailerChain(sku, options = {}) {
  const steps = buildSteps(sku, options);
  const attempts = {};

  for (const step of steps) {
    try {
      if (options.log !== false) {
        console.warn(`  trying ${step.label}…`);
      }
      const result = await step.run();
      attempts[step.id] = {
        status: result && result.status,
        reason: (result && result.reason) || null,
        sourceUrl: (result && result.sourceUrl) || null,
      };
      if (result && result.status === "ok") {
        if (!result.source) result.source = step.id;
        if (!result.warnings) result.warnings = [];
        const warnKey = `india_retailer_${step.id}_fallback`;
        if (!result.warnings.includes(warnKey)) result.warnings.push(warnKey);
        // Hard gate: strip certificate / retailer-logo slides before forward
        auditProductImages(result);
        return { product: result, attempts };
      }
    } catch (err) {
      attempts[step.id] = {
        status: err.code || "error",
        reason: err.message,
        sourceUrl: err.sourceUrl || null,
      };
    }
  }
  return { product: null, attempts };
}

function softMissReason(options = {}) {
  const hint =
    options.softMissHint ||
    "Official site blocked or missing; retailer chain missed — save PDP HTML to fixtures/ or pass tatacliq_url";
  const bits = [hint];
  const officialReason = options.officialReason;
  const blockRe =
    options.blockPattern ||
    /Cloudflare|Akamai|fetch_failed|403|Access Denied|blocked/i;
  const blockLabel = options.blockLabel || "official HTML fetch blocked";
  if (
    officialReason &&
    !blockRe.test(String(officialReason)) &&
    !/may be blocking Node|often blocks Node/i.test(String(officialReason))
  ) {
    bits.unshift(officialReason);
  } else if (blockRe.test(String(officialReason || ""))) {
    bits.unshift(blockLabel);
  } else if (officialReason) {
    bits.unshift(officialReason);
  }
  const attemptSummary = Object.entries(options.retailerAttempts || {})
    .map(([id, a]) => `${id}:${(a && a.status) || "?"}`)
    .join(", ");
  if (attemptSummary) bits.push(`retailers [${attemptSummary}]`);
  return bits.join(" — ");
}

/**
 * Shared Get-details recovery after official miss/403/Akamai.
 * @returns {Promise<object>} ok product or softened not_found with retailerAttempts
 */
async function recoverAfterOfficialMiss(sku, officialFail, options = {}) {
  const failStatus =
    (officialFail && (officialFail.code || officialFail.status)) || "error";
  const officialReason =
    (officialFail && (officialFail.reason || officialFail.message)) || null;
  const officialSourceUrl =
    (officialFail && officialFail.sourceUrl) || options.sourceUrl || null;
  const brand =
    options.brand ||
    (officialFail && officialFail.brand) ||
    options.brandHint ||
    "Watch";
  const outSku =
    options.sku ||
    (officialFail && officialFail.sku) ||
    compactSku(sku);

  const baseSoft = {
    status: failStatus === "fetch_failed" ? "not_found" : failStatus,
    sku: outSku,
    brand,
    source:
      options.sourceOfficial || (officialFail && officialFail.source) || null,
    sourceUrl: officialSourceUrl,
    scrapedAt: new Date().toISOString(),
    ...(options.extraFields || {}),
  };

  if (options.skipRetailerFallback || !isOfficialFailStatus(failStatus)) {
    return {
      ...baseSoft,
      reason: officialReason || baseSoft.status,
    };
  }

  const { product, attempts } = await enrichFromRetailerChain(sku, {
    ...options,
    brandHint: options.brandHint || brand,
    preset: options.preset || "luxury",
  });
  if (product && product.status === "ok") {
    product.officialFallbackReason = officialReason;
    return product;
  }

  return {
    ...baseSoft,
    status: "not_found",
    reason: softMissReason({
      softMissHint: options.softMissHint,
      officialReason,
      retailerAttempts: attempts,
      blockPattern: options.blockPattern,
      blockLabel: options.blockLabel,
    }),
    retailerAttempts: attempts,
  };
}

module.exports = {
  PRESETS,
  TATA_CLIQ_REF_URLS,
  TGT_LUXE_REF_URLS,
  ETHOS_REF_URLS,
  JUSTINTIME_REF_URLS,
  HELIOS_REF_URLS,
  MYNTRA_REF_URLS,
  OFFICIAL_FAIL_CODES,
  compactSku,
  buildSteps,
  enrichFromRetailerChain,
  recoverAfterOfficialMiss,
  softMissReason,
  isOfficialFailStatus,
  resolveTataUrl,
  resolveTgtLuxeUrl,
  resolveEthosUrl,
  resolveJustInTimeUrl,
  resolveHeliosUrl,
  resolveMyntraUrl,
  SOURCE: {
    TATA,
    COLLECTIVE,
    TGT,
    ETHOS,
    JUSTINTIME,
    HELIOS,
    MYNTRA,
    AMAZON,
    WATCHBRAND,
    FLIPKART,
    SHOPIFYDEALERS,
  },
};
