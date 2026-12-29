import { describe, expect, it } from "vitest";
import {
  buildLocalLibraryCompanyUrls,
  findLibraryCompany,
  parseLibraryCompanyRegistry,
  type LibraryCompany,
} from "./companyRegistry";
import { configForCompany } from "../../next/companyRun";
import { declaredTemplateConfig } from "../../engine/batchRunner";
import { resolveValuationSectorTemplate } from "../../engine/valuationSectorTemplates";
import { readFileSync } from "node:fs";
import { join } from "node:path";

describe("parseLibraryCompanyRegistry", () => {
  it("keeps valid entries and rejects malformed rows before UI use", () => {
    const parsed = parseLibraryCompanyRegistry([
      {
        folder: "ITC",
        name: "ITC Ltd",
        ticker: "ITC",
        sector: "FMCG",
        type: "consumer",
        description: "Valid company",
        emoji: "🚬",
        hasStandalone: true,
      },
      {
        folder: "BROKEN",
        name: "Broken Co",
        ticker: "BROKEN",
        sector: "Test",
        type: "unknown-type",
        description: "Invalid type should be rejected",
        emoji: "?",
      },
      {
        folder: "NOSECTOR",
        name: "No Sector",
        ticker: "NOSECTOR",
        type: "industrial",
        description: "Missing sector should be rejected",
        emoji: "?",
      },
    ]);

    expect(parsed.companies).toHaveLength(1);
    expect(parsed.companies[0]!.folder).toBe("ITC");
    expect(parsed.errors).toEqual([
      "registry[1].type is not supported: unknown-type",
      "registry[2].sector is required",
    ]);
  });

  it("keeps a declared sector template and rejects one the engine does not define", () => {
    const row = { folder: "LT", name: "L&T", ticker: "LT", sector: "Engineering", type: "conglomerate", description: "x", emoji: "x" };
    const parsed = parseLibraryCompanyRegistry([
      { ...row, sectorTemplate: "industrials" },
      { ...row, folder: "BAD", ticker: "BAD", sectorTemplate: "engineering" },
      { ...row, folder: "PROTO", ticker: "PROTO", sectorTemplate: "constructor" },
      { ...row, folder: "NONE", ticker: "NONE" },
    ]);
    // A bad template is reported and dropped; the company still loads.
    expect(parsed.companies.map((c) => [c.ticker, c.sectorTemplate])).toEqual([
      ["LT", "industrials"], ["BAD", undefined], ["PROTO", undefined], ["NONE", undefined],
    ]);
    expect(parsed.errors).toEqual([
      "registry[1].sectorTemplate is not a template: engineering",
      "registry[2].sectorTemplate is not a template: constructor",
    ]);
  });

  it("runs a declared template, where the company's type sets none and ratios would mislabel it", () => {
    // The ratio inference read L&T as retail, ITC as commodities and Maruti as services.
    const registry = parseLibraryCompanyRegistry(JSON.parse(readFileSync(join(process.cwd(), "public/data/companies/registry.json"), "utf-8"))).companies;
    const declared = Object.fromEntries(registry.filter((c) => c.sectorTemplate).map((c) => [c.ticker, c.sectorTemplate]));
    expect(declared).toEqual({ ITC: "consumer-staples", LT: "industrials", MARUTI: "industrials" });
    const lt = registry.find((c) => c.ticker === "LT")!;
    const config = configForCompany(lt);
    expect(config.sector_template).toBe("industrials");
    // Labelled the library's: the Valuation tab prints the selection source.
    expect(resolveValuationSectorTemplate([{} as never], config.sector_template, config.company_type, config.sector_template_source)).toMatchObject({ source: "library", template: { id: "industrials" } });
    // No declaration: the config leaves the template to the type or the ratios.
    expect(configForCompany({ ...lt, sectorTemplate: undefined }).sector_template).toBe("auto");
    // The classic shell's batch run carries the same declaration, and clears a stale one.
    expect(declaredTemplateConfig("industrials")).toEqual({ sector_template: "industrials", sector_template_source: "library" });
    expect(declaredTemplateConfig(undefined)).toEqual({ sector_template: undefined, sector_template_source: undefined });
  });

  it("rejects duplicate folders and tickers to avoid ambiguous routing", () => {
    const parsed = parseLibraryCompanyRegistry([
      {
        folder: "ITC",
        name: "ITC Ltd",
        ticker: "ITC",
        sector: "FMCG",
        type: "consumer",
        description: "Valid company",
        emoji: "🚬",
      },
      {
        folder: "ITC",
        name: "ITC Duplicate Folder",
        ticker: "ITC2",
        sector: "FMCG",
        type: "consumer",
        description: "Duplicate folder",
        emoji: "🚬",
      },
      {
        folder: "ITC Other Folder",
        name: "ITC Duplicate Ticker",
        ticker: "ITC",
        sector: "FMCG",
        type: "consumer",
        description: "Duplicate ticker",
        emoji: "🚬",
      },
    ]);

    expect(parsed.companies.map((company) => company.name)).toEqual(["ITC Ltd"]);
    expect(parsed.errors).toEqual([
      "registry[1].folder duplicates ITC",
      "registry[2].ticker duplicates ITC",
    ]);
  });
});

describe("bundled company deep links", () => {
  const tcs: LibraryCompany = {
    folder: "Tata Consultancy Services Ltd",
    name: "TCS",
    ticker: "TCS",
    sector: "IT Services",
    type: "it-services",
    description: "Global IT services leader",
    emoji: "💻",
    hasStandalone: true,
  };

  it("resolves ticker, name, and folder tokens case-insensitively", () => {
    expect(findLibraryCompany([tcs], "tcs")).toBe(tcs);
    expect(findLibraryCompany([tcs], "Tata Consultancy Services Ltd")).toBe(tcs);
    expect(findLibraryCompany([{ ...tcs, folder: "Asian Paints", name: "Asian Paints", ticker: "ASIANPAINT" }], "Asian_Paints")?.ticker).toBe("ASIANPAINT");
    expect(findLibraryCompany([tcs], "missing")).toBeNull();
  });

  it("builds the exact Vite-served TCS asset URLs", () => {
    expect(buildLocalLibraryCompanyUrls(tcs)).toEqual({
      consolidated: "/data/companies/Tata%20Consultancy%20Services%20Ltd/Tata%20Consultancy%20Services%20Ltd.zip",
      standalone: "/data/companies/Tata%20Consultancy%20Services%20Ltd/standalone.zip",
    });
  });
});
