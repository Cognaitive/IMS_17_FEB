#!/usr/bin/env node
"use strict";

/**
 * Import Unique Serial Numbers (USNs) from stock Excel sheets into
 * Product.availableUsns for Longines / Rado / Tissot.
 *
 * Does NOT invent serials. Skips empty serial cells. Dedupes case-insensitively.
 * Does NOT change inventory quantity (qty vs serial mismatches left for staff).
 * Records UsnAcquisition rows with acquiredAt = stock snapshot date (default 2026-11-30).
 *
 *   node scripts/enrichment/import-stock-usns-from-excel.js --dry-run
 *   node scripts/enrichment/import-stock-usns-from-excel.js
 *
 * Reads MONGODB_URI from backend/.env (never prints it).
 */

const path = require("path");
const fs = require("fs");
const { createRequire } = require("module");

const ROOT = path.join(__dirname, "../..");
const BACKEND_ROOT = path.join(ROOT, "backend");
const OUTPUT_DIR = path.join(__dirname, "output", "usn-stock-import");
const backendRequire = createRequire(path.join(BACKEND_ROOT, "package.json"));

backendRequire("dotenv").config({ path: path.join(BACKEND_ROOT, ".env") });

const mongoose = backendRequire("mongoose");
const XLSX = backendRequire("xlsx");
const { Product } = backendRequire("./models/Product");
const { normalizeUsnList, isUsnBrand } = backendRequire("./utils/usn");
const { recordUsnAcquisitions } = backendRequire("./services/usnService");

const dryRun = process.argv.includes("--dry-run");
/** Stock sheets treated as on-hand as of 30 Nov 2026. */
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
    // Excel often stores numeric USNs as floats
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
  let blankRows = 0;

  for (const r of rows) {
    const skuRaw = pickField(r, "MODEL NO", "MODEL NO.", "SKU", "REF");
    const serial = cellSerial(pickField(r, "SERIAL NO", "SERIAL NO.", "USN", "SERIAL"));
    const brandRaw = pickField(r, "BRAND", "BRAND.");
    const mrp = pickField(r, "MRP", "MRP.");

    if (
      (skuRaw == null || String(skuRaw).trim() === "") &&
      !serial
    ) {
      blankRows++;
      continue;
    }

    if (!serial) {
      emptySerial++;
      if (skuRaw == null || String(skuRaw).trim() === "") continue;
    }

    out.push({
      brandRaw: brandRaw != null ? String(brandRaw).trim() : "",
      skuRaw: skuRaw != null ? String(skuRaw).trim() : "",
      serial,
      mrp,
    });
  }

  return { rows: out, emptySerial, blankRows, sheetName: wb.SheetNames[0] };
}

function aggregateBySku(rows) {
  /** @type {Map<string, { skuRaw: string, serials: string[], sheetDupes: number }>} */
  const bySku = new Map();
  let sheetDupes = 0;

  for (const r of rows) {
    if (!r.skuRaw || !r.serial) continue;
    const key = normSku(r.skuRaw);
    if (!bySku.has(key)) {
      bySku.set(key, { skuRaw: r.skuRaw, serials: [], sheetDupes: 0 });
    }
    const entry = bySku.get(key);
    const exists = entry.serials.some(
      (s) => s.toLowerCase() === r.serial.toLowerCase()
    );
    if (exists) {
      entry.sheetDupes++;
      sheetDupes++;
    } else {
      entry.serials.push(r.serial);
    }
  }

  return { bySku, sheetDupes };
}

async function processBrand(fileSpec) {
  const { brand, path: filePath } = fileSpec;
  if (!fs.existsSync(filePath)) {
    throw new Error(`File not found: ${filePath}`);
  }

  const { rows, emptySerial, blankRows, sheetName } = readWorkbook(filePath);
  const { bySku, sheetDupes } = aggregateBySku(rows);
  const serialsRead = [...bySku.values()].reduce(
    (n, e) => n + e.serials.length,
    0
  );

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
  const mismatches = [];
  const updates = [];
  let matchedSkus = 0;
  let alreadyPresent = 0;
  let wouldAdd = 0;
  let pushed = 0;
  let productsUpdated = 0;

  for (const [k, entry] of bySku) {
    const prods = prodByNorm.get(k) || [];
    if (!prods.length) {
      unmatched.push({
        sku: entry.skuRaw,
        serialCount: entry.serials.length,
        serials: entry.serials,
      });
      continue;
    }
    if (prods.length > 1) {
      // Prefer exact case-insensitive sku match, else first
      prods.sort((a, b) => {
        const ae = String(a.sku).trim().toUpperCase() === entry.skuRaw.toUpperCase() ? 0 : 1;
        const be = String(b.sku).trim().toUpperCase() === entry.skuRaw.toUpperCase() ? 0 : 1;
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

    const existing = normalizeUsnList(p.availableUsns || []);
    const existingKeys = new Set(existing.map((x) => x.toLowerCase()));
    const toAdd = [];
    for (const s of entry.serials) {
      if (existingKeys.has(s.toLowerCase())) {
        alreadyPresent++;
      } else {
        toAdd.push(s);
        existingKeys.add(s.toLowerCase());
      }
    }
    wouldAdd += toAdd.length;

    const merged = normalizeUsnList([...existing, ...toAdd]);
    const inv = Number(p.inventory) || 0;
    if (inv <= 0 || merged.length > inv) {
      mismatches.push({
        sku: p.sku,
        inventory: inv,
        existingUsns: existing.length,
        sheetSerials: entry.serials.length,
        afterUsns: merged.length,
        added: toAdd.length,
      });
    }

    if (toAdd.length === 0) continue;

    updates.push({
      productId: String(p._id),
      sku: p.sku,
      added: toAdd.length,
      afterCount: merged.length,
      inventory: inv,
    });

    if (!dryRun) {
      await Product.updateOne(
        { _id: p._id },
        { $set: { availableUsns: merged } }
      );
      await recordUsnAcquisitions({
        product: p,
        usns: toAdd,
        acquiredAt: EXCEL_ACQUIRED_AT,
        source: ACQ_SOURCE,
        note: `stock sheet ${path.basename(filePath)}`,
      });
      productsUpdated++;
      pushed += toAdd.length;
    }
  }

  return {
    brand,
    file: filePath,
    sheetName,
    rowsRead: rows.length,
    emptySerialSkipped: emptySerial,
    blankRowsSkipped: blankRows,
    uniqueSkusInSheet: bySku.size,
    serialsRead,
    sheetDuplicateSerialsSkipped: sheetDupes,
    dbProductsForBrand: products.length,
    matchedSkus,
    unmatchedSkus: unmatched.length,
    unmatched,
    alreadyPresent,
    wouldAdd,
    pushed: dryRun ? 0 : pushed,
    productsUpdated: dryRun ? 0 : productsUpdated,
    qtyVsSerialMismatches: mismatches.length,
    mismatches,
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
  console.log("mode", dryRun ? "DRY-RUN" : "APPLY");

  const brandReports = [];
  for (const fileSpec of DEFAULT_FILES) {
    const report = await processBrand(fileSpec);
    brandReports.push(report);
    console.log(`\n=== ${report.brand} ===`);
    console.log(
      JSON.stringify(
        {
          rowsRead: report.rowsRead,
          serialsRead: report.serialsRead,
          matchedSkus: report.matchedSkus,
          unmatchedSkus: report.unmatchedSkus,
          wouldAdd: report.wouldAdd,
          pushed: report.pushed,
          alreadyPresent: report.alreadyPresent,
          sheetDupes: report.sheetDuplicateSerialsSkipped,
          qtyMismatches: report.qtyVsSerialMismatches,
          unmatched: report.unmatched.map((u) => u.sku),
        },
        null,
        2
      )
    );
  }

  const summary = {
    at: new Date().toISOString(),
    dryRun,
    brands: brandReports.map((r) => ({
      brand: r.brand,
      rowsRead: r.rowsRead,
      serialsRead: r.serialsRead,
      matchedSkus: r.matchedSkus,
      unmatchedSkus: r.unmatchedSkus,
      unmatchedSkuList: r.unmatched.map((u) => u.sku),
      alreadyPresent: r.alreadyPresent,
      wouldAdd: r.wouldAdd,
      pushed: r.pushed,
      productsUpdated: r.productsUpdated,
      sheetDuplicateSerialsSkipped: r.sheetDuplicateSerialsSkipped,
      qtyVsSerialMismatches: r.qtyVsSerialMismatches,
    })),
    totals: {
      rowsRead: brandReports.reduce((n, r) => n + r.rowsRead, 0),
      serialsRead: brandReports.reduce((n, r) => n + r.serialsRead, 0),
      wouldAdd: brandReports.reduce((n, r) => n + r.wouldAdd, 0),
      pushed: brandReports.reduce((n, r) => n + r.pushed, 0),
      unmatchedSkus: brandReports.reduce((n, r) => n + r.unmatchedSkus, 0),
      alreadyPresent: brandReports.reduce((n, r) => n + r.alreadyPresent, 0),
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
