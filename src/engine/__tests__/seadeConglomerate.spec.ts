/**
 * SEADE conglomerate derivation: the run's segment SOTP routed through the
 * conglomerate-sotp case's evidence contract and guards.
 */
import { describe, expect, it } from "vitest";
import { DEFAULT_CONFIG } from "../types";
import { buildSOTPValuation, type SOTPResult } from "../sotpValuation";
import { sotpEquityPerShare } from "../valuationCommandCenter/helpers";
import type { resolveShareBasis } from "../shareCountTools";
import { deriveSectorCase, type SeadeRunValuation, type SeadeSegmentSotp } from "../seade";
import { evaluateSectorNativeCredit, executeCatalogSectorCase, toSectorNativeCreditResult } from "../sectorCases";
import { CURRENT_SECTOR_CASE_REGISTRY } from "../sectorCases/registry";

const SHARES = 100;
const NFO = 2_000;
const MINORITY = 1_200;
const STAKE = 300;

function runSotp(): SOTPResult {
  return buildSOTPValuation(
    { bs: { NOA: 20_000 }, is: { OI: 3_000 } },
    [
      { name: "CIGARETTES", operatingProfitShare: 0.7, sectorTemplate: "consumer-staples", segmentAssets: 6_000 },
      { name: "PAPERBOARDS", operatingProfitShare: 0.3, sectorTemplate: "industrials", segmentAssets: 14_000 },
    ],
    0.11,
  );
}

function segmentSotp(sotp: SOTPResult, overrides: Partial<SeadeSegmentSotp> = {}): SeadeSegmentSotp {
  return {
    dataSource: "parsed",
    segmentYear: "FY2025",
    segments: sotp.segments.map((segment) => ({
      name: segment.name,
      sectorTemplateId: segment.sectorTemplateId,
      operatingProfit: segment.operatingProfit,
      segmentValue: segment.segmentValue,
    })),
    conglomerateDiscountPct: sotp.conglomerateDiscountPct,
    anchorPeriodEnd: "2025-03-31",
    anchorNfoCr: NFO,
    ...overrides,
  };
}

function run(sotp: SeadeSegmentSotp | null): SeadeRunValuation {
  return { ke: 0.12, kw: 0.11, terminalGrowth: 0.04, minorityClaimCr: MINORITY, nonOperatingAssetsCr: STAKE, source: "test run", segmentSotp: sotp };
}

function derive(runValuation: SeadeRunValuation | undefined) {
  return deriveSectorCase({
    issuerId: "CONGLO",
    companyType: "conglomerate",
    periods: [],
    config: { ...DEFAULT_CONFIG, company_type: "conglomerate" },
    sharesOutstandingCr: SHARES,
    asOf: "2025-03-31",
    runValuation,
  });
}

describe("SEADE conglomerate derivation", () => {
  it("values a conglomerate by the run's filed segments and agrees with the run's SOTP per share", () => {
    const sotp = runSotp();
    expect(sotp.segments).toHaveLength(2);
    const res = derive(run(segmentSotp(sotp)));
    expect(res.derived?.derivationStatus).toBe("ready");
    expect(res.onboardingRow.status).toBe("ready");
    const inputs = res.derived!.inputs;
    if (inputs.caseType !== "conglomerate-sotp") throw new Error("case mismatch");
    expect(inputs.segments.map((segment) => segment.enterpriseValueCr)).toEqual(sotp.segments.map((segment) => segment.segmentValue));
    expect(inputs.segments.every((segment) => segment.netDebtCr === 0 && segment.minorityInterestCr === 0)).toBe(true);
    expect(inputs.holdingCompanyNetDebtCr).toBe(NFO);
    expect(inputs.minorityClaimCr).toBe(MINORITY);
    expect(inputs.nonOperatingAssetsCr).toBe(STAKE);
    expect(inputs.evidence["conglomerate.segment-values"]).toEqual(["segment-finance:FY2025:CIGARETTES", "segment-finance:FY2025:PAPERBOARDS"]);
    expect(res.derived!.provenance["conglomerateDiscountPct"]!.priorUsed).toBe("conglomerate-discount-heuristic");

    const modelId = CURRENT_SECTOR_CASE_REGISTRY.require("conglomerate-sotp").modelId;
    const execution = executeCatalogSectorCase({ modelId, input: inputs });
    const result = execution.caseResult;
    if (result?.status !== "computed") throw new Error(`not computed: ${execution.reasonCodes.join(", ")}`);
    // The run's own SOTP value per share: discounted sum − (NFO − stake) − minority claim.
    const shareBasis = { shares: SHARES } as ReturnType<typeof resolveShareBasis>;
    expect(result.perShareInr).toBeCloseTo(sotpEquityPerShare(sotp, shareBasis, NFO - STAKE, MINORITY)!, 9);
    expect(evaluateSectorNativeCredit(toSectorNativeCreditResult(result)).credited).toBe(true);
  });

  it("fails closed when the run built no SOTP, or built it from a preset", () => {
    for (const runValuation of [undefined, run(null)]) {
      const res = derive(runValuation);
      expect(res.derived?.derivationStatus).toBe("insufficient-evidence");
      expect(res.derived?.missingEvidence).toEqual(["conglomerate.segment-values", "conglomerate.holdco-bridge"]);
      expect(res.onboardingRow.status).toBe("blocked");
    }
    const preset = derive(run(segmentSotp(runSotp(), { dataSource: "preset", segmentYear: null })));
    expect(preset.derived?.derivationStatus).toBe("insufficient-evidence");
    expect(preset.derived?.missingEvidence).toEqual(["conglomerate.segment-values"]);
  });

  it("leaves a single-segment SOTP to the case's guard, which blocks it", () => {
    const sotp = runSotp();
    const single = segmentSotp(sotp, { segments: segmentSotp(sotp).segments.slice(0, 1) });
    const inputs = derive(run(single)).derived!.inputs;
    const modelId = CURRENT_SECTOR_CASE_REGISTRY.require("conglomerate-sotp").modelId;
    const execution = executeCatalogSectorCase({ modelId, input: inputs });
    expect(execution.caseResult?.status).toBe("blocked");
    expect(execution.caseResult && evaluateSectorNativeCredit(toSectorNativeCreditResult(execution.caseResult)).credited).toBe(false);
  });
});
