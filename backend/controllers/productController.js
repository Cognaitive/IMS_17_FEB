const mongoose = require("mongoose");
const { Product, validateProduct } = require("../models/Product");
const DashboardStats = require("../models/DashboardStats");
const ActivityLog = require("../models/ActivityLog");
const { logActivity } = require("../utils/logActivity");
const { migrateLegacyImages, migrateLegacyImagesInline } = require("../utils/migrateLegacyImages");
const { compareProductChanges } = require("../utils/compareProductChanges");
const {
  isStorefrontEligible,
  hasMinimalStorefrontData,
  getPublishBlockReason,
  storefrontImageMongoCondition,
  storefrontTitleMongoCondition,
} = require("../utils/storeEligibility");
const { gatePublishPriceAnomaly } = require("../utils/publishPriceGate");
const { gateInventoryWrite } = require("../utils/inventoryAnomaly");
const { gateBrandSkuWrite } = require("../utils/brandSkuAnomaly");
const { sanitizeProductUsns, isUsnBrand, normalizeUsnList } = require("../utils/usn");
const { migrateUrlsToDoSpaces, migrateUrlsToDoSpacesInBackground } = require("../utils/doSpacesImageMigrator");
const { isStaff, isStoreAdmin, canAccessBrand, staffWriteError } = require("../utils/staffPermissions");
const { generateProductSlug } = require("../utils/slugify");
const {
  createdAuthorshipFields,
  updatedAuthorshipFields,
} = require("../utils/listingAuthorship");
const UsnSale = require("../models/UsnSale");
const UsnAcquisition = require("../models/UsnAcquisition");
const {
  markManualUsnsSold,
  lookupAcquiredAtMap,
} = require("../services/usnService");
const { enqueueUsnSaleMismatches } = require("./mismatchReportController");

/** Escape a string for use inside a RegExp. */
const escapeRegex = (value) =>
  String(value || "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Owner/admin only may change SKU. Rejects duplicates (case-insensitive).
 * Mutates `updateData` to set slug when SKU actually changes.
 * @returns {{ ok: true } | { ok: false, status: number, message: string }}
 */
const assertSkuChangeAllowed = async (user, currentProduct, updateData) => {
  if (updateData.sku === undefined) return { ok: true };

  const nextSku = String(updateData.sku || "").trim();
  const currentSku = String(currentProduct?.sku || "").trim();
  if (nextSku.toLowerCase() === currentSku.toLowerCase()) {
    // Normalize whitespace/casing without treating as a rename.
    updateData.sku = nextSku || currentSku;
    return { ok: true };
  }

  if (!isStoreAdmin(user)) {
    return {
      ok: false,
      status: 403,
      message: "Only owner/admin can change product SKU",
    };
  }

  if (!nextSku) {
    return { ok: false, status: 400, message: "SKU cannot be empty" };
  }

  updateData.sku = nextSku;

  const conflict = await Product.findOne({
    _id: { $ne: currentProduct._id },
    sku: new RegExp(`^${escapeRegex(nextSku)}$`, "i"),
  })
    .select("_id sku")
    .lean();

  if (conflict) {
    return {
      ok: false,
      status: 400,
      message: `SKU already exists: ${conflict.sku}`,
    };
  }

  const brandForSlug =
    updateData.brand !== undefined ? updateData.brand : currentProduct.brand;
  updateData.slug = generateProductSlug(brandForSlug, nextSku);

  return { ok: true };
};

/** Audit rejected inventory writes without applying them. */
const logBlockedInventoryAttempt = (req, product, gate) => {
  if (!req?.user?.id || !product?._id || !gate?.anomaly) return;
  logActivity({
    actionType: "UPDATE",
    brand: product.brand || "",
    sku: product.sku || "",
    productId: product._id,
    adminId: req.user.id,
    adminName: req.user.name || "Unknown",
    adminEmail: req.user.email || "",
    metadata: {
      blocked: true,
      code: gate.anomaly.code || gate.payload?.code,
      attemptedInventory: gate.anomaly.inventory,
      maxAllowed: gate.anomaly.maxAllowed,
      softMax: gate.anomaly.softMax,
      level: gate.anomaly.level,
      requiresConfirmation: gate.anomaly.level === "soft",
      kind: gate.anomaly.kind,
    },
    changes: {
      inventory: {
        old: product.inventory,
        new: gate.anomaly.inventory,
      },
    },
  });
};

/** Audit rejected brand↔SKU mismatch writes without applying them. */
const logBlockedBrandSkuAttempt = (req, product, gate, attempted = {}) => {
  if (!req?.user?.id || !gate?.anomaly) return;
  const productId = product?._id || attempted.productId;
  if (!productId) return;
  const selectedBrand =
    attempted.brand !== undefined ? attempted.brand : product?.brand || "";
  const sku = attempted.sku !== undefined ? attempted.sku : product?.sku || "";
  logActivity({
    actionType: product?._id ? "UPDATE" : "CREATE",
    brand: selectedBrand || gate.anomaly.selectedBrand || "",
    sku: sku || gate.anomaly.sku || "",
    productId,
    adminId: req.user.id,
    adminName: req.user.name || "Unknown",
    adminEmail: req.user.email || "",
    metadata: {
      blocked: true,
      code: gate.anomaly.code || gate.payload?.code,
      level: gate.anomaly.level,
      requiresConfirmation: true,
      kind: gate.anomaly.kind,
      inferredBrand: gate.anomaly.inferredBrand,
      selectedBrand: gate.anomaly.selectedBrand,
      createAttempt: !product?._id,
    },
    changes: {
      brand: {
        old: product?.brand ?? null,
        new: selectedBrand,
      },
      sku: {
        old: product?.sku ?? null,
        new: sku,
      },
    },
  });
};

// Keep image sequence deterministic and sync first image as primary.
const normalizeImageList = (images) => {
  if (!Array.isArray(images)) return [];
  const seen = new Set();
  return images
    .map((img) => (typeof img === "string" ? img.trim() : ""))
    .filter((img) => {
      if (!img || seen.has(img)) return false;
      seen.add(img);
      return true;
    });
};

const applyImageNormalization = (payload) => {
  if (!payload || typeof payload !== "object") return payload;

  if (Array.isArray(payload.images)) {
    const seen = new Set();
    payload.images = payload.images
      .map((img) => (typeof img === "string" ? img.trim() : ""))
      .filter((img) => {
        if (!img || seen.has(img)) return false;
        seen.add(img);
        return true;
      });
    // Schema has only images[]; first = primary for dashboard IMAGE column
  }

  return payload;
};

// @desc    Get all products with filters and pagination
// @route   GET /api/products
// @access  Private
const getProducts = async (req, res) => {
  try {
    const {
      page = 1,
      limit = 50,
      brand,
      category,
      search,
      sortBy = "createdAt",
      sortOrder = "desc",
      startDate,
      endDate,
      isPublished,
      missingImages,
      missingDescription,
      readyToConfirm,
      inStock,
    } = req.query;

    // Build filter
    const filter = {};

    // New Listings default: hide sold-out (inventory 0) unless client opts out
    const wantInStock =
      inStock === "1" || inStock === "true" || inStock === true;
    if (wantInStock) {
      filter.inventory = { $gt: 0 };
    }
    
    // Scoped Brand whitelisting for all non-admin IMS users (staff/head/…)
    if (isStaff(req.user)) {
      const allowedBrands = req.user.allowedBrands || [];
      if (allowedBrands.length > 0) {
        if (brand) {
          if (!allowedBrands.map(b => b.toLowerCase()).includes(brand.toLowerCase())) {
            filter.brand = "__NOT_AUTHORIZED_BRAND__";
          } else {
            filter.brand = new RegExp(`^${brand}$`, "i");
          }
        } else {
          filter.brand = { $in: allowedBrands.map(b => new RegExp(`^${b}$`, "i")) };
        }
      } else {
        filter.brand = "__NO_ASSIGNED_BRANDS__";
      }
    } else {
      if (brand) {
        filter.brand = new RegExp(`^${brand}$`, "i");
      }
    }
    if (category) {
      filter.category = new RegExp(`^${category}$`, "i");
    }
    if (search) {
      // Optimize search: use text index if available, otherwise regex
      const searchRegex = new RegExp(search, "i");
      filter.$or = [
        { title: searchRegex },
        { brand: searchRegex },
        { sku: searchRegex },
        { category: searchRegex },
        { description: searchRegex },
      ];
    }
    if (startDate || endDate) {
      filter.createdAt = {};
      if (startDate) {
        filter.createdAt.$gte = new Date(startDate);
      }
      if (endDate) {
        const end = new Date(endDate);
        end.setHours(23, 59, 59, 999);
        filter.createdAt.$lte = end;
      }
    }

    const wantPublished =
      isPublished === "true" || isPublished === true
        ? true
        : isPublished === "false" || isPublished === false
          ? false
          : undefined;
    if (wantPublished !== undefined) {
      filter.isPublished = wantPublished;
    }

    // Header counts for New Listings: unpublished scope before incomplete toggles
    // (inherits inventory > 0 when inStock is on so tiles match the list)
    let listingMeta = null;
    if (wantPublished === false) {
      const unpublishedScope = { ...filter };
      const readyScope = {
        ...unpublishedScope,
        title: storefrontTitleMongoCondition(),
        price: { $gt: 0 },
        ...storefrontImageMongoCondition(),
      };
      const [unpublishedTotal, missingImagesCount, readyToConfirmCount] =
        await Promise.all([
          Product.countDocuments(unpublishedScope),
          Product.countDocuments({
            ...unpublishedScope,
            $nor: storefrontImageMongoCondition().$or,
          }),
          Product.countDocuments(readyScope),
        ]);
      listingMeta = {
        unpublishedTotal,
        missingImagesCount,
        readyToConfirmCount,
      };
    }

    const wantMissingImages =
      missingImages === "1" || missingImages === "true" || missingImages === true;
    if (wantMissingImages) {
      filter.$nor = storefrontImageMongoCondition().$or;
    }

    // Thin/empty description (< 40 trimmed chars)
    const wantMissingDescription =
      missingDescription === "1" ||
      missingDescription === "true" ||
      missingDescription === true;
    if (wantMissingDescription) {
      filter.$expr = {
        $lt: [
          {
            $strLenCP: {
              $trim: { input: { $ifNull: ["$description", ""] } },
            },
          },
          40,
        ],
      };
    }

    // Enriched unpublished: title + ≥1 image + price > 0 (ready for Approve & go live)
    const wantReadyToConfirm =
      readyToConfirm === "1" ||
      readyToConfirm === "true" ||
      readyToConfirm === true;
    if (wantReadyToConfirm) {
      filter.title = storefrontTitleMongoCondition();
      filter.price = { $gt: 0 };
      const imageOr = storefrontImageMongoCondition().$or;
      if (filter.$or) {
        // Keep search $or and require an image via $and
        filter.$and = [...(filter.$and || []), { $or: imageOr }];
      } else {
        filter.$or = imageOr;
      }
    }

    // Calculate pagination
    const skip = (parseInt(page) - 1) * parseInt(limit);

    // Build sort object — default New Listings: enriched (title+images) first
    let sortObj = {};
    if (sortBy === "title") {
      sortObj = {
        brand: sortOrder === "asc" ? 1 : -1,
        title: sortOrder === "asc" ? 1 : -1,
      };
    } else if (sortBy === "readyFirst" || (wantPublished === false && sortBy === "createdAt")) {
      // Prefer ready-to-confirm rows above blank Get-details shells
      sortObj = {
        title: -1,
        "images.0": -1,
        createdAt: sortOrder === "asc" ? 1 : -1,
      };
    } else {
      sortObj = { [sortBy]: sortOrder === "asc" ? 1 : -1 };
    }

    // Get products with projection - only fetch fields needed for list view
    // Include legacy fields for migration: imageUrl, image.url
    // This reduces payload size significantly (especially for 10k+ products)
    let projection =
      "title brand sku category inventory price oldPrice images imageUrl image.url createdAt warrantyPeriod waterResistance dialColor strapColor movement gender caseMaterial caseShape strapMaterial isPublished";
    if (wantPublished === false || wantMissingDescription) {
      projection += " description seoTitle seoDescription";
    }
    const products = await Product.find(filter)
      .select(projection)
      .sort(sortObj)
      .collation({ locale: "en", strength: 2 })
      .skip(skip)
      .limit(parseInt(limit))
      .lean();

    // Debug: Log to verify images are included
    if (products.length > 0) {
      console.log('GET /api/products - Sample product images:', products[0].images);
    }

    // Get total count
    const total = await Product.countDocuments(filter);

    // Get stats for all matching products (beyond current page)
    let brandStats = null;
    if (brand || search || category || startDate || endDate) {
      const statsAggregation = await Product.aggregate([
        { $match: filter },
        {
          $group: {
            _id: null,
            totalProducts: { $sum: 1 },
            totalInventory: {
              $sum: { $convert: { input: "$inventory", to: "double", onError: 0, onNull: 0 } },
            },
            totalValue: {
              $sum: {
                $multiply: [
                  { $convert: { input: "$price", to: "double", onError: 0, onNull: 0 } },
                  { $convert: { input: "$inventory", to: "double", onError: 0, onNull: 0 } },
                ],
              },
            },
          },
        },
      ]);
      brandStats = statsAggregation[0] || { totalProducts: 0, totalInventory: 0, totalValue: 0 };
    }

    res.json({
      success: true,
      data: products,
      brandStats,
      listingMeta,
      pagination: {
        page: parseInt(page),
        limit: parseInt(limit),
        total,
        pages: Math.ceil(total / parseInt(limit)),
      },
    });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

// @desc    Get single product
// @route   GET /api/products/:id
// @access  Private
const getProduct = async (req, res) => {
  try {
    // Include legacy fields for migration: imageUrl, image.url
    const product = await Product.findById(req.params.id)
      .select('brand sku category inventory availableUsns price oldPrice images imageUrl image.url description title caseMaterial dialColor waterResistance warrantyPeriod movement gender strapColor caseShape caseSize strapMaterial seoTitle seoDescription seoKeywords seoImage createdAt updatedAt')
      .lean();

    if (!product) {
      return res.status(404).json({ message: "Product not found" });
    }
    if (!canAccessBrand(req.user, product.brand)) {
      return res.status(403).json({ message: "You don't have access to this brand" });
    }

    // Debug: Log to verify images are included
    console.log('GET /api/products/:id - Product images:', product.images);
    res.json({ success: true, data: product });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

// @desc    Create product
// @route   POST /api/products
// @access  Private
// @route   POST /api/products
// @access  Private
const createProduct = async (req, res) => {
  try {
    const { error } = validateProduct(req.body);
    if (error) {
      return res.status(400).json({ message: error.details[0].message });
    }

    const denied = staffWriteError(req.user, null, req.body);
    if (denied) {
      return res.status(403).json({ message: denied });
    }

    // Default behavior: oldPrice = price when product is created.
    // Authorship is always taken from the authenticated actor (not the body).
    const productData = {
      ...req.body,
      user: req.user.id,
      ...createdAuthorshipFields(req.user),
    };
    delete productData.confirmPriceAnomaly;
    delete productData.confirmInventoryAnomaly;
    delete productData.confirmBrandSkuAnomaly;

    applyImageNormalization(productData);

    const usnGate = sanitizeProductUsns(productData, productData.brand);
    if (!usnGate.ok) {
      return res.status(400).json({ success: false, message: usnGate.message });
    }

    const brandSkuGate = gateBrandSkuWrite(productData, productData, req.body || {});
    if (!brandSkuGate.ok) {
      const existingBySku = productData.sku
        ? await Product.findOne({ sku: new RegExp(`^${String(productData.sku).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, "i") })
            .select("_id brand sku")
            .lean()
        : null;
      logBlockedBrandSkuAttempt(
        req,
        existingBySku,
        brandSkuGate,
        {
          brand: productData.brand,
          sku: productData.sku,
          productId: existingBySku?._id || new mongoose.Types.ObjectId(),
        }
      );
      return res.status(brandSkuGate.httpStatus).json(brandSkuGate.payload);
    }

    const inventoryGate = gateInventoryWrite(productData, productData, req.body || {});
    if (!inventoryGate.ok) {
      return res.status(inventoryGate.httpStatus).json(inventoryGate.payload);
    }

    // New products stay unpublished until store admin Approves & publishes.
    // Explicit isPublished in body is honored only for owner/admin, and never
    // when selling price ≤ 0 / title / image are missing.
    if (productData.isPublished === true && isStaff(req.user)) {
      productData.isPublished = false;
    } else if (productData.isPublished === undefined) {
      productData.isPublished = false;
    } else if (productData.isPublished === true) {
      const blockReason = getPublishBlockReason(productData);
      if (blockReason) {
        return res.status(400).json({ success: false, message: blockReason });
      }
      const priceGate = gatePublishPriceAnomaly(productData, req.body || {});
      if (!priceGate.ok) {
        return res.status(priceGate.httpStatus).json(priceGate.payload);
      }
    }

    // If oldPrice not provided, set it to price
    if (productData.oldPrice === undefined || productData.oldPrice === null || productData.oldPrice === 0) {
      productData.oldPrice = productData.price || 0;
    }

    const skuKey = String(productData.sku || "").trim();
    if (skuKey) {
      const existingSku = await Product.findOne({
        sku: new RegExp(`^${escapeRegex(skuKey)}$`, "i"),
      })
        .select("_id sku")
        .lean();
      if (existingSku) {
        return res.status(400).json({
          message: `SKU ${existingSku.sku} already exists`,
          productId: existingSku._id,
          sku: existingSku.sku,
        });
      }
    }

    const product = await Product.create(productData);

    // Trigger background DO Spaces migration for any external/local image URLs
    if (productData.images && Array.isArray(productData.images) && productData.images.length > 0) {
      migrateUrlsToDoSpacesInBackground(product._id, productData.images);
    }

    // Clear brands cache when new product is created
    clearBrandsCache();

    // Trigger background stats update
    updateDashboardStatsInBackground();

    // Log activity (non-blocking)
    console.log('Activity log triggered: CREATE', product.sku || 'N/A')
    logActivity({
      actionType: 'CREATE',
      brand: product.brand || '',
      sku: product.sku || '',
      productId: product._id,
      adminId: req.user.id,
      adminName: req.user.name || 'Unknown',
      adminEmail: req.user.email || '',
    });

    res.status(201).json({ success: true, data: product });
  } catch (error) {
    if (error.code === 11000 && (error.keyPattern?.sku || /index:\s*sku_/i.test(error.message || ""))) {
      const sku = error.keyValue?.sku || String(req.body?.sku || "").trim();
      const existing = sku
        ? await Product.findOne({
            sku: new RegExp(`^${escapeRegex(sku)}$`, "i"),
          })
            .select("_id sku")
            .lean()
        : null;
      const label = existing?.sku || sku;
      return res.status(400).json({
        message: label ? `SKU ${label} already exists` : "SKU already exists",
        ...(existing?._id ? { productId: existing._id, sku: label } : {}),
      });
    }
    res.status(500).json({ message: error.message });
  }
};

// @desc    Update product (full update)
// @route   PUT /api/products/:id
// @access  Private
const updateProduct = async (req, res) => {
  try {
    const { error } = validateProduct(req.body);
    if (error) {
      return res.status(400).json({ message: error.details[0].message });
    }

    // Fetch existing product to get previous price
    const currentProduct = await Product.findById(req.params.id);
    if (!currentProduct) {
      return res.status(404).json({ message: "Product not found" });
    }

    const denied = staffWriteError(req.user, currentProduct, req.body);
    if (denied) {
      return res.status(403).json({ message: denied });
    }

    const previousPrice = currentProduct.price || 0;
    const updateData = { ...req.body, ...updatedAuthorshipFields(req.user) };
    // Authorship is server-owned — never accept client overrides for who entered.
    delete updateData.createdBy;
    delete updateData.createdByName;
    delete updateData.createdByEmail;
    delete updateData.user;

    applyImageNormalization(updateData);

    // Handle oldPrice logic based on checkbox and price change
    if (updateData.price !== undefined) {
      const priceChanged = updateData.price !== previousPrice;

      if (updateData.samePriceChecked === true) {
        // If checkbox checked: oldPrice = new price
        updateData.oldPrice = updateData.price;
      } else if (priceChanged) {
        // If checkbox not checked and price changed: oldPrice = previous price
        updateData.oldPrice = previousPrice;
      }
    }

    // Remove samePriceChecked from updateData (it's not a database field)
    delete updateData.samePriceChecked;
    delete updateData.confirmPriceAnomaly;
    delete updateData.confirmInventoryAnomaly;
    delete updateData.confirmBrandSkuAnomaly;

    const skuGate = await assertSkuChangeAllowed(req.user, currentProduct, updateData);
    if (!skuGate.ok) {
      return res.status(skuGate.status).json({ message: skuGate.message });
    }

    const mergedForBrandSku = { ...currentProduct.toObject(), ...updateData };
    const brandSkuGate = gateBrandSkuWrite(updateData, mergedForBrandSku, req.body || {});
    if (!brandSkuGate.ok) {
      logBlockedBrandSkuAttempt(req, currentProduct, brandSkuGate, {
        brand: mergedForBrandSku.brand,
        sku: mergedForBrandSku.sku,
      });
      return res.status(brandSkuGate.httpStatus).json(brandSkuGate.payload);
    }

    if (updateData.inventory !== undefined) {
      const mergedForInventory = { ...currentProduct.toObject(), ...updateData };
      const inventoryGate = gateInventoryWrite(updateData, mergedForInventory, req.body || {});
      if (!inventoryGate.ok) {
        logBlockedInventoryAttempt(req, currentProduct, inventoryGate);
        return res.status(inventoryGate.httpStatus).json(inventoryGate.payload);
      }
    }

    const brandForUsn = updateData.brand !== undefined ? updateData.brand : currentProduct.brand;
    const usnGate = sanitizeProductUsns(updateData, brandForUsn);
    if (!usnGate.ok) {
      return res.status(400).json({ success: false, message: usnGate.message });
    }

    const mergedForStore = { ...currentProduct.toObject(), ...updateData };
    // Never auto-promote to live — owner/admin must Approve & publish.
    // Demote when product no longer meets title+image+price eligibility.
    // Explicit isPublished:true with missing price/title/image → clear 400.
    if (updateData.isPublished === true) {
      const blockReason = getPublishBlockReason(mergedForStore);
      if (blockReason) {
        return res.status(400).json({ success: false, message: blockReason });
      }
      const priceGate = gatePublishPriceAnomaly(mergedForStore, req.body || {});
      if (!priceGate.ok) {
        return res.status(priceGate.httpStatus).json(priceGate.payload);
      }
    } else if (!hasMinimalStorefrontData(mergedForStore)) {
      updateData.isPublished = false;
    } else if (updateData.isPublished === undefined) {
      delete updateData.isPublished;
    }

    // Track changes before updating
    const changes = compareProductChanges(currentProduct, updateData);

    const product = await Product.findByIdAndUpdate(
      req.params.id,
      updateData,
      {
        new: true,
        runValidators: true,
      }
    );

    if (!product) {
      return res.status(404).json({ message: "Product not found" });
    }

    // Trigger background DO Spaces migration for any external/local image URLs
    if (updateData.images && Array.isArray(updateData.images) && updateData.images.length > 0) {
      migrateUrlsToDoSpacesInBackground(product._id, updateData.images);
    }

    // Clear brands cache if brand was updated
    if (req.body.brand !== undefined) {
      clearBrandsCache();
    }

    // Trigger background stats update
    updateDashboardStatsInBackground();

    // Log activity (non-blocking) with changes
    console.log('Activity log triggered: UPDATE', product.sku || 'N/A')
    logActivity({
      actionType: 'UPDATE',
      brand: product.brand || '',
      sku: product.sku || '',
      productId: product._id,
      adminId: req.user.id,
      adminName: req.user.name || 'Unknown',
      adminEmail: req.user.email || '',
      changes: changes,
    });

    res.json({ success: true, data: product });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

// @desc    Partially update product (optimized for minimal payload)
// @route   PATCH /api/products/:id
// @access  Private
const patchProduct = async (req, res) => {
  const requestId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  try {
    const { id } = req.params;
    const updates = req.body;

    if (Array.isArray(updates.images)) {
      console.log(`[${requestId}] PATCH req.body.images (incoming):`, updates.images.length, updates.images);
    }

    // Validate only provided fields
    if (Object.keys(updates).length === 0) {
      return res.status(400).json({ message: "No fields to update" });
    }

    // Fetch existing product to get previous price and calculate changes
    const currentProduct = await Product.findById(id);
    if (!currentProduct) {
      return res.status(404).json({ message: "Product not found" });
    }

    const denied = staffWriteError(req.user, currentProduct, updates);
    if (denied) {
      return res.status(403).json({ message: denied });
    }

    const previousPrice = currentProduct.price || 0;

    // Build update object with $set for partial updates
    const updateObj = {};
    const allowedFields = [
      "brand",
      "title",
      "sku",
      "category",
      "inventory",
      "availableUsns",
      "price",
      "oldPrice",
      "description",
      "images",
      "samePriceChecked",
      // Product Details (flat fields)
      "caseMaterial",
      "dialColor",
      "waterResistance",
      "warrantyPeriod",
      "movement",
      "gender",
      "strapColor",
      "caseShape",
      "caseSize",
      "strapMaterial",
      "seoTitle",
      "seoDescription",
      "seoKeywords",
      "seoImage",
    ];

    for (const key of Object.keys(updates)) {
      if (!allowedFields.includes(key)) continue;
      updateObj[key] = updates[key];
    }
    applyImageNormalization(updateObj);

    const skuGate = await assertSkuChangeAllowed(req.user, currentProduct, updateObj);
    if (!skuGate.ok) {
      return res.status(skuGate.status).json({ message: skuGate.message });
    }

    const brandForUsn =
      updateObj.brand !== undefined ? updateObj.brand : currentProduct.brand;
    const usnGate = sanitizeProductUsns(updateObj, brandForUsn);
    if (!usnGate.ok) {
      return res.status(400).json({ success: false, message: usnGate.message });
    }

    // Handle oldPrice logic based on checkbox and price change
    if (updates.price !== undefined) {
      const priceChanged = updates.price !== previousPrice;

      if (updates.samePriceChecked === true) {
        // If checkbox checked: oldPrice = new price
        updateObj.oldPrice = updates.price;
      } else if (priceChanged) {
        // If checkbox not checked and price changed: oldPrice = previous price
        updateObj.oldPrice = previousPrice;
      }
    }

    if (Object.keys(updateObj).length === 0) {
      return res.status(400).json({ message: "No valid fields to update" });
    }

    // Remove samePriceChecked from updateObj (it's not a database field)
    delete updateObj.samePriceChecked;
    delete updateObj.confirmInventoryAnomaly;
    delete updateObj.confirmBrandSkuAnomaly;
    Object.assign(updateObj, updatedAuthorshipFields(req.user));

    // Create a temporary product object with updates to compare changes & publish status
    const updatedProductData = { ...currentProduct.toObject(), ...updateObj };

    const brandSkuGate = gateBrandSkuWrite(updateObj, updatedProductData, {
      confirmBrandSkuAnomaly:
        updates.confirmBrandSkuAnomaly ?? req.body?.confirmBrandSkuAnomaly,
    });
    if (!brandSkuGate.ok) {
      logBlockedBrandSkuAttempt(req, currentProduct, brandSkuGate, {
        brand: updatedProductData.brand,
        sku: updatedProductData.sku,
      });
      return res.status(brandSkuGate.httpStatus).json(brandSkuGate.payload);
    }

    if (updateObj.inventory !== undefined) {
      const inventoryGate = gateInventoryWrite(updateObj, updatedProductData, {
        confirmInventoryAnomaly:
          updates.confirmInventoryAnomaly ?? req.body?.confirmInventoryAnomaly,
      });
      if (!inventoryGate.ok) {
        logBlockedInventoryAttempt(req, currentProduct, inventoryGate);
        return res.status(inventoryGate.httpStatus).json(inventoryGate.payload);
      }
    }

    // Never auto-promote to live — owner/admin must Approve & publish.
    if (updateObj.isPublished === true) {
      const blockReason = getPublishBlockReason(updatedProductData);
      if (blockReason) {
        return res.status(400).json({ success: false, message: blockReason });
      }
      const priceGate = gatePublishPriceAnomaly(updatedProductData, {
        confirmPriceAnomaly:
          updates.confirmPriceAnomaly ?? req.body?.confirmPriceAnomaly,
      });
      if (!priceGate.ok) {
        return res.status(priceGate.httpStatus).json(priceGate.payload);
      }
    } else if (!hasMinimalStorefrontData(updatedProductData)) {
      updateObj.isPublished = false;
    }

    // Track changes before updating
    const changes = compareProductChanges(currentProduct, updatedProductData);

    // Single atomic database update
    const product = await Product.findByIdAndUpdate(
      id,
      { $set: updateObj },
      { new: true, runValidators: true }
    ).lean();

    if (!product) {
      return res.status(404).json({ message: "Product not found" });
    }

    // Trigger background DO Spaces migration for any external/local image URLs
    if (updateObj.images && Array.isArray(updateObj.images) && updateObj.images.length > 0) {
      migrateUrlsToDoSpacesInBackground(id, updateObj.images);
    }

    // Clear brands cache if brand was updated
    if (updates.brand !== undefined) {
      clearBrandsCache();
    }

    // Trigger background stats update
    updateDashboardStatsInBackground();

    console.log(`[${requestId}] PATCH done - saved product.images:`, product?.images);

    // Log activity (non-blocking) with changes
    logActivity({
      actionType: 'UPDATE',
      brand: product.brand || '',
      sku: product.sku || '',
      productId: product._id,
      adminId: req.user.id,
      adminName: req.user.name || 'Unknown',
      adminEmail: req.user.email || '',
      changes: changes,
    });

    // Return full product immediately
    res.json({ success: true, data: product });
  } catch (error) {
    // Handle duplicate SKU error
    if (error.code === 11000) {
      return res.status(400).json({ message: "SKU already exists" });
    }
    res.status(500).json({ message: error.message });
  }
};

// @desc    Bulk partially update products
// @route   PATCH /api/products/bulk/update
// @access  Private
const bulkPatchProducts = async (req, res) => {
  const requestId = `${Date.now()}-bulk-${Math.random().toString(36).slice(2, 8)}`;
  try {
    const { ids, data: updates } = req.body;

    // Automatically migrate any pasted external image URLs to DigitalOcean Spaces in bulk update
    if (updates && updates.images && Array.isArray(updates.images)) {
      updates.images = await migrateUrlsToDoSpaces(updates.images);
    }

    if (!Array.isArray(ids) || ids.length === 0) {
      return res.status(400).json({ message: "No product IDs provided" });
    }
    if (!updates || Object.keys(updates).length === 0) {
      return res.status(400).json({ message: "No fields to update" });
    }

    // Filter allowed fields
    const allowedFields = [
      "brand", "title", "sku", "category", "inventory", "price", "oldPrice", 
      "description", "images", "samePriceChecked", "caseMaterial", "dialColor", 
      "waterResistance", "warrantyPeriod", "movement", "gender", "strapColor", 
      "caseShape", "caseSize", "strapMaterial"
    ];

    const updateObj = {};
    for (const key of Object.keys(updates)) {
      if (!allowedFields.includes(key)) continue;
      updateObj[key] = updates[key];
    }
    applyImageNormalization(updateObj);
    
    if (Object.keys(updateObj).length === 0) {
      return res.status(400).json({ message: "No valid fields to update" });
    }

    const samePriceChecked = updateObj.samePriceChecked;
    delete updateObj.samePriceChecked;

    // Fetch all products to process logic (oldPrice, isPublished, activity logging)
    const products = await Product.find({ _id: { $in: ids } });
    if (products.length === 0) {
      return res.status(404).json({ message: "No matching products found" });
    }

    for (const product of products) {
      const denied = staffWriteError(req.user, product, updateObj);
      if (denied) {
        return res.status(403).json({ message: `${product.sku || product._id}: ${denied}` });
      }
    }

    if (updateObj.sku !== undefined) {
      for (const product of products) {
        const perProduct = { ...updateObj };
        const skuGate = await assertSkuChangeAllowed(req.user, product, perProduct);
        if (!skuGate.ok) {
          return res.status(skuGate.status).json({
            message: `${product.sku || product._id}: ${skuGate.message}`,
          });
        }
        // Bulk same-SKU would conflict uniqueness; assertSkuChangeAllowed already rejects that.
        if (perProduct.slug) updateObj.slug = perProduct.slug;
        if (perProduct.sku !== undefined) updateObj.sku = perProduct.sku;
      }
    }

    if (updateObj.brand !== undefined || updateObj.sku !== undefined) {
      for (const product of products) {
        const merged = { ...product.toObject(), ...updateObj };
        const brandSkuGate = gateBrandSkuWrite(updateObj, merged, updates || {});
        if (!brandSkuGate.ok) {
          logBlockedBrandSkuAttempt(req, product, brandSkuGate, {
            brand: merged.brand,
            sku: merged.sku,
          });
          const payload = brandSkuGate.payload || {};
          return res.status(brandSkuGate.httpStatus).json({
            ...payload,
            message: `${product.sku || product._id}: ${payload.message || brandSkuGate.message}`,
          });
        }
      }
    }

    if (updateObj.inventory !== undefined) {
      for (const product of products) {
        const merged = { ...product.toObject(), ...updateObj };
        const inventoryGate = gateInventoryWrite(updateObj, merged, updates || {});
        if (!inventoryGate.ok) {
          logBlockedInventoryAttempt(req, product, inventoryGate);
          const payload = inventoryGate.payload || {};
          return res.status(inventoryGate.httpStatus).json({
            ...payload,
            message: `${product.sku || product._id}: ${payload.message || inventoryGate.message}`,
          });
        }
      }
    }

    const bulkOps = [];
    const activityLogs = [];
    let brandUpdated = updates.brand !== undefined;

    for (const currentProduct of products) {
      const productUpdateObj = { ...updateObj };
      const previousPrice = currentProduct.price || 0;

      if (productUpdateObj.price !== undefined) {
        const priceChanged = productUpdateObj.price !== previousPrice;
        if (samePriceChecked === true) {
          productUpdateObj.oldPrice = productUpdateObj.price;
        } else if (priceChanged) {
          productUpdateObj.oldPrice = previousPrice;
        }
      }

      // Demote when ineligible; never auto-promote (Approve & publish endpoint)
      Object.assign(productUpdateObj, updatedAuthorshipFields(req.user));
      const updatedProductData = { ...currentProduct.toObject(), ...productUpdateObj };
      const eligible = hasMinimalStorefrontData(updatedProductData);
      if (!eligible) {
        productUpdateObj.isPublished = false;
      }

      // Track changes
      const changes = compareProductChanges(currentProduct, updatedProductData);

      bulkOps.push({
        updateOne: {
          filter: { _id: currentProduct._id },
          update: { $set: productUpdateObj }
        }
      });

      activityLogs.push({
        actionType: 'UPDATE',
        entityType: 'PRODUCT',
        brand: updatedProductData.brand || '',
        sku: updatedProductData.sku || '',
        productId: currentProduct._id,
        adminId: req.user.id,
        adminName: req.user.name || 'Unknown',
        adminEmail: req.user.email || '',
        metadata: { isBulk: true },
        changes: changes
      });
    }

    // Execute bulk DB updates
    if (bulkOps.length > 0) {
      await Product.bulkWrite(bulkOps, { ordered: false });
    }

    // Execute bulk Activity Log insertions
    if (activityLogs.length > 0) {
      // Async so we don't block response
      setImmediate(async () => {
        try {
          await ActivityLog.insertMany(activityLogs, { ordered: false });
        } catch(e) {
           console.error("Bulk ActivityLog insert failed", e);
        }
      });
    }

    if (brandUpdated) clearBrandsCache();
    updateDashboardStatsInBackground();

    res.json({ success: true, message: `${products.length} products updated successfully` });
  } catch (error) {
    if (error.code === 11000) {
      return res.status(400).json({ message: "SKU conflict during bulk update" });
    }
    res.status(500).json({ message: error.message });
  }
};

// @desc    Bulk delete products
// @route   POST /api/products/bulk/delete
// @access  Private
const bulkDeleteProducts = async (req, res) => {
  try {
    const { ids } = req.body;
    if (!Array.isArray(ids) || ids.length === 0) {
      return res.status(400).json({ message: "No product IDs provided" });
    }

    const products = await Product.find({ _id: { $in: ids } });
    if (products.length === 0) {
      return res.status(404).json({ message: "No matching products found" });
    }

    for (const product of products) {
      const denied = staffWriteError(req.user, product);
      if (denied) {
        return res.status(403).json({ message: `${product.sku || product._id}: ${denied}` });
      }
    }

    // Perform deletion
    await Product.deleteMany({ _id: { $in: ids } });

    // Activity Logs
    const activityLogs = products.map(product => ({
      actionType: 'DELETE',
      entityType: 'PRODUCT',
      brand: product.brand || '',
      sku: product.sku || '',
      productId: product._id,
      adminId: req.user.id,
      adminName: req.user.name || 'Unknown',
      adminEmail: req.user.email || '',
      metadata: { isBulk: true },
    }));

    if (activityLogs.length > 0) {
      setImmediate(async () => {
        try {
          await ActivityLog.insertMany(activityLogs, { ordered: false });
        } catch(e) {
          console.error("Bulk ActivityLog insert failed", e);
        }
      });
    }

    clearBrandsCache();
    updateDashboardStatsInBackground();

    res.json({ success: true, message: `${products.length} products deleted successfully` });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};


// @desc    Delete product
// @route   DELETE /api/products/:id
// @access  Private
const deleteProduct = async (req, res) => {
  try {
    const product = await Product.findById(req.params.id);
    if (!product) {
      return res.status(404).json({ message: "Product not found" });
    }

    const denied = staffWriteError(req.user, product);
    if (denied) {
      return res.status(403).json({ message: denied });
    }
    await product.deleteOne();

    // Clear brands cache when product is deleted
    clearBrandsCache();

    // Trigger background stats update
    updateDashboardStatsInBackground();

    // Log activity (non-blocking) - log before product is deleted
    console.log('Activity log triggered: DELETE', product.sku || 'N/A')
    logActivity({
      actionType: 'DELETE',
      brand: product.brand || '',
      sku: product.sku || '',
      productId: product._id,
      adminId: req.user.id,
      adminName: req.user.name || 'Unknown',
      adminEmail: req.user.email || '',
    });

    res.json({ success: true, message: "Product deleted successfully" });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

// Simple in-memory cache for brands (cleared on product create/update/delete)
let brandsCache = null;
let brandsCacheTime = null;
const BRANDS_CACHE_TTL = 5 * 60 * 1000; // 5 minutes

// @desc    Get unique brands
// @route   GET /api/products/brands/list
// @access  Private
const getBrands = async (req, res) => {
  try {
    // Return cached brands if available and not expired
    const now = Date.now();
    if (brandsCache && brandsCacheTime && (now - brandsCacheTime) < BRANDS_CACHE_TTL) {
      return res.json({ success: true, data: brandsCache });
    }

    // Fetch brands from database (using index for faster query).
    // Exclude null/empty — distinct() still returns null when some products lack brand,
    // and callers that sort with localeCompare will crash on null.
    const brands = await Product.distinct("brand", {
      brand: { $type: "string", $nin: ["", null] },
    });
    const sortedBrands = brands
      .filter((b) => typeof b === "string" && b.trim())
      .map((b) => b.trim())
      .sort((a, b) => a.localeCompare(b));

    // Cache the result
    brandsCache = sortedBrands;
    brandsCacheTime = now;

    res.json({ success: true, data: sortedBrands });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

/**
 * @desc    Listing authorship audit — who entered / who last updated each product
 * @route   GET /api/products/listing-audit
 * @access  Private (IMS)
 */
const getListingAudit = async (req, res) => {
  try {
    const {
      page = 1,
      limit = 50,
      brand,
      search,
      staffId,
      staffRole = "any", // entered | updated | any
      sortBy = "updatedAt",
      sortOrder = "desc",
    } = req.query;

    const filter = {};

    if (isStaff(req.user)) {
      const allowedBrands = req.user.allowedBrands || [];
      if (allowedBrands.length > 0) {
        if (brand) {
          if (!allowedBrands.map((b) => b.toLowerCase()).includes(String(brand).toLowerCase())) {
            filter.brand = "__NOT_AUTHORIZED_BRAND__";
          } else {
            filter.brand = new RegExp(`^${brand}$`, "i");
          }
        } else {
          filter.brand = { $in: allowedBrands.map((b) => new RegExp(`^${b}$`, "i")) };
        }
      } else {
        filter.brand = "__NO_ASSIGNED_BRANDS__";
      }
    } else if (brand) {
      filter.brand = new RegExp(`^${brand}$`, "i");
    }

    if (search) {
      const searchRegex = new RegExp(String(search).trim(), "i");
      filter.$or = [
        { brand: searchRegex },
        { sku: searchRegex },
        { title: searchRegex },
        { createdByName: searchRegex },
        { updatedByName: searchRegex },
        { createdByEmail: searchRegex },
        { updatedByEmail: searchRegex },
      ];
    }

    if (staffId && mongoose.Types.ObjectId.isValid(staffId)) {
      const oid = new mongoose.Types.ObjectId(staffId);
      if (staffRole === "entered") {
        filter.createdBy = oid;
      } else if (staffRole === "updated") {
        filter.updatedBy = oid;
      } else {
        filter.$and = [...(filter.$and || []), { $or: [{ createdBy: oid }, { updatedBy: oid }] }];
      }
    }

    const pageNum = Math.max(1, parseInt(page, 10) || 1);
    const limitNum = Math.min(200, Math.max(1, parseInt(limit, 10) || 50));
    const skip = (pageNum - 1) * limitNum;

    const allowedSort = new Set(["updatedAt", "createdAt", "brand", "sku", "createdByName", "updatedByName"]);
    const sortField = allowedSort.has(sortBy) ? sortBy : "updatedAt";
    const sortDir = String(sortOrder).toLowerCase() === "asc" ? 1 : -1;

    const [total, rows] = await Promise.all([
      Product.countDocuments(filter),
      Product.find(filter)
        .select(
          "brand sku title createdAt updatedAt createdBy createdByName createdByEmail updatedBy updatedByName updatedByEmail isPublished images"
        )
        .sort({ [sortField]: sortDir })
        .skip(skip)
        .limit(limitNum)
        .lean(),
    ]);

    // Distinct staff who appear on listings (for filter dropdown)
    const [enteredStaff, updatedStaff] = await Promise.all([
      Product.aggregate([
        { $match: { createdBy: { $ne: null } } },
        {
          $group: {
            _id: "$createdBy",
            name: { $first: "$createdByName" },
            email: { $first: "$createdByEmail" },
          },
        },
        { $sort: { name: 1 } },
      ]),
      Product.aggregate([
        { $match: { updatedBy: { $ne: null } } },
        {
          $group: {
            _id: "$updatedBy",
            name: { $first: "$updatedByName" },
            email: { $first: "$updatedByEmail" },
          },
        },
        { $sort: { name: 1 } },
      ]),
    ]);

    const staffMap = new Map();
    for (const s of [...enteredStaff, ...updatedStaff]) {
      const key = String(s._id);
      if (!staffMap.has(key)) {
        staffMap.set(key, {
          _id: s._id,
          name: s.name || "Unknown",
          email: s.email || "",
        });
      }
    }

    res.json({
      success: true,
      data: rows,
      page: pageNum,
      limit: limitNum,
      total,
      totalPages: Math.ceil(total / limitNum) || 0,
      staff: Array.from(staffMap.values()).sort((a, b) =>
        String(a.name).localeCompare(String(b.name))
      ),
    });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

// Helper function to clear brands cache (call after product create/update/delete)
const clearBrandsCache = () => {
  brandsCache = null;
  brandsCacheTime = null;
};

// Background function to update dashboard stats (non-blocking)
const updateDashboardStatsInBackground = async () => {
  // Run in background without blocking the response
  setImmediate(async () => {
    try {
      const inv = {
        $convert: { input: "$inventory", to: "double", onError: 0, onNull: 0 },
      };
      const prc = {
        $convert: { input: "$price", to: "double", onError: 0, onNull: 0 },
      };

      const stats = await Product.aggregate([
        {
          $group: {
            _id: null,
            totalProducts: { $sum: 1 },
            totalStock: { $sum: inv },
            totalStoreValue: {
              $sum: {
                $multiply: [
                  // Business rule: Σ(price of in-stock products)
                  { $cond: [{ $gt: [inv, 0] }, prc, 0] },
                  1
                ]
              }
            },
            outOfStockCount: {
              $sum: {
                $cond: [
                  { $eq: [inv, 0] },
                  1,
                  0
                ]
              }
            }
          }
        }
      ]);

      const result = stats[0] || {
        totalProducts: 0,
        totalStock: 0,
        totalStoreValue: 0,
        outOfStockCount: 0
      };

      await DashboardStats.updateStats({
        totalProducts: result.totalProducts || 0,
        totalStock: result.totalStock || 0,
        totalStoreValue: Math.round((result.totalStoreValue || 0) * 100) / 100,
        outOfStockCount: result.outOfStockCount || 0,
      });
    } catch (error) {
      console.error("Background stats update failed:", error);
      // Don't throw - this is background operation
    }
  });
};

// @desc    Sold USN history for a product (Longines / Rado / Tissot)
// @route   GET /api/products/:id/usn-sales
// @access  Private (IMS)
const getProductUsnSales = async (req, res) => {
  try {
    const product = await Product.findById(req.params.id).select("brand sku").lean();
    if (!product) {
      return res.status(404).json({ message: "Product not found" });
    }
    if (!canAccessBrand(req.user, product.brand)) {
      return res.status(403).json({ message: "You don't have access to this brand" });
    }

    const includeVoided =
      req.query.includeVoided === "1" || req.query.includeVoided === "true";
    const filter = { product: product._id };
    if (!includeVoided) filter.voided = { $ne: true };

    const sales = await UsnSale.find(filter).sort({ soldAt: -1 }).lean();
    res.json({ success: true, data: sales });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

// @desc    Acquisition dates for available (or all) USNs on a product
// @route   GET /api/products/:id/usn-acquisitions
// @access  Private (IMS)
const getProductUsnAcquisitions = async (req, res) => {
  try {
    const product = await Product.findById(req.params.id)
      .select("brand sku availableUsns")
      .lean();
    if (!product) {
      return res.status(404).json({ message: "Product not found" });
    }
    if (!canAccessBrand(req.user, product.brand)) {
      return res.status(403).json({ message: "You don't have access to this brand" });
    }

    const availableOnly =
      req.query.availableOnly === "1" || req.query.availableOnly === "true";
    const available = normalizeUsnList(product.availableUsns || []);

    if (availableOnly) {
      const map = await lookupAcquiredAtMap(product._id, available);
      const data = available.map((usn) => {
        const hit = map.get(usn.toLowerCase());
        return {
          usn,
          acquiredAt: hit?.acquiredAt || null,
          source: hit?.source || null,
          invoiceNo: hit?.invoiceNo || "",
        };
      });
      return res.json({ success: true, data });
    }

    const rows = await UsnAcquisition.find({ product: product._id })
      .sort({ acquiredAt: -1 })
      .lean();
    res.json({ success: true, data: rows });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

const parseSoldAt = (value) => {
  if (value === undefined || value === null || value === "") return new Date();
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return null;
  return d;
};

const canMarkUsnSold = (user, brand) => {
  if (isStaff(user) && user.canEditProducts === false) {
    return "Your account is view-only";
  }
  if (!canAccessBrand(user, brand)) {
    return "You don't have access to this brand";
  }
  return null;
};

const saleOutcomeMessage = ({
  soldNew = [],
  alreadySold = [],
  queued = [],
  inventory,
}) => {
  const soldCount = soldNew.length;
  const parts = [];
  if (soldCount) {
    const invBit =
      inventory != null && Number.isFinite(Number(inventory))
        ? ` · inventory ${Number(inventory)}`
        : "";
    parts.push(`Marked ${soldCount} sold${invBit}`);
  }
  if (alreadySold.length) {
    parts.push(`${alreadySold.length} already recorded`);
  }
  if (queued.length) {
    if (!soldCount && !alreadySold.length) {
      return "Not sold; queued for approval";
    }
    parts.push(`${queued.length} not sold; queued for approval`);
  }
  return parts.join(" · ");
};

/** Record a Mark USN sold inventory drop. Product edits already log old/new; this path did not. */
const logUsnInventoryDrop = (user, product, result) => {
  const dropped = Number(result?.inventoryDecremented) || 0;
  if (dropped <= 0 || !user?.id || !product?._id) return;
  const next = Number(result.inventory);
  if (!Number.isFinite(next)) return;
  logActivity({
    actionType: "UPDATE",
    brand: product.brand || "",
    sku: product.sku || "",
    productId: product._id,
    adminId: user.id,
    adminName: user.name || "Unknown",
    adminEmail: user.email || "",
    metadata: {
      source: "usn_sale",
      soldUsns: result.soldNew || [],
      price: product.price,
      inventoryDecremented: dropped,
    },
    changes: {
      inventory: { old: next + dropped, new: next },
    },
  });
};

// @desc    Mark USNs sold for a product (walk-in / IMS, no order)
// @route   POST /api/products/:id/usn-sales
// @access  Private (IMS)
const markProductUsnsSold = async (req, res) => {
  try {
    const product = await Product.findById(req.params.id);
    if (!product) {
      return res.status(404).json({ message: "Product not found" });
    }
    const denied = canMarkUsnSold(req.user, product.brand);
    if (denied) {
      return res.status(403).json({ message: denied });
    }
    if (!isUsnBrand(product.brand)) {
      return res.status(400).json({
        message: "USN sales are only for Longines / Rado / Tissot",
      });
    }

    const soldAt = parseSoldAt(req.body?.soldAt);
    if (!soldAt) {
      return res.status(400).json({ message: "Invalid soldAt date" });
    }

    const result = await markManualUsnsSold({
      product,
      requestedUsns: req.body?.usns,
      staff: req.user,
      soldAt,
      source: "ims_sale",
    });
    if (!result.ok) {
      return res.status(400).json({ message: result.message });
    }

    const queued = await enqueueUsnSaleMismatches({
      items: (result.unavailable || []).map((row) => ({
        sku: product.sku || "",
        usn: row.usn,
        reason: row.reason,
        productId: product._id,
        brand: product.brand || "",
        title: product.title || "",
      })),
      staff: req.user,
      note: req.body?.note,
      soldAt,
    });

    logUsnInventoryDrop(req.user, product, result);

    const message = saleOutcomeMessage({
      soldNew: result.soldNew,
      alreadySold: result.alreadySold,
      queued,
      inventory: result.inventory,
    });

    res.json({
      success: true,
      message,
      data: {
        productId: product._id,
        sku: product.sku,
        brand: product.brand,
        soldUsns: result.soldUsns,
        soldNew: result.soldNew,
        alreadySold: result.alreadySold,
        availableUsns: result.availableUsns,
        inventory: result.inventory,
        inventoryDecremented: result.inventoryDecremented,
        queued,
        soldAt: result.soldAt,
      },
    });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

/**
 * Parse bulk lines: "SKU: USN", "SKU,USN", "SKU\tUSN", "SKU USN" (last token = USN).
 */
const parseBulkSkuUsnLines = (raw) => {
  const text = String(raw || "");
  const lines = text.split(/\r?\n/);
  const items = [];
  const errors = [];
  lines.forEach((line, idx) => {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) return;
    let sku = "";
    let usn = "";
    const colon = trimmed.match(/^(.+?)\s*[:=]\s*(.+)$/);
    if (colon) {
      sku = colon[1].trim();
      usn = colon[2].trim();
    } else if (trimmed.includes(",") || trimmed.includes("\t")) {
      const parts = trimmed.split(/[,\t]/).map((p) => p.trim()).filter(Boolean);
      if (parts.length >= 2) {
        sku = parts[0];
        usn = parts.slice(1).join(" ");
      }
    } else {
      const parts = trimmed.split(/\s+/);
      if (parts.length >= 2) {
        usn = parts[parts.length - 1];
        sku = parts.slice(0, -1).join(" ");
      }
    }
    if (!sku || !usn) {
      errors.push({ line: idx + 1, raw: trimmed, message: "Expected SKU: USN" });
      return;
    }
    items.push({ sku, usn, line: idx + 1 });
  });
  return { items, errors };
};

// @desc    Mark USNs sold by SKU (single or bulk paste)
// @route   POST /api/products/usn-sales/mark
// @access  Private (IMS)
const markUsnsSoldBySku = async (req, res) => {
  try {
    let pairs = [];
    const parseErrors = [];

    if (typeof req.body?.bulkText === "string" && req.body.bulkText.trim()) {
      const parsed = parseBulkSkuUsnLines(req.body.bulkText);
      pairs = parsed.items;
      parseErrors.push(...parsed.errors);
    } else if (Array.isArray(req.body?.items) && req.body.items.length) {
      pairs = req.body.items.map((row, idx) => ({
        sku: String(row?.sku || row?.model || "").trim(),
        usn: String(row?.usn || row?.serial || "").trim(),
        line: idx + 1,
      }));
    } else if (req.body?.sku && req.body?.usn) {
      pairs = [
        {
          sku: String(req.body.sku).trim(),
          usn: String(req.body.usn).trim(),
          line: 1,
        },
      ];
    }

    pairs = pairs.filter((p) => p.sku && p.usn);
    if (pairs.length === 0) {
      return res.status(400).json({
        message: "Provide sku+usn, items[], or bulkText lines like SKU: USN",
        parseErrors,
      });
    }

    const soldAt = parseSoldAt(req.body?.soldAt);
    if (!soldAt) {
      return res.status(400).json({ message: "Invalid soldAt date" });
    }

    // Group by SKU so we touch each product once
    /** @type {Map<string, { sku: string, usns: string[], lines: number[] }>} */
    const bySku = new Map();
    for (const p of pairs) {
      const key = p.sku.toLowerCase();
      if (!bySku.has(key)) {
        bySku.set(key, { sku: p.sku, usns: [], lines: [] });
      }
      const g = bySku.get(key);
      g.usns.push(p.usn);
      g.lines.push(p.line);
    }

    const results = [];
    const failures = [...parseErrors];
    const queueItems = [];

    const queueSerials = (serials, fields) => {
      for (const usn of normalizeUsnList(serials)) {
        queueItems.push({ usn, ...fields });
      }
    };

    for (const group of bySku.values()) {
      const product = await Product.findOne({
        sku: new RegExp(`^${escapeRegex(group.sku)}$`, "i"),
      });
      if (!product) {
        queueSerials(group.usns, {
          sku: group.sku,
          reason: "Unknown SKU",
        });
        continue;
      }
      const denied = canMarkUsnSold(req.user, product.brand);
      if (denied) {
        failures.push({ sku: product.sku, usns: group.usns, message: denied });
        continue;
      }
      if (!isUsnBrand(product.brand)) {
        queueSerials(group.usns, {
          sku: product.sku,
          reason: "Not a USN-tracked brand",
          productId: product._id,
          brand: product.brand || "",
          title: product.title || "",
        });
        continue;
      }

      const result = await markManualUsnsSold({
        product,
        requestedUsns: normalizeUsnList(group.usns),
        staff: req.user,
        soldAt,
        source: "ims_sale",
      });
      if (!result.ok) {
        queueSerials(group.usns, {
          sku: product.sku,
          reason: result.message || "USN not available",
          productId: product._id,
          brand: product.brand || "",
          title: product.title || "",
        });
        continue;
      }
      for (const row of result.unavailable || []) {
        queueItems.push({
          sku: product.sku || "",
          usn: row.usn,
          reason: row.reason,
          productId: product._id,
          brand: product.brand || "",
          title: product.title || "",
        });
      }
      logUsnInventoryDrop(req.user, product, result);
      if ((result.soldNew || []).length || (result.alreadySold || []).length) {
        results.push({
          productId: product._id,
          sku: product.sku,
          brand: product.brand,
          soldUsns: result.soldUsns,
          soldNew: result.soldNew,
          alreadySold: result.alreadySold,
          availableUsns: result.availableUsns,
          inventory: result.inventory,
          inventoryDecremented: result.inventoryDecremented,
          soldAt: result.soldAt,
        });
      }
    }

    const queued = await enqueueUsnSaleMismatches({
      items: queueItems,
      staff: req.user,
      note: req.body?.note,
      soldAt,
    });

    const message = saleOutcomeMessage({
      soldNew: results.flatMap((row) => row.soldNew || []),
      alreadySold: results.flatMap((row) => row.alreadySold || []),
      queued,
    });

    const worked = results.length > 0 || queued.length > 0;
    const status = !worked ? 400 : failures.length > 0 ? 207 : 200;
    res.status(status).json({
      success: worked,
      message: message || (worked ? "" : "Nothing marked sold"),
      data: { results, failures, queued, soldAt },
    });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
};

module.exports = {
  getProducts,
  getProduct,
  getListingAudit,
  createProduct,
  updateProduct,
  patchProduct,
  deleteProduct,
  getBrands,
  bulkPatchProducts,
  bulkDeleteProducts,
  getProductUsnSales,
  getProductUsnAcquisitions,
  markProductUsnsSold,
  markUsnsSoldBySku,
  updateDashboardStatsInBackground,
  clearBrandsCache,
};

