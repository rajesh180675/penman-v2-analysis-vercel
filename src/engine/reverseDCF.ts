/**
 * Reverse DCF / Implied Expectations Engine
 *
 * Instead of forecasting and computing fair value, this works backwards:
 * Given current market price, what growth/RNOA/fade must the market believe?
 *
 * Three modes:
 *   1. Implied Growth: solve for g given current RNOA and ω
 *   2. Implied RNOA: solve for future RNOA given current growth
 *   3. Implied Fade: solve for ω given current RNOA and growth
 *
 * Multi-horizon decomposition (Leibowitz-Kogelman Franchise Value):
 *   Price = V_no_growth + V_near_term_growth + V_long_term_growth
 *
 * Academic basis:
 *   - Mauboussin (2006): Expectations Investing
 *   - Leibowitz & Kogelman (1990): Franchise Value
 *   - Rappaport (1998): Creating Shareholder Value
 */

import type { RecastPeriod } from "./types";
import { discountPriceToValuationDate, yearsBetween } from "./valuationCommandCenter/helpers";
import { periodMonths } from "./valuationBasis/periodLength";

// ─── Types ─────────────────────────────────────────────────────────────────

export interface ReverseDCFResult {
  // Core implied expectations
  impliedGrowth: number;            // ReOI growth priced in (sales growth at constant RNOA and turnover)
  impliedRNOA: number;              // steady-state RNOA priced in
  impliedFade: number;              // ω priced in
  impliedCAP: number;               // competitive advantage period (years)

  /**
   * Saturation flags. True when the bisection solver hit its upper bound,
   * meaning "the price implies more than the model is willing to model".
   * UIs should label saturated outputs as informational signals, not targets.
   */
  saturated: {
    impliedGrowth: boolean;         // true when implied growth pinned at upper bound (40%)
    impliedRNOA: boolean;           // true when implied RNOA pinned at upper bound (80%)
    impliedFade: boolean;           // true when implied fade pinned at upper bound (0.95)
    any: boolean;                   // true if any solver saturated
  };

  // Reality check
  historicalGrowth: number;         // actual median growth (last 5Y), of annualised sales where filed
  /** What `historicalGrowth` measures: sales, or NOA when no sales are filed. */
  historicalGrowthBasis: "sales" | "noa";
  historicalRNOA: number;           // actual latest RNOA
  sustainableGrowth: number;        // max self-financeable growth

  // Gap analysis
  growthGap: number;                // implied - historical (positive = optimistic)
  rnoaGap: number;                  // implied - historical
  verdict: "priced_for_perfection" | "reasonable" | "priced_for_failure" | "asymmetric_upside";

  // Multi-horizon decomposition
  priceDecomposition: {
    noGrowthValue: number;          // EPV per share
    nearTermGrowth: number;         // value from years 1-5 growth
    longTermGrowth: number;         // residual value beyond year 5
    noGrowthPct: number;            // % of price explained by current earnings
    nearTermPct: number;
    longTermPct: number;
  };

  // Sensitivity
  sensitivity: {
    priceAt10PctGrowth: number;
    priceAt15PctGrowth: number;
    priceAt20PctGrowth: number;
    priceAtHistoricalGrowth: number;
    priceAtZeroGrowth: number;
  };

  // Inputs
  /** The price as quoted, at its own date. */
  marketPrice: number;
  /**
   * The price brought back to the latest period's end, where the solvers set it
   * against that period's fundamentals; the quoted price when it is undated.
   */
  priceAtValuationDate: number;
  /** Years from the latest period's end to the price's date; 0 when undated. */
  yearsToPriceDate: number;
  costOfCapital: number;
  omega: number;

  // Narrative
  narrative: string;
}

/** When the price was quoted, so it can be set against the fundamentals at their own date. */
export interface ReverseDcfPriceDate {
  /** Years from the latest period's end to the price's date. */
  readonly years: number;
  /** The rate the price is carried back at: the cost of equity. */
  readonly ke: number;
  /** Distributions per share paid in each year between, oldest first. */
  readonly dividendsPerShare: readonly number[];
}

/**
 * The date terms for a price quoted after the latest period's end. With no
 * forecast to read distributions from, each year between pays what the latest
 * year did: CNI less the growth in CSE (dividends and buybacks, less shares
 * issued), per share of the count the price is quoted on, and never below zero.
 * Undefined when the price has no date of its own or is not after the year-end.
 */
export function reverseDcfPriceDate(
  data: readonly RecastPeriod[],
  priceAsOf: string | null | undefined,
  sharesOutstanding: number | null | undefined,
  ke: number,
): ReverseDcfPriceDate | undefined {
  const latest = data.at(-1);
  if (!latest || priceAsOf == null || sharesOutstanding == null || !(sharesOutstanding > 0) || !Number.isFinite(ke)) return undefined;
  const years = yearsBetween(latest.period_end, priceAsOf.slice(0, 10));
  if (!(years > 0)) return undefined;
  const prior = data.at(-2);
  const perShare = prior ? (latest.is.CNI - (latest.bs.CSE - prior.bs.CSE)) / sharesOutstanding : 0;
  const distribution = Number.isFinite(perShare) ? Math.max(0, perShare) : 0;
  return { years, ke, dividendsPerShare: Array.from({ length: Math.ceil(years) }, () => distribution) };
}

/**
 * The median growth of the last five years, of sales where they are filed.
 *
 * Sales, not NOA. NOA can be small beside sales (negative working capital),
 * and its growth then measures the base, not the business: Nestlé's NOA went
 * from ₹1,363 Cr to ₹5,845 Cr in two years and read as 97% a year, which made
 * five years of near-term growth ₹4,257 a share, 3.3× its price. At constant
 * RNOA and turnover, sales grow as NOA and ReOI do. Sales are a flow, so each
 * year's is restated to twelve months first (periodMonths): Nestlé's 15-month
 * FY2024 read as +44% and then −17% into FY2025. With no sales filed, NOA
 * growth stands in, and `basis` says so. No usable pair at all is 0, with
 * `samples` 0 so a caller can choose its own fallback.
 */
export function medianHistoricalGrowth(data: readonly RecastPeriod[]): { growth: number; basis: "sales" | "noa"; samples: number } {
  const months = periodMonths(data);
  const annualSales = (period: RecastPeriod) => (period.is?.Sales ?? 0) * 12 / (months.get(period.period_end) ?? 12);
  const rates = (read: (period: RecastPeriod) => number): number[] => {
    const out: number[] = [];
    for (let i = Math.max(1, data.length - 5); i < data.length; i++) {
      const cur = read(data[i]!);
      const prev = read(data[i - 1]!);
      if (prev > 0 && cur > 0) out.push((cur - prev) / prev);
    }
    return out;
  };
  const salesRates = rates(annualSales);
  const basis = salesRates.length > 0 ? "sales" : "noa";
  const chosen = (salesRates.length > 0 ? salesRates : rates((period) => period.bs?.NOA ?? 0)).sort((a, b) => a - b);
  return { growth: chosen.length > 0 ? chosen[Math.floor(chosen.length / 2)]! : 0, basis, samples: chosen.length };
}

/** A quoted price and the same price at the latest year-end, which the classic market-facing models set against that year-end's fundamentals. */
export interface PriceBasis {
  /** The price as quoted. */
  readonly quoted: number;
  /** The quote at the latest year-end (`discountPriceToValuationDate` on `reverseDcfPriceDate`'s terms); the quote itself when undated. */
  readonly yearEnd: number;
  /** Years from the latest year-end to the quote; 0 when undated. */
  readonly yearsToPriceDate: number;
}

/** The price basis for a quote, or null without a usable price. */
export function yearEndPriceBasis(
  price: number | null | undefined,
  terms: ReverseDcfPriceDate | undefined,
): PriceBasis | null {
  if (price == null || !Number.isFinite(price)) return null;
  const yearEnd = terms ? discountPriceToValuationDate(price, terms.ke, terms.years, terms.dividendsPerShare) : price;
  return yearEnd != null && Number.isFinite(yearEnd)
    ? { quoted: price, yearEnd, yearsToPriceDate: terms?.years ?? 0 }
    : null;
}

// ─── Core Implementation ───────────────────────────────────────────────────

/**
 * Run full reverse DCF analysis.
 *
 * The solvers read the latest period's NOA, CSE and RNOA, so the price is first
 * brought back to that period's end (`discountPriceToValuationDate`, as the
 * command center's reverse DCF does since #576). Set against today's price
 * unadjusted, a year-end eighteen months old reads the market as wanting about
 * a sixth more than it does.
 */
export function computeReverseDCF(
  data: RecastPeriod[],
  costOfCapital: number,
  omega: number,
  marketPricePerShare: number,
  sharesOutstanding: number,  // in crores
  priceDate?: ReverseDcfPriceDate,
): ReverseDCFResult | null {
  if (data.length < 4 || marketPricePerShare <= 0 || sharesOutstanding <= 0) return null;
  if (!Number.isFinite(costOfCapital) || !Number.isFinite(omega)) return null;
  if (!Number.isFinite(marketPricePerShare) || !Number.isFinite(sharesOutstanding)) return null;

  const latest = data[data.length - 1]!;
  const rnoa = latest.ratios?.RNOA;
  const noa = latest.bs?.NOA;
  const nfo = latest.bs?.NFO ?? 0;
  const cse = latest.bs?.CSE;

  // NaN guards — when EngineConfig is under-specified, OI/RNOA cascade NaN
  // through the recast pipeline. Treat NaN the same as null and fail closed.
  if (rnoa == null || !Number.isFinite(rnoa)) return null;
  if (noa == null || !Number.isFinite(noa) || noa <= 0) return null;
  if (cse == null || !Number.isFinite(cse) || cse <= 0) return null;
  if (!Number.isFinite(nfo)) return null;
  // NOA carries the minority's share (NOA = CSE + NFO + MI), so an operating
  // value reaches the common shareholders only after net debt and the
  // minority claim, as CSE + PV(ReOI) does in the growth and fade solvers.
  const mi = Number.isFinite(latest.bs?.MI) ? latest.bs.MI : 0;
  const claims = nfo + mi;

  // S-9.4C: operating residual income (ReOI on NOA) must be charged at the
  // structural cost of OPERATIONS (kw = the reformulated-balance-sheet WACC),
  // NOT the cost of equity. This whole engine builds enterprise value
  // (epvFirm = NOA + ReOI/r) and then subtracts NFO to reach equity, so r is
  // the operating capital charge. Prefer the per-period structural kw the
  // pipeline stamps onto the recast (the same S-9.4C source grahamDoddEPV,
  // moatScoring and capitalAllocationScoring consume); fall back to the passed
  // costOfCapital only when kwStructural is absent (e.g. directly-constructed
  // test fixtures). Using ke here mis-charges — and, when kw < RNOA < ke,
  // mis-signs — every implied-expectation output for any firm with NFO != 0.
  const kwStructural = latest.kwStructural;
  const r = (kwStructural != null && Number.isFinite(kwStructural) && kwStructural > 0)
    ? kwStructural
    : costOfCapital;
  const yearsToPriceDate = priceDate != null && Number.isFinite(priceDate.years) && priceDate.years > 0 ? priceDate.years : 0;
  const priceAtValuationDate = yearsToPriceDate > 0
    ? discountPriceToValuationDate(marketPricePerShare, priceDate!.ke, yearsToPriceDate, priceDate!.dividendsPerShare)
    : marketPricePerShare;
  if (priceAtValuationDate == null || !Number.isFinite(priceAtValuationDate) || priceAtValuationDate <= 0) return null;
  const equityValue = priceAtValuationDate * sharesOutstanding; // what the market says equity was worth at the year-end

  // ── Historical growth (median of last 5Y sales growth) ──
  const { growth: historicalGrowth, basis: historicalGrowthBasis } = medianHistoricalGrowth(data);

  // ── Sustainable growth (self-financing capacity) ──
  const payout = computePayoutRatio(data);
  const sustainableGrowth = rnoa * (1 - payout);

  // ── No-growth value (EPV) ──
  // V_no_growth = NOA + ReOI/r - NFO - MI (equity value if no growth, no fade)
  const reoi = (rnoa - r) * noa;
  const epvFirm = noa + (reoi > 0 ? reoi / r : reoi / r);
  const epvEquity = epvFirm - claims;
  const epvPerShare = epvEquity / sharesOutstanding;

  // ── Implied growth rate ──
  // Residual income model: V = B + Σ ReOI_t / (1+r)^t
  // With growth g and fade ω:
  // V = B + ReOI × (1+g) / (1+r - ω×(1+g)) [growing perpetuity with fade]
  // Solve for g given V = market value
  const impliedGrowth = solveForGrowth(equityValue, cse, reoi, r, omega, nfo);

  // ── Implied RNOA ──
  // At historical growth and current ω, what RNOA justifies the price?
  const impliedRNOA = solveForRNOA(equityValue, noa, r, omega, historicalGrowth, claims, sharesOutstanding);

  // ── Implied fade ──
  // At current RNOA and historical growth, what ω justifies the price?
  const impliedFade = solveForFade(equityValue, cse, reoi, r, historicalGrowth, nfo);

  // ── Implied CAP (competitive advantage period) ──
  // How many years must abnormal returns persist to justify price?
  const impliedCAP = computeImpliedCAP(equityValue, noa, rnoa, r, historicalGrowth, claims);

  // ── Gap analysis ──
  const growthGap = impliedGrowth - historicalGrowth;
  const rnoaGap = impliedRNOA - rnoa;

  let verdict: ReverseDCFResult["verdict"];
  if (growthGap > 0.08 || rnoaGap > 0.10) {
    verdict = "priced_for_perfection";
  } else if (growthGap < -0.05 || rnoaGap < -0.05) {
    verdict = "priced_for_failure";
  } else if (growthGap < -0.02 && rnoaGap < 0) {
    verdict = "asymmetric_upside";
  } else {
    verdict = "reasonable";
  }

  // ── Multi-horizon decomposition ──
  const nearTermValue = computeNearTermGrowthValue(noa, rnoa, r, historicalGrowth, 5);
  const nearTermPerShare = nearTermValue / sharesOutstanding;
  const longTermPerShare = priceAtValuationDate - epvPerShare - nearTermPerShare;

  // ── Saturation flags ──
  // Solvers use bisection with hard upper bounds. When the implied value
  // converges within epsilon of the upper bound, the model has saturated:
  // the price implies more than the model can rationalize. Surface this so
  // UIs can label it as a signal rather than a target.
  const SAT_EPS = 0.001;
  const satGrowth = impliedGrowth >= 0.40 - SAT_EPS;
  const satRNOA = impliedRNOA >= 0.80 - SAT_EPS;
  const satFade = impliedFade >= 0.95 - SAT_EPS;
  const saturated = {
    impliedGrowth: satGrowth,
    impliedRNOA: satRNOA,
    impliedFade: satFade,
    any: satGrowth || satRNOA || satFade,
  };

  const priceDecomposition = {
    noGrowthValue: epvPerShare,
    nearTermGrowth: nearTermPerShare,
    longTermGrowth: Math.max(0, longTermPerShare),
    noGrowthPct: epvPerShare / priceAtValuationDate,
    nearTermPct: nearTermPerShare / priceAtValuationDate,
    longTermPct: Math.max(0, longTermPerShare) / priceAtValuationDate,
  };

  // ── Sensitivity table ──
  const sensitivity = {
    priceAt10PctGrowth: computeFairValue(noa, rnoa, r, omega, 0.10, claims, sharesOutstanding),
    priceAt15PctGrowth: computeFairValue(noa, rnoa, r, omega, 0.15, claims, sharesOutstanding),
    priceAt20PctGrowth: computeFairValue(noa, rnoa, r, omega, 0.20, claims, sharesOutstanding),
    priceAtHistoricalGrowth: computeFairValue(noa, rnoa, r, omega, historicalGrowth, claims, sharesOutstanding),
    priceAtZeroGrowth: computeFairValue(noa, rnoa, r, omega, 0, claims, sharesOutstanding),
  };

  // ── Narrative ──
  const narrative = buildNarrative(impliedGrowth, historicalGrowth, impliedRNOA, rnoa, impliedCAP, sustainableGrowth, verdict, priceDecomposition, saturated);

  return {
    impliedGrowth,
    impliedRNOA,
    impliedFade,
    impliedCAP,
    saturated,
    historicalGrowth,
    historicalGrowthBasis,
    historicalRNOA: rnoa,
    sustainableGrowth,
    growthGap,
    rnoaGap,
    verdict,
    priceDecomposition,
    sensitivity,
    marketPrice: marketPricePerShare,
    priceAtValuationDate,
    yearsToPriceDate,
    costOfCapital: r,
    omega,
    narrative,
  };
}

// ─── Solvers ───────────────────────────────────────────────────────────────

/**
 * Solve for implied growth rate using bisection.
 */
function solveForGrowth(
  targetEquity: number, cse: number, reoi: number,
  r: number, omega: number, nfo: number,
): number {
  // V_equity = CSE + ReOI × (1+g) / (1+r - ω×(1+g)) - NFO adjustment...
  // Simplified: iterate to find g where model value = target
  let lo = -0.10, hi = 0.40;

  for (let iter = 0; iter < 50; iter++) {
    const mid = (lo + hi) / 2;
    const modelV = riModelValue(cse, reoi, r, omega, mid, nfo);
    if (modelV < targetEquity) lo = mid;
    else hi = mid;
    if (Math.abs(hi - lo) < 0.0001) break;
  }
  return (lo + hi) / 2;
}

/**
 * Solve for implied RNOA using bisection. `claims` is net debt plus the
 * minority claim, so NOA − claims is the common equity's book value.
 */
function solveForRNOA(
  targetEquity: number, noa: number, r: number,
  omega: number, g: number, claims: number, _shares: number,
): number {
  let lo = -0.10, hi = 0.80;

  for (let iter = 0; iter < 50; iter++) {
    const mid = (lo + hi) / 2;
    const reoi = (mid - r) * noa;
    const cse = noa - claims;
    const modelV = riModelValue(cse, reoi, r, omega, g, claims);
    if (modelV < targetEquity) lo = mid;
    else hi = mid;
    if (Math.abs(hi - lo) < 0.0001) break;
  }
  return (lo + hi) / 2;
}

/**
 * Solve for implied fade rate using bisection.
 */
function solveForFade(
  targetEquity: number, cse: number, reoi: number,
  r: number, g: number, nfo: number,
): number {
  let lo = 0, hi = 0.95;

  for (let iter = 0; iter < 50; iter++) {
    const mid = (lo + hi) / 2;
    const modelV = riModelValue(cse, reoi, r, mid, g, nfo);
    if (modelV < targetEquity) lo = mid;
    else hi = mid;
    if (Math.abs(hi - lo) < 0.001) break;
  }
  return (lo + hi) / 2;
}

/**
 * Residual income model value (equity).
 * V = CSE + ReOI × (1+g) / (1+r - ω×(1+g))
 * (simplified perpetuity form with growth and fade)
 */
function riModelValue(
  cse: number, reoi: number, r: number, omega: number, g: number, _nfo: number,
): number {
  const denom = (1 + r) - omega * (1 + g);
  if (denom <= 0.01) return cse + reoi * 50; // cap at 50x if denom near zero
  const pvReOI = reoi * (1 + g) / denom;
  return cse + pvReOI;
}

/**
 * Compute fair value per share at given parameters. `claims` is net debt plus
 * the minority claim.
 */
function computeFairValue(
  noa: number, rnoa: number, r: number, omega: number,
  g: number, claims: number, shares: number,
): number {
  const reoi = (rnoa - r) * noa;
  const cse = noa - claims;
  const equity = riModelValue(cse, reoi, r, omega, g, claims);
  return shares > 0 ? equity / shares : 0;
}

/**
 * Compute implied competitive advantage period (CAP).
 * How many years of abnormal returns justify the price?
 */
function computeImpliedCAP(
  targetEquity: number, noa: number, rnoa: number,
  r: number, g: number, claims: number,
): number {
  const reoi = (rnoa - r) * noa;
  if (reoi <= 0) return 0; // no competitive advantage if RNOA < r

  const cse = noa - claims;
  let cumValue = cse;
  let currentReOI = reoi;

  for (let t = 1; t <= 50; t++) {
    currentReOI *= (1 + g);
    cumValue += currentReOI / Math.pow(1 + r, t);
    if (cumValue >= targetEquity) return t;
  }
  return 50; // >50 years = extreme optimism
}

/**
 * Value of the growth in the first `years` years: ReOI grows at g for those
 * years and then holds at the level it reached, less the no-growth value of
 * ReOI held at today's level (ReOI / r). What growth adds after that is the
 * long-term part.
 *
 * Year t's ReOI is ReOI0 × (1+g)^t, so its excess over no growth is
 * ReOI0 × ((1+g)^t − 1). This used to add only the year's own increment,
 * ReOI_{t−1} × g, which drops what earlier years' growth still earns in year t,
 * and it stopped at the horizon, so the level reached was worth nothing after.
 */
function computeNearTermGrowthValue(
  noa: number, rnoa: number, r: number, g: number, years: number,
): number {
  const reoi = (rnoa - r) * noa;
  let value = 0;
  for (let t = 1; t <= years; t++) {
    value += (reoi * (Math.pow(1 + g, t) - 1)) / Math.pow(1 + r, t);
  }
  // The level reached in the last year is held as a perpetuity from the next.
  value += (reoi * (Math.pow(1 + g, years) - 1)) / r / Math.pow(1 + r, years);
  return value;
}

// ─── Helpers ───────────────────────────────────────────────────────────────

function computePayoutRatio(data: RecastPeriod[]): number {
  // Estimate from last few years of dividends / PAT
  const payouts: number[] = [];
  for (let i = Math.max(0, data.length - 5); i < data.length; i++) {
    const pat = data[i]!.is?.PAT;
    const div = data[i]!.cf?.DividendPaid;
    if (pat != null && pat > 0 && div != null) {
      payouts.push(Math.abs(div) / pat);
    }
  }
  if (payouts.length === 0) return 0.30; // default assumption
  payouts.sort((a, b) => a - b);
  return Math.min(1, payouts[Math.floor(payouts.length / 2)]!);
}

function buildNarrative(
  impliedG: number, histG: number, impliedRNOA: number, actualRNOA: number,
  cap: number, sustainG: number, verdict: string,
  decomp: ReverseDCFResult["priceDecomposition"],
  saturated: ReverseDCFResult["saturated"],
): string {
  const lines: string[] = [];

  // When the solver saturates, lead with the caveat — the implied figures
  // shown below are bounded by the model, not actual market expectations.
  if (saturated.any) {
    const dims = [
      saturated.impliedGrowth && "growth (40% cap)",
      saturated.impliedRNOA && "RNOA (80% cap)",
      saturated.impliedFade && "fade (0.95 cap)",
    ].filter(Boolean).join(", ");
    lines.push(`MODEL SATURATED on ${dims} — current price implies expectations beyond what the reverse-DCF can rationalize. The figures below are bounded values, not forecasts; treat them as a signal that the market is paying a premium the model cannot price.`);
  }

  const gSuffix = saturated.impliedGrowth ? " (saturated)" : "";
  lines.push(`Market implies ${(impliedG * 100).toFixed(1)}%${gSuffix} annual growth vs ${(histG * 100).toFixed(1)}% historical — ${impliedG > histG ? "optimistic" : "conservative"} pricing.`);

  if (impliedG > sustainG && !saturated.impliedGrowth) {
    lines.push(`Implied growth (${(impliedG * 100).toFixed(1)}%) exceeds self-financeable rate (${(sustainG * 100).toFixed(1)}%) — market expects external capital raises or leverage increase.`);
  }

  const rSuffix = saturated.impliedRNOA ? " (saturated)" : "";
  lines.push(`Implied RNOA: ${(impliedRNOA * 100).toFixed(1)}%${rSuffix} vs actual ${(actualRNOA * 100).toFixed(1)}%. Competitive advantage must persist ~${cap} years to justify current price.`);

  const longPct = (decomp.longTermPct * 100).toFixed(0);
  if (decomp.longTermPct > 0.40) {
    lines.push(`${longPct}% of market price depends on long-term growth beyond 5 years — high uncertainty embedded in price.`);
  } else if (decomp.noGrowthPct > 0.80) {
    lines.push(`${(decomp.noGrowthPct * 100).toFixed(0)}% of price is explained by current earnings alone — minimal growth expectations embedded.`);
  }

  if (verdict === "priced_for_perfection") {
    lines.push("Verdict: Priced for perfection. Multiple things must go right. Asymmetric downside risk.");
  } else if (verdict === "asymmetric_upside") {
    lines.push("Verdict: Market expects deterioration that may not materialize. Asymmetric upside if performance holds.");
  } else if (verdict === "priced_for_failure") {
    lines.push("Verdict: Market prices in significant decline. Contrarian opportunity if fundamentals stabilize.");
  }

  return lines.join(" ");
}
