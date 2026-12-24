"use strict";

/**
 * WatchBrand.in Magento fallback for India SKUs.
 * Search requires the SKU in the product URL or title; PDP must contain the SKU.
 * Never publishes.
 */

const { fetchText } = require("./http");
const { buildSeo } = require("./seo");
const {
  normalizeProductFields,
  normalizeCaseSize,
  normalizeDialColor,
  normalizeCaseMaterial,
  normalizeStrapMaterial,
  normalizeMovement,
  normalizeCaseShape,
  normalizeGender,
  normalizeStrapColor,
  normalizeWaterResistance,
} = require("./normalize");
const { auditProductImages } = require("./retailerImageHygiene");

const ORIGIN = "https://watchbrand.in";
const SOURCE_ID = "watchbrand";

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
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCharCode(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)));
}

function stripTags(html) {
  return decodeEntities(
    String(html || "")
      .replace(/<script[\s\S]*?<\/script>/gi, " ")
      .replace(/<style[\s\S]*?<\/style>/gi, " ")
      .replace(/<[^>]+>/g, " ")
      .replace(/\s+/g, " ")
      .trim()
  );
}

function skuAppearsAsCode(hay, sku) {
  const compact = compactSku(sku);
  if (!compact) return false;
  const escaped = compact.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(^|[^A-Z0-9])${escaped}(?![A-Z0-9])`, "i").test(String(hay || ""));
}

function absUrl(url) {
  const raw = String(url || "").trim();
  if (!raw) return "";
  if (raw.startsWith("//")) return `https:${raw}`;
  try {
    return new URL(raw, ORIGIN).href.split("#")[0];
  } catch {
    return raw;
  }
}

function preferOriginalImage(url) {
  const raw = absUrl(url).split("?")[0];
  const m = raw.match(
    /^(https:\/\/watchbrand\.in\/media\/catalog\/product)\/cache\/[^/]+\/(.+)$/i
  );
  if (m) return `${m[1]}/${m[2]}`;
  return raw;
}

function extractImages(html) {
  const urls = [];
  const seen = new Set();
  const push = (raw) => {
    const u = preferOriginalImage(raw);
    if (!/^https:\/\/watchbrand\.in\/media\/catalog\/product\//i.test(u)) return;
    if (/placeholder|logo|banner|favicon/i.test(u)) return;
    const key = u.replace(/\/cache\/[^/]+\//, "/").toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    urls.push(u);
  };
  const og = (String(html).match(/property=["']og:image["']\s+content=["']([^"']+)/i) || [])[1];
  if (og) push(og);
  for (const m of String(html).matchAll(
    /https?:\/\/watchbrand\.in\/media\/catalog\/product\/[^"'\\\s]+/gi
  )) {
    push(m[0]);
  }
  return urls.slice(0, 8);
}

function extractAttrs(html) {
  const attrs = {};
  const rows = String(html).matchAll(
    /<th[^>]*>([\s\S]*?)<\/th>\s*<td[^>]*>([\s\S]*?)<\/td>/gi
  );
  for (const m of rows) {
    const key = stripTags(m[1]).toLowerCase();
    const val = stripTags(m[2]);
    if (key && val) attrs[key] = val;
  }
  return attrs;
}

async function searchWatchbrandUrl(sku, options = {}) {
  const compact = compactSku(sku);
  const queries = [sku, compact, `${options.brandHint || ""} ${compact}`.trim()].filter(Boolean);
  for (const q of [...new Set(queries)]) {
    const searchUrl = `${ORIGIN}/catalogsearch/result/?q=${encodeURIComponent(q)}`;
    const res = await fetchText(searchUrl, {
      timeoutMs: options.timeoutMs || 20000,
      retries: 1,
    });
    if (!res.ok || !res.text) continue;
    if (/Your search returned no results/i.test(res.text)) continue;
    const links = [
      ...new Set(
        [...res.text.matchAll(/href=["'](https:\/\/watchbrand\.in\/[^"']+\.html)["']/gi)].map(
          (m) => m[1]
        )
      ),
    ];
    const hit = links.find((href) => skuAppearsAsCode(href, compact) || compactSku(href).includes(compact));
    if (hit) return hit;
  }
  return null;
}

function mapWatchbrandProduct(html, sku, sourceUrl, options = {}) {
  const compact = compactSku(sku);
  const brandHint = options.brandHint || "Watch";
  const attrs = extractAttrs(html);
  const jsonName =
    (String(html).match(/"@type"\s*:\s*"Product"[\s\S]{0,400}?"name"\s*:\s*"([^"]+)"/i) || [])[1] ||
    "";
  const title = decodeEntities(
    jsonName ||
      (String(html).match(/property=["']og:title["']\s+content=["']([^"']+)/i) || [])[1] ||
      (String(html).match(/<title>([^<]+)/i) || [])[1] ||
      `${brandHint} ${compact}`
  )
    .replace(/^Grab this\s+/i, "")
    .replace(/\s+from watch brand$/i, "")
    .trim();
  const description = decodeEntities(
    (String(html).match(/property=["']og:description["']\s+content=["']([^"']+)/i) || [])[1] ||
      attrs.description ||
      ""
  ).trim();
  const images = extractImages(html);
  const { product, mapped, unmapped } = normalizeProductFields({
    status: "ok",
    brand: brandHint,
    sku: compact,
    officialSku: compact,
    title,
    description,
    caseMaterial: normalizeCaseMaterial(attrs["case material"] || attrs["band material"] || ""),
    caseShape: normalizeCaseShape(attrs["case shape"] || attrs["dial shape"] || ""),
    caseSize: normalizeCaseSize(attrs["case size"] || attrs["case diameter"] || attrs["dial diameter"] || ""),
    dialColor: normalizeDialColor(attrs["dial colour"] || attrs["dial color"] || ""),
    waterResistance: normalizeWaterResistance(
      attrs["water resistance"] || attrs["water resistance depth"] || ""
    ),
    movement: normalizeMovement(attrs.movement || ""),
    strapMaterial: normalizeStrapMaterial(attrs["band material"] || attrs["strap material"] || ""),
    strapColor: normalizeStrapColor(attrs["band colour"] || attrs["strap colour"] || attrs["strap color"] || ""),
    gender: normalizeGender(attrs.gender || title),
    warrantyPeriod: attrs.warranty || attrs["warranty type"] || "2 years",
    category: /digital/i.test(`${title} ${attrs["display type"] || ""}`)
      ? /analog/i.test(`${title} ${attrs["display type"] || ""}`)
        ? "Analog"
        : "Digital"
      : "Analog",
    price: null,
    images,
    sourceUrl,
    source: SOURCE_ID,
    scrapedAt: new Date().toISOString(),
    rawAttributes: attrs,
  });
  product.fieldMapped = mapped;
  product.fieldUnmapped = unmapped;
  product.warnings = product.warnings || [];
  if (!product.images.length) product.warnings.push("no_sku_images");
  Object.assign(product, buildSeo(product, { metaDescription: product.description }));
  auditProductImages(product);
  return product;
}

async function enrichFromWatchbrand(sku, options = {}) {
  const compact = compactSku(sku);
  const brandHint = options.brandHint || "Watch";
  try {
    const pdp = options.watchbrandUrl || (await searchWatchbrandUrl(sku, options));
    if (!pdp) {
      return {
        status: "not_found",
        sku: compact,
        brand: brandHint,
        source: SOURCE_ID,
        reason: `watchbrand: no PDP for ${compact}`,
        scrapedAt: new Date().toISOString(),
      };
    }
    const res = await fetchText(pdp, { timeoutMs: options.timeoutMs || 25000, retries: 1 });
    if (!res.ok || !res.text) {
      return {
        status: "fetch_failed",
        sku: compact,
        brand: brandHint,
        source: SOURCE_ID,
        reason: `watchbrand: PDP HTTP ${res.status || 0}`,
        sourceUrl: pdp,
        scrapedAt: new Date().toISOString(),
      };
    }
    if (!skuAppearsAsCode(res.text, compact) && !compactSku(res.text).includes(compact)) {
      return {
        status: "not_found",
        sku: compact,
        brand: brandHint,
        source: SOURCE_ID,
        reason: "watchbrand: SKU not present on PDP",
        sourceUrl: pdp,
        scrapedAt: new Date().toISOString(),
      };
    }
    return mapWatchbrandProduct(res.text, sku, res.url || pdp, { ...options, brandHint });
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
  ORIGIN,
  SOURCE_ID,
  compactSku,
  searchWatchbrandUrl,
  enrichFromWatchbrand,
};
