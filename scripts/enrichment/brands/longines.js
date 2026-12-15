"use strict";

/**
 * Longines (longines.com) enrichment — Next.js Magento storefront.
 *
 * IMS SKUs are compact (L81154716). Official refs are dotted (L8.115.4.71.6).
 * PDP: https://www.longines.com/{locale}/p/{url_key}
 *   e.g. …/en-in/p/watch-longines-primaluna-l8-115-4-71-6
 *
 * Resolve order (official):
 *   1. Fixture / htmlPath when preferFixture
 *   2. Magento GraphQL on api.ecom.longines.com (fast; avoids AbortError on HTML PDP)
 *   3. HTML PDP via REF_URLS → sitemap → slug probe (slow fallback)
 *   4. On official miss: Collective + Tata + JIT + TGT + Ethos in parallel.
 *      Ethos has its own ~5.5s budget so a slow search cannot add a serial hang.
 *
 * Specs + images from GraphQL product + attributeMetadata (same fields as
 * __NEXT_DATA__ ProductPageDocument / Additional / ProductAttributes).
 * HTML __NEXT_DATA__ / JSON-LD remain as fallbacks. No auto-publish.
 * Retailer ok-path strips certificate / authenticity slides (same hygiene as
 * lib/retailerFallback.js).
 */

const path = require("path");
const fs = require("fs");
const { fetchText, sleep } = require("../lib/http");
const { buildSeo } = require("../lib/seo");
const {
  enrichFromTataCliq,
} = require("../lib/tatacliq");
const {
  enrichFromCollective,
} = require("../lib/thecollective");
const {
  enrichFromTgtLuxe,
} = require("../lib/tgtluxe");
const {
  enrichFromJustInTime,
} = require("../lib/justintime");
const {
  enrichFromEthos,
} = require("../lib/ethos");
const { auditProductImages } = require("../lib/retailerImageHygiene");
const {
  normalizeProductFields,
  normalizeCaseSize,
  normalizeStrapColor,
  normalizeDialColor,
  normalizeWaterResistance,
  normalizeCaseMaterial,
  normalizeStrapMaterial,
  normalizeMovement,
  normalizeCaseShape,
  normalizeGender,
} = require("../lib/normalize");

const BRAND = "Longines";
const SITE_ORIGIN = "https://www.longines.com";
const MEDIA_ORIGIN = "https://api.ecom.longines.com/media/catalog/product";
const GRAPHQL_URL = "https://api.ecom.longines.com/graphql";
const GRAPHQL_STORE = "en_in";
const LOCALE = "en-in";
const SOURCE_OFFICIAL = "longines";
const SOURCE_COLLECTIVE = "thecollective";
const SOURCE_TATA = "tatacliq";
const SOURCE_JIT = "justintime";
const SOURCE_TGT = "tgtluxe";
const SOURCE_ETHOS = "ethos";

/**
 * Magento GraphQL — compact queries (whitespace-heavy named ops trip CF more often).
 * Product + attributeMetadata stay as separate POSTs.
 */
const PRODUCT_BY_SKU_QUERY =
  "query($sku:String!){products(filter:{sku:{eq:$sku}}){items{" +
  "sku name url_key meta_description short_description{html} description{html} " +
  "image{path url label} media_gallery{url label position disabled} " +
  "base_price{value currency currency_symbol} preferred_category{name} " +
  "general_warranty case_dimension case_thickness case_material case_shape " +
  "case_water_resistance dial_color mvt_fct_type mvt_fct_calibre_name " +
  "bracelet_material bracelet_color bracelet_buckle case_glass watch_collection product_sku" +
  "}}}";

/** Leaner product query if the full selection is soft-blocked. */
const PRODUCT_BY_SKU_QUERY_LEAN =
  "query($sku:String!){products(filter:{sku:{eq:$sku}}){items{" +
  "sku name url_key meta_description short_description{html} description{html} " +
  "image{path url} media_gallery{url position disabled} " +
  "base_price{value currency} case_dimension case_material dial_color " +
  "mvt_fct_type bracelet_material bracelet_color watch_collection product_sku" +
  "}}}";

const ATTR_METADATA_QUERY =
  "query{attributeMetadata:customAttributeMetadata(attributes:[" +
  '{attribute_code:"case_material",entity_type:"catalog_product"},' +
  '{attribute_code:"case_shape",entity_type:"catalog_product"},' +
  '{attribute_code:"case_water_resistance",entity_type:"catalog_product"},' +
  '{attribute_code:"dial_color",entity_type:"catalog_product"},' +
  '{attribute_code:"mvt_fct_type",entity_type:"catalog_product"},' +
  '{attribute_code:"bracelet_material",entity_type:"catalog_product"},' +
  '{attribute_code:"bracelet_color",entity_type:"catalog_product"},' +
  '{attribute_code:"watch_collection",entity_type:"catalog_product"},' +
  '{attribute_code:"case_glass",entity_type:"catalog_product"},' +
  '{attribute_code:"bracelet_buckle",entity_type:"catalog_product"}' +
  "]){items{attribute_code attribute_options{value label}}}}";

/** @type {{ byCode: Record<string, Record<string, string>>, at: number }|null} */
let attrMetadataCache = null;
let attrMetadataPromise = null;
const ATTR_METADATA_TTL_MS = 6 * 60 * 60 * 1000;

/** Official PDP missing — allow India retailer fallbacks */
const OFFICIAL_FAIL_CODES = new Set([
  "not_found",
  "fetch_failed",
  "error",
]);

/**
 * Known IMS / spreadsheet typos → correct Longines compact refs.
 * Example: L22734716 (IMS empty listing) → L27734716 (Master Collection on Collective).
 */
const SKU_TYPO_MAP = {
  L22734716: "L27734716",
};

const SKU_TYPO_ALIASES = Object.create(null);
for (const [typo, correct] of Object.entries(SKU_TYPO_MAP)) {
  const c = String(correct).toUpperCase();
  if (!SKU_TYPO_ALIASES[c]) SKU_TYPO_ALIASES[c] = [];
  SKU_TYPO_ALIASES[c].push(String(typo).toUpperCase());
}

/**
 * Known official PDPs (compact → en-in url_key).
 * Compact L38371229 ↔ dotted L3.837.1.22.9 ↔ dashed l3-837-1-22-9.
 * Compact L52554706 ↔ dotted L5.255.4.70.6 ↔ dashed l5-255-4-70-6.
 */
const REF_URLS = {
  L38371229:
    "https://www.longines.com/en-in/p/watch-conquest-chronograph-l3-837-1-22-9",
  L52554706:
    "https://www.longines.com/en-in/p/watch-longines-dolcevita-l5-255-4-70-6",
  L81154716:
    "https://www.longines.com/en-in/p/watch-longines-primaluna-l8-115-4-71-6",
};

/** Known Collective PDPs when RR/search is flaky (compact → URL). */
const COLLECTIVE_REF_URLS = {
  L27734716:
    "https://www.thecollective.in/p/men-silver-master-collection-watch-l27734716-1006973.html",
};

/**
 * Known Tata Cliq Luxury PDPs when SKU search is flaky (compact → clean PDP).
 * L52554706: official longines.com often aborts; Tata has DolceVita L5.255.4.70.6.
 */
const TATA_CLIQ_REF_URLS = {
  L52554706:
    "https://luxury.tatacliq.com/longines-dolcevita-quartz-women-32-mm-l52554706/p-mp000000032963744",
};

/** Known TGT Luxe PDPs when suggest/catalog is flaky (compact → URL). */
const TGT_LUXE_REF_URLS = {
  L23575707:
    "https://tgtluxe.com/products/longines-silver-dial-automatic-men-watch-l23575707",
  L37403587:
    "https://tgtluxe.com/products/longines-black-dial-quartz-men-watch-l37403587",
  L37813087:
    "https://tgtluxe.com/products/longines-sunray-green-dial-automatic-men-watch-l37813087",
  L48664926:
    "https://tgtluxe.com/products/longines-sunray-blue-dial-quartz-unisex-watch-l48664926",
  L49843087:
    "https://tgtluxe.com/products/longines-gilt-dial-automatic-unisex-watch-l49843087",
};

/**
 * Known Just In Time PDPs when Shopify suggest/catalog is flaky (compact → URL).
 * L38354326: Conquest men automatic gold dial — official often unavailable;
 * Collective/Tata/TGT miss; JIT carries the listing.
 */
const JUSTINTIME_REF_URLS = {
  L38354326:
    "https://justintime.in/products/longines-conquest-men-automatic-gold-dial-analog-stainless-steel-watch-l38354326",
};

/**
 * Known Ethos PDPs (compact → URL, no tracking params).
 * L16484926: Heritage L1.648.4.92.6 — official longines.com aborts and
 * Collective / Tata / JIT / TGT miss; Ethos has the PDP.
 */
const ETHOS_REF_URLS = {
  L16484926:
    "https://www.ethoswatches.com/product-longines-heritage-l1-648-4-92-6.html",
};

/** Preference when several parallel retailers hit. Ethos is the last resort. */
const RETAILER_PREFERENCE = [
  "thecollective",
  "tatacliq",
  "justintime",
  "tgtluxe",
  "ethos",
];

const SITEMAP_URLS = [
  `${SITE_ORIGIN}/en-in/sitemap/products.xml`,
  `${SITE_ORIGIN}/en-us/sitemap/products.xml`,
  `${SITE_ORIGIN}/sitemap/products.xml`,
];

/** Per-retailer budget after official miss (Collective / Tata / JIT / TGT parallel). */
const RETAILER_FALLBACK_TIMEOUT_MS = 12000;
/**
 * Ethos runs in the same parallel wave, but its whole attempt (PDP or SKU
 * search) is capped here so it cannot recreate the old ~35s serial hang.
 */
const ETHOS_FALLBACK_TIMEOUT_MS = 5500;

function retailerTimeoutMs(options = {}) {
  if (options.retailerTimeoutMs != null) return options.retailerTimeoutMs;
  return RETAILER_FALLBACK_TIMEOUT_MS;
}

function ethosTimeoutMs(options = {}) {
  if (options.ethosTimeoutMs != null) return Number(options.ethosTimeoutMs);
  if (
    options.retailerTimeoutMs != null &&
    Number(options.retailerTimeoutMs) < ETHOS_FALLBACK_TIMEOUT_MS
  ) {
    return Number(options.retailerTimeoutMs);
  }
  return ETHOS_FALLBACK_TIMEOUT_MS;
}

/** @type {Map<string, string>|null} dashSku → preferred PDP URL */
let sitemapIndex = null;
let sitemapIndexPromise = null;

function resolveSkuTypo(raw) {
  const cleaned = String(raw || "")
    .trim()
    .toUpperCase()
    .replace(/[.\-_\s]/g, "");
  if (!cleaned) return null;
  if (SKU_TYPO_MAP[cleaned]) {
    return { from: cleaned, to: SKU_TYPO_MAP[cleaned], method: "typo_map" };
  }
  return null;
}

function normalizeSku(raw) {
  const original = String(raw || "").trim();
  let compact = original.toUpperCase().replace(/[.\-_\s]/g, "");
  const typo = resolveSkuTypo(compact);
  let typoFrom = null;
  if (typo) {
    typoFrom = typo.from;
    compact = typo.to;
  }
  const dotted = toDottedSku(compact);
  const dashed = toDashedSku(dotted);
  const aliases = SKU_TYPO_ALIASES[compact] || [];
  return {
    compact,
    ims: typoFrom || compact,
    style: compact,
    original,
    dotted,
    dashed,
    typoFrom,
    nearMatchMethod: typo ? typo.method : null,
    styleCandidates: [
      ...new Set(
        [compact, dotted, dashed, typoFrom, ...aliases].filter(Boolean)
      ),
    ],
  };
}

/** L81154716 → L8.115.4.71.6 (standard modern Longines layout). */
function toDottedSku(compact) {
  const up = String(compact || "")
    .toUpperCase()
    .replace(/[.\-_\s]/g, "");
  if (/^L\d\.\d{3}\.\d\.\d{2}\.\d$/i.test(String(compact || "").trim())) {
    return String(compact).trim().toUpperCase();
  }
  const m = up.match(/^L(\d)(\d{3})(\d)(\d{2})(\d)$/i);
  if (!m) return up;
  return `L${m[1]}.${m[2]}.${m[3]}.${m[4]}.${m[5]}`;
}

function toDashedSku(dottedOrCompact) {
  const dotted = toDottedSku(dottedOrCompact);
  return String(dotted)
    .toLowerCase()
    .replace(/\./g, "-");
}

function fromDottedOrDashed(raw) {
  const s = String(raw || "").trim();
  if (!s) return "";
  return s.toUpperCase().replace(/[.\-_\s]/g, "");
}

function skuMatchKeys(raw) {
  const n = normalizeSku(raw);
  const aliases = SKU_TYPO_ALIASES[n.compact] || [];
  return [
    ...new Set(
      [
        n.compact,
        n.style,
        n.ims,
        n.dotted,
        n.dashed,
        n.typoFrom,
        n.original,
        ...aliases,
      ]
        .filter(Boolean)
        .map((s) => fromDottedOrDashed(s))
    ),
  ];
}

function absUrl(url, base = SITE_ORIGIN) {
  if (!url) return "";
  if (/^\/[a-z0-9]/i.test(url) && !url.startsWith("//")) {
    // Magento media relative path
    if (
      /watch-|longines-|product|hero|detailed/i.test(url) ||
      url.startsWith("/w/") ||
      url.startsWith("/l/")
    ) {
      return `${MEDIA_ORIGIN}${url.startsWith("/") ? "" : "/"}${url}`.replace(
        /\?.*$/,
        ""
      );
    }
  }
  try {
    return new URL(url, base).href.split("?")[0];
  } catch {
    return url;
  }
}

function mediaUrl(pathOrUrl) {
  if (!pathOrUrl) return "";
  const s = String(pathOrUrl).trim();
  if (/^https?:\/\//i.test(s)) return s.split("?")[0];
  const p = s.startsWith("/") ? s : `/${s}`;
  return `${MEDIA_ORIGIN}${p}`.split("?")[0];
}

function decodeEntities(str) {
  return String(str || "")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&nbsp;/g, " ")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, h) =>
      String.fromCharCode(parseInt(h, 16))
    );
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

function match1(html, re) {
  const m = String(html || "").match(re);
  return m ? decodeEntities(m[1].trim()) : "";
}

function extractJsonLdProduct(html) {
  const blocks = String(html || "").match(
    /<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi
  );
  if (!blocks) return null;
  for (const block of blocks) {
    const raw = block.replace(/^[\s\S]*?>/, "").replace(/<\/script>$/i, "");
    try {
      const data = JSON.parse(raw);
      const candidates = Array.isArray(data) ? data : [data];
      for (const item of candidates) {
        if (item && (item["@type"] === "Product" || item.sku || item.mpn)) {
          return item;
        }
      }
    } catch {
      /* ignore */
    }
  }
  return null;
}

function extractNextData(html) {
  const m = String(html || "").match(
    /<script[^>]+id=["']__NEXT_DATA__["'][^>]*>([\s\S]*?)<\/script>/i
  );
  if (!m) return null;
  try {
    return JSON.parse(m[1]);
  } catch {
    return null;
  }
}

function fallbackEntry(fb, needle) {
  if (!fb || typeof fb !== "object") return null;
  const key = Object.keys(fb).find((k) => k.includes(needle));
  return key ? fb[key] : null;
}

function buildAttrOptionMaps(attrMeta) {
  /** @type {Record<string, Record<string, string>>} */
  const byCode = {};
  const items = attrMeta?.items || attrMeta?.attributeMetadata?.items || [];
  for (const attr of items) {
    const code = attr.attribute_code || attr.code;
    if (!code) continue;
    byCode[code] = {};
    for (const o of attr.attribute_options || attr.options || []) {
      const val = String(o.value ?? "");
      if (!val) continue;
      byCode[code][val] = String(o.label || "").trim();
    }
  }
  return byCode;
}

function resolveAttr(byCode, code, rawId) {
  if (rawId == null || rawId === "") return "";
  const ids = String(rawId)
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const map = byCode[code] || {};
  const labels = ids.map((id) => map[id] || "").filter(Boolean);
  return labels.join(", ");
}

function pickDialColorLabel(label) {
  const raw = String(label || "").trim();
  if (!raw) return "";
  let mapped = normalizeDialColor(raw);
  if (mapped) return mapped;
  // "Opaline Ivory" / "Sunray blue" → try trailing color token(s)
  const parts = raw.split(/\s+/);
  for (let i = 0; i < parts.length; i++) {
    const slice = parts.slice(i).join(" ");
    mapped = normalizeDialColor(slice);
    if (mapped) return mapped;
  }
  return "";
}

function extractGenderFromMeta(metaDescription, html) {
  const hay = `${metaDescription || ""} ${stripTags(html).slice(0, 3000)}`.toLowerCase();
  if (/\bfor woman\b|\bfor women\b|\bwomen'?s\b|\bladies\b|\bwoman\b|\bfeminin/i.test(hay)) {
    return "Women";
  }
  if (/\bfor man\b|\bfor men\b|\bmen'?s\b|\bman\b|\bgent/i.test(hay)) {
    return "Men";
  }
  return "";
}

function extractImagesFromGallery(gallery, heroPath, skuCompact) {
  const urls = [];
  const seen = new Set();
  const compact = String(skuCompact || "")
    .toUpperCase()
    .replace(/[.\-_\s]/g, "");
  // Dashed form often appears in Longines CDN filenames (l2-273-4-71-6)
  const dashed = compact
    ? compact.replace(/^L(\d)(\d{3})(\d)(\d{2})(\d)$/i, "L$1-$2-$3-$4-$5")
    : "";
  const push = (raw) => {
    if (!raw) return;
    let u = mediaUrl(raw);
    if (!u) return;
    if (/placeholder|default\/image/i.test(u)) return;
    if (!/longines\.com|api\.ecom\.longines/i.test(u)) return;
    // When filename embeds a different L-SKU, drop it (related / wrong PDP)
    if (compact) {
      const base = (u.split("/").pop() || "").toUpperCase().replace(/[.\-_\s]/g, "");
      const other = base.match(/L\d{8,}/g) || [];
      if (
        other.length &&
        !other.some(
          (t) => t === compact || t.includes(compact) || compact.includes(t)
        ) &&
        !base.includes(compact)
      ) {
        return;
      }
    }
    if (seen.has(u)) return;
    seen.add(u);
    urls.push(u);
  };

  push(heroPath);
  const list = Array.isArray(gallery) ? gallery : [];
  const ranked = [...list].sort((a, b) => {
    const pa = Number(a.position) || 999;
    const pb = Number(b.position) || 999;
    return pa - pb;
  });
  for (const g of ranked) {
    if (!g || g.disabled) continue;
    if (g.__typename === "ProductVideo") continue;
    push(g.url);
  }
  // Prefer URLs that mention this SKU when available
  if (compact) {
    const dashedNorm = dashed.toUpperCase().replace(/[.\-_\s]/g, "");
    const preferred = urls.filter((u) => {
      const up = u.toUpperCase().replace(/[.\-_\s]/g, "");
      return up.includes(compact) || (dashedNorm && up.includes(dashedNorm));
    });
    if (preferred.length) return preferred.slice(0, 16);
  }
  return urls.slice(0, 16);
}

/**
 * Shared Magento item → parsed product (GraphQL item or __NEXT_DATA__ main/add).
 */
function parseMagentoProductParts(main, add, byCode, skuInput, sourceUrl, meta = {}) {
  const sku = normalizeSku(skuInput);
  if (!main && !add) return null;

  const officialSku =
    String(main?.sku || main?.product_sku || add?.sku || sku.dotted)
      .trim()
      .toUpperCase() || sku.dotted;

  const title =
    String(main?.name || add?.name || "").trim() ||
    `Longines ${officialSku}`;

  const shortHtml = main?.short_description?.html || "";
  const descHtml = main?.description?.html || "";
  let description = [stripTags(shortHtml), stripTags(descHtml)]
    .filter(Boolean)
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
  if (description.length < 40) {
    description =
      stripTags(main?.meta_description || meta.metaDescription || "") ||
      match1(
        meta.html || "",
        /property=["']og:description["']\s+content=["']([^"']+)/i
      ) ||
      description;
  }

  const caseMaterialLabel =
    resolveAttr(byCode, "case_material", add?.case_material ?? main?.case_material) ||
    "";
  const caseShapeLabel =
    resolveAttr(byCode, "case_shape", add?.case_shape ?? main?.case_shape) || "";
  const waterLabel =
    resolveAttr(
      byCode,
      "case_water_resistance",
      add?.case_water_resistance ?? main?.case_water_resistance
    ) || "";
  const dialLabel =
    resolveAttr(byCode, "dial_color", add?.dial_color ?? main?.dial_color) || "";
  const movementLabel =
    resolveAttr(byCode, "mvt_fct_type", add?.mvt_fct_type ?? main?.mvt_fct_type) ||
    "";
  const strapMaterialLabel =
    resolveAttr(
      byCode,
      "bracelet_material",
      add?.bracelet_material ?? main?.bracelet_material
    ) || "";
  const strapColorLabel =
    resolveAttr(
      byCode,
      "bracelet_color",
      add?.bracelet_color ?? main?.bracelet_color
    ) || "";
  const collectionLabel =
    resolveAttr(byCode, "watch_collection", add?.watch_collection ?? main?.watch_collection) ||
    main?.preferred_category?.name ||
    "";
  const glassLabel =
    resolveAttr(byCode, "case_glass", add?.case_glass ?? main?.case_glass) || "";
  const buckleLabel =
    resolveAttr(
      byCode,
      "bracelet_buckle",
      add?.bracelet_buckle ?? main?.bracelet_buckle
    ) || "";

  const caseSizeRaw = add?.case_dimension || main?.case_dimension || "";
  const warranty = main?.general_warranty || add?.general_warranty || "";

  const heroPath = main?.image?.path || "";
  const images = extractImagesFromGallery(
    add?.media_gallery || main?.media_gallery,
    heroPath,
    sku.compact
  );

  const genderRaw = extractGenderFromMeta(
    main?.meta_description || meta.metaDescription || "",
    meta.html || ""
  );

  const priceAmount =
    main?.base_price?.value != null ? Number(main.base_price.value) : null;
  const priceCurrency =
    main?.base_price?.currency ||
    (main?.base_price?.currency_symbol === "₹" ? "INR" : "") ||
    "INR";

  const urlKey = main?.url_key || add?.url_key || "";
  const rawAttributes = {
    officialSku,
    caseMaterial: caseMaterialLabel,
    caseShape: caseShapeLabel,
    caseSize: caseSizeRaw,
    caseThickness: add?.case_thickness || main?.case_thickness || "",
    waterResistance: waterLabel,
    dialColor: dialLabel,
    movement: movementLabel,
    calibre: add?.mvt_fct_calibre_name || main?.mvt_fct_calibre_name || "",
    strapMaterial: strapMaterialLabel,
    strapColor: strapColorLabel,
    buckle: buckleLabel,
    crystal: glassLabel,
    collection: collectionLabel,
    warranty,
    gender: genderRaw,
  };

  return {
    title,
    description,
    officialSku: fromDottedOrDashed(officialSku) || sku.compact,
    dottedSku: toDottedSku(officialSku),
    images,
    genderRaw,
    caseMaterialLabel,
    caseShapeLabel,
    caseSizeRaw,
    waterLabel,
    dialLabel,
    movementLabel,
    strapMaterialLabel,
    strapColorLabel,
    warranty,
    collectionLabel,
    glassLabel,
    buckleLabel,
    calibre: add?.mvt_fct_calibre_name || main?.mvt_fct_calibre_name || "",
    priceAmount,
    priceCurrency,
    rawAttributes,
    urlKey,
    sourceUrl:
      sourceUrl ||
      (urlKey ? `${SITE_ORIGIN}/${LOCALE}/p/${urlKey}` : ""),
  };
}

function parseProductFromNext(html, skuInput, sourceUrl) {
  const nd = extractNextData(html);
  const fb = nd?.props?.pageProps?.fallback || {};
  const mainDoc = fallbackEntry(fb, "ProductPageDocument");
  const addDoc = fallbackEntry(fb, "ProductPageAdditionalDocument");
  const attrDoc = fallbackEntry(fb, "ProductAttributes");
  const main = mainDoc?.products?.items?.[0] || null;
  const add = addDoc?.products?.items?.[0] || null;
  const byCode = buildAttrOptionMaps(attrDoc?.attributeMetadata || attrDoc);
  return parseMagentoProductParts(main, add, byCode, skuInput, sourceUrl, {
    html,
    metaDescription: main?.meta_description || "",
  });
}

function parseProductFromGraphql(data, skuInput, sourceUrl) {
  const item = data?.products?.items?.[0] || null;
  if (!item) return null;
  const byCode = buildAttrOptionMaps(data?.attributeMetadata || {});
  return parseMagentoProductParts(item, item, byCode, skuInput, sourceUrl, {
    metaDescription: item.meta_description || "",
  });
}

async function fetchGraphqlJson(query, variables, options = {}) {
  const timeoutMs = options.timeoutMs || 12000;
  // Cloudflare intermittently returns HTML 404 / stalls on api.ecom.longines.com
  const retries = options.retries != null ? options.retries : 2;
  let lastError;
  for (let attempt = 0; attempt <= retries; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      // Short UA: full Chrome UA string is soft-blocked (HTML 404) by CF on this endpoint.
      const res = await fetch(GRAPHQL_URL, {
        method: "POST",
        signal: controller.signal,
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
          "User-Agent": "Mozilla/5.0",
          Origin: SITE_ORIGIN,
          Referer: `${SITE_ORIGIN}/${LOCALE}/`,
          Store: GRAPHQL_STORE,
        },
        body: JSON.stringify({ query, variables }),
      });
      const text = await res.text();
      const looksHtml = /^\s*<!DOCTYPE/i.test(text) || /^\s*<html/i.test(text);
      let json = null;
      if (!looksHtml) {
        try {
          json = JSON.parse(text);
        } catch {
          json = null;
        }
      }
      // Soft CF/HTML failures — retry rather than treating as product miss
      if (looksHtml || (res.status >= 500 && !json) || (res.status === 404 && !json)) {
        lastError = Object.assign(
          new Error(`GraphQL soft-fail HTTP ${res.status}`),
          { name: looksHtml ? "GraphQLHtmlError" : "GraphQLHttpError" }
        );
        if (attempt < retries) {
          await sleep(500 * (attempt + 1));
          continue;
        }
        return { ok: false, status: res.status, json: null, text, softFail: true };
      }
      return {
        ok: res.ok && json && !json.errors,
        status: res.status,
        json,
        text,
      };
    } catch (err) {
      lastError = err;
      if (attempt < retries) await sleep(500 * (attempt + 1));
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastError;
}

async function loadGraphqlAttrMaps(options = {}) {
  const now = Date.now();
  if (
    attrMetadataCache &&
    now - attrMetadataCache.at < ATTR_METADATA_TTL_MS &&
    !options.forceReload
  ) {
    return attrMetadataCache.byCode;
  }
  if (attrMetadataPromise && !options.forceReload) return attrMetadataPromise;

  attrMetadataPromise = (async () => {
    const timeoutMs = options.timeoutMs || 12000;
    const res = await fetchGraphqlJson(ATTR_METADATA_QUERY, {}, {
      timeoutMs,
      retries: options.retries != null ? options.retries : 1,
    });
    if (!res.ok || !res.json?.data?.attributeMetadata) {
      throw Object.assign(
        new Error(
          `fetch_failed: attributeMetadata HTTP ${res.status || "?"} for ${GRAPHQL_URL}`
        ),
        { code: "fetch_failed", sourceUrl: GRAPHQL_URL }
      );
    }
    const byCode = buildAttrOptionMaps(res.json.data.attributeMetadata);
    attrMetadataCache = { byCode, at: Date.now() };
    return byCode;
  })();

  try {
    return await attrMetadataPromise;
  } finally {
    attrMetadataPromise = null;
  }
}

async function enrichSkuFromGraphql(sku, options = {}) {
  const normalized = normalizeSku(sku);
  const dotted = normalized.dotted;
  if (!/^L\d\.\d{3}\.\d\.\d{2}\.\d$/i.test(dotted)) {
    return null;
  }

  // Dedicated short budget — do not inherit the 28s HTML PDP floor.
  // Always allow CF soft-fail retries even when live path sets retries:0.
  const gqlTimeout = options.graphqlTimeoutMs || 10000;
  const retries = Math.max(options.graphqlRetries != null ? options.graphqlRetries : 3, 3);

  async function productQuery(query) {
    try {
      const res = await fetchGraphqlJson(query, { sku: dotted }, {
        timeoutMs: gqlTimeout,
        retries,
      });
      if (res.softFail) {
        throw Object.assign(
          new Error(
            `fetch_failed: GraphQL soft-fail HTTP ${res.status} for ${GRAPHQL_URL}`
          ),
          { code: "fetch_failed", sourceUrl: GRAPHQL_URL }
        );
      }
      return res;
    } catch (err) {
      if (err && err.code === "fetch_failed") throw err;
      const aborted =
        err?.name === "AbortError" || /aborted/i.test(String(err?.message || ""));
      throw Object.assign(
        new Error(
          aborted
            ? `fetch_failed: This operation was aborted for ${GRAPHQL_URL}`
            : `fetch_failed: ${err.message} for ${GRAPHQL_URL}`
        ),
        { code: "fetch_failed", sourceUrl: GRAPHQL_URL, aborted: Boolean(aborted) }
      );
    }
  }

  let res;
  try {
    res = await productQuery(PRODUCT_BY_SKU_QUERY);
  } catch (fullErr) {
    console.warn(`  Longines GraphQL full query miss (${fullErr.message}); lean…`);
    res = await productQuery(PRODUCT_BY_SKU_QUERY_LEAN);
  }

  if (!res.ok || !res.json?.data) {
    const msg =
      res.json?.errors?.[0]?.message ||
      `GraphQL HTTP ${res.status || "?"} for ${dotted}`;
    // Empty items is a real miss; GraphQL errors / bad payloads are too
    const empty =
      Array.isArray(res.json?.data?.products?.items) &&
      res.json.data.products.items.length === 0;
    return {
      status: empty ? "not_found" : "fetch_failed",
      sku: normalized.typoFrom || normalized.compact,
      brand: BRAND,
      source: SOURCE_OFFICIAL,
      reason: msg,
      sourceUrl: GRAPHQL_URL,
      scrapedAt: new Date().toISOString(),
    };
  }

  const item = res.json.data?.products?.items?.[0] || null;
  if (!item) {
    return {
      status: "not_found",
      sku: normalized.typoFrom || normalized.compact,
      brand: BRAND,
      source: SOURCE_OFFICIAL,
      reason: `not_found: no Longines GraphQL product for ${dotted}`,
      sourceUrl: GRAPHQL_URL,
      scrapedAt: new Date().toISOString(),
    };
  }

  let byCode = {};
  try {
    byCode = await loadGraphqlAttrMaps({
      timeoutMs: gqlTimeout,
      retries: 1,
    });
  } catch (err) {
    console.warn(
      `  Longines attributeMetadata miss (${err.message}); using raw ids`
    );
  }

  const parsed = parseMagentoProductParts(
    item,
    item,
    byCode,
    normalized.compact,
    null,
    { metaDescription: item.meta_description || "" }
  );

  if (!parsed || !parsed.title) {
    return {
      status: "not_found",
      sku: normalized.typoFrom || normalized.compact,
      brand: BRAND,
      source: SOURCE_OFFICIAL,
      reason: `not_found: no Longines GraphQL product for ${dotted}`,
      sourceUrl: GRAPHQL_URL,
      scrapedAt: new Date().toISOString(),
    };
  }

  const sourceUrl =
    parsed.sourceUrl ||
    refUrlForSku(normalized.compact) ||
    (parsed.urlKey
      ? `${SITE_ORIGIN}/${LOCALE}/p/${parsed.urlKey}`
      : GRAPHQL_URL);

  const mapped = mapParsed(parsed, normalized.compact, sourceUrl);
  if (normalized.typoFrom) {
    mapped.sku = normalized.typoFrom;
    mapped.officialSku = mapped.officialSku || normalized.compact;
  }
  mapped.fetchMode = "graphql";
  mapped.source = SOURCE_OFFICIAL;
  mapped.extras = {
    ...(mapped.extras || {}),
    dottedSku: parsed.dottedSku || normalized.dotted,
    urlKey: parsed.urlKey || "",
    graphql: true,
  };
  applyTypoMeta(mapped, normalized);
  return mapped;
}

function parseProductFromJsonLd(html, skuInput, sourceUrl) {
  const sku = normalizeSku(skuInput);
  const ld = extractJsonLdProduct(html);
  if (!ld) return null;
  const title = String(ld.name || "").trim() || `Longines ${sku.compact}`;
  const description = String(ld.description || "").replace(/\s+/g, " ").trim();
  const img =
    typeof ld.image === "string"
      ? ld.image
      : ld.image?.url ||
        (Array.isArray(ld.image) ? ld.image[0] : "");
  const images = img ? [absUrl(img)] : [];
  const ogImage = match1(
    html,
    /property=["']og:image["']\s+content=["']([^"']+)/i
  );
  if (ogImage) images.push(absUrl(ogImage));

  return {
    title,
    description,
    officialSku: fromDottedOrDashed(ld.sku) || sku.compact,
    dottedSku: toDottedSku(ld.sku || sku.compact),
    images: [...new Set(images)].slice(0, 12),
    genderRaw: extractGenderFromMeta(
      match1(html, /property=["']og:description["']\s+content=["']([^"']+)/i),
      html
    ),
    caseMaterialLabel: String(ld.material || ""),
    caseShapeLabel: "",
    caseSizeRaw: String(ld.width || ""),
    waterLabel: /water-resistant to\s*([\d.]+\s*bar)/i.test(description)
      ? `Water-resistant to ${description.match(/water-resistant to\s*([\d.]+\s*bar)/i)[1]}`
      : "",
    dialLabel: String(ld.color || ""),
    movementLabel: /quartz/i.test(description)
      ? "Quartz"
      : /automatic/i.test(description)
        ? "Automatic"
        : "",
    strapMaterialLabel: /stainless steel bracelet/i.test(description)
      ? "Stainless steel"
      : /leather/i.test(description)
        ? "Leather"
        : "",
    strapColorLabel: "",
    warranty: "",
    collectionLabel: "",
    glassLabel: "",
    buckleLabel: "",
    calibre: "",
    priceAmount:
      ld?.offers?.price != null ? Number(ld.offers.price) : null,
    priceCurrency: String(ld?.offers?.priceCurrency || "INR"),
    rawAttributes: {},
    urlKey: "",
    sourceUrl:
      sourceUrl ||
      match1(html, /property=["']og:url["']\s+content=["']([^"']+)/i) ||
      "",
  };
}

function mapParsed(parsed, skuInput, sourceUrl) {
  const sku = normalizeSku(skuInput);
  const dialColor =
    pickDialColorLabel(parsed.dialLabel) ||
    normalizeDialColor(parsed.dialLabel) ||
    "";

  const strapMaterial = normalizeStrapMaterial(parsed.strapMaterialLabel) || "";

  const { product: normalized, mapped: fieldMapped, unmapped: fieldUnmapped } =
    normalizeProductFields({
      status: "ok",
      brand: BRAND,
      sku: sku.compact,
      officialSku: parsed.officialSku || sku.compact,
      title: parsed.title,
      description: parsed.description,
      caseMaterial: normalizeCaseMaterial(parsed.caseMaterialLabel) || "",
      caseShape: normalizeCaseShape(parsed.caseShapeLabel) || "",
      caseSize: normalizeCaseSize(parsed.caseSizeRaw || ""),
      dialColor,
      waterResistance:
        normalizeWaterResistance(parsed.waterLabel) || "",
      movement: normalizeMovement(parsed.movementLabel) || "",
      strapMaterial: strapMaterial || "",
      strapColor: normalizeStrapColor(parsed.strapColorLabel || "") || "",
      gender: normalizeGender(parsed.genderRaw) || parsed.genderRaw || "",
      warrantyPeriod: parsed.warranty || "",
      category: "Luxury",
      price: null,
      oldPrice: null,
      priceSource:
        parsed.priceAmount != null && Number.isFinite(parsed.priceAmount)
          ? {
              amount: parsed.priceAmount,
              mrp: null,
              currency: parsed.priceCurrency || "INR",
              label:
                parsed.priceCurrency === "INR"
                  ? `₹${Number(parsed.priceAmount).toLocaleString("en-IN")}`
                  : `${parsed.priceCurrency} ${parsed.priceAmount}`,
            }
          : null,
      images: parsed.images || [],
      sourceUrl: sourceUrl || parsed.sourceUrl,
      source: SOURCE_OFFICIAL,
      scrapedAt: new Date().toISOString(),
      rawAttributes: parsed.rawAttributes || {},
      extras: {
        collection: parsed.collectionLabel || "",
        crystal: parsed.glassLabel || "",
        buckle: parsed.buckleLabel || "",
        calibre: parsed.calibre || "",
        dottedSku: parsed.dottedSku || sku.dotted,
        urlKey: parsed.urlKey || "",
      },
    });

  normalized.fieldMapped = fieldMapped;
  normalized.fieldUnmapped = fieldUnmapped;
  normalized.warnings = normalized.warnings || [];

  if (!normalized.description || normalized.description.length < 40) {
    normalized.warnings.push("description_short_or_missing");
  }
  if (!normalized.images.length) {
    normalized.warnings.push("no_sku_images");
  }
  if (fieldUnmapped && Object.keys(fieldUnmapped).length) {
    normalized.warnings.push("unmapped_constrained_fields");
  }

  Object.assign(
    normalized,
    buildSeo(normalized, { metaDescription: parsed.description })
  );
  return normalized;
}

function mapProduct(html, skuInput, sourceUrl) {
  const fromNext = parseProductFromNext(html, skuInput, sourceUrl);
  if (fromNext) return mapParsed(fromNext, skuInput, sourceUrl);
  const fromLd = parseProductFromJsonLd(html, skuInput, sourceUrl);
  if (fromLd) return mapParsed(fromLd, skuInput, sourceUrl);
  throw Object.assign(new Error("not_found: no Longines PDP payload"), {
    code: "not_found",
    sourceUrl,
  });
}

function preferEnInPdp(url) {
  const u = String(url || "");
  if (!u) return u;
  if (!/\/en-[a-z]{2}\//i.test(u)) {
    return u.replace(`${SITE_ORIGIN}/p/`, `${SITE_ORIGIN}/${LOCALE}/p/`);
  }
  if (!new RegExp(`/${LOCALE}/`, "i").test(u)) {
    return u.replace(/\/en-[a-z]{2}\//i, `/${LOCALE}/`);
  }
  return u;
}

function refUrlForSku(sku, options = {}) {
  const n = normalizeSku(sku);
  const map = { ...REF_URLS, ...(options.refUrls || {}) };
  return map[n.compact] || null;
}

/** Candidate en-in PDP URLs whose url_key ends with dashed SKU. */
function slugCandidateUrls(sku, options = {}) {
  const n = normalizeSku(sku);
  const urls = [];
  const ref = refUrlForSku(sku, options);
  if (ref) urls.push(preferEnInPdp(ref));
  // Common Magento url_key shapes when collection slug is unknown
  urls.push(`${SITE_ORIGIN}/${LOCALE}/p/watch-longines-${n.dashed}`);
  urls.push(`${SITE_ORIGIN}/${LOCALE}/p/watch-${n.dashed}`);
  return [...new Set(urls.filter(Boolean))];
}

function htmlLooksLikeLonginesPdp(html, sku) {
  const t = String(html || "");
  if (t.length < 2000) return false;
  if (!/__NEXT_DATA__/i.test(t) && !/application\/ld\+json/i.test(t)) {
    return false;
  }
  const n = normalizeSku(sku);
  const hay = t.toUpperCase().replace(/[.\-_\s]/g, "");
  if (hay.includes(n.compact)) return true;
  if (t.includes(n.dotted)) return true;
  if (new RegExp(n.dashed.replace(/-/g, "[-.]"), "i").test(t)) return true;
  return false;
}

/**
 * When sitemap is stale/empty, probe en-in /p/{slug}-{dashed} candidates.
 * Reject soft-redirects to the locale home (non-/p/ final URL).
 */
async function probeSlugPdpUrl(sku, options = {}) {
  const n = normalizeSku(sku);
  const dashRe = new RegExp(`${n.dashed.replace(/-/g, "[-.]")}\\s*$`, "i");
  for (const url of slugCandidateUrls(sku, options)) {
    try {
      const res = await fetchText(url, {
        timeoutMs: options.timeoutMs || 45000,
        retries: 0,
      });
      if (!res.ok || !res.text) continue;
      const finalUrl = res.url || url;
      if (!/\/p\//i.test(finalUrl)) continue;
      if (!dashRe.test(finalUrl.split("?")[0]) && !htmlLooksLikeLonginesPdp(res.text, sku)) {
        continue;
      }
      if (!htmlLooksLikeLonginesPdp(res.text, sku)) continue;
      return preferEnInPdp(finalUrl.split("?")[0]);
    } catch {
      /* try next candidate */
    }
  }
  return null;
}

async function loadSitemapIndex(options = {}) {
  if (sitemapIndex && sitemapIndex.size > 0 && !options.forceReload) {
    return sitemapIndex;
  }
  if (sitemapIndexPromise && !options.forceReload) return sitemapIndexPromise;

  sitemapIndexPromise = (async () => {
    /** @type {Map<string, string>} */
    const map = new Map();
    for (const sitemapUrl of SITEMAP_URLS) {
      try {
        const res = await fetchText(sitemapUrl, {
          timeoutMs: options.timeoutMs || 60000,
          retries: options.retries != null ? options.retries : 1,
        });
        if (!res.ok || !res.text) continue;
        const locs = [
          ...res.text.matchAll(/<loc>([^<]+)<\/loc>/gi),
        ].map((m) => m[1].trim());
        for (const loc of locs) {
          if (!/\/p\//i.test(loc)) continue;
          const m = loc.match(/-(l\d(?:-\d+){3,})\s*$/i);
          if (!m) continue;
          const dash = m[1].toLowerCase();
          if (!map.has(dash)) map.set(dash, loc);
          // Prefer en-in when we see it later in priority list — already first
        }
      } catch {
        /* try next sitemap */
      }
    }
    // Do not permanently cache an empty index (failed fetch) — allow retry
    if (map.size > 0) sitemapIndex = map;
    else sitemapIndex = null;
    sitemapIndexPromise = null;
    return map;
  })();

  return sitemapIndexPromise;
}

async function resolveProductUrl(sku, options = {}) {
  if (options.officialUrl) return options.officialUrl;
  const n = normalizeSku(sku);

  const ref = refUrlForSku(sku, options);
  if (ref) return preferEnInPdp(ref);

  let index = await loadSitemapIndex(options);
  let hit = index.get(n.dashed);
  if (!hit && index.size === 0 && !options.forceReload) {
    index = await loadSitemapIndex({ ...options, forceReload: true });
    hit = index.get(n.dashed);
  }
  if (hit) return preferEnInPdp(hit);

  // Sitemap miss / stale: probe slug from dashed SKU on en-in path
  if (!options.skipSlugProbe) {
    const probed = await probeSlugPdpUrl(sku, options);
    if (probed) return probed;
  }

  return null;
}

function pdpUrlForSku(sku) {
  // Sync helper — REF / warmed sitemap / dashed heuristic
  const n = normalizeSku(sku);
  if (REF_URLS[n.compact]) return REF_URLS[n.compact];
  if (sitemapIndex && sitemapIndex.has(n.dashed)) {
    return preferEnInPdp(sitemapIndex.get(n.dashed));
  }
  return `${SITE_ORIGIN}/${LOCALE}/p/watch-longines-${n.dashed}`;
}

function fixturePathForSku(fixtureDir, sku) {
  if (!fixtureDir) return null;
  const { compact, dotted, dashed } = normalizeSku(sku);
  for (const name of [
    `longines-${compact}.html`,
    `${compact}.html`,
    `longines-${dotted}.html`,
    `${dashed}.html`,
    `${compact.toLowerCase()}.html`,
  ]) {
    const candidate = path.join(fixtureDir, name);
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

function readFixtureHtml(filePath, officialUrl) {
  const html = fs.readFileSync(filePath, "utf8");
  return {
    html,
    sourceUrl:
      officialUrl ||
      match1(html, /property=["']og:url["']\s+content=["']([^"']+)/i) ||
      `file://${path.resolve(filePath)}`,
    fromFixture: true,
  };
}

async function fetchProductHtml(sku, options = {}) {
  if (options.htmlPath) {
    return readFixtureHtml(options.htmlPath, options.officialUrl);
  }
  if (options.preferFixture) {
    const fp = fixturePathForSku(options.fixtureDir, sku);
    if (fp) return readFixtureHtml(fp, options.officialUrl);
  }

  const url = await resolveProductUrl(sku, options);
  if (!url) {
    const fp = fixturePathForSku(options.fixtureDir, sku);
    if (fp) return readFixtureHtml(fp, options.officialUrl);
    throw Object.assign(
      new Error(
        `not_found: no Longines PDP URL for ${normalizeSku(sku).compact} (sitemap/slug miss)`
      ),
      { code: "not_found", sourceUrl: null }
    );
  }

  // Fail-fast: longines.com often hangs on DO/WAF. Do not floor to 28s —
  // that burns the live-scrape budget before Collective/Tata/TGT can run.
  // GraphQL is preferred; HTML is a short secondary attempt only.
  const officialTimeoutMs =
    options.htmlTimeoutMs ||
    options.timeoutMs ||
    8000;

  let res;
  try {
    res = await fetchText(url, {
      timeoutMs: officialTimeoutMs,
      retries: options.retries != null ? options.retries : 2,
    });
  } catch (err) {
    const fp = fixturePathForSku(options.fixtureDir, sku);
    if (fp) return readFixtureHtml(fp, options.officialUrl || url);
    const aborted =
      err?.name === "AbortError" || /aborted/i.test(String(err?.message || ""));
    throw Object.assign(
      new Error(
        aborted
          ? `fetch_failed: official PDP timed out for ${url}`
          : `fetch_failed: ${err.message} for ${url}`
      ),
      { code: "fetch_failed", sourceUrl: url, aborted: Boolean(aborted) }
    );
  }

  if (!res.ok || !res.text || res.text.length < 2000) {
    const fp = fixturePathForSku(options.fixtureDir, sku);
    if (fp) return readFixtureHtml(fp, options.officialUrl || url);
    throw Object.assign(
      new Error(`fetch_failed: HTTP ${res.status || "?"} for ${url}`),
      { code: "fetch_failed", sourceUrl: url }
    );
  }

  if (
    !/__NEXT_DATA__/i.test(res.text) &&
    !/application\/ld\+json/i.test(res.text)
  ) {
    throw Object.assign(
      new Error(`not_found: no Longines PDP content at ${url}`),
      { code: "not_found", sourceUrl: res.url || url }
    );
  }

  return {
    html: res.text,
    sourceUrl: res.url || url,
    fromFixture: false,
  };
}

function applyTypoMeta(product, normalized) {
  if (!product || product.status !== "ok") return product;
  if (normalized.typoFrom) {
    product.typoFrom = normalized.typoFrom;
    product.nearMatch = true;
    product.nearMatchMethod = normalized.nearMatchMethod || "typo_map";
    // Dual-key: IMS typo form + corrected compact (both exist in IMS)
    product.imsSkuAliases = [
      ...new Set(
        [
          normalized.typoFrom,
          normalized.compact,
          ...(Array.isArray(product.imsSkuAliases)
            ? product.imsSkuAliases
            : []),
          ...(SKU_TYPO_ALIASES[normalized.compact] || []),
        ].filter(Boolean)
      ),
    ];
    product.imsSku = normalized.typoFrom;
  }
  return product;
}

function shouldTryRetailerFallback(result, options = {}) {
  if (options.skipRetailerFallback) return false;
  if (
    options.collectiveOnly ||
    options.tataCliqOnly ||
    options.justInTimeOnly ||
    options.jitOnly ||
    options.tgtLuxeOnly ||
    options.ethosOnly
  ) {
    return true;
  }
  if (
    options.collectiveUrl ||
    options.tataCliqUrl ||
    options.justInTimeUrl ||
    options.jitUrl ||
    options.tgtLuxeUrl ||
    options.ethosUrl
  ) {
    return true;
  }
  if (!result || result.status === "ok") return false;
  const reason = String(result.reason || "");
  if (/HTTP\s*404/i.test(reason)) return true;
  if (/sitemap(?:\/slug)? miss/i.test(reason)) return true;
  if (OFFICIAL_FAIL_CODES.has(result.status)) return true;
  return false;
}

async function enrichSkuFromCollective(sku, options = {}) {
  const normalized = normalizeSku(sku);
  try {
    const product = await enrichFromCollective(normalized.compact, {
      collectiveUrl:
        options.collectiveUrl ||
        COLLECTIVE_REF_URLS[normalized.compact] ||
        null,
      resolveBySku: options.resolveCollectiveBySku !== false,
      brandHint: BRAND,
      dottedSku: normalized.dotted,
      timeoutMs: options.timeoutMs,
      delayMs: options.delayMs,
    });
    if (product.status !== "ok") return product;
    // Keep IMS/request compact as merge key when it was a typo
    if (normalized.typoFrom) {
      product.sku = normalized.typoFrom;
      product.officialSku = product.officialSku || normalized.compact;
    } else {
      product.sku = normalized.compact;
    }
    Object.assign(product, buildSeo(product, { metaDescription: "" }));
    product.source = SOURCE_COLLECTIVE;
    product.warnings = product.warnings || [];
    if (!product.warnings.includes("india_retailer_collective_fallback")) {
      product.warnings.push("india_retailer_collective_fallback");
    }
    auditProductImages(product);
    return applyTypoMeta(product, normalized);
  } catch (err) {
    return {
      status: err.code || "error",
      sku: normalized.typoFrom || normalized.compact,
      brand: BRAND,
      source: SOURCE_COLLECTIVE,
      reason: err.message,
      sourceUrl: err.sourceUrl || null,
      scrapedAt: new Date().toISOString(),
    };
  }
}

async function enrichSkuFromTataCliq(sku, options = {}) {
  const normalized = normalizeSku(sku);
  try {
    const product = await enrichFromTataCliq(normalized.compact, {
      tataCliqUrl: options.tataCliqUrl ||
        TATA_CLIQ_REF_URLS[normalized.compact] ||
        null,
      resolveBySku: options.resolveTataCliqBySku !== false,
      brandHint: BRAND,
      dottedSku: normalized.dotted,
      timeoutMs: options.timeoutMs,
      delayMs: options.delayMs,
    });
    if (product.status !== "ok") return product;
    if (normalized.typoFrom) {
      product.sku = normalized.typoFrom;
      product.officialSku = product.officialSku || normalized.compact;
    } else {
      product.sku = normalized.compact;
    }
    Object.assign(product, buildSeo(product, { metaDescription: "" }));
    product.source = SOURCE_TATA;
    product.warnings = product.warnings || [];
    if (!product.warnings.includes("india_only_tatacliq_fallback")) {
      product.warnings.push("india_only_tatacliq_fallback");
    }
    auditProductImages(product);
    return applyTypoMeta(product, normalized);
  } catch (err) {
    return {
      status: err.code || "error",
      sku: normalized.typoFrom || normalized.compact,
      brand: BRAND,
      source: SOURCE_TATA,
      reason: err.message,
      sourceUrl: err.sourceUrl || null,
      scrapedAt: new Date().toISOString(),
    };
  }
}

async function enrichSkuFromTgtLuxe(sku, options = {}) {
  const normalized = normalizeSku(sku);
  try {
    const product = await enrichFromTgtLuxe(normalized.compact, {
      tgtLuxeUrl:
        options.tgtLuxeUrl ||
        TGT_LUXE_REF_URLS[normalized.compact] ||
        null,
      resolveBySku: options.resolveTgtLuxeBySku !== false,
      brandHint: BRAND,
      dottedSku: normalized.dotted,
      timeoutMs: options.timeoutMs,
      delayMs: options.delayMs,
    });
    if (product.status !== "ok") return product;
    if (normalized.typoFrom) {
      product.sku = normalized.typoFrom;
      product.officialSku = product.officialSku || normalized.compact;
    } else {
      product.sku = normalized.compact;
    }
    Object.assign(product, buildSeo(product, { metaDescription: "" }));
    product.source = SOURCE_TGT;
    product.warnings = product.warnings || [];
    if (!product.warnings.includes("india_retailer_tgtluxe_fallback")) {
      product.warnings.push("india_retailer_tgtluxe_fallback");
    }
    auditProductImages(product);
    return applyTypoMeta(product, normalized);
  } catch (err) {
    return {
      status: err.code || "error",
      sku: normalized.typoFrom || normalized.compact,
      brand: BRAND,
      source: SOURCE_TGT,
      reason: err.message,
      sourceUrl: err.sourceUrl || null,
      scrapedAt: new Date().toISOString(),
    };
  }
}

async function enrichSkuFromJustInTime(sku, options = {}) {
  const normalized = normalizeSku(sku);
  try {
    const product = await enrichFromJustInTime(normalized.compact, {
      justInTimeUrl:
        options.justInTimeUrl ||
        options.jitUrl ||
        JUSTINTIME_REF_URLS[normalized.compact] ||
        null,
      resolveBySku: options.resolveJustInTimeBySku !== false,
      brandHint: BRAND,
      justInTimeRefUrls: {
        ...JUSTINTIME_REF_URLS,
        ...(options.justInTimeRefUrls || {}),
        ...(options.jitRefUrls || {}),
      },
      timeoutMs: options.timeoutMs,
      delayMs: options.delayMs,
      fixtureDir: options.fixtureDir,
      preferFixture: options.preferFixture,
    });
    if (product.status !== "ok") return product;
    if (normalized.typoFrom) {
      product.sku = normalized.typoFrom;
      product.officialSku = product.officialSku || normalized.compact;
    } else {
      product.sku = normalized.compact;
    }
    Object.assign(product, buildSeo(product, { metaDescription: "" }));
    product.source = SOURCE_JIT;
    product.warnings = product.warnings || [];
    if (!product.warnings.includes("india_retailer_justintime_fallback")) {
      product.warnings.push("india_retailer_justintime_fallback");
    }
    auditProductImages(product);
    return applyTypoMeta(product, normalized);
  } catch (err) {
    return {
      status: err.code || "error",
      sku: normalized.typoFrom || normalized.compact,
      brand: BRAND,
      source: SOURCE_JIT,
      reason: err.message,
      sourceUrl: err.sourceUrl || null,
      scrapedAt: new Date().toISOString(),
    };
  }
}

async function enrichSkuFromEthos(sku, options = {}) {
  const normalized = normalizeSku(sku);
  try {
    const product = await enrichFromEthos(normalized.compact, {
      ethosUrl:
        options.ethosUrl || ETHOS_REF_URLS[normalized.compact] || null,
      resolveBySku: options.resolveEthosBySku !== false,
      brandHint: BRAND,
      refUrls: {
        ...ETHOS_REF_URLS,
        ...(options.ethosRefUrls || {}),
      },
      timeoutMs: options.timeoutMs,
      deadlineAt: options.deadlineAt,
      fixtureDir: options.fixtureDir || path.join(__dirname, "..", "fixtures"),
      preferFixture: options.preferFixture,
      ethosHtmlPath: options.ethosHtmlPath || null,
    });
    if (product.status !== "ok") return product;
    if (normalized.typoFrom) {
      product.sku = normalized.typoFrom;
      product.officialSku = product.officialSku || normalized.compact;
    } else {
      product.sku = normalized.compact;
    }
    Object.assign(product, buildSeo(product, { metaDescription: "" }));
    product.source = SOURCE_ETHOS;
    product.warnings = product.warnings || [];
    if (!product.warnings.includes("india_retailer_ethos_fallback")) {
      product.warnings.push("india_retailer_ethos_fallback");
    }
    auditProductImages(product);
    return applyTypoMeta(product, normalized);
  } catch (err) {
    return {
      status: err.code || "error",
      sku: normalized.typoFrom || normalized.compact,
      brand: BRAND,
      source: SOURCE_ETHOS,
      reason: err.message,
      sourceUrl: err.sourceUrl || null,
      scrapedAt: new Date().toISOString(),
    };
  }
}

function isAbortishReason(reason, extra = {}) {
  if (extra && extra.aborted) return true;
  return /aborted|AbortError|timed?\s*out|ETIMEDOUT/i.test(
    String(reason || "")
  );
}

/** User-facing miss copy — never surface raw AbortError / fetch_failed URLs. */
function softenOfficialMiss(result) {
  if (!result || result.status === "ok") return result;
  const reason = String(result.reason || "");
  if (!isAbortishReason(reason, result) && !/^fetch_failed:/i.test(reason)) {
    return result;
  }
  const sku = result.sku || "SKU";
  return {
    ...result,
    status: "not_found",
    reason: `No Longines details for ${sku} (official site unavailable; no India retailer match)`,
    aborted: true,
  };
}

async function enrichSkuOfficial(sku, options = {}) {
  const normalized = normalizeSku(sku);
  const scrapeSku = normalized.compact;

  // Offline / explicit HTML path.
  const forceHtml =
    Boolean(options.htmlPath) || options.skipGraphql === true;

  // When a fixture exists, use it before any live GraphQL/HTML (DO/WAF often
  // hangs). preferFixture must NOT skip GraphQL when no fixture is present.
  if (!forceHtml && options.preferFixture) {
    const fp = fixturePathForSku(options.fixtureDir, sku);
    if (fp) {
      try {
        const { html, sourceUrl, fromFixture } = readFixtureHtml(
          fp,
          options.officialUrl || REF_URLS[normalized.compact] || null
        );
        const hay = html.toUpperCase().replace(/[.\-_\s]/g, "");
        if (
          hay.includes(normalized.compact) ||
          hay.includes(normalized.dotted.replace(/\./g, ""))
        ) {
          const mapped = mapProduct(html, scrapeSku, sourceUrl);
          if (normalized.typoFrom) {
            mapped.sku = normalized.typoFrom;
            mapped.officialSku = mapped.officialSku || normalized.compact;
          }
          mapped.fetchMode = fromFixture ? "fixture" : "live";
          mapped.source = SOURCE_OFFICIAL;
          applyTypoMeta(mapped, normalized);
          if (options.delayMs) await sleep(options.delayMs);
          return mapped;
        }
      } catch (err) {
        console.warn(`  Longines fixture miss (${err.message}); continuing…`);
      }
    }
  }

  if (!forceHtml) {
    try {
      const gql = await enrichSkuFromGraphql(sku, options);
      if (gql && gql.status === "ok") {
        if (options.delayMs) await sleep(options.delayMs);
        return gql;
      }
      // Soft miss → fall through to HTML PDP / retailers
      if (gql && gql.status === "not_found" && options.graphqlOnly) {
        return gql;
      }
    } catch (err) {
      if (options.graphqlOnly) {
        return {
          status: err.code || "error",
          sku: normalized.typoFrom || normalized.compact,
          brand: BRAND,
          source: SOURCE_OFFICIAL,
          reason: err.message,
          sourceUrl: err.sourceUrl || GRAPHQL_URL,
          aborted: Boolean(err.aborted),
          scrapedAt: new Date().toISOString(),
        };
      }
      console.warn(
        `  Longines GraphQL miss (${err.message}); trying HTML PDP…`
      );
    }
  }

  try {
    const { html, sourceUrl, fromFixture } = await fetchProductHtml(
      scrapeSku,
      options
    );
    const hay = html.toUpperCase().replace(/[.\-_\s]/g, "");
    if (
      !hay.includes(normalized.compact) &&
      !hay.includes(normalized.dotted.replace(/\./g, ""))
    ) {
      return {
        status: "not_found",
        sku: normalized.typoFrom || normalized.compact,
        brand: BRAND,
        source: SOURCE_OFFICIAL,
        reason: "SKU not present on Longines PDP",
        sourceUrl,
        scrapedAt: new Date().toISOString(),
      };
    }
    const mapped = mapProduct(html, scrapeSku, sourceUrl);
    if (normalized.typoFrom) {
      mapped.sku = normalized.typoFrom;
      mapped.officialSku = mapped.officialSku || normalized.compact;
    }
    mapped.fetchMode = fromFixture ? "fixture" : "live";
    mapped.source = SOURCE_OFFICIAL;
    applyTypoMeta(mapped, normalized);
    if (options.delayMs) await sleep(options.delayMs);
    return mapped;
  } catch (err) {
    return {
      status: err.code || "error",
      sku: normalized.typoFrom || normalized.compact,
      brand: BRAND,
      source: SOURCE_OFFICIAL,
      reason: err.message,
      sourceUrl: err.sourceUrl || null,
      aborted: Boolean(err.aborted),
      scrapedAt: new Date().toISOString(),
    };
  }
}

async function enrichSku(sku, options = {}) {
  const normalized = normalizeSku(sku);

  if (options.collectiveOnly) {
    return enrichSkuFromCollective(sku, options);
  }
  if (options.tataCliqOnly) {
    return enrichSkuFromTataCliq(sku, options);
  }
  if (options.justInTimeOnly || options.jitOnly) {
    return enrichSkuFromJustInTime(sku, options);
  }
  if (options.tgtLuxeOnly) {
    return enrichSkuFromTgtLuxe(sku, options);
  }
  if (options.ethosOnly) {
    return enrichSkuFromEthos(sku, {
      ...options,
      timeoutMs: ethosTimeoutMs(options),
      deadlineAt: Date.now() + ethosTimeoutMs(options),
    });
  }

  const officialResult = await enrichSkuOfficial(sku, options);
  if (officialResult.status === "ok") return officialResult;

  if (!shouldTryRetailerFallback(officialResult, options)) {
    return softenOfficialMiss(officialResult);
  }

  const retailerOpts = {
    ...options,
    timeoutMs: retailerTimeoutMs(options),
  };
  const ethosMs = ethosTimeoutMs(options);
  console.warn(
    `  official miss (${officialResult.status}: ${officialResult.reason}); trying Collective / Tata / JIT / TGT / Ethos in parallel (retailers ${retailerOpts.timeoutMs}ms, Ethos ${ethosMs}ms)…`
  );

  const jobs = [];
  if (!options.skipCollective) {
    jobs.push(
      enrichSkuFromCollective(sku, retailerOpts).then((r) => ({
        id: "thecollective",
        product: r,
      }))
    );
  }
  if (!options.skipTataCliq) {
    jobs.push(
      enrichSkuFromTataCliq(sku, retailerOpts).then((r) => ({
        id: "tatacliq",
        product: r,
      }))
    );
  }
  if (!options.skipJustInTime && !options.skipJit) {
    jobs.push(
      enrichSkuFromJustInTime(sku, retailerOpts).then((r) => ({
        id: "justintime",
        product: r,
      }))
    );
  }
  if (!options.skipTgtLuxe) {
    jobs.push(
      enrichSkuFromTgtLuxe(sku, retailerOpts).then((r) => ({
        id: "tgtluxe",
        product: r,
      }))
    );
  }
  if (!options.skipEthos) {
    jobs.push(
      enrichSkuFromEthos(sku, {
        ...retailerOpts,
        timeoutMs: ethosMs,
        deadlineAt: Date.now() + ethosMs,
      }).then((r) => ({
        id: "ethos",
        product: r,
      }))
    );
  }

  const settled = await Promise.all(jobs);
  const attempts = {};
  for (const { id, product } of settled) {
    attempts[id] = {
      status: product.status,
      reason: product.reason || null,
      sourceUrl: product.sourceUrl || null,
    };
  }
  for (const id of RETAILER_PREFERENCE) {
    const hit = settled.find(
      (s) => s.id === id && s.product && s.product.status === "ok"
    );
    if (hit) {
      hit.product.officialFallbackReason = officialResult.reason;
      hit.product.retailerAttempts = attempts;
      return hit.product;
    }
  }

  return softenOfficialMiss({
    ...officialResult,
    retailerAttempts: attempts,
  });
}


module.exports = {
  BRAND,
  SITE_ORIGIN,
  MEDIA_ORIGIN,
  GRAPHQL_URL,
  SOURCE_OFFICIAL,
  SOURCE_COLLECTIVE,
  SOURCE_TATA,
  SOURCE_JIT,
  SOURCE_TGT,
  SOURCE_ETHOS,
  LOCALE,
  SKU_TYPO_MAP,
  REF_URLS,
  COLLECTIVE_REF_URLS,
  TATA_CLIQ_REF_URLS,
  JUSTINTIME_REF_URLS,
  TGT_LUXE_REF_URLS,
  ETHOS_REF_URLS,
  RETAILER_PREFERENCE,
  normalizeSku,
  resolveSkuTypo,
  skuMatchKeys,
  toDottedSku,
  toDashedSku,
  refUrlForSku,
  slugCandidateUrls,
  probeSlugPdpUrl,
  resolveProductUrl,
  pdpUrlForSku,
  loadSitemapIndex,
  extractJsonLdProduct,
  extractNextData,
  parseProductFromGraphql,
  mapProduct,
  fetchProductHtml,
  enrichSkuFromGraphql,
  enrichSku,
  enrichSkuFromCollective,
  enrichSkuFromTataCliq,
  enrichSkuFromJustInTime,
  enrichSkuFromTgtLuxe,
  enrichSkuFromEthos,
  shouldTryRetailerFallback,
};
