/**
 * SEADE — telecom derivation.
 *
 * Derives TelecomNetworkCaseInput from parsed financials. The subscriber/ARPU
 * pair is the hardest input: when it cannot be derived from segment or raw
 * trace data, SEADE returns insufficient-evidence rather than guessing. All
 * other inputs are derived from balance-sheet, income, and cash-flow fields
 * that Capitaline exports reliably carry for telecom companies.
 *
 * The FCFF is taxed after depreciation, discounted at the run's operating cost
 * of capital (kw) and bridged with the run's minority claim, as the run's
 * other lenses are (S-9.4C). Net debt excludes the lease liabilities the bridge
 * subtracts on their own line: NFO already carries them (Airtel FY2025: FO
 * ₹2,51,001 Cr = ₹1,85,671 Cr debt + ₹65,330 Cr leases), so subtracting both
 * counted the leases twice.
 */
import type { RecastPeriod } from "../types";
import type { EngineConfig } from "../types";
import { deriveKwFromConfig } from "../types/config";
import type { TelecomNetworkCaseInput } from "../sectorCases/contracts";
import { bs, cf, clamp, is, latestPeriod, prov, traceValue } from "./derivationUtils";
import type { DerivationProvenance, SeadeRunValuation } from "./types";

export interface TelecomDerivationResult {
  readonly input: TelecomNetworkCaseInput | null;
  readonly provenance: Readonly<Record<string, DerivationProvenance>>;
  readonly missingEvidence: readonly string[];
  readonly reason: string;
}

function deriveSubscribersMillions(
  periods: readonly RecastPeriod[],
): { value: number | null; prov: DerivationProvenance; missing: string | null } {
  const latest = latestPeriod(periods);
  // Direct trace read: subscriber count is not a standard Capitaline line, but
  // some telecom exports carry it as a custom metric. Check a few plausible keys.
  const candidateKeys = [
    "BS.Telecom.SubscribersMillions",
    "IS.Telecom.SubscribersMillions",
    "Segment.Telecom.Subscribers",
    "Telecom.Subscribers",
  ];
  for (const key of candidateKeys) {
    const v = traceValue(latest, key);
    if (v != null && v > 0) {
      return {
        value: v,
        prov: prov([key], "Direct trace read of subscriber count (millions)", "high"),
        missing: null,
      };
    }
  }
  // No reliable auto-derivation path from standard financials: subscriber count
  // is an operational metric that does not appear on the face of the balance
  // sheet, P&L, or cash-flow statement. Guessing from revenue/ARPU would be
  // circular (ARPU itself needs subscribers) and would breach fail-closed
  // discipline. Return insufficient-evidence.
  return {
    value: null,
    prov: prov([], "No trace-backed subscriber count found in standard financial statements", "low"),
    missing: "telecom.subscriber-arpu",
  };
}

function deriveMonthlyArpuInr(
  periods: readonly RecastPeriod[],
  subscribersMillions: number | null,
): { value: number | null; prov: DerivationProvenance; missing: string | null } {
  const latest = latestPeriod(periods);
  // ARPU must be read, not derived. Revenue ÷ subscribers made the revenue
  // bridge guard (subscribers × ARPU × 12 against revenue) hold by
  // construction: a check that could never fail.
  const candidateKeys = [
    "IS.Telecom.MonthlyArpuInr",
    "Segment.Telecom.ARPU",
    "Telecom.ARPU",
  ];
  if (subscribersMillions != null && subscribersMillions > 0) {
    for (const key of candidateKeys) {
      const v = traceValue(latest, key);
      if (v != null && v > 0) {
        return { value: v, prov: prov([key], "Direct trace read of monthly ARPU (₹)", "high"), missing: null };
      }
    }
  }
  return {
    value: null,
    prov: prov(candidateKeys, "No trace-backed ARPU found (ARPU is never derived from revenue: that would make the revenue bridge circular)", "low"),
    missing: "telecom.subscriber-arpu",
  };
}

function deriveEbitdaMargin(periods: readonly RecastPeriod[]): { value: number | null; prov: DerivationProvenance } {
  const latest = latestPeriod(periods);
  const revenue = is(latest, "Sales");
  const ebitda = cf(latest, "EBITDA");
  if (latest && revenue != null && revenue > 0 && ebitda != null && Number.isFinite(ebitda)) {
    // Core: the recast's EBITDA less its unusual items at the same gross-up,
    // so a one-off gain or write-down is not carried into a perpetuity. (The
    // OI-based fallback this replaced taxed already-after-tax OI a second time.)
    const uoi = Number.isFinite(latest.cu?.UOI) ? latest.cu.UOI : 0;
    const t = latest.is.taxRate < 0.5 ? latest.is.taxRate : Math.min(latest.is.taxRate, 0.45);
    return {
      value: clamp((ebitda - uoi / (1 - t)) / revenue, 0, 1),
      prov: prov(["is.Sales", "cf.EBITDA", "cu.UOI"], "Core EBITDA margin = (EBITDA − UOI grossed up for tax) / Sales", "high"),
    };
  }
  return {
    value: null,
    prov: prov(["is.Sales", "cf.EBITDA"], "EBITDA or Sales unavailable", "low"),
  };
}

function deriveDepreciationPctRevenue(periods: readonly RecastPeriod[]): { value: number | null; prov: DerivationProvenance } {
  const latest = latestPeriod(periods);
  const revenue = is(latest, "Sales");
  const dep = latest?.is.operatingCostBridge?.depreciation;
  if (revenue != null && revenue > 0 && dep != null && Number.isFinite(dep) && dep >= 0) {
    return {
      value: clamp(dep / revenue, 0, 1),
      prov: prov(["is.operatingCostBridge.depreciation", "is.Sales"], "Depreciation % revenue = D&A / Sales", "high"),
    };
  }
  return {
    value: null,
    prov: prov(["is.operatingCostBridge.depreciation", "is.Sales"], "Depreciation unavailable", "low"),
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

function deriveMaintenanceCapexPctRevenue(periods: readonly RecastPeriod[]): { value: number; prov: DerivationProvenance; observed: boolean } {
  const latest = latestPeriod(periods);
  const revenue = is(latest, "Sales");
  const capex = cf(latest, "Capex");
  if (revenue != null && revenue > 0 && capex != null && capex > 0) {
    return {
      value: clamp(capex / revenue, 0, 0.5),
      prov: prov(["is.Sales", "cf.Capex"], "Maintenance capex % revenue = Capex / Sales", "high"),
      observed: true,
    };
  }
  // Sector prior: telecom maintenance capex is typically 8-12% of revenue
  return {
    value: 0.10,
    prov: prov([], "Sector prior: telecom maintenance capex typically 8-12% of revenue", "low", "telecom-maintenance-capex-prior"),
    observed: false,
  };
}

function deriveSpectrumRenewalCapexPctRevenue(periods: readonly RecastPeriod[]): { value: number; prov: DerivationProvenance; observed: boolean } {
  const latest = latestPeriod(periods);
  // Spectrum renewal is lumpy and not annually recurring. When spectrum assets
  // are present but no explicit renewal capex line exists, use a conservative
  // amortisation proxy: spectrum assets / 10 years / revenue.
  const spectrum = bs(latest, "OA_TelecomSpectrumLicenses");
  const revenue = is(latest, "Sales");
  if (spectrum != null && spectrum > 0 && revenue != null && revenue > 0) {
    const proxy = (spectrum / 10) / revenue;
    return {
      value: clamp(proxy, 0, 0.2),
      prov: prov(["bs.OA_TelecomSpectrumLicenses", "is.Sales"], "Spectrum renewal proxy = spectrum assets / 10 years / revenue", "medium"),
      observed: true,
    };
  }
  return {
    value: 0.02,
    prov: prov([], "Sector prior: spectrum renewal capex typically 1-3% of revenue", "low", "telecom-spectrum-renewal-prior"),
    observed: false,
  };
}

function deriveCostOfOperations(config: EngineConfig, run: SeadeRunValuation | undefined): { value: number; prov: DerivationProvenance } {
  // FCFF is a flow to all capital: discounted at the operating cost of
  // capital, never ke (this read ke while its comment promised kw).
  if (run) {
    return {
      value: clamp(run.kw, 0.05, 0.25),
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
      value: clamp(run.terminalGrowth, -0.02, 0.06),
      prov: prov(["run.base.g"], `Terminal growth = the run's base-case g (${run.source})`, "high"),
    };
  }
  const g = config.terminal_growth_rate ?? config.g_terminal_override ?? 0.04;
  return {
    value: clamp(g, -0.02, 0.06),
    prov: prov(["config.terminal_growth_rate", "config.g_terminal_override"], "Terminal growth from config (default 4%)", "medium", "terminal-growth-prior"),
  };
}

function deriveNetDebtCr(periods: readonly RecastPeriod[], leaseLiabilitiesCr: number): { value: number | null; prov: DerivationProvenance } {
  const latest = latestPeriod(periods);
  const nfo = bs(latest, "NFO");
  if (nfo != null) {
    return {
      value: nfo - leaseLiabilitiesCr,
      prov: prov(["bs.NFO", "bs.FO_LeaseLiabilities"], "Net debt = NFO less the lease liabilities inside it (the bridge subtracts leases on their own line)", "high"),
    };
  }
  const fo = bs(latest, "FO");
  const fa = bs(latest, "FA");
  if (fo != null && fa != null) {
    return {
      value: fo - fa - leaseLiabilitiesCr,
      prov: prov(["bs.FO", "bs.FA", "bs.FO_LeaseLiabilities"], "Net debt = FO − FA − leases (NFO unavailable)", "medium"),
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

function deriveSpectrumObligationsCr(periods: readonly RecastPeriod[]): { value: number; prov: DerivationProvenance } {
  const latest = latestPeriod(periods);
  // Spectrum obligations are deferred payment liabilities for spectrum. They
  // are not a standard Capitaline line; check trace for plausible keys.
  const candidateKeys = [
    "BS.FO.SpectrumObligations",
    "BS.OL.SpectrumObligations",
    "BS.Telecom.SpectrumObligations",
  ];
  for (const key of candidateKeys) {
    const v = traceValue(latest, key);
    if (v != null && v > 0) {
      return {
        value: v,
        prov: prov([key], "Direct trace read of spectrum obligations", "high"),
      };
    }
  }
  // When spectrum assets exist but no explicit obligation line is found, assume
  // the obligation is fully captured in NFO (debt). This is conservative and
  // avoids double-counting.
  return {
    value: 0,
    prov: prov(["bs.NFO"], "No explicit spectrum obligation line; assumed included in NFO", "medium"),
  };
}

function deriveLeaseLiabilitiesCr(periods: readonly RecastPeriod[]): { value: number; prov: DerivationProvenance } {
  const latest = latestPeriod(periods);
  const lease = bs(latest, "FO_LeaseLiabilities");
  if (lease != null && lease > 0) {
    return {
      value: lease,
      prov: prov(["bs.FO_LeaseLiabilities"], "Explicit lease liabilities from recast balance sheet", "high"),
    };
  }
  return {
    value: 0,
    prov: prov(["bs.FO_LeaseLiabilities"], "No explicit lease liabilities found", "medium"),
  };
}

export function deriveTelecomCaseInput(
  periods: readonly RecastPeriod[],
  config: EngineConfig,
  issuerId: string,
  asOf: string,
  sharesOutstandingCr: number | null,
  runValuation?: SeadeRunValuation,
): TelecomDerivationResult {
  const latest = latestPeriod(periods);
  if (!latest) {
    return {
      input: null,
      provenance: {},
      missingEvidence: ["telecom.subscriber-arpu", "telecom.network-cash-flow", "telecom.spectrum-lease"],
      reason: "No recast periods available.",
    };
  }

  const provenance: Record<string, DerivationProvenance> = {};
  const missing: string[] = [];

  // Shares outstanding
  if (sharesOutstandingCr == null || sharesOutstandingCr <= 0) {
    missing.push("common.share-basis");
    return {
      input: null,
      provenance: {},
      missingEvidence: missing,
      reason: "Share basis unavailable; cannot produce per-share output.",
    };
  }

  // Subscribers + ARPU
  const subs = deriveSubscribersMillions(periods);
  provenance["subscribersMillions"] = subs.prov;
  if (subs.missing) missing.push(subs.missing);
  const arpu = deriveMonthlyArpuInr(periods, subs.value);
  provenance["monthlyArpuInr"] = arpu.prov;
  if (arpu.missing && arpu.missing !== subs.missing) missing.push(arpu.missing);

  // Revenue
  const revenue = is(latest, "Sales");
  if (revenue == null || revenue <= 0) {
    missing.push("telecom.network-cash-flow");
  }
  provenance["reportedAnnualRevenueCr"] = prov(["is.Sales"], "Reported annual revenue from income statement", revenue != null && revenue > 0 ? "high" : "low");

  // EBITDA margin
  const ebitdaMargin = deriveEbitdaMargin(periods);
  provenance["ebitdaMargin"] = ebitdaMargin.prov;
  if (ebitdaMargin.value == null) missing.push("telecom.network-cash-flow");

  const depreciation = deriveDepreciationPctRevenue(periods);
  provenance["depreciationPctRevenue"] = depreciation.prov;
  if (depreciation.value == null) missing.push("telecom.network-cash-flow");

  // Cash tax rate
  const cashTaxRate = deriveCashTaxRate(periods, config);
  provenance["cashTaxRate"] = cashTaxRate.prov;

  // Maintenance capex
  const maintenanceCapex = deriveMaintenanceCapexPctRevenue(periods);
  provenance["maintenanceCapexPctRevenue"] = maintenanceCapex.prov;
  // A sector prior is not an observed cash flow.
  if (!maintenanceCapex.observed) missing.push("telecom.network-cash-flow");

  // Spectrum renewal capex
  const spectrumRenewal = deriveSpectrumRenewalCapexPctRevenue(periods);
  provenance["spectrumRenewalCapexPctRevenue"] = spectrumRenewal.prov;
  if (!spectrumRenewal.observed) missing.push("telecom.network-cash-flow");

  // Cost of operations
  const costOfOperations = deriveCostOfOperations(config, runValuation);
  provenance["costOfOperations"] = costOfOperations.prov;

  // Terminal growth
  const terminalGrowth = deriveTerminalGrowth(config, runValuation);
  provenance["terminalGrowth"] = terminalGrowth.prov;

  // Lease liabilities
  const leaseLiabilities = deriveLeaseLiabilitiesCr(periods);
  provenance["leaseLiabilitiesCr"] = leaseLiabilities.prov;

  // Net debt, excluding the leases above
  const netDebt = deriveNetDebtCr(periods, leaseLiabilities.value);
  provenance["netDebtCr"] = netDebt.prov;
  if (netDebt.value == null) missing.push("telecom.spectrum-lease");

  // Spectrum obligations
  const spectrumObligations = deriveSpectrumObligationsCr(periods);
  provenance["spectrumObligationsCr"] = spectrumObligations.prov;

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
  const evidence: Record<string, readonly string[]> = {
    "telecom.subscriber-arpu": ["seade:trace:subscriber-arpu"],
    "telecom.network-cash-flow": ["seade:derived:network-cash-flow"],
    "telecom.spectrum-lease": ["seade:derived:spectrum-lease"],
  };

  const input: TelecomNetworkCaseInput = {
    caseType: "telecom-network",
    issuerId,
    asOf,
    companyType: "telecom",
    sharesOutstandingCr,
    evidence,
    subscribersMillions: subs.value!,
    monthlyArpuInr: arpu.value!,
    reportedAnnualRevenueCr: revenue!,
    ebitdaMargin: ebitdaMargin.value!,
    depreciationPctRevenue: depreciation.value!,
    cashTaxRate: cashTaxRate.value,
    maintenanceCapexPctRevenue: maintenanceCapex.value,
    spectrumRenewalCapexPctRevenue: spectrumRenewal.value,
    costOfOperations: costOfOperations.value,
    terminalGrowth: terminalGrowth.value,
    netDebtCr: netDebt.value!,
    spectrumObligationsCr: spectrumObligations.value,
    leaseLiabilitiesCr: leaseLiabilities.value,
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
