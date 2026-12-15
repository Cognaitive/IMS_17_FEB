const { Product } = require("../models/Product");
const UsnSale = require("../models/UsnSale");
const UsnAcquisition = require("../models/UsnAcquisition");
const {
  USN_MANDATORY,
  isUsnBrand,
  normalizeUsnList,
} = require("../utils/usn");

/** Prefer purchase_invoice over stock_excel when resolving acquiredAt. */
const SOURCE_PRIORITY = {
  purchase_invoice: 40,
  manual: 30,
  busy_sync: 20,
  stock_excel: 10,
  other: 0,
};

function sourceRank(source) {
  return SOURCE_PRIORITY[String(source || "").trim()] ?? 0;
}

/**
 * Upsert acquisition rows for USNs entering stock.
 * Idempotent on product+usn+source. Does not overwrite a higher-priority
 * source's date with a lower-priority one (invoice > excel).
 */
async function recordUsnAcquisitions({
  product,
  usns,
  acquiredAt,
  source = "manual",
  invoiceNo = "",
  note = "",
}) {
  const list = normalizeUsnList(usns);
  if (!product?._id || !list.length) {
    return { upserted: 0, updated: 0, skipped: 0 };
  }
  const when =
    acquiredAt instanceof Date && !Number.isNaN(acquiredAt.getTime())
      ? acquiredAt
      : new Date();
  const src = String(source || "manual").trim() || "manual";
  let upserted = 0;
  let updated = 0;
  let skipped = 0;

  const existingRows = await UsnAcquisition.find({
    product: product._id,
    source: src,
  }).lean();
  const byUsn = new Map(
    existingRows.map((r) => [String(r.usn || "").toLowerCase(), r])
  );

  for (const usn of list) {
    const existing = byUsn.get(usn.toLowerCase());

    if (!existing) {
      try {
        await UsnAcquisition.create({
          product: product._id,
          brand: product.brand || "",
          sku: product.sku || "",
          usn,
          acquiredAt: when,
          source: src,
          invoiceNo: invoiceNo || "",
          note: note || "",
        });
        upserted++;
      } catch (err) {
        if (err && err.code === 11000) {
          skipped++;
        } else {
          throw err;
        }
      }
      continue;
    }

    const sameDay =
      existing.acquiredAt &&
      Math.abs(new Date(existing.acquiredAt).getTime() - when.getTime()) <
        86400000;
    if (
      sameDay &&
      String(existing.invoiceNo || "") === String(invoiceNo || "")
    ) {
      skipped++;
      continue;
    }

    await UsnAcquisition.updateOne(
      { _id: existing._id },
      {
        $set: {
          acquiredAt: when,
          invoiceNo: invoiceNo || existing.invoiceNo || "",
          note: note || existing.note || "",
          brand: product.brand || existing.brand || "",
          sku: product.sku || existing.sku || "",
          usn,
        },
      }
    );
    updated++;
  }

  return { upserted, updated, skipped };
}

/** Best acquiredAt per USN (case-insensitive) for a product. */
async function lookupAcquiredAtMap(productId, usns) {
  const list = normalizeUsnList(usns);
  const map = new Map(); // lower usn → { acquiredAt, source, usn }
  if (!productId || !list.length) return map;

  const lowerWanted = new Set(list.map((u) => u.toLowerCase()));
  const rows = await UsnAcquisition.find({ product: productId }).lean();

  for (const row of rows) {
    const key = String(row.usn || "").toLowerCase();
    if (!key || !lowerWanted.has(key)) continue;
    const prev = map.get(key);
    if (!prev) {
      map.set(key, {
        acquiredAt: row.acquiredAt,
        source: row.source,
        usn: row.usn,
        invoiceNo: row.invoiceNo || "",
      });
      continue;
    }
    const prevRank = sourceRank(prev.source);
    const nextRank = sourceRank(row.source);
    if (
      nextRank > prevRank ||
      (nextRank === prevRank &&
        row.acquiredAt &&
        prev.acquiredAt &&
        row.acquiredAt > prev.acquiredAt)
    ) {
      map.set(key, {
        acquiredAt: row.acquiredAt,
        source: row.source,
        usn: row.usn,
        invoiceNo: row.invoiceNo || "",
      });
    }
  }
  return map;
}

/**
 * Record sold USNs for one order line: remove from product.availableUsns,
 * stamp order item.soldUsns, insert UsnSale rows. Idempotent if item already
 * has the same soldUsns. Soft-required when USN_MANDATORY or when product
 * still has available USNs and staff submitted a selection.
 */
async function applyOrderItemSoldUsns({
  order,
  item,
  itemIndex,
  requestedUsns,
  staff,
  source = "store_order",
}) {
  const productId = item.product?._id || item.product;
  if (!productId) return { ok: true };

  const product = await Product.findById(productId);
  if (!product || !isUsnBrand(product.brand)) return { ok: true };

  const qty = Math.max(1, Number(item.quantity) || 1);
  const already = normalizeUsnList(item.soldUsns);
  if (already.length > 0) {
    return { ok: true, skipped: true, soldUsns: already };
  }

  const available = normalizeUsnList(product.availableUsns);
  let chosen = normalizeUsnList(requestedUsns);

  if (chosen.length === 0) {
    if (USN_MANDATORY && available.length > 0) {
      return {
        ok: false,
        message: `Select ${Math.min(qty, available.length)} USN(s) for ${product.sku || product.brand} (line ${itemIndex + 1})`,
      };
    }
    // Optional: no selection and past stock may lack USNs — leave alone.
    return { ok: true, soldUsns: [] };
  }

  if (chosen.length > qty) {
    return {
      ok: false,
      message: `Too many USNs for line ${itemIndex + 1}: need ${qty}, got ${chosen.length}`,
    };
  }

  if (USN_MANDATORY && chosen.length < qty && available.length >= qty) {
    return {
      ok: false,
      message: `Select ${qty} USN(s) for ${product.sku || product.brand} (line ${itemIndex + 1})`,
    };
  }

  const availableLower = new Map(
    available.map((u) => [u.toLowerCase(), u])
  );
  const missing = chosen.filter((u) => !availableLower.has(u.toLowerCase()));
  if (missing.length > 0) {
    return {
      ok: false,
      message: `USN(s) not available on product: ${missing.join(", ")}`,
    };
  }

  // Prefer stored casing from availableUsns
  chosen = chosen.map((u) => availableLower.get(u.toLowerCase()) || u);

  const acquiredMap = await lookupAcquiredAtMap(product._id, chosen);

  const removeSet = new Set(chosen.map((u) => u.toLowerCase()));
  product.availableUsns = available.filter(
    (u) => !removeSet.has(u.toLowerCase())
  );
  await product.save();

  item.soldUsns = chosen;

  const soldAt = new Date();
  const docs = chosen.map((usn) => ({
    product: product._id,
    brand: product.brand || "",
    sku: product.sku || "",
    usn,
    order: order._id,
    orderNumber: order.orderNumber || "",
    source,
    acquiredAt: acquiredMap.get(usn.toLowerCase())?.acquiredAt || null,
    soldAt,
    soldBy: staff?.id || staff?._id || null,
    soldByName: staff?.name || "",
    soldByEmail: staff?.email || "",
  }));
  if (docs.length) {
    await UsnSale.insertMany(docs);
  }

  return { ok: true, soldUsns: chosen };
}

/**
 * Walk-in / IMS manual sale (no order): remove USNs from product.availableUsns
 * and insert UsnSale rows. Idempotent on product+usn (non-voided).
 */
async function markManualUsnsSold({
  product,
  requestedUsns,
  staff,
  soldAt = new Date(),
  source = "ims_sale",
}) {
  if (!product || !isUsnBrand(product.brand)) {
    return { ok: false, message: "Product brand does not support USN tracking" };
  }

  let chosen = normalizeUsnList(requestedUsns);
  if (chosen.length === 0) {
    return { ok: false, message: "At least one USN is required" };
  }

  const available = normalizeUsnList(product.availableUsns);
  const availableLower = new Map(available.map((u) => [u.toLowerCase(), u]));
  const missing = chosen.filter((u) => !availableLower.has(u.toLowerCase()));
  if (missing.length > 0) {
    return {
      ok: false,
      message: `USN(s) not available on product: ${missing.join(", ")}`,
    };
  }

  chosen = chosen.map((u) => availableLower.get(u.toLowerCase()) || u);

  const existing = await UsnSale.find({
    product: product._id,
    usn: { $in: chosen },
    voided: { $ne: true },
  })
    .select("usn")
    .lean();
  const alreadySet = new Set(
    existing.map((r) => String(r.usn || "").toLowerCase()).filter(Boolean)
  );
  const alreadySold = chosen.filter((u) => alreadySet.has(u.toLowerCase()));
  const toInsert = chosen.filter((u) => !alreadySet.has(u.toLowerCase()));

  const removeSet = new Set(chosen.map((u) => u.toLowerCase()));
  const nextAvailable = available.filter((u) => !removeSet.has(u.toLowerCase()));
  if (nextAvailable.length !== available.length) {
    product.availableUsns = nextAvailable;
    await product.save();
  }

  const when = soldAt instanceof Date && !Number.isNaN(soldAt.getTime())
    ? soldAt
    : new Date();

  const acquiredMap = await lookupAcquiredAtMap(product._id, toInsert);

  if (toInsert.length) {
    await UsnSale.insertMany(
      toInsert.map((usn) => ({
        product: product._id,
        brand: product.brand || "",
        sku: product.sku || "",
        usn,
        order: null,
        orderNumber: "",
        source,
        acquiredAt: acquiredMap.get(usn.toLowerCase())?.acquiredAt || null,
        soldAt: when,
        soldBy: staff?.id || staff?._id || null,
        soldByName: staff?.name || "",
        soldByEmail: staff?.email || "",
        voided: false,
      }))
    );
  }

  return {
    ok: true,
    soldUsns: chosen,
    soldNew: toInsert,
    alreadySold,
    availableUsns: nextAvailable,
    soldAt: when,
  };
}

/** On order cancel: void UsnSale rows and return USNs to product.availableUsns. */
async function restoreOrderSoldUsns(order) {
  if (!order?.items?.length) return;

  for (const item of order.items) {
    const sold = normalizeUsnList(item.soldUsns);
    if (!sold.length) continue;

    const productId = item.product?._id || item.product;
    if (!productId) continue;

    const product = await Product.findById(productId);
    if (product && isUsnBrand(product.brand)) {
      const current = normalizeUsnList(product.availableUsns);
      const have = new Set(current.map((u) => u.toLowerCase()));
      for (const usn of sold) {
        if (!have.has(usn.toLowerCase())) {
          current.push(usn);
          have.add(usn.toLowerCase());
        }
      }
      product.availableUsns = current;
      await product.save();
    }

    await UsnSale.updateMany(
      { order: order._id, usn: { $in: sold }, voided: false },
      { $set: { voided: true, voidedAt: new Date() } }
    );

    item.soldUsns = [];
  }
}

module.exports = {
  applyOrderItemSoldUsns,
  markManualUsnsSold,
  restoreOrderSoldUsns,
  recordUsnAcquisitions,
  lookupAcquiredAtMap,
  SOURCE_PRIORITY,
};
