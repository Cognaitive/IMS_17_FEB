#!/usr/bin/env node
"use strict";

/**
 * Import Unique Serial Numbers (USNs) from Swatch Group purchase-invoice PDFs
 * into Product.availableUsns for Longines / Rado / Tissot.
 *
 * Sibling of import-stock-usns-from-excel.js — additive merge only; does not
 * change inventory qty. Skips USNs already present (case-insensitive).
 * Records UsnAcquisition with acquiredAt = invoice bill date.
 *
 *   node scripts/enrichment/import-stock-usns-from-invoices.js --dry-run
 *   node scripts/enrichment/import-stock-usns-from-invoices.js
 *   node scripts/enrichment/import-stock-usns-from-invoices.js --pdf /path/a.pdf --pdf /path/b.pdf
 *
 * PDF text via python3 + pypdf. Reads MONGODB_URI from backend/.env.
 */

const path = require("path");
const fs = require("fs");
const { spawnSync } = require("child_process");
const { createRequire } = require("module");

const ROOT = path.join(__dirname, "../..");
const BACKEND_ROOT = path.join(ROOT, "backend");
const OUTPUT_DIR = path.join(__dirname, "output", "usn-invoice-import");
const backendRequire = createRequire(path.join(BACKEND_ROOT, "package.json"));

backendRequire("dotenv").config({ path: path.join(BACKEND_ROOT, ".env") });

const mongoose = backendRequire("mongoose");
const { Product } = backendRequire("./models/Product");
const { normalizeUsnList, isUsnBrand } = backendRequire("./utils/usn");
const { recordUsnAcquisitions } = backendRequire("./services/usnService");

const dryRun = process.argv.includes("--dry-run");
const ACQ_SOURCE = "purchase_invoice";

/** dd-mm-yyyy → Date at IST midnight, or null */
function invoiceDateToDate(dateRaw) {
  const m = String(dateRaw || "").match(/^(\d{2})-(\d{2})-(\d{4})$/);
  if (!m) return null;
  const iso = `${m[3]}-${m[2]}-${m[1]}T00:00:00.000+05:30`;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d;
}

const DEFAULT_PDFS = [
  "/Users/cognaitive/Downloads/invoice356492026.pdf",
  "/Users/cognaitive/Downloads/invoice356462026.pdf",
  "/Users/cognaitive/Downloads/invoice354792026.pdf",
];

function parsePdfArgs() {
  const out = [];
  const argv = process.argv.slice(2);
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--pdf" && argv[i + 1]) {
      out.push(argv[++i]);
    }
  }
  return out.length ? out : DEFAULT_PDFS;
}

function normSku(s) {
  return String(s || "")
    .trim()
    .toUpperCase()
    .replace(/[\s\-_\/.]/g, "");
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

/** dd-mm-yyyy → { month, year } or null */
function parseInvoiceDate(dateRaw) {
  const m = String(dateRaw || "").match(/^(\d{2})-(\d{2})-(\d{4})$/);
  if (!m) return null;
  return { day: Number(m[1]), month: Number(m[2]), year: Number(m[3]) };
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

/**
 * Swatch Group tax invoices list Reference Nos in one column block and
 * Serial Nos in another (same order). pypdf often dumps each column as a
 * vertical run of lines.
 */
function parseSwatchLines(text, brand) {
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

  // Longines/Rado: 7–10 digit serials; Tissot: alnum USN (letters required; digits optional)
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
    if (/^[A-Z]{5}\d{4}[A-Z]$/i.test(s)) return false; // PAN-like
    return true;
  };
  const isDigitSerial = (s) => /^\d{7,10}$/.test(s);
  const isNoiseDigit = (s) => /^9102\d+$/.test(s) || /^3000\d+$/.test(s);

  // Prefer serials that appear after the brand / serial header block
  let pastSerialHeader = false;
  for (const line of lines) {
    if (/Description\/Ref\.?\s*No\/Serial|Brand\s*:/i.test(line)) {
      pastSerialHeader = true;
    }

    // Comma-separated serials on one line (Rado multi-qty)
    if (/,/.test(line) && /^[\d,\s]+$/.test(line)) {
      for (const part of line.split(/[,\s]+/).filter(Boolean)) {
        if (isDigitSerial(part) && !isNoiseDigit(part)) {
          serialCandidates.push(part);
        }
      }
      continue;
    }

    const foundRefs = line.match(refTokenRe);
    if (foundRefs) {
      for (const r of foundRefs) refs.push(r.toUpperCase());
      // Rado lines often embed ref + description; don't treat rest as serial
      if (brand === "Rado") continue;
      if (
        foundRefs.length === 1 &&
        line.trim().toUpperCase() === foundRefs[0].toUpperCase()
      ) {
        continue;
      }
    }

    if (brand === "Tissot" && isTissotSerial(line)) {
      // Ignore copy labels / noise before the serial block
      if (!pastSerialHeader) continue;
      serialCandidates.push(line.toUpperCase());
      continue;
    }
    if (brand !== "Tissot" && isDigitSerial(line) && !isNoiseDigit(line)) {
      // Digit serials for Longines also sit after the serial header; keep
      // pre-header digits out when possible (AWB/HSN already filtered).
      if (brand === "Longines" && !pastSerialHeader) continue;
      serialCandidates.push(line);
    }
  }

  const uniqueRefs = uniquePreserve(refs);
  // Serial block often appears once; refs appear twice (line table + footer).
  // Prefer serial count matching uniqueRefs length (or qty sum for Rado).
  const serials = uniquePreserve(serialCandidates);

  /** @type {{ skuRaw: string, serial: string }[]} */
  const pairs = [];

  if (brand === "Rado" && uniqueRefs.length === 1 && serials.length >= 1) {
    // Single SKU, multiple pieces
    for (const s of serials) {
      pairs.push({ skuRaw: uniqueRefs[0], serial: s });
    }
    return { pairs, uniqueRefs, serials };
  }

  if (uniqueRefs.length && serials.length === uniqueRefs.length) {
    for (let i = 0; i < uniqueRefs.length; i++) {
      pairs.push({ skuRaw: uniqueRefs[i], serial: serials[i] });
    }
    return { pairs, uniqueRefs, serials };
  }

  // Fallback: if serials count matches first-occurrence refs before dupes
  if (uniqueRefs.length && serials.length > 0) {
    const n = Math.min(uniqueRefs.length, serials.length);
    for (let i = 0; i < n; i++) {
      pairs.push({ skuRaw: uniqueRefs[i], serial: serials[i] });
    }
  }

  return { pairs, uniqueRefs, serials };
}

function aggregateBySku(pairs) {
  /** @type {Map<string, { skuRaw: string, serials: string[], sheetDupes: number }>} */
  const bySku = new Map();
  let sheetDupes = 0;
  for (const r of pairs) {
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

async function processInvoice(pdfPath, productIndex) {
  if (!fs.existsSync(pdfPath)) {
    throw new Error(`PDF not found: ${pdfPath}`);
  }

  const text = extractPdfText(pdfPath);
  const brand = detectBrand(text);
  const meta = detectInvoiceMeta(text);
  const dateInfo = parseInvoiceDate(meta.dateRaw);
  const isDecember = dateInfo ? dateInfo.month === 12 : null;

  const { pairs, uniqueRefs, serials } = parseSwatchLines(text, brand);
  const { bySku, sheetDupes } = aggregateBySku(pairs);

  const unmatched = [];
  const mismatches = [];
  const updates = [];
  let matchedSkus = 0;
  let alreadyPresent = 0;
  let wouldAdd = 0;
  let pushed = 0;
  let productsUpdated = 0;
  const skippedNonDecember = [];

  // Per user: if invoice is December, take all serials; if mixed/unknown, report.
  if (isDecember === false) {
    for (const [k, entry] of bySku) {
      skippedNonDecember.push({
        sku: entry.skuRaw,
        serials: entry.serials,
        reason: `invoice date ${meta.dateRaw} is not December`,
      });
    }
    return {
      file: pdfPath,
      brand,
      invoiceNo: meta.invoiceNo,
      dateRaw: meta.dateRaw,
      isDecember,
      serialsFound: pairs.length,
      uniqueRefs,
      serialsParsed: serials,
      skippedNonDecember,
      matchedSkus: 0,
      unmatched,
      alreadyPresent: 0,
      wouldAdd: 0,
      pushed: 0,
      productsUpdated: 0,
      sheetDuplicateSerialsSkipped: sheetDupes,
      qtyVsSerialMismatches: 0,
      mismatches: [],
      updates: [],
      bySkuDetail: [],
    };
  }

  for (const [k, entry] of bySku) {
    const prods = productIndex.get(k) || [];
    if (!prods.length) {
      unmatched.push({
        sku: entry.skuRaw,
        serialCount: entry.serials.length,
        serials: entry.serials,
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
        serials: entry.serials,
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
        invoiceSerials: entry.serials.length,
        afterUsns: merged.length,
        added: toAdd.length,
      });
    }

    // Keep in-memory index fresh for multi-invoice same SKU
    p.availableUsns = merged;

    if (toAdd.length === 0) continue;

    updates.push({
      productId: String(p._id),
      sku: p.sku,
      added: toAdd,
      afterCount: merged.length,
      inventory: inv,
    });

    if (!dryRun) {
      await Product.updateOne(
        { _id: p._id },
        { $set: { availableUsns: merged } }
      );
      const acquiredAt =
        invoiceDateToDate(meta.dateRaw) || new Date();
      await recordUsnAcquisitions({
        product: p,
        usns: toAdd,
        acquiredAt,
        source: ACQ_SOURCE,
        invoiceNo: meta.invoiceNo || "",
        note: `invoice ${path.basename(pdfPath)}`,
      });
      productsUpdated++;
      pushed += toAdd.length;
    }
  }

  return {
    file: pdfPath,
    brand,
    invoiceNo: meta.invoiceNo,
    dateRaw: meta.dateRaw,
    isDecember,
    serialsFound: pairs.length,
    uniqueRefs,
    serialsParsed: serials,
    skippedNonDecember,
    matchedSkus,
    unmatched,
    alreadyPresent,
    wouldAdd,
    pushed: dryRun ? 0 : pushed,
    productsUpdated: dryRun ? 0 : productsUpdated,
    sheetDuplicateSerialsSkipped: sheetDupes,
    qtyVsSerialMismatches: mismatches.length,
    mismatches,
    updates,
    bySkuDetail: [...bySku.entries()].map(([k, e]) => ({
      normSku: k,
      skuRaw: e.skuRaw,
      serials: e.serials,
    })),
  };
}

async function main() {
  if (!process.env.MONGODB_URI) {
    console.error("MONGODB_URI missing in backend/.env");
    process.exit(1);
  }

  const pdfs = parsePdfArgs();
  fs.mkdirSync(OUTPUT_DIR, { recursive: true });

  await mongoose.connect(process.env.MONGODB_URI);
  console.log("mongo_host", mongoose.connection.host);
  console.log("mongo_db", mongoose.connection.name);
  console.log("mode", dryRun ? "DRY-RUN" : "APPLY");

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
  const productIndex = new Map();
  for (const p of products) {
    const k = normSku(p.sku);
    if (!productIndex.has(k)) productIndex.set(k, []);
    productIndex.get(k).push(p);
  }

  const invoiceReports = [];
  for (const pdf of pdfs) {
    const report = await processInvoice(pdf, productIndex);
    invoiceReports.push(report);
    console.log(`\n=== ${path.basename(pdf)} ===`);
    console.log(
      JSON.stringify(
        {
          brand: report.brand,
          invoiceNo: report.invoiceNo,
          dateRaw: report.dateRaw,
          isDecember: report.isDecember,
          serialsFound: report.serialsFound,
          matchedSkus: report.matchedSkus,
          unmatchedSkus: report.unmatched.length,
          wouldAdd: report.wouldAdd,
          pushed: report.pushed,
          alreadyPresent: report.alreadyPresent,
          unmatched: report.unmatched.map((u) => u.sku),
          skippedNonDecember: report.skippedNonDecember.length,
        },
        null,
        2
      )
    );
  }

  const summary = {
    at: new Date().toISOString(),
    dryRun,
    invoices: invoiceReports.map((r) => ({
      file: r.file,
      brand: r.brand,
      invoiceNo: r.invoiceNo,
      dateRaw: r.dateRaw,
      isDecember: r.isDecember,
      serialsFound: r.serialsFound,
      matchedSkus: r.matchedSkus,
      unmatchedSkuList: r.unmatched.map((u) => u.sku),
      unmatched: r.unmatched,
      alreadyPresent: r.alreadyPresent,
      wouldAdd: r.wouldAdd,
      pushed: r.pushed,
      productsUpdated: r.productsUpdated,
      skippedNonDecember: r.skippedNonDecember,
      bySkuDetail: r.bySkuDetail,
      updates: r.updates,
      mismatches: r.mismatches,
    })),
    totals: {
      serialsFound: invoiceReports.reduce((n, r) => n + r.serialsFound, 0),
      wouldAdd: invoiceReports.reduce((n, r) => n + r.wouldAdd, 0),
      pushed: invoiceReports.reduce((n, r) => n + r.pushed, 0),
      alreadyPresent: invoiceReports.reduce((n, r) => n + r.alreadyPresent, 0),
      unmatchedSkus: invoiceReports.reduce((n, r) => n + r.unmatched.length, 0),
      skippedNonDecember: invoiceReports.reduce(
        (n, r) => n + r.skippedNonDecember.length,
        0
      ),
    },
  };

  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const outPath = path.join(
    OUTPUT_DIR,
    `${dryRun ? "dry-run" : "apply"}-${stamp}.json`
  );
  fs.writeFileSync(outPath, JSON.stringify({ summary, invoiceReports }, null, 2));
  console.log("\nreport_written", outPath);
  console.log("totals", summary.totals);

  await mongoose.disconnect();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
