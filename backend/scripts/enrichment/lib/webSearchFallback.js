"use strict";

/**
 * Last-resort SKU lookup after official + India retailer recovery miss,
 * and after a pasted mismatch URL fails.
 *
 * Search by exact SKU + brand, open candidate PDPs, and accept a page only
 * when it names that SKU. Generic family pages that never mention the SKU
 * are rejected.
 */

const { fetchText, sleep } = require("./http");
const { auditProductImages } = require("./retailerImageHygiene");
const {
  detectRetailerFromUrl,
  enrichFromCompetitorUrl,
} = require("./competitorUrlEnrich");
const { resolveTgtLuxeUrlBySku } = require("./tgtluxe");
const { resolveJustInTimeUrlBySku } = require("./justintime");
const { resolveMyntraUrlBySku } = require("./myntra");

const SOURCE_ID = "websearch";
const MAX_CANDIDATES = 8;
const SEARCH_TIMEOUT_MS = 12000;
const PAGE_TIMEOUT_MS = 15000;

const SKIP_HOST_RE =
  /(^|\.)(youtube\.com|youtu\.be|facebook\.com|instagram\.com|twitter\.com|x\.com|wikipedia\.org|bing\.com|duckduckgo\.com|google\.[a-z.]+|gstatic\.com|schema\.org|microsoft\.com|cricbuzz\.com|zhihu\.com|baidu\.com)$/i;

const WATCH_HOST_RE =
  /(tatacliq|tgtluxe|justintime|helios|ethos|myntra|thecollective|kamalwatch|swisstimehouse|titan\.co\.in|alexandrechristie|albawatches|krishnawatch|baftic|casio|citizen|longines|seiko|fossil|timex)/i;

const SHOPIFY_SUGGEST_ORIGINS = [
  "https://tgtluxe.com",
  "https://justintime.in",
  "https://www.kamalwatch.com",
];

function compactSku(raw) {
  return String(raw || "")
    .trim()
    .toUpperCase()
    .replace(/[.\-_\s]/g, "");
}

function extractHttpUrl(raw) {
  const text = String(raw || "")
    .trim()
    .replace(/&amp;/gi, "&");
  const match = text.match(/https?:\/\/[^\s<>"'\\]+/i);
  if (!match) return text;
  return match[0].replace(/[),.;]+$/g, "");
}

function haystackNamesSku(sku, ...parts) {
  const compact = compactSku(sku);
  if (!compact) return false;
  const hay = compactSku(parts.filter(Boolean).join(" "));
  return hay.includes(compact);
}

function hostOf(url) {
  try {
    return new URL(url).hostname.replace(/^www\./i, "").toLowerCase();
  } catch {
    return "";
  }
}

function looksLikePdpUrl(url) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (!/^https?:$/i.test(parsed.protocol)) return false;
  const host = parsed.hostname.replace(/^www\./i, "");
  if (SKIP_HOST_RE.test(host)) return false;
  const path = parsed.pathname.toLowerCase();
  if (path === "/" || path === "") return false;
  if (/\/search\b|\/collections\/?$|\/category\b|\/tag\//i.test(path)) {
    return false;
  }
  return true;
}

function candidateLooksRelevant(sku, brand, url) {
  if (!looksLikePdpUrl(url)) return false;
  if (haystackNamesSku(sku, url)) return true;
  const host = hostOf(url);
  if (WATCH_HOST_RE.test(host) || detectRetailerFromUrl(url)) return true;
  const brandSlug = String(brand || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "");
  return Boolean(brandSlug && host.replace(/[^a-z0-9]+/g, "").includes(brandSlug));
}

function stripUrlQuery(url) {
  try {
    const parsed = new URL(url);
    parsed.search = "";
    parsed.hash = "";
    return parsed.href;
  } catch {
    return String(url || "").split("?")[0];
  }
}

function decodeBingTarget(href) {
  try {
    const parsed = new URL(href, "https://www.bing.com");
    const raw = parsed.searchParams.get("u");
    if (!raw) return "";
    const b64 = raw.replace(/^a1/i, "");
    const decoded = Buffer.from(b64, "base64").toString("utf8");
    return /^https?:\/\//i.test(decoded) ? decoded : "";
  } catch {
    return "";
  }
}

function extractSearchResultUrls(html) {
  const text = String(html || "")
    .replace(/&amp;/g, "&")
    .replace(/\\u002F/g, "/")
    .replace(/\\\//g, "/");
  const found = [];
  const push = (raw) => {
    let url = String(raw || "").trim();
    if (!url) return;
    try {
      url = decodeURIComponent(url);
    } catch {
      /* keep raw */
    }
    url = url.split("#")[0];
    if (!looksLikePdpUrl(url)) return;
    if (!found.includes(url)) found.push(url);
  };

  for (const match of text.matchAll(/[?&]uddg=([^&"]+)/gi)) {
    push(match[1]);
  }
  for (const match of text.matchAll(/href="(https?:\/\/[^"]+)"/gi)) {
    const href = match[1];
    if (/bing\.com\/ck\//i.test(href)) {
      push(decodeBingTarget(href));
    } else {
      push(href);
    }
  }
  for (const match of text.matchAll(/<cite[^>]*>([\s\S]*?)<\/cite>/gi)) {
    const cite = match[1].replace(/<[^>]+>/g, "").replace(/\s*›\s*/g, "/");
    if (/^https?:\/\//i.test(cite)) push(cite);
    else if (/^[a-z0-9.-]+\.[a-z]{2,}\//i.test(cite)) push(`https://${cite}`);
  }
  return found;
}

function rankCandidates(sku, urls) {
  const compact = compactSku(sku).toLowerCase();
  return [...urls].sort((a, b) => {
    const aHit = compactSku(a).toLowerCase().includes(compact) ? 0 : 1;
    const bHit = compactSku(b).toLowerCase().includes(compact) ? 0 : 1;
    if (aHit !== bHit) return aHit - bHit;
    const aRetail = detectRetailerFromUrl(a) ? 0 : 1;
    const bRetail = detectRetailerFromUrl(b) ? 0 : 1;
    return aRetail - bRetail;
  });
}

async function searchCandidateUrls(sku, brand, options = {}) {
  const compact = compactSku(sku);
  const brandHint = String(brand || "").trim();
  const queries = [
    `"${compact}" ${brandHint}`.trim(),
    `${compact} ${brandHint} watch`.trim(),
  ];
  const fetchImpl = options.fetchText || fetchText;
  const urls = [];
  const pushUrl = (raw) => {
    const url = stripUrlQuery(raw);
    if (!candidateLooksRelevant(compact, brandHint, url)) return;
    if (!urls.includes(url)) urls.push(url);
  };

  for (const q of queries) {
    const searchUrls = [
      `https://html.duckduckgo.com/html/?q=${encodeURIComponent(q)}`,
      `https://www.bing.com/search?q=${encodeURIComponent(q)}`,
    ];
    for (const searchUrl of searchUrls) {
      try {
        let res = await fetchImpl(searchUrl, {
          timeoutMs: options.searchTimeoutMs || SEARCH_TIMEOUT_MS,
          retries: 0,
          headers: {
            Accept: "text/html",
            Referer: searchUrl.includes("bing.com")
              ? "https://www.bing.com/"
              : "https://html.duckduckgo.com/",
          },
        });
        if (res && res.status === 202 && searchUrl.includes("duckduckgo")) {
          await sleep(700);
          res = await fetchImpl(searchUrl, {
            timeoutMs: options.searchTimeoutMs || SEARCH_TIMEOUT_MS,
            retries: 0,
            headers: { Accept: "text/html" },
          });
        }
        if (!res || !res.text) continue;
        if (
          (res.status === 202 ||
            /anomaly-modal|captcha|unusual traffic/i.test(res.text)) &&
          !/uddg=/i.test(res.text)
        ) {
          continue;
        }
        for (const url of extractSearchResultUrls(res.text)) pushUrl(url);
      } catch {
        /* next engine */
      }
      if (urls.length >= MAX_CANDIDATES) break;
    }
    if (urls.length >= MAX_CANDIDATES) break;
    if (options.delayMs) await sleep(Math.min(options.delayMs, 250));
  }
  return rankCandidates(compact, urls).slice(0, MAX_CANDIDATES);
}

async function shopifySuggestUrls(sku, options = {}) {
  const compact = compactSku(sku);
  const fetchImpl = options.fetchText || fetchText;
  const found = [];
  for (const origin of SHOPIFY_SUGGEST_ORIGINS) {
    const suggestUrl =
      `${origin}/search/suggest.json?q=${encodeURIComponent(compact)}` +
      "&resources%5Btype%5D=product&resources%5Blimit%5D=10";
    try {
      const res = await fetchImpl(suggestUrl, {
        timeoutMs: options.searchTimeoutMs || SEARCH_TIMEOUT_MS,
        retries: 0,
        headers: { Accept: "application/json" },
      });
      if (!res?.ok || !res.text) continue;
      const data = JSON.parse(res.text);
      const products =
        data?.resources?.results?.products || data?.resources?.products || [];
      for (const product of products) {
        const handle = String(product.handle || "").trim();
        if (!handle) continue;
        const url = `${origin}/products/${handle}`;
        // Suggest URLs often echo the query; the opened PDP still has to name the SKU.
        if (!found.includes(url)) found.push(url);
      }
    } catch {
      /* next shop */
    }
  }
  return found;
}

async function retailerSuggestUrls(sku, options = {}) {
  const found = [];
  const jobs = [
    resolveTgtLuxeUrlBySku(sku, options),
    resolveJustInTimeUrlBySku(sku, options),
    resolveMyntraUrlBySku(sku, options),
  ];
  const results = await Promise.allSettled(jobs);
  for (const result of results) {
    const url = result.status === "fulfilled" ? result.value && result.value.url : "";
    const clean = url ? stripUrlQuery(url) : "";
    if (clean && looksLikePdpUrl(clean) && !found.includes(clean)) found.push(clean);
  }
  return found;
}

function absUrl(url, base) {
  if (!url) return "";
  const raw = String(url).trim();
  if (!raw) return "";
  if (raw.startsWith("//")) return `https:${raw}`;
  try {
    return new URL(raw, base).href.split("#")[0];
  } catch {
    return raw;
  }
}

function collectJsonLdProducts(html) {
  const products = [];
  const re =
    /<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let match;
  while ((match = re.exec(String(html || "")))) {
    try {
      const parsed = JSON.parse(match[1]);
      const stack = Array.isArray(parsed) ? parsed : [parsed];
      while (stack.length) {
        const node = stack.pop();
        if (!node || typeof node !== "object") continue;
        if (Array.isArray(node)) {
          stack.push(...node);
          continue;
        }
        if (node["@graph"]) stack.push(node["@graph"]);
        const type = node["@type"];
        const types = Array.isArray(type) ? type : [type];
        if (types.some((t) => String(t || "").toLowerCase() === "product")) {
          products.push(node);
        }
      }
    } catch {
      /* ignore invalid JSON-LD */
    }
  }
  return products;
}

function imagesFromUnknown(value, base) {
  const out = [];
  const push = (raw) => {
    const url = absUrl(typeof raw === "string" ? raw : raw?.url || raw?.src, base);
    if (url && /^https?:\/\//i.test(url) && !out.includes(url)) out.push(url);
  };
  if (Array.isArray(value)) value.forEach(push);
  else if (value) push(value);
  return out;
}

function shopifyJsonUrl(url) {
  try {
    const parsed = new URL(url);
    const match = parsed.pathname.match(/\/products\/([^/?#]+)/i);
    if (!match) return null;
    return `${parsed.origin}/products/${match[1]}.json`;
  } catch {
    return null;
  }
}

async function scrapeGenericPdp(sku, url, options = {}) {
  const compact = compactSku(sku);
  const fetchImpl = options.fetchText || fetchText;
  const brandHint = options.brandHint || "Watch";
  let html = options.html || "";
  let sourceUrl = url;

  if (!html) {
    const page = await fetchImpl(url, {
      timeoutMs: options.timeoutMs || PAGE_TIMEOUT_MS,
      retries: 0,
    });
    if (!page || !page.ok || !page.text) {
      return {
        status: "not_found",
        sku: compact,
        brand: brandHint,
        source: SOURCE_ID,
        reason: `websearch: could not open ${url}`,
        sourceUrl: url,
      };
    }
    html = page.text;
    sourceUrl = page.url || url;
  }

  if (!haystackNamesSku(compact, sourceUrl, html)) {
    return {
      status: "not_found",
      sku: compact,
      brand: brandHint,
      source: SOURCE_ID,
      reason: `websearch: page does not name SKU ${compact}`,
      sourceUrl,
    };
  }

  let title = "";
  let images = [];
  let price = null;
  const jsonUrl = shopifyJsonUrl(sourceUrl);
  if (jsonUrl) {
    try {
      const jsonRes = await fetchImpl(jsonUrl, {
        timeoutMs: options.timeoutMs || PAGE_TIMEOUT_MS,
        retries: 0,
        headers: { Accept: "application/json" },
      });
      if (jsonRes?.ok && jsonRes.text) {
        const data = JSON.parse(jsonRes.text);
        const product = data.product || data;
        title = String(product.title || "").trim();
        images = imagesFromUnknown(
          (product.images || []).map((img) => img.src || img),
          sourceUrl
        );
        const variant = (product.variants || [])[0];
        if (variant && variant.price != null) price = Number(variant.price);
        if (
          !haystackNamesSku(
            compact,
            title,
            product.handle,
            ...(product.variants || []).map((v) => v.sku),
            html
          )
        ) {
          return {
            status: "not_found",
            sku: compact,
            brand: brandHint,
            source: SOURCE_ID,
            reason: `websearch: Shopify PDP does not name SKU ${compact}`,
            sourceUrl,
          };
        }
      }
    } catch {
      /* fall through to HTML */
    }
  }

  if (!images.length) {
    const ld = collectJsonLdProducts(html)[0];
    if (ld) {
      title = title || String(ld.name || "").trim();
      images = imagesFromUnknown(ld.image, sourceUrl);
      const offer = Array.isArray(ld.offers) ? ld.offers[0] : ld.offers;
      if (offer && offer.price != null) price = Number(offer.price);
    }
  }
  if (!title) {
    const titleMatch = html.match(/<title[^>]*>([^<]+)/i);
    title = titleMatch ? titleMatch[1].replace(/\s+/g, " ").trim() : "";
  }
  if (!images.length) {
    const og = html.match(
      /<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)/i
    );
    if (og) images = imagesFromUnknown(og[1], sourceUrl);
  }

  if (!images.length) {
    return {
      status: "not_found",
      sku: compact,
      brand: brandHint,
      source: SOURCE_ID,
      reason: `websearch: SKU page had no usable images`,
      sourceUrl,
    };
  }

  const product = {
    status: "ok",
    sku: compact,
    brand: brandHint,
    title,
    price: Number.isFinite(price) && price > 0 ? price : null,
    images,
    source: SOURCE_ID,
    sourceUrl,
    scrapedAt: new Date().toISOString(),
    warnings: ["web_search_fallback"],
  };
  auditProductImages(product);
  return product;
}

function scrapedNamesSku(sku, product) {
  if (!product) return false;
  return haystackNamesSku(
    sku,
    product.sku,
    product.officialSku,
    product.title,
    product.sourceUrl,
    product.name
  );
}

/**
 * @param {string} sku
 * @param {{ brandHint?: string, fetchText?: Function, searchHtml?: string }} [options]
 */
async function enrichFromWebSearch(sku, options = {}) {
  const compact = compactSku(sku);
  const brandHint = options.brandHint || options.brand || "Watch";
  if (!compact) {
    return {
      status: "not_found",
      reason: "websearch: SKU is required",
      source: SOURCE_ID,
    };
  }

  let candidates = options.candidateUrls
    ? rankCandidates(compact, options.candidateUrls)
    : await searchCandidateUrls(compact, brandHint, options);
  if (!options.candidateUrls && options.skipRetailerSuggest !== true) {
    try {
      const suggested = [
        ...(await shopifySuggestUrls(compact, options)),
        ...(await retailerSuggestUrls(compact, {
          brandHint,
          timeoutMs: options.timeoutMs,
        })),
      ];
      candidates = rankCandidates(compact, [...suggested, ...candidates]).slice(
        0,
        MAX_CANDIDATES
      );
    } catch {
      /* web results still stand */
    }
  }

  const attempts = [];
  for (const url of candidates.slice(0, MAX_CANDIDATES)) {
    try {
      const fetchImpl = options.fetchText || fetchText;
      const page = await fetchImpl(url, {
        timeoutMs: options.timeoutMs || PAGE_TIMEOUT_MS,
        retries: 0,
      });
      const html = page?.text || "";
      const finalUrl = page?.url || url;
      if (!page?.ok || !haystackNamesSku(compact, finalUrl, html)) {
        attempts.push({
          url,
          status: "rejected",
          reason: "page does not name SKU",
        });
        continue;
      }

      let result = null;
      const retailer = detectRetailerFromUrl(finalUrl);
      if (retailer) {
        result = await enrichFromCompetitorUrl(compact, finalUrl, {
          brandHint,
          timeoutMs: options.timeoutMs,
        });
        if (
          (!result || result.status !== "ok") &&
          haystackNamesSku(compact, finalUrl, html)
        ) {
          result = await scrapeGenericPdp(compact, finalUrl, {
            ...options,
            html,
            brandHint,
          });
        }
      } else {
        result = await scrapeGenericPdp(compact, finalUrl, {
          ...options,
          html,
          brandHint,
        });
      }

      if (result && result.status === "ok" && scrapedNamesSku(compact, result)) {
        if (!result.warnings) result.warnings = [];
        if (!result.warnings.includes("web_search_fallback")) {
          result.warnings.push("web_search_fallback");
        }
        result.webSearchAttempts = attempts;
        return result;
      }
      attempts.push({
        url: finalUrl,
        status: (result && result.status) || "miss",
        reason: (result && result.reason) || "SKU scrape missed",
      });
    } catch (err) {
      attempts.push({
        url,
        status: "error",
        reason: err.message,
      });
    }
  }

  return {
    status: "not_found",
    sku: compact,
    brand: brandHint,
    source: SOURCE_ID,
    reason: `websearch: no PDP named SKU ${compact}`,
    webSearchAttempts: attempts,
    scrapedAt: new Date().toISOString(),
  };
}

module.exports = {
  SOURCE_ID,
  compactSku,
  extractHttpUrl,
  haystackNamesSku,
  extractSearchResultUrls,
  searchCandidateUrls,
  scrapeGenericPdp,
  enrichFromWebSearch,
};
