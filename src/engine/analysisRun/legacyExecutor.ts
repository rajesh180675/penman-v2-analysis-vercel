import { deriveAnalysisStatus, type AnalysisStatusSummary } from "../analysisStatus";
import { buildAnalysisTraceability } from "../analysisTraceability";
import type { ParserFidelitySummary } from "../parserFidelity";
import { evaluateAnalyticalDepth } from "../analyticalDepth";
import { buildAssumptionProvenance } from "../assumptionProvenance";
import { buildEarningsQualitySummary } from "../earningsQualitySummary";
import type { BankQualityIndicators } from "../bankQualityIndicators";
import type { CapitalineParseDebug, SourceArtifactHash } from "../capitalineParser";
import { auditMappingCoverage, evaluateQualityGate, type MappingAuditReport, type QualityGateReport } from "../mappingAudit";
import type { LiveMarketDataSnapshot } from "../marketData";
import type { SourceParserDiagnostics } from "../parserDiagnostics";
import { processCompanyDataFull, type PipelineResult } from "../pipeline";
import { adaptBankValuationModelResults } from "../bankValuation/evidence";
import { resolveFinancialValuationReadiness } from "../bankValuation/readiness";
import { getAnalysisPolicyVersions } from "../policyVersions";
import type { SegmentData } from "../segmentParser";
import type { AnalysisTraceabilityEnvelope, EngineConfig, ForecastScenario, RawPeriodData, RecastPeriod } from "../types";
import { validateEngineConfig } from "../types";
import { buildValuationCommandCenterStages, type ValuationCommandCenterOutput, type ValuationCommandCenterStages } from "../valuationCommandCenter";
import { buildValuationBasis, windowValuationBasis, type ValuationBasis } from "../valuationBasis";
import type { EquityBetaPack, MacroPack } from "../marketPacks";
import {
  adaptValuationStageModelResults,
  CURRENT_MODEL_REGISTRY,
  generateModelCatalog,
  type ValuationModelResult as CatalogValuationModelResult,
} from "../modelCatalog";
import {
  buildHoldoutVintageIndex,
  buildScenarioGovernanceReport,
  summarizeAntiTautology,
  type EvidenceWeightedValuationSynthesis,
  type ScenarioGovernanceReport,
} from "../valuationEvidence";
import { resolveValuationReadiness, type ValuationReadiness } from "../valuationPolicy";
import {
  selectUnifiedAnalysisWindow,
  selectFamilyPeriodAnalysisWindow,
  resolveSourcedAssumptionSet,
  resolveAnalysisAssumptions,
  type AssumptionCandidate,
  type AssumptionResolutionOutput,
  type SourcedAssumptionSet,
  type UnifiedAnalysisWindow,
} from "../analysisCase";
import {
  compareCaseValuations,
  buildPlannedForecastCases,
  planRunForecastScenarios,
  type GeneratedForecastCase,
  type PlannedForecastScenario,
  type IndustrialForecastResult,
  type ScenarioOrderingReport,
} from "../forecastState";
import { resolveShareBasis } from "../shareCountTools";
import { runForecastGates } from "../forecastStage";
import { applyTerminalOutcomeToEnvelope, checkpointStage, type TerminalOutcome } from "./terminalOutcome";
import {
  type ScenarioCalibrationObservation,
  type ScenarioCalibrationPolicy,
  type ScenarioCalibrationReport,
} from "../scenarioCalibration";
import { CURRENT_SECTOR_CASE_REGISTRY, executeCatalogSectorCase, type GovernedSectorSidecarApproval, type SectorCaseCatalogExecutionResult } from "../sectorCases";
import { applyRealOptionsCompositionCandidate, evaluateModelPromotion, evaluateRealOptionsCompositionCandidate, executeGovernedAdvancedModel, type ApprovedRealOptionsCompositionPolicy, type GovernedAdvancedModelInput, type GovernedAdvancedModelResult, type ModelPromotionDecision, type ModelPromotionDossier, type RealOptionsCompositionCandidate } from "../advancedModelGovernance";
import {
  RECAST_LINE_CONCEPT_PREFIX,
  extractRunFacts,
  type FactExtractionOutput,
  type FactSet,
  type LegacyConceptMapping,
  type LegacyPeriodSource,
  type SourceArtifact,
  TransformationRecorder,
  type TransformationDag,
} from "../facts";
import { snapshotFlags } from "../../lib/featureFlags";
import {
  ANALYSIS_RUN_SCHEMA_VERSION,
  ANALYSIS_STAGE_ORDER,
  type AnalysisFamily,
  type AnalysisRunRelation,
  type AnalysisRunV1,
  type AnalysisStageId,
  type AnalysisStageResult,
  type AnalysisWindow,
  type ContentRef,
  type DeepReadonly,
  type GateCheck,
  type GateResult,
  type Sha256ContentId,
} from "./contracts";
import { createAnalysisContentArtifact, type AnalysisContentArtifact } from "./contentRefs";
import { createAnalysisRunV1 } from "./identity";

export const LEGACY_ANALYSIS_RUN_EXECUTOR_VERSION = "2026-07-legacy-analysis-run-v1" as const;

export interface LegacyAnalysisRunMetadataV1 {
  readonly runId: string;
  readonly issuerId: string;
  /** Valuation/publication cutoff. It is analytical content and participates in the run hash. */
  readonly asOf: string;
  /** Pinned instance timestamp; never read from the executor's clock. */
  readonly createdAt: string;
  /** Pinned envelope timestamp; excluded from reproducibility identity as volatile metadata. */
  readonly generatedAt: string;
  readonly sourceMode: string;
  readonly relation?: AnalysisRunRelation | undefined;
  readonly sourceArtifactIds?: readonly Sha256ContentId[] | undefined;
  readonly contentClass?: string | null | undefined;
  readonly retentionDays?: number | null | undefined;
  readonly runInspectorEnabled?: boolean | null | undefined;
}

/**
 * Fully pinned legacy input. No clock, market fetch, React state, or storage
 * lookup occurs inside the executor.
 */
export interface LegacyAnalysisRunInputV1 {
  readonly rawData: readonly DeepReadonly<RawPeriodData>[];
  readonly config: DeepReadonly<EngineConfig>;
  readonly marketSnapshot?: DeepReadonly<LiveMarketDataSnapshot> | null | undefined;
  readonly segmentData?: DeepReadonly<SegmentData> | null | undefined;
  readonly bankQuality?: DeepReadonly<BankQualityIndicators> | null | undefined;
  readonly sourceArtifactHashes?: readonly DeepReadonly<SourceArtifactHash>[] | null | undefined;
  readonly debugInfo?: DeepReadonly<CapitalineParseDebug> | null | undefined;
  readonly parserDiagnostics?: DeepReadonly<SourceParserDiagnostics> | null | undefined;
  /** Optional native fact materialization; absent inputs remain honestly legacy-derived. */
  readonly canonicalFacts?: {
    readonly sourceArtifacts: readonly DeepReadonly<SourceArtifact>[];
    readonly periodSources: Readonly<Record<string, DeepReadonly<LegacyPeriodSource>>>;
    readonly conceptMappings: readonly DeepReadonly<LegacyConceptMapping>[];
  } | null | undefined;
  readonly scenarioCalibration?: {
    readonly observations: readonly DeepReadonly<ScenarioCalibrationObservation>[];
    readonly policy: DeepReadonly<ScenarioCalibrationPolicy>;
  } | null | undefined;
  /**
   * Pinned macro pack supplying a dated risk-free rate and ERP.
   *
   * Optional and absent by default: with no pack the capital-cost assumptions
   * resolve to engine constants tiered `prior`, which is exactly what every
   * existing run already produced. Supplying one is an opt-in claim that these
   * inputs are dated observations, checked against `metadata.asOf` for staleness
   * and look-ahead before it is honoured.
   *
   * It does not need separate hash treatment: a different pack resolves a
   * different `ke`/`kw`, those are assumption candidates, and the candidate set
   * already feeds `assumptionSetId` and therefore the reproducibility hash.
   */
  readonly macroPack?: MacroPack | null | undefined;
  /**
   * Pinned regressed betas, looked up by `config.ticker`.
   *
   * Same opt-in contract as `macroPack`, and the same hash argument: a different
   * pack resolves a different `ke`/`kw`, those are assumption candidates, and the
   * candidate set already feeds `assumptionSetId` and therefore the run's
   * reproducibility hash. So a run is not reproducible-by-accident across packs.
   */
  readonly betaPack?: EquityBetaPack | null | undefined;
  readonly sectorSidecar?: DeepReadonly<GovernedSectorSidecarApproval> | null | undefined;
  readonly advancedModels?: readonly {
    readonly request: DeepReadonly<GovernedAdvancedModelInput>;
    readonly dossier: DeepReadonly<ModelPromotionDossier> | null;
    readonly dossierHash?: string | null;
    readonly compositionPolicy?: DeepReadonly<ApprovedRealOptionsCompositionPolicy> | null;
  }[] | null | undefined;
  readonly metadata: LegacyAnalysisRunMetadataV1;
}

export interface LegacyAnalysisRunDiagnostic {
  readonly code: string;
  readonly stage: AnalysisStageId;
  readonly severity: "warning" | "blocker" | "error";
  readonly message: string;
}

/** Ephemeral migration payloads. A persistence adapter can store them by `ref`. */
export interface LegacyAnalysisRunMaterializationV1 {
  readonly rawData: readonly DeepReadonly<RawPeriodData>[];
  readonly config: DeepReadonly<EngineConfig>;
  readonly marketSnapshot: DeepReadonly<LiveMarketDataSnapshot> | null;
  readonly segmentData: DeepReadonly<SegmentData> | null;
  readonly bankQuality: DeepReadonly<BankQualityIndicators> | null;
  readonly sourceArtifactHashes: readonly DeepReadonly<SourceArtifactHash>[] | null;
  readonly debugInfo: DeepReadonly<CapitalineParseDebug> | null;
  readonly parserDiagnostics: DeepReadonly<SourceParserDiagnostics> | null;
  readonly factSet: DeepReadonly<FactSet> | null;
  readonly pipelineResult: DeepReadonly<PipelineResult> | null;
  readonly commandCenter: DeepReadonly<ValuationCommandCenterOutput> | null;
  readonly modelResults: readonly DeepReadonly<CatalogValuationModelResult>[];
  readonly qualityGate: DeepReadonly<QualityGateReport> | null;
  readonly mappingAudit: DeepReadonly<MappingAuditReport> | null;
  readonly analysisStatus: DeepReadonly<AnalysisStatusSummary> | null;
  readonly valuationReadiness: DeepReadonly<ValuationReadiness> | null;
  readonly analysisWindow: DeepReadonly<AnalysisWindow> | null;
  readonly transformationDag: DeepReadonly<TransformationDag> | null;
  readonly sourcedAssumptionSet: DeepReadonly<SourcedAssumptionSet> | null;
  readonly forecastResults: readonly DeepReadonly<IndustrialForecastResult>[];
  readonly scenarioOrdering: DeepReadonly<ScenarioOrderingReport> | null;
  readonly scenarioGovernance: DeepReadonly<ScenarioGovernanceReport> | null;
  readonly scenarioCalibration: DeepReadonly<ScenarioCalibrationReport> | null;
  readonly sectorCaseExecution: DeepReadonly<SectorCaseCatalogExecutionResult> | null;
  readonly advancedModelExecutions: readonly DeepReadonly<{
    readonly request: GovernedAdvancedModelInput;
    readonly promotionDossierHash: string | null;
    readonly promotionDossier: ModelPromotionDossier | null;
    readonly promotion: ModelPromotionDecision;
    readonly result: GovernedAdvancedModelResult;
    readonly compositionPolicy: ApprovedRealOptionsCompositionPolicy | null;
    readonly compositionCandidate: RealOptionsCompositionCandidate | null;
  }>[];
}

interface LegacyExecutionResultBase {
  readonly artifacts: readonly AnalysisContentArtifact[];
  readonly diagnostics: readonly LegacyAnalysisRunDiagnostic[];
  readonly materialization: LegacyAnalysisRunMaterializationV1;
}

export type LegacyAnalysisRunExecutionResult =
  | (LegacyExecutionResultBase & {
      readonly status: "completed";
      readonly run: AnalysisRunV1;
    })
  | (LegacyExecutionResultBase & {
      readonly status: "blocked";
      readonly run: AnalysisRunV1;
      readonly reasonCode: string;
    })
  | (LegacyExecutionResultBase & {
      readonly status: "failed";
      readonly run: AnalysisRunV1 | null;
      readonly errorCode: string;
      readonly message: string;
    });

/** @internal Dependency seam used by deterministic contract tests. */
export interface LegacyAnalysisRunExecutorDependencies {
  readonly processPipeline: typeof processCompanyDataFull;
  readonly evaluateQualityGate: typeof evaluateQualityGate;
  readonly auditMappingCoverage: typeof auditMappingCoverage;
  readonly resolveValuationReadiness: typeof resolveValuationReadiness;
  readonly deriveAnalysisStatus: typeof deriveAnalysisStatus;
  readonly buildCommandCenter: typeof buildValuationCommandCenterStages;
  readonly buildTraceability: typeof buildAnalysisTraceability;
  readonly selectAnalysisWindow: typeof selectUnifiedAnalysisWindow;
  readonly evaluateAnalyticalDepth: typeof evaluateAnalyticalDepth;
  readonly summarizeAntiTautology: typeof summarizeAntiTautology;
  readonly getPolicyVersions: typeof getAnalysisPolicyVersions;
  readonly snapshotFlags: typeof snapshotFlags;
  readonly validateConfig: typeof validateEngineConfig;
  /** P6 Stage 9 — native assumption resolution. */
  readonly resolveAssumptions: typeof resolveAnalysisAssumptions;
  /** forecast-generation: each scenario the run forecasts, derived from the valuation basis. */
  readonly planForecastScenarios: typeof planRunForecastScenarios;
  /** forecast-generation: each planned scenario built as a balanced forecast case. */
  readonly buildForecastCases: typeof buildPlannedForecastCases;
}

const DEFAULT_DEPENDENCIES: LegacyAnalysisRunExecutorDependencies = {
  processPipeline: processCompanyDataFull,
  evaluateQualityGate,
  auditMappingCoverage,
  resolveValuationReadiness,
  deriveAnalysisStatus,
  buildCommandCenter: buildValuationCommandCenterStages,
  buildTraceability: buildAnalysisTraceability,
  selectAnalysisWindow: selectUnifiedAnalysisWindow,
  evaluateAnalyticalDepth,
  summarizeAntiTautology,
  getPolicyVersions: getAnalysisPolicyVersions,
  snapshotFlags,
  validateConfig: validateEngineConfig,
  resolveAssumptions: resolveAnalysisAssumptions,
  planForecastScenarios: planRunForecastScenarios,
  buildForecastCases: buildPlannedForecastCases,
};


function clonePlain<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map((item) => clonePlain(item)) as unknown as T;
  }
  if (value !== null && typeof value === "object") {
    const clone: Record<string, unknown> = {};
    for (const [key, nested] of Object.entries(value)) clone[key] = clonePlain(nested);
    return clone as T;
  }
  return value;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isValidIsoDate(value: string): boolean {
  return value.trim().length > 0 && Number.isFinite(Date.parse(value));
}

function dateOnlyTime(value: string): number {
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    const parsed = new Date(`${value}T23:59:59.999Z`);
    return parsed.toISOString().slice(0, 10) === value ? parsed.getTime() : Number.NaN;
  }
  return Date.parse(value);
}

function sortedRawInput(rawData: readonly DeepReadonly<RawPeriodData>[]): RawPeriodData[] {
  return clonePlain([...rawData] as RawPeriodData[]).sort(
    (left, right) => left.period_end.localeCompare(right.period_end) || left.company_id.localeCompare(right.company_id),
  );
}

function validateInput(
  input: LegacyAnalysisRunInputV1,
  configWarnings: ReturnType<typeof validateEngineConfig>,
): LegacyAnalysisRunDiagnostic[] {
  const diagnostics: LegacyAnalysisRunDiagnostic[] = [];
  const requiredText: Array<[string, string]> = [
    ["RUN_ID_REQUIRED", input.metadata.runId],
    ["ISSUER_ID_REQUIRED", input.metadata.issuerId],
    ["AS_OF_REQUIRED", input.metadata.asOf],
    ["SOURCE_MODE_REQUIRED", input.metadata.sourceMode],
  ];
  for (const [code, value] of requiredText) {
    if (!value?.trim()) diagnostics.push({ code, stage: "request-validation", severity: "blocker", message: `${code.replace(/_/g, " ").toLowerCase()}.` });
  }
  for (const [code, value] of [
    ["CREATED_AT_INVALID", input.metadata.createdAt],
    ["GENERATED_AT_INVALID", input.metadata.generatedAt],
  ] as const) {
    if (!isValidIsoDate(value)) diagnostics.push({ code, stage: "request-validation", severity: "blocker", message: `${code.replace(/_/g, " ").toLowerCase()}: ${value || "<empty>"}.` });
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.metadata.asOf) || !Number.isFinite(dateOnlyTime(input.metadata.asOf))) {
    diagnostics.push({ code: "AS_OF_INVALID", stage: "request-validation", severity: "blocker", message: "Run asOf must be a valid YYYY-MM-DD date." });
  }
  const asOfTime = dateOnlyTime(input.metadata.asOf);
  if (input.rawData.some((period) => !Number.isFinite(dateOnlyTime(period.period_end)) || dateOnlyTime(period.period_end) > asOfTime)) {
    diagnostics.push({ code: "RAW_PERIOD_AFTER_AS_OF", stage: "request-validation", severity: "blocker", message: "Raw periods after the pinned run asOf date are prohibited." });
  }
  for (const [code, value] of [
    ["MARKET_PRICE_AFTER_AS_OF", input.marketSnapshot?.priceAsOf],
    ["MARKET_RATE_AFTER_AS_OF", input.marketSnapshot?.rateAsOf],
  ] as const) {
    if (value && (!Number.isFinite(dateOnlyTime(value)) || dateOnlyTime(value) > asOfTime)) diagnostics.push({ code, stage: "request-validation", severity: "blocker", message: `${code.replace(/_/g, " ").toLowerCase()}.` });
  }
  if (input.marketSnapshot?.price != null && !input.marketSnapshot.priceAsOf) diagnostics.push({ code: "MARKET_PRICE_DATE_REQUIRED", stage: "request-validation", severity: "blocker", message: "A market price requires a pinned priceAsOf date." });
  if (input.marketSnapshot?.riskFreeRate != null && !input.marketSnapshot.rateAsOf) diagnostics.push({ code: "MARKET_RATE_DATE_REQUIRED", stage: "request-validation", severity: "blocker", message: "A risk-free rate requires a pinned rateAsOf date." });
  if (input.marketSnapshot?.history?.points.some((point) => !Number.isFinite(dateOnlyTime(point.date)) || dateOnlyTime(point.date) > asOfTime)) {
    diagnostics.push({ code: "MARKET_HISTORY_AFTER_AS_OF", stage: "request-validation", severity: "blocker", message: "Market history contains observations after the pinned run asOf date." });
  }
  if (input.scenarioCalibration && (!Number.isFinite(dateOnlyTime(input.scenarioCalibration.policy.calibrationAsOf)) || dateOnlyTime(input.scenarioCalibration.policy.calibrationAsOf) > asOfTime)) {
    diagnostics.push({ code: "CALIBRATION_AFTER_AS_OF", stage: "request-validation", severity: "blocker", message: "Scenario calibration cutoff cannot be later than the run asOf date." });
  }
  if (input.rawData.length === 0) {
    diagnostics.push({ code: "RAW_INPUT_EMPTY", stage: "request-validation", severity: "blocker", message: "At least one raw period is required." });
  }
  const companyIds = new Set(input.rawData.map((period) => period.company_id).filter(Boolean));
  if (companyIds.size > 1) {
    diagnostics.push({ code: "MULTIPLE_ISSUERS_IN_RAW_INPUT", stage: "request-validation", severity: "blocker", message: "A single AnalysisRun cannot mix raw periods from multiple issuers." });
  }
  if (companyIds.size === 1 && !companyIds.has(input.metadata.issuerId)) {
    diagnostics.push({ code: "ISSUER_ID_MISMATCH", stage: "request-validation", severity: "blocker", message: "Pinned issuerId must match the raw-period issuer identity." });
  }
  for (const warning of configWarnings) {
    diagnostics.push({
      code: `CONFIG_${warning.field.toUpperCase()}_${warning.severity.toUpperCase()}`,
      stage: "request-validation",
      severity: warning.severity === "error" ? "blocker" : "warning",
      message: warning.message,
    });
  }
  const contentIds = input.metadata.sourceArtifactIds ?? [];
  if (contentIds.some((id) => !/^sha256:[0-9a-f]{64}$/i.test(id))) {
    diagnostics.push({ code: "SOURCE_ARTIFACT_ID_INVALID", stage: "request-validation", severity: "blocker", message: "Source artifact identities must be algorithm-prefixed SHA-256 digests." });
  }
  const sourceHashes = [
    ...(input.sourceArtifactHashes ?? []),
    ...(input.debugInfo?.sourceArtifactHashes ?? []),
  ];
  if (sourceHashes.some((artifact) => !/^[0-9a-f]{64}$/i.test(artifact.sha256))) {
    diagnostics.push({ code: "SOURCE_ARTIFACT_HASH_INVALID", stage: "request-validation", severity: "blocker", message: "Parser source-artifact hashes must be 64-character SHA-256 hex digests." });
  }
  return diagnostics;
}

function terminalFromDiagnostics(diagnostics: readonly LegacyAnalysisRunDiagnostic[]): TerminalOutcome | null {
  const blocker = diagnostics.find((diagnostic) => diagnostic.severity === "blocker" || diagnostic.severity === "error");
  if (!blocker) return null;
  return {
    kind: blocker.severity === "error" ? "failed" : "blocked",
    stage: blocker.stage,
    code: blocker.code,
    message: blocker.message,
  };
}

function normalizeSourceArtifactIds(input: LegacyAnalysisRunInputV1): Sha256ContentId[] {
  const ids = new Set<string>();
  for (const id of input.metadata.sourceArtifactIds ?? []) ids.add(id.toLowerCase());
  for (const artifact of input.sourceArtifactHashes ?? []) ids.add(`sha256:${artifact.sha256.toLowerCase()}`);
  for (const artifact of input.debugInfo?.sourceArtifactHashes ?? []) ids.add(`sha256:${artifact.sha256.toLowerCase()}`);
  for (const artifact of input.canonicalFacts?.sourceArtifacts ?? []) ids.add(artifact.artifactId.toLowerCase());
  return [...ids].sort() as Sha256ContentId[];
}

function resolveFamily(pipeline: PipelineResult | null): AnalysisFamily | null {
  if (!pipeline) return null;
  if (pipeline.analysisFamily === "industrial") {
    if (pipeline.pipelineStrategyId === "telecom-v1") return "telecom";
    if (pipeline.pipelineStrategyId === "utility-v1") return "utility";
    return "industrial";
  }
  switch (pipeline.bankResult?.subtype) {
    case "bank": return "bank";
    case "nbfc": return "nbfc";
    case "insurance": return "insurance";
    default: return null;
  }
}

function sectorInputFamily(sidecar: GovernedSectorSidecarApproval): AnalysisFamily {
  switch (sidecar.caseInput.companyType) {
    case "bank": return "bank";
    case "nbfc": return "nbfc";
    case "insurance": return "insurance";
    case "telecom": return "telecom";
    case "utility": return "utility";
    default: return "industrial";
  }
}

function modelTransformationId(modelId: string, caseId: string | null, index: number): string {
  return `legacy-model:${index}:${modelId}:${caseId ?? "consolidated"}`;
}

/** The recast's outputs, as the DAG names them: five per recast period. */
function recastOutputIds(pipelineResult: PipelineResult | null): string[] {
  return pipelineResult?.periods.flatMap((period) => [
    `derived:${period.period_end}:cse`,
    `derived:${period.period_end}:noa`,
    `derived:${period.period_end}:nfo`,
    `derived:${period.period_end}:cni`,
    `derived:${period.period_end}:core-oi`,
  ]) ?? [];
}

/**
 * recast: its DAG node, recorded as the stage runs. It reads the recast-line
 * facts (projectRecastPeriods), not the ontology's facts beside them.
 */
async function recordRecastTransformation(state: LegacyRunState): Promise<void> {
  const { transformations, factSet, pipelineResult } = state;
  if (!transformations || !factSet) return;
  const outputs = recastOutputIds(pipelineResult);
  if (!outputs.length) return;
  await transformations.record({
    transformationId: "legacy-pipeline:recast",
    functionId: "processCompanyDataFull",
    functionVersion: LEGACY_ANALYSIS_RUN_EXECUTOR_VERSION,
    inputFactIds: factSet.facts
      .filter((fact) => fact.conceptId.startsWith(RECAST_LINE_CONCEPT_PREFIX))
      .map((fact) => fact.factId),
    outputFactIds: outputs,
    policyRefs: [state.policyArtifact.ref.contentHash],
    evidenceRefs: normalizeSourceArtifactIds(state.input),
    parameters: { derivationMode: "legacy-derived", periodCount: pipelineResult?.periods.length ?? 0 },
  });
}

/**
 * model-execution and synthesis: a node for each computed model result, read
 * from the recast's outputs, then the synthesis over them.
 */
async function recordModelTransformations(
  state: LegacyRunState,
  modelResults: readonly CatalogValuationModelResult[],
  hasSynthesis: boolean,
): Promise<void> {
  const { transformations } = state;
  if (!transformations) return;
  const policyRefs = [state.policyArtifact.ref.contentHash];
  const sourceArtifactIds = normalizeSourceArtifactIds(state.input);
  const recastOutputs = recastOutputIds(state.pipelineResult);
  const modelOutputs: string[] = [];
  for (const [index, modelResult] of modelResults.entries()) {
    if (modelResult.status !== "computed") continue;
    const transformationId = modelTransformationId(modelResult.modelId, modelResult.caseId, index);
    const outputId = `valuation-output:${transformationId}`;
    modelOutputs.push(outputId);
    await transformations.record({
      transformationId,
      functionId: modelResult.modelId,
      functionVersion: modelResult.modelVersion,
      inputFactIds: recastOutputs,
      outputFactIds: [outputId],
      policyRefs,
      evidenceRefs: modelResult.evidenceRefs.length ? modelResult.evidenceRefs : sourceArtifactIds,
      parameters: { caseId: modelResult.caseId, unit: modelResult.unit },
    });
  }
  if (hasSynthesis && modelOutputs.length) {
    const composition = state.commandCenter?.evidenceWeightedSynthesis?.compositionDiagnostics;
    await transformations.record({
      transformationId: "legacy-synthesis:evidence-weighted",
      functionId: "buildEvidenceWeightedSynthesis",
      functionVersion: LEGACY_ANALYSIS_RUN_EXECUTOR_VERSION,
      inputFactIds: modelOutputs,
      outputFactIds: ["synthesis:legacy-headline"],
      policyRefs,
      evidenceRefs: [...new Set([...sourceArtifactIds, ...(composition?.dossierHashes ?? [])])],
      parameters: {
        computedModelCount: modelOutputs.length,
        compositionPolicyVersion: composition?.policyVersion ?? null,
        appliedCompositionCount: composition?.appliedCount ?? 0,
        compositionCountingPolicy: composition?.countingPolicy ?? null,
      },
    });
  }
}

function pointDistribution(value: number) {
  return { family: "point" as const, parameters: { value } };
}

/**
 * P6 Stage 9: the capital-cost and market candidates now come from the native
 * `resolveAnalysisAssumptions` stage instead of being read back off
 * `commandCenter.costOfCapital`. The growth candidates below still read the
 * monolith's base scenario card, because terminal growth and the year-1
 * drivers are forecast output (Stage 10) and cannot be derived here without
 * inventing a second, unvalidated derivation route.
 *
 * Candidate ORDER is load-bearing and unchanged: ke, kw, growth, market price.
 * The array order feeds `assumptionSetId`, which feeds each run's
 * `reproducibilityHash`, so reordering would make already-stored runs stop
 * matching a re-run of identical data.
 */
function buildRunAssumptionCandidates(params: {
  readonly resolution: AssumptionResolutionOutput;
  /** The base scenario the forecast is generated from (forecastState/generation.ts). */
  readonly baseScenario: ForecastScenario | null;
  readonly config: EngineConfig;
  readonly window: UnifiedAnalysisWindow;
  readonly factRef: ContentRef<"fact-set">;
  readonly policyRef: ContentRef<"policy-bundle">;
}): AssumptionCandidate<unknown>[] {
  const included = params.window.includedPeriods;
  const periodWindow = included.length
    ? { from: included[0]!, to: included[included.length - 1]!, observations: included.length }
    : null;
  const base = params.baseScenario;
  const candidates: AssumptionCandidate<unknown>[] = [...params.resolution.capitalCandidates];
  if (base) {
    const g = base.drivers.g_terminal;
    candidates.push({
      assumptionId: "terminal-growth",
      key: "g_terminal",
      value: g,
      unit: "FRACTION",
      mode: params.config.g_terminal_override != null ? "manual-override" : "sector-prior",
      evidenceRefs: params.config.g_terminal_override != null ? [] : [params.policyRef],
      periodWindow: null,
      range: { low: params.config.g_terminal_floor ?? 0.02, high: params.config.g_terminal_cap ?? 0.06, method: "configured-policy-band" },
      distribution: pointDistribution(g),
      confidence: params.config.g_terminal_override != null ? "medium" : "high",
      reviewerState: params.config.g_terminal_override != null ? "overridden" : "system",
      required: true,
    });
    for (const [key, value] of [
      ["sales-growth-year-1", base.drivers.sales_growth[0] ?? 0],
      ["core-margin-year-1", base.drivers.core_sales_pm[0] ?? 0],
      ["asset-turnover-year-1", base.drivers.ato[0] ?? Number.NaN],
    ] as const) {
      candidates.push({
        assumptionId: key,
        key,
        value,
        unit: key === "asset-turnover-year-1" ? "RATIO" : "FRACTION",
        mode: "derived",
        evidenceRefs: [params.factRef],
        periodWindow,
        range: null,
        distribution: pointDistribution(value),
        confidence: Number.isFinite(value) ? "medium" : "unavailable",
        reviewerState: "system",
        required: true,
      });
    }
  }
  candidates.push(...params.resolution.marketCandidates);
  return candidates;
}

function buildGateResults(params: {
  envelope: AnalysisTraceabilityEnvelope;
  diagnostics: readonly LegacyAnalysisRunDiagnostic[];
  evidenceRefs: readonly ContentRef[];
  terminal: TerminalOutcome | null;
}): GateResult[] {
  const requestBlockers = params.diagnostics.filter((item) => item.stage === "request-validation" && item.severity !== "warning");
  const requestWarnings = params.diagnostics.filter((item) => item.stage === "request-validation" && item.severity === "warning");
  const requestStatus = requestBlockers.length > 0 ? "failed" : requestWarnings.length > 0 ? "warned" : "passed";
  const requestChecks: GateCheck[] = (requestBlockers.length || requestWarnings.length
    ? [...requestBlockers, ...requestWarnings].map((diagnostic) => ({
        checkId: diagnostic.code,
        label: diagnostic.code.replace(/_/g, " ").toLowerCase(),
        status: diagnostic.severity === "warning" ? "warned" as const : "failed" as const,
        blocksGate: diagnostic.severity !== "warning",
        observed: diagnostic.message,
        threshold: "valid pinned input",
        unit: null,
        evidenceRefs: params.evidenceRefs,
        summary: diagnostic.message,
      }))
    : [{
        checkId: "PINNED_INPUT_VALID",
        label: "Pinned input validation",
        status: "passed" as const,
        blocksGate: false,
        observed: true,
        threshold: "valid pinned input",
        unit: null,
        evidenceRefs: params.evidenceRefs,
        summary: "Pinned run metadata, raw input, configuration, and source identities are valid.",
      }]);
  const gates: GateResult[] = [{
    gateId: "legacy-request-validation",
    gateVersion: LEGACY_ANALYSIS_RUN_EXECUTOR_VERSION,
    stage: "request-validation",
    status: requestStatus,
    blocksNext: requestBlockers.length > 0,
    evidenceRefs: params.evidenceRefs,
    checks: requestChecks,
    summary: requestBlockers[0]?.message ?? requestWarnings[0]?.message ?? "Pinned input validation passed.",
  }];

  for (const checkpoint of params.envelope.rigor.checkpoints) {
    const status = checkpoint.achieved
      ? "passed" as const
      : params.envelope.confidence.status === "blocked"
        ? "failed" as const
        : "insufficient-evidence" as const;
    gates.push({
      gateId: `legacy-rigor-${checkpoint.level}`,
      gateVersion: params.envelope.schemaVersion,
      stage: checkpointStage(checkpoint.level),
      status,
      blocksNext: !checkpoint.achieved,
      evidenceRefs: params.evidenceRefs,
      checks: [{
        checkId: checkpoint.level,
        label: checkpoint.label,
        status,
        blocksGate: !checkpoint.achieved,
        observed: checkpoint.achieved,
        threshold: "achieved",
        unit: null,
        evidenceRefs: params.evidenceRefs,
        summary: checkpoint.detail,
      }],
      summary: checkpoint.detail,
    });
  }

  if (params.terminal && params.terminal.stage !== "request-validation") {
    gates.push({
      gateId: `legacy-executor-${params.terminal.code.toLowerCase().replace(/_/g, "-")}`,
      gateVersion: LEGACY_ANALYSIS_RUN_EXECUTOR_VERSION,
      stage: params.terminal.stage,
      status: "failed",
      blocksNext: true,
      evidenceRefs: params.evidenceRefs,
      checks: [{
        checkId: params.terminal.code,
        label: params.terminal.code.replace(/_/g, " ").toLowerCase(),
        status: "failed",
        blocksGate: true,
        observed: params.terminal.message,
        threshold: "successful legacy stage",
        unit: null,
        evidenceRefs: params.evidenceRefs,
        summary: params.terminal.message,
      }],
      summary: params.terminal.message,
    });
  }
  return gates;
}

function stageRefs(params: {
  stage: AnalysisStageId;
  factRef: ContentRef<"fact-set">;
  policyRef: ContentRef<"policy-bundle">;
  familyRef: ContentRef<"family-analysis"> | null;
  windowRef: ContentRef<"analysis-window"> | null;
  assumptionRef: ContentRef<"assumption-set">;
  forecastRefs: readonly ContentRef<"forecast-case">[];
  modelRefs: readonly ContentRef<"model-result">[];
  synthesisRef: ContentRef<"synthesis"> | null;
  transformationDagRef: ContentRef<"evidence"> | null;
  scenarioOrderingRef: ContentRef<"evidence"> | null;
  scenarioGovernanceRef: ContentRef<"evidence"> | null;
  scenarioCalibrationRef: ContentRef<"evidence"> | null;
  sectorSidecarRef: ContentRef<"evidence"> | null;
  advancedModelRefs: readonly ContentRef<"evidence">[];
  parserFidelityRef: ContentRef<"evidence"> | null;
}): { inputRefs: ContentRef[]; outputRefs: ContentRef[] } {
  const { stage } = params;
  if (stage === "request-validation") return { inputRefs: [params.factRef, params.policyRef], outputRefs: [] };
  if (stage === "artifact-ingestion") return { inputRefs: [params.factRef], outputRefs: [params.factRef] };
  if (stage === "fact-extraction") {
    return { inputRefs: [params.factRef], outputRefs: [params.factRef, ...(params.parserFidelityRef ? [params.parserFidelityRef] : [])] };
  }
  if (stage === "concept-normalization" || stage === "family-classification" || stage === "recast" || stage === "structural-reconciliation" || stage === "economic-validation") {
    return { inputRefs: [params.factRef, params.policyRef], outputRefs: params.familyRef ? [params.familyRef] : [] };
  }
  if (stage === "window-selection") return { inputRefs: params.familyRef ? [params.familyRef] : [params.factRef], outputRefs: params.windowRef ? [params.windowRef] : [] };
  if (stage === "assumption-resolution") return { inputRefs: [params.policyRef], outputRefs: [params.assumptionRef] };
  if (stage === "forecast") return {
    inputRefs: [params.assumptionRef],
    outputRefs: [
      ...params.forecastRefs,
      ...(params.scenarioOrderingRef ? [params.scenarioOrderingRef] : []),
      ...(params.scenarioGovernanceRef ? [params.scenarioGovernanceRef] : []),
      ...(params.scenarioCalibrationRef ? [params.scenarioCalibrationRef] : []),
    ],
  };
  if (stage === "model-execution") return { inputRefs: [...params.forecastRefs, params.assumptionRef, ...(params.sectorSidecarRef ? [params.sectorSidecarRef] : [])], outputRefs: [...params.modelRefs, ...params.advancedModelRefs] };
  if (stage === "synthesis") return { inputRefs: [...params.modelRefs], outputRefs: params.synthesisRef ? [params.synthesisRef] : [] };
  return {
    inputRefs: params.synthesisRef ? [params.synthesisRef] : [],
    outputRefs: params.transformationDagRef ? [params.transformationDagRef] : [],
  };
}

function buildStageResults(params: {
  terminal: TerminalOutcome | null;
  gateResults: readonly GateResult[];
  diagnosticRefs: readonly ContentRef<"diagnostic">[];
  factRef: ContentRef<"fact-set">;
  policyRef: ContentRef<"policy-bundle">;
  familyRef: ContentRef<"family-analysis"> | null;
  windowRef: ContentRef<"analysis-window"> | null;
  assumptionRef: ContentRef<"assumption-set">;
  forecastRefs: readonly ContentRef<"forecast-case">[];
  modelRefs: readonly ContentRef<"model-result">[];
  synthesisRef: ContentRef<"synthesis"> | null;
  transformationDagRef: ContentRef<"evidence"> | null;
  scenarioOrderingRef: ContentRef<"evidence"> | null;
  scenarioGovernanceRef: ContentRef<"evidence"> | null;
  scenarioCalibrationRef: ContentRef<"evidence"> | null;
  sectorSidecarRef: ContentRef<"evidence"> | null;
  advancedModelRefs: readonly ContentRef<"evidence">[];
  parserFidelityRef: ContentRef<"evidence"> | null;
}): AnalysisStageResult[] {
  const blockerIndex = params.terminal ? ANALYSIS_STAGE_ORDER.indexOf(params.terminal.stage) : -1;
  const blockerGateIds = params.gateResults.filter((gate) => gate.blocksNext).map((gate) => gate.gateId);
  return ANALYSIS_STAGE_ORDER.map((stageId, sequence): AnalysisStageResult => {
    const refs = stageRefs({ stage: stageId, ...params });
    const base = {
      stageId,
      stageVersion: LEGACY_ANALYSIS_RUN_EXECUTOR_VERSION,
      sequence,
      inputRefs: refs.inputRefs,
      outputRefs: refs.outputRefs,
      evidenceRefs: [params.factRef, params.policyRef],
      diagnosticRefs: stageId === params.terminal?.stage || stageId === "release-trust" ? params.diagnosticRefs : [],
    };
    if (!params.terminal) return { ...base, status: "completed", blocksNext: false, reasonCode: null };
    if (sequence < blockerIndex) return { ...base, status: "completed", blocksNext: false, reasonCode: null };
    if (sequence === blockerIndex) {
      if (params.terminal.kind === "failed") {
        return { ...base, status: "failed", blocksNext: true, reasonCode: params.terminal.code, errorCode: params.terminal.code };
      }
      return { ...base, status: "blocked", blocksNext: true, reasonCode: params.terminal.code, blockerGateIds };
    }
    if (refs.outputRefs.length > 0 || stageId === "release-trust") {
      return { ...base, status: "diagnostic-only", blocksNext: true, reasonCode: `UPSTREAM_${params.terminal.code}`, blockerGateIds };
    }
    return { ...base, status: "not-started", blocksNext: true, reasonCode: null };
  });
}

function emptyMaterialization(input: LegacyAnalysisRunInputV1): LegacyAnalysisRunMaterializationV1 {
  return {
    rawData: input.rawData,
    config: input.config,
    marketSnapshot: input.marketSnapshot ?? null,
    segmentData: input.segmentData ?? null,
    bankQuality: input.bankQuality ?? null,
    sourceArtifactHashes: input.sourceArtifactHashes ?? null,
    debugInfo: input.debugInfo ?? null,
    parserDiagnostics: input.parserDiagnostics ?? null,
    factSet: null,
    pipelineResult: null,
    commandCenter: null,
    modelResults: [],
    qualityGate: null,
    mappingAudit: null,
    analysisStatus: null,
    valuationReadiness: null,
    analysisWindow: null,
    transformationDag: null,
    sourcedAssumptionSet: null,
    forecastResults: [],
    scenarioOrdering: null,
    scenarioGovernance: null,
    scenarioCalibration: null,
    sectorCaseExecution: null,
    advancedModelExecutions: [],
  };
}

interface AdvancedModelExecution {
  request: GovernedAdvancedModelInput; promotionDossierHash: string | null; promotionDossier: ModelPromotionDossier | null;
  promotion: ModelPromotionDecision; result: GovernedAdvancedModelResult;
  compositionPolicy: ApprovedRealOptionsCompositionPolicy | null; compositionCandidate: RealOptionsCompositionCandidate | null;
}

/**
 * One run's working state. The stages below take it in ANALYSIS_STAGE_ORDER
 * and fill it in. `terminal` is the first stage that blocked or failed the
 * run: a stage that needs everything before it cleared checks it first, and
 * the steps that record what the run produced either way do not.
 */
interface LegacyRunState {
  readonly input: LegacyAnalysisRunInputV1;
  readonly dependencies: LegacyAnalysisRunExecutorDependencies;
  readonly artifacts: AnalysisContentArtifact[];
  readonly diagnostics: LegacyAnalysisRunDiagnostic[];
  terminal: TerminalOutcome | null;
  readonly rawData: RawPeriodData[];
  readonly config: EngineConfig;
  readonly marketSnapshot: LiveMarketDataSnapshot | null;
  readonly segmentData: SegmentData | null;
  readonly bankQuality: BankQualityIndicators | null;
  readonly debugInfo: CapitalineParseDebug | null;
  readonly parserDiagnostics: SourceParserDiagnostics | null;
  readonly sourceArtifactHashes: SourceArtifactHash[] | null;
  readonly canonicalFacts: NonNullable<LegacyAnalysisRunInputV1["canonicalFacts"]> | null;
  readonly policyVersions: ReturnType<typeof getAnalysisPolicyVersions>;
  readonly factSet: FactSet | null;
  readonly factArtifact: AnalysisContentArtifact<"fact-set">;
  readonly policyArtifact: AnalysisContentArtifact<"policy-bundle">;
  readonly catalogArtifact: AnalysisContentArtifact<"model-catalog">;
  /** fact-extraction's output: the parse's fidelity verdict, recorded as evidence. */
  /** fact-extraction's output (facts/extractionStage.ts). */
  readonly extraction: FactExtractionOutput;
  parserFidelity: ParserFidelitySummary | null;
  parserFidelityArtifact: AnalysisContentArtifact<"evidence"> | null;
  /**
   * The transformation DAG, recorded as the stages run: the fact set's facts
   * are its roots, and each stage that derives from them adds its node. Null
   * without a canonical fact set.
   */
  readonly transformations: TransformationRecorder | null;
  qualityGate: QualityGateReport | null;
  mappingAudit: MappingAuditReport | null;
  pipelineResult: PipelineResult | null;
  recastData: RecastPeriod[];
  valuationReadiness: ValuationReadiness | null;
  analysisStatus: AnalysisStatusSummary | null;
  analysisWindow: UnifiedAnalysisWindow | null;
  windowedRecastData: RecastPeriod[];
  // The business the valuation values: the recast with any linked lending
  // arm carved out (src/engine/lendingArm), and its cut to the window. The
  // statements, ratios and reconciliation stay on the consolidated periods
  // as filed.
  valuationBasis: ValuationBasis | null;
  valuationRecastData: RecastPeriod[];
  /** The lending arm and annualized years of the valuation basis, cut to the window. */
  windowedBasis: Pick<ValuationBasis, "lendingArm" | "annualizedPeriods">;
  commandCenter: ValuationCommandCenterOutput | null;
  /**
   * The models and synthesis stages' outputs the command center was assembled
   * from: what the run records its model results from. The command center
   * keeps a copy of each for the page.
   */
  valuationStages: Pick<ValuationCommandCenterStages, "models" | "synthesis"> | null;
  marketArtifact: AnalysisContentArtifact<"market-snapshot"> | null;
  sourcedAssumptionSet: SourcedAssumptionSet | null;
  /** The cost of capital and share basis the forecast is generated at (assumption-resolution). */
  assumptionResolution: AssumptionResolutionOutput | null;
  /** Each scenario the run forecasts, planned at the resolved cost of capital. */
  plannedForecastScenarios: PlannedForecastScenario[];
  /** Each scenario's forecast, generated ahead of the command center, which values these cases. */
  generatedForecastCases: GeneratedForecastCase[];
  /**
   * Each generated case as a content-addressed artifact, recorded when it is
   * built, before the command center values it. The cards value the payload
   * these hold, so the model stage reads exactly what the run records.
   */
  generatedForecastArtifacts: AnalysisContentArtifact<"forecast-case">[];
  forecastResults: IndustrialForecastResult[];
  scenarioOrdering: ScenarioOrderingReport | null;
  scenarioGovernance: ScenarioGovernanceReport | null;
  scenarioCalibration: ScenarioCalibrationReport | null;
  sectorCaseExecution: SectorCaseCatalogExecutionResult | null;
  /**
   * The synthesis stage's own output, before an approved real-options
   * composition replaced one vote of it. Null when no composition applied: the
   * published synthesis is then the stage's output itself.
   */
  synthesisBeforeComposition: EvidenceWeightedValuationSynthesis | null;
  readonly advancedModelExecutions: AdvancedModelExecution[];
}

/** End the run at `stage`: the first terminal outcome, and its diagnostic. */
function stopRun(state: LegacyRunState, kind: TerminalOutcome["kind"], stage: AnalysisStageId, code: string, message: string): void {
  state.terminal = { kind, stage, code, message };
  state.diagnostics.push({ code, stage, severity: kind === "blocked" ? "blocker" : "error", message });
}

/** Run one step; if it throws, the run fails at `stage` with `code`. */
async function failRunOnThrow(
  state: LegacyRunState,
  stage: AnalysisStageId,
  code: string,
  step: () => void | Promise<void>,
): Promise<void> {
  try {
    await step();
  } catch (error) {
    stopRun(state, "failed", stage, code, errorMessage(error));
  }
}

/**
 * request-validation, then the run's inputs: the canonical facts when they are
 * supplied, and the fact, policy and catalog artifacts every run records.
 */
async function openRun(
  input: LegacyAnalysisRunInputV1,
  dependencies: LegacyAnalysisRunExecutorDependencies,
  artifacts: AnalysisContentArtifact[],
  diagnostics: LegacyAnalysisRunDiagnostic[],
): Promise<LegacyRunState> {
  const rawData = sortedRawInput(input.rawData);
  const config = clonePlain(input.config as EngineConfig);
  const marketSnapshot = input.marketSnapshot ? clonePlain(input.marketSnapshot as LiveMarketDataSnapshot) : null;
  const segmentData = input.segmentData ? clonePlain(input.segmentData as SegmentData) : null;
  const bankQuality = input.bankQuality ? clonePlain(input.bankQuality as BankQualityIndicators) : null;
  const debugInfo = input.debugInfo ? clonePlain(input.debugInfo as CapitalineParseDebug) : null;
  const parserDiagnostics = input.parserDiagnostics ? clonePlain(input.parserDiagnostics as SourceParserDiagnostics) : null;
  const sourceArtifactHashes = input.sourceArtifactHashes ? clonePlain(input.sourceArtifactHashes as SourceArtifactHash[]) : null;
  const canonicalFacts = input.canonicalFacts ? clonePlain(input.canonicalFacts) : null;
  const policyVersions = dependencies.getPolicyVersions();
  const featureFlags = dependencies.snapshotFlags();
  const configWarnings = dependencies.validateConfig(config);
  diagnostics.push(...validateInput(input, configWarnings));
  let terminal = terminalFromDiagnostics(diagnostics);

  // fact-extraction (facts/extractionStage.ts): the fact set, the parse's
  // fidelity verdict and the periods the recast reads, from the run's input.
  const extraction = await extractRunFacts({
    rawData,
    sourceMode: input.metadata.sourceMode,
    debugInfo,
    parserDiagnostics,
    canonicalFacts: canonicalFacts
      ? {
          sourceArtifacts: canonicalFacts.sourceArtifacts as SourceArtifact[],
          periodSources: canonicalFacts.periodSources as Record<string, LegacyPeriodSource>,
          conceptMappings: canonicalFacts.conceptMappings as LegacyConceptMapping[],
        }
      : null,
  });
  const factSet = extraction.factSet;
  if (extraction.blockers.length && !terminal) {
    const message = extraction.blockers.map((diagnostic) => diagnostic.message).join("; ");
    terminal = { kind: "blocked", stage: "fact-extraction", code: "CANONICAL_FACT_ADAPTER_BLOCKED", message };
    diagnostics.push({ code: terminal.code, stage: terminal.stage, severity: "blocker", message });
  }
  const factArtifact = await createAnalysisContentArtifact({
    kind: "fact-set",
    schemaVersion: factSet?.schemaVersion ?? "legacy-raw-period-proxy-v1",
    payload: factSet
      ? { derivationMode: "native-fact-adapter", factSet }
      : {
          derivationMode: "legacy-derived",
          payloadType: "raw-period-proxy",
          factLevelLineageAvailable: false,
          rawData,
        },
  });
  const policyArtifact = await createAnalysisContentArtifact({
    kind: "policy-bundle",
    schemaVersion: "legacy-policy-bundle-v1",
    payload: {
      derivationMode: "legacy-derived",
      policyVersions,
      featureFlags,
      caveat: "Legacy feature flags are captured at execution time; they are not a native policy artifact.",
    },
  });
  const catalogArtifact = await createAnalysisContentArtifact({
    kind: "model-catalog",
    schemaVersion: "2026-07-model-catalog-v1",
    payload: {
      derivationMode: "legacy-derived",
      catalog: generateModelCatalog(CURRENT_MODEL_REGISTRY),
    },
  });
  artifacts.push(factArtifact, policyArtifact, catalogArtifact);
  const transformations = factSet ? new TransformationRecorder() : null;
  for (const fact of factSet?.facts ?? []) transformations!.addRootFact(fact.factId);

  return {
    input,
    dependencies,
    artifacts,
    diagnostics,
    terminal,
    rawData,
    config,
    marketSnapshot,
    segmentData,
    bankQuality,
    debugInfo,
    parserDiagnostics,
    sourceArtifactHashes,
    canonicalFacts,
    policyVersions,
    factSet,
    factArtifact,
    policyArtifact,
    catalogArtifact,
    extraction,
    parserFidelity: null,
    parserFidelityArtifact: null,
    transformations,
    qualityGate: null,
    mappingAudit: null,
    pipelineResult: null,
    recastData: [],
    valuationReadiness: null,
    analysisStatus: null,
    analysisWindow: null,
    windowedRecastData: [],
    valuationBasis: null,
    valuationRecastData: [],
    windowedBasis: { lendingArm: null, annualizedPeriods: [] },
    commandCenter: null,
    valuationStages: null,
    marketArtifact: null,
    sourcedAssumptionSet: null,
    assumptionResolution: null,
    plannedForecastScenarios: [],
    generatedForecastCases: [],
    generatedForecastArtifacts: [],
    forecastResults: [],
    scenarioOrdering: null,
    scenarioGovernance: null,
    scenarioCalibration: null,
    sectorCaseExecution: null,
    synthesisBeforeComposition: null,
    advancedModelExecutions: [],
  };
}

/**
 * fact-extraction: the parse's fidelity verdict, then the quality gate and the
 * mapping audit, before an engine reads a period. The verdict carries the
 * parser's own diagnostics (warning and error counts, its checks) as the
 * stage's evidence; the trust envelope reports the verdict recorded here.
 */
async function runPreflight(state: LegacyRunState): Promise<void> {
  if (state.terminal) return;
  await failRunOnThrow(state, "fact-extraction", "LEGACY_PREFLIGHT_FAILED", async () => {
    state.parserFidelity = state.extraction.parserFidelity;
    state.parserFidelityArtifact = await createAnalysisContentArtifact({
      kind: "evidence",
      schemaVersion: "parser-fidelity-v1",
      payload: { evidenceType: "parser-fidelity", parserDiagnostics: state.parserDiagnostics, parserFidelity: state.parserFidelity },
    });
    state.artifacts.push(state.parserFidelityArtifact);
    state.qualityGate = state.dependencies.evaluateQualityGate(state.rawData, state.config);
    state.mappingAudit = state.dependencies.auditMappingCoverage(state.rawData);
  });
}

/** family-classification: the scope policy can refuse the dataset outright. */
function classifyScope(state: LegacyRunState): void {
  if (state.terminal || !state.qualityGate?.scopeAssessment.blocked) return;
  stopRun(
    state,
    "blocked",
    "family-classification",
    "LEGACY_SCOPE_BLOCKED",
    state.qualityGate.scopeAssessment.reasons[0] ?? "The legacy scope policy blocked this dataset.",
  );
}

/** recast: the pipeline, the valuation basis, and the readiness and status read from them. */
async function runRecast(state: LegacyRunState): Promise<void> {
  if (state.terminal) return;
  const { input, dependencies, rawData, config } = state;
  await failRunOnThrow(state, "recast", "LEGACY_PIPELINE_FAILED", () => {
    // With canonical facts, the pipeline reads its periods from them rather
    // than from the parse: every line it reads by name is a fact
    // (facts/recastLineCatalog.ts). The quality gate and the mapping audit,
    // which list or count every label, keep the parse. A parse with lines
    // under bare labels only (a Screener or XBRL upload) has no fact for
    // them, so that run's recast keeps the parse too.
    const pipelineInput = [...state.extraction.recastPeriods];
    // The packs reach only the financial-institution valuation's ke; the
    // recast's own ke stays unpinned (pipeline.ts exemption).
    const pipelineResult = dependencies.processPipeline(pipelineInput, config, state.bankQuality, {
      macroPack: input.macroPack,
      betaPack: input.betaPack,
      analysisAsOf: input.metadata.asOf,
    });
    state.pipelineResult = pipelineResult;
    const recastData = pipelineResult.periods;
    state.recastData = recastData;
    state.valuationBasis = recastData.length > 0
      ? buildValuationBasis({
        ticker: config.ticker,
        periods: recastData,
        rawData,
        segmentData: state.segmentData,
        config,
        packs: { macroPack: input.macroPack, betaPack: input.betaPack, analysisAsOf: input.metadata.asOf },
        asOf: input.metadata.asOf,
      })
      : null;
    state.qualityGate = dependencies.evaluateQualityGate(rawData, config, recastData.length > 0 ? recastData : null);
    // A financial institution has no recast; its readiness is the evidence
    // its own valuation rests on, the same rule the audit harness applies.
    const bankResult = pipelineResult.analysisFamily === "financial-institution" ? pipelineResult.bankResult : null;
    // Readiness — persistence above all — describes the business being
    // valued: with a lending arm carved out, the industrial one (M&M's
    // consolidated persistence scored 0/100 on the lender's loan growth;
    // its industrial business scores 70).
    state.valuationReadiness = recastData.length > 0
      ? dependencies.resolveValuationReadiness(state.valuationBasis?.periods ?? recastData)
      : bankResult
        ? resolveFinancialValuationReadiness({ bankMetrics: bankResult.bankMetrics ?? [], valuation: bankResult.valuation, subtype: bankResult.subtype })
        : null;
    state.analysisStatus = dependencies.deriveAnalysisStatus(state.qualityGate, state.valuationReadiness, state.mappingAudit);
  });
  await recordRecastTransformation(state);
}

/** structural-reconciliation: a blocked analysis status ends the run. */
function checkAnalysisStatus(state: LegacyRunState): void {
  if (state.terminal || state.analysisStatus?.status !== "blocked") return;
  stopRun(
    state,
    "blocked",
    // A terminal period unsafe to anchor on blocks the valuation, not the
    // accounts: ITC (FY25 demerger) and Idea (negative equity) reconcile,
    // and recording this at structural reconciliation hid that.
    state.qualityGate?.blockedOnlyByTerminalAnchor ? "model-execution" : "structural-reconciliation",
    "LEGACY_VALUATION_POLICY_BLOCKED",
    state.analysisStatus.reasons[0] ?? state.analysisStatus.summary,
  );
}

/** window-selection: a financial institution's periods, or the industrial window the valuation reads. */
async function selectWindow(state: LegacyRunState): Promise<void> {
  const { dependencies, rawData, config, factArtifact } = state;
  if (!state.terminal && state.pipelineResult?.analysisFamily === "financial-institution") {
    await failRunOnThrow(state, "window-selection", "FAMILY_ANALYSIS_WINDOW_FAILED", async () => {
      const analysisWindow = await selectFamilyPeriodAnalysisWindow({
        rawData,
        analystExclusions: (config.excluded_periods ?? []).map((period) => ({
          period,
          reasonCode: "ANALYST_CONFIRMED_CONFIG_EXCLUSION",
          evidenceRefs: [factArtifact.ref],
          confirmed: true as const,
        })),
        minimumPeriods: 2,
      });
      state.analysisWindow = analysisWindow;
      if (analysisWindow.selectionStatus === "blocked") {
        stopRun(state, "blocked", "window-selection", "FAMILY_ANALYSIS_WINDOW_BLOCKED", analysisWindow.rationale.join(" "));
      }
    });
  }

  // The recast-only steps from here (the unified window, the command center
  // and everything built on it) are industrial. A financial institution goes
  // on to the envelope, whose valuation rung its own readiness decides.
  const isIndustrial = state.pipelineResult?.analysisFamily === "industrial";

  if (!state.terminal && isIndustrial) {
    await failRunOnThrow(state, "window-selection", "UNIFIED_ANALYSIS_WINDOW_FAILED", async () => {
      const analysisWindow = await dependencies.selectAnalysisWindow({
        periods: state.recastData,
        rawData,
        valuationReadiness: state.valuationReadiness ?? undefined,
        analystExclusions: (config.excluded_periods ?? []).map((period) => ({
          period,
          reasonCode: "ANALYST_CONFIRMED_CONFIG_EXCLUSION",
          evidenceRefs: [factArtifact.ref],
          confirmed: true as const,
        })),
        minimumPeriods: 2,
      });
      state.analysisWindow = analysisWindow;
      state.windowedRecastData = state.recastData.filter((period) => analysisWindow.includedPeriods.includes(period.period_end));
      if (analysisWindow.selectionStatus === "blocked") {
        stopRun(state, "blocked", "window-selection", "UNIFIED_ANALYSIS_WINDOW_BLOCKED", analysisWindow.rationale.join(" "));
      }
    });
  }

  if (!state.terminal && isIndustrial && state.windowedRecastData.length < 2) {
    stopRun(
      state,
      "blocked",
      "window-selection",
      "LEGACY_VALUATION_WINDOW_TOO_SHORT",
      "The legacy valuation command center requires at least two recast periods.",
    );
  }
}

/** model-execution: the industrial command center, on the valuation basis cut to the window. */
/** model-execution: the valuation basis cut to the window, which the forecast and the command center both read. */
function windowValuationPeriods(state: LegacyRunState): void {
  if (state.terminal || state.pipelineResult?.analysisFamily !== "industrial") return;
  const { valuationBasis, analysisWindow } = state;
  const windowedBasis = valuationBasis && analysisWindow
    ? windowValuationBasis(valuationBasis, analysisWindow.includedPeriods)
    : { periods: state.windowedRecastData, lendingArm: null, annualizedPeriods: [] };
  state.valuationRecastData = windowedBasis.periods;
  state.windowedBasis = windowedBasis;
}

/**
 * forecast-generation, second half: each scenario planned at assumption
 * resolution built as a balanced forecast case, labelled with the window and
 * the sourced assumptions it rests on. Generated ahead of the command center,
 * which values these cases rather than deriving its own.
 */
async function generateForecastCases(state: LegacyRunState): Promise<void> {
  const { analysisWindow, plannedForecastScenarios } = state;
  const latest = state.assumptionResolution?.anchorPeriods.at(-1);
  if (state.terminal || !analysisWindow || !latest || plannedForecastScenarios.length === 0) return;
  let generated: GeneratedForecastCase[];
  try {
    generated = state.dependencies.buildForecastCases({
      planned: plannedForecastScenarios,
      latest,
      config: state.config,
      labels: {
        analysisWindowId: analysisWindow.windowId,
        assumptionIds: state.sourcedAssumptionSet?.intrinsicEligibleAssumptionIds ?? [],
        evidenceRefs: [state.factArtifact.ref.contentHash],
      },
    });
  } catch (error) {
    stopRun(state, "failed", "forecast", "FORECAST_GENERATION_FAILED", errorMessage(error));
    return;
  }
  // Each case is recorded as it is built, and the cards value the recorded
  // payload (frozen, the bytes behind its ref) rather than the object the
  // generator returned.
  const artifacts = await Promise.all(generated.map((forecast) => forecastCaseArtifact(forecast.result)));
  state.generatedForecastArtifacts = artifacts;
  state.generatedForecastCases = generated.map((forecast, index) => ({
    ...forecast,
    result: artifacts[index]!.payload.forecastResult as IndustrialForecastResult,
  }));
}

/** A forecast case as the run records it. */
function forecastCaseArtifact(forecastResult: IndustrialForecastResult): Promise<AnalysisContentArtifact<"forecast-case", { derivationMode: "forecast-state"; forecastResult: IndustrialForecastResult }>> {
  return createAnalysisContentArtifact({
    kind: "forecast-case" as const,
    schemaVersion: "2026-07-industrial-forecast-state-v1",
    payload: { derivationMode: "forecast-state" as const, forecastResult },
  });
}

async function runCommandCenter(state: LegacyRunState): Promise<void> {
  if (state.terminal || state.pipelineResult?.analysisFamily !== "industrial") return;
  const { input, dependencies, canonicalFacts } = state;
  await failRunOnThrow(state, "model-execution", "LEGACY_COMMAND_CENTER_FAILED", () => {
    // Publication vintage for the holdout's no-look-ahead claim. Only
    // periods traceable to an artifact can be stamped; a
    // "source-unavailable" period is simply omitted, which keeps the index
    // incomplete and therefore withholds the claim rather than faking it.
    const periodArtifacts: Record<string, string> = {};
    for (const [periodEnd, source] of Object.entries(canonicalFacts?.periodSources ?? {})) {
      if (source.kind === "source-unavailable") continue;
      periodArtifacts[periodEnd] = source.artifactId;
    }
    const holdoutVintage = canonicalFacts
      ? buildHoldoutVintageIndex({
          artifacts: canonicalFacts.sourceArtifacts,
          periodArtifacts,
        })
      : null;
    const { commandCenter, models, synthesis } = dependencies.buildCommandCenter({
      data: state.valuationRecastData,
      lendingArm: state.windowedBasis.lendingArm,
      annualizedPeriods: state.windowedBasis.annualizedPeriods,
      // The cases the run generated: the cards value these.
      forecastCases: state.generatedForecastCases.length ? state.generatedForecastCases : null,
      // The cost of capital assumption resolution resolved, on the same anchor
      // slice, snapshot and packs, rather than a second resolve of its own.
      costOfCapital: state.assumptionResolution?.costOfCapital ?? null,
      config: state.config,
      marketData: state.marketSnapshot,
      analysisStatus: state.analysisStatus,
      segmentData: state.segmentData,
      holdoutVintage,
      macroPack: input.macroPack,
      betaPack: input.betaPack,
      // The run's own cutoff, which is already validated (AS_OF_REQUIRED,
      // AS_OF_INVALID) and already the look-ahead bound for raw periods,
      // market history and calibration above. Using it here too means a
      // pack observation's staleness is a property of the run rather than
      // of the wall clock, so re-running identical inputs reproduces an
      // identical provenance tier — which is the whole point of pinning.
      analysisAsOf: input.metadata.asOf,
    });
    state.commandCenter = commandCenter;
    state.valuationStages = { models, synthesis };
  });
}

/** artifact-ingestion: the pinned market snapshot, recorded whether or not the run is still clear. */
async function recordMarketSnapshot(state: LegacyRunState): Promise<void> {
  if (!state.marketSnapshot) return;
  const marketArtifact = await createAnalysisContentArtifact({
    kind: "market-snapshot",
    schemaVersion: "legacy-pinned-market-snapshot-v1",
    payload: { derivationMode: "legacy-derived", marketSnapshot: state.marketSnapshot },
  });
  state.marketArtifact = marketArtifact;
  state.artifacts.push(marketArtifact);
}

/** assumption-resolution: the sourced assumption set the forecast and models rest on. */
async function resolveRunAssumptions(state: LegacyRunState): Promise<void> {
  const { input, analysisWindow, factArtifact, policyArtifact } = state;
  if (state.terminal || state.pipelineResult?.analysisFamily !== "industrial" || !analysisWindow) return;
  // P6 Stage 9. Same periods and market snapshot the command center is
  // built from in runCommandCenter — a different period set here would
  // resolve a different cost of capital than the one the models actually use.
  const resolution = state.dependencies.resolveAssumptions({
    periods: state.valuationRecastData,
    window: analysisWindow,
    config: state.config,
    marketSnapshot: state.marketSnapshot,
    // Same pack and same as-of date the command center was built with
    // above. These two routes are asserted equal by the Stage 9 parity
    // spec, so passing a pack to one and not the other would fork the
    // valuation — the native stage would resolve a different discount rate
    // than the models actually used.
    macroPack: input.macroPack,
    betaPack: input.betaPack,
    analysisAsOf: input.metadata.asOf,
    factRef: factArtifact.ref,
    policyRef: policyArtifact.ref,
    marketRef: state.marketArtifact?.ref ?? null,
  });
  state.assumptionResolution = resolution;
  // forecast-generation, first half: every scenario planned at this cost of
  // capital, on the anchor-truncated periods it was measured on (as the
  // command center derives its forecast). The base scenario's terminal growth
  // and year-1 drivers are sourced assumptions; the cases, built after, are
  // labelled with the ids they resolve to.
  await failRunOnThrow(state, "forecast", "FORECAST_GENERATION_FAILED", () => {
    state.plannedForecastScenarios = state.dependencies.planForecastScenarios({
      periods: resolution.anchorPeriods,
      config: state.config,
      costOfCapital: { ke: resolution.costOfCapital.ke, kw: resolution.costOfCapital.kw, riskFreeRate: resolution.riskFreeRate },
    });
  });
  if (state.terminal) return;
  const baseScenario = state.plannedForecastScenarios.find((planned) => planned.key === "base")?.scenario ?? null;
  const sourcedAssumptionSet = await resolveSourcedAssumptionSet({
    window: analysisWindow,
    candidates: buildRunAssumptionCandidates({
      resolution,
      window: analysisWindow,
      baseScenario,
      config: state.config,
      factRef: factArtifact.ref,
      policyRef: policyArtifact.ref,
    }),
  });
  state.sourcedAssumptionSet = sourcedAssumptionSet;
  if (sourcedAssumptionSet.status === "blocked") {
    const message = sourcedAssumptionSet.issues.map((issue) => issue.message).join("; ");
    stopRun(state, "blocked", "assumption-resolution", "SOURCED_ASSUMPTIONS_BLOCKED", message);
  }
}

/**
 * forecast: the gates (forecastStage.ts), calibration where the run's evidence
 * binds, then validation and scenario ordering. They run before any model
 * values a case, so a case that fails them is never valued: the run stops
 * here, with no command center, model results or synthesis.
 */
function gateForecastCases(state: LegacyRunState): void {
  const { input, generatedForecastCases } = state;
  if (state.terminal || generatedForecastCases.length === 0) return;
  const gates = runForecastGates({
    forecastResults: generatedForecastCases.map((generated) => generated.result),
    scenarioCalibration: input.scenarioCalibration
      ? {
          observations: clonePlain(input.scenarioCalibration.observations as ScenarioCalibrationObservation[]),
          policy: clonePlain(input.scenarioCalibration.policy as ScenarioCalibrationPolicy),
        }
      : null,
    asOf: input.metadata.asOf,
  });
  state.forecastResults = [...gates.forecastResults];
  if (gates.scenarioCalibration) state.scenarioCalibration = gates.scenarioCalibration;
  state.scenarioOrdering = gates.scenarioOrdering;
  for (const block of gates.blocks) stopRun(state, "blocked", "forecast", block.code, block.message);
}

/** forecast: the governance report over the gated cases and the cards valued on them. */
function governForecast(state: LegacyRunState): void {
  if (state.commandCenter && state.forecastResults.length > 0) {
    state.scenarioGovernance = buildScenarioGovernanceReport({
      forecastResults: state.forecastResults,
      scenarioOrdering: state.scenarioOrdering,
      assumptions: state.sourcedAssumptionSet,
      commandCenter: state.commandCenter,
    });
  }
}

/**
 * model-execution, dual run: each scenario card is valued on its forecast
 * case, and both the case the run records and the closed-form forecast that
 * break-even and PVRE re-value are valued as the card was, so a value that
 * disagrees with the published one is reported.
 */
function checkCaseValuations(state: LegacyRunState): void {
  const { valuationStages, forecastResults } = state;
  const anchor = state.valuationRecastData.at(-1);
  if (state.terminal || !valuationStages || !anchor || forecastResults.length === 0) return;
  // The command center's own share basis (valuationCommandCenter/core.ts), so
  // the case is valued on the same count and config.
  const valuationConfig = resolveShareBasis(state.valuationRecastData, state.config).valuationConfig;
  for (const divergence of compareCaseValuations({ scenarios: valuationStages.models.scenarios, forecastResults, anchor, valuationConfig })) {
    state.diagnostics.push({
      code: "FORECAST_CASE_VALUATION_DIVERGED",
      stage: "model-execution",
      severity: "warning",
      message: `The ${divergence.caseId} ${divergence.source === "closed-form" ? "closed-form forecast" : "forecast case"} values ${divergence.field} at ${divergence.forecastValue?.toFixed(2) ?? "nothing"}, the command center at ${divergence.commandCenterValue?.toFixed(2) ?? "nothing"}.`,
    });
  }
}

/** model-execution: an approved, family-bound sector case. */
function runSectorCase(state: LegacyRunState): void {
  const { input } = state;
  if (state.terminal || !input.sectorSidecar) return;
  const sidecar = clonePlain(input.sectorSidecar as GovernedSectorSidecarApproval);
  const definition = CURRENT_SECTOR_CASE_REGISTRY.require(sidecar.caseType);
  if (sidecar.status !== "approved" || sidecar.issuerId !== input.metadata.issuerId || sidecar.caseInput.issuerId !== input.metadata.issuerId || sidecar.caseInput.asOf > input.metadata.asOf || sectorInputFamily(sidecar) !== resolveFamily(state.pipelineResult)) {
    const message = "The governed sector sidecar is not approved or does not match the run issuer and point-in-time cutoff.";
    stopRun(state, "blocked", "model-execution", "SECTOR_SIDECAR_BINDING_MISMATCH", message);
    return;
  }
  const sectorCaseExecution = executeCatalogSectorCase({ modelId: definition.modelId, input: sidecar.caseInput });
  state.sectorCaseExecution = sectorCaseExecution;
  if (sectorCaseExecution.status !== "computed") {
    const message = `Governed sector case blocked: ${sectorCaseExecution.reasonCodes.join(", ") || "unknown reason"}.`;
    stopRun(state, "blocked", "model-execution", "SECTOR_CASE_EXECUTION_BLOCKED", message);
  }
}

/** model-execution: governed advanced models, stopping at the first that is blocked. */
function runAdvancedModels(state: LegacyRunState): void {
  const { input } = state;
  if (state.terminal || !input.advancedModels?.length) return;
  for (const item of input.advancedModels) {
    const request = clonePlain(item.request as GovernedAdvancedModelInput);
    const dossier = item.dossier ? clonePlain(item.dossier as ModelPromotionDossier) : null;
    const definition = CURRENT_MODEL_REGISTRY.require(request.modelId);
    const promotion = evaluateModelPromotion(definition, dossier);
    const result = executeGovernedAdvancedModel(request, promotion);
    const compositionPolicy = item.compositionPolicy ? clonePlain(item.compositionPolicy as ApprovedRealOptionsCompositionPolicy) : null;
    state.advancedModelExecutions.push({ request, promotionDossierHash: item.dossierHash ?? null, promotionDossier: dossier, promotion, result, compositionPolicy, compositionCandidate: null });
    if (result.status === "blocked") {
      const message = `Governed advanced model '${request.modelId}' blocked: ${result.reasonCodes.join(", ")}.`;
      stopRun(state, "blocked", "model-execution", "ADVANCED_MODEL_EXECUTION_BLOCKED", message);
      break;
    }
  }
}

function materialize(
  state: LegacyRunState,
  modelResults: CatalogValuationModelResult[],
  transformationDag: TransformationDag | null,
): LegacyAnalysisRunMaterializationV1 {
  return {
    rawData: state.rawData,
    config: state.config,
    marketSnapshot: state.marketSnapshot,
    segmentData: state.segmentData,
    bankQuality: state.bankQuality,
    sourceArtifactHashes: state.sourceArtifactHashes,
    debugInfo: state.debugInfo,
    parserDiagnostics: state.parserDiagnostics,
    factSet: state.factSet,
    pipelineResult: state.pipelineResult,
    commandCenter: state.commandCenter,
    modelResults,
    qualityGate: state.qualityGate,
    mappingAudit: state.mappingAudit,
    analysisStatus: state.analysisStatus,
    valuationReadiness: state.valuationReadiness,
    analysisWindow: state.analysisWindow,
    transformationDag,
    sourcedAssumptionSet: state.sourcedAssumptionSet,
    forecastResults: state.forecastResults,
    scenarioOrdering: state.scenarioOrdering,
    scenarioGovernance: state.scenarioGovernance,
    scenarioCalibration: state.scenarioCalibration,
    sectorCaseExecution: state.sectorCaseExecution,
    advancedModelExecutions: state.advancedModelExecutions,
  };
}

/** release-trust: the traceability envelope, stamped with the run's identity. */
function buildRunEnvelope(state: LegacyRunState): AnalysisTraceabilityEnvelope {
  const { input, rawData, debugInfo, pipelineResult, commandCenter } = state;
  const latestPeriod = rawData.at(-1)?.period_end ?? null;
  const structuralEnvelope = state.dependencies.buildTraceability({
    generatedAt: input.metadata.generatedAt,
    // Suppress the legacy residual local-storage write. Instance identity
    // is stamped immediately below without changing analytical content.
    runId: null,
    companyId: input.metadata.issuerId,
    sourceMode: input.metadata.sourceMode,
    periodCount: rawData.length,
    latestPeriod,
    qualityGate: state.qualityGate,
    mappingAudit: state.mappingAudit,
    policyVersions: state.policyVersions,
    analysisStatus: state.analysisStatus,
    recastPeriodCount: state.windowedRecastData.length || state.recastData.length,
    hasDebugInfo: Boolean(debugInfo),
    debugFiles: debugInfo?.files.length ?? 0,
    rawMetricKeyCount: debugInfo?.rawMetricKeys.length ?? new Set(rawData.flatMap((period) => Object.keys(period.raw_metric_values))).size,
    engineError: state.terminal?.kind === "failed" ? state.terminal.message : null,
    rawData,
    recastData: state.windowedRecastData.length ? state.windowedRecastData : state.recastData,
    config: state.config,
    debugInfo,
    parserDiagnostics: state.parserDiagnostics,
    parserFidelity: state.parserFidelity,
    sourceArtifactHashes: state.sourceArtifactHashes,
    contentClass: input.metadata.contentClass ?? null,
    retentionDays: input.metadata.retentionDays ?? null,
    runInspectorEnabled: input.metadata.runInspectorEnabled ?? false,
    bankMetrics: pipelineResult?.bankResult?.bankMetrics ?? null,
    bankSubtype: pipelineResult?.bankResult?.subtype ?? null,
    bankValuation: pipelineResult?.bankResult?.valuation ?? null,
    valuationTriangulation: commandCenter?.valuationTriangulation ?? null,
    // Null when no valuation ran: the ladder must not read "no tiers
    // reported" as evidence that the inputs were sourced.
    // equityMode is what lets a manual ke report as an undated prior
    // rather than as `absent`, which does not fire the gate.
    // A financial institution's ke is its valuation's (no command center).
    assumptionProvenance: commandCenter
      ? buildAssumptionProvenance(commandCenter.costOfCapital.assumptions, {
          equityMode: commandCenter.costOfCapital.equityMode,
          ke: commandCenter.costOfCapital.ke,
        })
      : pipelineResult?.bankResult?.valuation?.costOfCapital
        ? buildAssumptionProvenance(pipelineResult.bankResult.valuation.costOfCapital.assumptions, {
            equityMode: pipelineResult.bankResult.valuation.costOfCapital.equityMode,
            ke: pipelineResult.bankResult.valuation.costOfCapital.ke,
          })
        : null,
    // Null when no valuation ran: silence about earnings quality must not
    // read as a clean bill of health.
    earningsQuality: commandCenter
      ? buildEarningsQualitySummary(commandCenter.earningsQuality)
      : null,
  });
  return {
    ...structuralEnvelope,
    generatedAt: input.metadata.generatedAt,
    runContext: { ...structuralEnvelope.runContext, runId: input.metadata.runId },
  };
}

/** release-trust: analytical depth and anti-tautology, where a command center ran. */
function enrichTrust(state: LegacyRunState, envelope: AnalysisTraceabilityEnvelope): AnalysisTraceabilityEnvelope {
  const { commandCenter } = state;
  if (!commandCenter) return envelope;
  try {
    const analyticalDepth = state.dependencies.evaluateAnalyticalDepth(commandCenter, { modelKe: commandCenter.costOfCapital.ke });
    const antiTautology = state.dependencies.summarizeAntiTautology(commandCenter);
    return { ...envelope, analyticalDepth, antiTautology };
  } catch (error) {
    stopRun(state, "failed", "release-trust", "LEGACY_TRUST_ENRICHMENT_FAILED", errorMessage(error));
    return { ...envelope, analyticalDepth: null, antiTautology: null };
  }
}

/** model-execution: the envelope's valuation-eligible checkpoint must have cleared. */
function checkValuationGate(state: LegacyRunState, envelope: AnalysisTraceabilityEnvelope): void {
  const valuationCheckpoint = envelope.rigor.checkpoints.find((checkpoint) => checkpoint.level === "valuation-eligible");
  if (state.terminal || valuationCheckpoint?.achieved === true) return;
  stopRun(
    state,
    "blocked",
    "model-execution",
    "LEGACY_VALUATION_GATE_NOT_CLEARED",
    valuationCheckpoint?.detail ?? "The legacy traceability envelope did not establish valuation eligibility.",
  );
}

/** The artifacts of the stages up to the forecast, in the order the run records them. */
async function recordStageArtifacts(state: LegacyRunState) {
  const { input, pipelineResult, analysisWindow, sourcedAssumptionSet, scenarioOrdering, scenarioCalibration } = state;
  const familyArtifact = pipelineResult
    ? await createAnalysisContentArtifact({
        kind: "family-analysis",
        schemaVersion: "legacy-pipeline-result-v1",
        payload: { derivationMode: "legacy-derived", pipelineResult },
      })
    : null;
  if (familyArtifact) state.artifacts.push(familyArtifact);

  const windowArtifact = analysisWindow
    ? await createAnalysisContentArtifact({
        kind: "analysis-window",
        schemaVersion: analysisWindow.policyVersion,
        payload: { derivationMode: "unified-window", analysisWindow },
      })
    : null;
  if (windowArtifact) state.artifacts.push(windowArtifact);

  const assumptionArtifact = await createAnalysisContentArtifact({
    kind: "assumption-set",
    schemaVersion: sourcedAssumptionSet?.schemaVersion ?? "legacy-assumption-set-v1",
    payload: sourcedAssumptionSet
      ? { derivationMode: "sourced-assumption-set", sourcedAssumptionSet }
      : {
          derivationMode: "legacy-derived",
          config: state.config,
          evidenceLedger: state.valuationStages?.synthesis.evidenceLedger ?? null,
          caveat: "No unified analysis window was available; native sourced assumptions were not published.",
        },
  });
  state.artifacts.push(assumptionArtifact);

  // The released cases are the generated ones, calibrated where the run's
  // evidence binds. A case calibration left alone is the artifact recorded at
  // generation, the one the cards valued; a calibrated case is recorded anew.
  const generatedByHash = new Map(state.generatedForecastArtifacts.map((artifact) => [artifact.ref.contentHash, artifact]));
  const forecastArtifacts = await Promise.all(state.forecastResults.map(async (forecastResult) => {
    const artifact = await forecastCaseArtifact(forecastResult);
    return generatedByHash.get(artifact.ref.contentHash) ?? artifact;
  }));
  state.artifacts.push(...forecastArtifacts);

  const scenarioOrderingArtifact = scenarioOrdering
    ? await createAnalysisContentArtifact({
        kind: "evidence",
        schemaVersion: "2026-07-scenario-ordering-v1",
        payload: { evidenceType: "scenario-ordering", scenarioOrdering },
      })
    : null;
  if (scenarioOrderingArtifact) state.artifacts.push(scenarioOrderingArtifact);

  const scenarioCalibrationArtifact = scenarioCalibration
    ? await createAnalysisContentArtifact({
        kind: "evidence",
        schemaVersion: scenarioCalibration.schemaVersion,
        payload: { evidenceType: "scenario-calibration", scenarioCalibration },
      })
    : null;
  if (scenarioCalibrationArtifact) state.artifacts.push(scenarioCalibrationArtifact);

  const sectorSidecarArtifact = input.sectorSidecar
    ? await createAnalysisContentArtifact({
        kind: "evidence",
        schemaVersion: input.sectorSidecar.schemaVersion,
        payload: { evidenceType: "governed-sector-sidecar", sidecar: input.sectorSidecar, execution: state.sectorCaseExecution },
      })
    : null;
  if (sectorSidecarArtifact) state.artifacts.push(sectorSidecarArtifact);

  return { familyArtifact, windowArtifact, assumptionArtifact, forecastArtifacts, scenarioOrderingArtifact, scenarioCalibrationArtifact, sectorSidecarArtifact };
}

/**
 * model-execution and synthesis: the catalog's model results, linked to their
 * evidence, with any approved real-options composition substituted into the
 * synthesis.
 */
function composeModelResults(
  state: LegacyRunState,
  assumptionArtifact: AnalysisContentArtifact<"assumption-set">,
  forecastArtifacts: readonly AnalysisContentArtifact<"forecast-case">[],
  envelope: AnalysisTraceabilityEnvelope,
): { modelResults: CatalogValuationModelResult[]; envelope: AnalysisTraceabilityEnvelope } {
  const { pipelineResult, sectorCaseExecution, advancedModelExecutions } = state;
  // The models stage's results and the synthesis stage's, as each computed
  // them; the share basis is the command center's own (core.ts).
  const unlinkedModelResults: CatalogValuationModelResult[] = state.commandCenter && state.valuationStages
    ? [...adaptValuationStageModelResults({ shareBasis: state.commandCenter.shareBasis, ...state.valuationStages })]
    : pipelineResult?.analysisFamily === "financial-institution" && pipelineResult.bankResult
      ? adaptBankValuationModelResults(pipelineResult.bankResult.valuation, pipelineResult.bankResult.subtype)
      : [];
  if (sectorCaseExecution?.modelResult) unlinkedModelResults.push(clonePlain(sectorCaseExecution.modelResult));
  // A scenario's results were valued on that scenario's forecast case, so
  // they cite it beside the facts and assumptions: a reviewer can trace a
  // stress value to the stress forecast it came from.
  const forecastCaseHash = new Map(forecastArtifacts.flatMap((artifact, index) => {
    const result = state.forecastResults[index];
    return result?.status === "computed" ? [[result.forecastCase.caseId, artifact.ref.contentHash] as const] : [];
  }));
  let modelResults: CatalogValuationModelResult[] = unlinkedModelResults.map((modelResult, index) =>
    modelResult.status === "computed"
      ? {
          ...modelResult,
          evidenceRefs: modelResult.evidenceRefs.length
            ? modelResult.evidenceRefs
            : [
                state.factArtifact.ref.contentHash,
                assumptionArtifact.ref.contentHash,
                ...(modelResult.caseId != null && forecastCaseHash.has(modelResult.caseId) ? [forecastCaseHash.get(modelResult.caseId)!] : []),
              ],
          transformationRefs: [modelTransformationId(modelResult.modelId, modelResult.caseId, index)],
        }
      : modelResult);
  for (const [index, execution] of advancedModelExecutions.entries()) {
    if (!execution.compositionPolicy) continue;
    if (execution.request.modelId !== "advanced.real-options-rd-pipeline") {
      advancedModelExecutions[index] = { ...execution, compositionCandidate: { status: "blocked", blockerCodes: ["COMPOSITION_MODEL_MISMATCH"], eligibleForIntrinsicSynthesis: false } };
      continue;
    }
    const dossier = execution.compositionPolicy.dossier;
    const baseResult = modelResults.find((result) => result.modelId === dossier.baseModelId && result.caseId === dossier.baseCaseId) ?? null;
    advancedModelExecutions[index] = { ...execution, compositionCandidate: evaluateRealOptionsCompositionCandidate({ request: execution.request, result: execution.result, policy: execution.compositionPolicy, baseResult }) };
  }
  let commandCenter = state.commandCenter;
  if (commandCenter) {
    for (const execution of advancedModelExecutions) {
      if (!execution.compositionPolicy || !execution.compositionCandidate) continue;
      const activation = applyRealOptionsCompositionCandidate({
        synthesis: commandCenter.evidenceWeightedSynthesis,
        policy: execution.compositionPolicy,
        candidate: execution.compositionCandidate,
      });
      if (activation.status === "blocked") {
        const message = `Governed real-options synthesis substitution blocked: ${activation.blockerCodes.join(", ")}.`;
        stopRun(state, "blocked", "synthesis", "REAL_OPTIONS_COMPOSITION_SUBSTITUTION_BLOCKED", message);
        break;
      }
      state.synthesisBeforeComposition ??= commandCenter.evidenceWeightedSynthesis;
      commandCenter = { ...commandCenter, evidenceWeightedSynthesis: activation.synthesis };
      state.commandCenter = commandCenter;
    }
    const effectiveSynthesis = commandCenter.evidenceWeightedSynthesis;
    modelResults = modelResults.map((modelResult) => modelResult.status === "computed" && modelResult.modelId === "industrial.evidence-weighted-synthesis"
      ? {
          ...modelResult,
          perShare: effectiveSynthesis.intrinsicRange.midPerShare,
          diagnostics: {
            ...modelResult.diagnostics,
            lowPerShare: effectiveSynthesis.intrinsicRange.lowPerShare,
            highPerShare: effectiveSynthesis.intrinsicRange.highPerShare,
            compositionAppliedCount: effectiveSynthesis.compositionDiagnostics?.appliedCount ?? 0,
          },
        }
      : modelResult);
    if (effectiveSynthesis.compositionDiagnostics?.appliedCount) {
      if (state.forecastResults.length > 0) {
        state.scenarioGovernance = buildScenarioGovernanceReport({ forecastResults: state.forecastResults, scenarioOrdering: state.scenarioOrdering, assumptions: state.sourcedAssumptionSet, commandCenter });
      }
      try {
        envelope = { ...envelope, antiTautology: state.dependencies.summarizeAntiTautology(commandCenter) };
      } catch (error) {
        stopRun(state, "failed", "release-trust", "COMPOSED_TRUST_ENRICHMENT_FAILED", errorMessage(error));
      }
    }
  }
  return { modelResults, envelope };
}

/** The artifacts of model execution and synthesis, in the order the run records them. */
async function recordModelArtifacts(state: LegacyRunState, modelResults: CatalogValuationModelResult[]) {
  const { scenarioGovernance, commandCenter } = state;
  const scenarioGovernanceArtifact = scenarioGovernance
    ? await createAnalysisContentArtifact({
        kind: "evidence",
        schemaVersion: scenarioGovernance.schemaVersion,
        payload: { evidenceType: "scenario-governance", scenarioGovernance },
      })
    : null;
  if (scenarioGovernanceArtifact) state.artifacts.push(scenarioGovernanceArtifact);
  const advancedModelArtifacts = await Promise.all(state.advancedModelExecutions.map((execution) => createAnalysisContentArtifact({
    kind: "evidence" as const,
    schemaVersion: "2026-07-governed-advanced-model-execution-v5",
    payload: { evidenceType: "governed-advanced-model-execution", execution },
  })));
  state.artifacts.push(...advancedModelArtifacts);
  const modelArtifacts = await Promise.all(modelResults.map((modelResult) =>
    createAnalysisContentArtifact({
      kind: "model-result" as const,
      schemaVersion: "2026-07-model-result-v1",
      payload: {
        derivationMode: "legacy-derived",
        modelResult,
      },
    })));
  state.artifacts.push(...modelArtifacts);

  // Where a governed composition replaced a vote, the synthesis stage's own
  // output is recorded first, as evidence, and the published synthesis cites
  // it: the composition is a step on top of the stage's synthesis, not a
  // silent replacement of it (migration plan §7.4).
  const synthesisBeforeCompositionArtifact = commandCenter && state.synthesisBeforeComposition
    ? await createAnalysisContentArtifact({
        kind: "evidence",
        schemaVersion: "2026-10-synthesis-before-composition-v1",
        payload: { evidenceType: "synthesis-before-composition", synthesis: state.synthesisBeforeComposition },
      })
    : null;
  if (synthesisBeforeCompositionArtifact) state.artifacts.push(synthesisBeforeCompositionArtifact);
  const synthesisArtifact = commandCenter
    ? await createAnalysisContentArtifact({
        kind: "synthesis",
        schemaVersion: "2026-07-evidence-weighted-synthesis-v2",
        payload: {
          derivationMode: "legacy-derived",
          synthesis: commandCenter.evidenceWeightedSynthesis,
          scenarioGovernance,
          ...(synthesisBeforeCompositionArtifact ? { composedFrom: synthesisBeforeCompositionArtifact.ref } : {}),
        },
      })
    : null;
  if (synthesisArtifact) state.artifacts.push(synthesisArtifact);

  return { scenarioGovernanceArtifact, advancedModelArtifacts, modelArtifacts, synthesisArtifact };
}

/**
 * release-trust: the transformation DAG the stages recorded, where the run has
 * a canonical fact set. The model and synthesis nodes are recorded here, once
 * composition has settled which model results the run reports.
 */
async function recordTransformationDag(
  state: LegacyRunState,
  modelResults: CatalogValuationModelResult[],
  hasSynthesis: boolean,
): Promise<{ transformationDag: TransformationDag | null; transformationDagArtifact: AnalysisContentArtifact<"evidence"> | null }> {
  let transformationDag: TransformationDag | null = null;
  let transformationDagArtifact: AnalysisContentArtifact<"evidence"> | null = null;
  if (state.transformations) {
    try {
      await recordModelTransformations(state, modelResults, hasSynthesis);
      const finalized = await state.transformations.finalize();
      if (finalized.ok === false) {
        throw new Error(finalized.errors.map((error) => `${error.code}: ${error.message}`).join("; "));
      }
      transformationDag = finalized.value;
      transformationDagArtifact = await createAnalysisContentArtifact({
        kind: "evidence",
        schemaVersion: transformationDag.schemaVersion,
        payload: { evidenceType: "transformation-dag", transformationDag },
      });
      state.artifacts.push(transformationDagArtifact);
    } catch (error) {
      const message = errorMessage(error);
      state.diagnostics.push({
        code: "TRANSFORMATION_DAG_FAILED",
        stage: "release-trust",
        severity: "error",
        message,
      });
      if (!state.terminal) {
        state.terminal = { kind: "failed", stage: "release-trust", code: "TRANSFORMATION_DAG_FAILED", message };
      }
    }
  }
  return { transformationDag, transformationDagArtifact };
}

/**
 * Construct an executor around an explicit dependency set. Production callers
 * should use `executeLegacyAnalysisRun`; this factory exists for contract tests
 * and future worker/CLI adapters.
 */
export function createLegacyAnalysisRunExecutor(
  dependencies: LegacyAnalysisRunExecutorDependencies = DEFAULT_DEPENDENCIES,
): (input: LegacyAnalysisRunInputV1) => Promise<LegacyAnalysisRunExecutionResult> {
  return async (input) => {
    let materialization = emptyMaterialization(input);
    const artifacts: AnalysisContentArtifact[] = [];
    const diagnostics: LegacyAnalysisRunDiagnostic[] = [];

    try {
      const state = await openRun(input, dependencies, artifacts, diagnostics);
      await runPreflight(state);
      classifyScope(state);
      await runRecast(state);
      checkAnalysisStatus(state);
      await selectWindow(state);
      windowValuationPeriods(state);
      await recordMarketSnapshot(state);
      await resolveRunAssumptions(state);
      await generateForecastCases(state);
      gateForecastCases(state);
      await runCommandCenter(state);
      governForecast(state);
      checkCaseValuations(state);
      runSectorCase(state);
      runAdvancedModels(state);

      // Preserve completed legacy work even if traceability finalization is the
      // unexpected failing seam. The analysis window is attached later once its
      // content reference has been materialized.
      materialization = materialize(state, [], null);

      let envelope: AnalysisTraceabilityEnvelope;
      try {
        envelope = buildRunEnvelope(state);
      } catch (error) {
        const message = errorMessage(error);
        return {
          status: "failed",
          run: null,
          errorCode: "LEGACY_TRACEABILITY_FAILED",
          message,
          artifacts,
          diagnostics: [...diagnostics, { code: "LEGACY_TRACEABILITY_FAILED", stage: "release-trust", severity: "error", message }],
          materialization,
        };
      }
      envelope = enrichTrust(state, envelope);
      checkValuationGate(state, envelope);

      const stageArtifacts = await recordStageArtifacts(state);
      const composed = composeModelResults(state, stageArtifacts.assumptionArtifact, stageArtifacts.forecastArtifacts, envelope);
      const { modelResults } = composed;
      const modelArtifacts = await recordModelArtifacts(state, modelResults);
      const { transformationDag, transformationDagArtifact } = await recordTransformationDag(
        state,
        modelResults,
        modelArtifacts.synthesisArtifact != null,
      );
      // Stamped once, after the last step that can end the run: the DAG can
      // fail the run after composition, and a second stamp would count the
      // same terminal outcome twice in the blocking count.
      envelope = applyTerminalOutcomeToEnvelope(composed.envelope, state.terminal);

      const diagnosticArtifacts = await Promise.all(diagnostics.map((diagnostic) => createAnalysisContentArtifact({
        kind: "diagnostic" as const,
        schemaVersion: "legacy-execution-diagnostic-v1",
        payload: diagnostic,
      })));
      artifacts.push(...diagnosticArtifacts);

      const { terminal, factArtifact, policyArtifact, catalogArtifact, pipelineResult } = state;
      const gateResults = buildGateResults({
        envelope,
        diagnostics,
        evidenceRefs: [factArtifact.ref, policyArtifact.ref],
        terminal,
      });
      const stageResults = buildStageResults({
        terminal,
        gateResults,
        diagnosticRefs: diagnosticArtifacts.map((artifact) => artifact.ref),
        factRef: factArtifact.ref,
        policyRef: policyArtifact.ref,
        familyRef: stageArtifacts.familyArtifact?.ref ?? null,
        windowRef: stageArtifacts.windowArtifact?.ref ?? null,
        assumptionRef: stageArtifacts.assumptionArtifact.ref,
        forecastRefs: stageArtifacts.forecastArtifacts.map((artifact) => artifact.ref),
        modelRefs: modelArtifacts.modelArtifacts.map((artifact) => artifact.ref),
        synthesisRef: modelArtifacts.synthesisArtifact?.ref ?? null,
        transformationDagRef: transformationDagArtifact?.ref ?? null,
        scenarioOrderingRef: stageArtifacts.scenarioOrderingArtifact?.ref ?? null,
        scenarioGovernanceRef: modelArtifacts.scenarioGovernanceArtifact?.ref ?? null,
        scenarioCalibrationRef: stageArtifacts.scenarioCalibrationArtifact?.ref ?? null,
        sectorSidecarRef: stageArtifacts.sectorSidecarArtifact?.ref ?? null,
        advancedModelRefs: modelArtifacts.advancedModelArtifacts.map((artifact) => artifact.ref),
        parserFidelityRef: state.parserFidelityArtifact?.ref ?? null,
      });

      materialization = materialize(state, modelResults, transformationDag);

      const run = await createAnalysisRunV1({
        schemaVersion: ANALYSIS_RUN_SCHEMA_VERSION,
        executorVersion: LEGACY_ANALYSIS_RUN_EXECUTOR_VERSION,
        derivationMode: "legacy-derived",
        issuerId: input.metadata.issuerId,
        family: resolveFamily(pipelineResult),
        asOf: input.metadata.asOf,
        status: terminal?.kind === "failed" ? "failed" : terminal ? "blocked" : "completed",
        sourceArtifactIds: normalizeSourceArtifactIds(input),
        factSetRef: factArtifact.ref,
        policyBundleRef: policyArtifact.ref,
        modelCatalogRef: catalogArtifact.ref,
        familyAnalysisRef: stageArtifacts.familyArtifact?.ref ?? null,
        analysisWindowRef: stageArtifacts.windowArtifact?.ref ?? null,
        marketSnapshotRef: state.marketArtifact?.ref ?? null,
        assumptionSetRef: stageArtifacts.assumptionArtifact.ref,
        forecastCaseRefs: stageArtifacts.forecastArtifacts.map((artifact) => artifact.ref),
        modelResultRefs: modelArtifacts.modelArtifacts.map((artifact) => artifact.ref),
        synthesisRef: modelArtifacts.synthesisArtifact?.ref ?? null,
        stageResults,
        gateResults,
        trustEnvelope: envelope,
        publicationRef: null,
        runId: input.metadata.runId,
        relation: input.metadata.relation ?? { kind: "root", parentRunId: null, parentReproducibilityHash: null },
        createdAt: input.metadata.createdAt,
      });

      if (!terminal) return { status: "completed", run, artifacts, diagnostics, materialization };
      if (terminal.kind === "blocked") return { status: "blocked", run, reasonCode: terminal.code, artifacts, diagnostics, materialization };
      return { status: "failed", run, errorCode: terminal.code, message: terminal.message, artifacts, diagnostics, materialization };
    } catch (error) {
      const message = errorMessage(error);
      return {
        status: "failed",
        run: null,
        errorCode: "LEGACY_EXECUTOR_FAILED",
        message,
        artifacts,
        diagnostics: [...diagnostics, { code: "LEGACY_EXECUTOR_FAILED", stage: "release-trust", severity: "error", message }],
        materialization,
      };
    }
  };
}

/** Execute the current legacy analytical stack once and finalize AnalysisRunV1. */
export const executeLegacyAnalysisRun = createLegacyAnalysisRunExecutor();
