/**
 * Brand ↔ SKU family anomaly detection.
 *
 * High-confidence prefix heuristics aligned with Busy / enrichment:
 *   TW→Timex; NU/NT/NL/159→Titan; MK→Michael Kors; AX/AR; Fossil FS/ES/ME/BQ;
 *   R/T/L + long digit tails → Rado/Tissot/Longines.
 * Soft-confirm when selected brand conflicts (e.g. TW2Y* filed as Titan).
 */

const CODE_CONFIRM = "BRAND_SKU_ANOMALY_CONFIRM";

const LETTER_BRAND = { r: "Rado", t: "Tissot", l: "Longines" };

const COMPACT_PREFIX_BRAND = {
  mk: "Michael Kors",
  ax: "Armani Exchange",
  ar: "Emporio Armani",
  fs: "Fossil",
  es: "Fossil",
  me: "Fossil",
  bq: "Fossil",
  tw: "Timex",
};

function brandKey(name) {
  return String(name || "")
    .trim()
    .toLowerCase()
    .replace(/\s+watch$/i, "")
    .replace(/\s+/g, " ");
}

function cleanSku(sku) {
  return String(sku || "")
    .trim()
    .replace(/\s+/g, "")
    .replace(/[.\-_]/g, "");
}

/** Busy compact prefixes: MK9251I / AX2458I / TW2Y99000UJ / FS6106I */
function compactPrefixedBrand(text) {
  const raw = String(text || "").trim();
  const m =
    /^(MK|AX|AR|FS|ES|ME|BQ|TW)(?:\s*[-–.]?\s*)([A-Z0-9][\w.]*)\.?$/i.exec(raw);
  if (!m) return null;
  const prefix = m[1].toLowerCase();
  const rest = m[2].replace(/\.$/, "");
  if ((prefix === "ar" || prefix === "ax") && !/^\d/.test(rest)) return null;
  return COMPACT_PREFIX_BRAND[prefix] || null;
}

/** Luxury letter refs: R12166159 / T -1374101104100 / L-45121677 (7+ digits). */
function letterPrefixedBrand(text) {
  const compact = compactPrefixedBrand(text);
  if (compact) return compact;
  const raw = String(text || "").trim();
  const m =
    /^([rtl])(?:\s+[-–.]?\s*|\s*[-–]\s+)([0-9][\w.]*)\.?$/i.exec(raw) ||
    /^([rtl])(\d{7,})\.?$/i.exec(raw);
  if (!m) return null;
  return LETTER_BRAND[m[1].toLowerCase()] || null;
}

/**
 * High-confidence brand inferred from SKU shape alone.
 * @returns {string|null} Canonical brand display name, or null when unknown.
 */
function inferBrandFromSku(sku) {
  const raw = String(sku || "").trim();
  if (!raw) return null;

  const fromBusy = letterPrefixedBrand(raw);
  if (fromBusy) return fromBusy;

  const cleaned = cleanSku(raw);
  if (!cleaned) return null;

  // Timex India / global style codes (TWEG*, TW2Y*, TWEL*, TWFG typo, etc.)
  if (/^TW/i.test(cleaned)) return "Timex";

  // Titan Helios / SFCC style families (NU… watches, NT… edge, NL… / 159… common refs)
  if (/^(NU|NT|NL)\d/i.test(cleaned)) return "Titan";
  if (/^159\d/i.test(cleaned)) return "Titan";

  return null;
}

/**
 * @param {string|null|undefined} brand
 * @param {string|null|undefined} sku
 * @returns {null | {
 *   level: 'soft',
 *   code: string,
 *   sku: string,
 *   selectedBrand: string,
 *   inferredBrand: string,
 *   kind: 'brand_sku_mismatch',
 *   message: string,
 * }}
 */
function detectBrandSkuAnomaly(brand, sku) {
  const selectedBrand = String(brand || "").trim();
  const skuStr = String(sku || "").trim();
  if (!selectedBrand || !skuStr) return null;

  const inferredBrand = inferBrandFromSku(skuStr);
  if (!inferredBrand) return null;

  if (brandKey(selectedBrand) === brandKey(inferredBrand)) return null;

  return {
    level: "soft",
    code: CODE_CONFIRM,
    sku: skuStr,
    selectedBrand,
    inferredBrand,
    kind: "brand_sku_mismatch",
    message: `SKU ${skuStr} looks like ${inferredBrand}, not ${selectedBrand}. Confirm if this is intentional.`,
  };
}

/**
 * @param {{ brand?: string, sku?: string }} doc
 * @param {{ confirmBrandSkuAnomaly?: boolean }} [options]
 */
function evaluateBrandSkuAnomaly(doc, options = {}) {
  if (!doc) return { ok: true };
  const anomaly = detectBrandSkuAnomaly(doc.brand, doc.sku);
  if (!anomaly) return { ok: true };

  if (options.confirmBrandSkuAnomaly === true) {
    return { ok: true, anomaly, confirmed: true };
  }

  return {
    ok: false,
    httpStatus: 409,
    anomaly,
    message: anomaly.message,
  };
}

function anomalyResponsePayload(result) {
  if (!result || result.ok) return null;
  return {
    success: false,
    code: result.anomaly.code,
    message: result.message,
    data: {
      anomaly: result.anomaly,
      requiresConfirmation: true,
    },
  };
}

/**
 * Gate when brand and/or sku are present in the write (or merged context).
 * @param {object} writeDoc - fields being written
 * @param {object} [mergedContext] - current+new for brand/sku resolution
 * @param {object} [body] - request body (confirmBrandSkuAnomaly)
 */
function gateBrandSkuWrite(writeDoc = {}, mergedContext = {}, body = {}) {
  const brandChanging = writeDoc.brand !== undefined;
  const skuChanging = writeDoc.sku !== undefined;
  // Skip when neither brand nor sku is in this write (e.g. inventory-only patch)
  if (!brandChanging && !skuChanging) return { ok: true };

  const brand =
    writeDoc.brand !== undefined ? writeDoc.brand : mergedContext.brand;
  const sku = writeDoc.sku !== undefined ? writeDoc.sku : mergedContext.sku;

  const confirm =
    body.confirmBrandSkuAnomaly === true ||
    body.confirmBrandSkuAnomaly === "true" ||
    body.confirmBrandSkuAnomaly === 1 ||
    body.confirmBrandSkuAnomaly === "1";

  const result = evaluateBrandSkuAnomaly(
    { brand, sku },
    { confirmBrandSkuAnomaly: confirm }
  );
  if (result.ok) return result;
  return {
    ok: false,
    httpStatus: result.httpStatus,
    payload: anomalyResponsePayload(result),
    anomaly: result.anomaly,
    message: result.message,
  };
}

module.exports = {
  CODE_CONFIRM,
  brandKey,
  inferBrandFromSku,
  detectBrandSkuAnomaly,
  evaluateBrandSkuAnomaly,
  anomalyResponsePayload,
  gateBrandSkuWrite,
};
