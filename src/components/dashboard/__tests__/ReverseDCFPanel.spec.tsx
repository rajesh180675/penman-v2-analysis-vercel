/**
 * The price decomposition bar draws the price as three parts. It is drawn
 * only when they are one: Nestlé's five years of growth at its historical
 * rate is worth 6.6× its price, and a bar segment that wide (or a negative
 * one, where growth destroys value) is not a split of the price.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import ReverseDCFPanel from "../ReverseDCFPanel";
import type { ReverseDCFResult } from "../../../engine/reverseDCF";

function result(noGrowthValue: number, nearTermGrowth: number, marketPrice: number, quoted = marketPrice, yearsToPriceDate = 0): ReverseDCFResult {
  const longTermGrowth = Math.max(0, marketPrice - noGrowthValue - nearTermGrowth);
  return {
    impliedGrowth: 0.1, impliedRNOA: 0.2, impliedFade: 0.6, impliedCAP: 10,
    saturated: { impliedGrowth: false, impliedRNOA: false, impliedFade: false, any: false },
    historicalGrowth: 0.1, historicalGrowthBasis: "sales", historicalRNOA: 0.2, sustainableGrowth: 0.1,
    growthGap: 0, rnoaGap: 0, verdict: "reasonable",
    priceDecomposition: {
      noGrowthValue, nearTermGrowth, longTermGrowth,
      noGrowthPct: noGrowthValue / marketPrice,
      nearTermPct: nearTermGrowth / marketPrice,
      longTermPct: longTermGrowth / marketPrice,
    },
    sensitivity: { priceAt10PctGrowth: 0, priceAt15PctGrowth: 0, priceAt20PctGrowth: 0, priceAtHistoricalGrowth: 0, priceAtZeroGrowth: 0 },
    marketPrice: quoted, priceAtValuationDate: marketPrice, yearsToPriceDate, costOfCapital: 0.1, omega: 0.6, narrative: "",
  };
}

describe("ReverseDCFPanel price decomposition", () => {
  it("draws the bar when the parts split the price", () => {
    const html = renderToStaticMarkup(<ReverseDCFPanel reverseDCF={result(400, 100, 1000)} />);
    expect(html).toContain("width:40%");
    expect(html).toContain("width:10%");
    expect(html).toContain("width:50%");
    expect(html).not.toContain("remainder");
  });

  it("gives rupee values, not a bar, when near-term growth is worth more than the price", () => {
    const html = renderToStaticMarkup(<ReverseDCFPanel reverseDCF={result(438, 8514, 1281.5)} />);
    expect(html).not.toMatch(/width:\d{3,}/);
    expect(html).toContain("₹438");
    expect(html).toContain("₹8514");
    expect(html).toContain("₹-7671");
    expect(html).toContain("implies growth below history");
  });

  it("gives rupee values when growth subtracts value", () => {
    const html = renderToStaticMarkup(<ReverseDCFPanel reverseDCF={result(338, -240, 1228.8)} />);
    expect(html).not.toContain("width:-");
    expect(html).toContain("subtracts value");
  });

  it("splits the price at the year-end, and says which price it is", () => {
    // Quoted at ₹1,170 eighteen months on, the price is ₹1,000 at the year-end
    // the parts are valued at; they split that one.
    const html = renderToStaticMarkup(<ReverseDCFPanel reverseDCF={result(400, 100, 1000, 1170, 1.5)} />);
    expect(html).toContain("width:40%");
    expect(html).toContain("₹1000.00 at the year-end, from ₹1170.00 quoted 1.5 years later");
    expect(html).toContain("at the year-end (the quoted price is 1.5 years later)");
    // A quote weeks after the year-end reads in days, not "0.0 years".
    expect(renderToStaticMarkup(<ReverseDCFPanel reverseDCF={result(400, 100, 1000, 1004, 10 / 365.25)} />)).toContain("quoted 10 days later");
    expect(renderToStaticMarkup(<ReverseDCFPanel reverseDCF={result(400, 100, 1000, 1030, 0.25)} />)).toContain("quoted 3 months later");
  });

  it("gives rupee values when the no-growth value is below zero", () => {
    const html = renderToStaticMarkup(<ReverseDCFPanel reverseDCF={result(-368, 10, 3123.4)} />);
    expect(html).not.toContain("width:-");
    expect(html).toContain("no-growth value is below zero");
  });
});
