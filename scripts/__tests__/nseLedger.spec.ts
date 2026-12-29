import { describe, expect, it } from "vitest";
import { archiveName, mergeHeldYears, recordsByArchiveName } from "../filings/nse";

describe("recordsByArchiveName", () => {
  const held = [
    { xbrlUrl: "https://nsearchives.nseindia.com/corporate/xbrl/INTEGRATED_FILING_INDAS_1712401_WEB.xml", periodEnd: "2026-06-30" },
    { xbrlUrl: "https://nsearchives.nseindia.com/corporate/xbrl/INTEGRATED_FILING_INDAS_1757301_WEB.xml", periodEnd: "2026-09-30" },
  ];

  it("finds the record a ledger holds for a filing, whichever host the listing names", () => {
    // NSE moved its archive from nseindia.com to nseindia.in in November 2026; the file names did not change.
    const listed = "https://nsearchives.nseindia.in/corporate/xbrl/INTEGRATED_FILING_INDAS_1757301_WEB.xml";
    expect(recordsByArchiveName(held).get(archiveName(listed))).toBe(held[1]);
  });

  it("holds nothing for a filing the ledger never read", () => {
    expect(recordsByArchiveName(held).get("INTEGRATED_FILING_INDAS_9999999_WEB.xml")).toBeUndefined();
    expect(recordsByArchiveName([]).size).toBe(0);
  });
});

describe("mergeHeldYears", () => {
  const rec = (fiscalYearEnd: string, extraction = "four-d", consolidated = true, xbrlUrl = `${fiscalYearEnd}.xml`) => ({ fiscalYearEnd, extraction, consolidated, xbrlUrl });
  const held = ["2021-03-31", "2022-03-31", "2023-03-31", "2024-03-31", "2025-03-31", "2026-03-31"].map((y) => rec(y));
  const years = (records: readonly { fiscalYearEnd: string }[]) => records.map((r) => r.fiscalYearEnd).sort();

  it("keeps every held year the run read nothing for", () => {
    // The annual listing came back empty and the integrated one named FY2025–26:
    // the rewrite kept FY2025–26 and dropped FY2021–24, the years FY2025 core
    // income is judged against.
    const merged = mergeHeldYears([rec("2025-03-31", "four-d", true, "new25.xml"), rec("2026-03-31", "four-d", true, "new26.xml")], held, true);
    expect(years(merged.records)).toEqual(years(held));
    expect(years(merged.kept)).toEqual(["2021-03-31", "2022-03-31", "2023-03-31", "2024-03-31"]);
  });

  it("keeps a listed year whose filing could not be read", () => {
    const merged = mergeHeldYears([rec("2026-03-31")], held, true);
    expect(years(merged.kept)).toContain("2025-03-31");
  });

  it("prefers a held full-year record to this run's record without a full-year context", () => {
    const merged = mergeHeldYears([rec("2024-03-31", "none", true, "new24.xml")], held, true);
    const fy24 = merged.records.filter((r) => r.fiscalYearEnd === "2024-03-31");
    expect(fy24).toEqual([held[3]]);
  });

  it("keeps this run's record without a full-year context when the ledger held nothing better", () => {
    const fresh = rec("2027-03-31", "none");
    expect(mergeHeldYears([fresh], held, true).records).toContain(fresh);
  });

  it("lets a year read again replace what was held, so a revised filing wins", () => {
    const revised = held.map((r) => ({ ...r, xbrlUrl: `rev-${r.fiscalYearEnd}.xml` }));
    const merged = mergeHeldYears(revised, held, true);
    expect(merged.kept).toEqual([]);
    expect(merged.records).toEqual(revised);
  });

  it("keeps no record on the other basis, so standalone years do not join a consolidated ledger", () => {
    const standalone = held.map((r) => ({ ...r, consolidated: false }));
    expect(mergeHeldYears([rec("2025-03-31")], standalone, true).kept).toEqual([]);
    expect(mergeHeldYears([rec("2025-03-31", "four-d", false)], standalone, false).kept).toHaveLength(5);
  });
});
