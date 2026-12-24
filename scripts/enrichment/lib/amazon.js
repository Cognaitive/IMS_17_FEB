"use strict";

/**
 * Shared Amazon.in miss-recovery scraper for every enrichment brand.
 *
 * Discovery: amazonUrl / REF → Amazon search by brand+SKU → Bing site:amazon.in
 * PDP parse: productTitle, tech tables, hi-res gallery.
 * Captcha / robot-check returns status blocked so the retailer chain can continue.
 * Never publishes. Price is recorded as priceSource only (IMS price stays staff-owned).
 */

const fs = require("fs");
const path = require("path");
const { fetchText, sleep } = require("./http");
const { buildSeo } = require("./seo");
const {
  normalizeProductFields,
  normalizeCaseSize,
  normalizeGender,
} = require("./normalize");
const { auditProductImages } = require("./retailerImageHygiene");

const AMAZON_ORIGIN = "https://www.amazon.in";
const SOURCE_ID = "amazon";

function compactSku(raw) {
  return String(raw || "")
    .trim()
    .toUpperCase()
    .replace(/[.\-_\s]/g, "");
}

function decodeEntities(str) {
  return String(str || "")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&nbsp;/g, " ")
    .replace(/&rlm;|&lrm;/gi, "")
    .replace(/&#x([0-9a-f]+);/gi, (_, h) =>
      String.fromCharCode(parseInt(h, 16))
    )
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)));
}

function stripTags(html) {
  return decodeEntities(
    String(html || "")
      .replace(/<script[\s\S]*?<\/script>/gi, " ")
      .replace(/<style[\s\S]*?<\/style>/gi, " ")
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<[^>]+>/g, " ")
      .replace(/\s+/g, " ")
      .trim()
  );
}

function match1(html, re) {
  const m = String(html || "").match(re);
  return m ? decodeEntities(m[1].trim()) : "";
}

function cleanAmazonVal(raw) {
  return decodeEntities(String(raw || ""))
    .replace(/\s+/g, " ")
    .trim();
}

function isBlockedHtml(html) {
  if (!html) return true;
  if (
    /Robot Check|enter the characters you see|api-services-support@amazon/i.test(
      html
    )
  ) {
    return true;
  }
  if (
    /Access Denied|cf-browser-verification|Just a moment|Attention Required/i.test(
      html
    )
  ) {
    return true;
  }
  if (html.length < 1500 && /captcha|challenge/i.test(html)) return true;
  if (/bm-verify|meta http-equiv=["']refresh["'][^>]*\/s\?k=/i.test(html)) return true;
  if (html.length < 8000 && /continue shopping|click the button below to continue/i.test(html)) {
    return true;
  }
  return false;
}

function isAmazonPdpHtml(html) {
  if (!html || html.length < 2000) return false;
  if (/id=["']productTitle["']/i.test(html)) return true;
  if (/amazon\.in/i.test(html) && /"asin"\s*:/i.test(html)) return true;
  return false;
}

function haystackHasSku(html, compact) {
  if (!compact) return false;
  const hay = String(html || "")
    .toUpperCase()
    .replace(/[.\-_\s]/g, "");
  return hay.includes(compact);
}

function extractAmazonImages(html) {
  const urls = [];
  const seen = new Set();
  const push = (raw) => {
    if (!raw) return;
    let u = decodeEntities(String(raw).trim());
    if (!/^https:\/\/m\.media-amazon\.com\/images\/I\//i.test(u)) return;
    if (/\._(SS|SX|SY|UX|UY)\d+_/i.test(u) && !/\._SL\d+_/i.test(u)) return;
    u = u.replace(/\._[^.]+_\./, ".");
    const hi = String(raw).match(
      /(https:\/\/m\.media-amazon\.com\/images\/I\/[^"']+\._SL\d+_\.jpg)/i
    );
    if (hi) u = hi[1];
    if (seen.has(u)) return;
    seen.add(u);
    urls.push(u);
  };

  const hiRes = String(html || "").matchAll(/"hiRes"\s*:\s*"(https:[^"]+)"/g);
  for (const m of hiRes) push(m[1]);
  const old = String(html || "").matchAll(/data-old-hires=["'](https:[^"']+)/g);
  for (const m of old) push(m[1]);
  return urls;
}

function extractAmazonAttrs(html) {
  const attrs = {};
  const text = String(html || "");
  const tableRows = text.matchAll(
    /<tr[^>]*>\s*<t[hd][^>]*>([\s\S]*?)<\/t[hd]>\s*<t[hd][^>]*>([\s\S]*?)<\/t[hd]>/gi
  );
  const tableLabelMap = {
    "movement type": "movement",
    movement: "movement",
    "dial colour": "dialColor",
    "dial color": "dialColor",
    "band colour": "strapColor",
    "band color": "strapColor",
    "band material": "strapMaterial",
    "band material type": "strapMaterial",
    "case material": "caseMaterial",
    "case shape": "caseShape",
    "case diameter": "caseSize",
    "water resistance depth": "waterResistance",
    "water resistance level": "waterResistance",
    "water resistance": "waterResistance",
    "display type": "displayType",
    "clasp type": "clasp",
    "closure type": "clasp",
    brand: "brand",
    "model name": "officialSku",
    "model number": "officialSku",
  };
  for (const row of tableRows) {
    const label = cleanAmazonVal(stripTags(row[1])).toLowerCase();
    const value = cleanAmazonVal(stripTags(row[2]));
    if (!label || !value || value.length > 80) continue;
    const field = tableLabelMap[label];
    if (field && !attrs[field]) attrs[field] = value;
  }

  const bulletMap = [
    ["item model number", "officialSku"],
    ["model number", "officialSku"],
    ["department", "gender"],
  ];
  for (const [label, field] of bulletMap) {
    if (attrs[field]) continue;
    const re = new RegExp(
      `${label}[\\s\\S]{0,200}?:[\\s\\S]{0,120}?<span[^>]*>\\s*([^<]{1,40})\\s*</span>`,
      "i"
    );
    const m = text.match(re);
    if (m) {
      const v = cleanAmazonVal(m[1]);
      if (v && !/[{}]/.test(v) && v.length < 40) attrs[field] = v;
    }
  }

  if (!attrs.caseMaterial) {
    const caseMat = text.match(
      /Case Material[\s\S]{0,160}?(Ceramic|Stainless Steel|Titanium|Resin)/i
    );
    if (caseMat) attrs.caseMaterial = caseMat[1];
  }
  if (!attrs.caseSize) {
    const dims = text.match(
      /Item Dimensions LxWxH[\s\S]{0,200}?(\d+)\s*[x×]\s*\d+\s*[x×]\s*\d+\s*Millimeters/i
    );
    if (dims) attrs.caseSize = `${dims[1]}mm`;
  }
  if (!attrs.caseSize) {
    const m = text.match(/\b(\d{2}(?:\.\d+)?)\s*mm\s+case\b/i);
    if (m) attrs.caseSize = `${m[1]}mm`;
  }
  if (attrs.movement && attrs.movement.length > 40) {
    if (/quartz/i.test(attrs.movement)) attrs.movement = "Quartz";
    else if (/automatic/i.test(attrs.movement)) attrs.movement = "Automatic";
    else delete attrs.movement;
  }
  return attrs;
}

function extractAmazonPrice(html) {
  const whole = match1(html, /class=["']a-price-whole["'][^>]*>([\s\S]*?)</i)
    .replace(/[,.\s]/g, "")
    .replace(/<[^>]+>/g, "");
  const frac = match1(html, /class=["']a-price-fraction["'][^>]*>([\s\S]*?)</i);
  if (whole && /^\d+$/.test(whole)) {
    const amount = Number(
      frac && /^\d+$/.test(frac) ? `${whole}.${frac}` : whole
    );
    if (Number.isFinite(amount)) return { amount, currency: "INR" };
  }
  const off = match1(html, /"priceAmount"\s*:\s*([0-9.]+)/);
  if (off) {
    const amount = Number(off);
    if (Number.isFinite(amount)) return { amount, currency: "INR" };
  }
  return null;
}

function mapAmazonProduct(html, skuInput, sourceUrl, options = {}) {
  const compact = compactSku(skuInput);
  const brandHint = options.brandHint || options.brand || "Watch";
  const attrs = extractAmazonAttrs(html);

  const title =
    match1(html, /id=["']productTitle["'][^>]*>([\s\S]*?)<\/span>/i)
      .replace(/\s+/g, " ")
      .trim() ||
    match1(html, /<title>([^<]+)/i)
      .replace(/\s+at Amazon\.in.*/i, "")
      .replace(/^Buy\s+/i, "")
      .trim() ||
    `${brandHint} ${compact}`;

  const description =
    stripTags(
      match1(html, /id=["']productDescription["'][\s\S]*?<p[^>]*>([\s\S]*?)<\/p>/i)
    ) ||
    stripTags(match1(html, /id=["']feature-bullets["'][\s\S]{0,2500}/i)).slice(
      0,
      600
    ) ||
    "";

  const images = extractAmazonImages(html);
  const price = extractAmazonPrice(html);

  let gender = attrs.gender || "";
  if (!gender) {
    const dept = match1(
      html,
      /Department\s*(?:&rlm;)?\s*:\s*(?:&lrm;)?\s*([^<\n]+)/i
    );
    if (dept) gender = dept;
  }
  if (/women|woman|ladies|womens/i.test(gender)) gender = "Women";
  else if (/^men|man|gents|mens/i.test(gender.trim())) gender = "Men";
  else if (/unisex/i.test(gender)) gender = "Unisex";
  else gender = gender.trim();

  let movement = attrs.movement || "";
  if (/quartz/i.test(movement)) movement = "Quartz";

  let caseMaterial = attrs.caseMaterial || "";
  if (/ceramic/i.test(caseMaterial)) caseMaterial = "Ceramic";
  else if (/stainless|steel/i.test(caseMaterial)) {
    caseMaterial = "Stainless Steel";
  }

  let water = attrs.waterResistance || "";
  if (/(\d+)\s*Metres?/i.test(water)) {
    water = water.replace(/(\d+)\s*Metres?/i, "$1 meters");
  }

  const officialSku = String(attrs.officialSku || compact)
    .toUpperCase()
    .replace(/[.\-_\s]/g, "");

  const { product: normalized, mapped: fieldMapped, unmapped: fieldUnmapped } =
    normalizeProductFields({
      status: "ok",
      brand: brandHint,
      sku: compact,
      officialSku,
      title,
      description: description || `${title}. ${brandHint} reference ${compact}.`,
      caseMaterial,
      caseShape: attrs.caseShape || "",
      caseSize: normalizeCaseSize(attrs.caseSize || ""),
      dialColor: attrs.dialColor || "",
      waterResistance: water,
      movement,
      strapMaterial: attrs.strapMaterial || "",
      strapColor: attrs.strapColor || "",
      gender,
      warrantyPeriod: "",
      category: "",
      price: null,
      oldPrice: null,
      priceSource:
        price && Number.isFinite(price.amount)
          ? {
              amount: price.amount,
              mrp: price.amount,
              currency: "INR",
              label: `₹${Number(price.amount).toLocaleString("en-IN")}`,
            }
          : null,
      images,
      sourceUrl,
      source: SOURCE_ID,
      scrapedAt: new Date().toISOString(),
      rawAttributes: attrs,
      extras: {
        asin: match1(html, /"asin"\s*:\s*"([A-Z0-9]{10})"/i) || "",
        clasp: attrs.clasp || "",
        displayType: attrs.displayType || "",
      },
    });

  if (gender && !normalized.gender) {
    normalized.gender = normalizeGender(gender) || "";
  }

  normalized.fieldMapped = fieldMapped;
  normalized.fieldUnmapped = fieldUnmapped;
  normalized.warnings = normalized.warnings || [];
  if (!normalized.images.length) normalized.warnings.push("no_sku_images");
  if (!Object.keys(attrs).length) normalized.warnings.push("attrs_missing");
  if (fieldUnmapped && Object.keys(fieldUnmapped).length) {
    normalized.warnings.push("unmapped_constrained_fields");
  }

  Object.assign(
    normalized,
    buildSeo(normalized, { metaDescription: normalized.description })
  );
  auditProductImages(normalized);
  return normalized;
}

function fixturePathForSku(fixtureDir, sku) {
  if (!fixtureDir) return null;
  const compact = compactSku(sku);
  const names = [
    `amazon-${compact}.html`,
    `amazon-in-${compact}.html`,
    `${compact}-amazon.html`,
  ];
  for (const name of names) {
    const candidate = path.join(fixtureDir, name);
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

function readFixtureHtml(filePath, sourceUrl) {
  const html = fs.readFileSync(filePath, "utf8");
  return {
    html,
    sourceUrl:
      sourceUrl ||
      match1(html, /property=["']og:url["']\s+content=["']([^"']+)/i) ||
      `file://${path.resolve(filePath)}`,
    fromFixture: true,
  };
}

function resolveAmazonUrl(sku, options = {}) {
  if (options.amazonUrl) return options.amazonUrl;
  const compact = compactSku(sku);
  if (options.amazonRefUrls && options.amazonRefUrls[compact]) {
    return options.amazonRefUrls[compact];
  }
  if (options.refAmazon && options.refAmazon[compact]) {
    return options.refAmazon[compact];
  }
  return null;
}

function cardHasSku(text, compact) {
  if (!compact) return false;
  const hay = String(text || "")
    .toUpperCase()
    .replace(/[.\-_\s]/g, "");
  return hay.includes(compact);
}

function extractAmazonBrandCards(html, brandHint) {
  const hits = [];
  const seen = new Set();
  const brandToken = String(brandHint || "")
    .trim()
    .split(/\s+/)[0]
    .toUpperCase();
  const source = String(html || "");
  const parts = source.split(/data-component-type=["']s-search-result["']/i);
  for (let i = 1; i < parts.length && hits.length < 6; i++) {
    const prevAsins = [...parts[i - 1].matchAll(/data-asin="([A-Z0-9]{10})"/gi)];
    const asinFromPrev = prevAsins.length
      ? prevAsins[prevAsins.length - 1][1].toUpperCase()
      : "";
    const cardHtml = parts[i].slice(0, 7000);
    const asinFromCard =
      ((cardHtml.match(/data-asin="([A-Z0-9]{10})"/i) || [])[1] || "").toUpperCase();
    const asinFromDp =
      ((cardHtml.match(/\/(?:dp|gp\/product)\/([A-Z0-9]{10})/i) || [])[1] || "").toUpperCase();
    const asin = asinFromPrev || asinFromCard || asinFromDp;
    if (!asin || seen.has(asin) || !/^[A-Z0-9]{10}$/.test(asin)) continue;
    const hay = stripTags(cardHtml).toUpperCase();
    if (brandToken && !hay.includes(brandToken)) continue;
    seen.add(asin);
    hits.push({
      asin,
      url: `${AMAZON_ORIGIN}/dp/${asin}`,
      title: hay.slice(0, 180),
      titleHit: false,
      brandHit: true,
    });
  }
  return hits;
}

function extractAmazonSearchHits(html, compact, brandHint) {
  const hits = [];
  const seen = new Set();
  const brandToken = String(brandHint || "")
    .trim()
    .split(/\s+/)[0]
    .toUpperCase();
  const source = String(html || "");

  const push = (asin, snippet) => {
    if (!asin || seen.has(asin) || !/^[A-Z0-9]{10}$/.test(asin)) return;
    const cardHtml = `<div data-component-type="s-search-result" ${String(snippet || "")}`;
    const h2 = cardHtml.match(/<h2[^>]*>([\s\S]*?)<\/h2>/i);
    const named = cardHtml.match(/a-text-normal[^>]*>([\s\S]*?)<\/span>/i);
    const title = stripTags((h2 && h2[1]) || (named && named[1]) || "");
    const titleHit = cardHasSku(title, compact);
    const snippetHit = cardHasSku(stripTags(cardHtml), compact);
    const looksLikeCard = /a-text-normal|<h2/i.test(cardHtml);
    if (looksLikeCard ? !titleHit : !snippetHit) return;
    seen.add(asin);
    const hay = `${title} ${stripTags(cardHtml)}`.toUpperCase().replace(/[.\-_\s]/g, "");
    hits.push({
      asin,
      url: `${AMAZON_ORIGIN}/dp/${asin}`,
      title: (title || stripTags(cardHtml)).slice(0, 180),
      titleHit,
      brandHit: brandToken ? hay.includes(brandToken) : true,
    });
  };

  // Split on real result cards so the query SKU in page chrome cannot leak
  // into every ASIN. Keep a card only when that card's own text has the SKU.
  const parts = source.split(/data-component-type=["']s-search-result["']/i);
  for (let i = 1; i < parts.length; i++) {
    const prevAsins = [...parts[i - 1].matchAll(/data-asin="([A-Z0-9]{10})"/gi)];
    const asinFromPrev = prevAsins.length
      ? prevAsins[prevAsins.length - 1][1].toUpperCase()
      : "";
    const cardHtml = parts[i].slice(0, 7000);
    const asinFromCard =
      ((cardHtml.match(/data-asin="([A-Z0-9]{10})"/i) || [])[1] || "").toUpperCase();
    const asinFromDp =
      ((cardHtml.match(/\/(?:dp|gp\/product)\/([A-Z0-9]{10})/i) || [])[1] || "").toUpperCase();
    push(asinFromPrev || asinFromCard || asinFromDp, cardHtml);
  }

  // Bing / fallback snippets: require SKU next to the Amazon PDP link.
  if (!hits.length) {
    const dpLinks = source.matchAll(/\/(?:dp|gp\/product)\/([A-Z0-9]{10})/gi);
    for (const m of dpLinks) {
      const idx = m.index || 0;
      push(
        m[1].toUpperCase(),
        source.slice(Math.max(0, idx - 280), idx + 280)
      );
    }
  }

  hits.sort((a, b) => {
    const titleDelta = Number(b.titleHit) - Number(a.titleHit);
    if (titleDelta) return titleDelta;
    return Number(b.brandHit) - Number(a.brandHit);
  });
  return hits;
}

async function fetchAmazonPage(url, options = {}) {
  const res = await fetchText(url, {
    timeoutMs: options.timeoutMs || 25000,
    retries: options.retries != null ? options.retries : 1,
    headers: {
      Referer: `${AMAZON_ORIGIN}/`,
      "Accept-Language": "en-IN,en;q=0.9",
    },
  });
  return res;
}

async function resolveAmazonCandidatesBySku(sku, options = {}) {
  const compact = compactSku(sku);
  const direct = resolveAmazonUrl(sku, options);
  if (direct) return [{ url: direct, via: "amazon_url" }];
  if (options.resolveBySku === false) return [];

  const brandHint = options.brandHint || "";
  const queries = [
    `${brandHint} ${sku}`.trim(),
    `${brandHint} ${compact} watch`.trim(),
    `"${compact}"`,
    compact,
  ].filter(Boolean);

  const found = [];
  const seen = new Set();
  const addHits = (hits, via) => {
    for (const hit of hits || []) {
      if (!hit || !hit.url || seen.has(hit.url)) continue;
      seen.add(hit.url);
      found.push({ ...hit, via });
    }
  };

  for (const q of [...new Set(queries)]) {
    const searchUrl = `${AMAZON_ORIGIN}/s?k=${encodeURIComponent(q)}`;
    try {
      const res = await fetchAmazonPage(searchUrl, options);
      if (isBlockedHtml(res.text)) {
        break;
      }
      addHits(extractAmazonSearchHits(res.text, compact, brandHint), "amazon_search");
      if (!found.length) {
        addHits(extractAmazonBrandCards(res.text, brandHint), "amazon_search_pdp_verify");
      }
      if (found.length) break;
    } catch {
      /* try next query */
    }
    await sleep(options.delayMs || 250);
  }

  if (!found.length) {
    const bingQ = `site:amazon.in ${brandHint} ${compact}`.trim();
    const searchUrls = [
      `https://www.bing.com/search?q=${encodeURIComponent(bingQ)}`,
      `https://html.duckduckgo.com/html/?q=${encodeURIComponent(bingQ)}`,
    ];
    for (const searchUrl of searchUrls) {
      try {
        const res = await fetchText(searchUrl, {
          timeoutMs: options.timeoutMs || 20000,
          retries: 0,
          headers: {
            Referer: searchUrl.includes("bing.com")
              ? "https://www.bing.com/"
              : "https://html.duckduckgo.com/",
          },
        });
        addHits(
          extractAmazonSearchHits(res.text, compact, brandHint),
          searchUrl.includes("bing.com") ? "bing_search" : "ddg_search"
        );
        if (found.length) break;
      } catch {
        /* next */
      }
    }
  }
  return found;
}

async function resolveAmazonUrlBySku(sku, options = {}) {
  const candidates = await resolveAmazonCandidatesBySku(sku, options);
  return candidates[0] || null;
}

async function fetchAmazonHtml(sku, options = {}) {
  if (options.amazonHtmlPath) {
    return readFixtureHtml(options.amazonHtmlPath, options.amazonUrl);
  }
  if (options.preferFixture || options.preferAmazonFixture) {
    const fp = fixturePathForSku(options.fixtureDir, sku);
    if (fp) return readFixtureHtml(fp, options.amazonUrl);
  }

  const candidates = await resolveAmazonCandidatesBySku(sku, options);
  if (candidates[0] && candidates[0].blocked) {
    const fp = fixturePathForSku(options.fixtureDir, sku);
    if (fp) return readFixtureHtml(fp, options.amazonUrl);
    throw Object.assign(new Error("blocked: Amazon.in robot check / captcha"), {
      code: "blocked",
      sourceUrl: candidates[0].url || null,
    });
  }
  if (!candidates.length) {
    const fp = fixturePathForSku(options.fixtureDir, sku);
    if (fp) return readFixtureHtml(fp, options.amazonUrl);
    throw Object.assign(
      new Error(`not_found: no Amazon.in PDP for ${sku}`),
      { code: "not_found", sourceUrl: null }
    );
  }

  const compact = compactSku(sku);
  let lastUrl = null;
  let lastStatus = null;
  for (const resolved of candidates.slice(0, 8)) {
    lastUrl = resolved.url;
    const res = await fetchAmazonPage(resolved.url, options);
    lastStatus = res.status;
    if (!res.ok || !res.text || isBlockedHtml(res.text) || !isAmazonPdpHtml(res.text)) {
      continue;
    }
    if (!haystackHasSku(res.text, compact)) continue;
    return {
      html: res.text,
      sourceUrl: res.url || resolved.url,
      fromFixture: false,
      via: resolved.via,
    };
  }

  const fp = fixturePathForSku(options.fixtureDir, sku);
  if (fp) return readFixtureHtml(fp, lastUrl);
  throw Object.assign(
    new Error(
      `not_found: Amazon PDP candidates missed SKU ${sku}${
        lastUrl ? ` (last ${lastUrl}, HTTP ${lastStatus || "?"})` : ""
      }`
    ),
    { code: "not_found", sourceUrl: lastUrl }
  );
}

async function enrichFromAmazon(sku, options = {}) {
  const compact = compactSku(sku);
  const brandHint = options.brandHint || options.brand || "Watch";
  try {
    const { html, sourceUrl, fromFixture, via } = await fetchAmazonHtml(
      sku,
      options
    );
    if (!haystackHasSku(html, compact)) {
      return {
        status: "not_found",
        sku: compact,
        brand: brandHint,
        source: SOURCE_ID,
        reason: "SKU not present on Amazon PDP",
        sourceUrl,
        scrapedAt: new Date().toISOString(),
      };
    }
    const mapped = mapAmazonProduct(html, sku, sourceUrl, {
      ...options,
      brandHint,
    });
    mapped.fetchMode = fromFixture ? "fixture" : "live";
    if (via) mapped.resolveVia = via;
    return mapped;
  } catch (err) {
    return {
      status: err.code || "error",
      sku: compact,
      brand: brandHint,
      source: SOURCE_ID,
      reason: err.message,
      sourceUrl: err.sourceUrl || null,
      scrapedAt: new Date().toISOString(),
    };
  }
}

module.exports = {
  AMAZON_ORIGIN,
  SOURCE_ID,
  compactSku,
  isBlockedHtml,
  isAmazonPdpHtml,
  mapAmazonProduct,
  resolveAmazonUrlBySku,
  resolveAmazonCandidatesBySku,
  extractAmazonSearchHits,
  extractAmazonBrandCards,
  enrichFromAmazon,
};
