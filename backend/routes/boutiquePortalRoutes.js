"use strict";

const express = require("express");
const { protect, imsOnly } = require("../middleware/auth");
const controller = require("../controllers/boutiquePortalController");

const router = express.Router();

router.use(protect, imsOnly);
router.get("/catalog", controller.getCatalog);
router.get("/state", controller.getState);
router.put("/state", controller.saveState);

module.exports = router;
