import { describe, expect, it } from "vitest";
import { archiveName, heldYearsNotListed, recordsByArchiveName } from "../filings/nse";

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

describe("heldYearsNotListed", () => {
  const held = ["2021-03-31", "2022-03-31", "2023-03-31", "2024-03-31", "2025-03-31", "2026-03-31"].map((fiscalYearEnd) => ({ fiscalYearEnd, xbrlUrl: `${fiscalYearEnd}.xml` }));

  it("keeps every held year when the annual listing comes back empty and the integrated one names FY2025 on", () => {
    // The rewrite was rebuilt from the listings alone: it kept FY2025–26 and
    // dropped FY2021–24, the years FY2025 core income is judged against.
    const listed = new Set(["2025-03-31", "2026-03-31"]);
    expect(heldYearsNotListed(held, listed).map((r) => r.fiscalYearEnd)).toEqual(["2021-03-31", "2022-03-31", "2023-03-31", "2024-03-31"]);
  });

  it("keeps nothing for a year the listings still name, so a re-read filing replaces it", () => {
    const listed = new Set(held.map((r) => r.fiscalYearEnd));
    expect(heldYearsNotListed(held, listed)).toEqual([]);
  });
});
