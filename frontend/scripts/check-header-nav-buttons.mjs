/**
 * Blocks Hostinger deploys that would ship the IMS header-button bloat regression.
 *
 * Crowded .header-actions without white-space:nowrap + flex-shrink:0 lets
 * multi-word labels wrap, so Mark USN sold / Enrichment status look ~2× Logout.
 * Do not "fix" with a global button { min-height }.
 *
 * Usage:
 *   node scripts/check-header-nav-buttons.mjs           # source only
 *   node scripts/check-header-nav-buttons.mjs --dist    # also scan dist/
 *   node scripts/check-header-nav-buttons.mjs --strict-dist
 */
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.join(__dirname, "..");

const args = new Set(process.argv.slice(2));
const shouldCheckDist = args.has("--dist") || args.has("--strict-dist");
const strictDist = args.has("--strict-dist");

const MAX_PAD_Y = 0.45; // rem — reject padding like 0.5rem+ / 0.75rem vertical
const MAX_HEIGHT_PX = 36;

function fail(msg) {
  console.error(`\n[check-header-nav-buttons] FAILED: ${msg}\n`);
  process.exit(1);
}

function read(filePath) {
  return fs.readFileSync(filePath, "utf8");
}

function checkSource() {
  const relPath = "src/pages/Dashboard.css";
  const abs = path.join(rootDir, relPath);
  if (!fs.existsSync(abs)) {
    fail(`Missing ${relPath} — cannot verify header nav button guard`);
  }
  const text = read(abs);

  if (!/\.dashboard-header\s+\.header-actions\s*>\s*button/.test(text)) {
    fail(
      `${relPath} must scope compact nav styles under ` +
        `.dashboard-header .header-actions > button`
    );
  }
  if (!/white-space:\s*nowrap/.test(text)) {
    fail(`${relPath} must keep white-space: nowrap on header nav buttons`);
  }
  if (!/flex-shrink:\s*0/.test(text)) {
    fail(`${relPath} must keep flex-shrink: 0 on header nav buttons`);
  }
  if (!/max-height:\s*36px/.test(text)) {
    fail(`${relPath} must keep max-height: ${MAX_HEIGHT_PX}px on header nav buttons`);
  }

  // Reject the pre-fix vertical padding that shipped on live (.5rem 1rem).
  const btnBlock = text.match(
    /\.dashboard-header\s+\.header-actions\s*>\s*button[\s\S]*?\{([\s\S]*?)\}/
  );
  if (!btnBlock) {
    fail(`${relPath} missing .dashboard-header .header-actions > button { ... } block`);
  }
  const block = btnBlock[1];
  const pad = block.match(/padding:\s*([\d.]+)rem/);
  if (!pad) {
    fail(`${relPath} header nav button block must set padding in rem`);
  }
  const padY = Number(pad[1]);
  if (!(padY <= MAX_PAD_Y)) {
    fail(
      `${relPath} header nav vertical padding ${padY}rem must be <= ${MAX_PAD_Y}rem ` +
        `(Logout-scale compact buttons)`
    );
  }

  // Guard against a global button min-height leak in Dashboard.css itself.
  if (/^\s*button\s*\{[^}]*min-height/m.test(text)) {
    fail(`${relPath} must not set global button { min-height }`);
  }

  console.log(`[check-header-nav-buttons] OK source: ${relPath}`);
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

  const cssFiles = walkDistCss(distDir);
  if (!cssFiles.length) fail("No .css files under dist/");

  let sawCompact = false;
  for (const abs of cssFiles) {
    const text = read(abs);
    const rel = path.relative(rootDir, abs);
    // Minified: max-height:36px + white-space:nowrap near header-actions / btn-activity
    const hasMax =
      /max-height:\s*36px/.test(text) || /max-height:36px/.test(text);
    const hasNowrap =
      /white-space:\s*nowrap/.test(text) || /white-space:nowrap/.test(text);
    const hasHeaderBtn =
      /btn-activity-history/.test(text) && /header-actions/.test(text);

    if (hasHeaderBtn && hasMax && hasNowrap) {
      // Reject old live padding if it is the only padding on .btn-activity-history
      if (
        /\.btn-activity-history\{[^}]*padding:\s*\.5rem\s+1rem/.test(text) &&
        !/\.btn-activity-history\{[^}]*padding:\s*\.4rem/.test(text) &&
        !/header-actions>button\{[^}]*padding:\s*\.4rem/.test(text) &&
        !/\.header-actions>button[^}]*padding:\.4rem/.test(text)
      ) {
        // Still allow if scoped compact rule exists elsewhere in the file
        if (!/padding:\.4rem/.test(text) && !/padding:\s*\.4rem/.test(text)) {
          fail(
            `${rel} still has .btn-activity-history padding:.5rem 1rem without ` +
              `compact .4rem override — refusing Hostinger upload.`
          );
        }
      }
      sawCompact = true;
      console.log(`[check-header-nav-buttons] OK dist compact header CSS: ${rel}`);
      break;
    }
  }

  if (strictDist && !sawCompact) {
    fail(
      `dist/ CSS missing compact header nav rules ` +
        `(max-height:36px + white-space:nowrap + btn-activity-history) — refusing deploy.`
    );
  }

  if (!strictDist && !sawCompact) {
    console.warn(
      "[check-header-nav-buttons] WARN: did not positively match compact header CSS in dist"
    );
  }
}

checkSource();

if (shouldCheckDist) {
  checkDist();
}

console.log("[check-header-nav-buttons] All checks passed.");
