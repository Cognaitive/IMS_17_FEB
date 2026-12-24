"use strict";

/**
 * Flipkart.in fallback. Search cards must contain the SKU; PDP must contain the SKU.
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
  normalizeGender,
  normalizeStrapColor,
  normalizeWaterResistance,
} = require("./normalize");
const { auditProductImages } = require("./retailerImageHygiene");

const ORIGIN = "https://www.flipkart.com";
const SOURCE_ID = "flipkart";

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

function isRejectedFlipkartTitle(title) {
  return /toner|cartridge|earbud|headphone|\btws\b|diamond ring|wireless buds|flipkart\.com/i.test(
    String(title || "")
  );
}

function skuAppearsAsCode(hay, sku) {
  const compact = compactSku(sku);
  if (!compact) return false;
  const escaped = compact.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(^|[^A-Z0-9])${escaped}(?![A-Z0-9])`, "i").test(String(hay || ""));
}

function extractImages(html) {
  const urls = [];
  const seen = new Set();
  const push = (raw) => {
    let u = decodeEntities(String(raw || "").trim());
    if (u.startsWith("//")) u = `https:${u}`;
    if (!/^https:\/\/rukminim\d*\.flixcart\.com\/image\//i.test(u)) return;
    u = u.replace(/\/image\/\d+\/\d+\//, "/image/832/832/");
    const key = u.split("?")[0];
    if (seen.has(key)) return;
    seen.add(key);
    urls.push(key);
  };
  const og = (String(html).match(/property=["']og:image["']\s+content=["']([^"']+)/i) || [])[1];
  if (og) push(og);
  for (const m of String(html).matchAll(/https?:\/\/rukminim\d*\.flixcart\.com\/image\/[^"'\\\s]+/gi)) {
    push(m[0]);
  }
  return urls.slice(0, 8);
}

async function searchFlipkartUrl(sku, options = {}) {
  const compact = compactSku(sku);
  const brandHint = options.brandHint || "";
  const queries = [`${brandHint} ${sku}`.trim(), `${brandHint} ${compact}`.trim(), compact];
  for (const q of [...new Set(queries.filter(Boolean))]) {
    const searchUrl = `${ORIGIN}/search?q=${encodeURIComponent(q)}`;
    const res = await fetchText(searchUrl, {
      timeoutMs: options.timeoutMs || 20000,
      retries: 1,
      headers: { "Accept-Language": "en-IN,en;q=0.9" },
    });
    if (!res.ok || !res.text) continue;
    const re = /href="(\/[^"]+\/p\/itm[^"]+)"/gi;
    let m;
    const seen = new Set();
    while ((m = re.exec(res.text))) {
      const href = m[1].replace(/&amp;/g, "&");
      const path = href.split("?")[0];
      if (seen.has(path)) continue;
      seen.add(path);
      const around = res.text.slice(Math.max(0, m.index - 500), m.index + 1200);
      const visible = stripTags(around.replace(/href="[^"]+"/gi, " "));
      const hay = `${path} ${visible}`;
      const branded =
        !brandHint ||
        new RegExp(brandHint.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i").test(hay) ||
        /\bwatch\b/i.test(hay);
      if (skuAppearsAsCode(hay, compact) && branded && !isRejectedFlipkartTitle(hay)) {
        return `${ORIGIN}${path}`;
      }
    }
  }
  return null;
}

function mapFlipkartProduct(html, sku, sourceUrl, options = {}) {
  const compact = compactSku(sku);
  const brandHint = options.brandHint || "Watch";
  const title = decodeEntities(
    (String(html).match(/<span[^>]*class="[^"]*B_NuCI[^"]*"[^>]*>([\s\S]*?)<\/span>/i) || [])[1] ||
      (String(html).match(/property=["']og:title["']\s+content=["']([^"']+)/i) || [])[1] ||
      (String(html).match(/<title>([^<]+)/i) || [])[1] ||
      `${brandHint} ${compact}`
  )
    .replace(/\s+/g, " ")
    .trim();
  const description = stripTags(
    (String(html).match(/property=["']og:description["']\s+content=["']([^"']+)/i) || [])[1] || ""
  );
  const images = extractImages(html);
  const { product, mapped, unmapped } = normalizeProductFields({
    status: "ok",
    brand: brandHint,
    sku: compact,
    officialSku: compact,
    title,
    description,
    caseMaterial: normalizeCaseMaterial(title),
    caseSize: normalizeCaseSize(""),
    dialColor: normalizeDialColor(title),
    waterResistance: normalizeWaterResistance(""),
    movement: normalizeMovement(title) || (/quartz/i.test(html) ? "Quartz" : ""),
    strapMaterial: normalizeStrapMaterial(title),
    strapColor: normalizeStrapColor(""),
    gender: normalizeGender(title),
    warrantyPeriod: /2\s*year/i.test(html) ? "2 years" : "",
    category: /chronograph/i.test(title) ? "Chronograph" : /digital/i.test(title) ? "Digital" : "Analog",
    price: null,
    images,
    sourceUrl,
    source: SOURCE_ID,
    scrapedAt: new Date().toISOString(),
  });
  product.fieldMapped = mapped;
  product.fieldUnmapped = unmapped;
  product.warnings = product.warnings || [];
  if (!product.images.length) product.warnings.push("no_sku_images");
  Object.assign(product, buildSeo(product, { metaDescription: product.description }));
  auditProductImages(product);
  return product;
}

async function enrichFromFlipkart(sku, options = {}) {
  const compact = compactSku(sku);
  const brandHint = options.brandHint || "Watch";
  try {
    const pdp = options.flipkartUrl || (await searchFlipkartUrl(sku, options));
    if (!pdp) {
      return {
        status: "not_found",
        sku: compact,
        brand: brandHint,
        source: SOURCE_ID,
        reason: `flipkart: no PDP for ${compact}`,
        scrapedAt: new Date().toISOString(),
      };
    }
    const res = await fetchText(pdp, {
      timeoutMs: options.timeoutMs || 25000,
      retries: 1,
      headers: { "Accept-Language": "en-IN,en;q=0.9" },
    });
    if (!res.ok || !res.text) {
      return {
        status: "fetch_failed",
        sku: compact,
        brand: brandHint,
        source: SOURCE_ID,
        reason: `flipkart: PDP HTTP ${res.status || 0}`,
        sourceUrl: pdp,
        scrapedAt: new Date().toISOString(),
      };
    }
    const mapped = mapFlipkartProduct(res.text, sku, res.url || pdp, { ...options, brandHint });
    const title = String(mapped.title || "");
    const titleOk =
      skuAppearsAsCode(title, compact) ||
      (brandHint && title.toLowerCase().includes(String(brandHint).toLowerCase()));
    if (!titleOk || isRejectedFlipkartTitle(title)) {
      return {
        status: "not_found",
        sku: compact,
        brand: brandHint,
        source: SOURCE_ID,
        reason: "flipkart: PDP is not this watch SKU",
        sourceUrl: pdp,
        scrapedAt: new Date().toISOString(),
      };
    }
    return mapped;
  } catch (err) {
    return {
      status: err.code || "error",
      sku: compact,
      brand: brandHint,
      source: SOURCE_ID,
      reason: err.message,
      scrapedAt: new Date().toISOString(),
    };
  }
}

module.exports = {
  ORIGIN,
  SOURCE_ID,
  compactSku,
  searchFlipkartUrl,
  enrichFromFlipkart,
};
