"use strict";

/**
 * Staff mismatch copilot: enrich a SKU from a pasted competitor PDP URL
 * (Tata / JIT / Helios / Collective / TGT / Ethos / Myntra).
 */

const { enrichFromTataCliq } = require("./tatacliq");
const { enrichFromJustInTime } = require("./justintime");
const { enrichFromHelios } = require("./helios");
const { enrichFromCollective } = require("./thecollective");
const { enrichFromTgtLuxe } = require("./tgtluxe");
const { enrichFromEthos } = require("./ethos");
const { enrichFromMyntra } = require("./myntra");
const { auditProductImages } = require("./retailerImageHygiene");

const SUPPORTED =
  "Tata Cliq, Just In Time, Helios, The Collective, TGT Luxe, Ethos, or Myntra";

function compactSku(raw) {
  return String(raw || "")
    .trim()
    .toUpperCase()
    .replace(/[.\-\s]/g, "");
}

function isGoogleHost(hostname) {
  const host = String(hostname || "")
    .toLowerCase()
    .replace(/\.$/, "")
    .replace(/^www\./, "");
  if (host === "google.com" || host.endsWith(".google.com")) return true;
  // google.co.in, google.co.uk, google.com.au, and other country search hosts
  return /^google\.(?:[a-z]{2,3})(?:\.[a-z]{2})?$/.test(host);
}

function firstHttpUrl(...values) {
  for (const value of values) {
    const inner = String(value || "").trim();
    if (/^https?:\/\//i.test(inner)) return inner;
  }
  return "";
}

/**
 * Staff often paste a Google result redirect (`/url?url=` or `/url?q=`)
 * instead of the retailer PDP. Peel those (and AMP `/amp/s/`) before
 * retailer detection. Non-Google URLs are returned unchanged.
 */
function unwrapRetailerUrl(raw) {
  let current = String(raw || "")
    .trim()
    .replace(/&amp;/gi, "&");
  for (let hop = 0; hop < 4; hop++) {
    let parsed;
    try {
      parsed = new URL(current);
    } catch {
      return current;
    }
    if (!isGoogleHost(parsed.hostname)) return current;
    const path = parsed.pathname.replace(/\/+$/, "") || "/";
    if (path === "/url") {
      const inner = firstHttpUrl(
        parsed.searchParams.get("url"),
        parsed.searchParams.get("q"),
        parsed.searchParams.get("u")
      );
      if (!inner || inner === current) return current;
      current = inner;
      continue;
    }
    if (path.startsWith("/amp/s/")) {
      const rest = parsed.pathname.replace(/^\/amp\/s\//, "").replace(/\/+$/, "");
      if (!rest) return current;
      const next = `https://${rest}${parsed.search || ""}`;
      if (next === current) return current;
      current = next;
      continue;
    }
    return current;
  }
  return current;
}

function detectRetailerFromUrl(url) {
  let host = "";
  try {
    host = new URL(unwrapRetailerUrl(url)).hostname.toLowerCase();
  } catch {
    return null;
  }
  if (host.includes("tatacliq")) return "tatacliq";
  if (host.includes("justintime")) return "justintime";
  if (host.includes("helioswatchstore") || /(^|\.)helios\./.test(host))
    return "helios";
  if (host.includes("thecollective")) return "collective";
  if (host.includes("tgtluxe")) return "tgtluxe";
  if (host.includes("ethoswatches") || host.includes("ethos")) return "ethos";
  if (host.includes("myntra")) return "myntra";
  return null;
}

/**
 * @param {string} sku
 * @param {string} url
 * @param {{ brandHint?: string, timeoutMs?: number }} [options]
 */
async function enrichFromCompetitorUrl(sku, url, options = {}) {
  const sourceUrl = unwrapRetailerUrl(url);
  if (!sourceUrl) {
    return { status: "error", reason: "Competitor URL is required" };
  }
  let parsed;
  try {
    parsed = new URL(sourceUrl);
  } catch {
    return { status: "error", reason: "Invalid URL", sourceUrl };
  }
  if (!/^https?:$/i.test(parsed.protocol)) {
    return { status: "error", reason: "URL must be http(s)", sourceUrl };
  }

  const retailer = detectRetailerFromUrl(sourceUrl);
  if (!retailer) {
    return {
      status: "error",
      reason: `Unsupported retailer URL. Paste a PDP from ${SUPPORTED}.`,
      sourceUrl,
    };
  }

  const brandHint = options.brandHint || "Watch";
  const timeoutMs = options.timeoutMs;
  const compact = compactSku(sku);
  const common = { brandHint, timeoutMs, resolveBySku: false };

  let result;
  if (retailer === "tatacliq") {
    result = await enrichFromTataCliq(compact, {
      ...common,
      tataCliqUrl: sourceUrl,
    });
  } else if (retailer === "justintime") {
    result = await enrichFromJustInTime(compact, {
      ...common,
      justInTimeUrl: sourceUrl,
    });
  } else if (retailer === "helios") {
    result = await enrichFromHelios(compact, {
      ...common,
      heliosUrl: sourceUrl,
    });
  } else if (retailer === "collective") {
    result = await enrichFromCollective(compact, {
      ...common,
      collectiveUrl: sourceUrl,
    });
  } else if (retailer === "tgtluxe") {
    result = await enrichFromTgtLuxe(compact, {
      ...common,
      tgtLuxeUrl: sourceUrl,
    });
  } else if (retailer === "ethos") {
    result = await enrichFromEthos(compact, {
      ...common,
      ethosUrl: sourceUrl,
    });
  } else if (retailer === "myntra") {
    result = await enrichFromMyntra(compact, {
      ...common,
      myntraUrl: sourceUrl,
    });
  } else {
    return {
      status: "error",
      reason: `Unsupported retailer URL. Paste a PDP from ${SUPPORTED}.`,
      sourceUrl,
    };
  }

  if (result && result.status === "ok") {
    if (!result.source) result.source = retailer;
    auditProductImages(result);
  }
  return result;
}

module.exports = {
  SUPPORTED,
  compactSku,
  unwrapRetailerUrl,
  detectRetailerFromUrl,
  enrichFromCompetitorUrl,
};
