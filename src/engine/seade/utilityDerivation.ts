/**
 * SEADE — utility derivation.
 *
 * Derives UtilityRabCaseInput from parsed financials. Utility inputs are more
 * balance-sheet-driven than telecom: rate base (PPE + CWIP + regulatory
 * deferrals), capital structure, and allowed return are observable or
 * sector-prior-derivable from standard Capitaline exports.
 *
 * The regulated equity's allowed return is the CERC's (Terms and Conditions of
 * Tariff) Regulations, 2024; its cost of equity and growth are the run's base
 * case, and the common holders' value excludes the minority's claim, as every
 * other bridge in the run does (S-9.4C).
 */
import type { RecastPeriod } from "../types";
import type { EngineConfig } from "../types";
import { ke_from_config } from "../types/config";
import type { UtilityRabCaseInput } from "../sectorCases/contracts";
import { bs, clamp, latestPeriod, prov } from "./derivationUtils";
import type { DerivationProvenance, SeadeRunValuation } from "./types";

export interface UtilityDerivationResult {
  readonly input: UtilityRabCaseInput | null;
  readonly provenance: Readonly<Record<string, DerivationProvenance>>;
  readonly missingEvidence: readonly string[];
  readonly reason: string;
}

function deriveRegulatedRateBaseCr(periods: readonly RecastPeriod[]): { value: number | null; prov: DerivationProvenance } {
  const latest = latestPeriod(periods);
  const ppe = bs(latest, "OA_PPE");
  if (ppe != null && ppe > 0) {
    return {
      value: ppe,
      prov: prov(["bs.OA_PPE"], "Regulated rate base ≈ operating PPE", "high"),
    };
  }
  return {
    value: null,
    prov: prov(["bs.OA_PPE"], "Operating PPE unavailable", "low"),
  };
}

function deriveConstructionWorkInProgressCr(periods: readonly RecastPeriod[]): { value: number; prov: DerivationProvenance } {
  const latest = latestPeriod(periods);
  const cwip = bs(latest, "OA_CWIP");
  if (cwip != null && cwip >= 0) {
    return {
      value: cwip,
      prov: prov(["bs.OA_CWIP"], "Construction work in progress from balance sheet", "high"),
    };
  }
  return {
    value: 0,
    prov: prov(["bs.OA_CWIP"], "No CWIP found; assuming zero", "medium"),
  };
}

function deriveCwipEligibilityPct(): { value: number; prov: DerivationProvenance } {
  // Regulatory policy: not all CWIP is eligible for rate-base inclusion. Use a
  // conservative 50% eligibility (typical for Indian power utilities under
  // CERC regulations where only CWIP meeting specific criteria is allowed).
  return {
    value: 0.5,
    prov: prov([], "Sector prior: 50% CWIP eligibility (CERC-style rate-base rules)", "low", "utility-cwip-eligibility-prior"),
  };
}

function deriveRegulatoryAssetsCr(periods: readonly RecastPeriod[]): { value: number; prov: DerivationProvenance } {
  const latest = latestPeriod(periods);
  const regulatoryDeferrals = bs(latest, "OA_UtilityRegulatoryDeferrals");
  if (regulatoryDeferrals != null && regulatoryDeferrals >= 0) {
    return {
      value: regulatoryDeferrals,
      prov: prov(["bs.OA_UtilityRegulatoryDeferrals"], "Regulatory deferral account debit balance (regulatory assets)", "high"),
    };
  }
  return {
    value: 0,
    prov: prov(["bs.OA_UtilityRegulatoryDeferrals"], "No regulatory deferrals found; assuming zero", "medium"),
  };
}

function deriveRegulatoryLiabilitiesCr(): { value: number; prov: DerivationProvenance } {
  // Regulatory liabilities (credit balance) are rare in Capitaline exports and
  // typically disclosed separately. When absent, assume zero rather than guess.
  return {
    value: 0,
    prov: prov([], "No regulatory-liability line in standard exports; assuming zero", "medium"),
  };
}

function deriveRegulatedEquityWeight(periods: readonly RecastPeriod[], config: EngineConfig): { value: number; prov: DerivationProvenance; observed: boolean } {
  const latest = latestPeriod(periods);
  const noa = bs(latest, "NOA");
  const cse = bs(latest, "CSE");
  const mi = bs(latest, "MI");
  const nfo = bs(latest, "NFO");
  if (noa != null && noa > 0 && cse != null && mi != null && nfo != null) {
    const equityClaims = cse + mi;
    const weight = equityClaims / noa;
    return {
      value: clamp(weight, 0.1, 0.99),
      prov: prov(["bs.NOA", "bs.CSE", "bs.MI", "bs.NFO"], "Regulated equity weight = (CSE + MI) / NOA (structural)", "high"),
      observed: true,
    };
  }
  // Sector prior: utilities typically operate at 50-70% equity weight (rate-base regulation)
  const prior = config.equity_weight != null && config.equity_weight > 0 ? config.equity_weight : 0.60;
  return {
    value: clamp(prior, 0.1, 0.99),
    prov: prov(["config.equity_weight"], "Sector prior: utility equity weight typically 50-70%", "low", "utility-equity-weight-prior"),
    observed: false,
  };
}

/**
 * The base rate of return on equity for an existing thermal generating
 * station, transmission system or run-of-river hydro station: CERC (Terms and
 * Conditions of Tariff) Regulations, 2024, Regulation 30(2), notified
 * 2024-03-15 for 2024-25 to 2028-29. A post-tax rate, grossed up for tax in
 * the tariff (Regulation 31), so it applies to after-tax equity earnings as
 * here. New transmission assets from 2024-04-01 earn 15.00% and storage hydro
 * 16.50–17.00% (Regulation 30(3)); the existing-asset rate covers most of
 * NTPC's and Power Grid's regulated base.
 */
export const CERC_2024_BASE_ROE = 0.155;
export const CERC_2024_ROE_REF = "cerc:tariff-regulations-2024:reg-30(2)";

function deriveAllowedReturnOnEquity(): { value: number; prov: DerivationProvenance } {
  return {
    value: CERC_2024_BASE_ROE,
    prov: prov([CERC_2024_ROE_REF], "Allowed ROE = CERC Tariff Regulations 2024, Reg. 30(2): 15.50% base rate for existing thermal, transmission and run-of-river hydro", "high"),
  };
}

function deriveCostOfEquity(config: EngineConfig, run: SeadeRunValuation | undefined): { value: number; prov: DerivationProvenance } {
  if (run) {
    return {
      value: clamp(run.ke, 0.05, 0.25),
      prov: prov(["run.base.ke"], `Cost of equity = the run's base-case ke (${run.source})`, "high"),
    };
  }
  const ke = ke_from_config(config);
  return {
    value: clamp(ke, 0.05, 0.25),
    prov: prov(["config.ke", "config.risk_free_rate", "config.beta", "config.company_type"], "Cost of equity from config (sector-adjusted CAPM; no run valuation supplied)", "low", "sector-ke-prior"),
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

export function deriveUtilityCaseInput(
  periods: readonly RecastPeriod[],
  config: EngineConfig,
  issuerId: string,
  asOf: string,
  sharesOutstandingCr: number | null,
  runValuation?: SeadeRunValuation,
): UtilityDerivationResult {
  const latest = latestPeriod(periods);
  if (!latest) {
    return {
      input: null,
      provenance: {},
      missingEvidence: ["utility.rate-base", "utility.tariff-return", "utility.capital-structure"],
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

  // Rate base
  const rateBase = deriveRegulatedRateBaseCr(periods);
  provenance["regulatedRateBaseCr"] = rateBase.prov;
  if (rateBase.value == null) missing.push("utility.rate-base");

  // CWIP
  const cwip = deriveConstructionWorkInProgressCr(periods);
  provenance["constructionWorkInProgressCr"] = cwip.prov;

  // CWIP eligibility
  const cwipEligibility = deriveCwipEligibilityPct();
  provenance["cwipEligibilityPct"] = cwipEligibility.prov;

  // Regulatory assets
  const regulatoryAssets = deriveRegulatoryAssetsCr(periods);
  provenance["regulatoryAssetsCr"] = regulatoryAssets.prov;

  // Regulatory liabilities
  const regulatoryLiabilities = deriveRegulatoryLiabilitiesCr();
  provenance["regulatoryLiabilitiesCr"] = regulatoryLiabilities.prov;

  // Equity weight
  const equityWeight = deriveRegulatedEquityWeight(periods, config);
  provenance["regulatedEquityWeight"] = equityWeight.prov;
  // A prior weight is not an observed capital structure.
  if (!equityWeight.observed) missing.push("utility.capital-structure");

  // Allowed ROE
  const allowedRoe = deriveAllowedReturnOnEquity();
  provenance["allowedReturnOnEquity"] = allowedRoe.prov;

  // Cost of equity
  const costOfEquity = deriveCostOfEquity(config, runValuation);
  provenance["costOfEquity"] = costOfEquity.prov;

  // Terminal growth
  const terminalGrowth = deriveTerminalGrowth(config, runValuation);
  provenance["terminalGrowth"] = terminalGrowth.prov;

  // Net debt
  const netDebt = deriveNetDebtCr(periods);
  provenance["netDebtCr"] = netDebt.prov;
  if (netDebt.value == null && !missing.includes("utility.capital-structure")) missing.push("utility.capital-structure");

  const minorityClaim = deriveMinorityClaimCr(periods, runValuation);
  provenance["minorityClaimCr"] = minorityClaim.prov;

  const nonOperatingAssets = deriveNonOperatingAssetsCr(periods, runValuation);
  provenance["nonOperatingAssetsCr"] = nonOperatingAssets.prov;

  // Evidence refs name where each requirement was met: the regulation for the
  // allowed return, the run (or a labelled config prior) for ke and g.
  const evidence: Record<string, readonly string[]> = {
    "utility.rate-base": ["seade:derived:rate-base"],
    "utility.tariff-return": [CERC_2024_ROE_REF, runValuation ? "run:base-case:ke-g" : "seade:prior:config-ke-g"],
    "utility.capital-structure": ["seade:derived:capital-structure"],
  };

  if (missing.length > 0) {
    return {
      input: null,
      provenance,
      missingEvidence: missing,
      reason: `Insufficient evidence for ${missing.length} required input(s): ${missing.join(", ")}.`,
    };
  }

  const input: UtilityRabCaseInput = {
    caseType: "utility-rab",
    issuerId,
    asOf,
    companyType: "utility",
    sharesOutstandingCr,
    evidence,
    regulatedRateBaseCr: rateBase.value!,
    constructionWorkInProgressCr: cwip.value,
    cwipEligibilityPct: cwipEligibility.value,
    regulatoryAssetsCr: regulatoryAssets.value,
    regulatoryLiabilitiesCr: regulatoryLiabilities.value,
    regulatedEquityWeight: equityWeight.value,
    allowedReturnOnEquity: allowedRoe.value,
    costOfEquity: costOfEquity.value,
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
