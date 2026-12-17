const { DAY_MS, istDateKey, istMidnight } = require("./istDates");

// Drops larger than this are still counted. They are usually a bad inventory
// figure being corrected (price typed into stock), so the dashboard calls them out.
const LARGE_DROP_UNITS = 20;

const finiteNumber = (value) => {
  if (value === null || value === undefined || value === "") return null;
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? n : null;
};

const roundMoney = (n) => Math.round((Number(n) || 0) * 100) / 100;

const roundUnits = (n) => Math.round((Number(n) || 0) * 1000) / 1000;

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
    logPrice,
    productId: log.productId || null,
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

function summarizeInventoryDecreases({ docs, priceById, firstLogAt, now = new Date() }) {
  const todayKey = istDateKey(now);
  const firstKey = firstLogAt ? istDateKey(new Date(firstLogAt)) : todayKey;
  const prices = priceById || new Map();

  const byDay = new Map();
  let totalUnits = 0;
  let totalValue = 0;
  let unitsWithoutPrice = 0;
  let events = 0;
  let largeEvents = 0;
  let largeUnits = 0;
  let earliestDecreaseDay = null;

  for (const doc of docs || []) {
    const drop = inventoryDecreaseFromLog(doc);
    if (!drop || !drop.createdAt || Number.isNaN(drop.createdAt.getTime())) continue;

    const day = istDateKey(drop.createdAt);
    const joined = drop.productId ? prices.get(String(drop.productId)) : null;
    const unitPrice = drop.logPrice !== null ? drop.logPrice : finiteNumber(joined);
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
      "A sale is a recorded decrease in product inventory on a calendar day (IST). Blocked inventory writes are excluded. Not matched to Busy.",
    largeDropUnits: LARGE_DROP_UNITS,
    history: {
      firstLogAt: firstLogAt || null,
      firstDay: firstKey,
      lastDay: todayKey,
      calendarDays,
      daysWithSales,
      earliestDecreaseDay,
      note: firstLogAt
        ? `Activity log runs ${firstKey} through ${todayKey} IST (${calendarDays} days). Inventory decreases are recorded on ${daysWithSales} of those days.`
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
    days,
  };
}

module.exports = {
  LARGE_DROP_UNITS,
  finiteNumber,
  inventoryDecreaseFromLog,
  eachIstDay,
  summarizeInventoryDecreases,
};
