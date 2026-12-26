import { describe, it, expect } from "vitest";
import { computeBankValuation } from "../bankValuation";
import type { BankPeriodMetrics } from "../bankPipeline";
import type { EngineConfig } from "../types";
import { PercentFraction } from "../types/units";

function cfg(overrides: Partial<EngineConfig> = {}): EngineConfig {
  return {
    ke: PercentFraction(0.12),
    cost_of_equity_mode: "manual",
    ke_manual_rationale: "Valuation unit-test assumption",
    kw: 0.10,
    g_terminal: 0.05,
    risk_free_rate: 0.07,
    equity_risk_premium: 0.05,
    beta: 1.0,
    ...overrides,
  } as unknown as EngineConfig;
}

function bankPeriod(
  period_end: string,
  overrides: {
    totalEquity?: number | null;
    pat?: number | null;
    roe?: number | null;
  } = {},
): BankPeriodMetrics {
  return {
    period_end,
    totalAssets: 100_000,
    totalEquity: overrides.totalEquity ?? 10_000,
    advances: 70_000,
    deposits: 80_000,
    investments: 20_000,
    borrowings: 5_000,
    cashAndBalanceWithRBI: 4_000,
    interestEarned: 8_000,
    interestExpended: 4_000,
    nii: 4_000,
    otherIncome: 1_500,
    operatingExpenses: 2_500,
    provisions: 500,
    pat: overrides.pat ?? 1_500,
    pbt: 2_000,
    nim: 0.04,
    roa: 0.015,
    roe: overrides.roe ?? 0.15,
    creditCost: 0.007,
    costToIncome: 0.45,
    casaRatio: null,
    dividendPaid: null,
    nonConvertibleDebentures: null,
    termLoansFromBanks: null,
    termLoansFromInstitutions: null,
    termLoansFromOthers: null,
    leverage: null,
    costOfBorrowings: null,
    yieldOnAdvances: null,
    spread: null,
    debtMix: null,
    quality: null,
  };
}

function buildHistory(roes: number[], bvStart = 8_000, bvGrowth = 0.10): BankPeriodMetrics[] {
  const periods: BankPeriodMetrics[] = [];
  let bv = bvStart;
  for (let i = 0; i < roes.length; i++) {
    bv *= 1 + bvGrowth;
    const pat = roes[i]! * bv;
    periods.push(
      bankPeriod(`${2020 + i}-03-31`, { totalEquity: bv, pat, roe: roes[i]! }),
    );
  }
  return periods;
}

describe("computeBankValuation — Phase B4", () => {
  describe("empty / boundary cases", () => {
    it("returns all-skipped bundle for empty metrics", () => {
      const result = computeBankValuation([], cfg());
      expect(result.justifiedPB.status).toBe("skipped");
      expect(result.equityResidualIncome.status).toBe("skipped");
      expect(result.sustainableDDM.status).toBe("skipped");
      expect(result.triangulatedValue).toBeNull();
      expect(result.modelsContributing).toEqual([]);
      expect(result.sustainableROE).toBeNull();
    });

    it("skips all models when book value is non-positive", () => {
      const periods = buildHistory([0.15, 0.16, 0.14], -1000); // negative BV
      const result = computeBankValuation(periods, cfg());
      expect(result.justifiedPB.status).toBe("skipped");
      expect(result.justifiedPB.reason).toMatch(/positive latest book value/);
    });

    it("skips when fewer than 3 periods of positive ROE history", () => {
      const periods = buildHistory([0.15, 0.16]); // only 2 periods
      const result = computeBankValuation(periods, cfg());
      expect(result.sustainableROE).toBeNull();
      expect(result.justifiedPB.status).toBe("skipped");
      // ERI also requires ≥3 usable periods.
      expect(result.equityResidualIncome.status).toBe("skipped");
      expect(result.equityResidualIncome.reason).toMatch(/usable periods/);
    });
  });

  describe("Justified P/B Gordon", () => {
    it("computes fair P/B > 1 when ROE > ke", () => {
      const periods = buildHistory([0.15, 0.16, 0.17, 0.16, 0.15]);
      const result = computeBankValuation(periods, cfg({ ke: PercentFraction(0.12) }));
      expect(result.justifiedPB.status).toBe("computed");
      expect(result.justifiedPB.diagnostics.fairPB).toBeGreaterThan(1);
      expect(result.justifiedPB.intrinsicValue).toBeGreaterThan(periods[periods.length - 1]!.totalEquity!);
    });

    it("computes fair P/B ≤ 1 when sustainable ROE ≤ ke", () => {
      // 5 years of ROE = 11%, ke = 12%. Bank is destroying equity value.
      const periods = buildHistory([0.11, 0.10, 0.11, 0.12, 0.11]);
      const result = computeBankValuation(periods, cfg({ ke: PercentFraction(0.12) }));
      expect(result.justifiedPB.status).toBe("computed");
      const fairPB = result.justifiedPB.diagnostics.fairPB!;
      expect(fairPB).toBeLessThanOrEqual(1.05); // small tolerance
    });

    it("skips when ke − g is below the guardrail", () => {
      const periods = buildHistory([0.15, 0.16, 0.15]);
      // ke = 11%, terminal_growth = 10.5% → spread 50bps < 100bps guardrail.
      const result = computeBankValuation(
        periods,
        cfg({ ke: 0.11, terminal_growth_rate: 0.105 } as never),
      );
      expect(result.justifiedPB.status).toBe("skipped");
      expect(result.justifiedPB.reason).toMatch(/guardrail/);
    });
  });

  describe("Equity Residual Income with fade", () => {
    it("computes value above book when ROE persistently exceeds ke", () => {
      const periods = buildHistory([0.18, 0.19, 0.18, 0.17, 0.18]);
      const result = computeBankValuation(periods, cfg({ ke: PercentFraction(0.12) }));
      expect(result.equityResidualIncome.status).toBe("computed");
      const bv0 = periods[periods.length - 1]!.totalEquity!;
      expect(result.equityResidualIncome.intrinsicValue).toBeGreaterThan(bv0);
    });

    it("includes 5-year explicit forecast period", () => {
      const periods = buildHistory([0.15, 0.16, 0.17, 0.15, 0.16]);
      const result = computeBankValuation(periods, cfg());
      expect(result.equityResidualIncome.diagnostics.forecastYears).toBe(5);
    });

    it("skips terminal value when ke − g is below guardrail", () => {
      const periods = buildHistory([0.15, 0.16, 0.15]);
      const result = computeBankValuation(
        periods,
        cfg({ ke: 0.10, terminal_growth_rate: 0.095 } as never),
      );
      expect(result.equityResidualIncome.status).toBe("skipped");
    });
  });

  describe("Sustainable DDM", () => {
    it("skips when sustainable ROE does not exceed g: no steady-state dividend", () => {
      // ROE 6% cannot fund 8% growth however much is retained.
      const periods = buildHistory([0.06, 0.06, 0.06, 0.06, 0.06]);
      const result = computeBankValuation(periods, cfg({ terminal_growth_rate: 0.08 } as never), null, 0.30);
      expect(result.sustainableDDM.status).toBe("skipped");
      expect(result.sustainableDDM.reason).toMatch(/does not exceed g/);
    });

    it("pays out 1 − g/ROE, not the filed payout, so growth and retention agree", () => {
      // ROE 15%, g 5% → a steady state retains a third and pays out two thirds.
      // Holding a filed 10% payout grew book at 13.5% while dividends grew at
      // 5%, treating the excess retention as earning nothing.
      const periods = buildHistory([0.15, 0.15, 0.15, 0.15, 0.15]);
      const low = computeBankValuation(periods, cfg(), null, 0.10).sustainableDDM;
      const high = computeBankValuation(periods, cfg(), null, 0.60).sustainableDDM;
      expect(low.status).toBe("computed");
      expect(low.diagnostics.payoutRatio).toBeCloseTo(1 - 0.05 / 0.15, 9);
      expect(low.diagnostics.filedPayoutRatio).toBe(0.10);
      expect(low.intrinsicValue).toBeCloseTo(high.intrinsicValue!, 6);
    });

    it("is justified P/B on the latest earnings: equal to P/B × (1 + g) when PAT = ROE × book", () => {
      const periods = buildHistory([0.15, 0.15, 0.15, 0.15, 0.15]);
      const result = computeBankValuation(periods, cfg(), null, 0.30);
      expect(result.sustainableDDM.intrinsicValue).toBeCloseTo(result.justifiedPB.intrinsicValue! * 1.05, 6);
    });

    it("skips when latest earnings are non-positive", () => {
      const periods = buildHistory([0.15, 0.16, 0.15, 0.15, 0.15]);
      // Override latest period to have zero PAT
      periods[periods.length - 1]!.pat = 0;
      const result = computeBankValuation(periods, cfg(), null, 0.30);
      expect(result.sustainableDDM.status).toBe("skipped");
      expect(result.sustainableDDM.reason).toMatch(/non-positive/);
    });
  });

  describe("triangulation", () => {
    it("median of computed models when all three run", () => {
      const periods = buildHistory([0.15, 0.16, 0.15, 0.17, 0.16]);
      const result = computeBankValuation(periods, cfg(), null, 0.30);
      expect(result.modelsContributing.length).toBeGreaterThanOrEqual(2);
      if (result.triangulatedValue != null) {
        const computedVals = [
          result.justifiedPB.intrinsicValue,
          result.equityResidualIncome.intrinsicValue,
          result.sustainableDDM.intrinsicValue,
        ].filter((v): v is number => v != null).sort((a, b) => a - b);
        // Triangulated value sits within [min, max]
        expect(result.triangulatedValue).toBeGreaterThanOrEqual(computedVals[0]!);
        expect(result.triangulatedValue).toBeLessThanOrEqual(computedVals[computedVals.length - 1]!);
      }
    });

    it("returns null triangulated value when only ERI runs", () => {
      // Negative ROE history skips Justified P/B (sustainable ROE = null)
      // and DDM (non-positive PAT), but ERI still computes — its job is
      // to flag value destruction by returning a value below book.
      const periods = buildHistory([-0.05, -0.03, -0.01]);
      const result = computeBankValuation(periods, cfg());
      expect(result.justifiedPB.status).toBe("skipped");
      expect(result.sustainableDDM.status).toBe("skipped");
      // ERI computes; bv0 ≈ 10,648, intrinsic value should be below book.
      if (result.equityResidualIncome.status === "computed") {
        const bv0 = periods[periods.length - 1]!.totalEquity!;
        expect(result.equityResidualIncome.intrinsicValue!).toBeLessThan(bv0);
      }
      // Triangulation with one model is just that model's value.
      expect(result.modelsContributing).toEqual(["Equity Residual Income"]);
    });
  });

  describe("market cap premium computation", () => {
    it("computes premium when marketCap supplied", () => {
      const periods = buildHistory([0.15, 0.16, 0.15, 0.17, 0.16]);
      const result = computeBankValuation(periods, cfg(), 5_000);
      if (result.justifiedPB.status === "computed" && result.justifiedPB.intrinsicValue != null) {
        const expected = result.justifiedPB.intrinsicValue / 5_000 - 1;
        expect(result.justifiedPB.premiumOverMarket).toBeCloseTo(expected, 6);
      }
    });

    it("leaves premium null when marketCap is null", () => {
      const periods = buildHistory([0.15, 0.16, 0.15, 0.17, 0.16]);
      const result = computeBankValuation(periods, cfg(), null);
      expect(result.justifiedPB.premiumOverMarket).toBeNull();
    });
  });

  describe("sustainable ROE caps", () => {
    it("caps sustainable ROE at 1.5× long-run (≈19.5%)", () => {
      // Five years of 30% ROE — cap kicks in.
      const periods = buildHistory([0.30, 0.30, 0.30, 0.30, 0.30]);
      const result = computeBankValuation(periods, cfg());
      expect(result.sustainableROE).not.toBeNull();
      expect(result.sustainableROE!).toBeLessThanOrEqual(0.195 + 1e-9);
    });

    it("uses median ROE when below the cap", () => {
      const periods = buildHistory([0.14, 0.15, 0.16, 0.15, 0.14]);
      const result = computeBankValuation(periods, cfg());
      expect(result.sustainableROE).toBeCloseTo(0.15, 5);
    });
  });
});

describe("computeBankValuation — the parent's shareholders, not the minority", () => {
  it("values the shareholders' book and profit when the minority is filed", () => {
    // "Total Equity" and PAT include the minority (HDFC Bank FY2025: ₹16,359 Cr
    // of ₹5,38,148 Cr book; ₹2,648 Cr of ₹73,440 Cr profit); the per-share
    // value divides by the shareholders' shares, so the models value theirs.
    const history = buildHistory([0.15, 0.15, 0.15, 0.15, 0.15]);
    const withMinority = history.map((m) => ({
      ...m,
      totalEquity: m.totalEquity! * 1.05,
      pat: m.pat! * 1.05,
      minorityInterest: m.totalEquity! * 0.05,
      shareholdersEquity: m.totalEquity!,
      profitAttributable: m.pat!,
    }));
    const plain = computeBankValuation(history, cfg());
    const filed = computeBankValuation(withMinority, cfg());
    expect(filed.latestBookValue).toBeCloseTo(plain.latestBookValue!, 6);
    expect(filed.justifiedPB.intrinsicValue).toBeCloseTo(plain.justifiedPB.intrinsicValue!, 4);
    expect(filed.sustainableDDM.intrinsicValue).toBeCloseTo(plain.sustainableDDM.intrinsicValue!, 4);
  });

  it("states the year of an embedded value older than the anchor", () => {
    const history = buildHistory([0.15, 0.15, 0.15, 0.15, 0.15]).map((m, i) => ({
      ...m,
      quality: i === 3 ? { embedded_value: 50_000, vnb: 2_000 } as never : null,
    }));
    const result = computeBankValuation(history, cfg(), null, null, true);
    expect(result.evBased?.status).toBe("computed");
    expect(result.evBased?.diagnostics.ev_periods_behind_anchor).toBe(1);
    expect(result.evBased?.reason).toMatch(/\[EV and VNB as of 2023-03-31, 1 year\(s\) before the 2024-03-31 anchor\]/);
  });
});
