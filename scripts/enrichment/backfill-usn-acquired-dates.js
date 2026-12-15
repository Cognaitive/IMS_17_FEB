#!/usr/bin/env node
"use strict";

/**
 * Idempotent backfill of UsnAcquisition (+ UsnSale.acquiredAt) from:
 *   - Stock Excel sheets → acquiredAt 2026-11-30 (source: stock_excel)
 *   - Purchase invoice PDFs → bill dates (source: purchase_invoice; wins over excel)
 *
 * Does NOT wipe or remove USNs from Product.availableUsns.
 *
 *   node scripts/enrichment/backfill-usn-acquired-dates.js --dry-run
 *   node scripts/enrichment/backfill-usn-acquired-dates.js
 */

const path = require("path");
const fs = require("fs");
const { spawnSync } = require("child_process");
const { createRequire } = require("module");

const ROOT = path.join(__dirname, "../..");
const BACKEND_ROOT = path.join(ROOT, "backend");
const OUTPUT_DIR = path.join(__dirname, "output", "usn-date-backfill");
const backendRequire = createRequire(path.join(BACKEND_ROOT, "package.json"));

backendRequire("dotenv").config({ path: path.join(BACKEND_ROOT, ".env") });

const mongoose = backendRequire("mongoose");
const XLSX = backendRequire("xlsx");
const { Product } = backendRequire("./models/Product");
const UsnSale = backendRequire("./models/UsnSale");
const UsnAcquisition = backendRequire("./models/UsnAcquisition");
const { normalizeUsnList, isUsnBrand } = backendRequire("./utils/usn");
const { recordUsnAcquisitions } = backendRequire("./services/usnService");

const dryRun = process.argv.includes("--dry-run");

const EXCEL_ACQUIRED_AT = new Date("2026-11-30T00:00:00.000+05:30");

const EXCEL_FILES = [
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

const INVOICE_PDFS = [
  "/Users/cognaitive/Downloads/invoice356492026.pdf", // Longines 05-12-2026
  "/Users/cognaitive/Downloads/invoice356462026.pdf", // Tissot 05-12-2026
  "/Users/cognaitive/Downloads/invoice354792026.pdf", // Rado 04-12-2026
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

function invoiceDateToDate(dateRaw) {
  const m = String(dateRaw || "").match(/^(\d{2})-(\d{2})-(\d{4})$/);
  if (!m) return null;
  const d = new Date(`${m[3]}-${m[2]}-${m[1]}T00:00:00.000+05:30`);
  return Number.isNaN(d.getTime()) ? null : d;
}

function extractPdfText(pdfPath) {
  const py = `
from pypdf import PdfReader
import sys
r = PdfReader(sys.argv[1])
print("\\n".join((p.extract_text() or "") for p in r.pages))
`;
  const res = spawnSync("python3", ["-c", py, pdfPath], {
    encoding: "utf8",
    maxBuffer: 10 * 1024 * 1024,
  });
  if (res.status !== 0) {
    throw new Error(
      `PDF extract failed for ${pdfPath}: ${res.stderr || res.stdout || "unknown"}`
    );
  }
  return res.stdout || "";
}

function detectBrand(text) {
  const m = text.match(
    /\b(Longines|Rado|Tissot)\s*Brand\s*:|\bBrand\s*:\s*(Longines|Rado|Tissot)\b/i
  );
  if (!m) return "";
  return (m[1] || m[2] || "").replace(/^./, (c) => c.toUpperCase());
}

function detectInvoiceMeta(text) {
  const invoiceNo =
    (text.match(/SFU\/\d{7}\/\d{2}/) || [])[0] ||
    (text.match(/Invoice\s*Number\s*:?\s*([A-Z0-9\/\-]+)/i) || [])[1] ||
    "";
  const dateRaw =
    (text.match(/(\d{2}-\d{2}-\d{4})\s*Date\s*:?\s*Invoice/i) || [])[1] ||
    (text.match(/Date\s*:?\s*(\d{2}-\d{2}-\d{4})/i) || [])[1] ||
    "";
  return { invoiceNo, dateRaw };
}

function uniquePreserve(list) {
  const seen = new Set();
  const out = [];
  for (const x of list) {
    const k = String(x).toLowerCase();
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(x);
  }
  return out;
}

/** Reuse Swatch line parser logic (subset of invoice import). */
function parseSwatchPairs(text, brand) {
  const lines = String(text || "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  const refs = [];
  const serialCandidates = [];
  const refTokenRe =
    brand === "Longines"
      ? /\bL\d{7,}\b/gi
      : brand === "Tissot"
        ? /\bT\d{10,}\b/gi
        : brand === "Rado"
          ? /\bR\d{7,}\b/gi
          : /\b(?:L\d{7,}|T\d{10,}|R\d{7,})\b/gi;

  const COPY_NOISE = new Set([
    "ORIGINAL",
    "DUPLICATE",
    "TRIPLICATE",
    "DECLARATION",
    "DESCRIPTION",
    "INCOTERMS",
  ]);
  const isTissotSerial = (s) => {
    if (!/^[A-Z0-9]{8,12}$/i.test(s) || !/[A-Z]/i.test(s)) return false;
    if (COPY_NOISE.has(s.toUpperCase())) return false;
    if (/^[A-Z]{5}\d{4}[A-Z]$/i.test(s)) return false;
    return true;
  };
  const isDigitSerial = (s) => /^\d{7,10}$/.test(s);
  const isNoiseDigit = (s) => /^9102\d+$/.test(s) || /^3000\d+$/.test(s);

  let pastSerialHeader = false;
  for (const line of lines) {
    if (/Description\/Ref\.?\s*No\/Serial|Brand\s*:/i.test(line)) {
      pastSerialHeader = true;
    }
    if (/,/.test(line) && /^[\d,\s]+$/.test(line)) {
      for (const part of line.split(/[,\s]+/).filter(Boolean)) {
        if (isDigitSerial(part) && !isNoiseDigit(part)) serialCandidates.push(part);
      }
      continue;
    }
    const foundRefs = line.match(refTokenRe);
    if (foundRefs) {
      for (const r of foundRefs) refs.push(r.toUpperCase());
      if (brand === "Rado") continue;
      if (
        foundRefs.length === 1 &&
        line.trim().toUpperCase() === foundRefs[0].toUpperCase()
      ) {
        continue;
      }
    }
    if (brand === "Tissot" && isTissotSerial(line)) {
      if (!pastSerialHeader) continue;
      serialCandidates.push(line.toUpperCase());
      continue;
    }
    if (brand !== "Tissot" && isDigitSerial(line) && !isNoiseDigit(line)) {
      if (brand === "Longines" && !pastSerialHeader) continue;
      serialCandidates.push(line);
    }
  }

  const uniqueRefs = uniquePreserve(refs);
  const serials = uniquePreserve(serialCandidates);
  const pairs = [];
  if (brand === "Rado" && uniqueRefs.length === 1 && serials.length >= 1) {
    for (const s of serials) pairs.push({ skuRaw: uniqueRefs[0], serial: s });
    return pairs;
  }
  if (uniqueRefs.length && serials.length === uniqueRefs.length) {
    for (let i = 0; i < uniqueRefs.length; i++) {
      pairs.push({ skuRaw: uniqueRefs[i], serial: serials[i] });
    }
    return pairs;
  }
  const n = Math.min(uniqueRefs.length, serials.length);
  for (let i = 0; i < n; i++) {
    pairs.push({ skuRaw: uniqueRefs[i], serial: serials[i] });
  }
  return pairs;
}

function readExcelSerials(fileSpec) {
  const { brand, path: filePath } = fileSpec;
  if (!fs.existsSync(filePath)) throw new Error(`File not found: ${filePath}`);
  const wb = XLSX.readFile(filePath);
  const sheet = wb.Sheets[wb.SheetNames[0]];
  const rows = XLSX.utils.sheet_to_json(sheet, { defval: null, raw: true });
  /** @type {{ brand: string, skuRaw: string, serial: string }[]} */
  const out = [];
  for (const r of rows) {
    const skuRaw = pickField(r, "MODEL NO", "MODEL NO.", "SKU", "REF");
    const serial = cellSerial(
      pickField(r, "SERIAL NO", "SERIAL NO.", "USN", "SERIAL")
    );
    if (!skuRaw || !serial) continue;
    out.push({
      brand,
      skuRaw: String(skuRaw).trim(),
      serial,
    });
  }
  return out;
}

async function buildProductIndex() {
  const products = await Product.find({
    $or: [
      { brand: /^Longines$/i },
      { brand: /^Rado$/i },
      { brand: /^Tissot$/i },
    ],
  })
    .select("sku inventory availableUsns brand")
    .lean();

  /** @type {Map<string, object[]>} */
  const byNorm = new Map();
  for (const p of products) {
    const k = normSku(p.sku);
    if (!byNorm.has(k)) byNorm.set(k, []);
    byNorm.get(k).push(p);
  }
  return { products, byNorm };
}

function pickProduct(byNorm, skuRaw) {
  const prods = byNorm.get(normSku(skuRaw)) || [];
  if (!prods.length) return null;
  if (prods.length === 1) return prods[0];
  const sorted = [...prods].sort((a, b) => {
    const ae =
      String(a.sku).trim().toUpperCase() === String(skuRaw).toUpperCase()
        ? 0
        : 1;
    const be =
      String(b.sku).trim().toUpperCase() === String(skuRaw).toUpperCase()
        ? 0
        : 1;
    return ae - be;
  });
  return sorted[0];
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
  console.log("excel_acquired_at", EXCEL_ACQUIRED_AT.toISOString());

  const { byNorm } = await buildProductIndex();

  // --- Excel map: usnLower → { product, usn, skuRaw, brand } ---
  const excelHits = [];
  let excelSerials = 0;
  let excelUnmatched = 0;
  for (const fileSpec of EXCEL_FILES) {
    const rows = readExcelSerials(fileSpec);
    for (const row of rows) {
      excelSerials++;
      const p = pickProduct(byNorm, row.skuRaw);
      if (!p || !isUsnBrand(p.brand)) {
        excelUnmatched++;
        continue;
      }
      excelHits.push({
        product: p,
        usn: row.serial,
        brand: fileSpec.brand,
        skuRaw: row.skuRaw,
      });
    }
  }

  // --- Invoice map (wins): usnLower → { product, usn, acquiredAt, invoiceNo } ---
  const invoiceHits = [];
  const invoiceReports = [];
  for (const pdf of INVOICE_PDFS) {
    const text = extractPdfText(pdf);
    const brand = detectBrand(text);
    const meta = detectInvoiceMeta(text);
    const acquiredAt = invoiceDateToDate(meta.dateRaw);
    const pairs = parseSwatchPairs(text, brand);
    let matched = 0;
    let unmatched = 0;
    for (const pair of pairs) {
      const p = pickProduct(byNorm, pair.skuRaw);
      if (!p || !isUsnBrand(p.brand)) {
        unmatched++;
        continue;
      }
      matched++;
      invoiceHits.push({
        product: p,
        usn: pair.serial,
        acquiredAt,
        invoiceNo: meta.invoiceNo || "",
        brand,
        dateRaw: meta.dateRaw,
        file: path.basename(pdf),
      });
    }
    invoiceReports.push({
      file: path.basename(pdf),
      brand,
      invoiceNo: meta.invoiceNo,
      dateRaw: meta.dateRaw,
      acquiredAtIso: acquiredAt ? acquiredAt.toISOString() : null,
      pairs: pairs.length,
      matched,
      unmatched,
    });
  }

  // Deduplicate excel by productId+usn (case-insensitive)
  /** @type {Map<string, typeof excelHits[0]>} */
  const excelByKey = new Map();
  for (const hit of excelHits) {
    const key = `${hit.product._id}|${hit.usn.toLowerCase()}`;
    if (!excelByKey.has(key)) excelByKey.set(key, hit);
  }

  /** @type {Map<string, typeof invoiceHits[0]>} */
  const invoiceByKey = new Map();
  for (const hit of invoiceHits) {
    const key = `${hit.product._id}|${hit.usn.toLowerCase()}`;
    // Prefer first invoice hit; all should share date per USN
    if (!invoiceByKey.has(key)) invoiceByKey.set(key, hit);
  }

  let excelAcqUpserted = 0;
  let excelAcqUpdated = 0;
  let excelAcqSkipped = 0;
  let invoiceAcqUpserted = 0;
  let invoiceAcqUpdated = 0;
  let invoiceAcqSkipped = 0;

  // Group by product for batch recordUsnAcquisitions
  /** @type {Map<string, { product: object, usns: string[] }>} */
  const excelByProduct = new Map();
  for (const hit of excelByKey.values()) {
    const id = String(hit.product._id);
    if (!excelByProduct.has(id)) {
      excelByProduct.set(id, { product: hit.product, usns: [] });
    }
    excelByProduct.get(id).usns.push(hit.usn);
  }

  /** @type {Map<string, { product: object, usns: string[], acquiredAt: Date, invoiceNo: string }>} */
  const invoiceByProduct = new Map();
  for (const hit of invoiceByKey.values()) {
    const id = String(hit.product._id);
    const dateKey = hit.acquiredAt
      ? hit.acquiredAt.toISOString()
      : "unknown";
    const mapKey = `${id}|${dateKey}|${hit.invoiceNo}`;
    if (!invoiceByProduct.has(mapKey)) {
      invoiceByProduct.set(mapKey, {
        product: hit.product,
        usns: [],
        acquiredAt: hit.acquiredAt || new Date(),
        invoiceNo: hit.invoiceNo || "",
      });
    }
    invoiceByProduct.get(mapKey).usns.push(hit.usn);
  }

  if (!dryRun) {
    for (const { product, usns } of excelByProduct.values()) {
      const r = await recordUsnAcquisitions({
        product,
        usns: normalizeUsnList(usns),
        acquiredAt: EXCEL_ACQUIRED_AT,
        source: "stock_excel",
        note: "backfill from stock excel",
      });
      excelAcqUpserted += r.upserted;
      excelAcqUpdated += r.updated;
      excelAcqSkipped += r.skipped;
    }
    for (const group of invoiceByProduct.values()) {
      const r = await recordUsnAcquisitions({
        product: group.product,
        usns: normalizeUsnList(group.usns),
        acquiredAt: group.acquiredAt,
        source: "purchase_invoice",
        invoiceNo: group.invoiceNo,
        note: "backfill from purchase invoice",
      });
      invoiceAcqUpserted += r.upserted;
      invoiceAcqUpdated += r.updated;
      invoiceAcqSkipped += r.skipped;
    }
  } else {
    excelAcqUpserted = [...excelByKey.values()].length;
    invoiceAcqUpserted = [...invoiceByKey.values()].length;
  }

  // Stamp UsnSale.acquiredAt where missing (or still null)
  let soldStampedExcel = 0;
  let soldStampedInvoice = 0;
  let soldAlreadyHad = 0;
  let soldNoMatch = 0;

  const sales = await UsnSale.find({ voided: { $ne: true } })
    .select("product usn acquiredAt brand sku")
    .lean();

  /** productId|usnLower → best acquisition (after upserts above) */
  const acqFallback = new Map();
  if (!dryRun) {
    const allAcq = await UsnAcquisition.find({}).lean();
    for (const row of allAcq) {
      const key = `${row.product}|${String(row.usn || "").toLowerCase()}`;
      const prev = acqFallback.get(key);
      const rank = (s) =>
        s === "purchase_invoice" ? 40 : s === "stock_excel" ? 10 : 20;
      if (
        !prev ||
        rank(row.source) > rank(prev.source) ||
        (rank(row.source) === rank(prev.source) &&
          row.acquiredAt > prev.acquiredAt)
      ) {
        acqFallback.set(key, row);
      }
    }
  }

  for (const sale of sales) {
    if (sale.acquiredAt) {
      soldAlreadyHad++;
      continue;
    }
    const key = `${sale.product}|${String(sale.usn || "").toLowerCase()}`;
    const inv = invoiceByKey.get(key);
    const ex = excelByKey.get(key);
    let acquiredAt = null;
    let from = null;
    if (inv?.acquiredAt) {
      acquiredAt = inv.acquiredAt;
      from = "invoice";
    } else if (ex) {
      acquiredAt = EXCEL_ACQUIRED_AT;
      from = "excel";
    } else {
      const hit = acqFallback.get(key);
      if (hit?.acquiredAt) {
        acquiredAt = hit.acquiredAt;
        from = hit.source === "purchase_invoice" ? "invoice" : "excel";
      }
    }

    if (!acquiredAt) {
      soldNoMatch++;
      continue;
    }

    if (!dryRun) {
      await UsnSale.updateOne(
        { _id: sale._id },
        { $set: { acquiredAt } }
      );
    }
    if (from === "invoice") soldStampedInvoice++;
    else soldStampedExcel++;
  }

  const summary = {
    at: new Date().toISOString(),
    dryRun,
    dates: {
      excelAcquiredAt: EXCEL_ACQUIRED_AT.toISOString(),
      invoices: invoiceReports,
    },
    excel: {
      serialsRead: excelSerials,
      matchedToProduct: excelByKey.size,
      unmatchedSkuRows: excelUnmatched,
      acqUpserted: excelAcqUpserted,
      acqUpdated: excelAcqUpdated,
      acqSkipped: excelAcqSkipped,
    },
    invoice: {
      serialsMatched: invoiceByKey.size,
      acqUpserted: invoiceAcqUpserted,
      acqUpdated: invoiceAcqUpdated,
      acqSkipped: invoiceAcqSkipped,
      reports: invoiceReports,
    },
    sold: {
      totalNonVoided: sales.length,
      alreadyHadAcquiredAt: soldAlreadyHad,
      stampedFromExcel: soldStampedExcel,
      stampedFromInvoice: soldStampedInvoice,
      noMatch: soldNoMatch,
    },
  };

  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const outPath = path.join(
    OUTPUT_DIR,
    `${dryRun ? "dry-run" : "apply"}-${stamp}.json`
  );
  fs.writeFileSync(outPath, JSON.stringify(summary, null, 2));
  console.log("\nsummary", JSON.stringify(summary, null, 2));
  console.log("report_written", outPath);

  await mongoose.disconnect();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
