/**
 * The expected return, the valuation layers and the conglomerate discount set
 * the price against the latest year-end's book, NOA and segment values. A
 * later quote is brought back to that year-end first, and the panels say so.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import PenmanExpectedReturnPanel from "../PenmanExpectedReturnPanel";
import AdvancedSegmentPanel from "../AdvancedSegmentPanel";
import { computePenmanExpectedReturn } from "../../../engine/penmanExpectedReturn";
import type { ConglomerateDiscountResult } from "../../../engine/capitalAllocationEngine";
import type { RecastPeriod } from "../../../engine/types";

const periods = [10000, 11000, 12100].map((noa, i) => ({
  period_end: `${2023 + i}-03-31`,
  ratios: { RNOA: 0.2 },
  bs: { NOA: noa, NFO: 2000, CSE: 10000 },
  is: { Sales: 2 * noa },
})) as unknown as RecastPeriod[];
const basis = { quoted: 1350, yearEnd: 1209.82, yearsToPriceDate: 1.5 };

describe("market-facing panels name the price they use", () => {
  it("says the expected return is on the year-end price, brought back from the quote", () => {
    const penmanReturn = computePenmanExpectedReturn(periods, 0.12, 0.6, basis.yearEnd, 10);
    const html = renderToStaticMarkup(<PenmanExpectedReturnPanel penmanReturn={penmanReturn} accountingAnchor={null} priceBasis={basis} />);
    expect(html).toContain("Priced at ₹1209.82 at the year-end: the ₹1350.00 quote, 1.5 years later");
    expect(html).toContain("sales 10.0%");
    // Undated, there is nothing to say.
    expect(renderToStaticMarkup(<PenmanExpectedReturnPanel penmanReturn={penmanReturn} accountingAnchor={null} priceBasis={{ ...basis, yearEnd: 1350, yearsToPriceDate: 0 }} />)).not.toContain("Priced at");
  });

  it("says the conglomerate discount sets the year-end segment values against the year-end price", () => {
    const discount = { verdict: "discount", discountPct: 12, narrative: "" } as unknown as ConglomerateDiscountResult;
    const html = renderToStaticMarkup(<AdvancedSegmentPanel segmentRNOA={null} capitalAllocation={null} conglomerateDiscount={discount} priceBasis={basis} />);
    expect(html).toContain("Market value at ₹1209.82 a share, the ₹1350.00 quote 1.5 years later");
  });
});
