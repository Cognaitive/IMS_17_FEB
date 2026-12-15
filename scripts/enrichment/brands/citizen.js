"use strict";

/**
 * Citizen enrichment — official citizenwatches.store API first, then retailers.
 *
 * Official India SPA (Angular) exposes JSON at `/api/v1/products/{series}/{slug}/`
 * (Node OK). Resolve order:
 *   1. options.officialUrl / CSV / REF_URLS
 *   2. Search API → series_slug + slug → PDP JSON
 *   3. Retailer chain: Just In Time → Myntra → Helios
 *
 * First SKU: NJ0232-53X (TSUYOSA Shore). Helios PDP uses compact form NJ023253x.
 * IMS often stores compact AO300904E while retailers use AO3009-04E — hyphen
 * variants are generated for search / suggest.
 * Cert / warranty-card / WarrantyImage slides never forward (retailerImageHygiene).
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
  HELIOS_REF_URLS: SHARED_HELIOS_REF,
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

const BRAND = "Citizen";
const SITE_ORIGIN = "https://www.citizenwatches.store";
const API_BASE = `${SITE_ORIGIN}/api/v1`;
const SOURCE_OFFICIAL = "citizen";
const SOURCE_JUSTINTIME = RETAILER_SOURCE.JUSTINTIME;
const SOURCE_HELIOS = RETAILER_SOURCE.HELIOS;

/** Official → JIT → Myntra → Helios (India retailer recover). */
const CITIZEN_RETAILER_ORDER = ["justintime", "myntra", "helios"];

const OFFICIAL_FAIL_CODES = new Set([
  "not_found",
  "fetch_failed",
  "error",
  "blocked",
]);

const SOFT_MISS_HINT =
  "Citizen official missing; retailer chain missed — pass --jit-url / --helios-url / --myntra-url or save fixtures/";

const DEFAULT_MEDIA_BASE =
  "https://d3muc2kgcen4ha.cloudfront.net/storage";

/** Known official PDPs (compact → URL). */
const REF_URLS = {
  NJ023253X:
    "https://www.citizenwatches.store/products/mechanical/nj0232-53x",
};

/** Known Just In Time PDPs (compact → URL). */
const JIT_REF_URLS = {
  NJ023253X:
    "https://justintime.in/products/citizen-tsuyosa-men-automatic-green-dial-analog-stainless-steel-watch-nj0232-53x",
  AO300904E:
    "https://justintime.in/products/citizen-men-quartz-black-dial-analog-leather-watch-ao3009-04e",
};

/** Known Myntra PDPs (compact → URL). */
const MYNTRA_REF_URLS = {
  AO300904E:
    "https://www.myntra.com/watches/citizen/citizen-men-black-dual-dial-watch-ao3009-04e/1071198/buy",
};

/** Known Helios PDPs (compact → URL; Helios drops hyphens in slug). */
const HELIOS_REF_URLS = {
  NJ023253X:
    "https://www.helioswatchstore.com/citizen-men-tsuyosa-shore-round-green-watches-nj023253x.html",
};

let mediaBaseCache = null;
let mediaBasePromise = null;

/** Citizen retailer form: AO300904E → AO3009-04E, NJ023253X → NJ0232-53X. */
function hyphenateCitizenCompact(compact) {
  const c = String(compact || "")
    .toUpperCase()
    .replace(/[.\-_\s]/g, "");
  if (!c) return [];
  const out = [];
  const m = c.match(/^([A-Z]+)(\d{4})(\d{2}[A-Z0-9])$/);
  if (m) {
    out.push(`${m[1]}${m[2]}-${m[3]}`);
    out.push(`${m[1]}${m[2]} ${m[3]}`);
  }
  return out;
}

function normalizeSku(raw) {
  const original = String(raw || "").trim();
  const compact = original.toUpperCase().replace(/[.\-_\s]/g, "");
  const dashedRaw = original.toUpperCase().replace(/[._\s]+/g, "-");
  const hyphenated = hyphenateCitizenCompact(compact);
  const dashed =
    hyphenated[0] ||
    (dashedRaw !== compact ? dashedRaw : compact);
  const styleCandidates = [
    ...new Set(
      [compact, original, dashedRaw, dashed, ...hyphenated].filter(Boolean)
    ),
  ];
  return {
    compact,
    ims: compact,
    style: dashed || compact,
    dashed: dashed || compact,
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
  const raw = String(url || "").trim();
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

function parseOfficialPath(urlOrPath) {
  const raw = String(urlOrPath || "").trim();
  if (!raw) return null;
  const href = /^https?:\/\//i.test(raw) ? absUrl(raw) : absUrl(raw, SITE_ORIGIN);
  const m = href.match(/\/products\/([^/?#]+)\/([^/?#]+)/i);
  if (!m) return null;
  return {
    seriesSlug: m[1].toLowerCase(),
    productSlug: m[2].toLowerCase(),
    url: `${SITE_ORIGIN}/products/${m[1].toLowerCase()}/${m[2].toLowerCase()}`,
  };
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

async function resolveMediaBase(options = {}) {
  if (options.mediaBase) return String(options.mediaBase).replace(/\/$/, "");
  if (mediaBaseCache) return mediaBaseCache;
  if (mediaBasePromise) return mediaBasePromise;
  mediaBasePromise = (async () => {
    try {
      const res = await fetchText(`${API_BASE}/media-config/`, {
        timeoutMs: options.timeoutMs || 15000,
        headers: { Accept: "application/json" },
      });
      if (res.ok && res.text) {
        const data = JSON.parse(res.text);
        const base = String(data.storage_url || "").replace(/\/$/, "");
        if (base) {
          mediaBaseCache = base;
          return mediaBaseCache;
        }
      }
    } catch {
      /* fall through */
    }
    mediaBaseCache = DEFAULT_MEDIA_BASE;
    return mediaBaseCache;
  })();
  return mediaBasePromise;
}

function mediaUrl(rel, mediaBase) {
  const raw = String(rel || "").trim();
  if (!raw) return "";
  if (/^https?:\/\//i.test(raw)) return absUrl(raw);
  const base = String(mediaBase || DEFAULT_MEDIA_BASE).replace(/\/$/, "");
  return `${base}/${raw.replace(/^\//, "")}`;
}

function isWarrantyOrCertPath(rel) {
  return /warranty|certificate|authenticity|guaranteed/i.test(String(rel || ""));
}

function extractImages(payload, mediaBase) {
  const seen = new Set();
  const out = [];
  const push = (rel) => {
    if (!rel || isWarrantyOrCertPath(rel)) return;
    const url = mediaUrl(rel, mediaBase);
    if (!url || seen.has(url)) return;
    seen.add(url);
    out.push(url);
  };
  for (const rel of payload.gallery_list || []) push(rel);
  for (const rel of payload.collection_image_list || []) push(rel);
  push(payload.thumbnail);
  push(payload.image);
  // beauty / lifestyle last (optional product shot)
  if (payload.beautiful_image) push(payload.beautiful_image);
  return out.slice(0, 12);
}

function specMap(payload) {
  const map = {};
  for (const row of payload.specifications || []) {
    const key = String(row.specification_name || "").trim();
    const val = String(row.detail_name || "").trim();
    if (!key || !val) continue;
    if (!map[key]) map[key] = [];
    if (!map[key].includes(val)) map[key].push(val);
  }
  const first = (key) => (map[key] && map[key][0]) || "";
  const join = (key) => (map[key] || []).join("; ");
  return { map, first, join };
}

function pickGender(payload, specs) {
  const tags = (payload.tags || []).map((t) => t.name || t.slug || "").join(" ");
  const blob = `${tags} ${specs.join("Watch Functions")}`;
  if (/gents|men|male/i.test(blob)) return "Men";
  if (/ladies|women|female/i.test(blob)) return "Women";
  return "";
}

function pickMovement(specs) {
  const tech = specs.join("Movement Technology");
  if (/automatic/i.test(tech)) return "Automatic";
  if (/eco[\s-]?drive/i.test(tech)) return "Eco-Drive";
  if (/quartz/i.test(tech)) return "Quartz";
  const fn = specs.join("Watch Functions");
  if (/automatic/i.test(fn)) return "Automatic";
  return normalizeMovement(tech) || "";
}

async function mapFromOfficial(payload, skuInput, sourceUrl, options = {}) {
  const normalized = normalizeSku(skuInput);
  const compact = normalized.compact;
  const officialSku = String(payload.name || "").trim() || compact;
  const mediaBase = options.mediaBase || (await resolveMediaBase(options));
  const specs = specMap(payload);

  const caseSizeRaw =
    specs.first("Case Size (mm)") || specs.first("Case Size");
  const dialColor =
    specs.first("Dial Color") ||
    specs.first("dail_new") ||
    specs.first("Case Details");
  const caseMaterial =
    specs.first("case_material_new") ||
    (specs.map["Case Details"] || []).find((v) => /steel|titanium|gold/i.test(v)) ||
    "";
  const strapMaterial =
    specs.first("Band/ Strap Type") ||
    specs.first("band_new") ||
    specs.first("Band Details") ||
    "";
  const water =
    specs.first("Water Resistance") || specs.first("Water Resistancy") || "";
  const warranty = specs.first("Warranty") || payload.warranty || "";

  let title = stripTags(payload.title || "");
  const modelName = stripTags(payload.name || officialSku);
  if (title && modelName && !new RegExp(modelName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i").test(title)) {
    title = `${title} ${modelName}`;
  }
  if (!title) title = modelName || compact;
  title = title.replace(/^CITIZEN\b/i, BRAND).trim();
  if (title && !new RegExp(`^${BRAND}\\b`, "i").test(title)) {
    title = `${BRAND} ${title}`;
  }

  let description = stripTags(payload.description || "");
  if (description.length < 40) {
    description = stripTags(payload.short_description || "") || description;
  }

  const images = extractImages(payload, mediaBase);
  const priceAmount =
    payload.display_price != null
      ? Number(payload.display_price)
      : payload.price != null
        ? Number(payload.price)
        : null;
  const mrp =
    payload.special_price != null && Number(payload.special_price) > 0
      ? Number(payload.price)
      : null;

  const seriesSlug = payload.series_slug || "";
  const productSlug = payload.slug || "";
  const pdpUrl =
    cleanOfficialUrl(sourceUrl) ||
    (seriesSlug && productSlug
      ? `${SITE_ORIGIN}/products/${seriesSlug}/${productSlug}`
      : null);

  const { product, mapped: fieldMapped, unmapped: fieldUnmapped } =
    normalizeProductFields({
      status: "ok",
      brand: BRAND,
      sku: compact,
      officialSku,
      title,
      description,
      caseMaterial: normalizeCaseMaterial(caseMaterial) || "",
      caseShape: "",
      caseSize: normalizeCaseSize(caseSizeRaw ? `${caseSizeRaw} mm` : "") || "",
      dialColor: normalizeDialColor(dialColor) || "",
      waterResistance: normalizeWaterResistance(water) || "",
      movement: pickMovement(specs) || "",
      strapMaterial:
        normalizeStrapMaterial(
          String(strapMaterial || "").replace(/\s*band\s*$/i, "").trim()
        ) || "",
      strapColor:
        normalizeStrapColor(
          (specs.map["Band Details"] || []).find((v) =>
            /gold|silver|black|brown|blue|green/i.test(v)
          ) || ""
        ) || "",
      gender: normalizeGender(pickGender(payload, specs)) || "",
      warrantyPeriod: String(warranty || "").trim(),
      category: payload.series_name || "",
      price: null,
      oldPrice: null,
      priceSource:
        priceAmount != null && Number.isFinite(priceAmount)
          ? {
              amount: priceAmount,
              mrp: mrp != null && Number.isFinite(mrp) ? mrp : null,
              currency: "INR",
              label: `₹${Number(priceAmount).toLocaleString("en-IN")}`,
            }
          : null,
      images,
      sourceUrl: pdpUrl,
      source: SOURCE_OFFICIAL,
      scrapedAt: new Date().toISOString(),
      rawAttributes: {
        seriesSlug,
        productSlug,
        seriesName: payload.series_name || "",
        officialName: payload.name || "",
        specifications: specs.map,
      },
      extras: {
        resolveVia: options.resolveVia || "",
        productId: payload.id || "",
        mediaBase,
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
  title = title.replace(/^CITIZEN\b/i, BRAND).trim();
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
    order: options.order || CITIZEN_RETAILER_ORDER,
    skipTataCliq: options.skipTataCliq !== false,
    skipCollective: options.skipCollective !== false,
    skipTgtLuxe: options.skipTgtLuxe !== false,
    skipEthos: options.skipEthos !== false,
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
    heliosUrl:
      options.heliosUrl || HELIOS_REF_URLS[normalized.compact] || null,
    heliosRefUrls: {
      ...SHARED_HELIOS_REF,
      ...HELIOS_REF_URLS,
      ...(options.heliosRefUrls || {}),
    },
    myntraUrl:
      options.myntraUrl || MYNTRA_REF_URLS[normalized.compact] || null,
    myntraRefUrls: {
      ...MYNTRA_REF_URLS,
      ...(options.myntraRefUrls || {}),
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
    `citizen-${compact}.json`,
    `citizenwatches-${compact}.json`,
    `${compact}.json`,
    `${compact.toLowerCase()}.json`,
  ]) {
    const candidate = path.join(fixtureDir, name);
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

async function searchOfficial(sku, options = {}) {
  const normalized = normalizeSku(sku);
  const queries = [
    ...new Set(
      [
        normalized.dashed,
        normalized.original,
        normalized.compact,
        ...normalized.styleCandidates,
      ]
        .filter(Boolean)
        .map((q) => String(q).trim())
    ),
  ];
  for (const qRaw of queries) {
    const q = encodeURIComponent(qRaw);
    const url = `${API_BASE}/products/search/?q=${q}`;
    const res = await fetchText(url, {
      timeoutMs: options.timeoutMs || 30000,
      headers: { Accept: "application/json" },
    });
    if (!res.ok || !res.text) continue;
    let data;
    try {
      data = JSON.parse(res.text);
    } catch {
      continue;
    }
    const results = data.results || [];
    for (const row of results) {
      if (
        skuInHaystack(
          normalized.compact,
          row.name,
          row.slug,
          row.title,
          row.series_slug
        )
      ) {
        return row;
      }
    }
    if (results[0]) return results[0];
  }
  return null;
}

async function listSeriesSlugs(options = {}) {
  try {
    const res = await fetchText(`${API_BASE}/series/`, {
      timeoutMs: options.timeoutMs || 15000,
      headers: { Accept: "application/json" },
    });
    if (!res.ok || !res.text) return [];
    const data = JSON.parse(res.text);
    const rows = data.results || data || [];
    if (!Array.isArray(rows)) return [];
    return rows
      .map((r) => String(r.slug || r.series_slug || "").toLowerCase())
      .filter(Boolean);
  } catch {
    return [];
  }
}

async function guessOfficialBySlug(sku, options = {}) {
  const normalized = normalizeSku(sku);
  const slugs = [
    ...new Set(
      [normalized.dashed, ...normalized.styleCandidates]
        .filter(Boolean)
        .map((s) =>
          String(s)
            .toLowerCase()
            .replace(/[.\s_]+/g, "-")
            .replace(/-+/g, "-")
        )
    ),
  ];
  const series =
    (await listSeriesSlugs(options)).slice(0, 12) ||
    [];
  const seriesList = series.length
    ? series
    : ["mechanical", "eco-drive", "quartz", "promaster", "series-8"];
  for (const productSlug of slugs.slice(0, 4)) {
    for (const seriesSlug of seriesList) {
      try {
        const payload = await fetchOfficialPayload(
          seriesSlug,
          productSlug,
          options
        );
        if (
          skuInHaystack(
            normalized.compact,
            payload.name,
            payload.slug,
            payload.title,
            payload.series_slug
          )
        ) {
          return {
            seriesSlug,
            productSlug,
            url: `${SITE_ORIGIN}/products/${seriesSlug}/${productSlug}`,
            via: "slug_guess",
          };
        }
      } catch {
        /* next */
      }
    }
  }
  return null;
}

async function resolveProductUrl(sku, options = {}) {
  const normalized = normalizeSku(sku);
  const forced = options.officialUrl || options.url || null;
  if (forced) {
    const parsed = parseOfficialPath(forced);
    if (parsed) return { ...parsed, via: "forced_url" };
  }
  const ref =
    (options.refUrls && options.refUrls[normalized.compact]) ||
    REF_URLS[normalized.compact] ||
    null;
  if (ref) {
    const parsed = parseOfficialPath(ref);
    if (parsed) return { ...parsed, via: "ref_urls" };
  }
  const hit = await searchOfficial(sku, options);
  if (hit && hit.series_slug && hit.slug) {
    return {
      seriesSlug: String(hit.series_slug).toLowerCase(),
      productSlug: String(hit.slug).toLowerCase(),
      url: `${SITE_ORIGIN}/products/${String(hit.series_slug).toLowerCase()}/${String(hit.slug).toLowerCase()}`,
      via: "search_api",
    };
  }
  return guessOfficialBySlug(sku, options);
}

async function fetchOfficialPayload(seriesSlug, productSlug, options = {}) {
  const jsonUrl = `${API_BASE}/products/${seriesSlug}/${productSlug}/`;
  const res = await fetchText(jsonUrl, {
    timeoutMs: options.timeoutMs || 30000,
    headers: { Accept: "application/json" },
  });
  if (!res.ok || !res.text) {
    throw Object.assign(
      new Error(`fetch_failed: HTTP ${res.status || "?"} for ${jsonUrl}`),
      { code: "fetch_failed", sourceUrl: `${SITE_ORIGIN}/products/${seriesSlug}/${productSlug}` }
    );
  }
  let data;
  try {
    data = JSON.parse(res.text);
  } catch {
    throw Object.assign(new Error(`not_found: invalid JSON at ${jsonUrl}`), {
      code: "not_found",
      sourceUrl: `${SITE_ORIGIN}/products/${seriesSlug}/${productSlug}`,
    });
  }
  if (!data || !data.slug) {
    throw Object.assign(new Error(`not_found: no product payload at ${jsonUrl}`), {
      code: "not_found",
      sourceUrl: `${SITE_ORIGIN}/products/${seriesSlug}/${productSlug}`,
    });
  }
  return data;
}

async function enrichFromOfficial(sku, options = {}) {
  const normalized = normalizeSku(sku);
  const jp = options.preferFixture
    ? fixtureJsonPathForSku(options.fixtureDir, sku)
    : null;
  if (jp) {
    const data = JSON.parse(fs.readFileSync(jp, "utf8"));
    const payload = data.product || data;
    return mapFromOfficial(
      payload,
      sku,
      options.officialUrl || REF_URLS[normalized.compact] || null,
      { ...options, resolveVia: "fixture_json" }
    );
  }

  const resolved = await resolveProductUrl(sku, {
    ...options,
    refUrls: { ...REF_URLS, ...(options.refUrls || {}) },
  });
  if (!resolved?.seriesSlug || !resolved?.productSlug) {
    throw Object.assign(
      new Error(`not_found: no citizenwatches.store URL for ${normalized.compact}`),
      { code: "not_found" }
    );
  }

  const payload = await fetchOfficialPayload(
    resolved.seriesSlug,
    resolved.productSlug,
    options
  );

  if (
    !skuInHaystack(
      normalized.compact,
      payload.name,
      payload.slug,
      payload.title,
      payload.series_slug
    )
  ) {
    throw Object.assign(
      new Error("not_found: SKU not present on resolved Citizen PDP"),
      { code: "not_found", sourceUrl: resolved.url }
    );
  }

  return mapFromOfficial(payload, sku, resolved.url, {
    ...options,
    resolveVia: resolved.via || "",
  });
}

async function enrichSku(sku, options = {}) {
  const normalized = normalizeSku(sku);

  if (options.officialOnly || options.citizenOnly) {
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
    options.justInTimeOnly ||
    options.jitOnly ||
    options.heliosOnly ||
    options.myntraOnly ||
    options.collectiveOnly ||
    options.tataCliqOnly ||
    options.tgtLuxeOnly ||
    options.ethosOnly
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
  API_BASE,
  SOURCE_OFFICIAL,
  SOURCE_JUSTINTIME,
  SOURCE_HELIOS,
  CITIZEN_RETAILER_ORDER,
  REF_URLS,
  JIT_REF_URLS,
  MYNTRA_REF_URLS,
  HELIOS_REF_URLS,
  normalizeSku,
  skuMatchKeys,
  resolveProductUrl,
  mapFromOfficial,
  polishRetailerProduct,
  enrichFromRetailerFallback,
  enrichFromOfficial,
  enrichSku,
};
