/**
 * SEADE Milestone A — deterministic, additive, fail-closed, on real data.
 *
 * @vitest-environment node
 *
 * Verifies:
 *  1. Utility derivation produces a ready case input for NTPC and POWERGRID
 *     (rate base, CWIP, regulatory deferrals are observable in their exports).
 *  2. The derived utility input passes executeCatalogSectorCase guards and
 *     produces a finite, positive per-share value.
 *  3. Derivation is deterministic: same input → same output.
 *  4. Telecom derivation fails closed (insufficient-evidence) on BHARTIARTL
 *     because subscriber/ARPU data is not present in standard financials.
 *  5. Provenance is populated for every derived input.
 *  6. The onboarding row is marked ready when derivation succeeds.
 */
import { describe, it, expect, beforeAll, afterEach } from "vitest";
import { readFileSync, existsSync } from "fs";
import { resolve } from "path";
import { parseCapitalineZip } from "../capitalineParser";
import { processCompanyDataFull } from "../pipeline";
import { DEFAULT_CONFIG, type RecastPeriod, type EngineConfig } from "../types";
import { resolveShareBasis } from "../shareCountTools";
import { deriveSectorCase } from "../seade/index";
import { executeCatalogSectorCase } from "../sectorCases/index";
import { CURRENT_SECTOR_CASE_REGISTRY } from "../sectorCases/registry";
import type { CompanyType } from "../types";

const COMPANIES_DIR = resolve(__dirname, "../../../public/data/companies");

interface Fixture {
  periods: RecastPeriod[];
  config: EngineConfig;
  shares: number | null;
}

async function loadCompany(folder: string, type: Exclude<CompanyType, "auto">): Promise<Fixture | null> {
  const zipPath = resolve(COMPANIES_DIR, folder, `${folder}.zip`);
  if (!existsSync(zipPath)) return null;
  const buf = readFileSync(zipPath);
  const parsed = await parseCapitalineZip(
    new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength),
    { companyId: folder, filename: `${folder}.zip` },
  );
  // The ticker the app's run carries (configForCompany): the recast reads a
  // lending arm's loan book as operating only under its parent's ticker (M&M).
  const registry: { folder: string; ticker: string }[] = JSON.parse(readFileSync(resolve(COMPANIES_DIR, "registry.json"), "utf8"));
  const ticker = registry.find((c) => c.folder === folder)?.ticker;
  const config: EngineConfig = { ...DEFAULT_CONFIG, company_type: type, ticker };
  const pipeline = processCompanyDataFull(parsed.periods, config);
  const shares = resolveShareBasis(pipeline.periods, config).sharesForPerShare ?? null;
  return { periods: pipeline.periods, config, shares };
}

// Load each fixture once for the whole file; node env keeps memory bounded.
let ntpc: Fixture | null = null;
let powergrid: Fixture | null = null;
let bharti: Fixture | null = null;
let tatasteel: Fixture | null = null;
let mm: Fixture | null = null;
let ultracemco: Fixture | null = null;

describe.sequential("SEADE — sector evidence auto-derivation (real data)", () => {
  beforeAll(async () => {
    ntpc = await loadCompany("NTPC", "utility");
    powergrid = await loadCompany("Power Grid Corporation of India Ltd", "utility");
    bharti = await loadCompany("Bharti Airtel", "telecom");
    tatasteel = await loadCompany("Tata Steel", "cyclical");
    mm = await loadCompany("Mahindra & Mahindra", "cyclical");
    ultracemco = await loadCompany("UltraTech Cement Ltd", "cyclical");
  }, 240_000);

  afterEach(() => {
    globalThis.gc?.();
  });

  it("derives a ready utility-rab case input for NTPC", () => {
    if (!ntpc) return; // data unavailable in this environment
    const res = deriveSectorCase({
      issuerId: "NTPC", companyType: "utility",
      periods: ntpc.periods, config: ntpc.config, sharesOutstandingCr: ntpc.shares,
    });
    expect(res.derived).not.toBeNull();
    expect(res.derived!.caseType).toBe("utility-rab");
    expect(res.derived!.derivationStatus).toBe("ready");
    expect(res.derived!.missingEvidence).toEqual([]);
    expect(res.onboardingRow.status).toBe("ready");
  });

  it("derived NTPC input passes executeCatalogSectorCase guards and computes a finite per-share value", () => {
    if (!ntpc) return;
    const res = deriveSectorCase({
      issuerId: "NTPC", companyType: "utility",
      periods: ntpc.periods, config: ntpc.config, sharesOutstandingCr: ntpc.shares,
    });
    expect(res.derived!.derivationStatus).toBe("ready");
    const modelId = CURRENT_SECTOR_CASE_REGISTRY.require(res.derived!.caseType).modelId;
    const exec = executeCatalogSectorCase({ modelId, input: res.derived!.inputs });
    expect(exec.status).toBe("computed");
    if (exec.status === "computed") {
      expect(Number.isFinite(exec.caseResult.equityValueCr)).toBe(true);
      expect(exec.caseResult.equityValueCr).toBeGreaterThan(0);
      expect(Number.isFinite(exec.caseResult.perShareInr)).toBe(true);
      expect(exec.caseResult.perShareInr).toBeGreaterThan(0);
      const failedBlocking = exec.caseResult.guardResults.filter((g) => g.status === "failed" && g.blocksResult);
      expect(failedBlocking).toEqual([]);
    }
  });

  it("derives a ready utility-rab case input for POWERGRID that computes", () => {
    if (!powergrid) return;
    const res = deriveSectorCase({
      issuerId: "POWERGRID", companyType: "utility",
      periods: powergrid.periods, config: powergrid.config, sharesOutstandingCr: powergrid.shares,
    });
    expect(res.derived!.derivationStatus).toBe("ready");
    const modelId = CURRENT_SECTOR_CASE_REGISTRY.require(res.derived!.caseType).modelId;
    const exec = executeCatalogSectorCase({ modelId, input: res.derived!.inputs });
    expect(exec.status).toBe("computed");
  });

  it("derivation is deterministic: same input produces identical output", () => {
    if (!ntpc) return;
    const a = deriveSectorCase({
      issuerId: "NTPC", companyType: "utility",
      periods: ntpc.periods, config: ntpc.config, sharesOutstandingCr: ntpc.shares,
    });
    const b = deriveSectorCase({
      issuerId: "NTPC", companyType: "utility",
      periods: ntpc.periods, config: ntpc.config, sharesOutstandingCr: ntpc.shares,
    });
    expect(JSON.stringify(a.derived?.inputs)).toBe(JSON.stringify(b.derived?.inputs));
  });

  it("populates provenance for every derived utility input field", () => {
    if (!ntpc) return;
    const res = deriveSectorCase({
      issuerId: "NTPC", companyType: "utility",
      periods: ntpc.periods, config: ntpc.config, sharesOutstandingCr: ntpc.shares,
    });
    expect(res.derived!.derivationStatus).toBe("ready");
    const prov = res.derived!.provenance;
    // Every numeric field of the utility input must have a provenance record.
    for (const field of [
      "regulatedRateBaseCr", "constructionWorkInProgressCr", "cwipEligibilityPct",
      "regulatoryAssetsCr", "regulatoryLiabilitiesCr", "regulatedEquityWeight",
      "allowedReturnOnEquity", "costOfEquity", "terminalGrowth", "netDebtCr",
      "minorityClaimCr", "nonOperatingAssetsCr",
    ] as const) {
      expect(prov[field], `missing provenance for ${field}`).toBeDefined();
      expect(prov[field]!.formula.length).toBeGreaterThan(0);
      expect(["high", "medium", "low"]).toContain(prov[field]!.confidence);
    }
    // Rate base must be a direct observation (high confidence).
    expect(prov["regulatedRateBaseCr"]!.confidence).toBe("high");
    // The allowed return is the regulation's, cited; no longer a 15% prior.
    expect(prov["allowedReturnOnEquity"]!.priorUsed).toBeNull();
    expect(prov["allowedReturnOnEquity"]!.sourceFields).toEqual(["cerc:tariff-regulations-2024:reg-30(2)"]);
    const inputs = res.derived!.inputs;
    if (inputs.caseType !== "utility-rab") throw new Error("case mismatch");
    expect(inputs.allowedReturnOnEquity).toBe(0.155);
    expect(inputs.evidence["utility.tariff-return"]).toContain("cerc:tariff-regulations-2024:reg-30(2)");
    // Outside a run, ke and g are config priors, and the evidence says so.
    expect(inputs.evidence["utility.tariff-return"]).toContain("seade:prior:config-ke-g");
    // NTPC's book minority (₹7,051 Cr) is bridged out of the common holders' value.
    expect(inputs.minorityClaimCr).toBeGreaterThan(7_000);
  });

  it("values a utility at the run's ke and g when the run supplies them", () => {
    if (!powergrid) return;
    const runValuation = { ke: 0.0955, kw: 0.08, terminalGrowth: 0.03, minorityClaimCr: 0, nonOperatingAssetsCr: 0, source: "test run" };
    const res = deriveSectorCase({
      issuerId: "POWERGRID", companyType: "utility",
      periods: powergrid.periods, config: powergrid.config, sharesOutstandingCr: powergrid.shares,
      runValuation,
    });
    const inputs = res.derived!.inputs;
    if (inputs.caseType !== "utility-rab") throw new Error("case mismatch");
    expect(inputs.costOfEquity).toBe(0.0955);
    const dear = deriveSectorCase({
      issuerId: "POWERGRID", companyType: "utility",
      periods: powergrid.periods, config: powergrid.config, sharesOutstandingCr: powergrid.shares,
      runValuation: { ...runValuation, ke: 0.28 },
    }).derived!.inputs;
    if (dear.caseType !== "utility-rab") throw new Error("case mismatch");
    expect(dear.costOfEquity).toBe(0.28);
    expect(inputs.terminalGrowth).toBe(0.03);
    expect(inputs.evidence["utility.tariff-return"]).toContain("run:base-case:ke-g");
    expect(res.derived!.provenance["costOfEquity"]!.priorUsed).toBeNull();
  });

  it("telecom derivation returns insufficient-evidence (not a fabricated input) when subscriber/ARPU is unobservable", () => {
    if (!bharti) return;
    const res = deriveSectorCase({
      issuerId: "BHARTIARTL", companyType: "telecom",
      periods: bharti.periods, config: bharti.config, sharesOutstandingCr: bharti.shares,
    });
    expect(res.derived).not.toBeNull();
    expect(res.derived!.caseType).toBe("telecom-network");
    expect(res.derived!.derivationStatus).toBe("insufficient-evidence");
    expect(res.derived!.missingEvidence).toContain("telecom.subscriber-arpu");
    expect(res.onboardingRow.status).toBe("blocked");
    // The rest of the bridge is still derived and recorded: net debt excludes
    // the leases inside NFO, which the bridge subtracts on their own line.
    const prov = res.derived!.provenance;
    expect(prov["netDebtCr"]!.sourceFields).toEqual(["bs.NFO", "bs.FO_LeaseLiabilities"]);
    expect(prov["leaseLiabilitiesCr"]!.confidence).toBe("high");
    expect(prov["ebitdaMargin"]!.sourceFields).toContain("cu.UOI");
    expect(prov["depreciationPctRevenue"]!.confidence).toBe("high");
    expect(prov["costOfOperations"]!.priorUsed).toBe("config-kw-prior");
  });

  it("returns null derived and a not-applicable onboarding row for an unsupported company type", () => {
    // Consumer companies have no SEADE derivation module (retail is a later milestone).
    const res = deriveSectorCase({
      issuerId: "DABUR", companyType: "consumer",
      periods: [], config: { ...DEFAULT_CONFIG, company_type: "consumer" }, sharesOutstandingCr: 100,
    });
    expect(res.derived).toBeNull();
    expect(res.onboardingRow.status).toBe("not-applicable");
  });

  // ── Cyclical derivation (Milestone B) ────────────────────────────────────

  it("derives a ready cyclical-mid-cycle input for ULTRACEMCO that computes a finite per-share value", () => {
    if (!ultracemco) return;
    const res = deriveSectorCase({
      issuerId: "ULTRACEMCO", companyType: "cyclical",
      periods: ultracemco.periods, config: ultracemco.config, sharesOutstandingCr: ultracemco.shares,
    });
    expect(res.derived).not.toBeNull();
    expect(res.derived!.caseType).toBe("cyclical-mid-cycle");
    expect(res.derived!.derivationStatus).toBe("ready");
    expect(res.derived!.missingEvidence).toEqual([]);
    const modelId = CURRENT_SECTOR_CASE_REGISTRY.require(res.derived!.caseType).modelId;
    const exec = executeCatalogSectorCase({ modelId, input: res.derived!.inputs });
    expect(exec.status).toBe("computed");
    if (exec.status === "computed") {
      expect(Number.isFinite(exec.caseResult.perShareInr)).toBe(true);
      expect(exec.caseResult.perShareInr).toBeGreaterThan(0);
    }
  });

  it("cyclical derivation is deterministic on TATASTEEL", () => {
    if (!tatasteel) return;
    const a = deriveSectorCase({
      issuerId: "TATASTEEL", companyType: "cyclical",
      periods: tatasteel.periods, config: tatasteel.config, sharesOutstandingCr: tatasteel.shares,
    });
    const b = deriveSectorCase({
      issuerId: "TATASTEEL", companyType: "cyclical",
      periods: tatasteel.periods, config: tatasteel.config, sharesOutstandingCr: tatasteel.shares,
    });
    expect(a.derived!.derivationStatus).toBe("ready");
    expect(JSON.stringify(a.derived?.inputs)).toBe(JSON.stringify(b.derived?.inputs));
  });

  it("values a cyclical at today's revenue on its through-cycle margins, not a median of nominal history", () => {
    // The median of fifteen years of nominal Sales was a decade-old business:
    // UltraTech ₹30,979 Cr against ₹75,955 Cr filed for FY2025, valued at ₹158
    // a share against a ₹11,797 price.
    for (const [ticker, fx] of [["ULTRACEMCO", ultracemco], ["M&M", mm]] as const) {
      if (!fx) continue;
      const res = deriveSectorCase({
        issuerId: ticker, companyType: "cyclical",
        periods: fx.periods, config: fx.config, sharesOutstandingCr: fx.shares,
      });
      expect(res.derived!.derivationStatus).toBe("ready");
      const inputs = res.derived!.inputs;
      if (inputs.caseType !== "cyclical-mid-cycle") throw new Error("case mismatch");
      const latestSales = fx.periods.at(-1)!.is.Sales;
      expect(inputs.normalizedVolume).toBe(latestSales);
      expect(inputs.depreciationCr).toBeGreaterThan(0);
      expect(inputs.depreciationCr).toBeLessThan(latestSales);
      const modelId = CURRENT_SECTOR_CASE_REGISTRY.require(res.derived!.caseType).modelId;
      const exec = executeCatalogSectorCase({ modelId, input: inputs });
      expect(exec.status, `${ticker}: ${exec.reasonCodes.join(", ")}`).toBe("computed");
    }
  });

  it("charges the capex that holding the business and growing it at g costs, not the capex that funded past growth", () => {
    // Tata Steel at its run's rates (FY25 basis: kw 7.40%, g 2.25%). The median
    // historical capex share (7.3% of sales, Kalinganagar and the growth years
    // included) charged ₹15,962 Cr a year for a business the case grows at
    // 2.25%, and its EV fell short of ₹94,034 Cr of net debt. Depreciation plus
    // g × NOA is what growing at g costs.
    if (!tatasteel) return;
    const runValuation = { ke: 0.1, kw: 0.074, terminalGrowth: 0.0225, minorityClaimCr: 54, nonOperatingAssetsCr: 0, source: "test run" };
    const res = deriveSectorCase({
      issuerId: "TATASTEEL", companyType: "cyclical",
      periods: tatasteel.periods, config: tatasteel.config, sharesOutstandingCr: tatasteel.shares,
      runValuation,
    });
    const inputs = res.derived!.inputs;
    if (inputs.caseType !== "cyclical-mid-cycle") throw new Error("case mismatch");
    const latest = tatasteel.periods.at(-1)!;
    expect(inputs.sustainingCapexCr).toBeCloseTo(inputs.depreciationCr + 0.0225 * latest.bs.NOA, 6);
    expect(res.derived!.provenance["sustainingCapexCr"]!.formula).toMatch(/depreciation .* \+ g 2\.25% × NOA/);
    // Below the old charge: today's sales × the median capex share across the cycle.
    const shares = tatasteel.periods.filter((p) => p.is.Sales > 0 && p.cf.Capex > 0).map((p) => p.cf.Capex / p.is.Sales).sort((a, b) => a - b);
    const mid = shares.length / 2;
    const medianShare = shares.length % 2 ? shares[Math.floor(mid)]! : (shares[mid - 1]! + shares[mid]!) / 2;
    expect(inputs.sustainingCapexCr).toBeLessThan(inputs.normalizedVolume * medianShare);
    expect(res.derived!.provenance["sustainingCapexCr"]!.sourceFields).toContain("run.base.g");
    const modelId = CURRENT_SECTOR_CASE_REGISTRY.require(res.derived!.caseType).modelId;
    const exec = executeCatalogSectorCase({ modelId, input: inputs });
    expect(exec.status, exec.reasonCodes.join(", ")).toBe("computed");
    const computed = exec.caseResult;
    if (computed?.status !== "computed") throw new Error("case not computed");
    expect(computed.equityValueCr).toBeGreaterThan(0);

    // A negative g releases capital as the business shrinks; it is not credited.
    const shrinking = deriveSectorCase({
      issuerId: "TATASTEEL", companyType: "cyclical",
      periods: tatasteel.periods, config: tatasteel.config, sharesOutstandingCr: tatasteel.shares,
      runValuation: { ...runValuation, terminalGrowth: -0.01 },
    }).derived!.inputs;
    if (shrinking.caseType !== "cyclical-mid-cycle") throw new Error("case mismatch");
    expect(shrinking.sustainingCapexCr).toBe(shrinking.depreciationCr);

    // With no latest NOA the historical share stands in, at low confidence:
    // the case is not blocked for want of a balance sheet.
    const noNoa = tatasteel.periods.map((p, i, all) => (i === all.length - 1 ? { ...p, bs: { ...p.bs, NOA: undefined as unknown as number } } : p));
    const fallback = deriveSectorCase({
      issuerId: "TATASTEEL", companyType: "cyclical",
      periods: noNoa, config: tatasteel.config, sharesOutstandingCr: tatasteel.shares,
      runValuation,
    }).derived!;
    expect(fallback.derivationStatus).toBe("ready");
    const fallbackInputs = fallback.inputs;
    if (fallbackInputs.caseType !== "cyclical-mid-cycle") throw new Error("case mismatch");
    expect(fallbackInputs.sustainingCapexCr).toBeCloseTo(fallbackInputs.normalizedVolume * medianShare, 6);
    expect(fallback.provenance["sustainingCapexCr"]!.confidence).toBe("low");
  });

  it("discounts a cyclical's FCFF at the run's kw and bridges the run's minority claim and carved stake", () => {
    if (!tatasteel) return;
    const runValuation = { ke: 0.12, kw: 0.0925, terminalGrowth: 0.03, minorityClaimCr: 1_234, nonOperatingAssetsCr: 567, source: "test run" };
    const res = deriveSectorCase({
      issuerId: "TATASTEEL", companyType: "cyclical",
      periods: tatasteel.periods, config: tatasteel.config, sharesOutstandingCr: tatasteel.shares,
      runValuation,
    });
    const inputs = res.derived!.inputs;
    if (inputs.caseType !== "cyclical-mid-cycle") throw new Error("case mismatch");
    expect(inputs.costOfOperations).toBe(0.0925);
    expect(inputs.terminalGrowth).toBe(0.03);
    expect(inputs.minorityClaimCr).toBe(1_234);
    expect(inputs.nonOperatingAssetsCr).toBe(567);
    expect(res.derived!.provenance["costOfOperations"]!.sourceFields).toEqual(["run.base.kw"]);

    // Without a run the config's kw stands in, flagged as a prior: never ke.
    const bare = deriveSectorCase({
      issuerId: "TATASTEEL", companyType: "cyclical",
      periods: tatasteel.periods, config: tatasteel.config, sharesOutstandingCr: tatasteel.shares,
    });
    expect(bare.derived!.provenance["costOfOperations"]!.priorUsed).toBe("config-kw-prior");

    // A run's rate is used as resolved, outside any band: the resolver accepts
    // kw up to 50%, and a clamp here would value at a rate the provenance
    // still credits to the run. The case's own guards judge it.
    const dear = deriveSectorCase({
      issuerId: "TATASTEEL", companyType: "cyclical",
      periods: tatasteel.periods, config: tatasteel.config, sharesOutstandingCr: tatasteel.shares,
      runValuation: { ...runValuation, kw: 0.30, terminalGrowth: -0.03 },
    });
    const dearInputs = dear.derived!.inputs;
    if (dearInputs.caseType !== "cyclical-mid-cycle") throw new Error("case mismatch");
    expect(dearInputs.costOfOperations).toBe(0.30);
    expect(dearInputs.terminalGrowth).toBe(-0.03);
  });

  it("cyclical provenance records mid-cycle normalization rule and covers all input fields", () => {
    if (!ultracemco) return;
    const res = deriveSectorCase({
      issuerId: "ULTRACEMCO", companyType: "cyclical",
      periods: ultracemco.periods, config: ultracemco.config, sharesOutstandingCr: ultracemco.shares,
    });
    expect(res.derived!.derivationStatus).toBe("ready");
    const prov = res.derived!.provenance;
    for (const field of [
      "normalizedVolume", "cashCostPerUnit", "annualFixedCostsCr", "depreciationCr",
      "sustainingCapexCr", "cashTaxRate", "costOfOperations", "terminalGrowth", "netDebtCr",
      "minorityClaimCr", "nonOperatingAssetsCr",
    ] as const) {
      expect(prov[field], `missing provenance for ${field}`).toBeDefined();
      expect(prov[field]!.formula.length).toBeGreaterThan(0);
    }
    // Volume is today's scale; the cycle normalizes the margin.
    expect(prov["normalizedVolume"]!.formula).toMatch(/latest-period Sales/i);
    expect(prov["annualFixedCostsCr"]!.formula).toMatch(/median core EBITDA margin/i);
  });
});
