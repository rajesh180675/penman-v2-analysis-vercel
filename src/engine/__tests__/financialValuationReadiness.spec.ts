/**
 * A financial institution's valuation readiness, from the evidence its valuation
 * rests on — the one rule the app's run and the audit harness both apply.
 */
import { describe, expect, it } from "vitest";
import { resolveFinancialValuationReadiness } from "../bankValuation/readiness";
import type { BankValuationBundle, BankValuationModelResult } from "../bankValuation/types";
import type { BankPeriodMetrics } from "../bankPipeline";

const computed = (intrinsicValue: number, diagnostics: Record<string, number | null> = {}): BankValuationModelResult =>
  ({ status: "computed", intrinsicValue, premiumOverMarket: null, reason: "", diagnostics });
const years = (n: number) => Array.from({ length: n }, (_, i) =>
  ({ period_end: `${2025 - n + 1 + i}-03-31`, totalEquity: 20_000, pat: 3_000, roe: 0.15 }) as unknown as BankPeriodMetrics);
// A P/AUM lens counts only on a sourced multiple (evidence.ts).
const SOURCED = { multipleSourced: 1 };

describe("resolveFinancialValuationReadiness", () => {
  it("readies an insurer on its filed embedded value and VNB valued at its own ke and growth", () => {
    // HDFC Life FY25: the multiple is (1 + g) / (ke − g) = 1.05 / 0.08 = 13.1, no assumption of its own.
    const valuation = { evBased: computed(107_670, { embedded_value: 55_423, vnb: 3_962, vnb_multiple: 13.125, vnb_multiple_derived: 1 }) } as unknown as BankValuationBundle;
    const r = resolveFinancialValuationReadiness({ bankMetrics: years(5), valuation, subtype: "insurance" });
    expect(r.status).toBe("production-ready");
    expect(r.reasons[0]).toMatch(/^Ready: the filed embedded value plus the value of new business, growing at g and discounted at ke \(× 13\.1\)/);
  });

  it("does not certify an insurer valued on an embedded value older than its anchor (LIC)", () => {
    // LIC's FY2025 run took the FY2024 EV (₹7,27,344 Cr) and VNB as the
    // headline and was production-ready; the sidecar has no FY2025 record.
    const valuation = { evBased: computed(850_928, { embedded_value: 727_344, vnb: 9_583, vnb_multiple: 12.8, vnb_multiple_derived: 1, ev_periods_behind_anchor: 1 }) } as unknown as BankValuationBundle;
    const r = resolveFinancialValuationReadiness({ bankMetrics: years(5), valuation, subtype: "insurance" });
    expect(r.status).toBe("warning");
    expect(r.reasons[0]).toMatch(/^Valuation-eligible: the embedded value and VNB are 1 year\(s\) older than the 2025-03-31 anchor/);
  });

  it("keeps an insurer with a configured VNB multiple valuation-eligible, not production-ready", () => {
    // A multiple typed into the company's configuration: nothing sources it.
    const valuation = { evBased: computed(102_967, { embedded_value: 55_423, vnb: 3_962, vnb_multiple: 12, vnb_multiple_derived: 0 }) } as unknown as BankValuationBundle;
    const r = resolveFinancialValuationReadiness({ bankMetrics: years(5), valuation, subtype: "insurance" });
    expect(r.status).toBe("warning");
    expect(r.reasons[0]).toMatch(/^Valuation-eligible on the filed embedded value and value of new business\. The VNB multiple \(12×\) is configured for the company, an assumption nothing in the engine sources/);
  });

  it("does not clear an insurer whose embedded value is scaled without VNB", () => {
    const valuation = { evBased: computed(110_000, { embedded_value: 55_000, vnb: null }) } as unknown as BankValuationBundle;
    expect(resolveFinancialValuationReadiness({ bankMetrics: years(5), valuation, subtype: "insurance" }).status).toBe("guarded");
  });

  it("does not clear a bank on its three book models: one algebra", () => {
    const valuation = { justifiedPB: computed(668_446), equityResidualIncome: computed(540_456), sustainableDDM: computed(575_549) } as unknown as BankValuationBundle;
    const r = resolveFinancialValuationReadiness({ bankMetrics: years(5), valuation, subtype: "bank" });
    expect(r.status).toBe("guarded");
    expect(r.reasons[0]).toMatch(/Valuation-eligible needs two independent lenses that agree within 30%\.$/);
  });

  it("readies a bank whose book lens its sector index's sourced P/B corroborates within 15%", () => {
    const valuation = {
      justifiedPB: computed(592_325), equityResidualIncome: computed(528_625), sustainableDDM: computed(592_301),
      sectorRelativePB: computed(610_000, SOURCED),
    } as unknown as BankValuationBundle;
    const r = resolveFinancialValuationReadiness({ bankMetrics: years(5), valuation, subtype: "bank" });
    expect(r.status).toBe("production-ready");
    expect(r.reasons[0]).toMatch(/2 independent lenses: book residual income ₹5,92,301 Cr vs sector market multiple ₹6,10,000 Cr/);
  });

  it("does not clear a bank whose sector index's P/B sits far from its book lens", () => {
    const valuation = {
      justifiedPB: computed(668_446), equityResidualIncome: computed(540_456), sustainableDDM: computed(575_549),
      sectorRelativePB: computed(1_100_000, SOURCED),
    } as unknown as BankValuationBundle;
    const r = resolveFinancialValuationReadiness({ bankMetrics: years(5), valuation, subtype: "bank" });
    expect(r.status).toBe("guarded");
    expect(r.reasons[0]).toMatch(/Valuation-eligible needs them within 30%\.$/);
  });

  it("does not count a sector multiple nothing sources", () => {
    const valuation = { justifiedPB: computed(592_325), sectorRelativePB: computed(610_000, { multipleSourced: 0 }) } as unknown as BankValuationBundle;
    expect(resolveFinancialValuationReadiness({ bankMetrics: years(5), valuation, subtype: "bank" }).status).toBe("guarded");
  });

  it("makes an NBFC whose lenses agree within 30% valuation-eligible, not production-ready", () => {
    // Muthoot FY25 with its sidecar: book lens ₹38,406 Cr, P/AUM ₹48,892 Cr, 24% apart.
    const valuation = { justifiedPB: computed(38_406), pAum: computed(48_892, SOURCED) } as unknown as BankValuationBundle;
    const r = resolveFinancialValuationReadiness({ bankMetrics: years(5), valuation, subtype: "nbfc" });
    expect(r.status).toBe("warning");
    expect(r.reasons[0]).toMatch(/not the 15% production-ready needs/);
  });

  it("readies an NBFC whose lenses agree within 15%", () => {
    const valuation = { justifiedPB: computed(40_000), pAum: computed(44_000, SOURCED) } as unknown as BankValuationBundle;
    expect(resolveFinancialValuationReadiness({ bankMetrics: years(5), valuation, subtype: "nbfc" }).status).toBe("production-ready");
  });

  it("does not clear an NBFC whose lenses sit further apart", () => {
    // Bajaj FY25: ₹1,09,948 Cr against ₹1,87,497 Cr, 52% apart.
    const valuation = { justifiedPB: computed(109_948), pAum: computed(187_497, SOURCED) } as unknown as BankValuationBundle;
    const r = resolveFinancialValuationReadiness({ bankMetrics: years(5), valuation, subtype: "nbfc" });
    expect(r.status).toBe("guarded");
    expect(r.reasons[0]).toMatch(/Valuation-eligible needs them within 30%\.$/);
  });

  it("does not count a P/AUM lens whose multiple nothing sources", () => {
    // Muthoot FY25 as the engine values it: P/AUM applies the assumed 12× P/E.
    const valuation = { justifiedPB: computed(38_406), pAum: computed(48_892, { multipleSourced: 0, peMultiple: 12 }) } as unknown as BankValuationBundle;
    const r = resolveFinancialValuationReadiness({ bankMetrics: years(5), valuation, subtype: "nbfc" });
    expect(r.status).toBe("guarded");
    expect(r.reasons[0]).toMatch(/P\/AUM ₹48,892 Cr applies an assumed 12× multiple nothing sources, so it is shown, not counted\./);
  });

  it("needs three usable years first", () => {
    const valuation = { evBased: computed(102_967, { vnb: 3_996 }) } as unknown as BankValuationBundle;
    const r = resolveFinancialValuationReadiness({ bankMetrics: years(2), valuation, subtype: "insurance" });
    expect(r.status).toBe("guarded");
    expect(r.reasons[0]).toMatch(/needs 3 years/);
  });

  it("never readies a bank on its book lens, however long its history", () => {
    const valuation = { justifiedPB: computed(100), equityResidualIncome: computed(101), sustainableDDM: computed(99) } as unknown as BankValuationBundle;
    expect(resolveFinancialValuationReadiness({ bankMetrics: years(10), valuation, subtype: "bank" }).status).toBe("guarded");
  });
});
