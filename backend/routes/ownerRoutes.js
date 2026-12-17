const express = require("express");
const router = express.Router();
const { protect, authorize } = require("../middleware/auth");
const { getInventorySales } = require("../controllers/inventorySalesController");

// Owner and admin. Inventory decreases recorded in the activity log.
router.get("/inventory-sales", protect, authorize("owner", "admin"), getInventorySales);

module.exports = router;
