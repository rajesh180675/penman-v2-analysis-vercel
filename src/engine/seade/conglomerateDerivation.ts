/**
 * SEADE — conglomerate derivation.
 *
 * Derives ConglomerateSotpCaseInput from the segment sum of the parts the run
 * built (`buildSotpAssessment`): each filed business segment valued on its own
 * sector template, at the run's kw plus that template's adjustment (S-9.4C).
 * It values nothing itself. It routes that SOTP through the sector case's
 * evidence contract and guards (at least two segments, a bounded discount,
 * positive segment equity), so a conglomerate is credited with a sector-native
 * value only when the run valued it by its segments.
 *
 *   segments[i].enterpriseValueCr = the run's value of filed segment i
 *   holdingCompanyNetDebtCr       = the anchor period's NFO
 *   minorityClaimCr               = the run's base-case minority claim
 *   nonOperatingAssetsCr          = the run's carved-out stake
 *
 * The filings report no debt or minority by segment, so each segment carries
 * none and the consolidated claims are bridged once, at the holding level,
 * after the discount. That is the bridge the run's own SOTP value per share
 * takes (`sotpEquityPerShare`), so the two agree.
 *
 * Fail-closed: no run SOTP, or one built from a preset rather than the filed
 * segment report, is insufficient evidence. The conglomerate discount is the
 * run's diversity heuristic (5–12% by distinct templates), recorded as an
 * unsourced prior.
 */
import type { EngineConfig, RecastPeriod } from "../types";
import type { ConglomerateSegmentInput, ConglomerateSotpCaseInput } from "../sectorCases/contracts";
import { prov } from "./derivationUtils";
import type { DerivationProvenance, SeadeRunValuation } from "./types";

export interface ConglomerateDerivationResult {
  readonly input: ConglomerateSotpCaseInput | null;
  readonly provenance: Readonly<Record<string, DerivationProvenance>>;
  readonly missingEvidence: readonly string[];
  readonly reason: string;
}

const REQUIRED_EVIDENCE = ["conglomerate.segment-values", "conglomerate.holdco-bridge"] as const;

export function deriveConglomerateCaseInput(
  _periods: readonly RecastPeriod[],
  _config: EngineConfig,
  issuerId: string,
  asOf: string,
  sharesOutstandingCr: number | null,
  runValuation?: SeadeRunValuation,
): ConglomerateDerivationResult {
  if (sharesOutstandingCr == null || sharesOutstandingCr <= 0) {
    return {
      input: null,
      provenance: {},
      missingEvidence: ["common.share-basis"],
      reason: "Share basis unavailable; cannot produce per-share output.",
    };
  }
  const sotp = runValuation?.segmentSotp ?? null;
  if (!runValuation || !sotp) {
    return {
      input: null,
      provenance: {},
      missingEvidence: [...REQUIRED_EVIDENCE],
      reason: "The run built no segment sum of the parts to value the conglomerate by.",
    };
  }
  if (sotp.dataSource !== "parsed" || !sotp.segmentYear) {
    return {
      input: null,
      provenance: {},
      missingEvidence: ["conglomerate.segment-values"],
      reason: "The run's segments come from a preset, not the company's filed segment report.",
    };
  }

  const year = sotp.segmentYear;
  const segments: ConglomerateSegmentInput[] = sotp.segments.map((segment) => ({
    segmentId: segment.name,
    enterpriseValueCr: segment.segmentValue,
    netDebtCr: 0,
    minorityInterestCr: 0,
    evidenceRefs: [`segment-finance:${year}:${segment.name}`],
  }));
  const segmentRefs = segments.flatMap((segment) => segment.evidenceRefs);
  const minorityClaimCr = Math.max(0, runValuation.minorityClaimCr);
  const nonOperatingAssetsCr = Math.max(0, runValuation.nonOperatingAssetsCr);

  const provenance: Record<string, DerivationProvenance> = {
    segments: prov(
      sotp.segments.map((segment) => `segments.${year}.${segment.name}.result`),
      `Each filed ${year} business segment's share of the anchor's after-tax operating income, valued on its own template `
        + `(${sotp.segments.map((segment) => `${segment.name}: ${segment.sectorTemplateId}`).join("; ")}) at the run's kw plus the template's adjustment`,
      "medium",
    ),
    conglomerateDiscountPct: prov(
      ["run.sotp.conglomerateDiscountPct"],
      "The run's diversity heuristic: 5%, 8% or 12% for 2, 3 or 4+ distinct templates, scaled down when one segment dominates",
      "low",
      "conglomerate-discount-heuristic",
    ),
    holdingCompanyNetDebtCr: prov(
      [`anchor.${sotp.anchorPeriodEnd}.bs.NFO`],
      "Consolidated NFO at the period the SOTP was built at. The filings report no debt by segment, so all of it sits at the holding level",
      "high",
    ),
    minorityClaimCr: prov(
      ["run.base.minorityClaim"],
      `Minority claim = the run's base-case claim (${runValuation.source}), subtracted once after the discount`,
      "high",
    ),
    nonOperatingAssetsCr: prov(
      ["run.base.carvedArmStake"],
      `Carved-out stake = the run's base-case value (${runValuation.source})`,
      "high",
    ),
  };

  const input: ConglomerateSotpCaseInput = {
    caseType: "conglomerate-sotp",
    issuerId,
    asOf,
    companyType: "conglomerate",
    sharesOutstandingCr,
    evidence: {
      "conglomerate.segment-values": segmentRefs,
      "conglomerate.holdco-bridge": [`seade:derived:holdco-bridge:${sotp.anchorPeriodEnd}`],
    },
    segments,
    conglomerateDiscountPct: sotp.conglomerateDiscountPct,
    holdingCompanyNetDebtCr: sotp.anchorNfoCr,
    minorityClaimCr,
    nonOperatingAssetsCr,
  };

  return { input, provenance, missingEvidence: [], reason: "" };
}
