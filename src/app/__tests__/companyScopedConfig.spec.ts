import { describe, expect, it } from "vitest";
import { DEFAULT_CONFIG, type EngineConfig, type RecastPeriod } from "../../engine/types";
import { CroreShares, INRAbsolute, PercentFraction } from "../../engine/types/units";
import { resolveShareBasis } from "../../engine/shareCountTools";
import {
  COMPANY_SCOPED_CONFIG_KEYS,
  configForSubmittedCompany,
  replacesLoadedCompany,
  withCompanyScopedFieldsReset,
} from "../companyScopedConfig";

const COMPANY_A_CONFIG: EngineConfig = {
  ...DEFAULT_CONFIG,
  ticker: "TCS",
  risk_free_rate: 0.0685,
  shares_outstanding: CroreShares(361.8),
  market_price: INRAbsolute(3450),
  excluded_periods: ["2019-03-31"],
  ke: PercentFraction(0.115),
  cost_of_equity_mode: "manual",
  ke_manual_rationale: "TCS-specific beta study",
};

describe("withCompanyScopedFieldsReset", () => {
  it("resets who declared the sector template with the template", () => {
    // Left behind, the mark would label the next issuer's template as the library's.
    const next = withCompanyScopedFieldsReset({ ...COMPANY_A_CONFIG, sector_template: "industrials", sector_template_source: "library" });
    expect(next.sector_template).toBe(DEFAULT_CONFIG.sector_template);
    expect(next.sector_template_source).toBeUndefined();
  });

  it("drops the previous issuer's share count, price, exclusions and ke override", () => {
    const next = withCompanyScopedFieldsReset(COMPANY_A_CONFIG);
    expect(next.shares_outstanding).toBe(DEFAULT_CONFIG.shares_outstanding);
    expect(next.market_price).toBe(DEFAULT_CONFIG.market_price);
    expect(next.excluded_periods).toEqual(DEFAULT_CONFIG.excluded_periods);
    expect(next.ke).toBe(DEFAULT_CONFIG.ke);
    expect(next.cost_of_equity_mode).toBe(DEFAULT_CONFIG.cost_of_equity_mode);
    expect(next.ke_manual_rationale).toBe(DEFAULT_CONFIG.ke_manual_rationale);
  });

  it("keeps workspace-wide preferences", () => {
    const next = withCompanyScopedFieldsReset(COMPANY_A_CONFIG);
    expect(next.risk_free_rate).toBe(0.0685);
    expect(next.ticker).toBe("TCS");
  });

  it("is what stops a stale share count reaching the next company's per-share basis", () => {
    // resolveShareBasis treats any config share count as authoritative; the
    // reset is the only thing between company A's count and company B's value.
    // Company B's own filing reports 414.8 Cr shares.
    const companyB = [{ period_end: "2025-03-31", shareCountInput: { endPeriodShares: 414.8 } }] as unknown as RecastPeriod[];
    const stale = resolveShareBasis(companyB, COMPANY_A_CONFIG);
    expect(stale.sharesForPerShare).toBe(361.8);
    const reset = resolveShareBasis(companyB, withCompanyScopedFieldsReset(COMPANY_A_CONFIG));
    expect(reset.source).not.toBe("Config: shares_outstanding");
    expect(reset.sharesForPerShare).not.toBe(361.8);
  });

  it("lists each key once (the `satisfies` clause pins them to EngineConfig)", () => {
    expect(new Set(COMPANY_SCOPED_CONFIG_KEYS).size).toBe(COMPANY_SCOPED_CONFIG_KEYS.length);
  });
});

describe("replacesLoadedCompany", () => {
  it("is true only when a different issuer was already loaded", () => {
    expect(replacesLoadedCompany("TCS", "INFY")).toBe(true);
    expect(replacesLoadedCompany("TCS", "TCS")).toBe(false);
    // First load: whatever is in the scoped fields was typed for this company.
    expect(replacesLoadedCompany(null, "TCS")).toBe(false);
    expect(replacesLoadedCompany("TCS", null)).toBe(false);
  });
});

describe("configForSubmittedCompany — the whole handleDataSubmit transition", () => {
  it("resets company A's scoped fields when company B replaces it", () => {
    const next = configForSubmittedCompany(COMPANY_A_CONFIG, { companyId: "INFY", loadedCompanyId: "TCS" });
    expect(next.ticker).toBe("INFY");
    expect(next.shares_outstanding).toBe(DEFAULT_CONFIG.shares_outstanding);
    expect(next.market_price).toBe(DEFAULT_CONFIG.market_price);
    expect(next.excluded_periods).toEqual(DEFAULT_CONFIG.excluded_periods);
    expect(next.ke).toBe(DEFAULT_CONFIG.ke);
    expect(next.risk_free_rate).toBe(0.0685);
  });

  it("keeps values typed before the first load", () => {
    const typed = { ...DEFAULT_CONFIG, shares_outstanding: CroreShares(361.8) };
    const next = configForSubmittedCompany(typed, { companyId: "TCS", loadedCompanyId: null });
    expect(next.shares_outstanding).toBe(361.8);
  });

  it("keeps the current issuer's values on a reload of the same company", () => {
    const next = configForSubmittedCompany(COMPANY_A_CONFIG, { companyId: "TCS", loadedCompanyId: "TCS" });
    expect(next.shares_outstanding).toBe(361.8);
    expect(next.excluded_periods).toEqual(["2019-03-31"]);
  });
});

describe("AppShell wiring", () => {
  it("routes every data submission's config through configForSubmittedCompany", async () => {
    // The transition is only as good as its one call site: dropping it left
    // the whole suite green before this check existed.
    const { readFileSync } = await import("node:fs");
    const source = readFileSync(new URL("../AppShell.tsx", import.meta.url), "utf8");
    expect(source).toMatch(/setConfig\(\(current\) => configForSubmittedCompany\(current, \{ companyId: nextCompanyId, loadedCompanyId \}\)\)/);
  });
});

describe("sidecar and sector settings on a company switch", () => {
  const blobBank: EngineConfig = {
    ...DEFAULT_CONFIG,
    ticker: "HDFCBANK",
    quality_indicators_blob_url: "https://blob.example/companies/HDFCBANK/quality_indicators.json",
    sector_template: "bank" as EngineConfig["sector_template"],
  };

  it("drops the previous bank's quality blob on a manual upload of another issuer", () => {
    const next = configForSubmittedCompany(blobBank, { companyId: "ICICIBANK", loadedCompanyId: "HDFCBANK" });
    expect(next.quality_indicators_blob_url).toBeNull();
    expect(next.sector_template).toBe(DEFAULT_CONFIG.sector_template);
  });

  it("keeps the incoming company's blob that the library loader just set", () => {
    // The loader sets ticker and blob URL for the NEW company before submitting.
    const loaderSet = { ...blobBank, ticker: "ICICIBANK", quality_indicators_blob_url: "https://blob.example/companies/ICICIBANK/quality_indicators.json" };
    const next = configForSubmittedCompany(loaderSet, { companyId: "ICICIBANK", loadedCompanyId: "HDFCBANK" });
    expect(next.quality_indicators_blob_url).toBe(loaderSet.quality_indicators_blob_url);
  });
});
