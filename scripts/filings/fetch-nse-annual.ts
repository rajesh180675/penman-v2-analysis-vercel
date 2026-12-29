#!/usr/bin/env tsx
/**
 * fetch-nse-annual.ts — as-filed annual results from NSE, point-in-time.
 *
 *   npx tsx scripts/filings/fetch-nse-annual.ts --symbols=ITC,TCS [--delay-ms=1500]
 *
 * For each symbol: list NSE's annual financial-result filings, download each
 * consolidated XBRL instance (raw XML cached under data/filings/<SYMBOL>/raw/,
 * git-ignored), extract the full-year headline figures, and write
 * data/filings/<SYMBOL>/as-filed.json keyed by FILING DATE — the first
 * point-in-time record in this repo: what was reported, and when.
 *
 * Results for March 2025 onward are filed as "Integrated Filing - Financials",
 * a quarterly listing on its own endpoint; its March-quarter filings carry the
 * full year in the same `FourD` context. A lender's filing (Division III)
 * also yields its closing balance-sheet subtotals.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  extractAnnualHeadline,
  extractLenderBalanceSheet,
  parseXbrlInstance,
  type AnnualContextMethod,
  type AnnualHeadline,
  type LenderBalanceSheet,
} from "../../src/engine/filings/xbrlInstance";
import { annualListingUrl, archiveName, curl, mergeHeldFilings, INTEGRATED_REFERER, integratedListingUrl, isXbrl, listedFilings, recordsByArchiveName, RESULTS_REFERER, sleep, type NseIntegratedRow, type NseResultRow } from "./nse";

const ROOT = resolve(fileURLToPath(new URL(".", import.meta.url)), "../..");
const arg = (name: string) => process.argv.find((a) => a.startsWith(`--${name}=`))?.split("=")[1] ?? null;
const symbols = (arg("symbols") ?? "").split(",").map((s) => s.trim()).filter(Boolean);
const delayMs = Number(arg("delay-ms") ?? 1500);
/** Rewrite a ledger on the basis the listings now offer when it differs from the ledger's (a company that sold its last subsidiary, or bought its first). */
const acceptBasisChange = process.argv.includes("--accept-basis-change");
/** Rewrite the ledger from the listings alone, dropping held filings this run did not read (a withdrawn or misattributed filing). */
const dropUnlisted = process.argv.includes("--drop-unlisted");
if (!symbols.length) throw new Error("--symbols=ITC,TCS is required");

export interface AsFiledRecord {
  fiscalYearEnd: string;
  filingDate: string;
  consolidated: boolean;
  audited: boolean;
  xbrlUrl: string;
  extraction: AnnualContextMethod;
  /** ₹ crore, as reported in that filing. */
  headline: AnnualHeadline;
  /** A lender's closing balance-sheet subtotals (₹ crore), when the filing is in that format. */
  lenderBalanceSheet?: LenderBalanceSheet;
}

/** Symbols whose listings could not be read: their as-filed.json is left as it was. */
const unlisted: string[] = [];

for (const symbol of symbols) {
  const dir = join(ROOT, "data", "filings", symbol);
  const rawDir = join(dir, "raw");
  mkdirSync(rawDir, { recursive: true });
  const referer = RESULTS_REFERER;
  const ledger = join(dir, "as-filed.json");
  const held = recordsByArchiveName(existsSync(ledger) ? (JSON.parse(readFileSync(ledger, "utf8")) as { records: AsFiledRecord[] }).records : []);
  let rows: NseResultRow[];
  try {
    rows = JSON.parse(curl(annualListingUrl(symbol), referer)) as NseResultRow[];
  } catch (error) {
    console.log(`${symbol}: listing failed — ${error instanceof Error ? error.message.split("\n")[0] : String(error)}`);
    unlisted.push(symbol);
    continue;
  }
  // The integrated listing is quarterly: its March-quarter filings are the
  // annual results from FY2025 on. Without it the rewrite below would drop
  // every year filed since, so the ledger is left as it was.
  let integrated: NseIntegratedRow[];
  try {
    sleep(delayMs);
    integrated = (JSON.parse(curl(integratedListingUrl(symbol), INTEGRATED_REFERER)) as { data?: NseIntegratedRow[] }).data ?? [];
  } catch (error) {
    console.log(`${symbol}: integrated listing failed, as-filed.json left as it was — ${error instanceof Error ? error.message.split("\n")[0] : String(error)}`);
    unlisted.push(symbol);
    continue;
  }
  const filings = listedFilings(rows, integrated);
  // NSE answers a symbol it does not know (one it has renamed, say) with an
  // empty listing, not an error: filings on record do not stop being filed.
  if (!filings.length && held.size) {
    console.log(`${symbol}: the listings name no filing and the ledger holds ${held.size}; as-filed.json left as it was`);
    unlisted.push(symbol);
    continue;
  }
  // A company without subsidiaries (e.g. Nestlé India) files standalone only;
  // its standalone results ARE its group results.
  const hasConsolidated = filings.some((f) => f.consolidated);
  // A ledger of consolidated filings that the listings now offer only
  // standalone is more likely a listing answered in part than a company that
  // lost its subsidiaries: rewriting it would drop every consolidated year.
  // The reverse holds too: a standalone ledger whose listings now name a
  // consolidated filing would lose every standalone year to the basis filter.
  const heldBases = new Set([...held.values()].map((r) => r.consolidated));
  if (held.size && !acceptBasisChange && !heldBases.has(hasConsolidated)) {
    console.log(`${symbol}: the listings offer ${hasConsolidated ? "consolidated" : "only standalone"} filings and the ledger holds ${hasConsolidated ? "standalone" : "consolidated"} ones; as-filed.json left as it was (pass --accept-basis-change if the company's basis really changed)`);
    unlisted.push(symbol);
    continue;
  }
  const consolidated = filings.filter((f) => (hasConsolidated ? f.consolidated : true));
  const records: AsFiledRecord[] = [];
  for (const filing of consolidated) {
    const file = join(rawDir, archiveName(filing.xbrl!));
    // A filing that cannot be read now keeps the record the ledger already holds.
    const keepHeld = () => {
      const record = held.get(archiveName(filing.xbrl!));
      if (record) records.push(record);
      return record ? "; kept the record already held" : "";
    };
    let xml: string;
    if (existsSync(file)) {
      xml = readFileSync(file, "utf8");
    } else {
      sleep(delayMs);
      try {
        xml = curl(filing.xbrl!, referer);
      } catch (error) {
        console.log(`${symbol} ${filing.fiscalYearEnd}: download failed — ${error instanceof Error ? error.message.split("\n")[0] : String(error)}${keepHeld()}`);
        continue;
      }
      // Cached only once it is an instance: an archive's HTML error page,
      // cached, was never fetched again (L&T's July 2025 revision).
      if (isXbrl(xml)) writeFileSync(file, xml);
    }
    if (!isXbrl(xml)) {
      console.log(`${symbol} ${filing.fiscalYearEnd}: not an XBRL instance (blocked or moved); skipped${keepHeld()}`);
      continue;
    }
    const instance = parseXbrlInstance(xml);
    const { headline, method } = extractAnnualHeadline(instance, filing.fiscalYearEnd);
    const lenderBalanceSheet = extractLenderBalanceSheet(instance, filing.fiscalYearEnd);
    records.push({
      fiscalYearEnd: filing.fiscalYearEnd,
      filingDate: filing.filingDate,
      consolidated: filing.consolidated,
      audited: filing.audited,
      xbrlUrl: filing.xbrl!,
      extraction: method,
      headline,
      ...(lenderBalanceSheet ? { lenderBalanceSheet } : {}),
    });
  }
  // A held filing this run did not read stays, on this ledger's basis, read
  // again from its cached instance where there is one so every filing comes
  // from the same extractor, unless today's extractor finds no full year in it.
  const merged = mergeHeldFilings(records, dropUnlisted ? [] : [...held.values()], hasConsolidated);
  for (const conflict of merged.conflicts) console.log(`${symbol}: one archive in both listings, kept the full-year reading — ${conflict}`);
  records.length = 0;
  let reread = 0;
  for (const record of merged.records) {
    if (!merged.kept.includes(record)) {
      records.push(record);
      continue;
    }
    const cached = join(rawDir, archiveName(record.xbrlUrl));
    const xml = existsSync(cached) ? readFileSync(cached, "utf8") : null;
    if (xml == null || !isXbrl(xml)) {
      records.push(record);
      continue;
    }
    const instance = parseXbrlInstance(xml);
    const { headline, method } = extractAnnualHeadline(instance, record.fiscalYearEnd);
    if (method === "none" && record.extraction !== "none") {
      records.push(record);
      continue;
    }
    // A lender balance sheet today's extractor no longer finds keeps the one held.
    const lenderBalanceSheet = extractLenderBalanceSheet(instance, record.fiscalYearEnd) ?? record.lenderBalanceSheet;
    const { lenderBalanceSheet: _held, ...rest } = record;
    records.push({ ...rest, extraction: method, headline, ...(lenderBalanceSheet ? { lenderBalanceSheet } : {}) });
    reread += 1;
  }
  if (merged.kept.length) {
    console.log(`${symbol}: kept ${merged.kept.length} filing(s) the ledger held and this run did not read in full (${reread} read again from the cached instance; --drop-unlisted drops them):`);
    for (const record of merged.kept) console.log(`  ${record.fiscalYearEnd} ${archiveName(record.xbrlUrl)} filed ${record.filingDate}`);
  }
  records.sort((a, b) => a.fiscalYearEnd.localeCompare(b.fiscalYearEnd) || a.filingDate.localeCompare(b.filingDate));
  writeFileSync(ledger, JSON.stringify({ symbol, source: "NSE corporates-financial-results (Annual) and integrated-filing-results (March quarter), Consolidated", records }, null, 1) + "\n");
  console.log(`${symbol}: ${records.length} consolidated annual filings (${records.filter((r) => r.extraction === "none").length} without a full-year context)`);
  sleep(delayMs);
}

// No listing read at all is the source gone, not "nothing filed" (NSE moved
// host in November 2026 and every listing came back empty).
if (unlisted.length === symbols.length) {
  console.error(`No listing could be read for any of ${symbols.length} symbols: nothing was refreshed.`);
  process.exit(1);
}
