const ActivityLog = require("../models/ActivityLog");
const { Product } = require("../models/Product");
const { inventoryDecreaseFromLog, summarizeInventoryDecreases } = require("../utils/inventorySales");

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
        "createdAt productId changes.inventory changes.price metadata.previousInventory metadata.newInventory metadata.price metadata.blocked"
      )
      .lean();

    const needPrice = new Set();
    for (const doc of docs) {
      const drop = inventoryDecreaseFromLog(doc);
      if (drop && drop.logPrice === null && drop.productId) needPrice.add(String(drop.productId));
    }

    const products = needPrice.size
      ? await Product.find({ _id: { $in: [...needPrice] } })
          .select("price")
          .lean()
      : [];
    const priceById = new Map(products.map((p) => [String(p._id), p.price]));

    const summary = summarizeInventoryDecreases({
      docs,
      priceById,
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
