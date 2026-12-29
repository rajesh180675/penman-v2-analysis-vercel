import { describe, expect, it } from "vitest";
import {
  CURRENT_MODEL_DEFINITIONS,
  CURRENT_MODEL_REGISTRY,
  ValuationModelRegistry,
} from "../../modelCatalog";
import {
  adaptSectorCaseToCatalogResult,
  CURRENT_SECTOR_CASE_REGISTRY,
  evaluateSectorNativeCredit,
  executeCatalogSectorCase,
  executeSectorCase,
  SECTOR_CASE_DEFINITIONS,
  toSectorNativeCreditResult,
  type SectorCaseInput,
  type SectorNativeCreditResult,
} from "..";

const evidence = (...ids: string[]): Readonly<Record<string, readonly string[]>> => Object.fromEntries(
  ids.map((id) => [id, [`evidence:${id}`]]),
);

const CASES: readonly SectorCaseInput[] = [
  {
    caseType: "utility-rab",
    issuerId: "UTILITY",
    asOf: "2026-03-31",
    companyType: "utility",
    sharesOutstandingCr: 100,
    evidence: evidence("utility.rate-base", "utility.tariff-return", "utility.capital-structure"),
    regulatedRateBaseCr: 1_000,
    constructionWorkInProgressCr: 100,
    cwipEligibilityPct: 0.5,
    regulatoryAssetsCr: 50,
    regulatoryLiabilitiesCr: 20,
    regulatedEquityWeight: 0.4,
    allowedReturnOnEquity: 0.14,
    costOfEquity: 0.11,
    terminalGrowth: 0.04,
    netDebtCr: 600,
    minorityClaimCr: 0,
    nonOperatingAssetsCr: 0,
  },
  {
    caseType: "telecom-network",
    issuerId: "TELECOM",
    asOf: "2026-03-31",
    companyType: "telecom",
    sharesOutstandingCr: 600,
    evidence: evidence("telecom.subscriber-arpu", "telecom.network-cash-flow", "telecom.spectrum-lease"),
    subscribersMillions: 300,
    monthlyArpuInr: 200,
    reportedAnnualRevenueCr: 72_000,
    ebitdaMargin: 0.45,
    depreciationPctRevenue: 0.15,
    cashTaxRate: 0.25,
    maintenanceCapexPctRevenue: 0.15,
    spectrumRenewalCapexPctRevenue: 0.05,
    costOfOperations: 0.10,
    terminalGrowth: 0.03,
    netDebtCr: 40_000,
    spectrumObligationsCr: 10_000,
    leaseLiabilitiesCr: 15_000,
    minorityClaimCr: 0,
    nonOperatingAssetsCr: 0,
  },
  {
    caseType: "bank-equity",
    issuerId: "BANK",
    asOf: "2026-03-31",
    companyType: "bank",
    sharesOutstandingCr: 100,
    evidence: evidence("bank.book-roe", "bank.regulatory-capital", "bank.cost-of-equity"),
    commonBookValueCr: 10_000,
    sustainableRoe: 0.16,
    costOfEquity: 0.12,
    terminalGrowth: 0.04,
    capitalAdequacyPct: 18,
    minimumCapitalAdequacyPct: 11.5,
  },
  {
    caseType: "nbfc-funding",
    issuerId: "NBFC",
    asOf: "2026-03-31",
    companyType: "nbfc",
    sharesOutstandingCr: 100,
    evidence: evidence("nbfc.aum-roa", "nbfc.funding-credit-cost", "nbfc.regulatory-capital"),
    commonBookValueCr: 10_000,
    assetsUnderManagementCr: 100_000,
    sustainableRoa: 0.025,
    leverage: 5,
    assetYield: 0.16,
    costOfBorrowing: 0.08,
    creditCost: 0.02,
    costOfEquity: 0.12,
    terminalGrowth: 0.04,
    capitalAdequacyPct: 22,
    minimumCapitalAdequacyPct: 15,
    requiredCapitalBufferPct: 3,
  },
  {
    caseType: "insurance-embedded-value",
    issuerId: "INSURANCE",
    asOf: "2026-03-31",
    companyType: "insurance",
    sharesOutstandingCr: 200,
    evidence: evidence("insurance.embedded-value-vnb", "insurance.solvency"),
    embeddedValueCr: 40_000,
    valueOfNewBusinessCr: 3_000,
    valueOfNewBusinessMultiple: 12,
    solvencyRatioPct: 190,
    minimumSolvencyRatioPct: 150,
  },
  {
    caseType: "conglomerate-sotp",
    issuerId: "CONGLOMERATE",
    asOf: "2026-03-31",
    companyType: "conglomerate",
    sharesOutstandingCr: 100,
    evidence: evidence("conglomerate.segment-values", "conglomerate.holdco-bridge"),
    segments: [
      { segmentId: "energy", enterpriseValueCr: 50_000, netDebtCr: 10_000, minorityInterestCr: 2_000, evidenceRefs: ["segment:energy"] },
      { segmentId: "consumer", enterpriseValueCr: 30_000, netDebtCr: 2_000, minorityInterestCr: 1_000, evidenceRefs: ["segment:consumer"] },
    ],
    conglomerateDiscountPct: 0.10,
    holdingCompanyNetDebtCr: 3_000,
  },
  {
    caseType: "cyclical-mid-cycle",
    issuerId: "CYCLICAL",
    asOf: "2026-03-31",
    companyType: "cyclical",
    sharesOutstandingCr: 100,
    evidence: evidence("cyclical.volume-price-cost", "cyclical.sustaining-capex", "cyclical.net-debt"),
    normalizedVolume: 100,
    midCyclePricePerUnit: 20,
    cashCostPerUnit: 12,
    annualFixedCostsCr: 200,
    depreciationCr: 300,
    sustainingCapexCr: 100,
    cashTaxRate: 0.25,
    costOfOperations: 0.11,
    terminalGrowth: 0.03,
    netDebtCr: 1_000,
    minorityClaimCr: 0,
    nonOperatingAssetsCr: 0,
  },
  {
    caseType: "retail-unit-economics",
    issuerId: "RETAIL",
    asOf: "2026-03-31",
    companyType: "consumer",
    sharesOutstandingCr: 50,
    evidence: evidence("retail.mature-store-cohort", "retail.central-costs-capex", "retail.net-debt"),
    matureStoreCount: 100,
    annualRevenuePerStoreCr: 20,
    storeEbitdaMargin: 0.20,
    centralCostsCr: 100,
    maintenanceCapexPerStoreCr: 0.5,
    cashTaxRate: 0.25,
    costOfOperations: 0.11,
    terminalGrowth: 0.03,
    netDebtCr: 500,
  },
];

describe("sector-native valuation cases", () => {
  it("registers every case against a catalog model", () => {
    expect(CURRENT_SECTOR_CASE_REGISTRY.list()).toHaveLength(8);
    expect(SECTOR_CASE_DEFINITIONS.map((definition) => definition.caseType)).toEqual([
      "utility-rab",
      "telecom-network",
      "bank-equity",
      "nbfc-funding",
      "insurance-embedded-value",
      "conglomerate-sotp",
      "cyclical-mid-cycle",
      "retail-unit-economics",
    ]);
    for (const definition of SECTOR_CASE_DEFINITIONS) {
      expect(CURRENT_MODEL_REGISTRY.get(definition.modelId)).toBeDefined();
    }
  });

  it.each(CASES.map((input) => [input.caseType, input] as const))(
    "computes a finite eligible %s result and adapts it without a fallback",
    (_caseType, input) => {
      const result = executeSectorCase(input);
      expect(result.status).toBe("computed");
      if (result.status !== "computed") throw new Error(result.reasonCodes.join(", "));
      expect(result.eligibility.status).toBe("eligible");
      expect(Number.isFinite(result.equityValueCr)).toBe(true);
      expect(result.equityValueCr).toBeGreaterThan(0);
      expect(Number.isFinite(result.perShareInr)).toBe(true);
      expect(result.guardResults.every((guard) => guard.status === "passed")).toBe(true);

      const catalogResult = adaptSectorCaseToCatalogResult(result);
      expect(catalogResult).toMatchObject({ status: "computed", modelId: result.modelId });
      expect(evaluateSectorNativeCredit(toSectorNativeCreditResult(result))).toMatchObject({
        credited: true,
        reasonCode: "credited",
        lifecycle: "production",
      });
    },
  );

  it("fails closed for missing evidence, wrong family, or a failed economic guard", () => {
    const utility = CASES[0]!;
    if (utility.caseType !== "utility-rab") throw new Error("fixture mismatch");
    const missingEvidence = executeSectorCase({ ...utility, evidence: {} });
    expect(missingEvidence.status).toBe("blocked");
    expect(adaptSectorCaseToCatalogResult(missingEvidence).status).toBe("insufficient-evidence");
    expect(evaluateSectorNativeCredit(toSectorNativeCreditResult(missingEvidence)).credited).toBe(false);

    const wrongFamily = executeSectorCase({ ...utility, companyType: "telecom" });
    expect(wrongFamily.status).toBe("blocked");
    if (wrongFamily.status === "blocked") expect(wrongFamily.eligibility.status).toBe("not-applicable");

    const telecom = CASES[1]!;
    if (telecom.caseType !== "telecom-network") throw new Error("fixture mismatch");
    const invalidSpread = executeSectorCase({ ...telecom, terminalGrowth: telecom.costOfOperations });
    expect(invalidSpread.status).toBe("blocked");
    if (invalidSpread.status === "blocked") {
      expect(invalidSpread.reasonCodes).toContain("telecom-rate-input-invalid");
    }
  });

  it("uses catalog lifecycle metadata and rejects spoofed/non-finite credit", () => {
    const result = executeSectorCase(CASES[0]!);
    const credit = toSectorNativeCreditResult(result);
    expect(evaluateSectorNativeCredit(credit).credited).toBe(true);

    const experimentalDefinitions = CURRENT_MODEL_DEFINITIONS.map((definition) =>
      definition.modelId === credit.modelId
        ? { ...definition, lifecycle: "experimental" as const }
        : definition,
    );
    const experimentalRegistry = ValuationModelRegistry.create("sector-credit-experimental-test", experimentalDefinitions);
    expect(evaluateSectorNativeCredit(credit, CURRENT_SECTOR_CASE_REGISTRY, experimentalRegistry))
      .toMatchObject({ credited: false, reasonCode: "model-not-production" });

    const spoofed: SectorNativeCreditResult = {
      ...credit,
      modelId: "industrial.penman.residual-income",
    };
    expect(evaluateSectorNativeCredit(spoofed)).toMatchObject({ credited: false, reasonCode: "case-model-mismatch" });

    const nonFinite: SectorNativeCreditResult = { ...credit, equityValueCr: Number.POSITIVE_INFINITY };
    expect(evaluateSectorNativeCredit(nonFinite)).toMatchObject({ credited: false, reasonCode: "non-finite-output" });
  });

  it.each(CASES.map((input) => [input.caseType, input] as const))(
    "executes %s through its catalog address and rejects contract drift",
    (_caseType, input) => {
      const binding = CURRENT_SECTOR_CASE_REGISTRY.getCatalogBinding(
        CURRENT_SECTOR_CASE_REGISTRY.require(input.caseType).modelId,
      );
      expect(binding).toBeDefined();
      const result = executeCatalogSectorCase({ modelId: binding!.modelId, input });
      expect(result.status).toBe("computed");
      if (result.status !== "computed") throw new Error(result.reasonCodes.join(", "));
      expect(result.binding.caseType).toBe(input.caseType);
      expect(result.modelResult.status).toBe("computed");

      const drifted = executeCatalogSectorCase({
        modelId: binding!.modelId,
        input: { ...input, unexpectedFallbackValue: 1 },
      });
      expect(drifted.status).toBe("blocked");
      if (drifted.status === "blocked") {
        expect(drifted.caseResult).toBeNull();
        expect(drifted.modelResult.status).toBe("invalid");
        expect(drifted.reasonCodes).toContain("unexpected-field:unexpectedFallbackValue");
      }
    },
  );

  it("rejects catalog IDs that are not bound to a sector case", () => {
    const result = executeCatalogSectorCase({
      modelId: "industrial.penman.residual-income",
      input: CASES[0],
    });
    expect(result).toMatchObject({
      status: "rejected",
      binding: null,
      modelResult: null,
      reasonCodes: ["model-not-sector-bound"],
    });
  });
  it("values regulated equity at B(ROE − g)/(ke − g) and bridges the minority out of it", () => {
    const utility = CASES[0]!;
    if (utility.caseType !== "utility-rab") throw new Error("fixture mismatch");
    // Rate base = 1,000 + 100 × 0.5 + 50 − 20 = 1,080; equity = 1,080 × 0.4 = 432;
    // retention = 0.04 / 0.14; flow = 432 × (0.14 − 0.04) = 43.2; value = 43.2 / 0.07.
    // Year-end equity times ROE is next year's earnings: no further (1 + g).
    const plain = executeSectorCase(utility);
    if (plain.status !== "computed") throw new Error(plain.reasonCodes.join(", "));
    expect(plain.equityValueCr).toBeCloseTo(43.2 / 0.07, 6);
    expect(plain.enterpriseValueCr).toBeCloseTo(43.2 / 0.07 + 600, 6);
    const bridged = executeSectorCase({ ...utility, minorityClaimCr: 100, nonOperatingAssetsCr: 30 });
    if (bridged.status !== "computed") throw new Error(bridged.reasonCodes.join(", "));
    expect(bridged.equityValueCr).toBeCloseTo(43.2 / 0.07 - 100 + 30, 6);
    // The enterprise value is the regulated business's, before the minority.
    expect(bridged.enterpriseValueCr).toBeCloseTo(plain.enterpriseValueCr!, 6);
  });

  it("taxes the telecom case after depreciation and bridges leases once, plus the minority", () => {
    const telecom = CASES[1]!;
    if (telecom.caseType !== "telecom-network") throw new Error("fixture mismatch");
    // EBITDA = 72,000 × 0.45 = 32,400; tax = 25% × (32,400 − 10,800) = 5,400;
    // FCFF = 32,400 − 5,400 − 10,800 − 3,600 = 12,600; EV = 12,600 × 1.03 / 0.07.
    const plain = executeSectorCase(telecom);
    if (plain.status !== "computed") throw new Error(plain.reasonCodes.join(", "));
    expect(plain.diagnostics.operatingTaxCr).toBeCloseTo(5_400, 6);
    expect(plain.diagnostics.normalizedFcffCr).toBeCloseTo(12_600, 6);
    expect(plain.enterpriseValueCr).toBeCloseTo(185_400, 4);
    expect(plain.equityValueCr).toBeCloseTo(185_400 - 40_000 - 10_000 - 15_000, 4);
    const bridged = executeSectorCase({ ...telecom, minorityClaimCr: 5_000, nonOperatingAssetsCr: 1_000 });
    if (bridged.status !== "computed") throw new Error(bridged.reasonCodes.join(", "));
    expect(bridged.equityValueCr).toBeCloseTo(185_400 - 40_000 - 10_000 - 15_000 - 5_000 + 1_000, 4);
    // Net cash is a valid bridge: it adds to the equity.
    const netCash = executeSectorCase({ ...telecom, netDebtCr: -2_000 });
    if (netCash.status !== "computed") throw new Error(netCash.reasonCodes.join(", "));
    expect(netCash.equityValueCr).toBeCloseTo(185_400 + 2_000 - 10_000 - 15_000, 4);
  });

  it("taxes the cyclical case after depreciation and bridges minority and carved-out assets", () => {
    const cyclical = CASES.find((input) => input.caseType === "cyclical-mid-cycle");
    if (cyclical?.caseType !== "cyclical-mid-cycle") throw new Error("fixture mismatch");
    // EBITDA = 100 × 20 − 100 × 12 − 200 = 600; tax = 25% × (600 − 300) = 75;
    // FCFF = 600 − 75 − 100 = 425; EV = 425 × 1.03 / (0.11 − 0.03) = 5,471.875.
    const plain = executeSectorCase(cyclical);
    if (plain.status !== "computed") throw new Error(plain.reasonCodes.join(", "));
    expect(plain.diagnostics.operatingTaxCr).toBeCloseTo(75, 9);
    expect(plain.diagnostics.normalizedFcffCr).toBeCloseTo(425, 9);
    expect(plain.enterpriseValueCr).toBeCloseTo(5_471.875, 6);
    expect(plain.equityValueCr).toBeCloseTo(5_471.875 - 1_000, 6);

    // Taxing EBITDA itself would have charged 25% × 300 more and left 350.
    const bridged = executeSectorCase({ ...cyclical, minorityClaimCr: 400, nonOperatingAssetsCr: 250 });
    if (bridged.status !== "computed") throw new Error(bridged.reasonCodes.join(", "));
    expect(bridged.equityValueCr).toBeCloseTo(5_471.875 - 1_000 - 400 + 250, 6);

    // An operating loss pays no tax: depreciation above EBITDA does not become a credit.
    const loss = executeSectorCase({ ...cyclical, depreciationCr: 900, sustainingCapexCr: 0 });
    if (loss.status !== "computed") throw new Error(loss.reasonCodes.join(", "));
    expect(loss.diagnostics.operatingTaxCr).toBe(0);
    expect(loss.diagnostics.normalizedFcffCr).toBeCloseTo(600, 9);

    const negativeMinority = executeSectorCase({ ...cyclical, minorityClaimCr: -1 });
    expect(negativeMinority.status).toBe("blocked");
    if (negativeMinority.status === "blocked") expect(negativeMinority.reasonCodes).toContain("cyclical-economic-input-invalid");
  });

  it("bridges a conglomerate's unallocated minority claim and carved-out stake once, after the discount", () => {
    const conglomerate = CASES.find((input) => input.caseType === "conglomerate-sotp");
    if (conglomerate?.caseType !== "conglomerate-sotp") throw new Error("fixture mismatch");
    // Segment equity = (50,000 − 10,000 − 2,000) + (30,000 − 2,000 − 1,000) = 65,000;
    // after the 10% discount 58,500; less 3,000 of holding-company net debt, 55,500.
    const plain = executeSectorCase(conglomerate);
    if (plain.status !== "computed") throw new Error(plain.reasonCodes.join(", "));
    expect(plain.equityValueCr).toBeCloseTo(55_500, 9);

    // A minority the filings place in no segment comes off the whole after the
    // discount, as the run's SOTP bridge takes it, and a carved stake is added.
    const bridged = executeSectorCase({ ...conglomerate, minorityClaimCr: 4_000, nonOperatingAssetsCr: 1_500 });
    if (bridged.status !== "computed") throw new Error(bridged.reasonCodes.join(", "));
    expect(bridged.equityValueCr).toBeCloseTo(55_500 - 4_000 + 1_500, 9);
    expect(bridged.diagnostics.minorityClaimCr).toBe(4_000);

    // The catalog entry point accepts the optional fields and rejects a malformed one.
    const modelId = CURRENT_SECTOR_CASE_REGISTRY.require("conglomerate-sotp").modelId;
    const viaCatalog = executeCatalogSectorCase({ modelId, input: { ...conglomerate, minorityClaimCr: 4_000, nonOperatingAssetsCr: 1_500 } });
    expect(viaCatalog.caseResult?.status === "computed" ? viaCatalog.caseResult.equityValueCr : null).toBeCloseTo(53_000, 9);
    const malformed = executeCatalogSectorCase({ modelId, input: { ...conglomerate, minorityClaimCr: "4000" } });
    expect(malformed.status).toBe("blocked");
    expect(malformed.reasonCodes).toContain("finite-number-required:minorityClaimCr");

    const negative = executeSectorCase({ ...conglomerate, minorityClaimCr: -1 });
    expect(negative.status).toBe("blocked");
    if (negative.status === "blocked") expect(negative.reasonCodes).toContain("conglomerate-economic-input-invalid");
  });
});
