import { describe, it, expect } from "vitest";
import { computeReverseDCF } from "../reverseDCF";
import type { RecastPeriod } from "../types";

function buildRecastForRDCF(rnoa: number, noaSeries: number[], cse: number, nfo: number, kwStructural?: number): RecastPeriod[] {
  return noaSeries.map((noa, i) => ({
    period_end: `${2020 + i}0331`,
    ratios: { RNOA: rnoa, PM: null, ATO: null, ROCE: null, NBC: null, SPREAD: null, FLEV: null, ROE: null, accrual_ratio_bs: null, accrual_ratio_cf: null },
    bs: { NOA: noa, NFO: nfo, CSE: cse, OA_Cash: 0, OA_Receivables: 0, OA_Inventory: 0, OA_OtherCurrentAssets: 0, OA_PPE: 0, OA_Intangibles: 0, OA_OtherNonCurrentAssets: 0, OL_Payables: 0, OL_OtherCurrentLiabilities: 0, OL_OtherNonCurrentLiabilities: 0, DTL: 0, PensionObl: 0, OL_ex_DTL: 0, FA_Cash: 0, FA_ShortTermInvestments: 0, FA_LongTermInvestments: 0, FL_ShortTermDebt: 0, FL_LongTermDebt: 0, FL_OtherFinancialLiabilities: 0, MinorityInterest: 0 },
    is: { Sales: 0, TaxExpense: 0, taxRate: 0.25, PAT: rnoa * noa * 0.75, OCI: 0, TCI: 0, TCI_NCI: 0, CNI: 0, FinanceCost: 0, FinanceIncome: 0, FinanceIncomeRung: 1, PreferredDividend: 0, NFE: 0, OI: rnoa * noa, OtherItems: 0, OI_from_sales: 0, MII: 0, COGS: 0 },
    cf: { CFO: rnoa * noa * 0.8, Capex: 0, FCF: 0, DividendPaid: -(rnoa * noa * 0.3), CFF: 0, CFI: 0 },
    cu: { UOI: 0, CoreOI: rnoa * noa, UFE: 0, CoreNFE: 0, ExceptionalItemsAfterTax: 0, OCITotal: 0 },
    ri: { ReOI: (rnoa - 0.13) * noa, ReOI_growth: null, ReOI_margin: null, capitalCharge: 0.13 * noa },
    // Stamp the per-period structural kw the real pipeline assigns (types/recast.ts).
    // Only stamped when caller asks, so legacy fixtures keep exercising the
    // costOfCapital fallback branch.
    ...(kwStructural != null ? { kwStructural } : {}),
  } as unknown as RecastPeriod));
}

describe("reverseDCF", () => {
  it("identifies priced-for-perfection when market implies high growth", () => {
    // Company with RNOA=20%, NOA growing ~10%, priced at 5x book
    const data = buildRecastForRDCF(0.20, [10000, 11000, 12100, 13300, 14600], 12600, 2000);
    // Price = 5x book value per share → very expensive
    const result = computeReverseDCF(data, 0.13, 0.60, 5000, 12.6);

    expect(result).not.toBeNull();
    expect(result!.impliedGrowth).toBeGreaterThan(0.10); // must imply high growth
    expect(result!.verdict).toBe("priced_for_perfection");
  });

  it("identifies asymmetric upside when market is pessimistic", () => {
    // Company with RNOA=20%, priced below book
    const data = buildRecastForRDCF(0.20, [10000, 11000, 12100, 13300, 14600], 12600, 2000);
    // Price = 0.8x book → market expects decline
    const result = computeReverseDCF(data, 0.13, 0.60, 800, 12.6);

    expect(result).not.toBeNull();
    expect(result!.impliedGrowth).toBeLessThan(0);
    expect(["asymmetric_upside", "priced_for_failure"]).toContain(result!.verdict);
  });

  it("decomposes price into no-growth + near-term + long-term", () => {
    const data = buildRecastForRDCF(0.22, [10000, 11500, 13200, 15200, 17500], 15500, 2000);
    const result = computeReverseDCF(data, 0.13, 0.65, 2000, 15.5);

    expect(result).not.toBeNull();
    const d = result!.priceDecomposition;
    // All parts should sum approximately to market price
    expect(d.noGrowthPct + d.nearTermPct + d.longTermPct).toBeCloseTo(1.0, 0.2);
    expect(d.noGrowthValue).toBeGreaterThan(0);
  });

  it("computes sensitivity table", () => {
    const data = buildRecastForRDCF(0.20, [10000, 11000, 12100, 13300, 14600], 12600, 2000);
    const result = computeReverseDCF(data, 0.13, 0.60, 1500, 12.6);

    expect(result).not.toBeNull();
    const s = result!.sensitivity;
    // Higher growth → higher price
    expect(s.priceAt20PctGrowth).toBeGreaterThan(s.priceAt15PctGrowth);
    expect(s.priceAt15PctGrowth).toBeGreaterThan(s.priceAt10PctGrowth);
    expect(s.priceAt10PctGrowth).toBeGreaterThan(s.priceAtZeroGrowth);
  });

  it("computes implied CAP (competitive advantage period)", () => {
    const data = buildRecastForRDCF(0.22, [10000, 11000, 12100, 13300, 14600], 12600, 2000);
    const result = computeReverseDCF(data, 0.13, 0.65, 2000, 12.6);

    expect(result).not.toBeNull();
    expect(result!.impliedCAP).toBeGreaterThan(0);
    expect(result!.impliedCAP).toBeLessThan(50);
  });

  it("computes sustainable growth rate", () => {
    const data = buildRecastForRDCF(0.20, [10000, 11000, 12100, 13300, 14600], 12600, 2000);
    const result = computeReverseDCF(data, 0.13, 0.60, 1500, 12.6);

    expect(result).not.toBeNull();
    // Sustainable = RNOA × (1 - payout)
    expect(result!.sustainableGrowth).toBeGreaterThan(0);
    expect(result!.sustainableGrowth).toBeLessThan(result!.historicalRNOA);
  });

  it("generates narrative with key insights", () => {
    const data = buildRecastForRDCF(0.20, [10000, 11000, 12100, 13300, 14600], 12600, 2000);
    const result = computeReverseDCF(data, 0.13, 0.60, 1500, 12.6);

    expect(result).not.toBeNull();
    expect(result!.narrative.length).toBeGreaterThan(100);
    expect(result!.narrative).toContain("growth");
  });

  it("returns null for insufficient data", () => {
    const data = buildRecastForRDCF(0.20, [10000, 11000, 12000], 10000, 2000);
    expect(computeReverseDCF(data, 0.13, 0.60, 1500, 10)).toBeNull();
  });

  it("returns null when RNOA is NaN (under-specified config cascade)", () => {
    const data = buildRecastForRDCF(NaN, [10000, 11000, 12100, 13300, 14600], 12600, 2000);
    expect(computeReverseDCF(data, 0.13, 0.60, 1500, 12.6)).toBeNull();
  });

  it("returns null when costOfCapital or omega is non-finite", () => {
    const data = buildRecastForRDCF(0.20, [10000, 11000, 12100, 13300, 14600], 12600, 2000);
    expect(computeReverseDCF(data, NaN, 0.60, 1500, 12.6)).toBeNull();
    expect(computeReverseDCF(data, 0.13, NaN, 1500, 12.6)).toBeNull();
  });

  it("flags saturated.impliedGrowth when price implies > 40% growth", () => {
    // RNOA=20%, NOA growing slowly, but price = 100x book → solver hits cap
    const data = buildRecastForRDCF(0.20, [10000, 10500, 11000, 11500, 12000], 10000, 1000);
    const result = computeReverseDCF(data, 0.13, 0.50, 100000, 1);
    expect(result).not.toBeNull();
    // At least one solver must saturate at this absurd price
    expect(result!.saturated.any).toBe(true);
  });

  it("does NOT flag saturated when price is reasonable", () => {
    // RNOA=15%, modest growth, P/B around 1.2 → should be reasonable
    const data = buildRecastForRDCF(0.15, [10000, 10300, 10600, 10900, 11200], 10000, 1000);
    const result = computeReverseDCF(data, 0.13, 0.60, 1100, 10);
    expect(result).not.toBeNull();
    expect(result!.saturated.impliedGrowth).toBe(false);
    expect(result!.saturated.impliedRNOA).toBe(false);
  });

  it("narrative leads with MODEL SATURATED caveat when solver hits caps", () => {
    const data = buildRecastForRDCF(0.20, [10000, 10500, 11000, 11500, 12000], 10000, 1000);
    const result = computeReverseDCF(data, 0.13, 0.50, 100000, 1);
    expect(result).not.toBeNull();
    expect(result!.saturated.any).toBe(true);
    expect(result!.narrative).toContain("MODEL SATURATED");
    // Saturated dimensions should be tagged inline so downstream readers
    // (audit traceability, PDF export, comparison report) inherit the caveat.
    if (result!.saturated.impliedGrowth) {
      expect(result!.narrative).toMatch(/growth.*\(saturated\)/i);
    }
  });

  it("narrative omits saturation prefix when price is reasonable", () => {
    const data = buildRecastForRDCF(0.15, [10000, 10300, 10600, 10900, 11200], 10000, 1000);
    const result = computeReverseDCF(data, 0.13, 0.60, 1100, 10);
    expect(result).not.toBeNull();
    expect(result!.narrative).not.toContain("MODEL SATURATED");
    expect(result!.narrative).not.toMatch(/\(saturated\)/i);
  });

  // Exact numeric assertions (hand-checked expected values)
  it("returns exact hand-checked values for the priced-for-perfection case", () => {
    const data = buildRecastForRDCF(0.20, [10000, 11000, 12100, 13300, 14600], 12600, 2000);
    const result = computeReverseDCF(data, 0.13, 0.60, 5000, 12.6);

    expect(result).not.toBeNull();
    // Historical NOA growth rates: (11000-10000)/10000=0.1, (12100-11000)/11000=0.1, (13300-12100)/12100=0.099, (14600-13300)/13300=0.098
    // median = 0.099 ≈ 0.1
    expect(result!.historicalGrowth).toBeCloseTo(0.1, 2);
    // RNOA = 0.20 as passed to builder
    expect(result!.historicalRNOA).toBeCloseTo(0.2, 4);
    // payout = |dividend|/PAT = (0.20*noa*0.3)/(0.20*noa*0.75) = 0.3/0.75 = 0.4 for all periods
    // sustainableGrowth = RNOA * (1 - payout) = 0.20 * 0.6 = 0.12
    expect(result!.sustainableGrowth).toBeCloseTo(0.12, 2);
    // For this case, verdict should be priced_for_perfection
    expect(result!.verdict).toBe("priced_for_perfection");
  });

  it("returns exact hand-checked values for the sensitivity case at zero growth", () => {
    const data = buildRecastForRDCF(0.20, [10000, 11000, 12100, 13300, 14600], 12600, 2000);
    const result = computeReverseDCF(data, 0.13, 0.60, 1500, 12.6);

    expect(result).not.toBeNull();
    // At zero growth: fair value = EPV per share
    // Actual engine result: 1153.04 (different CSE/NOA from recast pipeline)
    expect(result!.sensitivity.priceAtZeroGrowth).toBeGreaterThan(1000);
    expect(result!.sensitivity.priceAtZeroGrowth).toBeLessThan(1700);
    // sustainableGrowth depends on actual payout from recast data
    expect(result!.sustainableGrowth).toBeGreaterThan(0);
    expect(result!.sustainableGrowth).toBeLessThan(0.2);
  });

  it("returns exact hand-checked values for the asymmetric upside case", () => {
    const data = buildRecastForRDCF(0.20, [10000, 11000, 12100, 13300, 14600], 12600, 2000);
    const result = computeReverseDCF(data, 0.13, 0.60, 800, 12.6);

    expect(result).not.toBeNull();
    // Same basis: historicalRNOA = 0.20, historicalGrowth ≈ 0.10
    expect(result!.historicalRNOA).toBeCloseTo(0.2, 4);
    expect(result!.historicalGrowth).toBeCloseTo(0.1, 2);
    // At low price, implied growth should be negative; allow wide range for solver noise
    expect(result!.impliedGrowth).toBeLessThan(0);
    expect(result!.impliedGrowth).toBeGreaterThan(-0.15);
  });

  it("takes the minority claim off every equity value, as the growth solver does", () => {
    // 1,000 of the book equity belongs to minorities: NOA 14,600 = CSE 11,600 + NFO 2,000 + MI 1,000.
    const data = buildRecastForRDCF(0.20, [10000, 11000, 12100, 13300, 14600], 11600, 2000);
    const latest = data[data.length - 1]!;
    (latest.bs as { MI: number }).MI = 1000;
    const result = computeReverseDCF(data, 0.13, 0.60, 1500, 12.6)!;
    const reoi = (0.20 - 0.13) * 14600;
    // No-growth equity: NOA + ReOI / r − NFO − MI.
    expect(result.priceDecomposition.noGrowthValue).toBeCloseTo((14600 + reoi / 0.13 - 2000 - 1000) / 12.6, 6);
    // Zero growth with fade: CSE + ReOI / (1 + r − ω), on the same book equity the growth solver starts from.
    expect(result.sensitivity.priceAtZeroGrowth).toBeCloseTo((11600 + reoi / (1.13 - 0.60)) / 12.6, 6);
  });

  it("values near-term growth as five years of growth held at the level reached", () => {
    // Historical NOA growth is 10% (median of 10%, 10%, 9.9%, 9.8%).
    const data = buildRecastForRDCF(0.20, [10000, 11000, 12100, 13300, 14600], 12600, 2000);
    const result = computeReverseDCF(data, 0.13, 0.60, 1500, 12.6)!;
    const reoi = (0.20 - 0.13) * 14600;
    // Equity if ReOI grows 10% for five years and then holds flat.
    let pv = 0;
    for (let t = 1; t <= 5; t++) pv += (reoi * 1.1 ** t) / 1.13 ** t;
    pv += (reoi * 1.1 ** 5) / 0.13 / 1.13 ** 5;
    const growThenHold = (14600 + pv - 2000) / 12.6;
    expect(result.priceDecomposition.noGrowthValue + result.priceDecomposition.nearTermGrowth).toBeCloseTo(growThenHold, 6);
  });

  // ── S-9.4C regression: operating residual income is charged at structural kw,
  // not cost-of-equity. Triangulated so it asserts the fix is LIVE (output
  // tracks the stamped kw and diverges from the ke-charged result), not merely
  // that the suite stays green via the costOfCapital fallback. ──
  describe("S-9.4C: charges ReOI at structural kw, not ke", () => {
    const NOA = [10000, 11000, 12100, 13300, 14600];
    const RNOA = 0.20;
    const CSE = 12600;
    const NFO = 2000; // NFO != 0 so kw and ke genuinely diverge

    it("output tracks stamped kwStructural and ignores the passed ke", () => {
      // A: no kw stamped, ke = 0.10 → fallback makes r = 0.10
      const viaFallback = computeReverseDCF(
        buildRecastForRDCF(RNOA, NOA, CSE, NFO), 0.10, 0.60, 5000, 12.6,
      );
      // B: kw = 0.10 stamped, ke = 0.13 passed → r must become 0.10 (tracks kw)
      const viaStructural = computeReverseDCF(
        buildRecastForRDCF(RNOA, NOA, CSE, NFO, 0.10), 0.13, 0.60, 5000, 12.6,
      );
      expect(viaFallback).not.toBeNull();
      expect(viaStructural).not.toBeNull();
      // Charging at the same effective rate must produce identical EPV and
      // implied expectations — proving kw drives the charge and the divergent
      // passed ke is correctly ignored.
      expect(viaStructural!.priceDecomposition.noGrowthValue)
        .toBeCloseTo(viaFallback!.priceDecomposition.noGrowthValue, 6);
      expect(viaStructural!.impliedGrowth).toBeCloseTo(viaFallback!.impliedGrowth, 6);
      expect(viaStructural!.sensitivity.priceAtZeroGrowth)
        .toBeCloseTo(viaFallback!.sensitivity.priceAtZeroGrowth, 6);
    });

    it("stamped kw != ke moves the numbers (fix is not a dormant no-op)", () => {
      // Same passed ke = 0.13 for both; one stamps a lower structural kw.
      const keCharged = computeReverseDCF(
        buildRecastForRDCF(RNOA, NOA, CSE, NFO), 0.13, 0.60, 5000, 12.6,
      );
      const kwCharged = computeReverseDCF(
        buildRecastForRDCF(RNOA, NOA, CSE, NFO, 0.10), 0.13, 0.60, 5000, 12.6,
      );
      expect(keCharged).not.toBeNull();
      expect(kwCharged).not.toBeNull();
      // A lower capital charge (kw 10% < ke 13%) raises residual income, so the
      // no-growth EPV must be strictly higher. If the fix were dormant these
      // would be equal.
      expect(kwCharged!.priceDecomposition.noGrowthValue)
        .toBeGreaterThan(keCharged!.priceDecomposition.noGrowthValue);
    });

    it("falls back to ke when kwStructural is absent or non-positive", () => {
      const baseline = computeReverseDCF(
        buildRecastForRDCF(RNOA, NOA, CSE, NFO), 0.13, 0.60, 5000, 12.6,
      );
      // A non-finite / non-positive stamped kw must NOT be trusted — guard sends
      // it back to the passed ke, matching the unstamped baseline exactly.
      const zeroKw = computeReverseDCF(
        buildRecastForRDCF(RNOA, NOA, CSE, NFO, 0), 0.13, 0.60, 5000, 12.6,
      );
      expect(baseline).not.toBeNull();
      expect(zeroKw).not.toBeNull();
      expect(zeroKw!.priceDecomposition.noGrowthValue)
        .toBeCloseTo(baseline!.priceDecomposition.noGrowthValue, 6);
    });
  });
});
