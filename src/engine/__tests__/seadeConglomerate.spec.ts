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
      { name: "CIGARETTES", operatingProfitShare: 0.6, sectorTemplate: "consumer-staples", segmentAssets: 6_000 },
      { name: "PAPERBOARDS", operatingProfitShare: 0.25, sectorTemplate: "industrials", segmentAssets: 9_000 },
      { name: "AGRI", operatingProfitShare: 0.15, sectorTemplate: "commodities", segmentAssets: 5_000 },
    ],
    0.11,
  );
}

function segmentSotp(sotp: SOTPResult, overrides: Partial<SeadeSegmentSotp> = {}): SeadeSegmentSotp {
  return {
    dataSource: "parsed",
    segmentYear: "FY2025",
    sotpPreferred: true,
    segments: sotp.segments.map((segment) => ({
      name: segment.name,
      sectorTemplateId: segment.sectorTemplateId,
      operatingProfit: segment.operatingProfit,
      segmentValue: segment.segmentValue,
      valued: true,
    })),
    conglomerateDiscountPct: sotp.conglomerateDiscountPct,
    anchorPeriodEnd: "2025-03-31",
    anchorNfoCr: NFO,
    ...overrides,
  };
}

function run(sotp: SeadeSegmentSotp | null, minorityClaimCr = MINORITY): SeadeRunValuation {
  return { ke: 0.12, kw: 0.11, terminalGrowth: 0.04, minorityClaimCr, nonOperatingAssetsCr: STAKE, source: "test run", segmentSotp: sotp };
}

function execute(runValuation: SeadeRunValuation) {
  const inputs = derive(runValuation).derived!.inputs;
  const modelId = CURRENT_SECTOR_CASE_REGISTRY.require("conglomerate-sotp").modelId;
  return executeCatalogSectorCase({ modelId, input: inputs });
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
    expect(sotp.segments).toHaveLength(3);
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
    expect(inputs.evidence["conglomerate.segment-values"]).toEqual(["segment-finance:FY2025:CIGARETTES", "segment-finance:FY2025:PAPERBOARDS", "segment-finance:FY2025:AGRI"]);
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

  it("fails closed when the run built no SOTP, or one that is not a conglomerate's segment valuation", () => {
    for (const runValuation of [undefined, run(null)]) {
      const res = derive(runValuation);
      expect(res.derived?.derivationStatus).toBe("insufficient-evidence");
      expect(res.derived?.missingEvidence).toEqual(["conglomerate.segment-values", "conglomerate.holdco-bridge"]);
      expect(res.onboardingRow.status).toBe("blocked");
    }
    const sotp = runSotp();
    const refusals: [Partial<SeadeSegmentSotp>, RegExp][] = [
      [{ dataSource: "preset", segmentYear: null }, /preset/],
      [{ segmentYear: null }, /names no filed year/],
      // Two segments on one template, or the run's own assessment declining the SOTP.
      [{ sotpPreferred: false }, /does not value the company by its segments/],
      // A segment the run had no rate to capitalise at is recorded as 0, not valued.
      [{ segments: segmentSotp(sotp).segments.map((segment, index) => (index === 2 ? { ...segment, segmentValue: 0, valued: false } : segment)) }, /could not value 1 segment\(s\): AGRI/],
    ];
    for (const [overrides, reason] of refusals) {
      const res = derive(run(segmentSotp(sotp, overrides)));
      expect(res.derived?.derivationStatus).toBe("insufficient-evidence");
      expect(res.derived?.missingEvidence).toEqual(["conglomerate.segment-values"]);
      expect(res.derived?.reason).toMatch(reason);
    }
  });

  it("passes the run's minority claim through unclamped, so the case refuses a negative one", () => {
    const execution = execute(run(segmentSotp(runSotp()), -50));
    expect(execution.caseResult?.status).toBe("blocked");
    if (execution.caseResult?.status === "blocked") expect(execution.caseResult.reasonCodes).toContain("conglomerate-economic-input-invalid");
  });

  it("leaves a single-segment SOTP to the case's guard, which blocks it", () => {
    const sotp = runSotp();
    // Defence in depth: a run that prefers the SOTP has three segments, but the
    // case's own guard does not rely on it.
    const single = segmentSotp(sotp, { segments: segmentSotp(sotp).segments.slice(0, 1) });
    const execution = execute(run(single));
    expect(execution.caseResult?.status).toBe("blocked");
    expect(execution.caseResult && evaluateSectorNativeCredit(toSectorNativeCreditResult(execution.caseResult)).credited).toBe(false);
  });
});
