/**
 * Inventory anomaly detection for retail watch SKUs.
 *
 * Typical per-SKU stock is often 0–40. Accidental price→inventory pastes
 * (e.g. 20495) must never land in Mongo.
 *
 * Levels:
 *   - soft (51–100) → staff must confirmInventoryAnomaly
 *   - hard (>100 or price-paste / invalid) → always reject
 */

const SOFT_MAX = 50;
const HARD_MAX = 100;

const CODE_CONFIRM = "INVENTORY_ANOMALY_CONFIRM";
const CODE_BLOCK = "INVENTORY_ANOMALY_BLOCK";

function toInventoryNumber(value) {
  if (value == null || value === "") return null;
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  return n;
}

/**
 * @param {number|string|null|undefined} inventory
 * @param {{ price?: number|string|null, oldPrice?: number|string|null, confirmInventoryAnomaly?: boolean }} [context]
 * @returns {null | {
 *   level: 'soft'|'hard',
 *   code: string,
 *   inventory: number,
 *   maxAllowed: number,
 *   kind: 'too_high'|'price_paste'|'negative'|'not_integer',
 *   message: string,
 * }}
 */
function detectInventoryAnomaly(inventory, context = {}) {
  const qty = toInventoryNumber(inventory);
  if (qty == null) return null;

  if (qty < 0) {
    return {
      level: "hard",
      code: CODE_BLOCK,
      inventory: qty,
      maxAllowed: HARD_MAX,
      kind: "negative",
      message: `Inventory ${qty} looks invalid — inventory cannot be negative`,
    };
  }

  if (!Number.isInteger(qty)) {
    return {
      level: "hard",
      code: CODE_BLOCK,
      inventory: qty,
      maxAllowed: HARD_MAX,
      kind: "not_integer",
      message: `Inventory ${qty} looks invalid — must be a whole number`,
    };
  }

  const price = toInventoryNumber(context.price);
  const oldPrice = toInventoryNumber(context.oldPrice);
  const looksLikePricePaste =
    qty >= SOFT_MAX &&
    ((price != null && qty === price) || (oldPrice != null && qty === oldPrice));

  if (looksLikePricePaste) {
    return {
      level: "hard",
      code: CODE_BLOCK,
      inventory: qty,
      maxAllowed: HARD_MAX,
      kind: "price_paste",
      message: `Inventory ${qty} looks invalid — it matches the selling/MRP price (likely pasted into the wrong field). Max allowed is ${HARD_MAX}`,
    };
  }

  if (qty > HARD_MAX) {
    return {
      level: "hard",
      code: CODE_BLOCK,
      inventory: qty,
      maxAllowed: HARD_MAX,
      kind: "too_high",
      message: `Inventory ${qty} looks invalid — max allowed is ${HARD_MAX}`,
    };
  }

  if (qty > SOFT_MAX) {
    return {
      level: "soft",
      code: CODE_CONFIRM,
      inventory: qty,
      maxAllowed: HARD_MAX,
      softMax: SOFT_MAX,
      kind: "too_high",
      message: `Inventory ${qty} is unusually high for a single watch SKU (typical stock is up to ~${SOFT_MAX}). Confirm if this is intentional.`,
    };
  }

  return null;
}

/**
 * @param {object} doc - product-like payload containing inventory (+ optional price/oldPrice)
 * @param {{ confirmInventoryAnomaly?: boolean }} [options]
 * @returns {{ ok: true, anomaly?: object, confirmed?: boolean } | { ok: false, httpStatus: number, anomaly: object, message: string }}
 */
function evaluateInventoryAnomaly(doc, options = {}) {
  if (!doc || doc.inventory === undefined) return { ok: true };

  const anomaly = detectInventoryAnomaly(doc.inventory, {
    price: doc.price,
    oldPrice: doc.oldPrice,
  });
  if (!anomaly) return { ok: true };

  if (anomaly.level === "hard") {
    return {
      ok: false,
      httpStatus: 400,
      anomaly,
      message: anomaly.message,
    };
  }

  if (options.confirmInventoryAnomaly === true) {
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
      requiresConfirmation: result.anomaly.level === "soft",
      maxAllowed: result.anomaly.maxAllowed,
    },
  };
}

/**
 * Gate a write payload. Only runs when inventory is present in the write.
 * @param {object} writeDoc - fields being written (must include inventory if changing it)
 * @param {object} [mergedContext] - current+new for price paste detection
 * @param {object} [body] - request body (confirmInventoryAnomaly)
 */
function gateInventoryWrite(writeDoc, mergedContext = {}, body = {}) {
  if (!writeDoc || writeDoc.inventory === undefined) return { ok: true };

  const doc = {
    inventory: writeDoc.inventory,
    price: mergedContext.price ?? writeDoc.price,
    oldPrice: mergedContext.oldPrice ?? writeDoc.oldPrice,
  };

  const confirm =
    body.confirmInventoryAnomaly === true ||
    body.confirmInventoryAnomaly === "true" ||
    body.confirmInventoryAnomaly === 1 ||
    body.confirmInventoryAnomaly === "1";

  const result = evaluateInventoryAnomaly(doc, { confirmInventoryAnomaly: confirm });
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
  SOFT_MAX,
  HARD_MAX,
  CODE_CONFIRM,
  CODE_BLOCK,
  toInventoryNumber,
  detectInventoryAnomaly,
  evaluateInventoryAnomaly,
  anomalyResponsePayload,
  gateInventoryWrite,
};
