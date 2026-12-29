/**
 * Book capital weights when net operating assets are negative.
 *
 * kw weights ke and kd by (CSE + MI) / NOA and NFO / NOA. Every site divided
 * by |NOA|, so a negative-NOA balance sheet (operating liabilities above
 * operating assets, as Nestlé India filed in 2018–2020) got weights that sum
 * to −1: an equity weight several times one against a negative debt weight,
 * and a kw that is no blend of ke and kd. The structural-weights guard still
 * passed. Book weights are undefined there, so operations are charged ke
 * alone, and every site that derives kw says the same (S-9.4C).
 */
import { describe, expect, it } from "vitest";
import { DEFAULT_CONFIG, type RecastPeriod } from "../types";
import { resolveCostOfCapitalFromConfig } from "../costOfCapital";
import { deriveKwFromStructure } from "../PenmanNissimEngine";
import { structuralKwForKe } from "../pvre/pvreEngine";

// The reviewed case: NOA −1,356 and CSE 7,867, so NFO = NOA − CSE = −9,223.
function period(period_end: string, noa: number): RecastPeriod {
  const cse = 7867;
  return {
    period_end,
    bs: { NOA: noa, CSE: cse, MI: 0, NFO: noa - cse, FO: 500, TA: 20000 } as RecastPeriod["bs"],
    is: { FinanceCost: 40, taxRate: 0.25 } as RecastPeriod["is"],
    cu: {} as RecastPeriod["cu"],
    cf: {} as RecastPeriod["cf"],
  };
}

describe("capital weights on a negative-NOA balance sheet", () => {
  const previous = period("2024-03-31", -1200);
  const current = period("2025-03-31", -1356);
  const config = { ...DEFAULT_CONFIG, company_type: "consumer" as const };

  it("the resolver charges operations ke alone, and says why", () => {
    const result = resolveCostOfCapitalFromConfig({ config, current, previous });
    expect(result.weights.source).toBe("equity-only");
    expect(result.weights.equityWeight).toBe(1);
    expect(result.weights.debtWeight).toBe(0);
    expect(result.kw).toBeCloseTo(Math.max(result.ke, result.riskFreeRate), 12);
    expect(result.guards.find((guard) => guard.guardId === "structural-weights")?.status).toBe("warned");
    expect(result.warnings.some((warning) => /negative/i.test(warning))).toBe(true);
    expect(result.status).toBe("guarded");
  });

  it("deriveKwFromStructure gives the resolver's kw (S-9.4C)", () => {
    const resolved = resolveCostOfCapitalFromConfig({ config, current, previous });
    expect(deriveKwFromStructure(current, previous, resolved.ke, resolved.riskFreeRate, config)).toBeCloseTo(resolved.kw, 12);
  });

  it("the PVRE draw moves kw one for one with ke, as re-resolving at that ke does", () => {
    const resolved = resolveCostOfCapitalFromConfig({ config, current, previous });
    const base = { ke: resolved.ke, kw: resolved.kw };
    const shifted = resolved.ke + 0.01;
    expect(structuralKwForKe(shifted, base, current)).toBeCloseTo(deriveKwFromStructure(current, previous, shifted, resolved.riskFreeRate, config), 12);
  });

  it("a negative-NOA balance sheet still relevers a bottom-up beta, at its net cash's D/E of zero", () => {
    // Only the weights are undefined; the claims behind them still stand.
    const resolved = resolveCostOfCapitalFromConfig({ config, current, previous });
    expect(resolved.weights.equityClaims).toBe(7867);
    expect(resolved.weights.netFinancialObligations).toBe(-9223);
  });
});
