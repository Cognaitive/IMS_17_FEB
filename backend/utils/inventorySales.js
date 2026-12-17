const { DAY_MS, istDateKey, istMidnight } = require("./istDates");

// Drops larger than this are still sales when they are real stock corrections.
// The dashboard can call them out. Price-sized edits are not in this bucket.
const LARGE_DROP_UNITS = 20;

// Rupee prices in this catalog are hundreds or thousands. On-hand stock is a
// small count (observed max 15). A new inventory at or under LARGE_DROP_UNITS
// is a stock count.
const MIN_PRICE_RUPEES = 100;
const PRICE_THOUSANDS = 1000;

const finiteNumber = (value) => {
  if (value === null || value === undefined || value === "") return null;
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? n : null;
};

const roundMoney = (n) => Math.round((Number(n) || 0) * 100) / 100;

const roundUnits = (n) => Math.round((Number(n) || 0) * 1000) / 1000;

// True when two rupee figures are the same price (exact, ₹1, or within 2%).
function pricesNear(a, b) {
  if (a === null || b === null) return false;
  const diff = Math.abs(a - b);
  const scale = Math.max(Math.abs(a), Math.abs(b));
  return diff <= 1 || (scale > 0 && diff / scale <= 0.02);
}

function knownPrices(drop, product) {
  return [drop.logPrice, finiteNumber(product?.price), finiteNumber(product?.oldPrice)].filter(
    (p) => p !== null && p >= MIN_PRICE_RUPEES
  );
}

/**
 * Price typed into inventory, then edited. Not a sale.
 *
 * Staff sometimes save a rupee price in the inventory field. The activity log
 * then shows that price corrected to a real stock count (usually 0–2) or to
 * another price. Those rows are excluded from units and value.
 *
 * Count it when the old figure is thousands (>= 1000) and the new value is a
 * small stock count (<= 20), including a typo of the price that does not match
 * exactly; or the old figure is thousands and the new value matches the product
 * price, oldPrice, or the price on the log; or the old figure itself matches
 * that price (even under 1000) and lands on a small stock count with more than
 * 20 units moved.
 *
 * 1-unit USN and checkout drops stay, including a 1-unit drop off a price-sized
 * number. Modest corrections whose old figure is a small stock count stay too.
 */
function isPriceEnteredAsInventory(drop, product) {
  if (!drop) return false;
  const { oldInv, newInv, units } = drop;
  const prices = knownPrices(drop, product);
  const newIsStock = newInv >= 0 && newInv <= LARGE_DROP_UNITS;
  const oldIsThousands = oldInv >= PRICE_THOUSANDS;
  const newMatchesPrice =
    units > LARGE_DROP_UNITS &&
    prices.some((p) => p >= PRICE_THOUSANDS && pricesNear(newInv, p));
  const oldMatchesPrice = prices.some((p) => pricesNear(oldInv, p));

  if (oldIsThousands && (newIsStock || newMatchesPrice)) return true;
  if (oldMatchesPrice && newIsStock && units > LARGE_DROP_UNITS) return true;
  return false;
}

/**
 * Units removed from Product.inventory on one activity-log row.
 * Prefers changes.inventory.{old,new}. Falls back to store-checkout
 * metadata.previousInventory / newInventory when changes are absent.
 * Blocked writes and non-decreases return null.
 */
function inventoryDecreaseFromLog(log) {
  if (!log || log.metadata?.blocked === true) return null;

  const change = log.changes?.inventory;
  const changeOld = finiteNumber(change?.old);
  const changeNew = finiteNumber(change?.new);
  const hasChange = changeOld !== null && changeNew !== null;
  const oldInv = hasChange ? changeOld : finiteNumber(log.metadata?.previousInventory);
  const newInv = hasChange ? changeNew : finiteNumber(log.metadata?.newInventory);
  if (oldInv === null || newInv === null) return null;

  const units = oldInv - newInv;
  if (!(units > 0)) return null;

  const logPrice =
    finiteNumber(log.metadata?.price) ??
    finiteNumber(log.changes?.price?.new) ??
    finiteNumber(log.changes?.price?.old);

  return {
    units,
    oldInv,
    newInv,
    logPrice,
    productId: log.productId || null,
    sku: log.sku || "",
    brand: log.brand || "",
    createdAt: log.createdAt ? new Date(log.createdAt) : null,
  };
}

function parseDayKey(key) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(key || ""));
  if (!m) return null;
  return { y: Number(m[1]), m: Number(m[2]) - 1, d: Number(m[3]) };
}

function eachIstDay(fromKey, toKey) {
  const start = parseDayKey(fromKey);
  const end = parseDayKey(toKey);
  if (!start || !end) return [];
  const keys = [];
  let cursor = istMidnight(start.y, start.m, start.d).getTime();
  const endMs = istMidnight(end.y, end.m, end.d).getTime();
  if (cursor > endMs) return [];
  while (cursor <= endMs && keys.length < 8000) {
    keys.push(istDateKey(new Date(cursor)));
    cursor += DAY_MS;
  }
  return keys;
}

function productRecord(productById, drop) {
  if (!drop.productId || !productById) return null;
  const raw = productById.get(String(drop.productId));
  if (raw == null) return null;
  if (typeof raw === "number" || typeof raw === "string") return { price: finiteNumber(raw) };
  return raw;
}

function summarizeInventoryDecreases({ docs, priceById, productById, firstLogAt, now = new Date() }) {
  const todayKey = istDateKey(now);
  const firstKey = firstLogAt ? istDateKey(new Date(firstLogAt)) : todayKey;
  const products = productById || priceById || new Map();

  const byDay = new Map();
  let totalUnits = 0;
  let totalValue = 0;
  let unitsWithoutPrice = 0;
  let events = 0;
  let largeEvents = 0;
  let largeUnits = 0;
  let earliestDecreaseDay = null;
  const priceEntered = [];
  let priceEnteredUnits = 0;

  for (const doc of docs || []) {
    const drop = inventoryDecreaseFromLog(doc);
    if (!drop || !drop.createdAt || Number.isNaN(drop.createdAt.getTime())) continue;

    const day = istDateKey(drop.createdAt);
    const product = productRecord(products, drop);
    const unitPrice = drop.logPrice !== null ? drop.logPrice : finiteNumber(product?.price);

    if (isPriceEnteredAsInventory(drop, product)) {
      priceEnteredUnits += drop.units;
      priceEntered.push({
        date: day,
        sku: drop.sku || product?.sku || "",
        brand: drop.brand || product?.brand || "",
        oldInventory: roundUnits(drop.oldInv),
        newValue: roundUnits(drop.newInv),
      });
      continue;
    }

    const valued = unitPrice !== null;
    const value = valued ? roundMoney(drop.units * unitPrice) : 0;
    const large = drop.units > LARGE_DROP_UNITS;

    const bucket = byDay.get(day) || {
      date: day,
      units: 0,
      value: 0,
      events: 0,
      unitsWithoutPrice: 0,
      largeUnits: 0,
      largeEvents: 0,
    };
    bucket.units += drop.units;
    bucket.events += 1;
    if (valued) bucket.value = roundMoney(bucket.value + value);
    else {
      bucket.unitsWithoutPrice += drop.units;
      unitsWithoutPrice += drop.units;
    }
    if (large) {
      bucket.largeUnits += drop.units;
      bucket.largeEvents += 1;
      largeUnits += drop.units;
      largeEvents += 1;
    }
    byDay.set(day, bucket);

    totalUnits += drop.units;
    if (valued) totalValue = roundMoney(totalValue + value);
    events += 1;
    if (!earliestDecreaseDay || day < earliestDecreaseDay) earliestDecreaseDay = day;
  }

  priceEntered.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : a.sku.localeCompare(b.sku)));

  const days = eachIstDay(firstKey, todayKey).map((date) => {
    const row = byDay.get(date);
    if (!row) {
      return {
        date,
        units: 0,
        value: 0,
        events: 0,
        unitsWithoutPrice: 0,
        largeUnits: 0,
        largeEvents: 0,
      };
    }
    return {
      ...row,
      units: roundUnits(row.units),
      value: roundMoney(row.value),
      unitsWithoutPrice: roundUnits(row.unitsWithoutPrice),
      largeUnits: roundUnits(row.largeUnits),
    };
  });

  const daysWithSales = days.filter((d) => d.units > 0).length;
  const calendarDays = days.length;

  return {
    definition:
      "A sale is a recorded decrease in product inventory on a calendar day (IST). Blocked writes are excluded, and so are edits that replace a rupee price typed into inventory. Not matched to Busy.",
    largeDropUnits: LARGE_DROP_UNITS,
    history: {
      firstLogAt: firstLogAt || null,
      firstDay: firstKey,
      lastDay: todayKey,
      calendarDays,
      daysWithSales,
      earliestDecreaseDay,
      note: firstLogAt
        ? `Activity log runs ${firstKey} through ${todayKey} IST (${calendarDays} days). Sales are recorded on ${daysWithSales} of those days.`
        : "No activity log rows yet.",
    },
    totals: {
      units: roundUnits(totalUnits),
      value: roundMoney(totalValue),
      events,
      unitsWithoutPrice: roundUnits(unitsWithoutPrice),
      largeEvents,
      largeUnits: roundUnits(largeUnits),
    },
    priceEnteredAsInventory: {
      events: priceEntered.length,
      units: roundUnits(priceEnteredUnits),
      rows: priceEntered,
    },
    days,
  };
}

module.exports = {
  LARGE_DROP_UNITS,
  MIN_PRICE_RUPEES,
  PRICE_THOUSANDS,
  finiteNumber,
  pricesNear,
  isPriceEnteredAsInventory,
  inventoryDecreaseFromLog,
  eachIstDay,
  summarizeInventoryDecreases,
};
