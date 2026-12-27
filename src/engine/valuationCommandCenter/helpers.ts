import { LiveMarketDataFreshness, MarketHistoryPoint } from "../marketData";
import { AnalysisStatusSummary } from "../analysisStatus";
import { ForecastPeriod, RecastPeriod, ValuationResult } from "../types";
import type { LegacyValuationPeriodInput } from "../forecastState/legacyAdapter";
import { resolveShareBasis, toPerShare } from "../shareCountTools";
import { SOTPResult } from "../sotpValuation";
import {
  IMPLIED_GROWTH_SEARCH_HIGH,
  IMPLIED_GROWTH_SEARCH_LOW,
  impliedGrowthOutsideSearch,
  solveImpliedKeFromOwnerEarnings,
  solveImpliedTerminalRoicFromValue,
  solveImpliedGrowthForTarget,
} from "./solvers";
import { formatPct, formatPerShare } from "./formatters";
import {
  ValuationScenarioCard,
  DcfCashFlowDiagnostics,
  NarrativeBandEntry,
  ReverseDcfDiagnostics,
  ValuationChecklist,
  ValuationMarketContext,
  ValuationBacktestPoint,
  ValuationBacktestSummary,
  ValuationSignalState,
} from "./types";

export function median(values: Array<number | null | undefined>) {
  const filtered = values.filter((value): value is number => value != null && Number.isFinite(value)).sort((a, b) => a - b);
  if (!filtered.length) return null;
  const middle = Math.floor(filtered.length / 2);
  return filtered.length % 2 === 0 ? (filtered[middle - 1]! + filtered[middle]!) / 2 : filtered[middle]!;
}

export function clamp(value: number, min: number, max: number) {
  return Math.min(Math.max(value, min), max);
}

export function annualizedReturn(from: number | null, to: number | null, years = 3) {
  if (from == null || to == null || from <= 0 || to <= 0) return null;
  return Math.pow(to / from, 1 / years) - 1;
}

/**
 * The annual return from buying at `price` if the price reaches the value in
 * `years`, while the value itself accrues at the cost of equity it was
 * discounted at (with dividends, V₀(1 + ke) = E[V₁ + d₁]). A price at value
 * earns ke. The rerating alone (annualizedReturn) is what was reported as the
 * "expected CAGR": a fairly priced stock read 0%, and TCS's stress case
 * −24.5% a year where its own discount rate puts it nearer −16%.
 */
export function expectedReturnToValue(price: number | null, value: number | null, ke: number, years = 3) {
  const rerating = annualizedReturn(price, value, years);
  return rerating == null ? null : (1 + ke) * (1 + rerating) - 1;
}

/** Years from one ISO date to a later one (actual / 365.25); 0 when `to` is not after `from`. */
export function yearsBetween(from: string, to: string): number {
  const days = (Date.parse(to.slice(0, 10)) - Date.parse(from.slice(0, 10))) / 86_400_000;
  return Number.isFinite(days) && days > 0 ? days / 365.25 : 0;
}

/**
 * Each forecast year's distributions to owners per share, by clean surplus:
 * d = CNI − ΔCSE (dividends and buybacks, less shares issued).
 */
export function forecastDividendsPerShare(
  forecast: readonly ForecastPeriod[],
  openingCse: number,
  shares: number | null,
): number[] {
  if (shares == null || !(shares > 0)) return [];
  return forecast.map((f, i) => (f.CNI_f - (f.CSE_f - (i === 0 ? openingCse : forecast[i - 1]!.CSE_f))) / shares);
}

/** The same, from valuation periods whose first is the anchor (adaptForecastCaseToLegacyValuation). */
export function valuationPeriodDividendsPerShare(
  periods: readonly LegacyValuationPeriodInput[],
  shares: number | null,
): number[] {
  if (shares == null || !(shares > 0)) return [];
  return periods.slice(1).map((period, i) => (period.is.CNI - (period.bs.CSE - periods[i]!.bs.CSE)) / shares);
}

/**
 * A value per share carried from its valuation date (the anchor year-end) to
 * the date of the price it is compared with. Under the model's own discounting
 * the value accrues at ke and falls by each year's distributions as they are
 * paid (V₁ = V₀(1 + ke) − d₁, distributions at each forecast year-end), so a
 * value as of 31 March 2025 set beside an October 2026 price is ~18 months
 * short of it: at 11% about 17%, less the year's distributions.
 *
 * Per share, only what is paid out comes off. A year the forecast raises
 * equity (clean surplus's negative distribution) is shares issued, at a fair
 * price neither a gain nor a loss to a share already held; added back, it made
 * NTPC's stress case, worth −₹1.95 a share, ₹17.57 by the price's date. And a
 * share is worth no less than nothing: below zero, the value is zero.
 */
export function carryValueToPriceDate(
  value: number | null,
  ke: number,
  years: number,
  dividendsPerShare: readonly number[],
): number | null {
  if (value == null || !Number.isFinite(value)) return null;
  let carried = value;
  let remaining = years;
  for (let year = 0; remaining >= 1; year += 1, remaining -= 1) {
    carried = carried * (1 + ke) - Math.max(dividendsPerShare[year] ?? 0, 0);
  }
  return Math.max(carried * Math.pow(1 + ke, remaining), 0);
}

/**
 * The inverse of carryValueToPriceDate: what a price at its own date is worth
 * at the valuation date, at ke, with the distributions paid in between added
 * back (P₀ = (P₁ + d₁) / (1 + ke)). A reverse DCF solves the valuation-date
 * fundamentals for the price; set against today's price unadjusted, a run
 * eighteen months behind its price reads the market as wanting ~17% more
 * than it does.
 */
export function discountPriceToValuationDate(
  price: number | null,
  ke: number,
  years: number,
  dividendsPerShare: readonly number[],
): number | null {
  if (price == null || !Number.isFinite(price)) return null;
  if (!(years > 0)) return price;
  const whole = Math.floor(years);
  let value = price / Math.pow(1 + ke, years - whole);
  for (let year = whole - 1; year >= 0; year -= 1) {
    value = (value + Math.max(dividendsPerShare[year] ?? 0, 0)) / (1 + ke);
  }
  return value;
}

/**
 * The industrial price at the valuation date: the whole price (on the
 * valuation's share count) brought back to that date, less the anchor-date
 * stake in assets outside the valued operations. A card adds that stake to its
 * anchor value and carries the total, so this is its inverse; taking the stake
 * off today's price first would discount the stake too.
 */
export function industrialPriceAtValuationDate(args: {
  readonly price: number | null;
  readonly nonOperatingPerShare: number;
  readonly ke: number;
  readonly years: number;
  readonly dividendsPerShare: readonly number[];
}): number | null {
  const total = discountPriceToValuationDate(args.price, args.ke, args.years, args.dividendsPerShare);
  return total != null ? total - args.nonOperatingPerShare : null;
}

/**
 * Today's share count over the count values are per share of: the quote's
 * count (absolute) against the anchor's (crore). The price is per share of
 * today's count, so a bonus or split since (Nestlé's 1:1 of 2025, 96.42 →
 * 192.83 crore) sets a value per old share against a price per new one. Null
 * without both, or outside 0.05–50×, which is not a count of the same shares.
 */
export function resolveShareCountChange(quotedSharesAbsolute: number | null | undefined, anchorSharesCr: number | null | undefined): number | null {
  if (quotedSharesAbsolute == null || !(quotedSharesAbsolute > 0) || anchorSharesCr == null || !(anchorSharesCr > 0)) return null;
  const change = quotedSharesAbsolute / 1e7 / anchorSharesCr;
  return change >= 0.05 && change <= 50 ? change : null;
}

/**
 * A value per share at the valuation date, on the anchor's count, put on the
 * price's basis: carried to the price's date at the base case's ke less its
 * payouts, and spread over today's count. The scenario cards carry their own
 * (valueAtPriceDate); this is for the points that are not a card, such as the
 * range's floor and ceiling. Unchanged without a price.
 */
export function valueOnPriceBasis(
  cc: {
    readonly marketPrice: number | null;
    readonly marketContext: { readonly yearsToPriceDate: number; readonly shareCountChange: number | null };
    readonly scenarios: readonly { readonly key: string; readonly assumptions: { readonly ke: number }; readonly dividendsPerShare: readonly number[] }[];
  },
  value: number | null,
): number | null {
  if (cc.marketPrice == null) return value;
  const years = cc.marketContext.yearsToPriceDate;
  const base = cc.scenarios.find((s) => s.key === "base");
  const carried = years > 0 && base ? carryValueToPriceDate(value, base.assumptions.ke, years, base.dividendsPerShare) : value;
  const change = cc.marketContext.shareCountChange;
  return carried != null && change != null ? carried / change : carried;
}

export function marginOfSafety(intrinsicPerShare: number | null, marketPrice: number | null) {
  if (intrinsicPerShare == null || marketPrice == null || intrinsicPerShare <= 0) return null;
  return 1 - marketPrice / intrinsicPerShare;
}

export function scoreFromRange(value: number, min: number, max: number) {
  if (!Number.isFinite(value)) return 0;
  return clamp((value - min) / Math.max(max - min, 1e-9), 0, 1);
}



export function computeCrossCheckSpread(valuation: ValuationResult) {
  const primaryValues = [
    valuation.perShare?.intrinsic_re_per_share ?? null,
    valuation.perShare?.intrinsic_reoi_per_share ?? null,
  ].filter((value): value is number => value != null && Number.isFinite(value));

  const crossCheckValues = [
    valuation.perShare?.intrinsic_fcff_per_share ?? null,
    valuation.perShare?.intrinsic_fcfe_per_share ?? null,
  ].filter((value): value is number => value != null && Number.isFinite(value));

  if (!primaryValues.length || !crossCheckValues.length) return null;
  return median(crossCheckValues)! - median(primaryValues)!;
}

export function buildNarrativeSpacePerShare(params: {
  targetPrice: number | null;
  kw: number;
  cse0: number;
  noaT: number;
  shares: number | null;
  normalizedGrowth: number;
}): NarrativeBandEntry[] {
  const { targetPrice, kw, cse0, noaT, shares, normalizedGrowth } = params;
  if (targetPrice == null || targetPrice <= 0 || noaT === 0 || shares == null || shares <= 0) return [];
  const results: NarrativeBandEntry[] = [];
  const roicMin = Math.max(kw - 0.05, -0.05);
  const roicMax = Math.max(kw + 0.30, 0.15);
  const roicStep = Math.min(0.05, (roicMax - roicMin) / 12);
  for (let roic = roicMin; roic <= roicMax; roic += roicStep) {
    const equityValue = cse0 + (roic - kw) * noaT / kw;
    const perShareValue = equityValue / shares;
    if (!Number.isFinite(perShareValue) || perShareValue <= 0) continue;
    if (Math.abs(perShareValue - targetPrice) / Math.max(targetPrice, 1) <= 0.10) {
      results.push({
        terminalROIC: Math.round(roic * 1000) / 1000,
        impliedGrowth: normalizedGrowth,
        intrinsicValue: Math.round(perShareValue * 100) / 100,
      });
    }
  }
  return results;
}

export function describeKeExpectation(impliedKe: number | null, ke: number) {
  if (impliedKe == null) return null;
  if (impliedKe > ke + 0.05) return "Market pricing implies a materially higher required return than the base cost of equity.";
  if (impliedKe < ke - 0.03) return "Market pricing implies a lower required return than the base cost of equity.";
  return "Market pricing implies a required return close to the base cost of equity.";
}

export function describeTerminalRoicExpectation(impliedTerminalROIC: number | null, kw: number) {
  if (impliedTerminalROIC == null) return null;
  if (impliedTerminalROIC > kw + 0.08) return "Market pricing assumes terminal returns meaningfully above the operating capital charge.";
  if (impliedTerminalROIC < kw) return "Market pricing assumes terminal returns below the operating capital charge.";
  return "Market pricing implies terminal returns close to the operating capital charge.";
}

export function extendExpectationLabel(base: string, additions: Array<string | null>) {
  const cleanAdditions = additions.filter((value): value is string => Boolean(value));
  return cleanAdditions.length ? `${base} ${cleanAdditions.join(" ")}` : base;
}




export function primaryValuationPerShare(valuation: ValuationResult) {
  return median([
    valuation.perShare?.intrinsic_re_per_share ?? null,
    valuation.perShare?.intrinsic_reoi_per_share ?? null,
  ]);
}

export function isSuspiciousCrossCheckSpread(spread: number | null) {
  return spread != null && Math.abs(spread) > 0.5;
}

export function crossCheckGuardSummary() {
  return "FCFF/FCFE cross-checks remain diagnostic only because they diverge materially from the primary RE / ReOI valuation family.";
}

export function deriveBaseGrowthPath(card: ValuationScenarioCard | null, fallback: number) {
  if (card?.scenario.drivers.sales_growth?.length) return card.scenario.drivers.sales_growth;
  return Array.from({ length: 5 }, () => fallback);
}

export function buildReverseDcfExpectation(args: {
  /** The industrial price at the valuation date (discountPriceToValuationDate), the date of the fundamentals it is solved against. */
  marketPrice: number | null;
  /**
   * The price as quoted, on the valuation's share count and including the
   * assets outside the valued operations (a carved arm's stake). The implied
   * ke is solved against it, carrying each candidate value forward at that
   * candidate ke: a price discounted once at the base ke is the wrong target
   * for any other.
   */
  priceDate?: {
    readonly price: number | null;
    readonly years: number;
    readonly dividendsPerShare: readonly number[];
    readonly nonOperatingPerShare: number;
  } | undefined;
  diagnostics: DcfCashFlowDiagnostics;
  baseCard: ValuationScenarioCard | null;
  keBase: number;
  /** The kw the base card's valuation settled on (S-9.4C). */
  kwBase: number;
  cse0: number;
  noaT: number;
  shares: number | null;
  normalizedGrowth: number;
  terminalGrowth: number;
}): ReverseDcfDiagnostics {
  const growthParams = {
    ownerEarningsPerShare: args.diagnostics.ownerEarningsPerShare,
    targetPrice: args.marketPrice,
    ke: args.keBase,
    terminalGrowth: args.terminalGrowth,
    normalizedGrowth: args.normalizedGrowth,
    horizon: deriveBaseGrowthPath(args.baseCard, args.normalizedGrowth).length,
    growthFadeAlpha: 0.7,
  };
  const impliedOwnerEarningsGrowth = solveImpliedGrowthForTarget(growthParams);
  const outsideSearch = impliedOwnerEarningsGrowth == null ? impliedGrowthOutsideSearch(growthParams) : null;

  const impliedTerminalROIC = solveImpliedTerminalRoicFromValue({
    targetPrice: args.marketPrice,
    shares: args.shares,
    cse0: args.cse0,
    noaT: args.noaT,
    kw: args.kwBase,
  });

  const priceDate = args.priceDate;
  const carryToPrice = priceDate != null && priceDate.years > 0 && priceDate.price != null;
  const impliedKE = solveImpliedKeFromOwnerEarnings({
    targetPrice: carryToPrice ? priceDate.price : args.marketPrice,
    ownerEarningsPerShare: args.diagnostics.ownerEarningsPerShare,
    growthPath: deriveBaseGrowthPath(args.baseCard, args.normalizedGrowth),
    terminalGrowth: args.terminalGrowth,
    toTarget: carryToPrice
      ? (value, ke) => carryValueToPriceDate(value + priceDate.nonOperatingPerShare, ke, priceDate.years, priceDate.dividendsPerShare)
      : undefined,
  });

  const reverseDcfDescription = describeExpectations(impliedOwnerEarningsGrowth, args.normalizedGrowth, outsideSearch, args.diagnostics.ownerEarningsPerShare);
  const crossCheckSpread = args.baseCard ? computeCrossCheckSpread(args.baseCard.valuation) : null;
  const expectationLabel = extendExpectationLabel(
    reverseDcfDescription.expectationLabel,
    [
      describeTerminalRoicExpectation(impliedTerminalROIC, args.kwBase),
      describeKeExpectation(impliedKE, args.keBase),
      isSuspiciousCrossCheckSpread(crossCheckSpread) ? crossCheckGuardSummary() : null,
    ],
  );

  return {
    impliedOwnerEarningsGrowth,
    impliedTerminalROIC,
    impliedKE,
    normalizedGrowthAnchor: args.normalizedGrowth,
    expectationLabel,
    narrativeSpace: buildNarrativeSpacePerShare({
      targetPrice: args.marketPrice,
      kw: args.kwBase,
      cse0: args.cse0,
      noaT: args.noaT,
      shares: args.shares,
      normalizedGrowth: args.normalizedGrowth,
    }),
    marketExpectationLabel: marketExpectationLabel(impliedOwnerEarningsGrowth, impliedTerminalROIC, impliedKE, args.keBase, args.normalizedGrowth, outsideSearch, args.diagnostics.ownerEarningsPerShare),
    spreadVsNormalizedGrowth: reverseDcfDescription.spreadVsNormalizedGrowth,
    impliedGrowthOutsideSearch: outsideSearch,
  } satisfies ReverseDcfDiagnostics;
}

export function primaryValueRange(cards: ValuationScenarioCard[]) {
  const values = cards.map((card) => card.intrinsicPerShare).filter((value): value is number => value != null && Number.isFinite(value));
  return {
    floorPerShare: values.length ? Math.min(...values) : null,
    ceilingPerShare: values.length ? Math.max(...values) : null,
  };
}

/**
 * SOTP equity value per share, after the conglomerate discount.
 *
 * `discountedSum` is a whole-entity (enterprise) figure, so the full
 * enterprise→**common** equity bridge is subtracted: net debt (NFO) *and*
 * the minority's claim. The repo's balance-sheet identity is
 * `NOA = CSE + NFO + MI` (`identityTests.ts:180`), so dropping the minority
 * leaves its share of the subsidiaries inside a number compared against a
 * share price that has no claim on it. `cashFlowDcf.ts` applies the same
 * `− NFO − minority` bridge for the same reason.
 *
 * Both operands are ₹ crore and `shares` is crore shares, so the quotient
 * is already ₹/share — no 1e7 (see `types/units.ts:96`).
 *
 * Callers must pass the NFO and the minority claim of the period the SOTP was
 * built at. That is the *anchor* period, which `resolveValuationReadiness`
 * moves off the newest period when the terminal one is contaminated
 * (`valuationPolicy.ts:145-166`); pairing this sum with a different period's
 * net debt mixes vintages.
 */
export function sotpEquityPerShare(
  sotp: SOTPResult,
  shareBasis: ReturnType<typeof resolveShareBasis>,
  nfo: number,
  minorityClaim: number,
): number | null {
  return toPerShare(sotp.discountedSum - nfo - minorityClaim, shareBasis.shares);
}

export function appendCrossCheckWarning(flags: string[], cards: ValuationScenarioCard[]) {
  const warnings = cards
    .map((card) => ({ key: card.key, spread: computeCrossCheckSpread(card.valuation) }))
    .filter((entry) => isSuspiciousCrossCheckSpread(entry.spread))
    .map((entry) => `${entry.key} FCFF/FCFE cross-checks diverge materially from primary RE / ReOI valuation.`);
  return warnings.length ? [...flags, ...warnings] : flags;
}

export function summaryWithCrossCheckWarning(summary: string, cards: ValuationScenarioCard[]) {
  return cards.some((card) => isSuspiciousCrossCheckSpread(computeCrossCheckSpread(card.valuation)))
    ? `${summary} ${crossCheckGuardSummary()}`
    : summary;
}

export function opportunityMetrics(card: ValuationScenarioCard | null, marketPrice: number | null) {
  // The card's value carried to the price's date: the one to set beside it.
  const primaryValue = card?.valueAtPriceDate ?? null;
  return {
    upsidePct: primaryValue != null && marketPrice != null && marketPrice > 0 ? (primaryValue - marketPrice) / marketPrice : null,
    marginOfSafetyPct: marginOfSafety(primaryValue, marketPrice),
    expectedCagr: card ? expectedReturnToValue(marketPrice, primaryValue, card.assumptions.ke, 3) : null,
    /** The rerating alone: the price reaching today's value, nothing accruing. */
    reratingCagr: annualizedReturn(marketPrice, primaryValue, 3),
  };
}
export function computeCashFlowDiagnostics(latest: RecastPeriod, prev: RecastPeriod | null, shares: number | null, maintenanceCapexShare: number, maintenanceDepFloor: number): DcfCashFlowDiagnostics {
  const cfo = latest.cf.CFO ?? 0;
  const depreciation = latest.is.operatingCostBridge?.depreciation ?? 0;
  const capex = Math.abs(latest.cf.Capex ?? 0);
  const salesGrowth = latest.ratios?.Sales_growth ?? 0;
  const cashConversionRatio = latest.ratios?.cash_conversion_ratio ?? null;
  const normalizedMaintenanceShare = clamp(
    maintenanceCapexShare
    + (cashConversionRatio != null && cashConversionRatio < 0.75 ? 0.08 : 0)
    + (salesGrowth > 0.12 ? -0.04 : salesGrowth < 0.03 ? 0.04 : 0),
    0.45,
    0.92,
  );
  const maintenanceCapex = Math.min(capex, Math.max(depreciation * maintenanceDepFloor, capex * normalizedMaintenanceShare));
  const growthCapex = Math.max(capex - maintenanceCapex, 0);
  const ownerEarningsTotal = cfo - maintenanceCapex;
  const ownerEarningsPerShare = shares && shares > 0 ? ownerEarningsTotal / shares : null;
  const owcLatest = (latest.bs.Inventory ?? 0) + (latest.bs.TradeReceivables ?? 0) - (latest.bs.TradePayables ?? 0);
  const owcPrev = prev ? (prev.bs.Inventory ?? 0) + (prev.bs.TradeReceivables ?? 0) - (prev.bs.TradePayables ?? 0) : owcLatest;
  const workingCapitalInvestment = Math.max(owcLatest - owcPrev, 0);
  const nopat = latest.is.OI;
  const totalReinvestment = growthCapex + workingCapitalInvestment;
  const reinvestmentRate = nopat > 0 ? totalReinvestment / nopat : null;
  const prevNopat = prev ? prev.is.OI : null;
  const deltaNoa = prev ? latest.bs.NOA - prev.bs.NOA : null;
  const incrementalRoic = prev && prevNopat != null && deltaNoa != null && Math.abs(deltaNoa) > 1
    ? (nopat - prevNopat) / deltaNoa
    : null;
  const maintenanceCapexShareOfCapex = capex > 0 ? maintenanceCapex / capex : null;

  return {
    ownerEarningsPerShare,
    ownerEarningsTotal,
    nopat,
    maintenanceCapex,
    growthCapex,
    workingCapitalInvestment,
    totalReinvestment,
    reinvestmentRate,
    incrementalRoic,
    cashConversionRatio,
    maintenanceCapexShareOfCapex,
    maintenanceCapexShareAssumption: normalizedMaintenanceShare,
  };
}

export function computeQualityScore(latest: RecastPeriod, analysisStatus?: AnalysisStatusSummary | null) {
  const piotroski = latest.quality?.piotroski_total ?? 5;
  const altman = latest.quality?.altman_zprime ?? 2.5;
  const beneish = latest.quality?.beneish_mscore ?? -2.2;
  const cashConversion = latest.ratios?.cash_conversion_ratio ?? 0.8;
  const separation = latest.bs.separationScore ?? latest.ratios?.separationScore ?? 70;
  const spread = latest.ratios?.SPREAD ?? latest.ratios?.CoreSPREAD ?? 0.03;
  const leverage = latest.ratios?.FLEV ?? 0.3;

  let score = 0;
  score += scoreFromRange(piotroski, 3, 9) * 30;
  score += scoreFromRange(altman, 1.6, 4) * 18;
  score += scoreFromRange(-beneish, 1.8, 3) * 12;
  score += scoreFromRange(cashConversion, 0.6, 1.1) * 15;
  score += scoreFromRange(separation, 55, 95) * 15;
  score += scoreFromRange(spread, 0, 0.14) * 7;
  score += scoreFromRange(0.9 - leverage, 0.1, 0.8) * 3;

  if (analysisStatus?.status === "guarded") score -= 6;
  if (analysisStatus?.status === "blocked") score -= 20;
  return clamp(score, 0, 100);
}

export function persistencePenalty(persistenceScore: number) {
  if (persistenceScore >= 75) return 0;
  if (persistenceScore >= 60) return 0.03;
  if (persistenceScore >= 45) return 0.07;
  return 0.12;
}

export function persistenceConvictionCap(persistenceScore: number): ValuationSignalState {
  if (persistenceScore >= 75) return "screaming-buy";
  if (persistenceScore >= 60) return "high-conviction";
  if (persistenceScore >= 45) return "interesting";
  return "watchlist";
}



export function describeExpectations(
  impliedGrowth: number | null,
  normalizedGrowth: number,
  outsideSearch: "above" | "below" | null = null,
  ownerEarningsPerShare: number | null = null,
) {
  if (impliedGrowth == null) {
    return {
      expectationLabel: ownerEarningsPerShare != null && ownerEarningsPerShare <= 0
        ? `Owner earnings are ${formatPerShare(ownerEarningsPerShare)} a share, not positive, so no growth path values the company at the price.`
        : outsideSearch === "above"
        ? `The price is above the value at ${formatPct(IMPLIED_GROWTH_SEARCH_HIGH, 0)} near-term owner-earnings growth, the most the reverse DCF searches: no growth path in range reaches it.`
        : outsideSearch === "below"
          ? `The price is below the value at a ${formatPct(-IMPLIED_GROWTH_SEARCH_LOW, 0)} annual owner-earnings decline, the steepest the reverse DCF searches.`
          : "Insufficient price or owner-earnings data for reverse DCF.",
      spreadVsNormalizedGrowth: null,
    };
  }
  const spread = impliedGrowth - normalizedGrowth;
  if (impliedGrowth < 0) {
    return {
      expectationLabel: "Market is pricing an outright owner-earnings decline.",
      spreadVsNormalizedGrowth: spread,
    };
  }
  if (impliedGrowth < normalizedGrowth * 0.7) {
    return {
      expectationLabel: "Market is pricing muted growth well below the sector-normal anchor.",
      spreadVsNormalizedGrowth: spread,
    };
  }
  if (impliedGrowth <= normalizedGrowth * 1.15) {
    return {
      expectationLabel: "Market pricing is close to a normalized sector growth path.",
      spreadVsNormalizedGrowth: spread,
    };
  }
  return {
    expectationLabel: "Market already prices an aggressive execution path.",
    spreadVsNormalizedGrowth: spread,
  };
}


/** Generate high-level label describing what the market is pricing. */
export function marketExpectationLabel(
  impliedGrowth: number | null,
  impliedROIC: number | null,
  impliedKE: number | null,
  ke: number,
  normalizedGrowth: number,
  outsideSearch: "above" | "below" | null = null,
  ownerEarningsPerShare: number | null = null,
) {
  if (impliedGrowth == null) {
    if (outsideSearch === "above") return "Priced above every growth path searched";
    if (outsideSearch === "below") return "Priced below the steepest decline searched";
    if (ownerEarningsPerShare != null && ownerEarningsPerShare <= 0) return "Owner earnings not positive — no growth implied";
    return "Insufficient data";
  }
  if (impliedGrowth < 0 && impliedROIC != null && impliedROIC < ke) return "Value trap — declining growth with poor returns";
  if (impliedGrowth > normalizedGrowth * 1.5 && impliedROIC != null && impliedROIC > 0.25) return "Aggressive growth + quality priced in";
  if (impliedGrowth <= normalizedGrowth * 0.5 && impliedKE != null && impliedKE > ke + 0.05) return "Market prices high risk, low growth";
  if (impliedGrowth > normalizedGrowth * 1.2) return "Growth priced in — execution risk high";
  if (impliedGrowth < normalizedGrowth * 0.8) return "Pessimistic — market assumes deterioration";
  return "Normalization priced — close to sector anchor";
}

export function normalizeHistoricalSeries(points: MarketHistoryPoint[] | null | undefined) {
  if (!points?.length) return [];
  return [...points].sort((left, right) => right.date.localeCompare(left.date));
}

export function scoreFreshness(freshness: LiveMarketDataFreshness | null | undefined) {
  if (freshness === "live") return 1;
  if (freshness === "stale") return 0.6;
  if (freshness === "fallback") return 0.35;
  return 0;
}

export function scenarioOrderingPenalty(args: {
  stress: ValuationScenarioCard | null;
  base: ValuationScenarioCard | null;
  panic: ValuationScenarioCard | null;
  marketPrice: number | null;
}) {
  const { stress, base, panic, marketPrice } = args;
  // The rerating, not the expected return: the stress card discounts at a
  // higher ke, so its expected return can top the base case's while its value
  // sits correctly below it.
  const rerating = (card: ValuationScenarioCard | null) => annualizedReturn(marketPrice, card?.intrinsicPerShare ?? null, 3);
  let penalty = 0;
  if ((stress?.intrinsicPerShare ?? Number.POSITIVE_INFINITY) > (base?.intrinsicPerShare ?? Number.POSITIVE_INFINITY)) penalty += 10;
  if ((panic?.intrinsicPerShare ?? Number.POSITIVE_INFINITY) > (stress?.intrinsicPerShare ?? Number.POSITIVE_INFINITY)) penalty += 8;
  if ((rerating(stress) ?? Number.POSITIVE_INFINITY) > (rerating(base) ?? Number.POSITIVE_INFINITY)) penalty += 5;
  return penalty;
}

export function emptyBacktest(reason: string): ValuationBacktestSummary {
  return {
    available: false,
    points: [],
    countsByState: {
      blocked: 0,
      guarded: 0,
      watchlist: 0,
      interesting: 0,
      "high-conviction": 0,
      "screaming-buy": 0,
    },
    investableCount: 0,
    highConvictionCount: 0,
    screamingBuyCount: 0,
    forwardWinRate1Y: null,
    forwardWinRate3Y: null,
    median1Y: null,
    median3Y: null,
    latestComparedToHistory: reason,
  };
}

export function closestHistoricalPrice(points: MarketHistoryPoint[], isoDate: string) {
  const sorted = [...points].sort((a, b) => a.date.localeCompare(b.date));
  let candidate: MarketHistoryPoint | null = null;
  for (const point of sorted) {
    if (point.date <= isoDate.slice(0, 10)) {
      candidate = point;
    } else {
      break;
    }
  }
  return candidate;
}

export function futureHistoricalPrice(points: MarketHistoryPoint[], isoDate: string, daysForward: number) {
  const sorted = [...points].sort((a, b) => a.date.localeCompare(b.date));
  const target = new Date(isoDate);
  target.setUTCDate(target.getUTCDate() + daysForward);
  const targetDay = target.toISOString().slice(0, 10);
  return sorted.find((point) => point.date >= targetDay) ?? null;
}

export function summarizeReturns(points: ValuationBacktestPoint[], key: "realized1Y" | "realized3Y") {
  const values = points.map((point) => point[key]).filter((value): value is number => value != null && Number.isFinite(value));
  if (!values.length) {
    return {
      winRate: null,
      medianValue: null,
    };
  }
  return {
    winRate: values.filter((value) => value > 0).length / values.length,
    medianValue: median(values) ?? null,
  };
}

export function buildChecklist(args: {
  /** The base case's rerating alone (opportunityMetrics), which the hurdle below was set on. */
  baseReratingCagr: number | null;
  diagnostics: DcfCashFlowDiagnostics;
  reverseDcf: ReverseDcfDiagnostics;
  marketContext: ValuationMarketContext;
  stressCard: ValuationScenarioCard | null;
  analysisStatus?: AnalysisStatusSummary | null | undefined;
}) {
  const { baseReratingCagr, diagnostics, reverseDcf, marketContext, stressCard, analysisStatus } = args;
  const stressForecastPolicy = stressCard?.forecastPolicy;
  const whatMustGoRight = [
    `Reinvestment must stay disciplined enough to preserve a stress-case margin of safety near ${formatPct(stressCard?.marginOfSafetyPct, 1)}.`,
    `Owner-earnings conversion needs to hold above the current cash conversion regime of ${formatPct(diagnostics.cashConversionRatio, 1)}.`,
    `The market cannot already be right about a weak long-term trajectory; current reverse DCF still needs to remain below the sector-normal anchor.`,
  ];
  const forecastDiscipline = [
    stressForecastPolicy?.workingCapitalPressure === "high"
      ? "Working-capital pressure is elevated, so any upside case requires materially better cash conversion than the current regime."
      : "Working-capital drag is not currently the main fragility in the forecast path.",
    stressForecastPolicy?.reinvestmentBurden === "heavy"
      ? "Incremental capital needs are heavy, so forecast upside should be judged against reinvestment strain, not revenue alone."
      : "Reinvestment burden remains manageable enough that growth can be judged with normal fade discipline.",
    stressForecastPolicy?.balanceSheetFlexibility === "tight"
      ? "Balance-sheet flexibility is tight, so the business cannot be valued as if financing is frictionless."
      : "Balance-sheet flexibility is adequate enough that execution, not financing, remains the main forecast variable.",
  ];
  if ((baseReratingCagr ?? 0) > 0.15) {
    whatMustGoRight.push("The company needs to compound closer to the base case than the panic case over the next three years.");
  }

  const thesisBreakers = [
    ...(analysisStatus?.status === "guarded" ? ["Confidence degrades from production-ready into guarded or blocked."] : []),
    ...(marketContext.priceToStressValueRatio != null && marketContext.priceToStressValueRatio > 1
      ? ["Current market price already exceeds the stressed intrinsic value."] : []),
    ...(reverseDcf.spreadVsNormalizedGrowth != null && reverseDcf.spreadVsNormalizedGrowth > 0
      ? ["Reverse DCF flips from pessimistic to aggressive market expectations."] : []),
    ...(diagnostics.incrementalRoic != null && diagnostics.incrementalRoic < 0.08
      ? ["Incremental ROIC slips below an acceptable capital-creation threshold."] : []),
    "Dilution, balance-sheet stress, or a renewed accounting-quality warning would invalidate the aggressive buy case.",
  ];

  return {
    whatMustGoRight,
    thesisBreakers,
    forecastDiscipline,
  } satisfies ValuationChecklist;
}
