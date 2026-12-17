const ActivityLog = require("../models/ActivityLog");
const { Product } = require("../models/Product");
const {
  MIN_PRICE_RUPEES,
  inventoryDecreaseFromLog,
  summarizeInventoryDecreases,
} = require("../utils/inventorySales");

// @desc    Daily inventory decreases from the activity log (IST), first log day through today
// @route   GET /api/owner/inventory-sales
// @access  Owner, Admin
exports.getInventorySales = async (req, res) => {
  try {
    const [bounds] = await ActivityLog.aggregate([
      {
        $group: {
          _id: null,
          first: { $min: "$createdAt" },
          last: { $max: "$createdAt" },
          count: { $sum: 1 },
        },
      },
    ]);

    const docs = await ActivityLog.find({
      "metadata.blocked": { $ne: true },
      $or: [
        {
          "changes.inventory.old": { $exists: true },
          "changes.inventory.new": { $exists: true },
        },
        {
          "metadata.previousInventory": { $exists: true },
          "metadata.newInventory": { $exists: true },
        },
      ],
    })
      .select(
        "createdAt productId sku brand changes.inventory changes.price metadata.previousInventory metadata.newInventory metadata.price metadata.blocked"
      )
      .lean();

    const needProduct = new Set();
    for (const doc of docs) {
      const drop = inventoryDecreaseFromLog(doc);
      if (!drop?.productId) continue;
      // Price for valuation when the log has none, and price/oldPrice when the
      // old figure could be a rupee price typed into inventory.
      if (drop.logPrice === null || drop.oldInv >= MIN_PRICE_RUPEES) {
        needProduct.add(String(drop.productId));
      }
    }

    const products = needProduct.size
      ? await Product.find({ _id: { $in: [...needProduct] } })
          .select("price oldPrice sku brand")
          .lean()
      : [];
    const productById = new Map(
      products.map((p) => [
        String(p._id),
        { price: p.price, oldPrice: p.oldPrice, sku: p.sku, brand: p.brand },
      ])
    );

    const summary = summarizeInventoryDecreases({
      docs,
      productById,
      firstLogAt: bounds?.first || null,
      now: new Date(),
    });

    res.json({
      success: true,
      data: {
        ...summary,
        history: {
          ...summary.history,
          lastLogAt: bounds?.last || null,
          logCount: bounds?.count || 0,
        },
      },
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
};
