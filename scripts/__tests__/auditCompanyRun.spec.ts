/**
 * @vitest-environment node
 *
 * No DOM needed — this suite runs the engine pipeline + valuation against
 * real Capitaline ZIPs. Using "node" instead of the default "jsdom" saves
 * ~200MB per worker and avoids OOM when multiple company audits run in one
 * fork.
 */

import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it, afterEach } from "vitest";
import type { BankValuationBundle } from "../../src/engine/bankValuation";
import type { ValuationCommandCenterOutput } from "../../src/engine/valuationCommandCenter";
import type { SegmentData } from "../../src/engine/segmentParser";
import type { RawPeriodData } from "../../src/engine/types";
import {
  auditCompanyRun,
  computedBankModelNames,
  computedIndustrialModelNames,
  measureParseCoverage,
  measureSegmentCoverage,
  type AuditRegistryEntry,
} from "../lib/auditCompanyRun";

const projectRoot = process.cwd();
const registry = JSON.parse(
  readFileSync(join(projectRoot, "public", "data", "companies", "registry.json"), "utf8"),
) as AuditRegistryEntry[];

function byTicker(ticker: string): AuditRegistryEntry {
  const company = registry.find((entry) => entry.ticker === ticker);
  if (!company) throw new Error(`Missing registry entry for ${ticker}`);
  return company;
}

/**
 * No cross-test caching. Each test creates its own auditCompanyRun and lets
 * GC reclaim the heavy pipeline + valuation objects after the test. The
 * previous Map-based cache caused V8 OOM when all 6 tests accumulated
 * parsed data for 6+ companies in a single worker.
 *
 * Every audit test carries a 240s budget. Each one parses a real multi-MB
 * Capitaline ZIP, runs the full pipeline + valuation, and makes a live Yahoo
 * Finance call (auditCompanyRun.ts fetches query1.finance.yahoo.com), so the
 * cost is CPU plus network latency. The whole file takes ~191s in isolation;
 * under the three-way fork contention of `npm run test:sharded` the old 120s
 * budget timed out on HDFCBANK. There is no global testTimeout, so these
 * inline values are the only budget.
 */
describe.sequential("auditCompanyRun", () => {
 // Collects garbage between audits only when the worker was started with
 // --expose-gc. vitest.config.ts does not pass it, and the file passes on the
 // default heap without it.
 afterEach(() => {
 if (typeof globalThis.gc === "function") globalThis.gc();
 });

 function runAudit(ticker: string): ReturnType<typeof auditCompanyRun> {
 return auditCompanyRun(byTicker(ticker), { projectRoot: resolve(projectRoot) });
 }

  it("counts only finite computed intrinsic results in model ledgers", () => {
    const bankValuation = {
      justifiedPB: { status: "computed", intrinsicValue: 100 },
      equityResidualIncome: { status: "computed", intrinsicValue: Number.NaN },
      sustainableDDM: { status: "skipped", intrinsicValue: 80 },
    } as unknown as BankValuationBundle;
    expect(computedBankModelNames(bankValuation)).toEqual(["PB"]);

    const industrialValuation = {
      scenarios: [{ intrinsicPerShare: 120 }],
      sotp: { totalEnterpriseValue: 500 },
      epv: { epvPerShare: 90 },
      cashFlowDcf: { perShare: 110, equityValue: 1_100 },
      evEbitda: { equityFromMedian: 1_050, evEbitdaCompany: 20 },
      reverseDcf: { impliedOwnerEarningsGrowth: 0.25 },
      evidenceWeightedSynthesis: { contributions: [{ includedInIntrinsicRange: true }] },
    } as unknown as ValuationCommandCenterOutput;
    expect(computedIndustrialModelNames(industrialValuation)).toEqual([
      "VCC",
      "SOTP",
      "EPV",
      "CASH_DCF",
      "EV/EBITDA",
    ]);

    const diagnosticsOnly = {
      scenarios: [{ intrinsicPerShare: null }],
      sotp: null,
      epv: null,
      cashFlowDcf: null,
      evEbitda: { equityFromMedian: null, evEbitdaCompany: 20 },
      reverseDcf: { impliedOwnerEarningsGrowth: 0.25 },
      evidenceWeightedSynthesis: { contributions: [{ includedInIntrinsicRange: true }] },
    } as unknown as ValuationCommandCenterOutput;
    expect(computedIndustrialModelNames(diagnosticsOnly)).toEqual([]);
  });

  it("routes HDFC Bank through a financial-institution audit result with explicit metadata", async () => {
    const result = await runAudit("HDFCBANK");

    expect(result.companyType).toBe("bank");
    expect(result.analysisFamily).toBe("financial-institution");
    expect(result.pipelineStrategyId).toBe("bank-v1");
    expect(result.modelApplicability.industrialCommandCenter.status).toBe("skipped");
    expect(result.modelApplicability.financialInstitutionValuation.status).not.toBe("skipped");
    expect(result.statusClass).not.toBe("calc-error");
    expect(result.error ?? "").not.toContain("shareCountInput");
    expect(result.flags.join(",")).not.toContain("shareCountInput");
    // The bank route builds no command center, but its valuation does resolve a
    // ke, and that rate is now graded: reporting nothing (`absent`) let the
    // provenance gate stay silent on a financial's production-ready. The harness
    // resolves it against the pinned packs dated at their vintage, as the app
    // resolves it against them on its run date: sourced observations beside the
    // long-run growth ceiling, which is a stated prior by design.
    expect(result.rigor.assumptionProvenanceStatus).toBe("mixed");
  }, 240_000);

  it("exposes computed industrial valuation lenses instead of collapsing them to one VCC bucket", async () => {
    const result = await runAudit("ASIANPAINT");

    expect(result.companyType).toBe("consumer");
    expect(result.analysisFamily).toBe("industrial");
    expect(result.statusClass).not.toBe("calc-error");
    expect(result.valuation.sotpTotal).not.toBeNull();
    expect(result.valuation.epvPerShare).not.toBeNull();
    expect(result.models).toEqual(expect.arrayContaining(["VCC", "SOTP", "EPV", "CASH_DCF"]));
    expect(result.models.length).toBeGreaterThan(1);
  }, 240_000);

  it("attaches a hashed source artifact manifest to audit rows", async () => {
    const result = await runAudit("ASIANPAINT");

    expect(result.sourceEvidence.artifactCount).toBeGreaterThan(0);
    expect(result.sourceEvidence.hashedArtifactCount).toBe(result.sourceEvidence.artifactCount);
    const zipArtifact = result.sourceEvidence.artifacts.find((artifact) => artifact.artifactId === "Asian Paints.zip");
    expect(zipArtifact?.provider).toBe("capitaline");
    expect(zipArtifact?.sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(zipArtifact?.sourceUnavailable).toBe(false);
    expect(result.sourceEvidence.lineageRef?.hasLineage).toBe(true);
    expect(result.sourceEvidence.lineageRef?.conceptCount).toBeGreaterThan(0);
    expect(result.sourceEvidence.lineageRef?.periodCount).toBeGreaterThan(0);
    expect(result.sourceEvidence.lineageRef?.checksum).toMatch(/^[a-f0-9]{8,64}$/);
    expect(result.marketEvidence.status).toBe("fresh");
    expect(result.marketEvidence.reason).toMatch(/Fetched.*market input.*from Yahoo Finance/);
    expect(result.marketEvidence.inputs.length).toBeGreaterThan(0);
    const checkpointPass = result.productionReady.checkpoints.every((checkpoint) =>
      checkpoint.status === "pass" || checkpoint.status === "expected-skip",
    );
    expect(result.productionReady.status).toBe(checkpointPass ? "pass" : "blocked");
    expect(result.productionReady.checkpoints.map((checkpoint) => checkpoint.id)).toEqual(expect.arrayContaining([
      "source-lineage",
      "market-freshness",
      "valuation-readiness",
      "reviewer-pack",
    ]));
    expect(result.productionReady.checkpoints.every((checkpoint) => checkpoint.reason.length > 0)).toBe(true);
  }, 240_000);

  it("carries valuation readiness and triangulation evidence into audit rows", async () => {
    const result = await runAudit("ASIANPAINT");

    expect(result.valuationEvidence.readinessStatus).not.toBe("unknown");
    expect(result.valuationEvidence.readinessStatus).toMatch(/^(production-ready|warning|guarded)$/);
    expect(result.valuationEvidence.triangulationMethods.map((method) => method.key)).toEqual(
      expect.arrayContaining(["accrual-riv", "cash-fcff-dcf"]),
    );
    expect(result.valuationEvidence.independentLensGroups).toEqual(
      expect.arrayContaining(["accrual-history", "cash-statement"]),
    );
    expect(result.valuationEvidence.defensibilityStatus).toMatch(/^(confirmed|guarded|blocked)$/);
    // The industrial route resolves a capital cost, so the harness must say
    // whether the rate it graded this row against was observed or guessed. It
    // used to build the command center, read `valuationTriangulation` off it, and
    // drop the provenance from the same object — which left the gate unreachable
    // here, because `absent` does not fire it. A `null` fails this: that is the
    // unwired state, and it is what the bank-route control above pins as the only
    // legitimate reason to report nothing.
    expect(result.rigor.assumptionProvenanceStatus).not.toBeNull();
    expect(result.rigor.assumptionProvenanceStatus).toMatch(/^(defensible|mixed|prior-dependent)$/);
  }, 240_000);

  it("classes a production-ready row by the checkpoints it ships with", async () => {
    // The outcome was derived before the run's market and source evidence were
    // attached, so the two checkpoints that read them always failed there:
    // every production-ready row came out VALUATION_ELIGIBLE_GUARDED while the
    // checkpoint list on the same row passed (12 of 33 in the 2026-11-15
    // scorecard, beside "PRODUCTION_READY: 0"). Whatever the market fetch
    // returns, the outcome must agree with the list.
    const result = await runAudit("ASIANPAINT");

    expect(result.rigor.currentLevel).toBe("production-ready");
    expect(result.flags).toEqual([]);
    expect(result.outcome).toBe(result.productionReady.status === "pass" ? "PRODUCTION_READY" : "VALUATION_ELIGIBLE_GUARDED");
  }, 240_000);

  // The harness runs the app's own run (loadCompanyRun → the executor), so CI
  // certifies the rung the app shows. These three were split while it
  // reimplemented the run: each pins the step it had missed.
  it("reconciles the run's analysis window, not the whole history (TCS)", async () => {
    // TCS's FY2012 has no ratios, so the window excludes it, and its operating
    // cost bridge (3.6%) failed the harness's whole-history reconciliation.
    const result = await runAudit("TCS");
    expect(result.rigor.reconciliationStatus).toBe("confirmed");
    expect(result.rigor.currentLevel).toBe("production-ready");
  }, 240_000);

  it("analyses the standalone accounts when the consolidated history is too short (Nestlé)", async () => {
    // Two consolidated years (FY24-25) beside a standalone history from 2011.
    const result = await runAudit("NESTLEIND");
    expect(result.periods).toBeGreaterThan(2);
    expect(result.rigor.currentLevel).toBe("valuation-eligible");
  }, 240_000);

  it("reports a run blocked before its valuation at the app's rung, as a policy warning (Paytm)", async () => {
    const result = await runAudit("PAYTM");
    expect(result.rigor.currentLevel).toBe("structurally-reconciled");
    expect(result.flags).toEqual(["POLICY:VALUATION_BLOCKED"]);
    expect(result.statusClass).toBe("policy-warning");
    expect(result.modelApplicability.industrialCommandCenter.status).toBe("skipped");
  }, 240_000);

  it("values Airtel once its FY25 deferred-tax credit is unusual tax, capped by the telecom gate", async () => {
    // Filed at 2.4% against 32.5%: taxed at the normal rate, the credit is UOI
    // and the terminal year is clean. The export still lacks spectrum and
    // network-opex lines, so the telecom gate holds it below valuation-eligible.
    const result = await runAudit("BHARTIARTL");
    expect(result.rigor.currentLevel).toBe("economically-plausible");
    expect(result.flags).toEqual([]);
    expect(result.statusClass).toBe("economically-plausible-capped");
    expect(result.base).toBeGreaterThan(0);
    // No subscriber/ARPU evidence: the telecom case is recorded as blocked, not dropped.
    expect(result.sectorNativeResults).toEqual([
      expect.objectContaining({ caseType: "telecom-network", status: "blocked", eligibilityStatus: "insufficient-evidence" }),
    ]);
  }, 240_000);

  it("runs a sector case on the basis the run valued and records it without demoting the row (M&M)", async () => {
    // M&M's filed recast carries Mahindra Finance's borrowings (NFO ₹82,062 Cr);
    // the valued basis carves the arm out and is net cash, plus the arm's stake.
    // So the mid-cycle equity exceeds its enterprise value only on the basis.
    // The case used to add a SEADE_SECTOR_COMPUTED flag, and any flag makes a
    // row a policy warning: M&M sat at POLICY_WARNING on a production-ready run.
    const result = await runAudit("M&M");
    const sector = result.sectorNativeResults?.[0];
    expect(sector?.caseType).toBe("cyclical-mid-cycle");
    expect(sector?.status).toBe("computed");
    expect(sector!.equityValueCr!).toBeGreaterThan(sector!.enterpriseValueCr!);
    expect(result.flags.filter((flag) => flag.startsWith("SEADE"))).toEqual([]);
    expect(result.outcome).not.toBe("POLICY_WARNING");
  }, 240_000);

  it("values a conglomerate's sector case by the run's own filed-segment SOTP (L&T)", async () => {
    // L&T files six business segments. The case takes the value the run gave
    // each, and bridges the consolidated NFO, minority claim and carved stake
    // once after the discount; that it equals the run's SOTP per share is
    // pinned in seadeConglomerate.spec.ts.
    const result = await runAudit("LT");
    const sector = result.sectorNativeResults?.[0];
    expect(sector?.caseType).toBe("conglomerate-sotp");
    expect(sector?.status).toBe("computed");
    expect(sector?.eligibilityStatus).toBe("eligible");
    expect(sector?.evidenceRefs.filter((ref) => ref.startsWith("segment-finance:FY"))).toHaveLength(6);
    expect(sector?.evidenceRefs.filter((ref) => ref.startsWith("seade:derived:holdco-bridge:"))).toHaveLength(1);
    expect(sector!.perShareInr!).toBeGreaterThan(0);
    expect(result.flags).toEqual([]);
  }, 240_000);

  it("does not let valuation readiness skip a blocked rigor gate", async () => {
  // Grasim. (Asian Paints, UltraTech, Hindustan Unilever and Reliance held this
  // case in turn; each cleared once a defect upstream was fixed: the forecast's
  // turnover, the paradigm gate's consequence, cash counted twice, and a
  // "From Current Investments" line read as a currency row, which failed
  // Reliance's parser fidelity.)
  const result = await runAudit("GRASIM");

  // The accounts reconcile (confirmed) and readiness is at its best: the
  // terminal period is clean, so readiness alone would value it. The ladder
  // still stops below valuation-eligible on a gate readiness does not touch: RE
  // and ReOI on the same forecast disagree beyond 25%. That is the case this
  // test exists for.
  expect(result.rigor.reconciliationStatus).toBe("confirmed");
  expect(result.valuationEvidence.readinessStatus).toBe("production-ready");
  expect(result.rigor.currentLevel).toBe("economically-plausible");
  }, 240_000);

  it("carries financial-institution valuation readiness evidence and bank-shape triangulation when bank gates clear", async () => {
  const result = await runAudit("HDFCBANK");

  expect(result.analysisFamily).toBe("financial-institution");
  expect(result.pipelineStrategyId).toBe("bank-v1");
  // Readiness comes from the evidence the valuation rests on, the rule the app's
  // run applies (resolveFinancialValuationReadiness). HDFC Bank's justified P/B,
  // residual income and DDM are one algebra, one lens; its book at Nifty Private
  // Bank's sourced P/B is a second, 71% apart on the FY2025 anchor: guarded.
  expect(result.valuationEvidence.readinessStatus).toBe("guarded");
  // Null, not "confirmed": defensibility is a property of the evidence-weighted
  // synthesis and the FI path runs no synthesis, so there is nothing to confirm.
  expect(result.valuationEvidence.defensibilityStatus).toBeNull();
  expect(result.valuationEvidence.triangulationMethods.map((method) => method.key)).toEqual(
  expect.arrayContaining(["bank-pb", "bank-eri", "bank-ddm"]),
  );
  // Registry vocabulary, and PB + ERI + DDM collapse into ONE group: justified
  // P/B under Gordon growth is the closed form of equity residual income, and
  // the DDM at its steady-state payout is justified P/B on latest earnings, so
  // a bank's three lenses are one piece of algebra, not three confirmations.
  // The sector index P/B (sectorMultiples.ts) is the one independent of it.
  expect(result.valuationEvidence.independentLensGroups).toEqual(["fi-book-residual-income", "fi-sector-market-multiple"]);
  expect(result.valuationEvidence.independentLensGroups).not.toContain("book-value");
  // The readiness status above counts only history depth, so it cannot carry
  // the ladder: the financial-institution valuation has no synthesis and no
  // cost-of-capital provenance, and analysisTraceability caps the family at
  // economically-plausible. (Until economic sanity ran on bank metrics, every
  // financial was held one rung lower, at "No recast periods available".)
  expect(result.rigor.currentLevel).toBe("economically-plausible");
  expect(result.outcome).toBe("ECONOMICALLY_PLAUSIBLE_CAPPED");
  }, 240_000);

  it("does not fabricate sector-native models or evidence from routing strategy ids", async () => {
    const cases = [
      { ticker: "BHARTIARTL", strategy: "telecom-v1", model: "TELECOM_NATIVE" },
      { ticker: "NTPC", strategy: "utility-v1", model: "UTILITY_RAB" },
      { ticker: "TATASTEEL", strategy: "cyclical-v1", model: "CYCLICAL_MID_CYCLE" },
      { ticker: "PAYTM", strategy: "loss-maker-v1", model: "LOSS_MAKER_RUNWAY" },
    ];

    for (const item of cases) {
      const result = await runAudit(item.ticker);
      expect(result.pipelineStrategyId).toBe(item.strategy);
      expect(result.models).not.toContain(item.model);
      expect(result.valuationEvidence.independentLensGroups).not.toContain("sector-native");
      expect(result.valuationEvidence.triangulationMethods.map((method) => method.key)).not.toContain(item.strategy.replace("-v1", ""));
    }
  }, 240_000);
});

/**
 * Separate describe so these stay out of the sequential real-ZIP block above —
 * they are pure arithmetic and cost nothing.
 */
describe("measureParseCoverage", () => {
  function period(values: Record<string, number | null>): RawPeriodData {
    return { company_id: "X", period_end: "2025-03-31", raw_metric_values: values };
  }

  it("unions keys across periods but counts values per period", () => {
    // "Sales" in both years, "OneOff" in only the second. Two distinct keys,
    // three values — the two dimensions have to move independently or a lost
    // column hides behind an intact key set.
    const coverage = measureParseCoverage([
      period({ Sales: 100 }),
      period({ Sales: 110, OneOff: 5 }),
    ]);
    expect(coverage.metricKeyCount).toBe(2);
    expect(coverage.nonNullValueCount).toBe(3);
  });

  it("counts a key that is present but null, without counting its value", () => {
    // This is the shape of a blanked column: Capitaline still emits the row
    // label, so the key survives while the number does not. Counting the null
    // as a value would make the drop invisible.
    const coverage = measureParseCoverage([period({ Sales: null, PAT: 42 })]);
    expect(coverage.metricKeyCount).toBe(2);
    expect(coverage.nonNullValueCount).toBe(1);
  });

  it("excludes non-finite numbers from the value count", () => {
    const coverage = measureParseCoverage([
      period({ A: Number.NaN, B: Number.POSITIVE_INFINITY, C: 0 }),
    ]);
    expect(coverage.metricKeyCount).toBe(3);
    // 0 is a real observation and counts; NaN and Infinity do not.
    expect(coverage.nonNullValueCount).toBe(1);
  });

  it("reports zeros for an empty parse rather than throwing", () => {
    expect(measureParseCoverage([])).toEqual({ metricKeyCount: 0, nonNullValueCount: 0 });
  });
});

describe("measureSegmentCoverage", () => {
  function slot(segments: string[], type: SegmentData["segmentationType"] = "business"): SegmentData {
    return {
      segmentationType: type,
      segments,
      years: ["FY2025"],
      data: {},
      unallocated: {},
      totals: {},
    };
  }

  it("counts segments in each populated slot", () => {
    const coverage = measureSegmentCoverage({
      business: slot(["Paints", "Home Improvement", "International"]),
      geographic: slot(["India", "Overseas"], "geographic"),
      // The slot is named `mixed` but its segmentationType is "total" — that is
      // how the parser labels SegmentFinance_ (2).xls.
      mixed: slot(["Total", "Unallocated"], "total"),
    });
    expect(coverage).toEqual({ business: 3, geographic: 2, mixed: 2 });
  });

  it("distinguishes an absent file (null) from one that parsed to zero segments (0)", () => {
    // This is the whole reason the gate asserts equality rather than presence.
    // Bajaj Finance ships no segment files at all, so null is its correct
    // steady state; a slot that appears and yields nothing is a real failure.
    const coverage = measureSegmentCoverage({
      business: slot([]),
      geographic: null,
      mixed: null,
    });
    expect(coverage.business).toBe(0);
    expect(coverage.geographic).toBeNull();
    expect(coverage.mixed).toBeNull();
  });

  it("returns all nulls when the parser produced no segment channel at all", () => {
    expect(measureSegmentCoverage(null)).toEqual({
      business: null,
      geographic: null,
      mixed: null,
    });
  });
});
