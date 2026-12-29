import { describe, expect, it } from "vitest";
import { evaluateReconciliationResiduals } from "../reconciliationResiduals";
import { computeRecastPeriod } from "../PenmanNissimEngine";
import { DEFAULT_CONFIG, RawPeriodData, RecastPeriod } from "../types";
import { processCompanyDataFull } from "../pipeline";

function mkPeriod(period_end: string, overrides?: Partial<RecastPeriod>): RecastPeriod {
  return {
    period_end,
    bs: {
      TA: 1000,
      CSE: 600,
      MI: 0,
      FA: 150,
      FO: 150,
      OA: 850,
      OL: 250,
      BridgeDebtLongTerm: 100,
      BridgeDebtShortTerm: 50,
      BridgeDebtDebentures: 0,
      BridgeDebtCurrentMaturities: 0,
      BridgeDebtTotal: 150,
      OL_TradePayables: 80,
      OL_OtherCurrentLiabilities: 50,
      OL_ProvisionsCurrent: 10,
      OL_ProvisionsLongTerm: 10,
      OL_CurrentTaxLiabilities: 10,
      OL_NonCurrentTaxLiabilities: 10,
      OL_DeferredTaxLiabilitiesNet: 5,
      OL_OtherNonCurrentLiabilities: 75,
      NOA: 600,
      NFO: 0,
      DTL: 5,
      PensionObl: 0,
      OL_ex_DTL: 245,
      Goodwill: 0,
      CurrentAssets: 400,
      CurrentLiabilities: 220,
      Inventory: 90,
      TradeReceivables: 110,
      TradePayables: 80,
      PPE: 320,
      LIFO_reserve: 0,
      separationScore: 90,
      OA_PPE: 320,
      OA_ROU: 0,
      OA_Goodwill: 0,
      OA_OtherIntangibles: 0,
      OA_Inventory: 90,
      OA_TradeReceivables: 110,
      OA_DTA: 0,
      OA_CWIP: 0,
      OA_Other: 330,
    },
    is: {
      Sales: 900,
      TaxExpense: 30,
      taxRate: 0.25,
      PAT: 90,
      OCI: 0,
      TCI: 90,
      TCI_NCI: 0,
      CNI: 90,
      FinanceCost: 12,
      FinanceIncome: 2,
      FinanceIncomeRung: 1,
      PreferredDividend: 0,
      NFE: 10,
      OI: 100,
      OtherItems: 0,
      OI_from_sales: 100,
      MII: 0,
      COGS: 600,
    },
    cu: {
      UOI: 0,
      CoreOI: 100,
      UFE: 0,
      CoreNFE: 10,
      ExceptionalItemsAfterTax: 0,
      OCITotal: 0,
    },
    cf: {
      CFO: 120,
      Capex: 40,
      DividendPaid: 20,
      EquityIssued: 0,
      ShareBuybacks: 0,
      InterestReceived: 0,
      DividendReceived: 0,
      DebtProceeds: 0,
      DebtRepayment: 0,
      BridgeDebtProceeds: 0,
      BridgeDebtRepayment: 0,
      FCF_accounting: 60,
      FCF_cash: 80,
      d_t: 20,
      d_t_formula: 20,
      d_t_discrepancy: 0,
      EBITDA: 140,
    },
    shareCountInput: {
      endPeriodShares: 60,
      endPeriodSharesSource: "Number of Equity Shares - Subscribed Fully Paid up",
      weightedAverageBasicShares: 59,
      weightedAverageBasicSource: "Weighted Average Number of Shares in Issue - Basic",
      weightedAverageDilutedShares: 59.5,
      weightedAverageDilutedSource: "Weighted Average Number of Shares in Issue - Diluted",
      faceValue: 10,
      shareCapital: 600,
    },
    trace: {
      "IS.TCI": [
        { statement: "ProfitLoss", key: "Total Comprehensive Income for the Year", value: 90, matchType: "exact_base" },
      ],
      "BS.FA.CashBank": [
        { statement: "BalanceSheet", key: "Cash and Cash Equivalents", value: 100, matchType: "exact_base" },
      ],
      "CF.CFO": [
        { statement: "CashFlow", key: "Net Cash from Operating Activities", value: 120, matchType: "exact_base" },
      ],
      "CF.Capex": [
        { statement: "CashFlow", key: "Purchased of Fixed Assets", value: -40, matchType: "exact_base" },
      ],
      "CF.DividendPaid": [
        { statement: "CashFlow", key: "Dividend Paid", value: -20, matchType: "exact_base" },
      ],
      "BS.FO.LongBorrow": [
        { statement: "BalanceSheet", key: "Long Term Borrowings", value: 100, matchType: "exact_base" },
      ],
      "BS.FO.ShortBorrow": [
        { statement: "BalanceSheet", key: "Short Term Borrowings", value: 50, matchType: "exact_base" },
      ],
      "BS.BridgeDebt.Total": [
        { statement: "Derived", key: "long+short+debentures+currentMaturities", value: 150, matchType: "derived" },
      ],
      "CF.BridgeDebtProceeds": [
        { statement: "Derived", key: "SUM", value: 0, matchType: "derived" },
      ],
      "CF.BridgeDebtRepayment": [
        { statement: "Derived", key: "SUM", value: 0, matchType: "derived" },
      ],
    },
    ...overrides,
  };
}

function mkTelecomRaw(period_end: string, i: number, overrides: Record<string, number> = {}): RawPeriodData {
  return {
    company_id: "TELECOM_READY",
    period_end,
    raw_metric_values: {
      "Total Assets__BalanceSheet": 1200 + i * 100,
      "Total Equity__BalanceSheet": 650 + i * 50,
      "Total Stockholders' Equity__BalanceSheet": 650 + i * 50,
      "Minority Interest__BalanceSheet": 0,
      "Property, Plant and Equipment__BalanceSheet": 320 + i * 20,
      "Rights Under Licensing Agreement__BalanceSheet": 260 + i * 10,
      "Revenue From Operations(Net)__ProfitLoss": 950 + i * 60,
      "Profit Before Tax__ProfitLoss": 150 + i * 8,
      "Tax Expenses__ProfitLoss": 35 + i * 2,
      "Profit After Tax__ProfitLoss": 110 + i * 6,
      "Total Comprehensive Income for the Year__ProfitLoss": 110 + i * 6,
      "Finance Cost__ProfitLoss": 12 + i,
      "Other Income__ProfitLoss": 0,
      "Other Expenses__ProfitLoss": 120 + i * 5,
      "Direct Tele Communication / Network Development Expenses__ProfitLoss": 70 + i * 4,
      "License Fee / Operation Charges__ProfitLoss": 30 + i * 2,
      "Net Cash from Operating Activities__CashFlow": 150 + i * 8,
      "Purchased of Fixed Assets__CashFlow": -45 - i * 3,
      "Dividend Paid__CashFlow": -10,
      ...overrides,
    },
  };
}

function computeTelecomRecasts(periods: RawPeriodData[]): RecastPeriod[] {
  const recasts: RecastPeriod[] = [];
  for (const period of periods) {
    recasts.push(computeRecastPeriod(period, { ...DEFAULT_CONFIG, company_type: "telecom" }, recasts.at(-1)));
  }
  return recasts;
}

describe("evaluateReconciliationResiduals", () => {
  it("reports insufficient evidence rather than confirmation when no independent check can run", () => {
    const summary = evaluateReconciliationResiduals({
      recastData: [mkPeriod("2025-03-31", {
        shareCountInput: undefined,
        trace: {},
      })],
      config: DEFAULT_CONFIG,
    });

    expect(summary.checks).toEqual([]);
    expect(summary.status).toBe("insufficient-evidence");
    expect(summary.summary).toContain("no independent residual checks");
  });

  it("adds a valuation-triangulation residual that flags divergence without failing structural reconciliation", () => {
    const summary = evaluateReconciliationResiduals({
      recastData: [mkPeriod("2024-03-31"), mkPeriod("2025-03-31")],
      config: DEFAULT_CONFIG,
      valuationTriangulation: {
        methods: [
          { key: "accrual-riv", label: "Accrual RIV", perShare: 100 },
          { key: "cash-fcff-dcf", label: "Cash-statement FCFF DCF", perShare: 145 },
          { key: "relative-ev-ebitda", label: "Relative EV/EBITDA", perShare: 105 },
        ],
      },
    });

    const check = summary.checks.find((entry) => entry.key === "valuation-triangulation");
    expect(check).toBeDefined();
    expect(check?.status).toBe("failed");
    expect(check?.detail).toContain("Accrual RIV");
    expect(check?.detail).toContain("Cash-statement FCFF DCF");
    // Model disagreement gates the valuation rungs (analysisTraceability), not this verdict.
    expect(check?.role).toBe("diagnostic");
    expect(summary.status).not.toBe("failed");
  });

  it("counts a method valuing the equity below zero as the widest disagreement, not an absence", () => {
    // Reliance-shaped: the cash DCF's enterprise value sits below net debt and
    // the minority claim, so its equity is ₹−28 against the accrual ₹268. The
    // check kept only positive values, so this pair passed while a 32% gap
    // blocked. Limited liability floors it at zero for the comparison.
    const summary = evaluateReconciliationResiduals({
      recastData: [mkPeriod("2024-03-31"), mkPeriod("2025-03-31")],
      config: DEFAULT_CONFIG,
      valuationTriangulation: {
        methods: [
          { key: "accrual-riv", label: "Accrual RIV", perShare: 268 },
          { key: "cash-fcff-dcf", label: "Cash-statement FCFF DCF", perShare: -28 },
        ],
      },
    });

    const check = summary.checks.find((entry) => entry.key === "valuation-triangulation");
    expect(check?.status).toBe("failed");
    expect(check?.ratio).toBeCloseTo(268 / 134, 9);
    expect(check?.detail).toContain("₹-28.00/share (equity below zero, compared as ₹0)");
  });

  it("skips valuation-triangulation when no method values the equity above zero", () => {
    const summary = evaluateReconciliationResiduals({
      recastData: [mkPeriod("2024-03-31"), mkPeriod("2025-03-31")],
      config: DEFAULT_CONFIG,
      valuationTriangulation: {
        methods: [
          { key: "accrual-riv", label: "Accrual RIV", perShare: -5 },
          { key: "cash-fcff-dcf", label: "Cash-statement FCFF DCF", perShare: -40 },
        ],
      },
    });

    expect(summary.checks.some((entry) => entry.key === "valuation-triangulation")).toBe(false);
  });

  it("skips valuation-triangulation honestly when fewer than two finite methods exist", () => {
    const summary = evaluateReconciliationResiduals({
      recastData: [mkPeriod("2024-03-31"), mkPeriod("2025-03-31")],
      config: DEFAULT_CONFIG,
      valuationTriangulation: {
        methods: [
          { key: "accrual-riv", label: "Accrual RIV", perShare: 100 },
          { key: "cash-fcff-dcf", label: "Cash-statement FCFF DCF", perShare: null },
        ],
      },
    });

    expect(summary.checks.some((entry) => entry.key === "valuation-triangulation")).toBe(false);
  });

  it("adds a telecom sector-native readiness residual when spectrum and network opex are trace-backed", () => {
    const recastData = computeTelecomRecasts([
      mkTelecomRaw("2025-03-31", 1),
    ]);

    const summary = evaluateReconciliationResiduals({
      recastData,
      config: DEFAULT_CONFIG,
      scopeClassification: "detected-telecom-unmodelled",
    });

    const check = summary.checks.find((entry) => entry.key === "telecom-sector-native-readiness");
    expect(check).toBeDefined();
    expect(check?.periodEnd).toBe("2025-03-31");
    expect(check?.status).toBe("confirmed");
    expect(check?.detail).toContain("spectrum/licence");
    expect(check?.detail).toContain("network opex");
  });

  it("keeps telecom sector-native readiness degraded when spectrum/licence evidence is absent", () => {
    const recastData = computeTelecomRecasts([
      mkTelecomRaw("2025-03-31", 1, { "Rights Under Licensing Agreement__BalanceSheet": 0 }),
    ]);

    const summary = evaluateReconciliationResiduals({
      recastData,
      config: DEFAULT_CONFIG,
      scopeClassification: "detected-telecom-unmodelled",
    });

    const check = summary.checks.find((entry) => entry.key === "telecom-sector-native-readiness");
    expect(check).toBeDefined();
    expect(check?.status).toBe("degraded");
    expect(check?.detail.toLowerCase()).toContain("missing spectrum/licence");
    expect(summary.status).toBe("degraded");
  });

  // The utility twin of the telecom readiness check above. It had no case: forced
  // to confirm, it left every spec green.
  const utilityYear = (evidence: { regulatoryDeferrals: boolean }) => {
    const base = mkPeriod("2025-03-31");
    const line = (key: string, value: number) => [{ statement: "BalanceSheet" as const, key, value, matchType: "exact_composite" as const }];
    return mkPeriod("2025-03-31", {
      bs: { ...base.bs, OA_PPE: 700, OA_CWIP: 120, OA_UtilityRegulatoryDeferrals: evidence.regulatoryDeferrals ? 80 : 0 },
      trace: {
        ...base.trace,
        "BS.PPE": line("Property, Plant and Equipment", 700),
        "BS.OA.CWIP": line("Capital Work-in-Progress", 120),
        ...(evidence.regulatoryDeferrals ? { "BS.OA.UtilityRegulatoryDeferrals": line("Regulatory Deferral Account Debit Balances", 80) } : {}),
      },
    });
  };

  it("confirms utility sector-native readiness when rate base, CWIP and regulatory deferrals are trace-backed", () => {
    const summary = evaluateReconciliationResiduals({
      recastData: [mkPeriod("2024-03-31"), utilityYear({ regulatoryDeferrals: true })],
      config: DEFAULT_CONFIG,
      scopeClassification: "detected-utility-unmodelled",
    });
    expect(summary.checks.find((c) => c.key === "utility-sector-native-readiness")?.status).toBe("confirmed");
  });

  it("keeps utility sector-native readiness degraded when regulatory-deferral evidence is absent", () => {
    const summary = evaluateReconciliationResiduals({
      recastData: [mkPeriod("2024-03-31"), utilityYear({ regulatoryDeferrals: false })],
      config: DEFAULT_CONFIG,
      scopeClassification: "detected-utility-unmodelled",
    });
    const check = summary.checks.find((c) => c.key === "utility-sector-native-readiness");
    expect(check?.status).toBe("degraded");
    expect(check?.detail).toContain("missing regulatory-deferral evidence");
  });

  it("includes cash-distribution and share-capital tie-out checks when data is available", () => {
    const current = mkPeriod("2025-03-31", {
      is: {
        ...mkPeriod("2025-03-31").is,
        operatingCostBridge: {
          materialCost: 600,
          employeeCost: 100,
          depreciation: 20,
          sgaAdvertising: 5,
          sgaLegalProfessional: 5,
          sgaRent: 5,
          sgaFreight: 5,
          sgaRepairs: 5,
          sgaPowerFuel: 5,
          sgaDetailed: 30,
          sgaResidual: 0,
          sgaTotal: 30,
          otherOperatingExpense: 50,
          otherOperatingIncome: 0,
          grossProfit: 300,
          operatingCosts: 200,
          bridgeCoreOI: 132.5, // pre-tax; less operating tax 30 + 0.25 × (12 − 2) = 32.5 → CoreOI 100
          bridgeGapToReportedCoreOI: 0,
          coverageRatio: 0.8,
          driverRatios: {
            materialCostPct: 600 / 900,
            employeeCostPct: 100 / 900,
            depreciationPct: 20 / 900,
            sgaPct: 30 / 900,
            otherOperatingExpensePct: 50 / 900,
            otherOperatingIncomePct: 0,
            bridgeCoreSalesPm: 100 / 900,
          },
        },
      },
      trace: {
        ...mkPeriod("2025-03-31").trace,
        "BS.FA.CashBank": [
          { statement: "BalanceSheet", key: "Cash and Cash Equivalents", value: 160, matchType: "exact_base" },
        ],
      },
    });
    const summary = evaluateReconciliationResiduals({
      recastData: [mkPeriod("2024-03-31"), current],
      config: DEFAULT_CONFIG,
    });

    expect(summary.status).toBe("confirmed");
    expect(summary.checks.some((check) => check.key === "cash-distribution-bridge")).toBe(true);
    expect(summary.checks.some((check) => check.key === "gross-debt-flow-bridge")).toBe(true);
    expect(summary.checks.some((check) => check.key === "ending-cash-bridge")).toBe(true);
    expect(summary.checks.some((check) => check.key === "comprehensive-income-bridge")).toBe(true);
    expect(summary.checks.some((check) => check.key === "operating-cost-bridge")).toBe(true);
    expect(summary.checks.some((check) => check.key === "share-capital-face-value")).toBe(true);
    // Phase 1.1 — formerly tautological residuals were removed. Confirm
    // they no longer surface so a future regression that re-adds them
    // breaks the suite.
    expect(summary.checks.some((check) => check.key === "balance-sheet-assets")).toBe(false);
    expect(summary.checks.some((check) => check.key === "balance-sheet-capital")).toBe(false);
    expect(summary.checks.some((check) => check.key === "noa-financing-identity")).toBe(false);
    expect(summary.checks.some((check) => check.key === "cni-operating-financing-bridge")).toBe(false);
    expect(summary.checks.some((check) => check.key === "core-oi-unusual-bridge")).toBe(false);
    expect(summary.checks.some((check) => check.key === "core-nfe-unusual-bridge")).toBe(false);
  });

  it("taxes the cost bridge with the tax Core OI carries, not the rate alone", () => {
    // NTPC-shaped year: a deferred-tax credit makes the filed charge negative
    // while the recast rate stays statutory. Operating tax =
    //   −20 + 0.25 × (12 − 2) + (0.25 / 0.75) × (UFE −7.5 − exceptional 15) = −25,
    // so a pre-tax bridge of 75 is Core OI 100. Rate alone gives 56.25 → fails.
    const base = mkPeriod("2025-03-31");
    const current = mkPeriod("2025-03-31", {
      is: {
        ...base.is,
        TaxExpense: -20,
        operatingCostBridge: {
          materialCost: 600, employeeCost: 100, depreciation: 20,
          sgaAdvertising: 5, sgaLegalProfessional: 5, sgaRent: 5, sgaFreight: 5, sgaRepairs: 5, sgaPowerFuel: 5,
          sgaDetailed: 30, sgaResidual: 0, sgaTotal: 30,
          otherOperatingExpense: 50, otherOperatingIncome: 0,
          grossProfit: 300, operatingCosts: 200,
          bridgeCoreOI: 75,
          bridgeGapToReportedCoreOI: 0,
          coverageRatio: 0.8,
          driverRatios: {
            materialCostPct: null, employeeCostPct: null, depreciationPct: null, sgaPct: null,
            otherOperatingExpensePct: null, otherOperatingIncomePct: null, bridgeCoreSalesPm: null,
          },
        },
      },
      cu: { ...base.cu, UFE: -7.5, ExceptionalOperatingItemsAfterTax: 15 },
    });
    const summary = evaluateReconciliationResiduals({
      recastData: [mkPeriod("2024-03-31"), current],
      config: DEFAULT_CONFIG,
    });

    const bridgeCheck = summary.checks.find((check) => check.key === "operating-cost-bridge" && check.periodEnd === "2025-03-31");
    expect(bridgeCheck?.status).toBe("confirmed");
  });

  it("skips the operating-cost bridge when coverage is below the structural threshold", () => {
    const summary = evaluateReconciliationResiduals({
      recastData: [
        mkPeriod("2024-03-31"),
        mkPeriod("2025-03-31", {
          is: {
            ...mkPeriod("2025-03-31").is,
            operatingCostBridge: {
              materialCost: 600,
              employeeCost: 100,
              depreciation: 20,
              sgaAdvertising: 5,
              sgaLegalProfessional: 5,
              sgaRent: 5,
              sgaFreight: 5,
              sgaRepairs: 5,
              sgaPowerFuel: 5,
              sgaDetailed: 30,
              sgaResidual: 0,
              sgaTotal: 30,
              otherOperatingExpense: 50,
              otherOperatingIncome: 0,
              grossProfit: 300,
              operatingCosts: 200,
              bridgeCoreOI: 110,
              bridgeGapToReportedCoreOI: 10,
              coverageRatio: 0.4,
              driverRatios: {
                materialCostPct: 600 / 900,
                employeeCostPct: 100 / 900,
                depreciationPct: 20 / 900,
                sgaPct: 30 / 900,
                otherOperatingExpensePct: 50 / 900,
                otherOperatingIncomePct: 0,
                bridgeCoreSalesPm: 110 / 900,
              },
            },
          },
          trace: {
            ...mkPeriod("2025-03-31").trace,
            "BS.FA.CashBank": [
              { statement: "BalanceSheet", key: "Cash and Cash Equivalents", value: 160, matchType: "exact_base" },
            ],
          },
        }),
      ],
      config: DEFAULT_CONFIG,
    });

    expect(summary.checks.some((check) => check.key === "operating-cost-bridge")).toBe(false);
    expect(summary.status).toBe("confirmed");
  });

  it("compares the associates' share filed after tax on the bridge's after-tax side", () => {
    // 132.5 pre-tax less operating tax 32.5 is 100, but the associates' share
    // (−30, below PAT, inside Core OI) is outside the cost lines: it only ties with it.
    const build = (associatesShareAfterTax: number) => {
      const base = mkPeriod("2025-03-31");
      const bridge = {
        ...(base.is.operatingCostBridge ?? {}),
        materialCost: 600, employeeCost: 100, depreciation: 20, sgaAdvertising: 5, sgaLegalProfessional: 5, sgaRent: 5, sgaFreight: 5, sgaRepairs: 5,
        sgaPowerFuel: 5, sgaDetailed: 30, sgaResidual: 0, sgaTotal: 30, otherOperatingExpense: 50, otherOperatingIncome: 0,
        grossProfit: 300, operatingCosts: 200, bridgeCoreOI: 132.5 + 30, bridgeGapToReportedCoreOI: 0, coverageRatio: 0.8,
        associatesShareAfterTax,
        driverRatios: { materialCostPct: null, employeeCostPct: null, depreciationPct: null, sgaPct: null, otherOperatingExpensePct: null, otherOperatingIncomePct: null, bridgeCoreSalesPm: null },
      };
      const current = mkPeriod("2025-03-31", { is: { ...base.is, operatingCostBridge: bridge as never } });
      const summary = evaluateReconciliationResiduals({ recastData: [mkPeriod("2024-03-31"), current], config: DEFAULT_CONFIG });
      return summary.checks.find((c) => c.key === "operating-cost-bridge" && c.periodEnd === "2025-03-31");
    };
    expect(build(-30)?.status).toBe("confirmed");
    expect(build(0)?.status).toBe("failed");
  });

  it("degrades when a high-coverage operating-cost bridge breaches the warning threshold", () => {
    const summary = evaluateReconciliationResiduals({
      recastData: [
        mkPeriod("2024-03-31"),
        mkPeriod("2025-03-31", {
          is: {
            ...mkPeriod("2025-03-31").is,
            operatingCostBridge: {
              materialCost: 600,
              employeeCost: 100,
              depreciation: 20,
              sgaAdvertising: 5,
              sgaLegalProfessional: 5,
              sgaRent: 5,
              sgaFreight: 5,
              sgaRepairs: 5,
              sgaPowerFuel: 5,
              sgaDetailed: 30,
              sgaResidual: 0,
              sgaTotal: 30,
              otherOperatingExpense: 50,
              otherOperatingIncome: 0,
              grossProfit: 300,
              operatingCosts: 200,
              bridgeCoreOI: 133.15, // pre-tax; less operating tax 32.5 = 100.65 → 0.65% residual → degraded
              bridgeGapToReportedCoreOI: 0.65,
              coverageRatio: 0.8,
              driverRatios: {
                materialCostPct: 600 / 900,
                employeeCostPct: 100 / 900,
                depreciationPct: 20 / 900,
                sgaPct: 30 / 900,
                otherOperatingExpensePct: 50 / 900,
                otherOperatingIncomePct: 0,
                bridgeCoreSalesPm: 100.6 / 900,
              },
            },
          },
          trace: {
            ...mkPeriod("2025-03-31").trace,
            "BS.FA.CashBank": [
              { statement: "BalanceSheet", key: "Cash and Cash Equivalents", value: 160, matchType: "exact_base" },
            ],
          },
        }),
      ],
      config: DEFAULT_CONFIG,
    });

    const bridgeCheck = summary.checks.find((check) => check.key === "operating-cost-bridge" && check.periodEnd === "2025-03-31");
    expect(bridgeCheck?.status).toBe("degraded");
    expect(summary.status).toBe("degraded");
  });

  it("fails when a high-coverage operating-cost bridge breaches the critical threshold", () => {
    const summary = evaluateReconciliationResiduals({
      recastData: [
        mkPeriod("2024-03-31"),
        mkPeriod("2025-03-31", {
          is: {
            ...mkPeriod("2025-03-31").is,
            operatingCostBridge: {
              materialCost: 600,
              employeeCost: 100,
              depreciation: 20,
              sgaAdvertising: 5,
              sgaLegalProfessional: 5,
              sgaRent: 5,
              sgaFreight: 5,
              sgaRepairs: 5,
              sgaPowerFuel: 5,
              sgaDetailed: 30,
              sgaResidual: 0,
              sgaTotal: 30,
              otherOperatingExpense: 50,
              otherOperatingIncome: 0,
              grossProfit: 300,
              operatingCosts: 200,
              bridgeCoreOI: 110, // pre-tax; less operating tax 32.5 = 77.5 → 22.5% residual → failed
              bridgeGapToReportedCoreOI: 17.5,
              coverageRatio: 0.8,
              driverRatios: {
                materialCostPct: 600 / 900,
                employeeCostPct: 100 / 900,
                depreciationPct: 20 / 900,
                sgaPct: 30 / 900,
                otherOperatingExpensePct: 50 / 900,
                otherOperatingIncomePct: 0,
                bridgeCoreSalesPm: 110 / 900,
              },
            },
          },
          trace: {
            ...mkPeriod("2025-03-31").trace,
            "BS.FA.CashBank": [
              { statement: "BalanceSheet", key: "Cash and Cash Equivalents", value: 160, matchType: "exact_base" },
            ],
          },
        }),
      ],
      config: DEFAULT_CONFIG,
    });

    const bridgeCheck = summary.checks.find((check) => check.key === "operating-cost-bridge" && check.periodEnd === "2025-03-31");
    expect(bridgeCheck?.status).toBe("failed");
    expect(summary.status).toBe("failed");
  });

  it("degrades when the comprehensive-income bridge breaches the warning threshold", () => {
    const summary = evaluateReconciliationResiduals({
      recastData: [
        mkPeriod("2024-03-31"),
        mkPeriod("2025-03-31", {
          is: {
            ...mkPeriod("2025-03-31").is,
            TCI: 90.6,
          },
          trace: {
            ...mkPeriod("2025-03-31").trace,
            "IS.TCI": [
              { statement: "ProfitLoss", key: "Total Comprehensive Income for the Year", value: 90.6, matchType: "exact_base" },
            ],
            "BS.FA.CashBank": [
              { statement: "BalanceSheet", key: "Cash and Cash Equivalents", value: 160, matchType: "exact_base" },
            ],
          },
        }),
      ],
      config: DEFAULT_CONFIG,
    });

    const check = summary.checks.find((item) => item.key === "comprehensive-income-bridge" && item.periodEnd === "2025-03-31");
    expect(check?.status).toBe("degraded");
    expect(summary.status).toBe("degraded");
  });

  it("bridges owners' TCI to group PAT + OCI through the minority's share", () => {
    // Capitaline: TCI is the owners' share; the NCI line is a signed
    // deduction. Group PAT 90 with a 20 minority share leaves owners' TCI 70 —
    // a clean bridge, not a 22% residual.
    const summary = evaluateReconciliationResiduals({
      recastData: [
        mkPeriod("2024-03-31"),
        mkPeriod("2025-03-31", {
          is: {
            ...mkPeriod("2025-03-31").is,
            TCI: 70,
            TCI_NCI: -20,
          },
        }),
      ],
      config: DEFAULT_CONFIG,
    });

    const check = summary.checks.find((item) => item.key === "comprehensive-income-bridge" && item.periodEnd === "2025-03-31");
    expect(check?.residual).toBeCloseTo(0, 9);
    expect(check?.status).toBe("confirmed");
  });

  it("no longer surfaces the (tautological) CNI operating/financing bridge as a residual check", () => {
    // Phase 1.1 — CNI ≡ OI - NFE - MII by algebraic construction in
    // PenmanNissimEngine. Forcing CNI to a non-identity value via test
    // overrides used to fire the residual at `failed`; that's now an
    // engine-invariant assertion rather than a residual check.
    const summary = evaluateReconciliationResiduals({
      recastData: [
        mkPeriod("2024-03-31"),
        mkPeriod("2025-03-31", {
          is: {
            ...mkPeriod("2025-03-31").is,
            CNI: 80,
          },
        }),
      ],
      config: DEFAULT_CONFIG,
    });

    expect(summary.checks.some((item) => item.key === "cni-operating-financing-bridge")).toBe(false);
  });

  it("degrades when the gross-debt-flow bridge breaches the warning threshold", () => {
    const current = mkPeriod("2025-03-31", {
      trace: {
        ...mkPeriod("2025-03-31").trace,
        "BS.FA.CashBank": [
          { statement: "BalanceSheet", key: "Cash and Cash Equivalents", value: 260, matchType: "exact_base" },
        ],
      },
    });
    const summary = evaluateReconciliationResiduals({
      recastData: [
        mkPeriod("2024-03-31"),
        {
          ...current,
          cf: {
            ...current.cf,
            BridgeDebtProceeds: 100,
            BridgeDebtRepayment: 0,
          },
          trace: {
            ...current.trace,
            "BS.BridgeDebt.Total": [
              { statement: "Derived", key: "long+short+debentures+currentMaturities", value: 250.6, matchType: "derived" },
            ],
            "CF.BridgeDebtProceeds": [
              { statement: "Derived", key: "SUM", value: 100, matchType: "derived" },
            ],
            "CF.BridgeDebtRepayment": [
              { statement: "Derived", key: "SUM", value: 0, matchType: "derived" },
            ],
          },
        },
      ],
      config: DEFAULT_CONFIG,
    });

    const debtCheck = summary.checks.find((check) => check.key === "gross-debt-flow-bridge" && check.periodEnd === "2025-03-31");
    expect(debtCheck?.status).toBe("degraded");
    expect(summary.status).toBe("confirmed") // diagnostic-only check no longer gates the summary verdict;
  });

  it("fails when the gross-debt-flow bridge breaches the critical threshold", () => {
    const current = mkPeriod("2025-03-31", {
      trace: {
        ...mkPeriod("2025-03-31").trace,
        "BS.FA.CashBank": [
          { statement: "BalanceSheet", key: "Cash and Cash Equivalents", value: 190, matchType: "exact_base" },
        ],
      },
    });
    const summary = evaluateReconciliationResiduals({
      recastData: [
        mkPeriod("2024-03-31"),
        {
          ...current,
          cf: {
            ...current.cf,
            BridgeDebtProceeds: 30,
            BridgeDebtRepayment: 0,
          },
          trace: {
            ...current.trace,
            "BS.BridgeDebt.Total": [
              { statement: "Derived", key: "long+short+debentures+currentMaturities", value: 150, matchType: "derived" },
            ],
            "CF.BridgeDebtProceeds": [
              { statement: "Derived", key: "SUM", value: 30, matchType: "derived" },
            ],
            "CF.BridgeDebtRepayment": [
              { statement: "Derived", key: "SUM", value: 0, matchType: "derived" },
            ],
          },
        },
      ],
      config: DEFAULT_CONFIG,
    });

    const debtCheck = summary.checks.find((check) => check.key === "gross-debt-flow-bridge" && check.periodEnd === "2025-03-31");
    expect(debtCheck?.status).toBe("failed");
    expect(summary.status).toBe("confirmed") // diagnostic-only check no longer gates the summary verdict;
  });

  it("degrades when the share-capital tie-out breaches the warning threshold", () => {
    const summary = evaluateReconciliationResiduals({
      recastData: [
        mkPeriod("2024-03-31"),
        mkPeriod("2025-03-31", {
          trace: {
            ...mkPeriod("2025-03-31").trace,
            "BS.FA.CashBank": [
              { statement: "BalanceSheet", key: "Cash and Cash Equivalents", value: 160, matchType: "exact_base" },
            ],
          },
          shareCountInput: {
            endPeriodShares: 59,
            endPeriodSharesSource: "Number of Equity Shares - Subscribed Fully Paid up",
            weightedAverageBasicShares: 58,
            weightedAverageBasicSource: "Weighted Average Number of Shares in Issue - Basic",
            weightedAverageDilutedShares: 58.5,
            weightedAverageDilutedSource: "Weighted Average Number of Shares in Issue - Diluted",
            faceValue: 10,
            shareCapital: 600,
          },
        }),
      ],
      config: DEFAULT_CONFIG,
    });

    const shareCheck = summary.checks.find((check) => check.key === "share-capital-face-value" && check.periodEnd === "2025-03-31");
    expect(shareCheck?.status).toBe("degraded");
    expect(summary.status).toBe("degraded");
  });

  it("degrades when the ending-cash bridge breaches the warning threshold", () => {
    const current = mkPeriod("2025-03-31", {
      trace: {
        ...mkPeriod("2025-03-31").trace,
        "BS.FA.CashBank": [
          { statement: "BalanceSheet", key: "Cash and Cash Equivalents", value: 160.6, matchType: "exact_base" },
        ],
      },
    });
    const summary = evaluateReconciliationResiduals({
      recastData: [mkPeriod("2024-03-31"), current],
      config: DEFAULT_CONFIG,
    });

    const endingCashCheck = summary.checks.find((check) => check.key === "ending-cash-bridge" && check.periodEnd === "2025-03-31");
    expect(endingCashCheck?.status).toBe("degraded");
    expect(summary.status).toBe("confirmed") // diagnostic-only check no longer gates the summary verdict;
  });

  it("fails when the ending-cash bridge breaches the critical threshold", () => {
    const current = mkPeriod("2025-03-31", {
      trace: {
        ...mkPeriod("2025-03-31").trace,
        "BS.FA.CashBank": [
          { statement: "BalanceSheet", key: "Cash and Cash Equivalents", value: 170, matchType: "exact_base" },
        ],
      },
    });
    const summary = evaluateReconciliationResiduals({
      recastData: [mkPeriod("2024-03-31"), current],
      config: DEFAULT_CONFIG,
    });

    const endingCashCheck = summary.checks.find((check) => check.key === "ending-cash-bridge" && check.periodEnd === "2025-03-31");
    expect(endingCashCheck?.status).toBe("failed");
    expect(summary.status).toBe("confirmed") // diagnostic-only check no longer gates the summary verdict;
  });

  it("does not fail the ending-cash bridge for investment-heavy liquid-asset rotation", () => {
    const previous = mkPeriod("2024-03-31", {
      bs: {
        ...mkPeriod("2024-03-31").bs,
        FA: 500,
      },
      trace: {
        ...mkPeriod("2024-03-31").trace,
        "BS.FA.CashBank": [
          { statement: "BalanceSheet", key: "Cash and Cash Equivalents", value: 32.8, matchType: "exact_base" },
        ],
        "BS.FA.CurrentInvestmentsTop": [
          { statement: "BalanceSheet", key: "Current Investments", value: 467.2, matchType: "exact_base" },
        ],
      },
    });
    const current = mkPeriod("2025-03-31", {
      bs: {
        ...mkPeriod("2025-03-31").bs,
        FA: 496,
      },
      cf: {
        ...mkPeriod("2025-03-31").cf,
        CFO: 277,
        Capex: 49,
        DividendPaid: 176,
        PurchaseInvestments: -2836,
        SaleInvestments: 2780,
        EquityIssued: 0,
        ShareBuybacks: 0,
        InterestReceived: 0,
        DividendReceived: 0,
        DebtProceeds: 0,
        DebtRepayment: 0,
        SaleFixedAssets: 0,
      },
      trace: {
        ...mkPeriod("2025-03-31").trace,
        "BS.FA.CashBank": [
          { statement: "BalanceSheet", key: "Cash and Cash Equivalents", value: 26.3, matchType: "exact_base" },
        ],
        "BS.FA.CurrentInvestmentsTop": [
          { statement: "BalanceSheet", key: "Current Investments", value: 469.7, matchType: "exact_base" },
        ],
      },
    });

    const summary = evaluateReconciliationResiduals({
      recastData: [previous, current],
      config: DEFAULT_CONFIG,
    });

    const endingCashCheck = summary.checks.find((check) => check.key === "ending-cash-bridge" && check.periodEnd === "2025-03-31");
    expect(endingCashCheck?.residual).not.toBeNull();
    expect(endingCashCheck?.status).not.toBe("failed");
  });

  it("fails when the cash-distribution bridge breaches the critical threshold", () => {
    const summary = evaluateReconciliationResiduals({
      recastData: [
        mkPeriod("2024-03-31"),
        mkPeriod("2025-03-31", {
          cf: {
            ...mkPeriod("2025-03-31").cf,
            d_t: 30,
            d_t_formula: 20,
            d_t_discrepancy: 10,
          },
        }),
      ],
      config: DEFAULT_CONFIG,
    });

    const cashCheck = summary.checks.find((check) => check.key === "cash-distribution-bridge" && check.periodEnd === "2025-03-31");
    expect(cashCheck?.status).toBe("failed");
    expect(summary.status).toBe("confirmed") // diagnostic-only check no longer gates the summary verdict;
    expect(summary.summary).toContain("diagnostic-only");
  });

  it("ignores broad financial-liability cash-flow lines in the borrowings bridge", () => {
    const previous = mkPeriod("2024-03-31", {
      bs: {
        ...mkPeriod("2024-03-31").bs,
        BridgeDebtLongTerm: 100,
        BridgeDebtShortTerm: 50,
        BridgeDebtDebentures: 0,
        BridgeDebtCurrentMaturities: 0,
        BridgeDebtTotal: 150,
      },
      cf: {
        ...mkPeriod("2024-03-31").cf,
        BridgeDebtProceeds: 0,
        BridgeDebtRepayment: 0,
      },
      trace: {
        ...mkPeriod("2024-03-31").trace,
        "BS.BridgeDebt.Total": [
          { statement: "Derived", key: "long+short+debentures+currentMaturities", value: 150, matchType: "derived" },
        ],
        "CF.BridgeDebtProceeds": [
          { statement: "Derived", key: "SUM", value: 0, matchType: "derived" },
        ],
        "CF.BridgeDebtRepayment": [
          { statement: "Derived", key: "SUM", value: 0, matchType: "derived" },
        ],
      },
    });

    const current = mkPeriod("2025-03-31", {
      bs: {
        ...mkPeriod("2025-03-31").bs,
        BridgeDebtLongTerm: 100,
        BridgeDebtShortTerm: 50,
        BridgeDebtDebentures: 0,
        BridgeDebtCurrentMaturities: 0,
        BridgeDebtTotal: 150,
      },
      cf: {
        ...mkPeriod("2025-03-31").cf,
        DebtRepayment: -80,
        BridgeDebtProceeds: 0,
        BridgeDebtRepayment: 0,
      },
      trace: {
        ...mkPeriod("2025-03-31").trace,
        "BS.BridgeDebt.Total": [
          { statement: "Derived", key: "long+short+debentures+currentMaturities", value: 150, matchType: "derived" },
        ],
        "CF.BridgeDebtProceeds": [
          { statement: "Derived", key: "SUM", value: 0, matchType: "derived" },
        ],
        "CF.BridgeDebtRepayment": [
          { statement: "Derived", key: "SUM", value: 0, matchType: "derived" },
        ],
      },
    });

    const summary = evaluateReconciliationResiduals({
      recastData: [previous, current],
      config: DEFAULT_CONFIG,
    });

    const debtCheck = summary.checks.find((check) => check.key === "gross-debt-flow-bridge");
    expect(debtCheck?.status).toBe("confirmed");
    expect(debtCheck?.residual).toBe(0);
  });

  // ── Phase 1.1 (d) — recast-vs-raw mutation regression guard ────────────────
  // The de-tautologization is only defensible if a divergent as-reported value
  // actually fails the gate. recast-ta-vs-raw now compares recast bs.TA against
  // the SUM of independently-reported asset subtotals (Total Current Assets +
  // Total Non-Current Assets) — NOT the raw "Total Assets" cell that bs.TA
  // itself resolves (which made the old form identically 0). These two tests
  // pin the LIVE evaluator behaviour at the unit level; the end-to-end raw-
  // corruption test below proves it fires through the real recast pipeline.
  it("surfaces recast-ta-vs-raw as a live, confirmed residual when reported subtotals sum to recast TA", () => {
    const recastDebug = {
      rawTotalAssets: 1000,
      rawTotalLiabilitiesAndEquity: 1000, // matches CSE+MI+FO+OL = 600+0+150+250
      rawTotalEquity: 600, // matches CSE+MI = 600+0
      // Current + Non-Current subtotals sum to 1000 = recast bs.TA → residual 0.
      rawCurrentAssets: 400,
      rawNonCurrentAssets: 600,
      explicitOL: 250, // matches bs.OL = 250 → coverage ratio 1.0
    };
    const summary = evaluateReconciliationResiduals({
      recastData: [
        mkPeriod("2024-03-31"),
        mkPeriod("2025-03-31", {
          recastDebug,
          // CashBank 100→160 balances the ending-cash bridge (ΔCash 60 = CFO 120
          // − Capex 40 − Dividend 20), isolating the recast-vs-raw residuals.
          trace: {
            ...mkPeriod("2025-03-31").trace,
            "BS.FA.CashBank": [
              { statement: "BalanceSheet", key: "Cash and Cash Equivalents", value: 160, matchType: "exact_base" },
            ],
          },
        }),
      ],
      config: DEFAULT_CONFIG,
    });

    const check = summary.checks.find(
      (c) => c.key === "recast-ta-vs-raw" && c.periodEnd === "2025-03-31",
    );
    expect(check).toBeDefined();
    expect(check?.residual).toBe(0);
    expect(check?.status).toBe("confirmed");
    expect(summary.status).toBe("confirmed");
  });

  it("fails reconciliation when reported asset subtotals diverge from recast TA", () => {
    // Reported subtotals sum to 1100, diverging +10% from recast bs.TA = 1000
    // (e.g. a subtotal misparsed or an asset line silently dropped into the
    // OA_Other plug). The recast-ta-vs-raw residual must fail closed. Everything
    // else (incl. the ending-cash bridge) is kept clean so recast-ta-vs-raw is
    // the SOLE driver of the failed status.
    const recastDebug = {
      rawTotalAssets: 1000,
      rawTotalLiabilitiesAndEquity: 1000, // left clean to isolate the TA residual
      rawTotalEquity: 600,
      rawCurrentAssets: 600,
      rawNonCurrentAssets: 500, // sum 1100 vs recast 1000
      explicitOL: 250,
    };
    const summary = evaluateReconciliationResiduals({
      recastData: [
        mkPeriod("2024-03-31"),
        mkPeriod("2025-03-31", {
          recastDebug,
          trace: {
            ...mkPeriod("2025-03-31").trace,
            "BS.FA.CashBank": [
              { statement: "BalanceSheet", key: "Cash and Cash Equivalents", value: 160, matchType: "exact_base" },
            ],
          },
        }),
      ],
      config: DEFAULT_CONFIG,
    });

    const check = summary.checks.find(
      (c) => c.key === "recast-ta-vs-raw" && c.periodEnd === "2025-03-31",
    );
    // ratio = |1000 − 1100| / max(1000, 1100, 1) = 100/1100 ≈ 0.0909 > 5% critical.
    expect(check?.ratio).toBeCloseTo(100 / 1100, 4);
    expect(check?.ratio).toBeGreaterThan(0.05);
    expect(check?.status).toBe("failed");
    // recast-ta-vs-raw is the only breached check, so it alone drives the summary.
    const failedKeys = summary.checks.filter((c) => c.status === "failed").map((c) => c.key);
    expect(failedKeys).toEqual(["recast-ta-vs-raw"]);
    expect(summary.status).toBe("failed");
  });

  // The two other recast-vs-raw ties, each breached alone. Neither had a test,
  // and switching either off left every spec green.
  for (const { key, debug, label } of [
    { key: "external-equity-bridge", label: "recast CSE + MI against the filed total equity", debug: { rawTotalEquity: 660 } },
    { key: "recast-equity-side-vs-raw", label: "CSE + MI + FO + OL against the filed total equity and liabilities", debug: { rawTotalLiabilitiesAndEquity: 1100 } },
  ]) {
    it(`fails ${key} when ${label} diverge`, () => {
      const tied = {
        rawTotalAssets: 1000,
        rawTotalLiabilitiesAndEquity: 1000,
        rawTotalEquity: 600,
        rawCurrentAssets: 400,
        rawNonCurrentAssets: 600,
        explicitOL: 250,
      };
      const recastDebug = { ...tied, ...debug };
      const summary = evaluateReconciliationResiduals({
        recastData: [
          mkPeriod("2024-03-31"),
          mkPeriod("2025-03-31", {
            recastDebug,
            trace: {
              ...mkPeriod("2025-03-31").trace,
              "BS.FA.CashBank": [
                { statement: "BalanceSheet", key: "Cash and Cash Equivalents", value: 160, matchType: "exact_base" },
              ],
            },
          }),
        ],
        config: DEFAULT_CONFIG,
      });
      const failedKeys = summary.checks.filter((c) => c.status === "failed").map((c) => c.key);
      expect(failedKeys).toEqual([key]);
      expect(summary.status).toBe("failed");
    });
  }

  it("skips external-equity-bridge when CSE was derived from the total equity it is compared with", () => {
    // No "Total Stockholders' Equity": the recast sets CSE = Total Equity − MI,
    // so CSE + MI against the filed Total Equity would confirm it against itself.
    const recastDebug = {
      rawTotalAssets: 1000, rawTotalLiabilitiesAndEquity: 1000, rawTotalEquity: 660,
      rawCurrentAssets: 400, rawNonCurrentAssets: 600, explicitOL: 250,
    };
    const run = (stockholdersEquity: number) => evaluateReconciliationResiduals({
      recastData: [
        mkPeriod("2024-03-31"),
        mkPeriod("2025-03-31", {
          recastDebug,
          trace: {
            ...mkPeriod("2025-03-31").trace,
            "BS.FA.CashBank": [
              { statement: "BalanceSheet", key: "Cash and Cash Equivalents", value: 160, matchType: "exact_base" },
            ],
            "BS.TotalStockholdersEquity": [
              stockholdersEquity > 0
                ? { statement: "BalanceSheet", key: "Total Stockholders' Equity", value: stockholdersEquity, matchType: "exact_base" }
                : { statement: "BalanceSheet", key: "Total Stockholders' Equity", value: 0, matchType: "exact_base", note: "unmatched" },
            ],
          },
        }),
      ],
      config: DEFAULT_CONFIG,
    }).checks.find((c) => c.key === "external-equity-bridge" && c.periodEnd === "2025-03-31");
    // Filed: the check runs, and the 60 gap fails it.
    expect(run(600)?.status).toBe("failed");
    // Not filed: there is nothing independent to compare, so no check.
    expect(run(0)).toBeUndefined();
  });

  it("skips share-capital-face-value when the count is capital ÷ face value", () => {
    const shareCountInput = {
      endPeriodShares: 60,
      endPeriodSharesSource: "Share Capital ÷ face value ₹10",
      weightedAverageBasicShares: 58,
      weightedAverageBasicSource: "Weighted Average Number of Shares in Issue - Basic",
      weightedAverageDilutedShares: 58.5,
      weightedAverageDilutedSource: "Weighted Average Number of Shares in Issue - Diluted",
      faceValue: 10,
      shareCapital: 600,
      endPeriodSharesFromCapital: true,
    };
    const summary = evaluateReconciliationResiduals({
      recastData: [mkPeriod("2024-03-31"), mkPeriod("2025-03-31", { shareCountInput })],
      config: DEFAULT_CONFIG,
    });
    expect(summary.checks.some((c) => c.key === "share-capital-face-value" && c.periodEnd === "2025-03-31")).toBe(false);
    // A reported count is still tied out.
    const reported = evaluateReconciliationResiduals({
      recastData: [mkPeriod("2024-03-31"), mkPeriod("2025-03-31", { shareCountInput: { ...shareCountInput, endPeriodSharesFromCapital: false } })],
      config: DEFAULT_CONFIG,
    });
    expect(reported.checks.find((c) => c.key === "share-capital-face-value" && c.periodEnd === "2025-03-31")?.status).toBe("confirmed");
  });

  it("skips recast-ta-vs-raw honestly when a reported asset subtotal is absent", () => {
    // When either subtotal is missing the check cannot run — it must be ABSENT,
    // not silently 'confirmed'. This is the honesty guard: a company that omits
    // the subtotals is not credited with passing an asset-composition check.
    const recastDebug = {
      rawTotalAssets: 1000,
      rawTotalLiabilitiesAndEquity: 1000,
      rawTotalEquity: 600,
      rawCurrentAssets: 400,
      rawNonCurrentAssets: null, // absent → check skipped
      explicitOL: 250,
    };
    const summary = evaluateReconciliationResiduals({
      recastData: [
        mkPeriod("2024-03-31"),
        mkPeriod("2025-03-31", {
          recastDebug,
          trace: {
            ...mkPeriod("2025-03-31").trace,
            "BS.FA.CashBank": [
              { statement: "BalanceSheet", key: "Cash and Cash Equivalents", value: 160, matchType: "exact_base" },
            ],
          },
        }),
      ],
      config: DEFAULT_CONFIG,
    });
    const check = summary.checks.find(
      (c) => c.key === "recast-ta-vs-raw" && c.periodEnd === "2025-03-31",
    );
    expect(check).toBeUndefined();
  });

  // An export that itemizes nothing beyond trade payables and deferred tax
  // (Capitaline's older layouts) cannot reach the coverage floor; there the
  // check reports without gating. Any itemized component keeps it gating.
  const olCase = (itemizedOther: number) => {
    const base = mkPeriod("2025-03-31");
    const cur = mkPeriod("2025-03-31", {
      bs: {
        ...base.bs,
        OL_OtherCurrentLiabilities: itemizedOther,
        OL_ProvisionsCurrent: 0,
        OL_ProvisionsLongTerm: 0,
        OL_CurrentTaxLiabilities: 0,
        OL_NonCurrentTaxLiabilities: 0,
        OL_OtherNonCurrentLiabilities: 0,
      },
      recastDebug: {
        rawTotalAssets: 1000,
        rawTotalLiabilitiesAndEquity: 1000,
        rawTotalEquity: 600,
        rawCurrentAssets: 400,
        rawNonCurrentAssets: 600,
        explicitOL: 85 + itemizedOther, // trade payables 80 + deferred tax 5 (+ the itemized line), of OL 250
      },
      trace: {
        ...base.trace,
        "BS.FA.CashBank": [
          { statement: "BalanceSheet", key: "Cash and Cash Equivalents", value: 160, matchType: "exact_base" },
        ],
      },
    });
    const summary = evaluateReconciliationResiduals({ recastData: [mkPeriod("2024-03-31"), cur], config: DEFAULT_CONFIG });
    return { summary, check: summary.checks.find((c) => c.key === "ol-coverage-bridge" && c.periodEnd === "2025-03-31") };
  };

  it("reports OL coverage without gating when the export itemizes no operating liability beyond trade payables", () => {
    const { summary, check } = olCase(0);
    expect(check?.status).toBe("failed"); // 85 / 250: still shown as a breach
    expect(check?.role).toBe("diagnostic");
    expect(summary.status).toBe("confirmed");
  });

  it("keeps OL coverage gating when any other operating liability is itemized", () => {
    const { summary, check } = olCase(20); // 105 / 250
    expect(check?.status).toBe("failed");
    expect(check?.role).not.toBe("diagnostic");
    expect(summary.status).toBe("failed");
  });
});

describe("what counts as evidence of reconciliation", () => {
  // Two periods carrying only total assets, equity, borrowings, sales and
  // profit: no check that tests the statements has its inputs.
  const sparse = (period_end: string, ta: number, se: number, sales: number, pat: number): RawPeriodData => ({
    company_id: "SPARSE",
    period_end,
    raw_metric_values: {
      "Total Assets__BalanceSheet": ta,
      "Total Stockholders' Equity__BalanceSheet": se,
      "Long Term Borrowings__BalanceSheet": ta * 0.2,
      "Revenue From Operations__ProfitLoss": sales,
      "Profit After Tax__ProfitLoss": pat,
      "Profit Before Tax__ProfitLoss": pat * 1.3,
    },
  });
  const config = { ...DEFAULT_CONFIG, company_type: "industrial" as const, ticker: "SPARSE" };

  it("is not the kw provenance check alone: a run with nothing else is insufficient evidence", () => {
    // It used to be "confirmed", the kw check its only gating check.
    const periods = processCompanyDataFull([sparse("2024-03-31", 1000, 500, 900, 60), sparse("2025-03-31", 1100, 540, 1000, 70)], config).periods;
    const result = evaluateReconciliationResiduals({ recastData: periods, config });
    expect(result.checks.filter((c) => c.role !== "diagnostic").map((c) => c.key)).toEqual(
      expect.arrayContaining(["kw-consistency-bridge"]),
    );
    expect(result.status).toBe("insufficient-evidence");
    expect(result.readiness?.accountsMonitored).toBe(0);
  });

  it("still fails on a kw charged without a structural one, with nothing else to go on", () => {
    const periods = processCompanyDataFull([sparse("2024-03-31", 1000, 500, 900, 60), sparse("2025-03-31", 1100, 540, 1000, 70)], config).periods;
    const unstamped = periods.map((period, i) => (i === periods.length - 1 ? { ...period, kwStructural: null } : period));
    const result = evaluateReconciliationResiduals({ recastData: unstamped as RecastPeriod[], config });
    expect(result.status).toBe("failed");
  });
});
