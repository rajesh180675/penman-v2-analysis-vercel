import { describe, expect, it, vi } from "vitest";
import type { AnalysisStatusSummary } from "../../analysisStatus";
import type { AnalysisTraceabilityEnvelope } from "../../analysisTraceability";
import type { MappingAuditReport, QualityGateReport } from "../../mappingAudit";
import type { PipelineResult } from "../../pipeline";
import type { ConfigValidationWarning, EngineConfig, RawPeriodData, RecastPeriod } from "../../types";
import { DEFAULT_CONFIG } from "../../types";
import type { ValuationCommandCenterOutput, ValuationCommandCenterStages } from "../../valuationCommandCenter";
import type { ValuationReadiness } from "../../valuationPolicy";
import { resolveCostOfCapitalFromConfig } from "../../costOfCapital";
import type { AssumptionCandidate, AssumptionResolutionOutput } from "../../analysisCase";
import { evaluateRealOptionsCompositionApproval } from "../../advancedModelGovernance";
import { buildTextCanonicalFactBundle, TransformationRecorder } from "../../facts";
import {
  createLegacyAnalysisRunExecutor,
  type LegacyAnalysisRunExecutorDependencies,
  type LegacyAnalysisRunInputV1,
} from "../index";

const RAW: RawPeriodData[] = [
  { company_id: "issuer-1", period_end: "2025-03-31", raw_metric_values: { revenue: 90 } },
  { company_id: "issuer-1", period_end: "2026-03-31", raw_metric_values: { revenue: 100 } },
];

const RECAST = [
  { period_end: "2025-03-31" },
  { period_end: "2026-03-31" },
] as RecastPeriod[];

function qualityGate(scopeBlocked = false): QualityGateReport {
  return {
    scopeAssessment: {
      blocked: scopeBlocked,
      reasons: scopeBlocked ? ["Unsupported mixed scope."] : [],
    },
    valuationBlocked: scopeBlocked,
    blockingReasons: scopeBlocked ? ["Unsupported mixed scope."] : [],
  } as unknown as QualityGateReport;
}

function status(blocked = false): AnalysisStatusSummary {
  return {
    status: blocked ? "blocked" : "production-ready",
    label: blocked ? "Blocked" : "Production-ready",
    headline: blocked ? "Unsupported scope" : "Ready",
    summary: blocked ? "Unsupported mixed scope." : "Ready.",
    reasons: blocked ? ["Unsupported mixed scope."] : [],
    tone: blocked ? "red" : "emerald",
    qualityTier: "Tier 1",
    valuationStatus: "production-ready",
    scopeBlocked: blocked,
    valuationBlocked: blocked,
    blockingCount: blocked ? 1 : 0,
    diagnosticCount: 0,
    optionalCount: 0,
  };
}

function readiness(): ValuationReadiness {
  return {
    status: "production-ready",
    latestPeriod: "2026-03-31",
    anchorPeriod: "2026-03-31",
    anchorIndex: 1,
    fallbackUsed: false,
    contaminationTier: "CLEAN",
    persistenceStatus: "durable",
    persistenceScore: 80,
    terminalFlags: [],
    terminalFlagLabels: [],
    reasons: ["Latest period is a clean anchor."],
  };
}

/**
 * P6 Stage 9 seam. RECAST is a two-element stub with no `bs`/`ratios`, so the
 * real `resolveAnalysisAssumptions` would resolve a blocked share basis off
 * fixture data that was never meant to be economically valid. The mock keeps
 * this spec about the executor's stage sequencing; parity against the monolith
 * is asserted in analysisCase/__tests__/assumptionResolution.spec.ts on real
 * golden fixtures.
 *
 * The candidate window matches `selectAnalysisWindow`'s `includedPeriods`
 * below, because a period window outside the analysis window is a blocker in
 * `resolveSourcedAssumptionSet` and would fail the run.
 */
function assumptionResolution(): AssumptionResolutionOutput {
  const costOfCapital = resolveCostOfCapitalFromConfig({ config: DEFAULT_CONFIG });
  const periodWindow = { from: "2025-03-31", to: "2026-03-31", observations: 2 };
  const capital = (assumptionId: string, key: string, value: number): AssumptionCandidate<unknown> => ({
    assumptionId,
    key,
    value,
    unit: "FRACTION",
    mode: "derived",
    evidenceRefs: [{ contentHash: `sha256:${"d".repeat(64)}` }] as unknown as AssumptionCandidate<unknown>["evidenceRefs"],
    periodWindow,
    range: null,
    distribution: { family: "point", parameters: { value } },
    confidence: "high",
    reviewerState: "system",
    required: true,
  });
  return {
    stageVersion: "2026-07-assumption-resolution-v1",
    costOfCapital,
    shareBasis: { shares: 10, sharesForPerShare: 10, confidence: "HIGH" },
    valuationReadiness: readiness(),
    anchorPeriods: RECAST,
    riskFreeRate: costOfCapital.riskFreeRate,
    marketPrice: null,
    marketAsOf: null,
    perShareStatus: "confirmed",
    status: "confirmed",
    blockers: [],
    capitalCandidates: [
      capital("cost-of-equity", "ke", costOfCapital.ke),
      capital("operating-capital-cost", "kw", costOfCapital.kw),
    ],
    marketCandidates: [],
  } as unknown as AssumptionResolutionOutput;
}

function pipeline(): PipelineResult {
  return {
    periods: RECAST,
    analysisFamily: "industrial",
    pipelineStrategyId: "industrial-v1",
  } as unknown as PipelineResult;
}

function commandCenter(): ValuationCommandCenterOutput {
  return {
    scenarios: [],
    costOfCapital: resolveCostOfCapitalFromConfig({ config: DEFAULT_CONFIG }),
    shareBasis: { shares: 10, sharesForPerShare: 10 },
    cashFlowDcf: null,
    epv: null,
    sotp: null,
    evEbitda: { evFromMedian: null, equityFromMedian: null },
    reverseDcf: {
      impliedOwnerEarningsGrowth: null,
      impliedTerminalROIC: null,
      impliedKE: null,
    },
    evidenceLedger: { rows: [], summary: { total: 0, unsupportedCount: 0, priceDerivedCount: 0 } },
    evidenceWeightedSynthesis: {
      intrinsicRange: { lowPerShare: null, midPerShare: null, highPerShare: null },
      contributions: [],
    },
    valuationTriangulation: { status: "confirmed" },
  } as unknown as ValuationCommandCenterOutput;
}

/**
 * A fixture command center as the run's builder returns it: beside the
 * outputs of the stages it copies its model and synthesis fields from.
 */
function staged(center: ValuationCommandCenterOutput): ValuationCommandCenterStages {
  return {
    commandCenter: center,
    models: {
      scenarios: center.scenarios,
      cashFlowDcf: center.cashFlowDcf,
      epv: center.epv,
      sotpResult: center.sotp,
      evEbitda: center.evEbitda,
      reverseDcf: center.reverseDcf,
    },
    synthesis: {
      evidenceWeightedSynthesis: center.evidenceWeightedSynthesis,
      evidenceLedger: center.evidenceLedger,
    },
  } as unknown as ValuationCommandCenterStages;
}

function envelope(params: {
  generatedAt: string;
  scopeBlocked?: boolean | undefined;
  valuationEligible?: boolean | undefined;
  runId?: string | null | undefined;
}): AnalysisTraceabilityEnvelope {
  const achieved = params.valuationEligible ?? !params.scopeBlocked;
  const checkpoints = [
    ["syntactically-valid", true],
    ["structurally-reconciled", achieved],
    ["economically-plausible", achieved],
    ["valuation-eligible", achieved],
    ["production-ready", achieved],
  ].map(([level, passed]) => ({
    level,
    label: String(level),
    achieved: Boolean(passed),
    detail: passed ? `${level} passed.` : `${level} blocked.`,
  }));
  return {
    schemaVersion: "2026-06-traceability-v20",
    generatedAt: params.generatedAt,
    runContext: {
      runId: params.runId ?? null,
      companyId: "issuer-1",
      sourceMode: "json",
      periodCount: 2,
      latestPeriod: "2026-03-31",
    },
    confidence: {
      status: params.scopeBlocked ? "blocked" : "production-ready",
      headline: params.scopeBlocked ? "Blocked" : "Ready",
      tone: params.scopeBlocked ? "red" : "emerald",
      blockingCount: params.scopeBlocked ? 1 : 0,
      diagnosticCount: 0,
      optionalCount: 0,
    },
    rigor: {
      currentLevel: achieved ? "production-ready" : "syntactically-valid",
      currentLabel: achieved ? "Production-ready" : "Syntactically valid",
      summary: achieved ? "Ready." : "Blocked.",
      achievedLevels: checkpoints.filter((item) => item.achieved).map((item) => item.level),
      pendingLevels: checkpoints.filter((item) => !item.achieved).map((item) => item.level),
      checkpoints,
    },
  } as unknown as AnalysisTraceabilityEnvelope;
}

function dependencies(options: {
  scopeBlocked?: boolean | undefined;
  processError?: Error | undefined;
  windowBlocked?: boolean | undefined;
  configWarnings?: ConfigValidationWarning[] | undefined;
} = {}): LegacyAnalysisRunExecutorDependencies {
  const gate = qualityGate(Boolean(options.scopeBlocked));
  return {
    processPipeline: vi.fn(() => {
      if (options.processError) throw options.processError;
      return pipeline();
    }) as unknown as LegacyAnalysisRunExecutorDependencies["processPipeline"],
    evaluateQualityGate: vi.fn(() => gate) as unknown as LegacyAnalysisRunExecutorDependencies["evaluateQualityGate"],
    auditMappingCoverage: vi.fn(() => ({} as MappingAuditReport)) as unknown as LegacyAnalysisRunExecutorDependencies["auditMappingCoverage"],
    resolveValuationReadiness: vi.fn(() => readiness()) as unknown as LegacyAnalysisRunExecutorDependencies["resolveValuationReadiness"],
    deriveAnalysisStatus: vi.fn(() => status(Boolean(options.scopeBlocked))) as unknown as LegacyAnalysisRunExecutorDependencies["deriveAnalysisStatus"],
    buildCommandCenter: vi.fn(() => staged(commandCenter())) as unknown as LegacyAnalysisRunExecutorDependencies["buildCommandCenter"],
    buildTraceability: vi.fn((traceParams: { generatedAt?: string | null; runId?: string | null }) => envelope({
      generatedAt: traceParams.generatedAt ?? "2026-07-10T00:00:00.000Z",
      scopeBlocked: Boolean(options.scopeBlocked || options.processError),
      valuationEligible: !options.scopeBlocked && !options.processError,
      runId: traceParams.runId,
    })) as unknown as LegacyAnalysisRunExecutorDependencies["buildTraceability"],
    selectAnalysisWindow: vi.fn(async () => ({
      policyVersion: "2026-07-unified-window-v1",
      windowId: `sha256:${"c".repeat(64)}`,
      includedPeriods: ["2025-03-31", "2026-03-31"],
      excludedPeriods: [],
      anchorPeriod: "2026-03-31",
      selectionStatus: options.windowBlocked ? "blocked" : "confirmed",
      rationale: [options.windowBlocked ? "Fixture window is unsafe." : "Fixture window."],
      sourcePeriodCount: 2,
      economicStatus: "passed",
      valuationReadinessStatus: "production-ready",
      blockerCodes: options.windowBlocked ? ["FIXTURE_WINDOW_BLOCKED"] : [],
    })) as unknown as LegacyAnalysisRunExecutorDependencies["selectAnalysisWindow"],
    evaluateAnalyticalDepth: vi.fn(() => ({ status: "rich", summary: "4/4", presentCount: 4, watchCount: 0, checks: [] })) as unknown as LegacyAnalysisRunExecutorDependencies["evaluateAnalyticalDepth"],
    summarizeAntiTautology: vi.fn(() => ({ paradigmIndependence: { independentLensCount: 2 } })) as unknown as LegacyAnalysisRunExecutorDependencies["summarizeAntiTautology"],
    getPolicyVersions: vi.fn(() => ({ traceabilitySchemaVersion: "2026-06-traceability-v20" })) as unknown as LegacyAnalysisRunExecutorDependencies["getPolicyVersions"],
    snapshotFlags: vi.fn(() => ({
      "rigor.conceptIdentityBlock": true,
      "rigor.economicSanityBlock": true,
      "rigor.terminalEligibilityBlock": true,
      "rigor.residualScoreDowngrade": true,
      "rigor.assumptionProvenanceBlock": true,
      "rigor.earningsQualityBlock": true,
      "rigor.reReoiConsistencyBlock": true,
    })),
    validateConfig: vi.fn(() => options.configWarnings ?? []),
    resolveAssumptions: vi.fn(() => assumptionResolution()) as unknown as LegacyAnalysisRunExecutorDependencies["resolveAssumptions"],
    // The fixture's periods are stubs no forecast can be derived from, and its
    // command center has no scenarios: the run records no forecast cases.
    planForecastScenarios: vi.fn(() => []) as unknown as LegacyAnalysisRunExecutorDependencies["planForecastScenarios"],
    // One blocked stub case per planned scenario: the fixture's periods are
    // stubs no balanced statement set can be built from, and the fixture
    // plans none unless a test supplies scenarios.
    buildForecastCases: vi.fn(({ planned }: { planned: readonly { key: string; label: string; scenario: unknown }[] }) => planned.map((p) => ({
      ...p,
      result: { status: "blocked", caseId: p.key, reasonCodes: ["FIXTURE_STUB_CASE"], projected: [], validation: { status: "failed", checks: [], blockingCheckIds: ["FIXTURE_STUB_CASE"] } },
    }))) as unknown as LegacyAnalysisRunExecutorDependencies["buildForecastCases"],
  };
}

/**
 * Four planned scenarios with distinct drivers, so the base's year-1 values
 * identify which one the assumptions were sourced from.
 */
const PLANNED = (["stress", "base", "bull", "historical-panic"] as const).map((key, index) => ({
  key,
  label: key,
  scenario: {
    name: key === "base" ? "base" : key === "bull" ? "bull" : "bear",
    probability: 0.25,
    horizonT: 1,
    drivers: {
      sales_growth: [0.01 * (index + 1)],
      core_sales_pm: [0.1 + 0.01 * index],
      ato: [1 + index],
      flev: [0],
      nbc: [0.05],
      g_terminal: 0.03 + 0.001 * index,
      ke: 0.12,
      kw: 0.1,
    },
  },
}));

/**
 * One validated stub case per planned scenario, a year of revenue and
 * operating income at its level (stress 80, base 100, bull 120 unless set) and
 * the base's terminal economics, so the gates pass unless the levels are out
 * of order. The command center is a stub too: nothing values these cases.
 */
function computedCases(levels: Partial<Record<"stress" | "base" | "bull", number>> = {}): LegacyAnalysisRunExecutorDependencies["buildForecastCases"] {
  const level = { stress: 80, base: 100, bull: 120, ...levels };
  return vi.fn(({ planned }: { planned: readonly { key: string; label: string; scenario: unknown }[] }) => planned.map((p) => {
    const scenarioKey = p.key === "historical-panic" ? "custom" : p.key;
    const value = level[p.key as keyof typeof level] ?? 60;
    return {
      ...p,
      result: {
        status: "computed",
        forecastCase: {
          caseId: p.key, label: p.label, scenarioKey, family: "industrial", analysisWindowId: `sha256:${"c".repeat(64)}`,
          assumptionIds: [], horizonYears: 1, probability: null, probabilityStatus: "not-assigned", probabilityEvidenceRefs: [], probabilityRationale: null,
          projected: [{ incomeStatement: { revenue: value, operatingIncomeAfterTax: value / 10 } }],
          terminal: { growth: 0.03, reinvestmentRate: 0, roic: 0, growthImpliedByReinvestment: 0, consistencyResidual: 0, keSpread: 0.09, kwSpread: 0.07, minimumRequiredSpread: 0 },
          validation: { status: "passed", checks: [], blockingCheckIds: [], summary: "fixture" },
          transformationRefs: [],
        },
      },
    };
  })) as unknown as LegacyAnalysisRunExecutorDependencies["buildForecastCases"];
}

function input(overrides: Partial<LegacyAnalysisRunInputV1["metadata"]> = {}): LegacyAnalysisRunInputV1 {
  return {
    rawData: RAW,
    config: DEFAULT_CONFIG as EngineConfig,
    marketSnapshot: {
      symbol: "TEST",
      provider: "fixture",
      fetchedAt: "2026-07-10T07:00:00.000Z",
      price: 100,
      previousClose: 99,
      changePct: 0.01,
      marketCap: 1_000,
      enterpriseValue: 1_100,
      sharesOutstanding: 10,
      riskFreeRate: 0.07,
      priceAsOf: "2026-07-10",
      rateAsOf: "2026-07-10",
      freshness: "live",
      sourceSummary: "Pinned fixture",
      warnings: [],
      history: null,
    },
    segmentData: null,
    metadata: {
      runId: "run-1",
      issuerId: "issuer-1",
      asOf: "2026-07-10",
      createdAt: "2026-07-10T08:00:00.000Z",
      generatedAt: "2026-07-10T07:59:59.000Z",
      sourceMode: "json",
      sourceArtifactIds: [`sha256:${"a".repeat(64)}`],
      ...overrides,
    },
  };
}

describe("legacy-backed AnalysisRun executor", () => {
  it("executes each legacy analytical seam once and finalizes enriched content", async () => {
    const deps = dependencies();
    const execute = createLegacyAnalysisRunExecutor(deps);

    const result = await execute(input());

    expect(result.status).toBe("completed");
    expect(result.run?.derivationMode).toBe("legacy-derived");
    expect(result.run?.status).toBe("completed");
    expect(result.run?.trustEnvelope.analyticalDepth).toBeTruthy();
    expect(result.run?.trustEnvelope.antiTautology).toBeTruthy();
    expect(result.run?.marketSnapshotRef?.contentHash).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(result.run?.modelResultRefs.length).toBeGreaterThan(1);
    expect(result.materialization.modelResults.length).toBe(result.run?.modelResultRefs.length);
    expect(result.run?.publicationRef).toBeNull();
    expect(deps.processPipeline).toHaveBeenCalledTimes(1);
    expect(deps.buildCommandCenter).toHaveBeenCalledTimes(1);
    expect(deps.buildTraceability).toHaveBeenCalledTimes(1);
    expect(deps.evaluateAnalyticalDepth).toHaveBeenCalledTimes(1);
    expect(deps.summarizeAntiTautology).toHaveBeenCalledTimes(1);
  });

  it("records its model results from the stages' outputs, not from the command center's copy", async () => {
    // The two are the same objects in a real run. Set apart here, the result
    // the run records can only have come from one of them.
    const center = commandCenter();
    const stages = staged(center);
    const deps: LegacyAnalysisRunExecutorDependencies = {
      ...dependencies(),
      buildCommandCenter: vi.fn(() => ({
        ...stages,
        models: { ...stages.models, cashFlowDcf: { enterpriseValue: 1_100, equityValue: 1_000, perShare: 100 } },
        synthesis: { ...stages.synthesis, evidenceWeightedSynthesis: { ...center.evidenceWeightedSynthesis, intrinsicRange: { lowPerShare: 90, midPerShare: 95, highPerShare: 100 } } },
      })) as unknown as LegacyAnalysisRunExecutorDependencies["buildCommandCenter"],
    };
    const result = await createLegacyAnalysisRunExecutor(deps)(input());
    if (result.status === "failed") throw new Error(`${result.errorCode}: ${result.message}`);
    const recorded = (modelId: string) => result.materialization.modelResults.find((model) => model.modelId === modelId);
    expect(center.cashFlowDcf).toBeNull();
    expect(recorded("industrial.cash-statement-fcff-dcf")).toMatchObject({ status: "computed", perShare: 100, equityValue: 1_000 });
    // The synthesis vote starts from the stage's range. The run then restates
    // it from the command center's synthesis, which a composition may have
    // replaced (composeModelResults), so its per-share value is the center's.
    expect(recorded("industrial.evidence-weighted-synthesis")).toMatchObject({ status: "computed", diagnostics: { compositionAppliedCount: 0 } });
    // The page still reads the command center the builder returned.
    expect(result.materialization.commandCenter?.cashFlowDcf).toBeNull();
  });

  it("dates pack staleness by the run's own asOf, not by the clock, on both capital-cost routes", async () => {
    // A pack observation's tier depends on how old it is. If that age were
    // measured against `new Date()`, this run would silently demote from
    // `sourced` to `prior` 31 days after the rate was published — same inputs,
    // different provenance claim, no code change. `metadata.asOf` is already
    // pinned and already validated (AS_OF_REQUIRED / AS_OF_INVALID), so it is
    // the date that makes the tier reproducible.
    const deps = dependencies();
    const execute = createLegacyAnalysisRunExecutor(deps);
    const pack = {
      asOf: "2026-07-01",
      riskFreeRate: { value: 0.0685, asOf: "2026-07-01", source: "RBI 10Y G-Sec close" },
      equityRiskPremium: { value: 0.0708, asOf: "2026-01-05", source: "Damodaran India ERP" },
      longRunNominalGrowth: null,
    };

    const result = await execute({ ...input(), macroPack: pack });

    expect(result.status).toBe("completed");
    // Both routes, or the Stage 9 parity contract breaks: the native stage would
    // resolve a discount rate the executed models never used.
    expect(deps.buildCommandCenter).toHaveBeenCalledWith(
      expect.objectContaining({ macroPack: pack, analysisAsOf: "2026-07-10" }),
    );
    expect(deps.resolveAssumptions).toHaveBeenCalledWith(
      expect.objectContaining({ macroPack: pack, analysisAsOf: "2026-07-10" }),
    );
  });

  it("leaves both capital-cost routes packless when no pack is supplied", async () => {
    // The default every existing caller gets. An absent pack must stay absent
    // rather than resolving to a house default, so nothing about adding this
    // input moves an existing run's discount rate.
    const deps = dependencies();
    const execute = createLegacyAnalysisRunExecutor(deps);

    await execute(input());

    expect(deps.buildCommandCenter).toHaveBeenCalledWith(
      expect.objectContaining({ macroPack: undefined, analysisAsOf: "2026-07-10" }),
    );
    expect(deps.resolveAssumptions).toHaveBeenCalledWith(
      expect.objectContaining({ macroPack: undefined }),
    );
  });

  it("executes an approved, family-bound sector sidecar as an immutable catalog model result", async () => {
    const execute = createLegacyAnalysisRunExecutor(dependencies());
    const governed = input();
    const evidence = { "retail.mature-store-cohort": ["source:stores"], "retail.central-costs-capex": ["source:capex"], "retail.net-debt": ["source:debt"] };
    const result = await execute({
      ...governed,
      sectorSidecar: {
        sidecarId: "issuer-1-retail-v1", issuerId: "issuer-1", caseType: "retail-unit-economics", schemaVersion: "retail-unit-economics-case-v1",
        reviewedAt: "2026-07-09T00:00:00.000Z", reviewerPrincipalId: "reviewer-1", status: "approved", evidence,
        caseInput: {
          caseType: "retail-unit-economics", issuerId: "issuer-1", asOf: "2026-03-31", companyType: "consumer", sharesOutstandingCr: 10, evidence,
          matureStoreCount: 100, annualRevenuePerStoreCr: 2, storeEbitdaMargin: 0.2, centralCostsCr: 10,
          maintenanceCapexPerStoreCr: 0.05, cashTaxRate: 0.25, costOfOperations: 0.11, terminalGrowth: 0.04, netDebtCr: 50,
        },
      },
    });
    expect(result.status).toBe("completed");
    expect(result.materialization.sectorCaseExecution).toMatchObject({ status: "computed", requestedModelId: "sector.retail.unit-economics-fcff" });
    expect(result.materialization.modelResults.some((model) => model.modelId === "sector.retail.unit-economics-fcff" && model.status === "computed")).toBe(true);
    expect(result.artifacts.some((artifact) => artifact.ref.kind === "evidence" && artifact.ref.schemaVersion === "retail-unit-economics-case-v1")).toBe(true);
  });

  it("persists governed advanced-model output as non-synthesis run evidence", async () => {
    const execute = createLegacyAnalysisRunExecutor(dependencies());
    const result = await execute({
      ...input(),
      advancedModels: [{
        request: { modelId: "advanced.esg-adjusted-ke", issuerId: "issuer-1", asOf: "2026-07-10", sidecarId: "esg-1", sidecarStatus: "approved", evidenceRefs: ["source:esg"], transformationRefs: ["transform:esg"], input: { baseKe: 0.12, bucket: "BBB" } },
        dossier: null,
      }],
    });
    expect(result.status).toBe("completed");
    expect(result.materialization.advancedModelExecutions[0]).toMatchObject({ result: { status: "computed", eligibleForProductionUse: false, eligibleForIntrinsicSynthesis: false } });
    expect(result.artifacts.some((artifact) => artifact.ref.schemaVersion === "2026-07-governed-advanced-model-execution-v5")).toBe(true);
  });

  it("replaces one exact synthesis vote for an approved real-options composition", async () => {
    const baseDeps = dependencies();
    const baseCommandCenter = commandCenter();
    const deps: LegacyAnalysisRunExecutorDependencies = { ...baseDeps, buildCommandCenter: vi.fn(() => staged({
      ...baseCommandCenter,
      cashFlowDcf: { enterpriseValue: 1_100, equityValue: 1_000, perShare: 100, baseFcf: 80, kw: 0.09, terminalGrowth: 0.04, windowPeriods: 2 },
      evidenceWeightedSynthesis: {
        contributions: [
          { modelKey: "cash-fcff-dcf", label: "Cash DCF", independenceGroup: "cash-statement", perShare: 100, baseReliability: 0.72, evidenceCoveragePenalty: 0, forecastSkillPenalty: 0, priceDerivedPenalty: 0, finalWeight: 0.72, includedInIntrinsicRange: true, reason: "fixture cash vote" },
          { modelKey: "relative-ev-ebitda", label: "Peer", independenceGroup: "peer-market", perShare: 90, baseReliability: 0.38, evidenceCoveragePenalty: 0, forecastSkillPenalty: 0, priceDerivedPenalty: 0, finalWeight: 0.38, includedInIntrinsicRange: true, reason: "fixture peer vote" },
        ],
        intrinsicRange: { lowPerShare: 90, midPerShare: 95, highPerShare: 100, rangeWideningPct: 0 },
        marketExpectationRange: { pricePerShare: 100, requiredGrowth: null, requiredRnoa: null, saturated: false },
        defensibility: { status: "confirmed", checklist: [
          { key: "assumption-evidence", label: "Evidence", passed: true, detail: "fixture" },
          { key: "forecast-holdout-skill", label: "Holdout", passed: true, detail: "fixture" },
          { key: "price-derived-isolation", label: "Isolation", passed: true, detail: "fixture" },
          { key: "paradigm-independence", label: "Independence", passed: true, detail: "fixture" },
          { key: "range-widening", label: "Range", passed: true, detail: "fixture" },
        ], summary: "fixture" },
      },
    } as unknown as ValuationCommandCenterOutput)) as unknown as LegacyAnalysisRunExecutorDependencies["buildCommandCenter"] };
    const compositionDossier = {
      modelId: "advanced.real-options-rd-pipeline" as const, issuerId: "issuer-1", sidecarId: "options-1", effectiveAsOf: "2026-07-09",
      baseModelId: "industrial.cash-statement-fcff-dcf", baseCaseId: "base", baseExcludesOptionality: true,
      synthesisTargetModelKey: "cash-fcff-dcf", synthesisTargetIndependenceGroup: "cash-statement" as const, substitutionMode: "replace-exact-base-vote-once" as const,
      advancedInputHash: `sha256:${"f".repeat(64)}` as const,
      excludedProjectIds: ["drug-1"], maximumAdjustmentToBaseRatio: 0.5,
      evidenceRefs: ["artifact:composition"], transformationRefs: ["transform:composition"],
    };
    const approval = evaluateRealOptionsCompositionApproval(`sha256:${"b".repeat(64)}`, compositionDossier, [
      { reviewerPrincipalId: "reviewer-1", decision: "approved", evidenceRef: "review:1", reviewedAt: "2026-07-09T01:00:00.000Z" },
      { reviewerPrincipalId: "reviewer-2", decision: "approved", evidenceRef: "review:2", reviewedAt: "2026-07-09T02:00:00.000Z" },
    ]);
    if (approval.status !== "approved") throw new Error("Expected approved fixture composition.");
    const result = await createLegacyAnalysisRunExecutor(deps)({
      ...input(),
      advancedModels: [{
        request: {
          modelId: "advanced.real-options-rd-pipeline", issuerId: "issuer-1", asOf: "2026-07-10", sidecarId: "options-1", sidecarStatus: "approved",
          evidenceRefs: ["artifact:options"], transformationRefs: ["transform:options"], outputBridge: { sourceMonetaryUnit: "INR_CRORE", sharesOutstandingCr: 10, valueRole: "incremental-equity-adjustment" },
          input: { riskFreeRate: 0.07, projects: [{ id: "drug-1", stage: "phase-3", underlyingValue: 100, developmentCost: 80, timeToDecisionYears: 2, probabilityOfSuccess: 0.5, volatility: 0.4 }] },
        },
        dossier: {
          modelId: "advanced.real-options-rd-pipeline", implementationIntegration: "wired", realIssuerGoldenCount: 1,
          factCoverageRatio: 1, guardCoverageRatio: 1, lineageCoverageRatio: 1,
          calibration: { status: "not-required", asOf: null, sampleSize: 0, metric: null },
          reviewerPrincipalIds: ["reviewer-1", "reviewer-2"], evidenceRefs: ["artifact:promotion"],
        },
        dossierHash: `sha256:${"c".repeat(64)}`,
        compositionPolicy: approval.policy,
      }],
    });
    expect(result.status).toBe("completed");
    expect(result.materialization.advancedModelExecutions[0]?.compositionCandidate?.status).toBe("eligible-candidate");
    expect(result.materialization.commandCenter?.evidenceWeightedSynthesis.compositionDiagnostics).toMatchObject({ appliedCount: 1, targetModelKeys: ["cash-fcff-dcf"], countingPolicy: "replace-exact-base-vote-once" });
    const cashVote = result.materialization.commandCenter?.evidenceWeightedSynthesis.contributions.find((item) => item.modelKey === "cash-fcff-dcf");
    expect(cashVote?.perShare).toBeGreaterThan(100);
    expect(cashVote?.substitution?.basePerShare).toBe(100);
    expect(result.materialization.modelResults.find((item) => item.modelId === "industrial.evidence-weighted-synthesis" && item.status === "computed")).toMatchObject({ diagnostics: { compositionAppliedCount: 1 } });
    expect(result.artifacts.some((artifact) => artifact.ref.kind === "synthesis" && artifact.ref.schemaVersion === "2026-07-evidence-weighted-synthesis-v2")).toBe(true);
    // The synthesis stage's own output is recorded before the composition
    // replaced its cash vote, and the published synthesis cites it.
    const before = result.artifacts.find((artifact) => artifact.ref.schemaVersion === "2026-10-synthesis-before-composition-v1")!;
    const beforeCashVote = (before.payload as { synthesis: { contributions: { modelKey: string; perShare: number | null; substitution?: unknown }[] } })
      .synthesis.contributions.find((item) => item.modelKey === "cash-fcff-dcf");
    expect(beforeCashVote?.perShare).toBe(100);
    expect(beforeCashVote?.substitution).toBeUndefined();
    const published = result.artifacts.find((artifact) => artifact.ref.kind === "synthesis")!;
    expect((published.payload as { composedFrom?: unknown }).composedFrom).toEqual(before.ref);
  });

  it("records no pre-composition synthesis when no composition applied", async () => {
    const result = await createLegacyAnalysisRunExecutor(dependencies())(input());
    expect(result.artifacts.some((artifact) => artifact.ref.schemaVersion === "2026-10-synthesis-before-composition-v1")).toBe(false);
    const published = result.artifacts.find((artifact) => artifact.ref.kind === "synthesis");
    expect(published && "composedFrom" in (published.payload as object)).toBe(false);
  });

  it("has stable analytical identity across volatile run instance metadata", async () => {
    const execute = createLegacyAnalysisRunExecutor(dependencies());
    const first = await execute(input());
    const second = await execute(input({
      runId: "run-2",
      createdAt: "2026-07-11T08:00:00.000Z",
      generatedAt: "2026-07-11T07:59:59.000Z",
    }));

    expect(first.run?.reproducibilityHash).toBe(second.run?.reproducibilityHash);
  });

  it("materializes a native canonical FactSet when explicit artifacts and mappings are supplied", async () => {
    const execute = createLegacyAnalysisRunExecutor(dependencies());
    const sourceId = `sha256:${"b".repeat(64)}` as const;
    const base = input();
    const result = await execute({
      ...base,
      canonicalFacts: {
        sourceArtifacts: [{
          artifactId: sourceId,
          fileName: "fixture.json",
          mediaType: "application/json",
          byteLength: 100,
          sourceMode: "json",
          acquiredAt: "2026-07-10T00:00:00.000Z",
          filingAsOf: "2026-03-31",
          issuerId: "issuer-1",
          scope: "consolidated",
          parserVersion: "fixture-v1",
          contentClass: "financial-statements",
        }],
        periodSources: {
          "2025-03-31": { kind: "reported", artifactId: sourceId, filingVersion: "original", scope: "consolidated", accountingStandard: "ind-as", durationStart: "2024-04-01" },
          "2026-03-31": { kind: "reported", artifactId: sourceId, filingVersion: "original", scope: "consolidated", accountingStandard: "ind-as", durationStart: "2025-04-01" },
        },
        conceptMappings: [{
          rawLabel: "revenue",
          conceptId: "revenue",
          statement: "IS",
          periodKind: "duration",
          normalizedUnit: "INR_CRORE",
          storedScale: "crore",
          currency: "INR",
        }],
      },
    });
    expect(result.status).toBe("completed");
    expect(result.materialization.factSet?.facts).toHaveLength(2);
    expect(result.run?.sourceArtifactIds).toContain(sourceId);
    expect(result.materialization.transformationDag?.rootFactIds).toHaveLength(2);
    expect(result.materialization.transformationDag?.nodes.some((node) => node.functionId === "processCompanyDataFull")).toBe(true);
    expect(result.materialization.transformationDag?.nodes.length).toBeGreaterThan(0);
    expect(result.materialization.modelResults.filter((model) => model.status === "computed").every((model) => model.transformationRefs.length === 1)).toBe(true);
    expect(result.artifacts.some((artifact) => artifact.ref.kind === "evidence" && artifact.ref.schemaVersion === "transformation-dag-v1")).toBe(true);
  });

  it("a transformation DAG that does not finalize fails the run, and its envelope says so", async () => {
    // The DAG is the run's last terminal step. Its failure was recorded after
    // the envelope had been stamped, so a failed run carried the green
    // confidence and achieved rungs of the run before it failed.
    const finalize = vi.spyOn(TransformationRecorder.prototype, "finalize").mockResolvedValueOnce({
      ok: false,
      errors: [{ code: "CYCLE", nodeId: "node-1", message: "synthetic cycle" }],
    });
    try {
      const sourceId = `sha256:${"b".repeat(64)}` as const;
      const result = await createLegacyAnalysisRunExecutor(dependencies())({
        ...input(),
        canonicalFacts: {
          sourceArtifacts: [{
            artifactId: sourceId,
            fileName: "fixture.json",
            mediaType: "application/json",
            byteLength: 100,
            sourceMode: "json",
            acquiredAt: "2026-07-10T00:00:00.000Z",
            filingAsOf: "2026-03-31",
            issuerId: "issuer-1",
            scope: "consolidated",
            parserVersion: "fixture-v1",
            contentClass: "financial-statements",
          }],
          periodSources: {
            "2025-03-31": { kind: "reported", artifactId: sourceId, filingVersion: "original", scope: "consolidated", accountingStandard: "ind-as", durationStart: "2024-04-01" },
            "2026-03-31": { kind: "reported", artifactId: sourceId, filingVersion: "original", scope: "consolidated", accountingStandard: "ind-as", durationStart: "2025-04-01" },
          },
          conceptMappings: [{
            rawLabel: "revenue",
            conceptId: "revenue",
            statement: "IS",
            periodKind: "duration",
            normalizedUnit: "INR_CRORE",
            storedScale: "crore",
            currency: "INR",
          }],
        },
      });

      expect(finalize).toHaveBeenCalledTimes(1);
      expect(result.status).toBe("failed");
      if (result.status !== "failed") throw new Error("Expected failed result");
      expect(result.errorCode).toBe("TRANSFORMATION_DAG_FAILED");
      const envelope = result.run!.trustEnvelope;
      expect(envelope.confidence.status).toBe("blocked");
      expect(envelope.confidence.tone).toBe("red");
      expect(envelope.confidence.headline).toContain("release-trust");
      expect(envelope.rigor.achievedLevels).not.toContain("production-ready");
      expect(envelope.rigor.checkpoints.find((checkpoint) => checkpoint.level === "production-ready")?.detail)
        .toContain("TRANSFORMATION_DAG_FAILED");
      expect(result.run!.gateResults.find((gate) => gate.gateId === "legacy-rigor-production-ready")?.status).toBe("failed");
    } finally {
      finalize.mockRestore();
    }
  });

  it("counts a terminal outcome once in the envelope's blocking count", async () => {
    // The stamp ran twice on every terminal run (after the valuation gate and
    // again after composition), so the window gate's one blocker read as two.
    const result = await createLegacyAnalysisRunExecutor(dependencies({ windowBlocked: true }))(input());
    expect(result.status).toBe("blocked");
    expect(result.run!.trustEnvelope.confidence.blockingCount).toBe(1);
  });

  it("feeds the pipeline its periods from the recast-line facts, and the gate and audit the parse", async () => {
    const deps = dependencies();
    const execute = createLegacyAnalysisRunExecutor(deps);
    const sourceId = `sha256:${"c".repeat(64)}` as const;
    const base = input();
    const parsed = [
      { company_id: "issuer-1", period_end: "2025-03-31", raw_metric_values: { "Total Assets__BalanceSheet": 900, "Total Assets": 900, "Unread Line__BalanceSheet": 3 } },
      { company_id: "issuer-1", period_end: "2026-03-31", raw_metric_values: { "Total Assets__BalanceSheet": 1_000, "Total Assets": 1_000, "Unread Line__BalanceSheet": 4 } },
    ];
    const ontology = (period: string) => ({
      rawLabel: "Total Assets__BalanceSheet",
      conceptId: "total-assets",
      statement: "BS" as const,
      periodKind: "instant" as const,
      normalizedUnit: "INR_CRORE" as const,
      storedScale: "crore" as const,
      currency: "INR",
      periodEnds: [period],
    });
    const mapping = (period: string) => ({
      rawLabel: "Total Assets__BalanceSheet",
      conceptId: "capitaline-line:Total Assets__BalanceSheet",
      statement: "BS" as const,
      periodKind: "instant" as const,
      normalizedUnit: "INR_CRORE" as const,
      storedScale: "crore" as const,
      currency: "INR",
      periodEnds: [period],
    });
    const result = await execute({
      ...base,
      rawData: parsed,
      canonicalFacts: {
        sourceArtifacts: [{
          artifactId: sourceId, fileName: "fixture.json", mediaType: "application/json", byteLength: 100, sourceMode: "json",
          acquiredAt: null, filingAsOf: null, issuerId: "issuer-1", scope: "consolidated", parserVersion: "fixture-v1", contentClass: "financial-statements",
        }],
        periodSources: {
          "2025-03-31": { kind: "reported", artifactId: sourceId, filingVersion: "original", scope: "consolidated", accountingStandard: "ind-as", durationStart: "2024-04-01" },
          "2026-03-31": { kind: "reported", artifactId: sourceId, filingVersion: "original", scope: "consolidated", accountingStandard: "ind-as", durationStart: "2025-04-01" },
        },
        conceptMappings: [mapping("2025-03-31"), mapping("2026-03-31"), ontology("2025-03-31"), ontology("2026-03-31")],
      },
    });
    const pipelineInput = vi.mocked(deps.processPipeline).mock.calls[0]![0];
    expect(pipelineInput.map((period) => period.raw_metric_values)).toEqual([
      { "Total Assets__BalanceSheet": 900, "Total Assets": 900 },
      { "Total Assets__BalanceSheet": 1_000, "Total Assets": 1_000 },
    ]);
    // The gate and the audit count every label, so they read the parse.
    expect(vi.mocked(deps.auditMappingCoverage).mock.calls[0]![0]).toEqual(parsed);
    expect(vi.mocked(deps.evaluateQualityGate).mock.calls.every(([periods]) => periods === vi.mocked(deps.evaluateQualityGate).mock.calls[0]![0])).toBe(true);
    expect(vi.mocked(deps.evaluateQualityGate).mock.calls[0]![0]).toEqual(parsed);
    // The recast's DAG node cites the line facts it read, not the ontology's beside them.
    const dag = result.materialization.transformationDag!;
    const lineFactIds = result.materialization.factSet!.facts
      .filter((fact) => fact.conceptId.startsWith("capitaline-line:"))
      .map((fact) => fact.factId);
    expect(dag.rootFactIds).toHaveLength(4);
    expect(lineFactIds).toHaveLength(2);
    expect([...dag.nodes.find((node) => node.functionId === "processCompanyDataFull")!.inputFactIds].sort()).toEqual([...lineFactIds].sort());
  });

  it("records the parser's diagnostics as fact-extraction evidence, the verdict the envelope reports", async () => {
    const deps = dependencies();
    const parserDiagnostics = {
      sourceMode: "json",
      warningCount: 2,
      errorCount: 0,
      checks: [{ id: "json-shape", label: "JSON shape", passed: false, detail: "Two rows had no period." }],
    };
    const result = await createLegacyAnalysisRunExecutor(deps)({ ...input(), parserDiagnostics });
    const artifact = result.artifacts.find((candidate) => candidate.ref.schemaVersion === "parser-fidelity-v1")!;
    const payload = artifact.payload as { parserDiagnostics: unknown; parserFidelity: { warningCount: number; checks: { id: string }[] } };
    expect(payload.parserDiagnostics).toEqual(parserDiagnostics);
    expect(payload.parserFidelity.warningCount).toBe(2);
    expect(payload.parserFidelity.checks.map((check) => check.id)).toContain("json-shape");
    const stage = result.run!.stageResults.find((candidate) => candidate.stageId === "fact-extraction")!;
    expect(stage.outputRefs).toContainEqual(artifact.ref);
    const traceParams = vi.mocked(deps.buildTraceability).mock.calls[0]![0] as { parserFidelity?: unknown };
    expect(traceParams.parserFidelity).toEqual(payload.parserFidelity);
  });

  it("feeds the pipeline the parse when the run has no canonical facts", async () => {
    const deps = dependencies();
    await createLegacyAnalysisRunExecutor(deps)(input());
    expect(vi.mocked(deps.processPipeline).mock.calls[0]![0]).toEqual(input().rawData);
  });

  it("feeds the pipeline its periods from the facts when its lines carry bare labels only, as a Screener or XBRL upload's do", async () => {
    const deps = dependencies();
    const parsed = [
      { company_id: "issuer-1", period_end: "2025-03-31", raw_metric_values: { "Total Assets": 900, "Revenue From Operations(Net)": 500, "Unread Line": 7 } },
      { company_id: "issuer-1", period_end: "2026-03-31", raw_metric_values: { "Total Assets": 1_000, "Revenue From Operations(Net)": 550, "Unread Line": 8 } },
    ];
    const canonicalFacts = await buildTextCanonicalFactBundle({
      rawData: parsed, sourceText: "<xbrl/>", sourceMode: "xbrl", fileName: "filing.xml",
      scope: "consolidated", contentClass: "financial-statements",
    });
    const result = await createLegacyAnalysisRunExecutor(deps)({ ...input(), rawData: parsed, canonicalFacts: canonicalFacts! });
    // The line no reader names is not a fact, so the recast does not see it.
    expect(vi.mocked(deps.processPipeline).mock.calls[0]![0].map((period) => period.raw_metric_values)).toEqual([
      { "Total Assets": 900, "Revenue From Operations(Net)": 500 },
      { "Total Assets": 1_000, "Revenue From Operations(Net)": 550 },
    ]);
    // The recast's DAG node cites the bare lines' facts, recorded as inferred.
    const lineFacts = result.materialization.factSet!.facts.filter((fact) => fact.conceptId.startsWith("capitaline-line:"));
    expect(lineFacts).toHaveLength(4);
    expect(lineFacts.every((fact) => fact.confidence === "inferred")).toBe(true);
    const recastNode = result.materialization.transformationDag!.nodes.find((node) => node.functionId === "processCompanyDataFull")!;
    expect([...recastNode.inputFactIds].sort()).toEqual(lineFacts.map((fact) => fact.factId).sort());
  });

  describe("a valuation-policy block", () => {
    // ITC FY25-shaped: the accounts reconcile, but the terminal period is
    // structurally compromised (demerger), so valuation is blocked.
    const policyBlocked = (onlyTerminalAnchor: boolean) => {
      const gate = {
        scopeAssessment: { blocked: false, reasons: [] },
        valuationBlocked: true,
        blockedOnlyByTerminalAnchor: onlyTerminalAnchor,
        blockingReasons: ["Terminal period structurally compromised."],
      } as unknown as QualityGateReport;
      const deps: LegacyAnalysisRunExecutorDependencies = {
        ...dependencies(),
        evaluateQualityGate: vi.fn(() => gate) as unknown as LegacyAnalysisRunExecutorDependencies["evaluateQualityGate"],
        deriveAnalysisStatus: vi.fn(() => ({ ...status(true), scopeBlocked: false, reasons: ["Terminal period structurally compromised."] })) as unknown as LegacyAnalysisRunExecutorDependencies["deriveAnalysisStatus"],
      };
      return createLegacyAnalysisRunExecutor(deps)(input());
    };
    const stage = (result: Awaited<ReturnType<typeof policyBlocked>>, id: string) =>
      result.run?.stageResults.find((s) => s.stageId === id)?.status;
    const rung = (result: Awaited<ReturnType<typeof policyBlocked>>, level: string) =>
      result.run?.trustEnvelope?.rigor.checkpoints.find((c) => c.level === level)?.achieved;

    it("blocks the valuation, not the accounts, when the terminal anchor is its only cause", async () => {
      const result = await policyBlocked(true);
      expect(result.status).toBe("blocked");
      expect(result.status === "blocked" && result.reasonCode).toBe("LEGACY_VALUATION_POLICY_BLOCKED");
      expect(stage(result, "model-execution")).toBe("blocked");
      expect(stage(result, "structural-reconciliation")).not.toBe("blocked");
      expect(rung(result, "structurally-reconciled")).toBe(true);
      expect(rung(result, "valuation-eligible")).toBe(false);
    });

    it("still blocks structural reconciliation when a mapping gap is among its causes", async () => {
      const result = await policyBlocked(false);
      expect(stage(result, "structural-reconciliation")).toBe("blocked");
      expect(rung(result, "structurally-reconciled")).toBe(false);
    });
  });

  it("fails closed on a domain scope blocker without invoking downstream engines", async () => {
    const deps = dependencies({ scopeBlocked: true });
    const result = await createLegacyAnalysisRunExecutor(deps)(input());

    expect(result.status).toBe("blocked");
    if (result.status !== "blocked") throw new Error("Expected blocked result");
    expect(result.reasonCode).toBe("LEGACY_SCOPE_BLOCKED");
    expect(result.run.status).toBe("blocked");
    expect(result.run.stageResults.find((stage) => stage.stageId === "family-classification")?.status).toBe("blocked");
    expect(result.run.stageResults.find((stage) => stage.stageId === "model-execution")?.status).toBe("not-started");
    expect(deps.processPipeline).not.toHaveBeenCalled();
    expect(deps.buildCommandCenter).not.toHaveBeenCalled();
    expect(deps.buildTraceability).toHaveBeenCalledTimes(1);
  });

  it("blocks the run on a config validation error, before any engine reads a period", async () => {
    // The mapping at `legacyExecutor.ts:355-361` promotes a config-level
    // "error" to a diagnostic "blocker", and `request-validation` is index 0 of
    // ANALYSIS_STAGE_ORDER, so the whole run is terminal before the pipeline is
    // touched. Nothing asserted that: this spec stubs `validateConfig` to `[]`,
    // so every other case here runs with a clean config.
    //
    // It matters because it sets the cost of a false positive in
    // `validateEngineConfig`. A check that fires on a value the reviewer never
    // set does not merely print a warning — it refuses the run. That is why the
    // terminal-growth check now only judges `terminal_growth_rate` when it is
    // actually set (see types/__tests__/validateEngineConfig.spec.ts).
    const deps = dependencies({
      configWarnings: [{
        field: "terminal_growth_rate",
        value: 0.05,
        severity: "error",
        message: "synthetic config error",
      }],
    });
    const result = await createLegacyAnalysisRunExecutor(deps)(input());

    expect(result.status).toBe("blocked");
    if (result.status !== "blocked") throw new Error("Expected blocked result");
    // The field name reaches the reason code, so a reviewer can tell which
    // config field stopped the run without reading the message.
    expect(result.reasonCode).toBe("CONFIG_TERMINAL_GROWTH_RATE_ERROR");
    expect(result.run.stageResults.find((stage) => stage.stageId === "request-validation")?.status).toBe("blocked");
    expect(deps.processPipeline).not.toHaveBeenCalled();
  });

  it("generates the forecast ahead of the command center, sources the base scenario's drivers, and hands the cases over", async () => {
    // A recast whose anchor carries a balance sheet and a share count: with
    // validated cases the run reaches the model stage, whose dual run reads
    // the anchor's share basis and valuation scalars.
    const priced = RECAST.map((period) => ({
      ...period,
      bs: { CSE: 100, NOA: 100, NFO: 0, MI: 0, separationScore: 100 },
      is: { CNI: 10, OI: 10 },
      cf: { DividendPaid: 0, d_t: 0 },
      shareCountInput: { endPeriodShares: 10, weightedAverageDilutedShares: 10 },
    })) as unknown as RecastPeriod[];
    const deps: LegacyAnalysisRunExecutorDependencies = {
      ...dependencies(),
      processPipeline: vi.fn(() => ({ ...pipeline(), periods: priced })) as unknown as LegacyAnalysisRunExecutorDependencies["processPipeline"],
      planForecastScenarios: vi.fn(() => PLANNED) as unknown as LegacyAnalysisRunExecutorDependencies["planForecastScenarios"],
      buildForecastCases: computedCases(),
      // Scenario governance reads the synthesis's defensibility once the run has cases.
      buildCommandCenter: vi.fn(() => staged({
        ...commandCenter(),
        evidenceWeightedSynthesis: { ...commandCenter().evidenceWeightedSynthesis, defensibility: { status: "guarded", checklist: [] } },
      } as unknown as ValuationCommandCenterOutput)) as unknown as LegacyAnalysisRunExecutorDependencies["buildCommandCenter"],
    };
    const result = await createLegacyAnalysisRunExecutor(deps)(input());
    if (result.status === "failed") throw new Error(`${result.errorCode}: ${result.message}`);
    expect(result.status).toBe("completed");
    const sourced = (id: string) => result.materialization.sourcedAssumptionSet?.assumptions.find((a) => a.assumptionId === id)?.value;
    expect(sourced("sales-growth-year-1")).toBe(0.02);
    expect(sourced("core-margin-year-1")).toBe(0.11);
    expect(sourced("asset-turnover-year-1")).toBe(2);
    expect(sourced("terminal-growth")).toBe(0.031);

    // Planned before the command center is built, from the resolved cost of capital.
    const planOrder = (deps.planForecastScenarios as unknown as ReturnType<typeof vi.fn>).mock.invocationCallOrder[0]!;
    const centerOrder = (deps.buildCommandCenter as unknown as ReturnType<typeof vi.fn>).mock.invocationCallOrder[0]!;
    expect(planOrder).toBeLessThan(centerOrder);

    // The cases built from those scenarios are the ones the command center values.
    const handed = (deps.buildCommandCenter as unknown as ReturnType<typeof vi.fn>).mock.calls[0]![0].forecastCases;
    expect(handed.map((generated: { key: string }) => generated.key)).toEqual(["stress", "base", "bull", "historical-panic"]);
    expect(handed[1].scenario).toBe(PLANNED[1]!.scenario);
    // Each case the command center values is the payload of a forecast-case
    // artifact recorded before it ran, and the run publishes those artifacts.
    const recorded = result.artifacts.filter((artifact) => artifact.ref.kind === "forecast-case");
    expect(recorded).toHaveLength(handed.length);
    handed.forEach((generated: { result: unknown }, index: number) => {
      expect(generated.result).toBe((recorded[index]!.payload as { forecastResult: unknown }).forecastResult);
      expect(Object.isFrozen(generated.result)).toBe(true);
    });
    expect(result.run?.forecastCaseRefs).toEqual(recorded.map((artifact) => artifact.ref));
    expect(result.materialization.scenarioOrdering?.status).toBe("passed");
    // The command center takes the cost of capital assumption resolution
    // resolved, rather than resolving its own a second time.
    const resolved = (deps.resolveAssumptions as unknown as ReturnType<typeof vi.fn>).mock.results[0]!.value.costOfCapital;
    expect((deps.buildCommandCenter as unknown as ReturnType<typeof vi.fn>).mock.calls[0]![0].costOfCapital).toBe(resolved);
  });

  it("stops at the forecast gate before any model values a case that does not validate", async () => {
    const deps: LegacyAnalysisRunExecutorDependencies = {
      ...dependencies(),
      planForecastScenarios: vi.fn(() => PLANNED) as unknown as LegacyAnalysisRunExecutorDependencies["planForecastScenarios"],
    };
    const result = await createLegacyAnalysisRunExecutor(deps)(input());
    expect(result.status).toBe("blocked");
    if (result.status !== "blocked") return;
    expect(result.reasonCode).toBe("FORECAST_STATE_VALIDATION_BLOCKED");
    expect(deps.buildCommandCenter).not.toHaveBeenCalled();
    expect(result.materialization.commandCenter).toBeNull();
    expect(result.materialization.modelResults).toEqual([]);
    expect(result.artifacts.some((artifact) => artifact.ref.kind === "model-result" || artifact.ref.kind === "synthesis")).toBe(false);
    // The cases are still recorded, as the run's evidence for the block.
    expect(result.artifacts.filter((artifact) => artifact.ref.kind === "forecast-case")).toHaveLength(PLANNED.length);
    const stages = Object.fromEntries(result.run.stageResults.map((stage) => [stage.stageId, stage.status]));
    expect(stages.forecast).toBe("blocked");
    expect(stages["model-execution"]).toBe("not-started");
  });

  it("stops at the forecast gate before any model values cases out of order", async () => {
    const deps: LegacyAnalysisRunExecutorDependencies = {
      ...dependencies(),
      planForecastScenarios: vi.fn(() => PLANNED) as unknown as LegacyAnalysisRunExecutorDependencies["planForecastScenarios"],
      // Bull below base on every line.
      buildForecastCases: computedCases({ bull: 50 }),
    };
    const result = await createLegacyAnalysisRunExecutor(deps)(input());
    expect(result.status).toBe("blocked");
    if (result.status !== "blocked") return;
    expect(result.reasonCode).toBe("FORECAST_SCENARIO_ORDERING_BLOCKED");
    expect(deps.buildCommandCenter).not.toHaveBeenCalled();
    expect(result.materialization.commandCenter).toBeNull();
    expect(result.materialization.scenarioOrdering?.status).toBe("failed");
    expect(result.artifacts.some((artifact) => artifact.ref.kind === "model-result" || artifact.ref.kind === "synthesis")).toBe(false);
  });

  it("lets the run proceed on a config validation warning", async () => {
    // Positive control for the test above: same plumbing, "warning" instead of
    // "error". The mapping sends this to a non-blocking diagnostic, so a
    // questionable-but-usable config must still produce a completed run —
    // otherwise the severity distinction in `validateEngineConfig` would be
    // decorative.
    const deps = dependencies({
      configWarnings: [{
        field: "terminal_growth_rate",
        value: 0.11,
        severity: "warning",
        message: "synthetic config warning",
      }],
    });
    const result = await createLegacyAnalysisRunExecutor(deps)(input());

    expect(result.status).toBe("completed");
    expect(deps.processPipeline).toHaveBeenCalledTimes(1);
    expect(result.diagnostics.some((d) => d.code === "CONFIG_TERMINAL_GROWTH_RATE_WARNING")).toBe(true);
  });

  it("captures an unexpected pipeline failure in a finalized failed run", async () => {
    const deps = dependencies({ processError: new Error("synthetic recast failure") });
    const result = await createLegacyAnalysisRunExecutor(deps)(input());

    expect(result.status).toBe("failed");
    if (result.status !== "failed") throw new Error("Expected failed result");
    expect(result.errorCode).toBe("LEGACY_PIPELINE_FAILED");
    expect(result.run?.status).toBe("failed");
    expect(result.run?.stageResults.find((stage) => stage.stageId === "recast")?.status).toBe("failed");
    expect(deps.processPipeline).toHaveBeenCalledTimes(1);
    expect(deps.buildCommandCenter).not.toHaveBeenCalled();
  });

  it("demotes a green structural envelope when a later native window gate blocks", async () => {
    const result = await createLegacyAnalysisRunExecutor(dependencies({ windowBlocked: true }))(input());

    expect(result.status).toBe("blocked");
    if (result.status !== "blocked") throw new Error("Expected blocked result");
    expect(result.reasonCode).toBe("UNIFIED_ANALYSIS_WINDOW_BLOCKED");
    expect(result.run.trustEnvelope.confidence.status).toBe("blocked");
    expect(result.run.trustEnvelope.confidence.tone).toBe("red");
    expect(result.run.trustEnvelope.rigor.achievedLevels).toEqual([
      "syntactically-valid",
      "structurally-reconciled",
      "economically-plausible",
    ]);
    expect(result.run.trustEnvelope.rigor.pendingLevels).toEqual([
      "valuation-eligible",
      "production-ready",
    ]);
    expect(result.run.trustEnvelope.rigor.checkpoints.find((checkpoint) => checkpoint.level === "valuation-eligible")?.detail)
      .toContain("UNIFIED_ANALYSIS_WINDOW_BLOCKED");
  });
});

describe("financial-institution valuation inputs", () => {
  const pack = {
    asOf: "2026-07-01",
    riskFreeRate: { value: 0.0685, asOf: "2026-07-01", source: "RBI 10Y G-Sec close" },
    equityRiskPremium: { value: 0.0708, asOf: "2026-01-05", source: "Damodaran India ERP" },
    longRunNominalGrowth: null,
  };

  it("forwards the run's packs to the pipeline against its own asOf", async () => {
    // The pipeline resolves the financial-institution valuation's ke from what
    // it is handed; dated by the run, not the clock, like the other two routes.
    const deps = dependencies();
    await createLegacyAnalysisRunExecutor(deps)({ ...input(), macroPack: pack });
    expect(deps.processPipeline).toHaveBeenCalledWith(
      RAW,
      expect.anything(),
      null,
      expect.objectContaining({ macroPack: pack, analysisAsOf: "2026-07-10" }),
    );
  });

  const computed = (intrinsicValue: number) => ({ status: "computed", intrinsicValue, premiumOverMarket: null, reason: "fixture", diagnostics: {} });
  const fiDeps = (): LegacyAnalysisRunExecutorDependencies => ({
    ...dependencies(),
    processPipeline: vi.fn(() => ({
      periods: [],
      analysisFamily: "financial-institution",
      pipelineStrategyId: "bank-v1",
      bankResult: {
        subtype: "bank",
        bankMetrics: ["2023-03-31", "2024-03-31", "2025-03-31"].map((period_end) => ({ period_end, totalEquity: 500_000, pat: 70_000, roe: 0.15 })),
        // HDFC Bank-shaped: three models, one algebra.
        valuation: { justifiedPB: computed(668_446), equityResidualIncome: computed(540_456), sustainableDDM: computed(575_549) },
      },
    })) as unknown as LegacyAnalysisRunExecutorDependencies["processPipeline"],
  });

  it("runs a financial institution past the industrial-only steps and lists its catalog models", async () => {
    const deps = fiDeps();
    const result = await createLegacyAnalysisRunExecutor(deps)(input());
    // No recast: the unified window and the command center are industrial.
    expect(deps.selectAnalysisWindow).not.toHaveBeenCalled();
    expect(deps.buildCommandCenter).not.toHaveBeenCalled();
    expect(result.status === "blocked" && result.reasonCode).not.toBe("LEGACY_COMMAND_CENTER_UNSUPPORTED_FAMILY");
    const pb = result.materialization?.modelResults.find((m) => m.modelId === "fi.bank.justified-pb-gordon");
    expect(pb?.status === "computed" && pb.equityValue).toBe(668_446);
  });

  it("grades a financial institution's cost of equity, so its production-ready rests on a graded rate", async () => {
    // No command center: the provenance must come from the bank valuation's own
    // resolution, or the envelope's gate sees "absent" and never fires.
    const deps = fiDeps();
    const base = vi.mocked(deps.processPipeline).getMockImplementation()!;
    vi.mocked(deps.processPipeline).mockImplementation((...args) => {
      const result = base(...args) as unknown as { bankResult: { valuation: Record<string, unknown> } };
      result.bankResult.valuation.costOfCapital = resolveCostOfCapitalFromConfig({ config: DEFAULT_CONFIG });
      return result as never;
    });
    await createLegacyAnalysisRunExecutor(deps)(input());
    const provenance = vi.mocked(deps.buildTraceability).mock.calls[0]![0].assumptionProvenance;
    expect(provenance).not.toBeNull();
    // Packless here, so the CAPM terms are undated priors and the gate would fire.
    expect(provenance!.priorTierKeys).toEqual(expect.arrayContaining(["risk-free-rate", "equity-risk-premium"]));
  });

  it("decides a financial institution's status from its own valuation evidence", async () => {
    const deps = fiDeps();
    await createLegacyAnalysisRunExecutor(deps)(input());
    const readiness = vi.mocked(deps.deriveAnalysisStatus).mock.calls[0]![1];
    // A bank's three models are one lens: not valuation-eligible.
    expect(readiness?.status).toBe("guarded");
    expect(readiness?.reasons[0]).toMatch(/^One independent lens, book residual income/);
  });
});
