"use strict";

/**
 * Myntra (myntra.com) PDP scrape — mismatch-report + retailer miss recovery.
 *
 * Node can fetch PDPs (HTML embeds window.__myx.pdpData). Prefer REF / forced
 * URL; search is flaky for hyphenated Citizen-style SKUs.
 *
 * Images: myntassets product albums only; certificate / retaillabs branding
 * slides stripped via retailerImageHygiene.
 */

const path = require("path");
const fs = require("fs");
const { fetchText, sleep } = require("./http");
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
const {
  isRetailerBrandingUrl,
  isLastSlotLikelyCert,
} = require("./retailerImageHygiene");

const MYNTRA_ORIGIN = "https://www.myntra.com";
const SOURCE_ID = "myntra";

/** Known Myntra PDPs (compact SKU → URL). */
const REF_URLS = {
  AO300904E:
    "https://www.myntra.com/watches/citizen/citizen-men-black-dual-dial-watch-ao3009-04e/1071198/buy",
};

function compactSku(raw) {
  return String(raw || "")
    .trim()
    .toUpperCase()
    .replace(/[.\-_\s]/g, "");
}

function absUrl(url, base = MYNTRA_ORIGIN) {
  if (!url) return "";
  const raw = String(url).trim();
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

function normalizeMyntraUrl(urlOrPath) {
  const raw = String(urlOrPath || "").trim();
  if (!raw) return null;
  let href = raw;
  if (!/^https?:\/\//i.test(href)) {
    href = absUrl(href.startsWith("/") ? href : `/${href}`);
  } else {
    href = absUrl(href);
  }
  // Canonicalize to /…/{id}/buy when product id present
  const m = href.match(
    /^(https?:\/\/(?:www\.)?myntra\.com\/watches\/[^?#]+\/\d+)(?:\/.*)?$/i
  );
  if (m) return `${m[1].replace(/\/$/, "")}/buy`;
  if (/myntra\.com/i.test(href)) return href;
  return null;
}

function resolveRefUrl(compact, options = {}) {
  return (
    options.myntraUrl ||
    (options.myntraRefUrls && options.myntraRefUrls[compact]) ||
    REF_URLS[compact] ||
    null
  );
}

function rewriteAssetUrl(src) {
  let u = String(src || "").trim();
  if (!u) return "";
  if (u.startsWith("//")) u = `https:${u}`;
  if (u.startsWith("http://")) u = `https://${u.slice(7)}`;
  // Expand Myntra size template to a stable product image
  u = u.replace(
    /h_\(\$height\),q_\(\$qualityPercentage\),w_\(\$width\)/gi,
    "h_1440,q_100,w_1080"
  );
  return u.split("?")[0];
}

function extractImagesFromPdp(pdp) {
  const urls = [];
  const seen = new Set();
  const push = (raw, alt = "") => {
    const u = rewriteAssetUrl(raw);
    if (!u || !/myntassets\.com/i.test(u)) return;
    if (/retaillabs|logo|icon|sprite|banner|favicon|group-2x/i.test(u)) return;
    if (isRetailerBrandingUrl(u, alt)) return;
    if (seen.has(u)) return;
    seen.add(u);
    urls.push(u);
  };

  const albums = pdp?.media?.albums || [];
  for (const alb of albums) {
    const name = String(alb?.name || "").toLowerCase();
    if (name && name !== "default" && /sizechart|size[_-]?chart/i.test(name)) {
      continue;
    }
    for (const im of alb?.images || []) {
      push(
        im.imageURL || im.secureSrc || im.src || im.imageUrl,
        (im.annotation || []).join(" ")
      );
    }
  }

  if (urls.length >= 2 && isLastSlotLikelyCert(urls[urls.length - 1])) {
    urls.pop();
  }
  return urls.slice(0, 12);
}

function parseMyxPdp(html) {
  const m = String(html || "").match(
    /<script>\s*window\.__myx\s*=\s*(\{[\s\S]*?\})\s*;?\s*<\/script>/i
  );
  if (!m) return null;
  try {
    const data = JSON.parse(m[1]);
    return data.pdpData || null;
  } catch {
    return null;
  }
}

function parseLdProduct(html) {
  const blocks = String(html || "").match(
    /<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi
  );
  if (!blocks) return null;
  for (const block of blocks) {
    const raw = block.replace(/^[\s\S]*?>/, "").replace(/<\/script>$/i, "");
    try {
      const data = JSON.parse(raw);
      if (data && data["@type"] === "Product") return data;
    } catch {
      /* next */
    }
  }
  return null;
}

function mapMyntraProduct(pdp, skuInput, sourceUrl, options = {}) {
  const brandHint = options.brandHint || "Watch";
  const compact = compactSku(skuInput);
  const attrs = pdp.articleAttributes || {};
  const name = String(pdp.name || "").trim();
  const officialSku =
    (name.match(/\b([A-Z]{1,3}\d{3,6}[-\s]?\d{0,3}[A-Z0-9]?)\b/i) || [])[1] ||
    compact;
  const descriptors = Array.isArray(pdp.descriptors) ? pdp.descriptors : [];
  const descBits = descriptors
    .map((d) => stripTags(d.description || d.title || ""))
    .filter(Boolean);
  const description = descBits.join("\n") || name;
  const images = extractImagesFromPdp(pdp);
  const priceObj = pdp.price || {};
  const priceAmount =
    priceObj.discounted != null
      ? Number(priceObj.discounted)
      : priceObj.mrp != null
        ? Number(priceObj.mrp)
        : pdp.mrp != null
          ? Number(pdp.mrp)
          : null;
  const mrpAmount = priceObj.mrp != null ? Number(priceObj.mrp) : null;
  const gender =
    normalizeGender(pdp.analytics?.gender || attrs.Gender || "") ||
    (/women|ladies/i.test(name) ? "Women" : "Men");
  const landing = pdp.landingPageUrl
    ? normalizeMyntraUrl(pdp.landingPageUrl)
    : sourceUrl;

  const { product, mapped: fieldMapped, unmapped: fieldUnmapped } =
    normalizeProductFields({
      status: "ok",
      brand: brandHint || pdp.brand?.name || "Watch",
      sku: compact || compactSku(officialSku),
      officialSku: String(officialSku).toUpperCase().replace(/\s+/g, "-"),
      title: name || `${brandHint} ${officialSku}`,
      description,
      caseMaterial:
        normalizeCaseMaterial(attrs["Case Material"] || attrs["Dial Material"] || "") ||
        "",
      caseShape: normalizeCaseShape(attrs["Dial Shape"] || "") || "",
      caseSize: normalizeCaseSize(
        attrs["Dial Size in mm"] || attrs["Case Thickness in mm"] || ""
      ),
      dialColor: normalizeDialColor(attrs["Dial Colour"] || attrs["Dial Color"] || ""),
      waterResistance: normalizeWaterResistance(
        attrs["Water Resistance"] || attrs["Water Resistant"] || ""
      ),
      movement: normalizeMovement(attrs.Movement || attrs["Power Source"] || ""),
      strapMaterial: normalizeStrapMaterial(attrs["Strap Material"] || ""),
      strapColor: normalizeStrapColor(attrs["Strap Colour"] || attrs["Strap Color"] || ""),
      gender,
      warrantyPeriod: attrs.Warranty || "",
      category: /chronograph|multi/i.test(`${name} ${attrs.Features || ""}`)
        ? "Chronograph"
        : "Analog",
      price: null,
      oldPrice: null,
      priceSource:
        priceAmount != null && Number.isFinite(priceAmount)
          ? {
              amount: priceAmount,
              mrp: mrpAmount,
              currency: "INR",
              label: `₹${Number(priceAmount).toLocaleString("en-IN")}`,
            }
          : null,
      images,
      sourceUrl: landing || sourceUrl,
      source: SOURCE_ID,
      scrapedAt: new Date().toISOString(),
      rawAttributes: { ...attrs, myntraId: pdp.id || "" },
      extras: {
        myntraId: pdp.id || "",
        resolveVia: options.resolveVia || "",
      },
    });

  product.fieldMapped = fieldMapped;
  product.fieldUnmapped = fieldUnmapped;
  product.warnings = product.warnings || [];
  if (!product.images?.length) product.warnings.push("no_images");
  if (!product.description || product.description.length < 40) {
    product.warnings.push("description_short_or_missing");
  }
  return product;
}

function fixtureHtmlPathForSku(fixtureDir, sku) {
  if (!fixtureDir) return null;
  const compact = compactSku(sku);
  for (const name of [
    `myntra-${compact}.html`,
    `myntra-${compact.toLowerCase()}.html`,
    `${compact}.myntra.html`,
  ]) {
    const candidate = path.join(fixtureDir, name);
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

async function resolveMyntraUrlBySku(sku, options = {}) {
  const compact = compactSku(sku);
  const ref = resolveRefUrl(compact, options);
  if (ref) return { url: normalizeMyntraUrl(ref), via: "ref_url" };

  const aliases = [
    options.model,
    options.officialSku,
    ...(options.styleCandidates || []),
  ]
    .filter(Boolean)
    .map(compactSku);
  for (const a of [...new Set(aliases)]) {
    const r = REF_URLS[a] || resolveRefUrl(a, options);
    if (r) return { url: normalizeMyntraUrl(r), via: "ref_alias" };
  }

  if (options.resolveBySku === false) return null;

  // Search is unreliable for hyphenated SKUs; try a few query forms then give up.
  const queries = [
    ...new Set(
      [
        sku,
        compact,
        ...(options.styleCandidates || []),
      ]
        .filter(Boolean)
        .map((q) => String(q).trim())
    ),
  ];
  for (const q of queries.slice(0, 4)) {
    const searchUrl = `${MYNTRA_ORIGIN}/${encodeURIComponent(q)}?rawQuery=${encodeURIComponent(q)}`;
    try {
      const res = await fetchText(searchUrl, {
        timeoutMs: options.timeoutMs || 25000,
        headers: { Accept: "text/html" },
      });
      if (!res.ok || !res.text) continue;
      const lands = [
        ...String(res.text).matchAll(
          /"landingPageUrl"\s*:\s*"((?:\\.|[^"\\])*)"/g
        ),
      ].map((m) => m[1].replace(/\\u002F/g, "/").replace(/\\\//g, "/"));
      const hit = lands.find((u) =>
        compactSku(u).includes(compact)
      );
      if (hit) {
        return { url: normalizeMyntraUrl(hit), via: "search" };
      }
    } catch {
      /* next */
    }
    await sleep(options.delayMs || 120);
  }
  return null;
}

async function enrichFromMyntra(sku, options = {}) {
  const compact = compactSku(sku);
  const brandHint = options.brandHint || "Watch";

  const fixturePath = options.preferFixture
    ? fixtureHtmlPathForSku(options.fixtureDir, sku)
    : null;
  if (fixturePath) {
    const html = fs.readFileSync(fixturePath, "utf8");
    const pdp = parseMyxPdp(html);
    if (pdp) {
      return mapMyntraProduct(pdp, sku, resolveRefUrl(compact, options), {
        ...options,
        brandHint,
        resolveVia: "fixture",
      });
    }
  }

  let resolved = null;
  if (options.myntraUrl) {
    resolved = {
      url: normalizeMyntraUrl(options.myntraUrl),
      via: "forced_url",
    };
  } else if (options.resolveBySku !== false) {
    resolved = await resolveMyntraUrlBySku(sku, options);
  }

  if (!resolved?.url) {
    return {
      status: "not_found",
      sku: compact,
      brand: brandHint,
      source: SOURCE_ID,
      reason: "myntra: no PDP URL (pass myntraUrl or add REF)",
      sourceUrl: null,
      scrapedAt: new Date().toISOString(),
    };
  }

  const page = await fetchText(resolved.url, {
    timeoutMs: options.timeoutMs || 30000,
    headers: { Accept: "text/html" },
  });
  if (!page.ok || !page.text) {
    return {
      status: "fetch_failed",
      sku: compact,
      brand: brandHint,
      source: SOURCE_ID,
      reason: `myntra: HTTP ${page.status || 0}`,
      sourceUrl: resolved.url,
      scrapedAt: new Date().toISOString(),
    };
  }

  const pdp = parseMyxPdp(page.text);
  if (!pdp || !pdp.name) {
    const ld = parseLdProduct(page.text);
    if (!ld) {
      return {
        status: "not_found",
        sku: compact,
        brand: brandHint,
        source: SOURCE_ID,
        reason: "myntra: no pdpData on page",
        sourceUrl: resolved.url,
        scrapedAt: new Date().toISOString(),
      };
    }
    // Minimal map from ld+json when __myx missing
    const images = []
      .concat(ld.image || [])
      .flat()
      .map(rewriteAssetUrl)
      .filter((u) => u && /myntassets\.com/i.test(u) && !isRetailerBrandingUrl(u));
    const priceAmount = ld.offers?.price != null ? Number(ld.offers.price) : null;
    const { product } = normalizeProductFields({
      status: "ok",
      brand: brandHint,
      sku: compact,
      officialSku: compact,
      title: ld.name || compact,
      description: stripTags(ld.description || ""),
      images: images.slice(0, 12),
      priceSource:
        priceAmount != null && Number.isFinite(priceAmount)
          ? {
              amount: priceAmount,
              currency: ld.offers?.priceCurrency || "INR",
              label: `₹${Number(priceAmount).toLocaleString("en-IN")}`,
            }
          : null,
      sourceUrl: resolved.url,
      source: SOURCE_ID,
      scrapedAt: new Date().toISOString(),
      extras: { resolveVia: `${resolved.via || "live"}_ldjson` },
    });
    return product;
  }

  const hay = `${pdp.name || ""} ${pdp.landingPageUrl || ""}`
    .toUpperCase()
    .replace(/[.\-_\s]/g, "");
  if (compact && !hay.includes(compact)) {
    return {
      status: "not_found",
      sku: compact,
      brand: brandHint,
      source: SOURCE_ID,
      reason: `myntra: SKU mismatch (wanted ${compact}, page ${pdp.name})`,
      sourceUrl: resolved.url,
      scrapedAt: new Date().toISOString(),
    };
  }

  return mapMyntraProduct(pdp, sku, page.url || resolved.url, {
    ...options,
    brandHint,
    resolveVia: resolved.via || "live",
  });
}

module.exports = {
  SOURCE_ID,
  MYNTRA_ORIGIN,
  REF_URLS,
  compactSku,
  normalizeMyntraUrl,
  resolveMyntraUrlBySku,
  enrichFromMyntra,
};
