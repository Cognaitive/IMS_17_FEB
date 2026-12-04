const { Product } = require("../models/Product");
const UsnSale = require("../models/UsnSale");
const {
  USN_MANDATORY,
  isUsnBrand,
  normalizeUsnList,
} = require("../utils/usn");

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
  restoreOrderSoldUsns,
};
