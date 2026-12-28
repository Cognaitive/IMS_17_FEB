/**
 * Blocks Hostinger deploys that would ship the IMS thumbnail bleed regression.
 *
 * react-window FixedSizeList itemSize must stay >= 76 (ROW_HEIGHT) so 44×44
 * thumbs + cell padding fit. Feature worktrees historically rebuilt with
 * itemSize={50} and overwrote production.
 *
 * Usage:
 *   node scripts/check-inventory-row-height.mjs           # source only
 *   node scripts/check-inventory-row-height.mjs --dist    # also scan dist/
 *   node scripts/check-inventory-row-height.mjs --strict-dist  # fail if no dist match for 76
 */
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.join(__dirname, "..");
const MIN = 76;

const args = new Set(process.argv.slice(2));
const shouldCheckDist = args.has("--dist") || args.has("--strict-dist");
const strictDist = args.has("--strict-dist");

// Match real props/assignments only (ignore comments that mention itemSize={50}).
const badSourcePatterns = [
  /^\s*itemSize\s*=\s*\{\s*50\s*\}/m,
  /^\s*itemSize\s*=\s*50\b/m,
  /products\.length\s*\*\s*50\b/,
  /^\s*(?:const\s+)?ROW_HEIGHT\s*=\s*50\b/m,
  /^\s*const\s+ROW_HEIGHT\s*=\s*5[0-5]\b/m,
];

const badDistPatterns = [
  /itemSize\s*:\s*50\b/,
  /length\s*\*\s*50\b/,
];

const goodDistPatterns = [
  /itemSize\s*:\s*76\b/,
  /itemSize\s*:\s*[a-zA-Z_$][\w$]*/, // itemSize:vm / itemSize:ROW_HEIGHT minified alias
];

function fail(msg) {
  console.error(`\n[check-inventory-row-height] FAILED: ${msg}\n`);
  process.exit(1);
}

function read(filePath) {
  return fs.readFileSync(filePath, "utf8");
}

function checkSourceFile(relPath) {
  const abs = path.join(rootDir, relPath);
  if (!fs.existsSync(abs)) {
    fail(`Missing ${relPath} — cannot verify row height guard`);
  }
  const text = read(abs);

  for (const re of badSourcePatterns) {
    if (re.test(text)) {
      fail(
        `${relPath} matches ${re}: still on itemSize/ROW_HEIGHT 50. ` +
          `Set ROW_HEIGHT >= ${MIN} and itemSize={ROW_HEIGHT}.`
      );
    }
  }

  if (/InventoryTable\.jsx$/.test(relPath)) {
    if (!/ROW_HEIGHT\s*=\s*(\d+)/.test(text)) {
      fail(`${relPath} must define const ROW_HEIGHT = ${MIN} (or higher)`);
    }
    const m = text.match(/ROW_HEIGHT\s*=\s*(\d+)/);
    const n = Number(m[1]);
    if (n < MIN) {
      fail(`${relPath} ROW_HEIGHT=${n} must be >= ${MIN}`);
    }
    if (!/itemSize=\{ROW_HEIGHT\}/.test(text)) {
      fail(`${relPath} must use itemSize={ROW_HEIGHT} (not a bare number)`);
    }
    if (!/MIN_ROW_HEIGHT/.test(text) || !/ROW_HEIGHT\s*<\s*MIN_ROW_HEIGHT/.test(text)) {
      fail(
        `${relPath} must keep MIN_ROW_HEIGHT assert (ROW_HEIGHT < MIN_ROW_HEIGHT → throw)`
      );
    }
  }

  if (/ProductThumbnail\.css$/.test(relPath)) {
    if (!/max-height:\s*48px/.test(text) || !/\.table-cell\.image/.test(text)) {
      fail(
        `${relPath} missing clipped .table-cell.image rules (max-height: 48px / 44×44 thumb)`
      );
    }
  }

  if (/InventoryTable\.css$/.test(relPath)) {
    if (!/\.table-row/.test(text) || !/overflow:\s*hidden/.test(text)) {
      fail(`${relPath} .table-row must use overflow:hidden to clip thumb bleed`);
    }
    if (/grid-template-columns:\s*0\.5fr\s+0\.6fr\s+1\.2fr/.test(text)) {
      fail(
        `${relPath} still has the 9-column 1200px template. ` +
          `Inventory table has 10 cells (checkbox, S.NO, IMAGE, …); keep 10 tracks.`
      );
    }
    const tenCol =
      /grid-template-columns:\s*0\.3fr\s+60px\s+96px\s+1\.5fr\s+1\.5fr\s+1\.5fr\s+1fr\s+1\.5fr\s+1\.5fr\s+2\.6fr/g;
    const matches = text.match(tenCol) || [];
    if (matches.length < 2) {
      fail(
        `${relPath} must use the 10-column IMAGE layout ` +
          `(0.3fr 60px 96px …) on both .table-header and .table-row.`
      );
    }
  }

  console.log(`[check-inventory-row-height] OK source: ${relPath}`);
}

function walkDistJs(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const name of fs.readdirSync(dir)) {
    const abs = path.join(dir, name);
    const st = fs.statSync(abs);
    if (st.isDirectory()) walkDistJs(abs, out);
    else if (/\.js$/.test(name)) out.push(abs);
  }
  return out;
}

function walkDistCss(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const name of fs.readdirSync(dir)) {
    const abs = path.join(dir, name);
    const st = fs.statSync(abs);
    if (st.isDirectory()) walkDistCss(abs, out);
    else if (/\.css$/.test(name)) out.push(abs);
  }
  return out;
}

function checkDist() {
  const distDir = path.join(rootDir, "dist");
  if (!fs.existsSync(distDir)) {
    fail(`Missing dist/ at ${distDir}. Run npm run build first.`);
  }

  const jsFiles = walkDistJs(distDir);
  if (!jsFiles.length) fail("No .js files under dist/");

  let sawGoodItemSize = false;
  for (const abs of jsFiles) {
    const text = read(abs);
    const rel = path.relative(rootDir, abs);
    for (const re of badDistPatterns) {
      if (re.test(text)) {
        fail(
          `${rel} still contains ${re} — refusing Hostinger upload. ` +
            `Rebuild from a tree with ROW_HEIGHT>=${MIN}, not a stale worktree.`
        );
      }
    }
    if (goodDistPatterns.some((re) => re.test(text))) {
      // Prefer explicit 76 when present
      if (/itemSize\s*:\s*76\b/.test(text) || /length\s*\*\s*76\b/.test(text)) {
        sawGoodItemSize = true;
        console.log(`[check-inventory-row-height] OK dist itemSize 76: ${rel}`);
      } else if (/itemSize\s*:\s*[a-zA-Z_$][\w$]*/.test(text) && /=\s*76\b/.test(text)) {
        sawGoodItemSize = true;
        console.log(`[check-inventory-row-height] OK dist vm/const=76: ${rel}`);
      }
    }
  }

  const cssFiles = walkDistCss(distDir);
  let sawClipCss = false;
  for (const abs of cssFiles) {
    const text = read(abs);
    if (
      /table-cell\.image/.test(text) &&
      /max-height:\s*48px/.test(text) &&
      /44px/.test(text)
    ) {
      sawClipCss = true;
      console.log(
        `[check-inventory-row-height] OK dist clip CSS: ${path.relative(rootDir, abs)}`
      );
      break;
    }
  }

  if (strictDist && !sawGoodItemSize) {
    fail(
      `dist/ JS has no itemSize:76 (or const=76) — refusing deploy. ` +
        `Expected react-window list built with ROW_HEIGHT=${MIN}.`
    );
  }
  if (strictDist && !sawClipCss) {
    fail(
      `dist/ CSS missing .table-cell.image max-height:48px / 44px thumb clip — refusing deploy.`
    );
  }

  let sawTenCol = false;
  for (const abs of cssFiles) {
    const text = read(abs);
    if (/grid-template-columns:\s*\.?5fr\s+\.?6fr\s+1\.2fr/.test(text)) {
      fail(
        `${path.relative(rootDir, abs)} still has the 9-column inventory template — refusing deploy.`
      );
    }
    if (
      /grid-template-columns:\s*\.?3fr\s+60px\s+96px\s+1\.5fr\s+1\.5fr\s+1\.5fr\s+1fr\s+1\.5fr\s+1\.5fr\s+2\.6fr/.test(
        text
      )
    ) {
      sawTenCol = true;
      console.log(
        `[check-inventory-row-height] OK dist 10-col IMAGE layout: ${path.relative(rootDir, abs)}`
      );
      break;
    }
  }
  if (strictDist && !sawTenCol) {
    fail(
      `dist/ CSS missing 10-column inventory IMAGE layout (60px 96px) — refusing deploy.`
    );
  }

  if (!strictDist && !sawGoodItemSize) {
    console.warn(
      "[check-inventory-row-height] WARN: did not positively match itemSize:76 in dist JS " +
        "(minifier may rename). Re-run with --strict-dist after confirming build."
    );
  }
}

checkSourceFile("src/components/InventoryTable.jsx");
checkSourceFile("src/components/ProductThumbnail.css");
checkSourceFile("src/components/InventoryTable.css");

if (shouldCheckDist) {
  checkDist();
}

console.log("[check-inventory-row-height] All checks passed.");
