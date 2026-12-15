/**
 * Unique Serial Numbers (USN) for Longines / Rado / Tissot.
 *
 * Playbook: optional while backfilling past stock. When every in-stock piece
 * for these brands has a USN in IMS, flip USN_MANDATORY to true — that is the
 * single switch for create/edit + fulfillment enforcement. Inventory count is
 * expected to match availableUsns.length when USNs are present, but we do not
 * hard-sync inventory ↔ USN count until mandatory mode is on and stock is clean.
 */

// Flip to true once past Longines/Rado/Tissot stock has USNs entered.
const USN_MANDATORY = false;

const USN_BRANDS = new Set(["longines", "rado", "tissot"]);

function normalizeUsnBrand(brand) {
  return String(brand || "")
    .trim()
    .toLowerCase()
    .replace(/\s+watches?$/i, "")
    .trim();
}

function isUsnBrand(brand) {
  return USN_BRANDS.has(normalizeUsnBrand(brand));
}

/** Trim, drop empties, de-dupe case-insensitively (keep first casing). */
function normalizeUsnList(list) {
  if (!Array.isArray(list)) return [];
  const seen = new Set();
  const out = [];
  for (const raw of list) {
    const usn = String(raw || "").trim();
    if (!usn) continue;
    const key = usn.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(usn);
  }
  return out;
}

/**
 * Mutates payload.availableUsns for product create/update.
 * Non-USN brands always clear the field. Optional until USN_MANDATORY.
 */
function sanitizeProductUsns(payload, brand) {
  if (!payload || typeof payload !== "object") return { ok: true };

  if (!isUsnBrand(brand)) {
    if (payload.availableUsns !== undefined) {
      payload.availableUsns = [];
    }
    return { ok: true };
  }

  if (payload.availableUsns !== undefined) {
    payload.availableUsns = normalizeUsnList(payload.availableUsns);
  }

  if (USN_MANDATORY) {
    const inv =
      payload.inventory !== undefined ? Number(payload.inventory) : null;
    const usns = payload.availableUsns;
    if (inv != null && Number.isFinite(inv) && inv > 0) {
      if (!Array.isArray(usns) || usns.length === 0) {
        return {
          ok: false,
          message:
            "USN is required for Longines / Rado / Tissot when inventory > 0",
        };
      }
    }
  }

  return { ok: true };
}

/**
 * Inventory after marking `soldCount` USNs sold.
 * Subtracts one per newly sold USN and never goes below 0.
 * Non-numeric inventory is treated as 0.
 */
function inventoryAfterUsnSales(current, soldCount) {
  const n = Math.max(0, Math.floor(Number(soldCount) || 0));
  const cur = Number(current);
  const safe = Number.isFinite(cur) ? cur : 0;
  if (n === 0) return safe;
  return Math.max(0, safe - n);
}

module.exports = {
  USN_MANDATORY,
  USN_BRANDS,
  isUsnBrand,
  normalizeUsnList,
  sanitizeProductUsns,
  inventoryAfterUsnSales,
};
