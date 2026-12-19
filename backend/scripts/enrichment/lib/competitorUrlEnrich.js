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

/** Staff pastes often include a label plus the URL on the same line. */
function extractHttpUrl(raw) {
  const text = String(raw || "")
    .trim()
    .replace(/&amp;/gi, "&");
  const match = text.match(/https?:\/\/[^\s<>"'\\]+/i);
  if (!match) return text;
  return match[0].replace(/[),.;]+$/g, "");
}

const REDIRECT_HOPS = 5;
const REDIRECT_TIMEOUT_MS = 5000;
const REDIRECT_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36";

function bareHost(hostname) {
  return String(hostname || "")
    .toLowerCase()
    .replace(/\.$/, "")
    .replace(/^www\./, "");
}

function isGoogleHost(hostname) {
  const host = bareHost(hostname);
  if (host === "google.com" || host.endsWith(".google.com")) return true;
  // google.co.in, google.co.uk, google.com.au, and other country search hosts
  return /^google\.(?:[a-z]{2,3})(?:\.[a-z]{2})?$/.test(host);
}

function isAdRedirectHost(hostname) {
  const host = bareHost(hostname);
  return (
    host === "googleadservices.com" ||
    host.endsWith(".googleadservices.com") ||
    host === "doubleclick.net" ||
    host.endsWith(".doubleclick.net") ||
    host === "googlesyndication.com" ||
    host.endsWith(".googlesyndication.com")
  );
}

function isGoogleRedirectHost(hostname) {
  const host = bareHost(hostname);
  if (host === "share.google" || host.endsWith(".share.google")) return true;
  return isGoogleHost(hostname) || isAdRedirectHost(hostname);
}

function firstHttpUrl(...values) {
  for (const value of values) {
    const inner = String(value || "").trim();
    if (/^https?:\/\//i.test(inner)) return inner;
  }
  return "";
}

function queryDestination(parsed) {
  return firstHttpUrl(
    parsed.searchParams.get("url"),
    parsed.searchParams.get("q"),
    parsed.searchParams.get("u"),
    parsed.searchParams.get("adurl")
  );
}

/**
 * Google result wrappers that hide the PDP in a query param
 * (`/url?url=`, `/aclk?adurl=`, AMP `/amp/s/`).
 */
function shouldPeelGoogleQuery(parsed) {
  const path = (parsed.pathname.replace(/\/+$/, "") || "/").toLowerCase();
  if (path === "/url" || path === "/aclk" || path.endsWith("/aclk")) return true;
  return isAdRedirectHost(parsed.hostname);
}

/**
 * share.google and Google click URLs redirect; the PDP is not in the query.
 * Only these hosts are fetched. A later retailer Location is not requested.
 */
function isGoogleClickUrl(parsed) {
  if (!parsed || !isGoogleRedirectHost(parsed.hostname)) return false;
  const host = bareHost(parsed.hostname);
  if (host === "share.google" || host.endsWith(".share.google")) return true;
  if (isAdRedirectHost(parsed.hostname)) return true;
  const path = (parsed.pathname.replace(/\/+$/, "") || "/").toLowerCase();
  if (path === "/url" || path.startsWith("/url/")) return true;
  if (path === "/aclk" || path.endsWith("/aclk")) return true;
  if (path === "/clk" || path.startsWith("/clk/")) return true;
  if (path === "/share.google" || path.endsWith("/share.google")) return true;
  if (path.startsWith("/amp/s/")) return true;
  if (path === "/pagead" || path.startsWith("/pagead/")) return true;
  return false;
}

/**
 * Staff often paste a Google result redirect (`/url?url=` or `/url?q=`)
 * instead of the retailer PDP. Peel those (and AMP `/amp/s/`) before
 * retailer detection. Non-Google URLs are returned unchanged.
 */
function unwrapRetailerUrl(raw) {
  let current = extractHttpUrl(raw);
  for (let hop = 0; hop < 4; hop++) {
    let parsed;
    try {
      parsed = new URL(current);
    } catch {
      return current;
    }
    if (!isGoogleRedirectHost(parsed.hostname)) return current;
    const path = parsed.pathname.replace(/\/+$/, "") || "/";
    if (shouldPeelGoogleQuery(parsed)) {
      const inner = queryDestination(parsed);
      if (!inner || inner === current) return current;
      current = inner;
      continue;
    }
    if (path.toLowerCase().startsWith("/amp/s/")) {
      const rest = parsed.pathname.replace(/^\/amp\/s\//i, "").replace(/\/+$/, "");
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

async function readRedirect(url, method, timeoutMs, fetchImpl) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl(url, {
      method,
      redirect: "manual",
      signal: controller.signal,
      headers: {
        "User-Agent": REDIRECT_UA,
        Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "en-US,en;q=0.9",
      },
    });
    const location = res.headers?.get?.("location") || res.location || "";
    try {
      await res.body?.cancel?.();
    } catch {
      /* ignore */
    }
    return {
      status: res.status || 0,
      location: String(location || "").trim(),
    };
  } catch {
    return { status: 0, location: "" };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Follow share.google / aclk / other Google click redirects (HEAD, then GET)
 * until the Location is no longer a Google click URL, or hops run out.
 * @param {string} raw
 * @param {{ timeoutMs?: number, maxHops?: number, fetchImpl?: Function }} [options]
 */
async function resolveRetailerUrl(raw, options = {}) {
  let current = unwrapRetailerUrl(raw);
  if (!current) return current;
  const timeoutMs = options.timeoutMs || REDIRECT_TIMEOUT_MS;
  const maxHops = options.maxHops || REDIRECT_HOPS;
  const fetchImpl = options.fetchImpl || fetch;
  for (let hop = 0; hop < maxHops; hop++) {
    let parsed;
    try {
      parsed = new URL(current);
    } catch {
      return current;
    }
    if (!/^https?:$/i.test(parsed.protocol)) return current;
    if (!isGoogleClickUrl(parsed)) return current;
    const head = await readRedirect(current, "HEAD", timeoutMs, fetchImpl);
    let location = head.location;
    if (!location) {
      const get = await readRedirect(current, "GET", timeoutMs, fetchImpl);
      location = get.location;
    }
    if (!location) return current;
    let next;
    try {
      next = new URL(location, current);
    } catch {
      return current;
    }
    if (!/^https?:$/i.test(next.protocol)) return current;
    const resolved = unwrapRetailerUrl(next.href);
    if (!resolved || resolved === current) return current;
    current = resolved;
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
  const sourceUrl = await resolveRetailerUrl(url, options);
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
  extractHttpUrl,
  unwrapRetailerUrl,
  resolveRetailerUrl,
  detectRetailerFromUrl,
  enrichFromCompetitorUrl,
};
