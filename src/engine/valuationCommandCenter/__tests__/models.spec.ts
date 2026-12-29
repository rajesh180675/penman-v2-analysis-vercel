import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { parseCapitalineZip } from "../../capitalineParser";
import { processCompanyDataFull } from "../../pipeline";
import { ACTIVE_MARKET_PACKS } from "../../marketPacks";
import { DEFAULT_CONFIG, type RecastPeriod } from "../../types";
import { INRAbsolute } from "../../types/units";
import * as modelsModule from "../models";
import * as buildersModule from "../builders";
import { industrialPriceAtValuationDate } from "../helpers";
import { buildValuationCommandCenter } from "../core";
import { computeEPV } from "../../grahamDoddEPV";

// Asian Paints with a market price, so every price-dependent model is valued.
const FOLDER = "Asian Paints";
const CONFIG = { ...DEFAULT_CONFIG, market_price: INRAbsolute(2400) };
let data: RecastPeriod[];

beforeAll(async () => {
  const buf = readFileSync(join(process.cwd(), "public", "data", "companies", FOLDER, `${FOLDER}.zip`));
  const parsed = await parseCapitalineZip(new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength), { companyId: FOLDER });
  data = processCompanyDataFull(parsed.periods, CONFIG).periods;
}, 120_000);

describe("valuation models stage", () => {
  it("is what the command center reports: every model, from the stage's own inputs", () => {
    const spy = vi.spyOn(modelsModule, "runValuationModels");
    const cc = buildValuationCommandCenter({ data, config: CONFIG, ...ACTIVE_MARKET_PACKS, analysisAsOf: "2026-10-30" });
    expect(spy).toHaveBeenCalledTimes(1);
    const input = spy.mock.calls[0]![0];
    spy.mockRestore();

    // Run on its own, from the inputs the command center gave it.
    const models = modelsModule.runValuationModels(input);
    expect(models.stageVersion).toBe(modelsModule.VALUATION_MODELS_STAGE_VERSION);
    expect(models.scenarios).toEqual(cc.scenarios);
    expect(models.reverseDcf).toEqual(cc.reverseDcf);
    expect(models.sotpResult).toEqual(cc.sotp);
    expect(models.conglomerateAssessment).toEqual(cc.conglomerate);
    expect(models.evEbitda).toEqual(cc.evEbitda);
    expect(models.workingCapitalGate).toEqual(cc.workingCapitalGate);
    expect(models.cleanSurplus).toEqual(cc.cleanSurplus);
    expect(models.damodaranCapm).toEqual(cc.damodaranCapm);
    expect(models.reverseDcfMonteCarlo).toEqual(cc.reverseDcfMonteCarlo);
    expect(models.cashFlowDcf).toEqual(cc.cashFlowDcf);
    expect(models.epv).toEqual(cc.epv);
    // Every price-dependent model was valued against the price, not skipped.
    expect(cc.epv?.marginOfSafety).not.toBeNull();
    // Asian Paints at ₹2,400 sits above the value at the 45% growth the reverse
    // DCF searches: it ran, and says no growth in range reaches the price (it
    // used to report the 45% bound as the growth the market implies).
    expect(cc.reverseDcf.impliedOwnerEarningsGrowth).toBeNull();
    expect(cc.reverseDcf.impliedGrowthOutsideSearch).toBe("above");
  });

  it("prices the Monte Carlo's FCFF against enterprise value per share, at the base card's kw", () => {
    // Its flows are FCF_cash, which go to every claim on the operations. It was
    // solved against the equity price at ke, as if the flows were the equity's.
    const spy = vi.spyOn(modelsModule, "runValuationModels");
    buildValuationCommandCenter({ data, config: CONFIG, ...ACTIVE_MARKET_PACKS, analysisAsOf: "2026-10-30" });
    const input = spy.mock.calls[0]![0];
    spy.mockRestore();
    const classA = vi.spyOn(buildersModule, "buildClassAModels");
    const models = modelsModule.runValuationModels(input);
    const [, , latest, shares, enterpriseValuePerShare, kw] = classA.mock.calls[0]!;
    classA.mockRestore();
    const base = models.scenarios.find((card) => card.key === "base")!;
    const equityPrice = industrialPriceAtValuationDate({
      price: input.priceOnValuationShares,
      nonOperatingPerShare: input.priceOnValuationShares! - input.industrialMarketPrice!,
      ke: base.assumptions.ke,
      years: input.yearsToPriceDate,
      dividendsPerShare: base.dividendsPerShare ?? [],
    })!;
    expect(kw).toBe(base.assumptions.kw);
    expect(enterpriseValuePerShare).toBeCloseTo(equityPrice + (latest.bs.NFO + (base.valuation.minorityClaim ?? latest.bs.MI)) / shares!, 9);
    // Asian Paints holds net cash, so the enterprise is worth less than the equity.
    expect(latest.bs.NFO).toBeLessThan(0);
    expect(enterpriseValuePerShare!).toBeLessThan(equityPrice);
    expect(models.reverseDcfMonteCarlo).not.toBeNull();
    // EV/EBITDA's enterprise adds the same minority claim.
    expect(models.evEbitda.enterpriseValue).toBeCloseTo(
      input.priceOnValuationShares! * shares! - input.carvedStake + latest.bs.NFO + (base.valuation.minorityClaim ?? latest.bs.MI), 6);
  });

  it("reports no Monte Carlo when net cash exceeds the market value of the equity", () => {
    const latest = data[data.length - 1]!;
    const none = buildersModule.buildClassAModels([...data], CONFIG, latest, 10, -5, 0.11);
    expect(none.reverseDcfMonteCarloResult).toBeNull();
  });

  it("values EPV on the periods up to the anchor, as the cash DCF is", () => {
    // A run whose anchor stepped back from a contaminated latest year. EPV read
    // every filed year, so its median earnings, kw and net-debt bridge took in
    // the year the valuation stepped back from.
    const spy = vi.spyOn(modelsModule, "runValuationModels");
    buildValuationCommandCenter({ data, config: CONFIG, ...ACTIVE_MARKET_PACKS, analysisAsOf: "2026-10-30" });
    const input = spy.mock.calls[0]![0];
    spy.mockRestore();
    const anchored = input.valuationData.slice(0, -1);
    const models = modelsModule.runValuationModels({ ...input, valuationData: anchored, latest: anchored[anchored.length - 1]! });
    const packs = { macroPack: input.macroPack, betaPack: input.betaPack, analysisAsOf: input.analysisAsOf };
    const onAnchor = computeEPV([...anchored], input.shareBasis.valuationConfig, packs)!;
    const onEveryYear = computeEPV([...input.data], input.shareBasis.valuationConfig, packs)!;
    expect(onAnchor.epvPerShare).not.toBe(onEveryYear.epvPerShare);
    expect(models.epv?.epvPerShare).toBe(onAnchor.epvPerShare);
  });

  it("draws the Monte Carlo's history from the periods up to the anchor", () => {
    const anchor = data[data.length - 2]!;
    const upToAnchor = buildersModule.buildClassAModels(data.slice(0, -1), CONFIG, anchor, 10, 2000, 0.11);
    const everyYear = buildersModule.buildClassAModels([...data], CONFIG, anchor, 10, 2000, 0.11);
    expect(upToAnchor.reverseDcfMonteCarloResult).not.toBeNull();
    expect(everyYear.reverseDcfMonteCarloResult).toEqual(upToAnchor.reverseDcfMonteCarloResult);
  });

  it("values each card at the ke its forecast case was built on, not the stage's", () => {
    const spy = vi.spyOn(modelsModule, "runValuationModels");
    buildValuationCommandCenter({ data, config: CONFIG, ...ACTIVE_MARKET_PACKS, analysisAsOf: "2026-10-30" });
    const input = spy.mock.calls[0]![0];
    spy.mockRestore();
    const base = modelsModule.runValuationModels(input);
    const higher = modelsModule.runValuationModels({ ...input, costOfCapital: { ...input.costOfCapital, ke: input.costOfCapital.ke + 0.02 } });
    expect(higher.scenarios.map((card) => card.intrinsicPerShare)).toEqual(base.scenarios.map((card) => card.intrinsicPerShare));
  });
});
