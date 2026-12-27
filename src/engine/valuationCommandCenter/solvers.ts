/* ================================================================
   valuationCommandCenter — pure numerical solver/DCF cluster.

   Owner-earnings DCF, growth-fade construction, and three bisection
   solvers (implied ke, implied terminal ROIC, implied growth). All are
   pure number-in/number-out functions — zero type, config, or domain
   coupling, hence zero circular-dependency risk. Extracted from
   valuationCommandCenter.ts so the bug-prone bisection math is unit-
   testable in isolation rather than reachable only through the 646-LOC
   buildCoreCommandCenter orchestrator. Behaviour byte-for-byte identical.
================================================================ */

export function makeFadeArray(base: number, alpha: number, target: number, horizon: number) {
  const values: number[] = [];
  let previous = base;
  for (let i = 0; i < horizon; i += 1) {
    const next = alpha * previous + (1 - alpha) * target;
    values.push(next);
    previous = next;
  }
  return values;
}

export function computeOwnerEarningsDcf(baseOwnerEarnings: number | null, growthPath: number[], ke: number, terminalGrowth: number) {
  if (baseOwnerEarnings == null) return null;
  let current = baseOwnerEarnings;
  const projected = growthPath.map((growth) => {
    current *= 1 + growth;
    return current;
  });
  const pv = projected.reduce((total, value, index) => total + value / Math.pow(1 + ke, index + 1), 0);
  const terminal = projected.length && ke - terminalGrowth > 0.005
    ? (projected[projected.length - 1]! * (1 + terminalGrowth)) / (ke - terminalGrowth)
    : 0;
  return pv + terminal / Math.pow(1 + ke, projected.length);
}

export function solveImpliedKeFromOwnerEarnings(params: {
  targetPrice: number | null;
  ownerEarningsPerShare: number | null;
  growthPath: number[];
  terminalGrowth: number;
  low?: number | undefined;
  high?: number | undefined;
  /**
   * Brings a candidate value to the target price's terms at that candidate ke
   * (a value at the valuation date carried to a later price date). A price
   * discounted once at the base ke is the wrong target for any other ke, so
   * the conversion happens inside the solve.
   */
  toTarget?: ((value: number, ke: number) => number | null) | undefined;
}) {
  const { targetPrice, ownerEarningsPerShare, growthPath, terminalGrowth, toTarget } = params;
  if (targetPrice == null || targetPrice <= 0 || ownerEarningsPerShare == null || ownerEarningsPerShare <= 0) return null;
  const valueAt = (ke: number) => {
    const value = computeOwnerEarningsDcf(ownerEarningsPerShare, growthPath, ke, terminalGrowth);
    return value == null || !toTarget ? value : toTarget(value, ke);
  };
  const searchLow = params.low ?? Math.max(terminalGrowth + 0.01, 0.04);
  const searchHigh = params.high ?? 0.40;
  // Carried to a later price with a stake outside the operations, the value is
  // not monotonic in ke: the operations' DCF falls as ke rises while the
  // stake's carry grows, so the price can be crossed twice and the endpoints
  // say nothing. Scan for the crossings and bisect the first: the lowest ke at
  // which the value comes down to the price, the one the operations set (a
  // second crossing is the stake's compounding catching up, not a return the
  // market requires).
  const STEPS = 144;
  const step = (searchHigh - searchLow) / STEPS;
  let previousKe = searchLow;
  let previousGap = gapAt(previousKe);
  if (previousGap == null) return null;
  if (previousGap === 0) return previousKe;
  for (let i = 1; i <= STEPS; i += 1) {
    const ke = searchLow + step * i;
    const gap = gapAt(ke);
    if (gap == null) return null;
    if (gap === 0) return ke;
    if (Math.sign(gap) !== Math.sign(previousGap)) return bisect(previousKe, ke, previousGap);
    previousKe = ke;
    previousGap = gap;
  }
  return null;

  function gapAt(ke: number): number | null {
    const value = valueAt(ke);
    return value == null ? null : value - targetPrice!;
  }

  function bisect(low: number, high: number, lowGap: number): number | null {
    for (let i = 0; i < 60; i += 1) {
      const mid = (low + high) / 2;
      const gap = gapAt(mid);
      if (gap == null) return null;
      if (Math.sign(gap) === Math.sign(lowGap)) low = mid;
      else high = mid;
    }
    return (low + high) / 2;
  }
}

export function solveImpliedTerminalRoicFromValue(params: {
  targetPrice: number | null;
  shares: number | null;
  cse0: number;
  noaT: number;
  kw: number;
}) {
  const { targetPrice, shares, cse0, noaT, kw } = params;
  if (targetPrice == null || targetPrice <= 0 || shares == null || shares <= 0 || noaT <= 0) return null;
  const equityValue = targetPrice * shares;
  const impliedRoic = kw + ((equityValue - cse0) * kw) / noaT;
  if (!Number.isFinite(impliedRoic) || impliedRoic < -0.1 || impliedRoic > 2.0) return null;
  return impliedRoic;
}

/** The near-term owner-earnings growth range the reverse DCF searches. */
export const IMPLIED_GROWTH_SEARCH_LOW = -0.25;
export const IMPLIED_GROWTH_SEARCH_HIGH = 0.45;

interface ImpliedGrowthParams {
  ownerEarningsPerShare: number | null;
  targetPrice: number | null;
  ke: number;
  terminalGrowth: number;
  normalizedGrowth: number;
  horizon: number;
  growthFadeAlpha: number;
}

function ownerEarningsValueAtGrowth(params: ImpliedGrowthParams, growth: number) {
  const growthPath = makeFadeArray(growth, params.growthFadeAlpha, params.normalizedGrowth, params.horizon);
  return computeOwnerEarningsDcf(params.ownerEarningsPerShare, growthPath, params.ke, params.terminalGrowth);
}

/**
 * Where a price lies outside the values the searched growth range spans:
 * "above" the value at the highest growth searched, "below" the value at the
 * steepest decline, or null when a growth in range reaches it (or the inputs
 * cannot be valued).
 */
export function impliedGrowthOutsideSearch(params: ImpliedGrowthParams): "above" | "below" | null {
  const { ownerEarningsPerShare, targetPrice } = params;
  if (ownerEarningsPerShare == null || ownerEarningsPerShare <= 0 || targetPrice == null || targetPrice <= 0) return null;
  const lowValue = ownerEarningsValueAtGrowth(params, IMPLIED_GROWTH_SEARCH_LOW);
  const highValue = ownerEarningsValueAtGrowth(params, IMPLIED_GROWTH_SEARCH_HIGH);
  if (lowValue == null || highValue == null) return null;
  if (targetPrice > Math.max(lowValue, highValue)) return "above";
  if (targetPrice < Math.min(lowValue, highValue)) return "below";
  return null;
}

/**
 * The near-term growth, fading to the sector anchor, at which the owner-
 * earnings DCF equals the price. Null when no growth in the searched range
 * reaches it: the bisection used to return the nearer bound, so a price above
 * every value in range read as "the market implies 45% growth", and negative
 * owner earnings (value falling as growth rises) always solved to 45%.
 */
export function solveImpliedGrowthForTarget(params: ImpliedGrowthParams) {
  const { ownerEarningsPerShare, targetPrice } = params;
  if (ownerEarningsPerShare == null || ownerEarningsPerShare <= 0 || targetPrice == null || targetPrice <= 0) return null;
  if (impliedGrowthOutsideSearch(params) != null) return null;

  let low = IMPLIED_GROWTH_SEARCH_LOW;
  let high = IMPLIED_GROWTH_SEARCH_HIGH;
  for (let i = 0; i < 60; i += 1) {
    const mid = (low + high) / 2;
    const value = ownerEarningsValueAtGrowth(params, mid);
    if (value == null) return null;
    if (value > targetPrice) {
      high = mid;
    } else {
      low = mid;
    }
  }
  return (low + high) / 2;
}
