/**
 * The price-dependent models, at a pinned close.
 *
 * The audit harness and the parity harness run every company without a market
 * price, so the reverse DCF, the Monte Carlo reverse DCF, EV/EBITDA, the EPV and
 * scenario margins of safety and the signal are null in every audited run. Three
 * PRs changed those models (#576, #595, #596), and no CI check could see any of
 * them. This spec runs four library companies through the app's run at their
 * NSE closing price, and pins what those models report.
 *
 * Each company takes a different path through the equity bridges:
 *   - Asian Paints: net cash, a clean run.
 *   - M&M: a carved lending arm, whose stake the price carries.
 *   - Grasim: a minority claim of 29% of market cap, and a carved arm.
 *   - Tata Steel: net debt above the market value of the equity.
 *
 * The closes are NSE bhavcopy closing prices on 2026-12-24, the date of the
 * pinned market packs, so the run's clock and the quote's date agree. The
 * quote is labelled stale because it is a pin, not a live overlay.
 *
 * A change to any of these models changes the snapshot. So does a re-pin of
 * the market packs, because it moves ke. When the change is intended,
 * re-record it with
 *   npx vitest run src/engine/__tests__/pricedModels.spec.ts -u
 * and say in the PR what moved and why. The run's clock stays the packs'
 * vintage: a clock before the packs' own dates would refuse them.
 *
 * Grasim's base card reads 0 at the price date. That is the current design,
 * not an error in this spec. Its residual earnings and residual operating
 * income differ by 200% and no kw reconciles them, so the base card keeps
 * their midpoint (−₹55) and says so, and carrying a negative value to the
 * price date floors it at zero (limited liability).
 *
 * @vitest-environment node
 */
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { runLibraryCompany } from "../../../scripts/lib/libraryCompanyRun";
import type { LibraryCompany } from "../../components/data-entry/companyRegistry";
import type { LiveMarketDataSnapshot } from "../marketData";
import { ACTIVE_MARKET_PACKS, packVintage } from "../marketPacks";
import type { ValuationCommandCenterOutput } from "../valuationCommandCenter/types";

const PROJECT_ROOT = resolve(__dirname, "../../..");
const registry = JSON.parse(readFileSync(join(PROJECT_ROOT, "public/data/companies/registry.json"), "utf-8")) as LibraryCompany[];

const CLOSE_DATE = "2026-12-24";
/** NSE bhavcopy closing prices, ₹ per share, on CLOSE_DATE. */
const CLOSES: Record<string, number> = {
  ASIANPAINT: 2470,
  "M&M": 3442,
  GRASIM: 3123.4,
  TATASTEEL: 158.41,
};

function pinnedQuote(ticker: string, price: number, now: Date): LiveMarketDataSnapshot {
  return {
    symbol: ticker,
    provider: "nse-bhavcopy",
    // Read at the run's clock, so the quote is not dated after the run.
    fetchedAt: now.toISOString(),
    price,
    previousClose: null,
    changePct: null,
    marketCap: null,
    enterpriseValue: null,
    sharesOutstanding: null,
    riskFreeRate: null,
    priceAsOf: CLOSE_DATE,
    rateAsOf: null,
    freshness: "stale",
    sourceSummary: `NSE bhavcopy close on ${CLOSE_DATE}, pinned for the priced-models spec`,
    warnings: [],
    history: null,
  };
}

/** Eight significant figures: enough to see any model change, not a last-bit difference in Math.pow. */
function round(value: number | null | undefined): number | null {
  if (value == null || !Number.isFinite(value)) return null;
  return Number(value.toPrecision(8));
}

function pricedOutputs(cc: ValuationCommandCenterOutput, rung: string | undefined) {
  return {
    rung: rung ?? null,
    marketPrice: round(cc.marketPrice),
    priceDate: cc.marketContext.priceDate,
    yearsToPriceDate: round(cc.marketContext.yearsToPriceDate),
    sharesAtValuationDate: round(cc.marketContext.sharesAtValuationDate),
    // marginOfSafetyPct is 1 − price / value, a fraction on the value (−143 is a
    // value 1/144 of the price); upsidePct and the signal's upside are on the price.
    scenarios: cc.scenarios.map((card) => ({
      key: card.key,
      valueAtPriceDate: round(card.valueAtPriceDate),
      marginOfSafetyPct: round(card.marginOfSafetyPct),
    })),
    reverseDcf: {
      // Today's price with any carved arm's stake taken out (the reverse DCF
      // brings it back to the valuation date before solving).
      industrialPrice: round(cc.marketImpliedExpectations.marketPrice),
      impliedOwnerEarningsGrowth: round(cc.reverseDcf.impliedOwnerEarningsGrowth),
      impliedGrowthOutsideSearch: cc.reverseDcf.impliedGrowthOutsideSearch ?? null,
      impliedTerminalROIC: round(cc.reverseDcf.impliedTerminalROIC),
      impliedKE: round(cc.reverseDcf.impliedKE),
    },
    reverseDcfMonteCarlo: cc.reverseDcfMonteCarlo
      ? {
          impliedGrowthP5: round(cc.reverseDcfMonteCarlo.impliedGrowthP5),
          impliedGrowthP50: round(cc.reverseDcfMonteCarlo.impliedGrowthP50),
          impliedGrowthP95: round(cc.reverseDcfMonteCarlo.impliedGrowthP95),
          convergedPaths: cc.reverseDcfMonteCarlo.convergedPaths,
        }
      : null,
    evEbitda: {
      enterpriseValue: round(cc.evEbitda.enterpriseValue),
      evEbitdaCompany: round(cc.evEbitda.evEbitdaCompany),
    },
    epvMarginOfSafety: round(cc.epv?.marginOfSafety),
    signal: {
      state: cc.signal.state,
      baseUpsidePct: round(cc.signal.baseUpsidePct),
      stressUpsidePct: round(cc.signal.stressUpsidePct),
      opportunityScore: round(cc.signal.opportunityScore),
    },
  };
}

describe("price-dependent models at a pinned close", () => {
  const now = new Date(`${packVintage(ACTIVE_MARKET_PACKS)}T00:00:00.000Z`);

  it("runs on the packs' date, so the close is not ahead of the run", () => {
    expect(packVintage(ACTIVE_MARKET_PACKS)! >= CLOSE_DATE).toBe(true);
  });

  for (const [ticker, close] of Object.entries(CLOSES)) {
    it(`${ticker} at ₹${close}`, async () => {
      const company = registry.find((entry) => entry.ticker === ticker);
      expect(company, `${ticker} is in the registry`).toBeDefined();
      const state = await runLibraryCompany(PROJECT_ROOT, company!, { now, marketSnapshot: pinnedQuote(ticker, close, now) });
      expect(state.status).toBe("ready");
      if (state.status !== "ready") return;
      const cc = state.result.materialization?.commandCenter as ValuationCommandCenterOutput | null | undefined;
      expect(cc, `${ticker} has a command center`).toBeTruthy();
      // The run was priced at the pin, not left without a price.
      expect(cc!.marketPrice).toBe(close);
      const outputs = pricedOutputs(cc!, state.result.run?.trustEnvelope?.rigor?.currentLevel);
      await expect(`${JSON.stringify(outputs, null, 2)}\n`).toMatchFileSnapshot(`./__snapshots__/pricedModels/${ticker.replace(/[^A-Z0-9]/gi, "_")}.json`);
    }, 120_000);
  }
});
