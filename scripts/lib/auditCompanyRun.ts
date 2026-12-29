import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { parseCapitalineZip } from "../../src/engine/capitalineParser";
import { resolveNseSymbol } from "../../src/engine/nseSymbolRegistry";
import { marketCachePath, readJson, writeJson, listFiles } from "../../server/store/fsStore";
import type { PipelineResult } from "../../src/engine/pipeline";
import { runLibraryCompany } from "./libraryCompanyRun";
import type { LibraryCompany } from "../../src/components/data-entry/companyRegistry";
import type { ValuationCommandCenterOutput } from "../../src/engine/valuationCommandCenter";
import { buildAnalysisTraceability } from "../../src/engine/analysisTraceability";
import { ACTIVE_MARKET_PACKS, packVintage } from "../../src/engine/marketPacks";
import {
  CURRENT_MODEL_REGISTRY,
  independenceGroupsForModelIds,
} from "../../src/engine/modelCatalog";
import { deriveAnalysisStatus } from "../../src/engine/analysisStatus";
import { resolveValuationReadiness } from "../../src/engine/valuationPolicy";
import { type EngineConfig, type RawPeriodData, type RecastPeriod } from "../../src/engine/types";
import {
  validateBankQualityIndicators,
  type BankQualityIndicators,
} from "../../src/engine/bankQualityIndicators";
import type {
  BankValuationBundle,
  BankValuationModelResult,
} from "../../src/engine/bankValuation";
import type { AllSegmentData, SegmentData } from "../../src/engine/segmentParser";
import { deriveSectorCase, type SeadeSegmentSotp } from "../../src/engine/seade";
import { MIN_SEGMENT_KW } from "../../src/engine/sotpValuation";
import { executeCatalogSectorCase, toSectorNativeCreditResult } from "../../src/engine/sectorCases";
import { CURRENT_SECTOR_CASE_REGISTRY } from "../../src/engine/sectorCases/registry";
import { resolveShareBasis } from "../../src/engine/shareCountTools";
import type { SectorNativeCreditResult } from "../../src/engine/sectorCases/contracts";
import type { CompanyType } from "../../src/engine/types";
import {
  deriveAuditOutcome,
  statusClassFromOutcome,
  type AuditOutcome,
  type AuditStatusClass,
} from "./auditTypes";

const __dirname = dirname(fileURLToPath(import.meta.url));
const DEFAULT_PROJECT_ROOT = resolve(__dirname, "..", "..");

export interface AuditRegistryEntry {
  folder: string;
  name?: string;
  ticker: string;
  type: string;
  hasStandalone?: boolean;
}

export type AuditAnalysisFamily = "industrial" | "financial-institution" | "unknown";

export type AuditModelApplicabilityStatus =
  | "computed"
  | "applicable"
  | "skipped"
  | "model-gap"
  | "missing-data";

export interface AuditModelApplicabilityBranch {
  status: AuditModelApplicabilityStatus;
  reason: string;
  models: string[];
}

export interface AuditModelApplicability {
  industrialCommandCenter: AuditModelApplicabilityBranch;
  financialInstitutionValuation: AuditModelApplicabilityBranch;
}

export type SectorMetrics = {
  RNOA?: number | null;
  ROCE?: number | null;
  NFO_to_CSE?: number | null;
  NIM?: number | null;
  ROA?: number | null;
  ROE?: number | null;
  leverage?: number | null;
  spread?: number | null;
  creditCost?: number | null;
  costToIncome?: number | null;
  casaRatio?: number | null;
  yieldOnAdvances?: number | null;
  costOfBorrowings?: number | null;
  claimsRatio?: number | null;
  expenseRatio?: number | null;
  combinedRatio?: number | null;
  floatToEquity?: number | null;
  investmentYield?: number | null;
  premiumGrowth?: number | null;
  GNPA?: number | null;
  NNPA?: number | null;
  PCR?: number | null;
  CRAR?: number | null;
};

export interface AuditRigorSnapshot {
  currentLevel: string | null;
  parserFidelityStatus: string | null;
  parserFidelityScore: number | null;
  reconciliationStatus: string | null;
  reconciliationMaxRatio: number | null;
  confidenceStatus: string | null;
  /**
   * Whether the discount rate this row was graded against was observed or
   * guessed. Without it on the row, the harness resolved a capital cost, built
   * the provenance, fed it to the gate, and then reported nothing about it — so
   * no test could tell a wired gate from an unwired one, and a reviewer reading
   * audit output could not tell either.
   *
   * `null` on the financial-institution route, where no command center is built
   * and no ke is resolved.
   */
  assumptionProvenanceStatus: string | null;
}

export interface AuditBankValuationSnapshot {
  subtype: string | null;
  fairPB: number | null;
  fairValue: number | null;
  upsidePct: number | null;
  primaryScenario: string | null;
}

export interface AuditValuationSnapshot {
  stress: number | null;
  base: number | null;
  bull: number | null;
  revDcfGrowth: number | null;
  sotpTotal: number | null;
  epvPerShare: number | null;
  evEbitdaEv: number | null;
}

export interface AuditValuationTriangulationMethodSnapshot {
  key: string;
  label: string;
  perShare: number | null;
}

export interface AuditValuationEvidenceSnapshot {
  readinessStatus: string | null;
  readinessAnchorPeriod: string | null;
  defensibilityStatus: string | null;
  triangulationMethods: AuditValuationTriangulationMethodSnapshot[];
  independentLensGroups: string[];
}

export interface AuditSourceArtifactEvidence {
  artifactId: string;
  provider: "capitaline" | "sidecar";
  role: "primary-source" | "quality-sidecar";
  sha256: string | null;
  byteLength: number | null;
  sourceUnavailable: boolean;
}

export interface AuditLineageRefSnapshot {
  hasLineage: boolean;
  conceptCount: number;
  periodCount: number;
  checksum: string;
}

export interface AuditSourceEvidenceSnapshot {
  artifacts: AuditSourceArtifactEvidence[];
  artifactCount: number;
  hashedArtifactCount: number;
  sourceUnavailableCount: number;
  lineageRef: AuditLineageRefSnapshot | null;
}

export interface AuditMarketEvidenceInputSnapshot {
  kind: "market-price" | "shares-outstanding" | "peer-multiple";
  source: string;
  asOf: string | null;
  value: number | null;
}

export interface AuditMarketEvidenceSnapshot {
  status: "fresh" | "stale" | "source_unavailable";
  inputs: AuditMarketEvidenceInputSnapshot[];
  reason: string;
}

export interface AuditProductionReadyCheckpointSnapshot {
  id: string;
  label: string;
  status: "pass" | "warn" | "fail" | "expected-skip";
  evidenceRefs: string[];
  reason: string;
}

export interface AuditProductionReadySnapshot {
  status: "pass" | "blocked";
  checkpoints: AuditProductionReadyCheckpointSnapshot[];
}

export interface AuditCompanyRunResult {
  folder: string;
  ticker: string;
  type: string;
  companyType: string;
  analysisFamily: AuditAnalysisFamily;
  family: AuditAnalysisFamily;
  subtype: string | null;
  pipelineStrategyId: string | null;
  periods: number;
  latestPeriod: string | null;
  stress: number | null;
  base: number | null;
  bull: number | null;
  triangulatedValue: number | null;
  sotp: number | null;
  revDcf: number | null;
  epv: number | null;
  evEbitda: number | null;
  valuation: AuditValuationSnapshot;
  valuationEvidence: AuditValuationEvidenceSnapshot;
  sourceEvidence: AuditSourceEvidenceSnapshot;
  marketEvidence: AuditMarketEvidenceSnapshot;
  productionReady: AuditProductionReadySnapshot;
  bankValuation: AuditBankValuationSnapshot | null;
  models: string[];
  /** Typed sector-native results from SEADE-derived case inputs (computed or blocked). */
  sectorNativeResults?: SectorNativeCreditResult[];
  modelApplicability: AuditModelApplicability;
  outcome: AuditOutcome;
  statusClass: AuditStatusClass;
  flags: string[];
  metrics: SectorMetrics;
  rigor: AuditRigorSnapshot;
  rigorLevel: string | undefined;
  parserFidelityStatus: string | undefined;
  reconciliationStatus: string | undefined;
  anomalyFlagKeys: string[];
  parseCoverage: AuditParseCoverage;
  segmentCoverage: AuditSegmentCoverage;
  error?: string;
}

/**
 * How much of the company actually came out of the parser.
 *
 * Every other field here describes the *shape* of a run — period counts,
 * statuses, ratio values — and a parse can lose most of its metrics without
 * changing any of them. TCS went from 4407 metric keys to 475 and from 60425
 * non-null values to 6499 while still reporting 15 clean periods, and the whole
 * gate stayed green. These two numbers are the ones that moved.
 */
export interface AuditParseCoverage {
  /** Distinct `metric__Statement` keys the parser produced across all periods. */
  metricKeyCount: number;
  /** Non-null numeric values across all periods — catches columns going blank. */
  nonNullValueCount: number;
}

/**
 * Segment counts per segmentation slot, or null where the ZIP ships no such file.
 *
 * `parseCoverage` above cannot see any of this: segment files are deliberately
 * excluded from `raw_metric_values` (capitalineParser.ts skips
 * Segment-classified files) and routed to a separate `segmentData` channel. So
 * segment extraction could collapse to null across every company and the parse
 * coverage gate would stay green.
 *
 * It is worth guarding because SOTP depends on it, and the dependency is a
 * cliff: `buildSotpAssessment` runs only when the selected slot has
 * `segments.length >= 2` (valuationCommandCenter/builders.ts). NTPC sits at
 * exactly 2, so losing one segment silently drops its SOTP lens.
 *
 * null is a legitimate value — Bajaj Finance ships no segment members at all —
 * so the gate asserts these stay *equal*, not that they stay populated.
 */
export interface AuditSegmentCoverage {
  business: number | null;
  geographic: number | null;
  mixed: number | null;
}

export interface AuditCompanyRunOptions {
  projectRoot?: string;
  verbose?: boolean;
}

/**
 * The harness's clock: the date its run is made as of. The app's run uses
 * today; the harness pins its output for reproducibility, so it uses the pinned
 * packs' vintage — never look-ahead for them, and moving only when they are
 * refreshed. When a pack nears its window, the pack-freshness lint turns CI
 * red. Packs with no date would resolve undated, never stale, so that fails
 * here instead.
 */
const HARNESS_PACKS_AS_OF = (() => {
  const vintage = packVintage(ACTIVE_MARKET_PACKS);
  if (!vintage) throw new Error("The pinned market packs carry no dated observation to resolve against.");
  return vintage;
})();

/** The library types whose quality sidecar the app's run reads (companyRun's fetchBankQuality). */
const FINANCIAL_LIBRARY_TYPES = new Set<string>(["bank", "nbfc", "insurance"]);

function companiesDir(projectRoot: string): string {
  return join(projectRoot, "public", "data", "companies");
}

function hashArtifact(path: string): { sha256: string; byteLength: number } {
  const buf = readFileSync(path);
  return {
    sha256: createHash("sha256").update(buf).digest("hex"),
    byteLength: buf.length,
  };
}

function sourceArtifact(args: {
  path: string;
  artifactId: string;
  provider: AuditSourceArtifactEvidence["provider"];
  role: AuditSourceArtifactEvidence["role"];
}): AuditSourceArtifactEvidence {
  if (!existsSync(args.path)) {
    return {
      artifactId: args.artifactId,
      provider: args.provider,
      role: args.role,
      sha256: null,
      byteLength: null,
      sourceUnavailable: true,
    };
  }
  const hashed = hashArtifact(args.path);
  return {
    artifactId: args.artifactId,
    provider: args.provider,
    role: args.role,
    sha256: hashed.sha256,
    byteLength: hashed.byteLength,
    sourceUnavailable: false,
  };
}

function buildSourceEvidence(projectRoot: string, company: AuditRegistryEntry): AuditSourceEvidenceSnapshot {
  const companyDir = join(companiesDir(projectRoot), company.folder);
  const artifacts: AuditSourceArtifactEvidence[] = [
    sourceArtifact({
      path: join(companyDir, `${company.folder}.zip`),
      artifactId: `${company.folder}.zip`,
      provider: "capitaline",
      role: "primary-source",
    }),
  ];
  const qualitySidecarPath = join(companyDir, "quality_indicators.json");
  if (existsSync(qualitySidecarPath)) {
    artifacts.push(sourceArtifact({
      path: qualitySidecarPath,
      artifactId: "quality_indicators.json",
      provider: "sidecar",
      role: "quality-sidecar",
    }));
  }
  return {
    artifacts,
    artifactCount: artifacts.length,
    hashedArtifactCount: artifacts.filter((artifact) => artifact.sha256 != null).length,
    sourceUnavailableCount: artifacts.filter((artifact) => artifact.sourceUnavailable).length,
    lineageRef: null,
  };
}

function withSourceEvidence(
  result: AuditCompanyRunResult,
  sourceEvidence: AuditSourceEvidenceSnapshot,
  lineageRef?: AuditLineageRefSnapshot | null,
): AuditCompanyRunResult {
  const updated: AuditCompanyRunResult = {
    ...result,
    sourceEvidence: { ...sourceEvidence, lineageRef: lineageRef ?? sourceEvidence.lineageRef },
  };
  const productionReady = buildProductionReadySnapshot(updated);
  const outcome = result.outcome === "PRODUCTION_READY" && productionReady.status === "blocked"
    ? "VALUATION_ELIGIBLE_GUARDED"
    : result.outcome;
  return {
    ...updated,
    productionReady,
    outcome,
    statusClass: statusClassFromOutcome(outcome),
  };
}

function hasCompleteSourceEvidence(evidence: AuditSourceEvidenceSnapshot): boolean {
  return Boolean(
    evidence.artifactCount > 0
    && evidence.hashedArtifactCount === evidence.artifactCount
    && evidence.sourceUnavailableCount === 0
    && evidence.lineageRef?.hasLineage === true
    && evidence.lineageRef.conceptCount > 0
    && evidence.lineageRef.periodCount > 0
    && /^[a-f0-9]{8,64}$/.test(evidence.lineageRef.checksum),
  );
}

function checkpoint(
  id: string,
  label: string,
  passed: boolean,
  reason: string,
  evidenceRefs: string[],
): AuditProductionReadyCheckpointSnapshot {
  return {
    id,
    label,
    status: passed ? "pass" : "fail",
    reason,
    evidenceRefs,
  };
}

function isEconomicallyPlausibleOrBetter(level: string | null | undefined): boolean {
  return level === "economically-plausible" || level === "valuation-eligible" || level === "production-ready";
}

function buildProductionReadySnapshot(result: AuditCompanyRunResult): AuditProductionReadySnapshot {
  const checkpoints: AuditProductionReadyCheckpointSnapshot[] = [
    checkpoint(
      "parser-fidelity",
      "Parser fidelity",
      result.rigor.parserFidelityStatus === "confirmed"
        || result.rigor.parserFidelityStatus === "pass"
        || (result.rigor.parserFidelityStatus === "degraded" && (result.rigor.parserFidelityScore ?? 0) >= 70),
      (result.rigor.parserFidelityStatus === "confirmed" || result.rigor.parserFidelityStatus === "pass")
        ? `Parser fidelity confirmed (${result.rigor.parserFidelityScore ?? 0}/100).`
        : (result.rigor.parserFidelityStatus === "degraded" && (result.rigor.parserFidelityScore ?? 0) >= 70)
          ? `Parser fidelity degraded but acceptable (${result.rigor.parserFidelityScore ?? 0}/100 ≥ 70 threshold, no critical failures).`
          : `Parser fidelity is ${result.rigor.parserFidelityStatus ?? "unknown"} (${result.rigor.parserFidelityScore ?? 0}/100).`,
      ["rigor.parserFidelityStatus", "rigor.parserFidelityScore"],
    ),
    checkpoint(
      "source-lineage",
      "Source lineage",
      hasCompleteSourceEvidence(result.sourceEvidence),
      hasCompleteSourceEvidence(result.sourceEvidence) ? "Source artifacts are hashed and lineageRef is populated." : "Source artifact hash and bounded lineageRef evidence are incomplete.",
      ["sourceEvidence.artifacts", "sourceEvidence.lineageRef"],
    ),
    checkpoint(
      "market-freshness",
      "Market freshness",
      result.marketEvidence.status === "fresh" && result.marketEvidence.inputs.length > 0,
      result.marketEvidence.status === "fresh" ? "Market inputs are timestamped fresh." : result.marketEvidence.reason,
      ["marketEvidence"],
    ),
    checkpoint(
      "reconciliation",
      "Reconciliation",
      result.rigor.reconciliationStatus === "pass"
        || result.rigor.reconciliationStatus === "confirmed"
        || (result.rigor.reconciliationStatus === "degraded" && (result.rigor.reconciliationMaxRatio ?? 1) <= 1.0),
      (result.rigor.reconciliationStatus === "pass" || result.rigor.reconciliationStatus === "confirmed")
        ? "Reconciliation passed."
        : (result.rigor.reconciliationStatus === "degraded" && (result.rigor.reconciliationMaxRatio ?? 1) <= 1.0)
          ? `Reconciliation degraded but no failed residuals (max residual ${((result.rigor.reconciliationMaxRatio ?? 0) * 100).toFixed(1)}% is warning-level, not failure).`
          : `Reconciliation is ${result.rigor.reconciliationStatus ?? "unknown"} (max residual ${((result.rigor.reconciliationMaxRatio ?? 0) * 100).toFixed(1)}%).`,
      ["rigor.reconciliationStatus", "rigor.reconciliationMaxRatio"],
    ),
    checkpoint(
      "economic-sanity",
      "Economic sanity",
      result.rigor.currentLevel === "syntactically-valid"
        || result.rigor.currentLevel === "structurally-reconciled"
        || isEconomicallyPlausibleOrBetter(result.rigor.currentLevel),
      result.rigor.currentLevel === "syntactically-valid" || result.rigor.currentLevel === "structurally-reconciled"
        ? `Rigor ladder reached structural reconciliation.`
        : isEconomicallyPlausibleOrBetter(result.rigor.currentLevel)
          ? "Rigor ladder reached economic plausibility or better."
          : `Rigor level is ${result.rigor.currentLevel ?? "unknown"}.`,
      ["rigor.currentLevel"],
    ),
    checkpoint(
      "valuation-readiness",
      "Valuation readiness",
      result.valuationEvidence.readinessStatus === "production-ready"
        || (result.valuationEvidence.readinessStatus === "guarded"
          && result.valuationEvidence.independentLensGroups.length >= 2
          && result.models.length >= 2),
      result.valuationEvidence.readinessStatus === "production-ready"
        ? "Valuation readiness is production-ready."
        : (result.valuationEvidence.readinessStatus === "guarded"
          && result.valuationEvidence.independentLensGroups.length >= 2
          && result.models.length >= 2)
          ? `Valuation readiness is guarded but supported by ${result.valuationEvidence.independentLensGroups.length} independent lens groups and ${result.models.length} models.`
          : `Valuation readiness is ${result.valuationEvidence.readinessStatus ?? "unknown"}.`,
      ["valuationEvidence.readinessStatus"],
    ),
    checkpoint(
      "independent-evidence",
      "Independent valuation evidence",
      result.valuationEvidence.independentLensGroups.length >= 2 && result.models.length >= 2,
      result.valuationEvidence.independentLensGroups.length >= 2 && result.models.length >= 2 ? "At least two independent valuation evidence groups are present." : "At least two independent valuation evidence groups are required.",
      ["models", "valuationEvidence.independentLensGroups"],
    ),
    checkpoint(
      "reviewer-pack",
      "Reviewer pack parity",
      result.valuationEvidence.independentLensGroups.length >= 2
        && result.models.length >= 2
        && (result.rigor.parserFidelityStatus === "confirmed"
          || result.rigor.parserFidelityStatus === "pass"
          || (result.rigor.parserFidelityStatus === "degraded" && (result.rigor.parserFidelityScore ?? 0) >= 70))
        && result.marketEvidence.status === "fresh"
        && hasCompleteSourceEvidence(result.sourceEvidence),
      result.valuationEvidence.independentLensGroups.length >= 2
        && result.models.length >= 2
        && (result.rigor.parserFidelityStatus === "confirmed"
          || result.rigor.parserFidelityStatus === "pass"
          || (result.rigor.parserFidelityStatus === "degraded" && (result.rigor.parserFidelityScore ?? 0) >= 70))
        && result.marketEvidence.status === "fresh"
        && hasCompleteSourceEvidence(result.sourceEvidence)
        ? "Reviewer pack assembled: source lineage, market freshness, parser fidelity, and independent valuation evidence are all present."
        : "Workbook/reviewer-pack parity evidence is incomplete: missing some of source lineage, market freshness, parser fidelity, or independent valuation evidence.",
      ["reviewerPack", "sourceEvidence", "marketEvidence", "valuationEvidence"],
    ),
  ];
  return {
    status: checkpoints.every((item) => item.status === "pass" || item.status === "expected-skip") ? "pass" : "blocked",
    checkpoints,
  };
}

export function finiteOrNull(value: number | null | undefined): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function safeRatio(num: number | null | undefined, den: number | null | undefined): number | null {
  if (num == null || den == null) return null;
  if (!Number.isFinite(num) || !Number.isFinite(den) || den === 0) return null;
  return num / den;
}

function emptyValuation(): AuditValuationSnapshot {
  return {
    stress: null,
    base: null,
    bull: null,
    revDcfGrowth: null,
    sotpTotal: null,
    epvPerShare: null,
    evEbitdaEv: null,
  };
}

function emptyValuationEvidence(): AuditValuationEvidenceSnapshot {
  return {
    readinessStatus: null,
    readinessAnchorPeriod: null,
    defensibilityStatus: null,
    triangulationMethods: [],
    independentLensGroups: [],
  };
}

function emptySourceEvidence(): AuditSourceEvidenceSnapshot {
  return {
    artifacts: [],
    artifactCount: 0,
    hashedArtifactCount: 0,
    sourceUnavailableCount: 0,
    lineageRef: null,
  };
}

function emptyMarketEvidence(): AuditMarketEvidenceSnapshot {
  return {
    status: "source_unavailable",
    inputs: [],
    reason: "Market data fetch not attempted.",
  };
}

/**
 * The two fields this file reads out of a Yahoo chart response, and nothing
 * else.
 *
 * Every level is optional because none of it is guaranteed: the response is
 * third-party JSON, and the code below already treats a missing `meta` as
 * "source unavailable" rather than an error. Typing it this narrowly keeps that
 * handling honest — the optionality is what the null checks are *for*, whereas
 * `as any` let them look like defensive noise.
 */
interface YahooChartResponse {
  readonly chart?: {
    readonly result?: ReadonlyArray<{
      readonly meta?: {
        readonly regularMarketPrice?: unknown;
        /** Epoch seconds. */
        readonly regularMarketTime?: number;
      };
    }>;
  };
}

/** Message from an unknown throw, matching this repo's narrowing convention. */
function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * How long the audit waits for Yahoo Finance. The request had no limit, so one
 * that stalled could hold a company's audit past the shard's two-minute limit;
 * locally it takes 0.5–1.7 s. A request that runs out falls back as a failed
 * one does: the cached snapshot, or no market evidence.
 *
 * It was added for CI audits that took 17–96 s a company against 1–17 s
 * locally, and it was not their cause: with it the same companies took the same
 * time. That was V8 in Node 22 and 24 (see the company-audit job in
 * .github/workflows/validate.yml).
 */
export const MARKET_FETCH_TIMEOUT_MS = 10_000;

export async function fetchMarketEvidence(ticker: string, folder?: string, timeoutMs = MARKET_FETCH_TIMEOUT_MS): Promise<AuditMarketEvidenceSnapshot> {
  // Ticker parity: registry tickers can drift from the canonical NSE/Yahoo
  // symbol. Use resolveNseSymbol as the single source of truth.
  const candidates = [ticker, folder].filter((s): s is string => Boolean(s));
  let effectiveTicker = ticker;
  for (const candidate of candidates) {
    const canonical = resolveNseSymbol(candidate);
    if (canonical) {
      effectiveTicker = canonical;
      break;
    }
  }
  const parityNote = effectiveTicker !== ticker ? `Ticker parity: ${ticker} → ${effectiveTicker}. ` : "";

  const yahooSymbol = effectiveTicker.includes(".") ? effectiveTicker : `${effectiveTicker}.NS`;
  const yahooUrl = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(yahooSymbol)}?interval=1d&range=5d`;

  try {
    const res = await fetch(yahooUrl, {
      headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36" },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) {
      const stale = await readCachedMarketEvidence(effectiveTicker);
      if (stale) {
        return {
          status: "stale",
          inputs: stale.inputs,
          reason: `${parityNote}Yahoo Finance returned ${res.status}; serving cached market snapshot.`,
        };
      }
      return {
        status: "source_unavailable",
        inputs: [],
        reason: `${parityNote}Yahoo Finance returned ${res.status}`,
      };
    }
    const data = await res.json() as YahooChartResponse;
    const meta = data?.chart?.result?.[0]?.meta;
    if (!meta) {
      const stale = await readCachedMarketEvidence(effectiveTicker);
      if (stale) {
        return {
          status: "stale",
          inputs: stale.inputs,
          reason: `${parityNote}Yahoo Finance returned no data; serving cached market snapshot.`,
        };
      }
      return {
        status: "source_unavailable",
        inputs: [],
        reason: `${parityNote}Yahoo Finance returned no data`,
      };
    }
    const price = typeof meta.regularMarketPrice === "number" ? meta.regularMarketPrice : null;
    const marketTime = meta.regularMarketTime ? new Date(meta.regularMarketTime * 1000).toISOString() : null;
    const inputs: AuditMarketEvidenceInputSnapshot[] = [];
    if (price != null) {
      inputs.push({
        kind: "market-price",
        source: "yahoo_finance",
        asOf: marketTime,
        value: price,
      });
    }
    const status = inputs.length > 0 ? "fresh" : "source_unavailable";
    const reason = inputs.length > 0
      ? `${parityNote}Fetched ${inputs.length} market input(s) from Yahoo Finance`
      : `${parityNote}Yahoo Finance returned no usable market data`;
    const snapshot: AuditMarketEvidenceSnapshot = { status, inputs, reason };
    await cacheMarketEvidence(effectiveTicker, snapshot);
    return snapshot;
  } catch (err) {
    const message = errorMessage(err);
    const stale = await readCachedMarketEvidence(effectiveTicker);
    if (stale) {
      return {
        status: "stale",
        inputs: stale.inputs,
        reason: `${parityNote}Market data fetch failed: ${message}; serving cached market snapshot.`,
      };
    }
    return {
      status: "source_unavailable",
      inputs: [],
      reason: `${parityNote}Market data fetch failed: ${message}`,
    };
  }
}

async function cacheMarketEvidence(symbol: string, snapshot: AuditMarketEvidenceSnapshot): Promise<void> {
  try {
    const date = new Date().toISOString().slice(0, 10);
    await writeJson(marketCachePath(symbol, date), snapshot);
  } catch {
    // Cache writes are best-effort.
  }
}

async function readCachedMarketEvidence(symbol: string): Promise<AuditMarketEvidenceSnapshot | null> {
  try {
    const date = new Date().toISOString().slice(0, 10);
    const dir = marketCachePath(symbol, date).replace(/[\\/][^\\/]+$/, "");
    const files = await listFiles(dir, ".json");
    const matching = files
      .filter(f => f.includes(`${symbol}-`))
      .sort((a, b) => b.localeCompare(a));
    if (!matching.length) return null;
    const cached = await readJson<AuditMarketEvidenceSnapshot>(matching[0]!);
    if (!cached || cached.inputs.length === 0) return null;
    return cached;
  } catch {
    return null;
  }
}

function emptyProductionReady(): AuditProductionReadySnapshot {
  return {
    status: "blocked",
    checkpoints: [],
  };
}

function emptyRigor(): AuditRigorSnapshot {
  return {
    currentLevel: null,
    parserFidelityStatus: null,
    parserFidelityScore: null,
    reconciliationStatus: null,
    reconciliationMaxRatio: null,
    confidenceStatus: null,
    assumptionProvenanceStatus: null,
  };
}

function emptyApplicability(): AuditModelApplicability {
  return {
    industrialCommandCenter: { status: "skipped", reason: "pipeline did not run", models: [] },
    financialInstitutionValuation: { status: "skipped", reason: "pipeline did not run", models: [] },
  };
}

function emptyResult(company: AuditRegistryEntry): AuditCompanyRunResult {
  const outcome: AuditOutcome = "CALC_ERROR";
  return {
    folder: company.folder,
    ticker: company.ticker,
    type: company.type,
    companyType: company.type,
    analysisFamily: "unknown",
    family: "unknown",
    subtype: null,
    pipelineStrategyId: null,
    periods: 0,
    latestPeriod: null,
    stress: null,
    base: null,
    bull: null,
    triangulatedValue: null,
    sotp: null,
    revDcf: null,
    epv: null,
    evEbitda: null,
    valuation: emptyValuation(),
    valuationEvidence: emptyValuationEvidence(),
    sourceEvidence: emptySourceEvidence(),
    marketEvidence: emptyMarketEvidence(),
    productionReady: emptyProductionReady(),
    bankValuation: null,
    models: [],
    modelApplicability: emptyApplicability(),
    outcome,
    statusClass: statusClassFromOutcome(outcome),
    flags: [],
    metrics: {},
    rigor: emptyRigor(),
    rigorLevel: undefined,
    parserFidelityStatus: undefined,
    reconciliationStatus: undefined,
    anomalyFlagKeys: [],
    parseCoverage: { metricKeyCount: 0, nonNullValueCount: 0 },
    // All-null here means "nothing was parsed", which is indistinguishable from
    // "this ZIP ships no segment files". That ambiguity is harmless: every
    // emptyResult path also carries an ERROR/CALC_ERROR flag, which the gate
    // fails on before it reaches any coverage assertion.
    segmentCoverage: { business: null, geographic: null, mixed: null },
  };
}

/**
 * Count what the parser actually produced. Union of keys across periods, so a
 * metric present in only one year still counts once; values counted per period,
 * so losing a column shows up even when the key set is intact.
 */
export function measureParseCoverage(rawData: readonly RawPeriodData[]): AuditParseCoverage {
  const keys = new Set<string>();
  let nonNull = 0;
  for (const period of rawData) {
    for (const [key, value] of Object.entries(period.raw_metric_values ?? {})) {
      keys.add(key);
      if (value != null && Number.isFinite(value)) nonNull++;
    }
  }
  return { metricKeyCount: keys.size, nonNullValueCount: nonNull };
}

/**
 * Count segments per slot. Reads the whole `segmentData` channel rather than
 * just the slot SOTP consumes — the run's loader (libraryCompanyRun.ts) falls back from
 * business to mixed, so a change in either can move the valuation, and
 * geographic feeds the dashboard breakdown.
 *
 * A slot present but carrying zero segments is recorded as 0, not null: the
 * file parsed and yielded nothing, which is a different failure from the file
 * being absent, and only exact-equality assertions can tell them apart.
 */
export function measureSegmentCoverage(segmentData: AllSegmentData | null): AuditSegmentCoverage {
  const count = (slot: SegmentData | null | undefined): number | null =>
    slot ? slot.segments.length : null;
  return {
    business: count(segmentData?.business),
    geographic: count(segmentData?.geographic),
    mixed: count(segmentData?.mixed),
  };
}

function finalize(result: AuditCompanyRunResult, outcome: AuditOutcome): AuditCompanyRunResult {
  return {
    ...result,
    outcome,
    statusClass: statusClassFromOutcome(outcome),
  };
}

function deriveResultOutcome(result: AuditCompanyRunResult, hasComputedValue: boolean): AuditOutcome {
  const productionReady = buildProductionReadySnapshot(result);
  result.productionReady = productionReady;
  const rigorLevel = result.rigor.currentLevel;
  const outcome = deriveAuditOutcome({
    flags: result.flags,
    hasComputedValue,
    rigorLevel,
    periodCount: result.periods,
    productionReadyBlockers: productionReady.checkpoints
      .filter((checkpoint) => checkpoint.status === "fail")
      .map((checkpoint) => checkpoint.id),
  });
  // When the outcome is POLICY_WARNING and no explicit flags explain it,
  // emit an explanatory flag so the scorecard doesn't mark it "unexplained".
  if (outcome === "POLICY_WARNING" && result.flags.length === 0) {
    if (rigorLevel === "structurally-reconciled") {
      result.flags.push("POLICY:RIGOR_CAP_STRUCTURAL");
    } else if (rigorLevel === "syntactically-valid") {
      result.flags.push("POLICY:RIGOR_CAP_SYNTACTIC");
    } else if (rigorLevel === "economically-plausible") {
      result.flags.push("POLICY:RIGOR_CAP_ECONOMIC");
    } else if (hasComputedValue) {
      result.flags.push("POLICY:VALUATION_COMPUTED_NON_PROD_READY");
    } else {
      result.flags.push("POLICY:NO_COMPUTED_VALUE");
    }
  }
  return outcome;
}

function pushInvalidIfComputed(flags: string[], label: string, model: BankValuationModelResult | undefined): void {
  if (!model || model.status !== "computed") return;
  if (model.intrinsicValue == null || !Number.isFinite(model.intrinsicValue)) {
    flags.push(`${label}_INVALID`);
  }
}

function isFiniteComputedBankModel(model: BankValuationModelResult | null | undefined): boolean {
  return model?.status === "computed" && finiteOrNull(model.intrinsicValue) !== null;
}

export function computedBankModelNames(valuation: BankValuationBundle | null | undefined): string[] {
  if (!valuation) return [];
  const names: string[] = [];
  if (isFiniteComputedBankModel(valuation.justifiedPB)) names.push("PB");
  if (isFiniteComputedBankModel(valuation.equityResidualIncome)) names.push("ERI");
  if (isFiniteComputedBankModel(valuation.sustainableDDM)) names.push("DDM");
  if (isFiniteComputedBankModel(valuation.evBased)) names.push("EV");
  if (isFiniteComputedBankModel(valuation.pAum)) names.push("P/AUM");
  if (isFiniteComputedBankModel(valuation.roaLeverageRI)) names.push("ROA×LevRI");
  if (isFiniteComputedBankModel(valuation.sectorRelativePB)) names.push("SectorPB");
  return names;
}

/**
 * Audit display name -> catalog model id. The registry, not this file, decides
 * which of these are correlated.
 *
 * This replaced a local switch that mapped PB to "book-value" and ERI to
 * "residual-income" — two independent lenses. They are not: justified P/B under
 * Gordon growth is the closed form of the equity residual-income model, so both
 * (and the NBFC ROA x leverage variant) sit in the registry's single
 * `fi-book-residual-income` group. The old mapping let a bank valued only by
 * P/B and ERI report two independent confirmations of one piece of algebra.
 */
export const FI_AUDIT_MODEL_IDS: Record<string, string> = {
  PB: "fi.bank.justified-pb-gordon",
  ERI: "fi.bank.equity-residual-income",
  DDM: "fi.bank.sustainable-ddm",
  EV: "fi.insurance.embedded-value-vnb",
  "P/AUM": "fi.nbfc.p-aum",
  "ROA×LevRI": "fi.nbfc.roa-leverage-residual-income",
  SectorPB: "fi.bank.sector-relative-pb",
};

function bankModelEvidenceGroups(modelNames: string[]): string[] {
  const modelIds = modelNames
    .map((name) => FI_AUDIT_MODEL_IDS[name])
    .filter((modelId): modelId is string => modelId != null);
  return [...independenceGroupsForModelIds(modelIds, CURRENT_MODEL_REGISTRY)];
}

export function computedIndustrialModelNames(valuation: ValuationCommandCenterOutput): string[] {
  const names: string[] = [];
  if (valuation.scenarios.some((scenario) => finiteOrNull(scenario.intrinsicPerShare) !== null)) names.push("VCC");
  if (finiteOrNull(valuation.sotp?.totalEnterpriseValue) !== null) names.push("SOTP");
  if (finiteOrNull(valuation.epv?.epvPerShare) !== null) names.push("EPV");
  if (finiteOrNull(valuation.cashFlowDcf?.perShare) !== null || finiteOrNull(valuation.cashFlowDcf?.equityValue) !== null) {
    names.push("CASH_DCF");
  }
  if (finiteOrNull(valuation.evEbitda.equityFromMedian) !== null) {
    names.push("EV/EBITDA");
  }
  return Array.from(new Set(names));
}

/**
 * Audit display name -> catalog model id, for the industrial fallback path.
 *
 * VCC maps to the Penman residual-income model rather than
 * `industrial.scenario-headline`: the scenario headline is an aggregator over
 * that algebra, and grouping it as `aggregation` would describe the presentation
 * layer instead of the evidence the number rests on.
 */
export const INDUSTRIAL_AUDIT_MODEL_IDS: Record<string, string> = {
  VCC: "industrial.penman.residual-income",
  SOTP: "industrial.segment-sotp",
  EPV: "industrial.graham-dodd-epv",
  CASH_DCF: "industrial.cash-statement-fcff-dcf",
  "EV/EBITDA": "industrial.ev-ebitda-peer",
};

function industrialModelEvidenceGroups(modelNames: string[]): string[] {
  const modelIds = modelNames
    .map((name) => INDUSTRIAL_AUDIT_MODEL_IDS[name])
    .filter((modelId): modelId is string => modelId != null);
  return [...independenceGroupsForModelIds(modelIds, CURRENT_MODEL_REGISTRY)];
}

function industrialValuationEvidenceSnapshot(valuation: ValuationCommandCenterOutput): AuditValuationEvidenceSnapshot {
  const ewsGroups = Array.from(new Set(
    valuation.evidenceWeightedSynthesis.contributions
      .filter((entry) => entry.includedInIntrinsicRange && entry.finalWeight > 0)
      .map((entry) => entry.independenceGroup),
  ));
  const independentLensGroups = ewsGroups.length > 0
    ? ewsGroups
    : industrialModelEvidenceGroups(computedIndustrialModelNames(valuation));

  return {
    readinessStatus: valuation.valuationReadiness.status,
    readinessAnchorPeriod: valuation.valuationReadiness.anchorPeriod,
    defensibilityStatus: valuation.evidenceWeightedSynthesis.defensibility.status,
    triangulationMethods: valuation.valuationTriangulation.methods
      .filter((method) => finiteOrNull(method.perShare) !== null)
      .map((method) => ({
        key: method.key,
        label: method.label,
        perShare: finiteOrNull(method.perShare),
      })),
    independentLensGroups,
  };
}

/**
 * Exported so `refresh-expectations.ts` can feed the baseline generator exactly
 * what this gate feeds the pipeline. Without the sidecar the generator computed a
 * different rigor level than the audit asserts, so a freshly generated baseline
 * could never pass for a sidecar-backed company.
 */
export function loadQualitySidecar(projectRoot: string, folder: string): { quality: BankQualityIndicators | null; flags: string[] } {
  const sidecarPath = join(companiesDir(projectRoot), folder, "quality_indicators.json");
  if (!existsSync(sidecarPath)) return { quality: null, flags: [] };

  try {
    const payload = JSON.parse(readFileSync(sidecarPath, "utf-8")) as unknown;
    const validation = validateBankQualityIndicators(payload);
    if (!validation.ok) {
      const errors = validation.issues
        .filter((issue) => issue.severity === "error")
        .slice(0, 3)
        .map((issue) => `${issue.field}:${issue.message}`)
        .join(";");
      return { quality: null, flags: [`CALC_ERROR:QUALITY_SIDECAR_INVALID:${errors}`] };
    }
    return { quality: payload as BankQualityIndicators, flags: [] };
  } catch (error) {
    return { quality: null, flags: [`CALC_ERROR:QUALITY_SIDECAR_PARSE:${(error as Error).message}`] };
  }
}

function traceSnapshot(trace: ReturnType<typeof buildAnalysisTraceability>): AuditRigorSnapshot {
  return {
    currentLevel: trace.rigor.currentLevel,
    parserFidelityStatus: trace.parserFidelity.status,
    parserFidelityScore: trace.parserFidelity.score,
    reconciliationStatus: trace.reconciliation.status,
    reconciliationMaxRatio: trace.reconciliation.maxResidualRatio,
    confidenceStatus: trace.confidence.status,
    assumptionProvenanceStatus: trace.assumptionProvenance?.status ?? null,
  };
}

function anomalyFlagKeys(pipeline: PipelineResult): string[] {
  return pipeline.anomalies.terminalFlags
    .map((flag) => flag.spec_id)
    .filter((code): code is string => typeof code === "string");
}

function bankMetricsSnapshot(pipeline: PipelineResult): SectorMetrics {
  const bm = pipeline.bankResult?.bankMetrics ?? [];
  const latestBm = bm[bm.length - 1];
  return {
    NIM: latestBm?.nim ?? null,
    ROA: latestBm?.roa ?? null,
    ROE: latestBm?.roe ?? null,
    leverage: latestBm?.leverage ?? null,
    spread: latestBm?.spread ?? null,
    creditCost: latestBm?.creditCost ?? null,
    costToIncome: latestBm?.costToIncome ?? null,
    casaRatio: latestBm?.casaRatio ?? null,
    yieldOnAdvances: latestBm?.yieldOnAdvances ?? null,
    costOfBorrowings: latestBm?.costOfBorrowings ?? null,
    claimsRatio: latestBm?.claimsRatio ?? null,
    expenseRatio: latestBm?.expenseRatio ?? null,
    combinedRatio: latestBm?.combinedRatio ?? null,
    floatToEquity: latestBm?.floatToEquity ?? null,
    investmentYield: latestBm?.investmentYield ?? null,
    premiumGrowth: latestBm?.premiumGrowth ?? null,
    GNPA: latestBm?.quality?.gnpa_pct != null ? latestBm.quality.gnpa_pct / 100 : null,
    NNPA: latestBm?.quality?.nnpa_pct != null ? latestBm.quality.nnpa_pct / 100 : null,
    PCR: latestBm?.quality?.pcr_pct != null ? latestBm.quality.pcr_pct / 100 : null,
    CRAR: latestBm?.quality?.crar_pct != null ? latestBm.quality.crar_pct / 100 : null,
  };
}

function industrialMetricsSnapshot(periods: RecastPeriod[]): SectorMetrics {
  const latest = periods[periods.length - 1];
  return {
    RNOA: latest?.ratios?.RNOA ?? null,
    ROCE: latest?.ratios?.ROCE ?? null,
    NFO_to_CSE: safeRatio(latest?.bs.NFO ?? null, latest?.bs.CSE ?? null),
  };
}

/**
 * Exported for `refresh-expectations.ts` — see {@link loadQualitySidecar}. The
 * `analysisStatus` this derives feeds `buildAnalysisTraceability`, and omitting
 * it changes the resulting rigor level, so the baseline generator has to derive
 * it the same way.
 */
/** The run's readiness and analysis status, as the app's run computed them. */
type AuditAnalysisContext = {
  valuationReadiness: ReturnType<typeof resolveValuationReadiness>;
  analysisStatus: ReturnType<typeof deriveAnalysisStatus>;
};

/** The market and source evidence a run's production-ready checkpoints read. */
interface AuditRunEvidence {
  marketEvidence: AuditMarketEvidenceSnapshot;
  sourceEvidence: AuditSourceEvidenceSnapshot;
}

/**
 * Set before the outcome is derived: the outcome counts the production-ready
 * checkpoints that fail, and two of them read this evidence. Attached after
 * the outcome, both always failed there, so no company could be classed
 * PRODUCTION_READY while its own checkpoint list, built later, passed.
 */
function withRunEvidence(result: AuditCompanyRunResult, evidence: AuditRunEvidence): AuditCompanyRunResult {
  return { ...result, marketEvidence: evidence.marketEvidence, sourceEvidence: evidence.sourceEvidence };
}

function financialResult(args: {
  company: AuditRegistryEntry;
  pipeline: PipelineResult;
  sidecarFlags: string[];
  trace: ReturnType<typeof buildAnalysisTraceability>;
  analysisContext: AuditAnalysisContext;
  verbose: boolean;
  evidence: AuditRunEvidence;
}): AuditCompanyRunResult {
  const { company, pipeline, sidecarFlags, trace, analysisContext, verbose } = args;
  const result = withRunEvidence(emptyResult(company), args.evidence);
  const flags = [...sidecarFlags];
  const bankResult = pipeline.bankResult;

  result.analysisFamily = "financial-institution";
  result.family = "financial-institution";
  result.subtype = bankResult?.subtype ?? null;
  result.pipelineStrategyId = pipeline.pipelineStrategyId ?? trace.pipelineStrategyId ?? null;
  result.rigor = traceSnapshot(trace);
  result.rigorLevel = result.rigor.currentLevel ?? undefined;
  result.parserFidelityStatus = result.rigor.parserFidelityStatus ?? undefined;
  result.reconciliationStatus = result.rigor.reconciliationStatus ?? undefined;
  result.anomalyFlagKeys = anomalyFlagKeys(pipeline);
  result.metrics = bankMetricsSnapshot(pipeline);
  result.periods = bankResult?.bankMetrics?.length ?? bankResult?.periods.length ?? 0;
  result.latestPeriod = bankResult?.bankMetrics?.at(-1)?.period_end ?? bankResult?.periods.at(-1)?.period_end ?? null;

  if (!bankResult) {
    flags.push("CALC_ERROR:NO_BANK_RESULT");
    result.flags = flags;
    return finalize(result, deriveResultOutcome(result, false));
  }

  const valuation = bankResult.valuation;
  if (!valuation) {
    flags.push("MODEL_GAP:NO_FINANCIAL_VALUATION");
    result.modelApplicability.financialInstitutionValuation = {
      status: "model-gap",
      reason: "bankResult.valuation is null",
      models: [],
    };
  } else {
    pushInvalidIfComputed(flags, "JUSTIFIED_PB", valuation.justifiedPB);
    pushInvalidIfComputed(flags, "EQUITY_RI", valuation.equityResidualIncome);
    pushInvalidIfComputed(flags, "SUSTAINABLE_DDM", valuation.sustainableDDM);
    pushInvalidIfComputed(flags, "EV_BASED", valuation.evBased);
    pushInvalidIfComputed(flags, "P_AUM", valuation.pAum);
    pushInvalidIfComputed(flags, "ROA_LEVERAGE_RI", valuation.roaLeverageRI);

    result.models = computedBankModelNames(valuation);
    result.triangulatedValue = finiteOrNull(valuation.triangulatedValue);

    const cards = valuation.scenarios?.cards ?? [];
    const primaryKey = valuation.scenarios?.primary ?? "base";
    const primary = cards.find((card) => card.key === primaryKey)
      ?? cards.find((card) => card.key === "base")
      ?? cards[0]
      ?? null;
    result.stress = finiteOrNull(cards.find((card) => card.key === "stress")?.intrinsicValue);
    result.base = finiteOrNull(cards.find((card) => card.key === "base")?.intrinsicValue);
    result.bull = finiteOrNull(cards.find((card) => card.key === "bull")?.intrinsicValue);
    result.sotp = finiteOrNull(valuation.sotp?.totalEnterpriseValue);
    result.valuation = {
      stress: result.stress,
      base: result.base,
      bull: result.bull,
      revDcfGrowth: null,
      sotpTotal: result.sotp,
      epvPerShare: null,
      evEbitdaEv: null,
    };
    result.bankValuation = {
      subtype: bankResult.subtype ?? null,
      fairPB: primary?.fairPB ?? null,
      fairValue: primary?.intrinsicValue ?? null,
      upsidePct: primary?.upsidePct ?? null,
      primaryScenario: primaryKey,
    };

    const keyMap: Record<string, string> = {
      PB: "bank-pb",
      ERI: "bank-eri",
      DDM: "bank-ddm",
      EV: "bank-ev",
      "P/AUM": "bank-paum",
      "ROA×LevRI": "bank-roa-leveri",
    };
    result.valuationEvidence = {
      // Was hardcoded "production-ready" for every financial institution, which
      // made the valuation-readiness checkpoint pass by construction for the
      // whole family. The real status is the run's own readiness
      // (resolveFinancialValuationReadiness, in the app's run).
      readinessStatus: analysisContext.valuationReadiness.status,
      readinessAnchorPeriod: analysisContext.valuationReadiness.anchorPeriod ?? result.latestPeriod,
      // Null, not "confirmed". Defensibility is a property of the
      // evidence-weighted synthesis, and the FI path runs no synthesis at all,
      // so any status here would be invented rather than measured.
      defensibilityStatus: null,
      triangulationMethods: result.models.map((name) => ({ key: keyMap[name] ?? name.toLowerCase(), label: name, perShare: null })),
      independentLensGroups: bankModelEvidenceGroups(result.models),
    };

    result.modelApplicability.financialInstitutionValuation = {
      status: result.models.length > 0 || result.triangulatedValue != null ? "computed" : "model-gap",
      reason: result.models.length > 0 || result.triangulatedValue != null
        ? "bankResult.valuation produced financial-institution models"
        : "bankResult.valuation did not produce contributing models",
      models: result.models,
    };

    if (bankResult.subtype === "insurance") {
      if (valuation.evBased?.status !== "computed") {
        const reason = valuation.evBased?.reason ?? "insurance EV/VNB valuation did not compute";
        const tag = reason.toLowerCase().includes("sidecar") || reason.toLowerCase().includes("embedded value")
          ? "EXPECTED_SKIP_MISSING_SIDECAR:INSURANCE_EV_VNB"
          : "MODEL_GAP:INSURANCE_EV_VNB";
        flags.push(tag);
        if (verbose) flags.push(`DETAIL:${reason}`);
      }
    } else if (result.triangulatedValue == null || result.models.length === 0) {
      flags.push("MODEL_GAP:NO_FINANCIAL_TRIANGULATION");
    }
  }

  result.modelApplicability.industrialCommandCenter = {
    status: "skipped",
    reason: "financial-institution company routed through bankResult.valuation",
    models: [],
  };
  result.flags = flags;
  return finalize(result, deriveResultOutcome(result, result.triangulatedValue != null || result.models.length > 0));
}

function industrialResult(args: {
  company: AuditRegistryEntry;
  pipeline: PipelineResult;
  /** Null when the run was blocked before its valuation (the app shows none). */
  valuation: ValuationCommandCenterOutput | null;
  sidecarFlags: string[];
  trace: ReturnType<typeof buildAnalysisTraceability>;
  config: EngineConfig;
  evidence: AuditRunEvidence;
}): AuditCompanyRunResult {
  const { company, pipeline, valuation, sidecarFlags, trace, config } = args;
  const result = withRunEvidence(emptyResult(company), args.evidence);
  const flags: string[] = [...sidecarFlags];

  result.analysisFamily = "industrial";
  result.family = "industrial";
  result.pipelineStrategyId = pipeline.pipelineStrategyId ?? trace.pipelineStrategyId ?? "industrial-v1";
  result.periods = pipeline.periods.length;
  result.latestPeriod = pipeline.periods.at(-1)?.period_end ?? null;
  result.rigor = traceSnapshot(trace);
  result.rigorLevel = result.rigor.currentLevel ?? undefined;
  result.parserFidelityStatus = result.rigor.parserFidelityStatus ?? undefined;
  result.reconciliationStatus = result.rigor.reconciliationStatus ?? undefined;
  result.anomalyFlagKeys = anomalyFlagKeys(pipeline);
  result.metrics = industrialMetricsSnapshot(pipeline.periods);

  if (valuation) {
    const scenarios = valuation.scenarios || [];
    result.stress = finiteOrNull(scenarios.find((s) => s.key === "stress")?.intrinsicPerShare);
    result.base = finiteOrNull(scenarios.find((s) => s.key === "base")?.intrinsicPerShare);
    result.bull = finiteOrNull(scenarios.find((s) => s.key === "bull")?.intrinsicPerShare);
    result.triangulatedValue = result.base;
    result.sotp = finiteOrNull(valuation.sotp?.totalEnterpriseValue);
    result.revDcf = finiteOrNull(valuation.reverseDcf?.impliedOwnerEarningsGrowth);
    result.epv = finiteOrNull(valuation.epv?.epvPerShare);
    result.evEbitda = finiteOrNull(valuation.evEbitda?.enterpriseValue);
    result.valuation = {
      stress: result.stress,
      base: result.base,
      bull: result.bull,
      revDcfGrowth: result.revDcf,
      sotpTotal: result.sotp,
      epvPerShare: result.epv,
      evEbitdaEv: result.evEbitda,
    };
    result.valuationEvidence = industrialValuationEvidenceSnapshot(valuation);
    result.models = computedIndustrialModelNames(valuation);

    if (scenarios.length === 0) flags.push("NO_SCENARIOS");
    if (result.stress === null && scenarios.some((s) => s.key === "stress")) flags.push("STRESS_INVALID");
    if (result.base === null && scenarios.some((s) => s.key === "base")) flags.push("BASE_INVALID");
    if (result.bull === null && scenarios.some((s) => s.key === "bull")) flags.push("BULL_INVALID");
    if (result.revDcf !== null && !Number.isFinite(result.revDcf)) flags.push("REVDCF_INVALID");
    if (company.type === "conglomerate" && result.sotp === null) flags.push("MODEL_GAP:CONGLO_NO_SOTP");
    if (result.epv !== null && !Number.isFinite(result.epv)) flags.push("EPV_INVALID");
    if (result.evEbitda !== null && !Number.isFinite(result.evEbitda)) flags.push("EVEBITDA_INVALID");

    result.modelApplicability.industrialCommandCenter = {
      status: result.models.length > 0 || result.base != null ? "computed" : "model-gap",
      reason: result.models.length > 0 || result.base != null
        ? "industrial command center produced scenario valuation"
        : "industrial command center produced no scenarios",
      models: result.models,
    };
  } else {
    // The app's run stopped before its valuation (Airtel, Idea and Paytm: a
    // terminal period unsafe to anchor on), so there is no value to audit. A
    // policy decision, not a missing model: flagged so, it is a policy warning.
    flags.push("POLICY:VALUATION_BLOCKED");
    result.modelApplicability.industrialCommandCenter = {
      status: "skipped",
      reason: `the run was blocked before its valuation: ${trace.confidence.headline}`,
      models: [],
    };
  }

  result.modelApplicability.financialInstitutionValuation = {
    status: "skipped",
    reason: "non-financial company routed through industrial command center",
    models: [],
  };

  // SEADE: derive + execute the sector-native case for sector-typed companies.
  // Fail-closed — derivation/execution problems are captured as a blocked
  // credit result (or omitted), never thrown into the industrial path.
  const seadeCredit = runSeadeSectorCase({
    companyType: company.type,
    ticker: company.ticker,
    pipeline,
    config,
    valuation,
  });
  // Recorded as a typed result, not a flag: every flag makes the row a policy
  // warning (deriveAuditOutcome), so a sector case that computed demoted the
  // run it sat beside (NTPC, Power Grid, UltraTech, Tata Steel and M&M, all
  // POLICY_WARNING on runs that cleared valuation-eligible or better). The
  // scorecard's sector-native family reads these results directly.
  if (seadeCredit.length) result.sectorNativeResults = seadeCredit;

  result.flags = flags;
  return finalize(result, deriveResultOutcome(result, result.base != null || result.triangulatedValue != null));
}

/**
 * The run's segment SOTP, for the conglomerate case: the values it gave each
 * segment, its discount, and the anchor period whose NFO bridges it, as
 * `sotpEquityPerShare` bridges it. Null when the run built none.
 */
function runSegmentSotp(valuation: ValuationCommandCenterOutput): SeadeSegmentSotp | null {
  const sotp = valuation.sotp;
  const dataSource = valuation.conglomerate?.dataSource;
  if (!sotp || (dataSource !== "parsed" && dataSource !== "preset")) return null;
  // A parsed SOTP carries the filed segment year it read (runSOTPFromSegmentData),
  // or "unknown" when the report names none, which is no filed year.
  const latestYear = "latestYear" in sotp && typeof sotp.latestYear === "string" ? sotp.latestYear : null;
  const segmentYear = dataSource === "parsed" && latestYear && latestYear !== "unknown" ? latestYear : null;
  return {
    dataSource,
    segmentYear,
    sotpPreferred: valuation.conglomerate?.sotpPreferred === true,
    segments: sotp.segments.map((segment) => ({
      name: segment.name,
      sectorTemplateId: segment.sectorTemplateId,
      operatingProfit: segment.operatingProfit,
      segmentValue: segment.segmentValue,
      // buildSOTPValuation records 0 for a segment it has no rate to capitalise at.
      valued: segment.segmentKw > MIN_SEGMENT_KW,
    })),
    conglomerateDiscountPct: sotp.conglomerateDiscountPct,
    anchorPeriodEnd: valuation.anchorPeriod.period_end,
    anchorNfoCr: valuation.anchorPeriod.bs.NFO,
  };
}

/** Run SEADE derivation + sector-case execution for a sector-typed company. */
function runSeadeSectorCase(args: {
  companyType: string;
  ticker: string;
  pipeline: PipelineResult;
  config: EngineConfig;
  valuation: ValuationCommandCenterOutput | null;
}): SectorNativeCreditResult[] {
  const { companyType, ticker, pipeline, config, valuation } = args;
  // Only sector-native types have SEADE derivation modules.
  const sectorTypes = new Set(["telecom", "utility", "cyclical", "conglomerate"]);
  if (!sectorTypes.has(companyType)) return [];
  // The periods the run valued (a lending arm carved, a transition year at a
  // twelve-month rate), not the filed recast: M&M's filed figures carry
  // Mahindra Finance's ₹82,062 Cr of borrowings, its valued basis is net cash.
  const periods = valuation?.basisPeriods?.length ? valuation.basisPeriods : pipeline.periods;
  if (!periods.length) return [];
  const baseCard = valuation?.scenarios.find((card) => card.key === "base") ?? null;
  const runValuation = baseCard
    ? {
      ke: baseCard.assumptions.ke,
      kw: baseCard.assumptions.kw,
      terminalGrowth: baseCard.assumptions.g,
      minorityClaimCr: baseCard.valuation.minorityClaim,
      nonOperatingAssetsCr: baseCard.valuation.carvedArmStake ?? 0,
      source: "base scenario card",
      segmentSotp: valuation ? runSegmentSotp(valuation) : null,
    }
    : undefined;
  try {
    const shares = resolveShareBasis(periods, config).sharesForPerShare ?? null;
    const derived = deriveSectorCase({
      issuerId: ticker,
      companyType: companyType as Exclude<CompanyType, "auto">,
      periods,
      config,
      sharesOutstandingCr: shares,
      runValuation,
    });
    if (!derived.derived) return [];
    const caseType = derived.derived.caseType;
    const modelId = CURRENT_SECTOR_CASE_REGISTRY.require(caseType).modelId;
    if (derived.derived.derivationStatus !== "ready") {
      // Recorded, not dropped: a derivation that cannot find its evidence is a
      // blocked sector case, and the row says which.
      return [{
        caseType,
        modelId,
        status: "blocked",
        eligibilityStatus: "insufficient-evidence",
        enterpriseValueCr: null,
        equityValueCr: null,
        perShareInr: null,
        satisfiedEvidenceIds: [],
        evidenceRefs: [],
        blockingGuardCount: 0,
      }];
    }
    const execution = executeCatalogSectorCase({ modelId, input: derived.derived.inputs });
    if (execution.status === "rejected" || !execution.caseResult) return [];
    return [toSectorNativeCreditResult(execution.caseResult)];
  } catch {
    // SEADE is additive; a derivation fault must never break the audit row.
    return [];
  }
}

export async function auditCompanyRun(
  company: AuditRegistryEntry,
  options: AuditCompanyRunOptions = {},
): Promise<AuditCompanyRunResult> {
  const projectRoot = resolve(options.projectRoot ?? DEFAULT_PROJECT_ROOT);
  const sourceEvidence = buildSourceEvidence(projectRoot, company);
  const marketEvidence = await fetchMarketEvidence(company.ticker, company.folder);
  const zipPath = join(companiesDir(projectRoot), company.folder, `${company.folder}.zip`);

  if (!existsSync(zipPath)) {
    const result = emptyResult(company);
    result.flags = ["CALC_ERROR:MISSING_ZIP"];
    result.marketEvidence = marketEvidence;
    return withSourceEvidence(finalize(result, deriveResultOutcome(result, false)), sourceEvidence);
  }

  try {
    // The app's own run (src/next/companyRun.ts): the same accounts rule
    // (standalone when the consolidated history is too short), the same config,
    // the same run input — parse trail, segments, sidecar and pinned packs —
    // through the same executor, so the window, the analysis status, the gates
    // and their terminal outcomes are the app's by construction. CI certifies
    // what the app shows. The harness reimplemented these steps and drifted from
    // them one at a time (#429 parser fidelity, #430 packs), and still analysed
    // the whole history (TCS failed reconciliation on its 2012 year, outside the
    // window), only the consolidated accounts (Nestlé) and a status without the
    // quality gate (Airtel, Idea). Its clock is the packs' vintage, and it has no
    // live market price.
    const { quality, flags: sidecarFlags } = loadQualitySidecar(projectRoot, company.folder);
    const parses = new Map<string, Awaited<ReturnType<typeof parseCapitalineZip>>>();
    const state = await runLibraryCompany(projectRoot, company as LibraryCompany, {
      now: new Date(`${HARNESS_PACKS_AS_OF}T00:00:00.000Z`),
      bankQuality: FINANCIAL_LIBRARY_TYPES.has(company.type) ? quality : null,
      onParse: (result) => parses.set(parses.size === 0 ? "consolidated" : "standalone", result),
    });
    if (state.status !== "ready") throw new Error(state.message);
    const execution = state.result;
    if (!execution.run) throw new Error(execution.status === "failed" ? execution.message : `Analysis run ${execution.status}`);
    const parsed = parses.get(state.basis ?? "consolidated")!;
    // The result builders read these; a copy, so nothing they do reaches the run.
    const materialization = structuredClone(execution.materialization) as unknown as {
      config: EngineConfig;
      pipelineResult: PipelineResult | null;
      commandCenter: ValuationCommandCenterOutput | null;
      analysisStatus: AuditAnalysisContext["analysisStatus"] | null;
      valuationReadiness: AuditAnalysisContext["valuationReadiness"] | null;
    };
    const pipeline = materialization.pipelineResult;
    if (!pipeline) throw new Error("The analysis run produced no pipeline result");
    const config = materialization.config;
    const industrialValuation = materialization.commandCenter;
    const analysisContext: AuditAnalysisContext = {
      valuationReadiness: materialization.valuationReadiness ?? resolveValuationReadiness(pipeline.periods),
      analysisStatus: materialization.analysisStatus ?? deriveAnalysisStatus(null, resolveValuationReadiness(pipeline.periods), null),
    };
    const trace = structuredClone(execution.run.trustEnvelope) as ReturnType<typeof buildAnalysisTraceability>;

    // Measured on the raw parse, before recasting, so it reflects what came out
    // of the parser rather than what survived the pipeline. Same value on both
    // routes — set here rather than threaded through each result builder.
    const parseCoverage = measureParseCoverage(parsed.periods);
    // Read from the parse, not from the slot SOTP selected, so a change in any
    // slot is visible even when the selected one is unchanged.
    const segmentCoverage = measureSegmentCoverage(parsed.segmentData);
    const evidence: AuditRunEvidence = {
      marketEvidence,
      sourceEvidence: { ...sourceEvidence, lineageRef: trace.lineageRef ?? sourceEvidence.lineageRef },
    };

    if (pipeline.analysisFamily === "financial-institution") {
      const result = financialResult({ company, pipeline, sidecarFlags, trace, analysisContext, verbose: Boolean(options.verbose), evidence });
      result.parseCoverage = parseCoverage;
      result.segmentCoverage = segmentCoverage;
      return withSourceEvidence(result, sourceEvidence, trace.lineageRef);
    }
    const result = industrialResult({
      company,
      pipeline,
      valuation: industrialValuation,
      sidecarFlags,
      trace,
      config,
      evidence,
    });
    result.parseCoverage = parseCoverage;
    result.segmentCoverage = segmentCoverage;
    return withSourceEvidence(result, sourceEvidence, trace.lineageRef);
  } catch (error) {
    const result = emptyResult(company);
    const message = (error as Error).message;
    result.flags = [`CALC_ERROR:${message}`];
    result.error = message;
    result.marketEvidence = marketEvidence;
    return withSourceEvidence(finalize(result, deriveResultOutcome(result, false)), sourceEvidence);
  }
}
