/**
 * SEADE — Sector Evidence Auto-Derivation Engine (types)
 *
 * Converts parsed financial evidence (balance sheet, P&L, cash flow) into the
 * typed operational inputs the existing sector-native case calculators need.
 *
 * Design rules:
 * - Pure functions, deterministic, no I/O.
 * - Fail-closed: insufficient evidence returns derivationStatus "insufficient-evidence"
 *   with an explicit missing-fields list; never fabricate inputs.
 * - Provenance is mandatory: every derived input records which source fields
 *   were read, which formula was applied, and which prior (if any) was used.
 * - Additive: consumes existing RecastPeriod[] and EngineConfig; never mutates
 *   the pipeline or the valuation engine.
 */
import type { CompanyType } from "../types";
import type { SectorCaseInput, SectorCaseType } from "../sectorCases/contracts";
import type { SectorOnboardingRow } from "../sectorCases/onboarding";

export const SEADE_SCHEMA_VERSION = "2026-08-seade-v1" as const;

/** How a single derived input was produced. */
export interface DerivationProvenance {
  /** Canonical trace lines / recast fields read, e.g. ["bs.OA_PPE","is.Sales"]. */
  readonly sourceFields: readonly string[];
  /** Human-readable derivation rule, e.g. "PPE + CWIP × eligibility + regulatory deferrals". */
  readonly formula: string;
  /** Sector-template prior key when no direct observation was available, else null. */
  readonly priorUsed: string | null;
  /** "high" = direct observation; "medium" = derived from observed fields; "low" = prior-only. */
  readonly confidence: "high" | "medium" | "low";
}

/** A typed sector case input plus the provenance that produced it. */
export interface DerivedSectorCaseInput<T extends SectorCaseType = SectorCaseType> {
  readonly caseType: T;
  readonly issuerId: string;
  readonly asOf: string;
  readonly inputs: Extract<SectorCaseInput, { caseType: T }>;
  readonly provenance: Readonly<Record<string, DerivationProvenance>>;
  /** Evidence requirement IDs (from the case registry) that could NOT be satisfied. */
  readonly missingEvidence: readonly string[];
  readonly derivationStatus: "ready" | "insufficient-evidence" | "not-applicable";
  /** Why not-applicable or insufficient; empty when ready. */
  readonly reason: string;
}

/** SEADE top-level result. */
export interface SeadeResult {
  readonly schemaVersion: typeof SEADE_SCHEMA_VERSION;
  readonly derived: DerivedSectorCaseInput | null;
  /** Onboarding row compatible with the existing governed-sidecar manifest. */
  readonly onboardingRow: SectorOnboardingRow;
}

/** Input bundle the derivation engine consumes. */
export interface SeadeInput {
  readonly issuerId: string;
  readonly companyType: Exclude<CompanyType, "auto">;
  readonly periods: readonly import("../types").RecastPeriod[];
  readonly config: import("../types").EngineConfig;
  /** Resolved diluted shares in crores (from resolveShareBasis). */
  readonly sharesOutstandingCr: number | null;
  /** Analysis as-of date (YYYY-MM-DD); defaults to latest period_end. */
  readonly asOf?: string | undefined;
  /**
   * The run's own valuation terms (its base case), so a sector case is
   * discounted and bridged as the run's other lenses are (S-9.4C). Absent
   * outside a run; derivations then fall back to config priors and say so.
   */
  readonly runValuation?: SeadeRunValuation | undefined;
}

/** The capital cost, growth and equity bridge one analysis run settled on. */
export interface SeadeRunValuation {
  /** The cost of equity the run's base case discounts equity flows at. */
  readonly ke: number;
  /** The operating cost of capital the run's base case discounts at. */
  readonly kw: number;
  readonly terminalGrowth: number;
  /** The minority's claim the run's bridges subtract. */
  readonly minorityClaimCr: number;
  /** The parent's stake in a carved-out arm, which every equity bridge adds. */
  readonly nonOperatingAssetsCr: number;
  /** Where the terms came from, recorded in provenance. */
  readonly source: string;
  /** The segment SOTP the run built, which the conglomerate case values; absent when it built none. */
  readonly segmentSotp?: SeadeSegmentSotp | null | undefined;
}

/** The run's segment sum of the parts, as the conglomerate case reads it. */
export interface SeadeSegmentSotp {
  /** "parsed" when the segments are the company's filed segment report. A preset is not evidence. */
  readonly dataSource: "parsed" | "preset";
  /** The filed segment year the profit shares come from (e.g. "FY2025"); null for a preset or when the report names none. */
  readonly segmentYear: string | null;
  /**
   * Whether the run itself prefers the SOTP: three or more segments across two
   * or more templates (`buildSotpAssessment`). Two segments on one template only
   * split the consolidated value, and are not a conglomerate's valuation.
   */
  readonly sotpPreferred: boolean;
  readonly segments: readonly {
    readonly name: string;
    readonly sectorTemplateId: string;
    /** The segment's share of the anchor's after-tax operating income. */
    readonly operatingProfit: number;
    /** Its operating value on its own template, at the run's kw plus the template's adjustment. */
    readonly segmentValue: number;
    /** False when the run could not capitalise the segment and recorded 0 for it. */
    readonly valued: boolean;
  }[];
  readonly conglomerateDiscountPct: number;
  /** The period the SOTP was built at (the run's anchor), whose NFO bridges it. */
  readonly anchorPeriodEnd: string;
  readonly anchorNfoCr: number;
}
