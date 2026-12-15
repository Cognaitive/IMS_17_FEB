#!/usr/bin/env node
"use strict";

/**
 * Reconcile sold USNs for Longines / Rado / Tissot from stock Excel sheets.
 *
 * Sheets have no sold column. Classification vs IMS inventory:
 *   - inventory <= 0 → all current availableUsns for that SKU are sold
 *   - sheet serial count > inventory → excess sheet serials are sold
 *     (keep non-sheet / invoice USNs first, then newest sheet serials =
 *      last N in sheet order; sell the rest)
 *
 * Writes UsnSale rows (source: stock_sheet_reconcile) and removes sold
 * serials from Product.availableUsns. Idempotent on product+usn.
 * Sets acquiredAt = stock snapshot date (2026-11-30) and upserts UsnAcquisition.
 *
 *   node scripts/enrichment/import-sold-usns-from-stock.js --dry-run
 *   node scripts/enrichment/import-sold-usns-from-stock.js
 *
 * Reads MONGODB_URI from backend/.env (never prints it).
 */

const path = require("path");
const fs = require("fs");
const { createRequire } = require("module");

const ROOT = path.join(__dirname, "../..");
const BACKEND_ROOT = path.join(ROOT, "backend");
const OUTPUT_DIR = path.join(__dirname, "output", "usn-sold-import");
const backendRequire = createRequire(path.join(BACKEND_ROOT, "package.json"));

backendRequire("dotenv").config({ path: path.join(BACKEND_ROOT, ".env") });

const mongoose = backendRequire("mongoose");
const XLSX = backendRequire("xlsx");
const { Product } = backendRequire("./models/Product");
const UsnSale = backendRequire("./models/UsnSale");
const { normalizeUsnList, isUsnBrand } = backendRequire("./utils/usn");
const { recordUsnAcquisitions } = backendRequire("./services/usnService");

const dryRun = process.argv.includes("--dry-run");
const SOURCE = "stock_sheet_reconcile";
const EXCEL_ACQUIRED_AT = new Date("2026-11-30T00:00:00.000+05:30");
const ACQ_SOURCE = "stock_excel";

const DEFAULT_FILES = [
  {
    brand: "Tissot",
    path: "/Users/cognaitive/Downloads/New Tissot Stock.xlsx",
  },
  {
    brand: "Rado",
    path: "/Users/cognaitive/Downloads/NEW RADO STOCK OCT 2026.xlsx",
  },
  {
    brand: "Longines",
    path: "/Users/cognaitive/Downloads/New Longines Stock AUG 2026.xlsx",
  },
];

function normSku(s) {
  return String(s || "")
    .trim()
    .toUpperCase()
    .replace(/[\s\-_\/.]/g, "");
}

function cellSerial(v) {
  if (v == null || v === "") return "";
  if (typeof v === "number") {
    if (!Number.isFinite(v)) return "";
    if (Number.isInteger(v) || Math.floor(v) === v) return String(Math.trunc(v));
    return String(v);
  }
  return String(v).trim();
}

function headerKey(name) {
  return String(name || "")
    .trim()
    .replace(/\.$/, "")
    .toUpperCase();
}

function pickField(row, ...wanted) {
  const keys = Object.keys(row);
  for (const w of wanted) {
    const target = headerKey(w);
    const k = keys.find((x) => headerKey(x) === target);
    if (k !== undefined) return row[k];
  }
  return null;
}

function readWorkbook(filePath) {
  const wb = XLSX.readFile(filePath);
  const sheet = wb.Sheets[wb.SheetNames[0]];
  const rows = XLSX.utils.sheet_to_json(sheet, { defval: null, raw: true });
  const out = [];
  let emptySerial = 0;

  for (const r of rows) {
    const skuRaw = pickField(r, "MODEL NO", "MODEL NO.", "SKU", "REF");
    const serial = cellSerial(
      pickField(r, "SERIAL NO", "SERIAL NO.", "USN", "SERIAL")
    );
    const brandRaw = pickField(r, "BRAND", "BRAND.");

    if ((skuRaw == null || String(skuRaw).trim() === "") && !serial) continue;
    if (!serial) {
      emptySerial++;
      continue;
    }
    if (skuRaw == null || String(skuRaw).trim() === "") continue;

    out.push({
      brandRaw: brandRaw != null ? String(brandRaw).trim() : "",
      skuRaw: String(skuRaw).trim(),
      serial,
    });
  }

  return { rows: out, emptySerial, sheetName: wb.SheetNames[0] };
}

function aggregateBySku(rows) {
  /** @type {Map<string, { skuRaw: string, serials: string[] }>} */
  const bySku = new Map();
  let sheetDupes = 0;

  for (const r of rows) {
    if (!r.skuRaw || !r.serial) continue;
    const key = normSku(r.skuRaw);
    if (!bySku.has(key)) {
      bySku.set(key, { skuRaw: r.skuRaw, serials: [] });
    }
    const entry = bySku.get(key);
    const exists = entry.serials.some(
      (s) => s.toLowerCase() === r.serial.toLowerCase()
    );
    if (exists) sheetDupes++;
    else entry.serials.push(r.serial);
  }

  return { bySku, sheetDupes };
}

/**
 * Split available USNs into keep (count === inventory) vs sold.
 * Prefer keeping non-sheet (e.g. invoice) serials, then last sheet-order serials.
 */
function classifySold({ available, sheetSerials, inventory }) {
  const inv = Math.max(0, Number(inventory) || 0);
  const avail = normalizeUsnList(available || []);
  const sheet = normalizeUsnList(sheetSerials || []);
  const sheetKeys = new Set(sheet.map((s) => s.toLowerCase()));

  const nonSheet = avail.filter((u) => !sheetKeys.has(u.toLowerCase()));
  const sheetInAvailOrdered = [];
  for (const s of sheet) {
    const hit = avail.find((a) => a.toLowerCase() === s.toLowerCase());
    if (hit) sheetInAvailOrdered.push(hit);
  }
  // available serials that somehow aren't in sheet list and weren't caught — already in nonSheet
  // Also include avail sheet serials that lost sheet order? sheetInAvailOrdered covers sheet∩avail.

  const keep = [];
  const keepKeys = new Set();

  for (const u of nonSheet) {
    if (keep.length >= inv) break;
    keep.push(u);
    keepKeys.add(u.toLowerCase());
  }

  // Fill remaining slots from end of sheet order (newest / still-in-stock)
  for (let i = sheetInAvailOrdered.length - 1; i >= 0; i--) {
    if (keep.length >= inv) break;
    const u = sheetInAvailOrdered[i];
    if (keepKeys.has(u.toLowerCase())) continue;
    keep.push(u);
    keepKeys.add(u.toLowerCase());
  }

  // Preserve a stable keep order: nonSheet first, then sheet order among kept sheet serials
  const keepFinal = [];
  for (const u of nonSheet) {
    if (keepKeys.has(u.toLowerCase())) keepFinal.push(u);
  }
  for (const u of sheetInAvailOrdered) {
    if (keepKeys.has(u.toLowerCase()) && !keepFinal.some((x) => x.toLowerCase() === u.toLowerCase())) {
      keepFinal.push(u);
    }
  }

  const sold = avail.filter((u) => !keepKeys.has(u.toLowerCase()));

  // Also: sheet serials not currently in available (already removed) — do not invent sales
  // unless inventory is 0 and they were never available? Skip — only move what's in available.

  const needsReconcile = sold.length > 0 || avail.length > inv;
  return {
    inventory: inv,
    keep: normalizeUsnList(keepFinal),
    sold: normalizeUsnList(sold),
    needsReconcile,
    reason:
      inv <= 0
        ? "inventory_zero"
        : sheet.length > inv
          ? "sheet_exceeds_inventory"
          : avail.length > inv
            ? "available_exceeds_inventory"
            : "ok",
  };
}

async function existingSoldKeys(productId) {
  const rows = await UsnSale.find({
    product: productId,
    voided: { $ne: true },
  })
    .select("usn")
    .lean();
  return new Set(rows.map((r) => String(r.usn || "").toLowerCase()).filter(Boolean));
}

async function processBrand(fileSpec) {
  const { brand, path: filePath } = fileSpec;
  if (!fs.existsSync(filePath)) {
    throw new Error(`File not found: ${filePath}`);
  }

  const { rows, emptySerial, sheetName } = readWorkbook(filePath);
  const { bySku, sheetDupes } = aggregateBySku(rows);

  const products = await Product.find({ brand: new RegExp(`^${brand}$`, "i") })
    .select("sku inventory availableUsns brand")
    .lean();

  /** @type {Map<string, object[]>} */
  const prodByNorm = new Map();
  for (const p of products) {
    const k = normSku(p.sku);
    if (!prodByNorm.has(k)) prodByNorm.set(k, []);
    prodByNorm.get(k).push(p);
  }

  const unmatched = [];
  const skippedOk = [];
  const updates = [];
  let matchedSkus = 0;
  let soldAdded = 0;
  let alreadyPresent = 0;
  let skippedNoSold = 0;
  let productsUpdated = 0;
  let removedFromAvailable = 0;

  for (const [k, entry] of bySku) {
    const prods = prodByNorm.get(k) || [];
    if (!prods.length) {
      unmatched.push({
        sku: entry.skuRaw,
        serialCount: entry.serials.length,
      });
      continue;
    }
    if (prods.length > 1) {
      prods.sort((a, b) => {
        const ae =
          String(a.sku).trim().toUpperCase() === entry.skuRaw.toUpperCase()
            ? 0
            : 1;
        const be =
          String(b.sku).trim().toUpperCase() === entry.skuRaw.toUpperCase()
            ? 0
            : 1;
        return ae - be;
      });
    }

    matchedSkus++;
    const p = prods[0];
    if (!isUsnBrand(p.brand)) {
      unmatched.push({
        sku: entry.skuRaw,
        serialCount: entry.serials.length,
        reason: `product brand "${p.brand}" is not a USN brand`,
      });
      continue;
    }

    const inv = Number(p.inventory) || 0;
    const available = normalizeUsnList(p.availableUsns || []);
    const sheetCount = entry.serials.length;

    // Only reconcile SKUs that look sold/mismatched per stock sheet intent
    if (!(inv <= 0 || sheetCount > inv || available.length > inv)) {
      skippedNoSold++;
      skippedOk.push({ sku: p.sku, inventory: inv, available: available.length, sheet: sheetCount });
      continue;
    }

    const classified = classifySold({
      available,
      sheetSerials: entry.serials,
      inventory: inv,
    });

    if (classified.sold.length === 0 && available.length === classified.keep.length) {
      skippedNoSold++;
      continue;
    }

    const already = await existingSoldKeys(p._id);
    const toInsert = [];
    for (const usn of classified.sold) {
      if (already.has(usn.toLowerCase())) {
        alreadyPresent++;
      } else {
        toInsert.push(usn);
        already.add(usn.toLowerCase());
      }
    }

    const nextAvailable = classified.keep;
    const removed = available.filter(
      (u) => !nextAvailable.some((k) => k.toLowerCase() === u.toLowerCase())
    );

    updates.push({
      productId: String(p._id),
      sku: p.sku,
      inventory: inv,
      sheetSerials: sheetCount,
      beforeAvailable: available.length,
      afterAvailable: nextAvailable.length,
      sold: classified.sold,
      soldNew: toInsert,
      soldAlreadyInUsnSale: classified.sold.filter((u) =>
        !toInsert.some((t) => t.toLowerCase() === u.toLowerCase())
      ),
      removedFromAvailable: removed,
      reason: classified.reason,
    });

    if (!dryRun) {
      if (removed.length > 0 || available.length !== nextAvailable.length) {
        await Product.updateOne(
          { _id: p._id },
          { $set: { availableUsns: nextAvailable } }
        );
        productsUpdated++;
        removedFromAvailable += removed.length;
      }
      if (toInsert.length) {
        const soldAt = new Date();
        await UsnSale.insertMany(
          toInsert.map((usn) => ({
            product: p._id,
            brand: p.brand || brand,
            sku: p.sku || "",
            usn,
            order: null,
            orderNumber: "",
            source: SOURCE,
            acquiredAt: EXCEL_ACQUIRED_AT,
            soldAt,
            soldBy: null,
            soldByName: "stock_sheet_reconcile",
            soldByEmail: "",
            voided: false,
          }))
        );
        await recordUsnAcquisitions({
          product: p,
          usns: toInsert,
          acquiredAt: EXCEL_ACQUIRED_AT,
          source: ACQ_SOURCE,
          note: "stock_sheet_reconcile sold",
        });
        soldAdded += toInsert.length;
      }
    } else {
      soldAdded += toInsert.length;
      removedFromAvailable += removed.length;
      if (removed.length > 0 || toInsert.length > 0) productsUpdated++;
    }
  }

  return {
    brand,
    file: filePath,
    sheetName,
    rowsRead: rows.length,
    emptySerialSkipped: emptySerial,
    uniqueSkusInSheet: bySku.size,
    sheetDuplicateSerialsSkipped: sheetDupes,
    dbProductsForBrand: products.length,
    matchedSkus,
    unmatchedSkus: unmatched.length,
    unmatched,
    skippedNoSold,
    soldAdded: dryRun ? soldAdded : soldAdded,
    alreadyPresent,
    removedFromAvailable,
    productsUpdated,
    updates,
  };
}

async function main() {
  if (!process.env.MONGODB_URI) {
    console.error("MONGODB_URI missing in backend/.env");
    process.exit(1);
  }

  fs.mkdirSync(OUTPUT_DIR, { recursive: true });

  await mongoose.connect(process.env.MONGODB_URI);
  console.log("mongo_host", mongoose.connection.host);
  console.log("mongo_db", mongoose.connection.name);
  console.log("mode", dryRun ? "DRY-RUN" : "APPLY");
  console.log("source", SOURCE);

  const brandReports = [];
  for (const fileSpec of DEFAULT_FILES) {
    const report = await processBrand(fileSpec);
    brandReports.push(report);
    console.log(`\n=== ${report.brand} ===`);
    console.log(
      JSON.stringify(
        {
          matchedSkus: report.matchedSkus,
          unmatchedSkus: report.unmatchedSkus,
          unmatched: report.unmatched.map((u) => u.sku),
          skippedNoSold: report.skippedNoSold,
          soldAdded: report.soldAdded,
          alreadyPresent: report.alreadyPresent,
          removedFromAvailable: report.removedFromAvailable,
          productsUpdated: report.productsUpdated,
          updates: report.updates.map((u) => ({
            sku: u.sku,
            inv: u.inventory,
            reason: u.reason,
            sold: u.sold,
            soldNew: u.soldNew,
            afterAvailable: u.afterAvailable,
          })),
        },
        null,
        2
      )
    );
  }

  const summary = {
    at: new Date().toISOString(),
    dryRun,
    source: SOURCE,
    brands: brandReports.map((r) => ({
      brand: r.brand,
      matchedSkus: r.matchedSkus,
      unmatchedSkus: r.unmatchedSkus,
      unmatchedSkuList: r.unmatched.map((u) => u.sku),
      skippedNoSold: r.skippedNoSold,
      soldAdded: r.soldAdded,
      alreadyPresent: r.alreadyPresent,
      removedFromAvailable: r.removedFromAvailable,
      productsUpdated: r.productsUpdated,
      updateSkus: r.updates.map((u) => u.sku),
    })),
    totals: {
      soldAdded: brandReports.reduce((n, r) => n + r.soldAdded, 0),
      alreadyPresent: brandReports.reduce((n, r) => n + r.alreadyPresent, 0),
      removedFromAvailable: brandReports.reduce(
        (n, r) => n + r.removedFromAvailable,
        0
      ),
      productsUpdated: brandReports.reduce((n, r) => n + r.productsUpdated, 0),
      unmatchedSkus: brandReports.reduce((n, r) => n + r.unmatchedSkus, 0),
    },
  };

  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const outPath = path.join(
    OUTPUT_DIR,
    `${dryRun ? "dry-run" : "apply"}-${stamp}.json`
  );
  fs.writeFileSync(
    outPath,
    JSON.stringify({ summary, brandReports }, null, 2)
  );
  console.log("\nreport_written", outPath);
  console.log("totals", summary.totals);

  await mongoose.disconnect();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
