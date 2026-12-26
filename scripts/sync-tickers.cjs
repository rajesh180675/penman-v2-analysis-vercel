#!/usr/bin/env node
/**
 * sync-tickers.cjs -- regenerate src/engine/nseSymbolRegistry.ts from registry.json
 *
 * Phase rigor-4 (May 2026): registry.json is now the canonical ticker source.
 * This script derives nseSymbolRegistry.ts from it so the two never drift.
 *
 * Run after editing registry.json:
 *   node scripts/sync-tickers.cjs
 *
 * The companyLibraryGrid.tsx COMPANIES const is left as-is -- that file
 * fetches registry.json at runtime and uses COMPANIES only as the offline
 * fallback. As long as registry.json is the source for the runtime path,
 * a stale COMPANIES const has no production effect.
 */

const fs = require("node:fs");
const path = require("node:path");

const REPO_ROOT = path.resolve(__dirname, "..");
const REGISTRY_PATH = path.join(REPO_ROOT, "public", "data", "companies", "registry.json");
const OUTPUT_PATH = path.join(REPO_ROOT, "src", "engine", "nseSymbolRegistry.ts");
// Underscore-prefixed so Vercel does not deploy it as a function of its own;
// api/market-data/snapshot.js imports it under this name.
const JS_REGISTRY_PATH = path.join(REPO_ROOT, "api", "market-data", "_symbolRegistry.js");

const HEADER = `/**
 * NSE Symbol Registry -- GENERATED FROM registry.json
 *
 * DO NOT EDIT BY HAND. Run \`node scripts/sync-tickers.cjs\` after
 * modifying public/data/companies/registry.json.
 *
 * Maps company folder names (as used in public/data/companies/) to NSE
 * ticker symbols. Used by the market data hook to auto-resolve symbols
 * when provider is "nse".
 *
 * Phase rigor-4 (May 2026): registry.json is now the single source of
 * truth for tickers. This file is a derived artifact.
 */

`;

const FOOTER = `
/** True when \`words\` occurs in \`text\` as whole words, not inside a longer word. */
function containsWords(text: string, words: string): boolean {
  if (!words) return false;
  let from = 0;
  for (;;) {
    const at = text.indexOf(words, from);
    if (at < 0) return false;
    const before = at === 0 ? "" : text[at - 1]!;
    const after = text[at + words.length] ?? "";
    if (!/[a-z0-9]/i.test(before) && !/[a-z0-9]/i.test(after)) return true;
    from = at + 1;
  }
}

/**
 * Resolve NSE symbol from a company name/folder.
 * Tries exact match, then case-insensitive, then a known symbol, then a
 * whole-word partial match.
 */
export function resolveNseSymbol(companyNameOrFolder: string | null | undefined): string | null {
  if (!companyNameOrFolder) return null;

  // Exact match
  if (companyNameOrFolder in NSE_SYMBOL_REGISTRY) {
    return NSE_SYMBOL_REGISTRY[companyNameOrFolder] ?? null;
  }

  // Case-insensitive match
  const lower = companyNameOrFolder.toLowerCase();
  for (const [key, symbol] of Object.entries(NSE_SYMBOL_REGISTRY)) {
    if (key.toLowerCase() === lower) return symbol;
  }

  // A known NSE symbol passes through before any partial match: "LT" is
  // Larsen & Toubro's symbol, and as a substring it is also in "HDFC Life
  // Insurance Company Ltd", which a partial match reached first.
  const upper = companyNameOrFolder.toUpperCase();
  if (Object.values(NSE_SYMBOL_REGISTRY).includes(upper)) return upper;

  // Partial match on whole words (company name contains key or vice versa)
  for (const [key, symbol] of Object.entries(NSE_SYMBOL_REGISTRY)) {
    const keyLower = key.toLowerCase();
    if (containsWords(lower, keyLower) || containsWords(keyLower, lower)) {
      return symbol;
    }
  }

  return null;
}

/**
 * Resolve the original company folder name given an NSE symbol.
 * Used to find the matching public/data/companies/ directory name.
 */
export function resolveFolderFromSymbol(symbol: string | null | undefined): string | null {
  if (!symbol) return null;
  const upper = symbol.toUpperCase();

  // Try to find the exact match in registry values
  for (const [key, val] of Object.entries(NSE_SYMBOL_REGISTRY)) {
    if (val.toUpperCase() === upper) {
      return key;
    }
  }

  // Fallback: case-insensitive whitespace-stripped match on keys
  for (const [key] of Object.entries(NSE_SYMBOL_REGISTRY)) {
    if (key.toLowerCase().replace(/ /g, "") === symbol.toLowerCase().replace(/ /g, "")) {
      return key;
    }
  }

  // Fallback to the input symbol if nothing matched
  return symbol;
}
`;

function normalizeNewlines(str) {
  return str.replace(/\r\n/g, "\n");
}

function main() {
  const registry = JSON.parse(fs.readFileSync(REGISTRY_PATH, "utf-8"));
  if (!Array.isArray(registry)) {
    console.error("registry.json is not an array");
    process.exit(1);
  }

  const entries = registry
    .filter((c) => c.folder && c.ticker)
    .sort((a, b) => a.folder.localeCompare(b.folder))
    .map((c) => `  ${JSON.stringify(c.folder)}: ${JSON.stringify(c.ticker)},`);

  const body = `export const NSE_SYMBOL_REGISTRY: Record<string, string> = {\n${entries.join("\n")}\n};\n`;

  const out = HEADER + body + FOOTER;

  // Idempotent: only write if content differs (preserves mtime)
  let existing = "";
  try { existing = fs.readFileSync(OUTPUT_PATH, "utf-8"); } catch (_) { /* fresh */ }
  if (normalizeNewlines(existing) !== normalizeNewlines(out)) {
    fs.writeFileSync(OUTPUT_PATH, out, "utf-8");
    console.log(`+ wrote nseSymbolRegistry.ts (${entries.length} entries from registry.json)`);
  } else {
    console.log(`nseSymbolRegistry.ts already up to date (${entries.length} entries)`);
  }

  // Also emit a plain-JS registry for the Vercel serverless snapshot function.
  const jsBody = [
    "// GENERATED FROM registry.json by scripts/sync-tickers.cjs",
    "// DO NOT EDIT BY HAND.",
    "export const NSE_SYMBOL_REGISTRY = {",
    ...entries,
    "};",
    "",
  ].join("\n");

  let existingJs = "";
  try { existingJs = fs.readFileSync(JS_REGISTRY_PATH, "utf-8"); } catch (_) { /* fresh */ }
  if (normalizeNewlines(existingJs) !== normalizeNewlines(jsBody)) {
    fs.writeFileSync(JS_REGISTRY_PATH, jsBody, "utf-8");
    console.log(`+ wrote api/market-data/_symbolRegistry.js (${entries.length} entries)`);
  } else {
    console.log(`api/market-data/_symbolRegistry.js already up to date (${entries.length} entries)`);
  }
}

main();
