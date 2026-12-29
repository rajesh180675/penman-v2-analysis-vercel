import { describe, expect, it } from "vitest";
import { archiveName, heldYearsWithoutRecord, recordsByArchiveName } from "../filings/nse";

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

describe("heldYearsWithoutRecord", () => {
  const held = ["2021-03-31", "2022-03-31", "2023-03-31", "2024-03-31", "2025-03-31", "2026-03-31"]
    .map((fiscalYearEnd) => ({ fiscalYearEnd, consolidated: true, xbrlUrl: `${fiscalYearEnd}.xml` }));

  it("keeps every held year the rewrite read nothing for", () => {
    // The annual listing came back empty and the integrated one named FY2025–26:
    // the rewrite kept FY2025–26 and dropped FY2021–24, the years FY2025 core
    // income is judged against.
    const recorded = new Set(["2025-03-31", "2026-03-31"]);
    expect(heldYearsWithoutRecord(held, recorded, true).map((r) => r.fiscalYearEnd)).toEqual(["2021-03-31", "2022-03-31", "2023-03-31", "2024-03-31"]);
  });

  it("keeps a year that is listed but whose filing could not be read", () => {
    // FY2025 is listed under a new archive name whose download failed, so the
    // rewrite has no FY2025 record, though the listing names the year.
    const recorded = new Set(["2026-03-31"]);
    expect(heldYearsWithoutRecord(held, recorded, true).map((r) => r.fiscalYearEnd)).toContain("2025-03-31");
  });

  it("keeps nothing for a year the rewrite read again, so a revised filing replaces it", () => {
    expect(heldYearsWithoutRecord(held, new Set(held.map((r) => r.fiscalYearEnd)), true)).toEqual([]);
  });

  it("keeps no record on the other basis, so standalone years do not join a consolidated ledger", () => {
    const standalone = held.map((r) => ({ ...r, consolidated: false }));
    expect(heldYearsWithoutRecord(standalone, new Set(["2025-03-31"]), true)).toEqual([]);
    expect(heldYearsWithoutRecord(standalone, new Set(["2025-03-31"]), false)).toHaveLength(5);
  });
});
