import { describe, expect, it } from "vitest";
import { archiveName, mergeHeldFilings, recordsByArchiveName } from "../filings/nse";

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

describe("mergeHeldFilings", () => {
  const rec = (fiscalYearEnd: string, xbrlUrl: string, extraction = "id-convention", consolidated = true, filingDate = fiscalYearEnd) =>
    ({ fiscalYearEnd, xbrlUrl, extraction, consolidated, filingDate });
  const held = ["2021", "2022", "2023", "2024", "2025", "2026"].map((y) => rec(`${y}-03-31`, `https://a/ANNUAL_${y}.xml`));
  const years = (records: readonly { fiscalYearEnd: string }[]) => records.map((r) => r.fiscalYearEnd).sort();

  it("keeps every held filing the run did not read", () => {
    // The annual listing came back empty and the integrated one named FY2025–26
    // under new archives: the rewrite kept FY2025–26 and dropped FY2021–24.
    const fresh = [rec("2025-03-31", "https://b/INTEGRATED_25.xml"), rec("2026-03-31", "https://b/INTEGRATED_26.xml")];
    const merged = mergeHeldFilings(fresh, held, true);
    expect(years(merged.kept)).toEqual(years(held));
    expect(merged.records).toHaveLength(8);
  });

  it("keeps a year's original filing when only its revision is listed", () => {
    // The scorer reads each year's first filing, so dropping the original would
    // move scoring onto the revised figures.
    const original = rec("2025-03-31", "https://a/ANNUAL_2025.xml", "id-convention", true, "2025-05-02");
    const revision = rec("2025-03-31", "https://b/REVISED_2025.xml", "id-convention", true, "2025-07-10");
    const merged = mergeHeldFilings([revision], [original, revision], true);
    expect(merged.records).toEqual([revision, original]);
  });

  it("keeps the held full-year record of a filing read now without one", () => {
    const now = rec("2024-03-31", "https://b/ANNUAL_2024.xml", "none");
    const merged = mergeHeldFilings([now], held, true);
    expect(merged.records.filter((r) => r.fiscalYearEnd === "2024-03-31")).toEqual([held[3]]);
  });

  it("lets a filing listed under a corrected year replace its misdated record", () => {
    const misdated = rec("2024-12-31", "https://a/ANNUAL_X.xml");
    const corrected = rec("2025-03-31", "https://b/ANNUAL_X.xml");
    expect(mergeHeldFilings([corrected], [misdated], true).records).toEqual([corrected]);
  });

  it("does not swap a filing listed under a corrected year back to its misdated record", () => {
    const misdated = rec("2024-12-31", "https://a/ANNUAL_X.xml");
    const corrected = rec("2025-03-31", "https://b/ANNUAL_X.xml", "none");
    expect(mergeHeldFilings([corrected], [misdated], true).records).toEqual([corrected]);
  });

  it("does not keep a held filing without a full year beside a usable record for its year", () => {
    // It was filed first, so it would shadow the usable record as the year's first filing.
    const empty = rec("2025-03-31", "https://a/ANNUAL_2025.xml", "none", true, "2025-05-02");
    const usableNow = rec("2025-03-31", "https://b/INTEGRATED_2025.xml", "id-convention", true, "2025-05-03");
    expect(mergeHeldFilings([usableNow], [empty], true).records).toEqual([usableNow]);
  });

  it("writes a filing both listings name once", () => {
    const now = rec("2024-03-31", "https://b/ANNUAL_2024.xml", "none");
    const merged = mergeHeldFilings([now, { ...now }], held, true);
    expect(merged.records.filter((r) => r.fiscalYearEnd === "2024-03-31")).toEqual([held[3]]);
    expect(merged.kept.filter((r) => r.fiscalYearEnd === "2024-03-31")).toHaveLength(1);
  });

  it("takes the full-year reading of an archive both listings name under different years, and reports it", () => {
    const annual = rec("2025-03-31", "https://a/X.xml");
    const integrated = rec("2024-12-31", "https://b/X.xml", "none");
    const merged = mergeHeldFilings([integrated, annual], [], true);
    expect(merged.records).toEqual([annual]);
    expect(merged.conflicts).toHaveLength(1);
  });

  it("keeps no record on the other basis, so standalone filings do not join a consolidated ledger", () => {
    const standalone = held.map((r) => ({ ...r, consolidated: false }));
    expect(mergeHeldFilings([], standalone, true).kept).toEqual([]);
    expect(mergeHeldFilings([], standalone, false).kept).toHaveLength(6);
  });
});
