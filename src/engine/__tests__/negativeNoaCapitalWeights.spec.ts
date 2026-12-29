/**
 * Book capital weights when net operating assets are negative.
 *
 * kw weights ke and kd by (CSE + MI) / NOA and NFO / NOA. Every site divided
 * by |NOA|, so a negative-NOA balance sheet (operating liabilities above
 * operating assets, as Nestlé India filed in 2018–2020) got weights that sum
 * to −1: an equity weight several times one against a negative debt weight,
 * and a kw that is no blend of ke and kd. The structural-weights guard still
 * passed. Book weights are undefined there, so each site takes the fallback
 * it already takes when NOA is zero.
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

  it("the resolver falls back to sector weights that sum to one, and says so", () => {
    const result = resolveCostOfCapitalFromConfig({ config: { ...DEFAULT_CONFIG, company_type: "consumer" }, current, previous });
    expect(result.weights.source).toBe("config-fallback");
    expect(result.weights.equityWeight + result.weights.debtWeight).toBeCloseTo(1, 10);
    expect(result.weights.equityWeight).toBeGreaterThan(0);
    expect(result.weights.equityWeight).toBeLessThanOrEqual(1);
    expect(result.guards.find((guard) => guard.guardId === "structural-weights")?.status).toBe("warned");
    expect(result.status).toBe("guarded");
    // A blend of ke and kd, not the inverted 5.80 / −6.80 weighting.
    expect(result.kw).toBeLessThanOrEqual(Math.max(result.ke, result.kdAfterTax) + 1e-12);
  });

  it("deriveKwFromStructure takes ke, as it does at zero NOA", () => {
    const ke = 0.12;
    const rf = 0.0727;
    expect(deriveKwFromStructure(current, previous, ke, rf, DEFAULT_CONFIG)).toBe(ke);
    expect(deriveKwFromStructure(period("2025-03-31", 0), previous, ke, rf, DEFAULT_CONFIG)).toBe(ke);
  });

  it("the PVRE draw moves kw one for one with ke, as it does at zero NOA", () => {
    const base = { ke: 0.12, kw: 0.12 };
    expect(structuralKwForKe(0.13, base, current)).toBeCloseTo(0.13, 12);
  });
});
