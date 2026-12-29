/**
 * SEADE — cyclical derivation.
 *
 * Derives CyclicalMidCycleCaseInput from parsed financials. Cyclical companies
 * (steel, cement, autos) do not disclose physical volume/price on the face of
 * financial statements, so SEADE does NOT fabricate tonnes/realizations. It
 * normalizes the cost structure through the cycle and applies it to today's
 * business:
 *
 *   normalizedVolume     = latest Sales (today's scale; price is an index of 1)
 *   cashCostPerUnit      = median COGS share of revenue across the cycle
 *   annualFixedCostsCr   = latest Sales × (1 − COGS share − median core EBITDA margin)
 *   depreciationCr       = latest Sales × median depreciation share
 *   sustainingCapexCr    = depreciation + g × latest NOA (what holding the business
 *                          and growing it at the case's g costs)
 *
 * so mid-cycle EBITDA is today's revenue at the cycle's median margin. What is
 * normalized is the margin and the capital intensity, never the scale: a
 * median of nominal Sales over fifteen years is the business of a decade ago
 * (UltraTech: ₹30,979 Cr against ₹75,955 Cr filed for FY2025), and valued
 * UltraTech at ₹158 a share against a ₹11,797 price.
 *
 * The FCFF is discounted at the run's operating cost of capital (kw) and
 * bridged with the run's minority claim and carved-out stake, as its cash DCF
 * and SOTP are (S-9.4C). Outside a run, the config's kw and the book minority
 * stand in, and the provenance says so.
 */
import type { RecastPeriod } from "../types";
import type { EngineConfig } from "../types";
import { deriveKwFromConfig } from "../types/config";
import type { CyclicalMidCycleCaseInput } from "../sectorCases/contracts";
import { bs, clamp, is, latestPeriod, median, prov } from "./derivationUtils";
import type { DerivationProvenance, SeadeRunValuation } from "./types";

export interface CyclicalDerivationResult {
  readonly input: CyclicalMidCycleCaseInput | null;
  readonly provenance: Readonly<Record<string, DerivationProvenance>>;
  readonly missingEvidence: readonly string[];
  readonly reason: string;
}

/** Minimum periods needed to observe a cycle. */
const MIN_CYCLE_PERIODS = 5;

/** A per-period share of Sales, for periods with positive Sales and a finite numerator. */
function salesShares(
  periods: readonly RecastPeriod[],
  pick: (p: RecastPeriod) => number | null | undefined,
): number[] {
  return periods.flatMap((p) => {
    const sales = p.is.Sales;
    const value = pick(p);
    if (sales == null || !(sales > 0) || value == null || !Number.isFinite(value)) return [];
    return [value / sales];
  });
}

function deriveRevenueScale(periods: readonly RecastPeriod[]): { value: number | null; prov: DerivationProvenance } {
  const latest = latestPeriod(periods);
  const sales = is(latest, "Sales");
  if (sales == null || !(sales > 0)) {
    return { value: null, prov: prov(["is.Sales"], "Latest-period Sales unavailable or non-positive", "low") };
  }
  return {
    value: sales,
    prov: prov(["is.Sales"], `Revenue scale = latest-period Sales (${latest!.period_end}); the cycle normalizes margins, not the scale`, "high"),
  };
}

function deriveCashCostShare(periods: readonly RecastPeriod[]): { value: number | null; prov: DerivationProvenance } {
  const ratios = salesShares(periods, (p) => (p.is.COGS != null && p.is.COGS >= 0 ? p.is.COGS : null));
  if (ratios.length < MIN_CYCLE_PERIODS) {
    return {
      value: null,
      prov: prov(["is.COGS", "is.Sales"], `Need ≥${MIN_CYCLE_PERIODS} periods of COGS/Sales; have ${ratios.length}`, "low"),
    };
  }
  return {
    value: clamp(median(ratios)!, 0, 0.95),
    prov: prov(["is.COGS", "is.Sales"], `Cash cost share = median(COGS / Sales) across ${ratios.length} periods`, "medium"),
  };
}

/**
 * Core EBITDA: the recast's EBITDA (OI grossed up for tax, plus depreciation)
 * less its unusual items at the same gross-up. A write-down is not part of the
 * cycle: Tata Steel's filed EBITDA was ₹7,572 Cr in FY2023 and ₹6,044 Cr in
 * FY2024 with its European impairments inside.
 */
function coreEbitda(p: RecastPeriod): number | null {
  const ebitda = p.cf.EBITDA;
  if (ebitda == null || !Number.isFinite(ebitda)) return null;
  const uoi = Number.isFinite(p.cu?.UOI) ? p.cu.UOI : 0;
  // The recast's own gross-up clamp (PenmanNissimEngine/recast.ts).
  const t = p.is.taxRate < 0.5 ? p.is.taxRate : Math.min(p.is.taxRate, 0.45);
  return ebitda - uoi / (1 - t);
}

function deriveMedianEbitdaMargin(periods: readonly RecastPeriod[]): { value: number | null; periods: number } {
  const margins = salesShares(periods, coreEbitda);
  return { value: margins.length >= MIN_CYCLE_PERIODS ? median(margins) : null, periods: margins.length };
}

function deriveAnnualFixedCostsCr(
  periods: readonly RecastPeriod[],
  revenueScale: number | null,
  cashCostShare: number | null,
): { value: number | null; prov: DerivationProvenance } {
  // EBITDA = Revenue − COGS − FixedCosts, so at mid-cycle
  // FixedCosts = Revenue × (1 − COGS share − median EBITDA margin).
  const margin = deriveMedianEbitdaMargin(periods);
  if (revenueScale == null || cashCostShare == null || margin.value == null) {
    return {
      value: null,
      prov: prov(["cf.EBITDA", "is.Sales", "is.COGS"], `Fixed costs require today's revenue, the COGS share and ≥${MIN_CYCLE_PERIODS} periods of EBITDA margin (have ${margin.periods})`, "low"),
    };
  }
  const fixedCosts = revenueScale * (1 - cashCostShare - margin.value);
  if (fixedCosts < 0) {
    // Margins imply negative fixed costs — the decomposition is degenerate for
    // this company (COGS share + EBITDA margin > 100%). Fail closed.
    return {
      value: null,
      prov: prov(["cf.EBITDA", "is.Sales", "is.COGS"], `Degenerate fixed-cost decomposition: COGS share ${(cashCostShare * 100).toFixed(0)}% + EBITDA margin ${(margin.value * 100).toFixed(0)}% exceeds revenue`, "low"),
    };
  }
  return {
    value: fixedCosts,
    prov: prov(["cf.EBITDA", "cu.UOI", "is.Sales", "is.COGS"], `Fixed costs = latest Sales × (1 − COGS share − median core EBITDA margin ${(margin.value * 100).toFixed(1)}% across ${margin.periods} periods) = ₹${fixedCosts.toFixed(0)} Cr`, "medium"),
  };
}

function deriveDepreciationCr(periods: readonly RecastPeriod[], revenueScale: number | null): { value: number | null; prov: DerivationProvenance } {
  const shares = salesShares(periods, (p) => {
    const dep = p.is.operatingCostBridge?.depreciation;
    return dep != null && dep >= 0 ? dep : null;
  });
  if (revenueScale == null || shares.length < MIN_CYCLE_PERIODS) {
    return {
      value: null,
      prov: prov(["is.operatingCostBridge.depreciation", "is.Sales"], `Need ≥${MIN_CYCLE_PERIODS} periods of depreciation/Sales; have ${shares.length}`, "low"),
    };
  }
  const share = median(shares)!;
  return {
    value: revenueScale * share,
    prov: prov(["is.operatingCostBridge.depreciation", "is.Sales"], `Depreciation = latest Sales × median(depreciation / Sales) ${(share * 100).toFixed(1)}% across ${shares.length} periods`, "medium"),
  };
}

/**
 * The capex a business growing at g for ever needs: depreciation to hold its
 * operating assets, plus g × NOA to grow them at g. This used to be latest
 * Sales × the median historical capex share, which includes the capex that
 * funded past growth (Tata Steel's Kalinganagar and Bhushan years, sales
 * growing well above g), while the case grows the business only at g: it
 * charged for growth the value never received. A negative NOA (or g) releases
 * capital as it grows; the net investment is floored at zero, never credited.
 *
 * Both terms are at today's scale, the one the whole case uses: depreciation
 * is today's sales at the cycle's depreciation intensity, as EBITDA is today's
 * sales at the cycle's margin, and NOA is today's operating capital. Without a
 * latest NOA the historical share stands in, as a lower-confidence estimate.
 */
function deriveSustainingCapexCr(
  periods: readonly RecastPeriod[],
  depreciationCr: number | null,
  terminalGrowth: { value: number; prov: DerivationProvenance },
  revenueScale: number | null,
): { value: number | null; prov: DerivationProvenance } {
  const latest = latestPeriod(periods);
  const noa = bs(latest, "NOA");
  const shares = salesShares(periods, (p) => (p.cf.Capex != null && p.cf.Capex > 0 ? p.cf.Capex : null));
  const historical = revenueScale != null && shares.length >= 3 ? revenueScale * median(shares)! : null;
  if (depreciationCr != null && noa != null) {
    const g = terminalGrowth.value;
    const netInvestment = Math.max(0, g * noa);
    return {
      value: depreciationCr + netInvestment,
      prov: prov(
        ["is.operatingCostBridge.depreciation", "bs.NOA", ...terminalGrowth.prov.sourceFields],
        `Sustaining capex = depreciation ₹${depreciationCr.toFixed(0)} Cr + g ${(g * 100).toFixed(2)}% × NOA ₹${noa.toFixed(0)} Cr = ₹${(depreciationCr + netInvestment).toFixed(0)} Cr`
          + (historical != null ? ` (the median historical capex share, growth capex included, would charge ₹${historical.toFixed(0)} Cr)` : ""),
        "medium",
      ),
    };
  }
  if (historical != null) {
    return {
      value: historical,
      prov: prov(["cf.Capex", "is.Sales"], `Sustaining capex = latest Sales × median(capex / Sales) across ${shares.length} periods, growth capex included: no latest NOA or depreciation to hold the business at g`, "low"),
    };
  }
  return {
    value: null,
    prov: prov(["is.operatingCostBridge.depreciation", "bs.NOA", "cf.Capex"], `Sustaining capex needs depreciation and the latest NOA, or ≥3 periods of capex/Sales; have ${shares.length}`, "low"),
  };
}

function deriveCashTaxRate(periods: readonly RecastPeriod[], config: EngineConfig): { value: number; prov: DerivationProvenance } {
  const latest = latestPeriod(periods);
  const taxRate = is(latest, "taxRate");
  if (taxRate != null && taxRate > 0.01 && taxRate < 0.55) {
    return {
      value: clamp(taxRate, 0, 0.5),
      prov: prov(["is.taxRate"], "Latest-period tax rate (its normal rate where the filed one is unusual)", "high"),
    };
  }
  return {
    value: clamp(config.statutory_tax_rate, 0, 0.5),
    prov: prov(["config.statutory_tax_rate"], "Statutory tax rate (no effective rate available)", "medium", "statutory-tax-rate"),
  };
}

function deriveCostOfOperations(config: EngineConfig, run: SeadeRunValuation | undefined): { value: number; prov: DerivationProvenance } {
  // FCFF is a flow to all capital, so it is discounted at the operating cost
  // of capital. Discounting it at ke and then subtracting debt (as this did)
  // charges the debt-financed share of the business the equity rate.
  if (run) {
    return {
      value: run.kw,
      prov: prov(["run.base.kw"], `Operating cost of capital = the run's base-case kw (${run.source})`, "high"),
    };
  }
  return {
    value: clamp(deriveKwFromConfig(config), 0.05, 0.25),
    prov: prov(["config.ke", "config.kd_pretax", "config.equity_weight", "config.company_type"], "Operating cost of capital = config kw (no run valuation supplied)", "low", "config-kw-prior"),
  };
}

function deriveTerminalGrowth(config: EngineConfig, run: SeadeRunValuation | undefined): { value: number; prov: DerivationProvenance } {
  if (run) {
    return {
      value: run.terminalGrowth,
      prov: prov(["run.base.g"], `Terminal growth = the run's base-case g (${run.source})`, "high"),
    };
  }
  const g = config.terminal_growth_rate ?? config.g_terminal_override ?? 0.04;
  return {
    value: clamp(g, -0.02, 0.06),
    prov: prov(["config.terminal_growth_rate", "config.g_terminal_override"], "Terminal growth from config (default 4%)", "medium", "terminal-growth-prior"),
  };
}

function deriveNetDebtCr(periods: readonly RecastPeriod[]): { value: number | null; prov: DerivationProvenance } {
  const latest = latestPeriod(periods);
  const nfo = bs(latest, "NFO");
  if (nfo != null) {
    return {
      value: nfo,
      prov: prov(["bs.NFO"], "Net financial obligations (NFO) from recast balance sheet", "high"),
    };
  }
  const fo = bs(latest, "FO");
  const fa = bs(latest, "FA");
  if (fo != null && fa != null) {
    return {
      value: fo - fa,
      prov: prov(["bs.FO", "bs.FA"], "Net debt = FO - FA (NFO unavailable)", "medium"),
    };
  }
  // No debt fields is missing evidence, not zero debt.
  return {
    value: null,
    prov: prov(["bs.NFO", "bs.FO", "bs.FA"], "No net-debt fields available", "low"),
  };
}

function deriveMinorityClaimCr(periods: readonly RecastPeriod[], run: SeadeRunValuation | undefined): { value: number; prov: DerivationProvenance } {
  if (run) {
    return {
      value: Math.max(0, run.minorityClaimCr),
      prov: prov(["run.base.minorityClaim"], `Minority claim = the run's base-case claim (${run.source})`, "high"),
    };
  }
  const mi = bs(latestPeriod(periods), "MI") ?? 0;
  return {
    value: Math.max(0, mi),
    prov: prov(["bs.MI"], "Minority claim at book (no run valuation supplied)", "medium", "minority-at-book"),
  };
}

function deriveNonOperatingAssetsCr(periods: readonly RecastPeriod[], run: SeadeRunValuation | undefined): { value: number; prov: DerivationProvenance } {
  if (run) {
    return {
      value: Math.max(0, run.nonOperatingAssetsCr),
      prov: prov(["run.base.carvedArmStake"], `Carved-out stake = the run's base-case value (${run.source})`, "high"),
    };
  }
  const stake = bs(latestPeriod(periods), "CarvedArmStakeValue") ?? 0;
  return {
    value: Math.max(0, stake),
    prov: prov(["bs.CarvedArmStakeValue"], "Carved-out stake from the recast balance sheet (0 when nothing was carved)", "medium"),
  };
}

export function deriveCyclicalCaseInput(
  periods: readonly RecastPeriod[],
  config: EngineConfig,
  issuerId: string,
  asOf: string,
  sharesOutstandingCr: number | null,
  runValuation?: SeadeRunValuation,
): CyclicalDerivationResult {
  const latest = latestPeriod(periods);
  if (!latest) {
    return {
      input: null,
      provenance: {},
      missingEvidence: ["cyclical.volume-price-cost", "cyclical.sustaining-capex", "cyclical.net-debt"],
      reason: "No recast periods available.",
    };
  }

  // Shares outstanding
  if (sharesOutstandingCr == null || sharesOutstandingCr <= 0) {
    return {
      input: null,
      provenance: {},
      missingEvidence: ["common.share-basis"],
      reason: "Share basis unavailable; cannot produce per-share output.",
    };
  }

  const provenance: Record<string, DerivationProvenance> = {};
  const missing: string[] = [];

  const scale = deriveRevenueScale(periods);
  provenance["normalizedVolume"] = scale.prov;
  if (scale.value == null) missing.push("cyclical.volume-price-cost");

  const cashCostShare = deriveCashCostShare(periods);
  provenance["cashCostPerUnit"] = cashCostShare.prov;
  if (cashCostShare.value == null) missing.push("cyclical.volume-price-cost");

  const fixedCosts = deriveAnnualFixedCostsCr(periods, scale.value, cashCostShare.value);
  provenance["annualFixedCostsCr"] = fixedCosts.prov;
  if (fixedCosts.value == null) missing.push("cyclical.volume-price-cost");

  const depreciation = deriveDepreciationCr(periods, scale.value);
  provenance["depreciationCr"] = depreciation.prov;
  if (depreciation.value == null) missing.push("cyclical.sustaining-capex");

  const terminalGrowth = deriveTerminalGrowth(config, runValuation);
  provenance["terminalGrowth"] = terminalGrowth.prov;

  const sustainingCapex = deriveSustainingCapexCr(periods, depreciation.value, terminalGrowth, scale.value);
  provenance["sustainingCapexCr"] = sustainingCapex.prov;
  if (sustainingCapex.value == null) missing.push("cyclical.sustaining-capex");

  const cashTaxRate = deriveCashTaxRate(periods, config);
  provenance["cashTaxRate"] = cashTaxRate.prov;

  const costOfOperations = deriveCostOfOperations(config, runValuation);
  provenance["costOfOperations"] = costOfOperations.prov;

  const netDebt = deriveNetDebtCr(periods);
  provenance["netDebtCr"] = netDebt.prov;
  if (netDebt.value == null) missing.push("cyclical.net-debt");

  const minorityClaim = deriveMinorityClaimCr(periods, runValuation);
  provenance["minorityClaimCr"] = minorityClaim.prov;

  const nonOperatingAssets = deriveNonOperatingAssetsCr(periods, runValuation);
  provenance["nonOperatingAssetsCr"] = nonOperatingAssets.prov;

  const missingUnique = [...new Set(missing)];
  if (missingUnique.length > 0) {
    return {
      input: null,
      provenance,
      missingEvidence: missingUnique,
      reason: `Insufficient evidence for ${missingUnique.length} required input(s): ${missingUnique.join(", ")}.`,
    };
  }

  const input: CyclicalMidCycleCaseInput = {
    caseType: "cyclical-mid-cycle",
    issuerId,
    asOf,
    companyType: "cyclical",
    sharesOutstandingCr,
    evidence: {
      "cyclical.volume-price-cost": ["seade:derived:mid-cycle-volume-price-cost"],
      "cyclical.sustaining-capex": ["seade:derived:sustaining-capex"],
      "cyclical.net-debt": ["seade:derived:net-debt"],
    },
    normalizedVolume: scale.value!,
    midCyclePricePerUnit: 1,
    cashCostPerUnit: cashCostShare.value!,
    annualFixedCostsCr: fixedCosts.value!,
    depreciationCr: depreciation.value!,
    sustainingCapexCr: sustainingCapex.value!,
    cashTaxRate: cashTaxRate.value,
    costOfOperations: costOfOperations.value,
    terminalGrowth: terminalGrowth.value,
    netDebtCr: netDebt.value!,
    minorityClaimCr: minorityClaim.value,
    nonOperatingAssetsCr: nonOperatingAssets.value,
  };

  return {
    input,
    provenance,
    missingEvidence: [],
    reason: "",
  };
}
