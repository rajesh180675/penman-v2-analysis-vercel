import {
  RawPeriodData,
  RecastPeriod,
  EngineConfig,
  TraceMap,
  ContinuingValueGuard,
  ContinuingValueGuardModel,
} from "./types";
import type { LegacyValuationPeriodInput } from "./forecastState/legacyAdapter";

// Recast layer (balance sheet, income, cash flow) + missing-line flagging +
// reconciliation-residual debug capture moved to ./PenmanNissimEngine/recast;
// imported DOWN. Parent re-exports the public recast surface so external import
// paths are unchanged, and computeRecastPeriod (below) orchestrates them.
import {
  recastBalanceSheet,
  recastIncome,
  recastCashFlow,
  buildMissingRequiredLineFlags,
  extractRecastDebug,
} from "./PenmanNissimEngine/recast";
export { recastBalanceSheet, recastIncome, recastCashFlow };

// Pick/extraction primitives (share-count extraction consumed below) moved to
// ./PenmanNissimEngine/picking; imported DOWN.
import { extractShareCountInput } from "./PenmanNissimEngine/picking";

// Quality / distress metrics moved to ./PenmanNissimEngine/quality; imported
// DOWN. Parent re-exports so external import paths are unchanged.
import { computeQuality } from "./PenmanNissimEngine/quality";
export { computeQuality };

export function computeRecastPeriod(
  data: RawPeriodData, cfg: EngineConfig, prevPeriod?: RecastPeriod,
  /** The year's normal tax rate over the years before it (PenmanNissimEngine/unusualTax). */
  normalTaxRate: number | null = null,
): RecastPeriod {
  const trace: TraceMap = {};
  const bs = recastBalanceSheet(data, cfg, trace);
  const { is_, cu } = recastIncome(data, bs, cfg, trace, normalTaxRate);
  const cf = recastCashFlow(data, is_, bs, prevPeriod?.bs, trace);
  const spec_flags = buildMissingRequiredLineFlags(trace, data.period_end);
  const recastDebug = extractRecastDebug(data, bs);
  return {
    period_end: data.period_end,
    bs,
    is: is_,
    cu,
    cf,
    trace,
    shareCountInput: extractShareCountInput(data),
    recastDebug,
    ...(spec_flags.length > 0 ? { spec_flags } : {}),
  };
}

// Post-recast analytical computations (ratios, residual income, AR(1)
// persistence + reversion) moved to ./PenmanNissimEngine/ratiosResidual;
// imported DOWN. Parent re-exports so external import paths are unchanged,
// and computeValuation (below) consumes estimateArPhi + cvReversion as values.
import {
  computeRatios,
  computeResidualIncome,
  estimateArPhi,
  cvReversion,
} from "./PenmanNissimEngine/ratiosResidual";
export { computeRatios, computeResidualIncome, estimateArPhi, cvReversion };

const MIN_GORDON_SPREAD = 1e-6;

export function deriveKwFromStructure(cur: RecastPeriod, prev: RecastPeriod, ke: number, riskFreeRate: number, cfg?: EngineConfig): number {
  // S-9.4: kw = ke × (CSE+MI)/NOA + kd_aftertax × NFO/NOA
  // kw is ALWAYS derived from balance-sheet weights — NEVER a config input (Invariant 5)
  const NOA_latest = Math.abs(cur.bs.NOA);
  if (NOA_latest <= 0) return ke;

  // Over a negative NOA the book weights sum to −1, so operations are charged
  // ke alone, as the cost-of-capital resolver does (S-9.4C).
  const negativeNoa = cur.bs.NOA < 0;
  const weight_CSE_MI = negativeNoa ? 1 : (cur.bs.CSE + cur.bs.MI) / NOA_latest;
  const weight_NFO    = negativeNoa ? 0 : cur.bs.NFO / NOA_latest;

  // kd_aftertax: prefer config (S-9.4 compliance), then infer from finance cost
  let kdAfterTax: number;
  if (cfg?.cost_of_debt_mode === "credit-spread" && cfg.credit_spread != null && cfg.credit_spread >= 0) {
    kdAfterTax = (riskFreeRate + cfg.credit_spread) * (1 - (cfg.tax_rate_for_kd ?? cfg.statutory_tax_rate ?? 0.2517));
  } else if (cfg && (cfg.cost_of_debt_mode === "manual" || cfg.cost_of_debt_mode == null) && cfg.kd_pretax > 0) {
    kdAfterTax = cfg.kd_pretax * (1 - (cfg.tax_rate_for_kd ?? cfg.statutory_tax_rate ?? 0.2517));
  } else {
    const avgFO = (Math.abs(cur.bs.FO) + Math.abs(prev.bs.FO)) / 2;
    const kdPretax = avgFO > 1
      ? Math.max(0.03, Math.min(0.25, cur.is.FinanceCost / Math.max(avgFO, 1)))
      : Math.max(riskFreeRate * 1.3, 0.04);
    kdAfterTax = kdPretax * (1 - (cur.is.taxRate > 0.01 ? cur.is.taxRate : 0.2517));
  }

  // For net-cash firms (NFO < 0), weight_NFO < 0 => kw > ke. Correct per spec.
  const kwSpec = ke * weight_CSE_MI + kdAfterTax * weight_NFO;

  // Safety: kw must be positive; floor at risk-free rate
  return Math.max(riskFreeRate, kwSpec);
}

/**
 * Residual-income / ReOI / FCF / AEG / DDM valuation over an explicit horizon.
 *
 * CONTRACT: `periods[0]` is the valuation date. Every value is discounted to
 * it and anchored on its CSE / NOA / NFO / MI; periods[1..T] are the explicit
 * forecast years. Pass `buildValuationPeriodsFromForecast(latest, forecast)`
 * or `buildAnchoredValuationPeriods(...)` — never raw history, which dates the
 * whole valuation at the oldest balance sheet while per-share value and margin
 * of safety are still compared with today's price.
 */
export function computeValuation(
  periods: readonly LegacyValuationPeriodInput[], ke: number, kw: number, g: number, cfg: EngineConfig,
  /** §11 terminal RE anchor — if provided, overrides the as-reported lastRE in CV3 computation */
  terminalREAnchor?: number | null | undefined,
  /** §11 terminal ReOI anchor */
  terminalReOIAnchor?: number | null | undefined,
) {
  if (!periods.length) {
    throw new Error("computeValuation requires at least one period.");
  }

  const rhoE = 1 + ke;
  const rhoW = 1 + kw;
  const reSeries: Array<{ period: string; RE: number; ReOI: number }> = [];
  for (let i = 1; i < periods.length; i++) {
    const cur = periods[i]!;
    const prev = periods[i - 1]!;
    reSeries.push({ period: cur.period_end, RE: cur.is.CNI - ke * prev.bs.CSE, ReOI: cur.is.OI - kw * prev.bs.NOA });
  }
  const pvRE = reSeries.reduce((s, r, i) => s + r.RE / Math.pow(rhoE, i + 1), 0);
  const pvReOI = reSeries.reduce((s, r, i) => s + r.ReOI / Math.pow(rhoW, i + 1), 0);
  const T = reSeries.length;
  const lastRE = T ? reSeries[T - 1]!.RE : 0;
  const lastReOI = T ? reSeries[T - 1]!.ReOI : 0;
  const discE = Math.pow(rhoE, T);
  const discW = Math.pow(rhoW, T);

  const continuingValueGuards: ContinuingValueGuard[] = [];
  const gordonCv = (
    model: ContinuingValueGuardModel,
    basis: "equity" | "operating",
    anchor: number,
    discountRate: number,
    capitalCostLabel: "cost of equity" | "operating capital cost",
  ): number | null => {
    const spread = discountRate - g;
    if (
      !Number.isFinite(anchor)
      || !Number.isFinite(discountRate)
      || !Number.isFinite(g)
      || spread <= MIN_GORDON_SPREAD
    ) {
      continuingValueGuards.push({
        model,
        basis,
        discountRate,
        terminalGrowth: g,
        spread,
        reason: `Gordon continuing value skipped: terminal growth ${(g * 100).toFixed(2)}% must be below ${capitalCostLabel} ${(discountRate * 100).toFixed(2)}%.`,
      });
      return null;
    }
    return (anchor * (1 + g)) / spread;
  };

  const CV_RE_1 = 0;
  const CV_RE_2 = rhoE > 1 ? lastRE / (rhoE - 1) : 0;
  // §11: use provided terminal anchor if available, fall back to as-reported lastRE
  const RE_terminal_anchor = terminalREAnchor != null && Number.isFinite(terminalREAnchor) ? terminalREAnchor : lastRE;
  const ReOI_terminal_anchor = terminalReOIAnchor != null && Number.isFinite(terminalReOIAnchor) ? terminalReOIAnchor : lastReOI;
  const CV_RE_3 = gordonCv("RE_CV3", "equity", RE_terminal_anchor, ke, "cost of equity");
  const CV_W_1 = 0;
  const CV_W_2 = rhoW > 1 ? lastReOI / (rhoW - 1) : 0;
  const CV_W_3 = gordonCv("ReOI_CV03", "operating", ReOI_terminal_anchor, kw, "operating capital cost");

  const CSE0 = periods[0]!.bs.CSE;
  const NOA0 = periods[0]!.bs.NOA;
  const NOA_T = periods[periods.length - 1]!.bs.NOA;
  const NFO_latest = periods[periods.length - 1]!.bs.NFO;
  const NFO0 = periods[0]!.bs.NFO;
  // Minority interest at the valuation anchor period. kw weights operating
  // value across CSE+MI+NFO (deriveKwFromStructure), so the enterprise→equity
  // bridge for the COMMON shareholder must subtract BOTH net debt (NFO) and
  // the minority claim (MI). Omitting MI overstates per-common-share value by
  // the minority interest for any firm with non-wholly-owned subsidiaries.
  const MI0 = periods[0]!.bs.MI;
  // The parent's stake in a lending arm carved out of the anchor (src/engine/
  // lendingArm), at the arm's own value. The forecast is the industrial
  // business alone, so every equity value — RE, ReOI, FCFF, FCFE, DDM, AEG —
  // values the industrial claim and adds the stake once. Zero when nothing was
  // carved.
  const carvedArmStake = periods[0]!.bs.CarvedArmStakeValue ?? 0;
  // The minority claim at its value, not its book: the minority's residual
  // income at ke, as the RE side implicitly prices it (CNI is after MII). At
  // book, a minority earning well below ke (Reliance ~7% on 166k, Grasim on
  // 60k) was over-subtracted, and ReOI fell 43–72% below RE on one forecast.
  // Limited liability floors it at zero. Book when the forecast carries no
  // minority income (historical inputs) or the Gordon spread is undefined.
  const minorityValue = ((): number | null => {
    if (!(MI0 > 0) || periods.length < 2) return null;
    let pv = 0;
    let lastRi = 0;
    for (let i = 1; i < periods.length; i++) {
      const mii = periods[i]!.is.MII;
      if (mii == null || !Number.isFinite(mii)) return null;
      lastRi = mii - ke * periods[i - 1]!.bs.MI;
      pv += lastRi / Math.pow(rhoE, i);
    }
    if (!(ke - g > MIN_GORDON_SPREAD)) return null;
    const cv = (lastRi * (1 + g)) / (ke - g) / discE;
    return Math.max(0, MI0 + pv + cv);
  })();
  const minorityClaim = minorityValue ?? MI0;
  const RNOA_T = periods[periods.length - 1]!.ratios?.RNOA ?? (NOA_T !== 0 ? periods[periods.length - 1]!.is.OI / NOA_T : 0);

  // Phase J2: equity-side fail-closed gate.
  // Every equity-side intrinsic value is V = CSE0 + pvRE + CV/discE — the
  // anchor is CSE_latest (or CSE0 when working backward). When latest CSE
  // is non-positive (Vodafone Idea since FY19, distressed PSU pre-recap,
  // post-restructuring zombies), V_RE flips deeply negative and the
  // implied per-share value misleads reviewers. We refuse to publish
  // equity-side values in that case but keep enterprise-side V_ReOI
  // (anchored on NOA/NFO, no CSE dependency) so reformulation work,
  // segment SOTP, and EV-based comparables stay usable.
  const latestCSE = periods[periods.length - 1]!.bs.CSE;
  const equityModelsBlocked = !(Number.isFinite(latestCSE) && latestCSE > 0);
  const equityBlockedReason = equityModelsBlocked
    ? `Latest common shareholders' equity is ${
        Number.isFinite(latestCSE) ? latestCSE.toFixed(0) : "?"
      } Cr (≤ 0). Equity-side residual income, AEG, DDM, and per-share intrinsic values cannot be published — anchor on enterprise-side V_ReOI, FCFF, or loss-maker valuation instead.`
    : null;

  // §1.2: AR(1) phi-based reversion continuing value
  // Estimate phi on the RE and ReOI series separately for more defensible terminal value
  const RE_phi = estimateArPhi(reSeries.map((r) => r.RE));
  const ReOI_phi = estimateArPhi(reSeries.map((r) => r.ReOI));
  const CV_RE_reversion = cvReversion(
    RE_terminal_anchor,
    RE_phi.phi,
    ke,
  );
  const CV_ReOI_reversion = cvReversion(
    ReOI_terminal_anchor,
    ReOI_phi.phi,
    kw,
  );
  // Compute both Gordon and reversion CV side-by-side, flag when they diverge > 20%
  const gordonVsReversionFlag = (gordon: number, reversion: number) => {
    const base = Math.max(Math.abs(gordon), 1);
    return Math.abs(gordon - reversion) / base;
  };
  const RE_CV_divergence = CV_RE_3 == null ? null : gordonVsReversionFlag(CV_RE_3, CV_RE_reversion);
  const ReOI_CV_divergence = CV_W_3 == null ? null : gordonVsReversionFlag(CV_W_3, CV_ReOI_reversion);

  // §1.3: Growth accounting decomposition (Penman's preferred anchor)
  // No-growth value: value from existing assets at current profitability
  // V_no_growth = CSE0 + (RNOA_T - kw) * NOA_T / kw
  // Phase J2: gated on equity-side health since CSE0 is the anchor.
  const V_no_growth = equityModelsBlocked ? null : CSE0 + (RNOA_T - kw) * NOA_T / kw + carvedArmStake;
  // Use primary valuation (RE CV3) as total value
  const V_total = equityModelsBlocked || CV_RE_3 == null ? null : CSE0 + pvRE + CV_RE_3 / discE + carvedArmStake;
  const growthValue =
    equityModelsBlocked || V_total == null || V_no_growth == null
      ? null
      : V_total - V_no_growth;
  const growthFraction =
    equityModelsBlocked || V_total == null || V_total === 0 || growthValue == null
      ? null
      : growthValue / V_total;

  // FCFF / FCFE triangulation
  const fcff_series: Array<{ period: string; NOPAT: number; dNOA: number; FCFF: number; PV_FCFF: number }> = [];
  const fcfe_series: Array<{ period: string; CNI: number; dCSE: number; FCFE: number; PV_FCFE: number }> = [];
  let pvFCFF = 0;
  let pvFCFE = 0;
  for (let i = 1; i < periods.length; i++) {
    const cur = periods[i]!;
    const prev = periods[i - 1]!;
    const dNOA = cur.bs.NOA - prev.bs.NOA;
    const dCSE = cur.bs.CSE - prev.bs.CSE;
    const NOPAT = cur.is.OI;
    const FCFF = NOPAT - dNOA;
    const FCFE = cur.is.CNI - dCSE;
    const pvFf = FCFF / Math.pow(rhoW, i);
    const pvFe = FCFE / Math.pow(rhoE, i);
    pvFCFF += pvFf;
    pvFCFE += pvFe;
    fcff_series.push({ period: cur.period_end, NOPAT, dNOA, FCFF, PV_FCFF: pvFf });
    fcfe_series.push({ period: cur.period_end, CNI: cur.is.CNI, dCSE, FCFE, PV_FCFE: pvFe });
  }
  const lastFCFF = fcff_series.length ? fcff_series[fcff_series.length - 1]!.FCFF : 0;
  const lastFCFE = fcfe_series.length ? fcfe_series[fcfe_series.length - 1]!.FCFE : 0;
  const CV_FCFF = gordonCv("FCFF_CV", "operating", lastFCFF, kw, "operating capital cost");
  const CV_FCFE = gordonCv("FCFE_CV", "equity", lastFCFE, ke, "cost of equity");
  const EV_FCFF = CV_FCFF == null ? null : pvFCFF + (CV_FCFF / discW);
  const V_FCFE = CV_FCFE == null ? null : pvFCFE + (CV_FCFE / discE) + carvedArmStake;

  // AEG valuation (Ohlson-Juettner style short-form proxy).
  // OJ/Penman AEG is an earnings-capitalization model:
  //   P0 = CNI1 / ke + Σ AEG_t / (ke × R^(t-1))
  // where AEG_t = CNI_t − R×CNI_{t-1} + ke×Div_{t-1}.
  // The dividend term is load-bearing: full-payout no-growth firms have zero
  // abnormal earnings growth and value at forward earnings / ke, matching DDM.
  const aeg_series: Array<{ period: string; CNI: number; AEG: number; PV_AEG: number }> = [];
  let pvAEG = 0;
  for (let i = 2; i < periods.length; i++) {
    const cur = periods[i]!;
    const prev = periods[i - 1]!;
    const priorDistribution = prev.cf.d_t ?? prev.cf.DividendPaid;
    const aeg = cur.is.CNI - rhoE * prev.is.CNI + ke * priorDistribution;
    const pv = aeg / Math.pow(rhoE, i - 1);
    pvAEG += pv;
    aeg_series.push({ period: cur.period_end, CNI: cur.is.CNI, AEG: aeg, PV_AEG: pv });
  }
  const cni1 = periods.length > 1 ? periods[1]!.is.CNI : periods[0]!.is.CNI;
  const aegCapitalizationRate = Math.max(ke, MIN_GORDON_SPREAD);
  const V_AEG = (cni1 + pvAEG) / aegCapitalizationRate + carvedArmStake;

  // Reverse DCF / implied growth for RE CV3
  let impliedGrowthRE: number | undefined;
  // Phase J2: implied-growth bisection compares V(g) = CSE0 + pvRE + cv/discE
  // against marketCap. With CSE0 < 0 the sign relationship inverts and the
  // bisection no longer converges on an economic answer — skip outright.
  if (
    !equityModelsBlocked &&
    cfg.market_price != null &&
    cfg.shares_outstanding &&
    cfg.shares_outstanding > 0
  ) {
    const marketCap = cfg.market_price * cfg.shares_outstanding;
    let lo = 0;
    let hi = Math.max(0.0001, Math.min(ke - 1e-3, 0.15));
    for (let i = 0; i < 60; i++) {
      const mid = (lo + hi) / 2;
      const cvMid = rhoE - 1 - mid > 0 ? (lastRE * (1 + mid)) / (rhoE - 1 - mid) : 0;
      const vMid = CSE0 + pvRE + cvMid / discE + carvedArmStake;
      if (vMid > marketCap) hi = mid;
      else lo = mid;
    }
    impliedGrowthRE = (lo + hi) / 2;
  }

  // DDM: PV of every horizon dividend plus the Gordon value at T discounted
  // back to the anchor. `D_T(1+g)/(ke−g)` alone is a value AT year T; it used
  // to be divided straight by shares, which overstated DDM by (1+g)^T in steady
  // state (+21.7% at g=4%, T=5) and ignored every dividend paid before T.
  const ddmCv = gordonCv("DDM", "equity", periods[periods.length - 1]!.cf.DividendPaid, ke, "cost of equity");
  let pvDividends = 0;
  for (let i = 1; i < periods.length; i++) {
    pvDividends += periods[i]!.cf.DividendPaid / Math.pow(rhoE, i);
  }
  const V_DDM = equityModelsBlocked || ddmCv == null ? null : pvDividends + ddmCv / discE + carvedArmStake;

  const perShare = (() => {
    if (!cfg.shares_outstanding || cfg.shares_outstanding <= 0) return undefined;
    const sh = cfg.shares_outstanding;
    // Phase J2: RE / DDM / AEG / implied-PB / implied-PE / MOS / impliedGrowth
    // all anchor on CSE — null them out when equity-side is blocked.
    // FCFF and FCFE remain meaningful: FCFF is enterprise (NOPAT - dNOA),
    // and FCFE uses dCSE only as the change between periods (the level
    // CSE_T can still be read meaningfully even if it's negative — the
    // distress signal is the user's cue).
    const rePer = equityModelsBlocked || CV_RE_3 == null
      ? null
      : ((CSE0 + pvRE + CV_RE_3 / discE + carvedArmStake) / sh);
    const reoiPer = CV_W_3 == null ? null : ((NOA0 + pvReOI + CV_W_3 / discW) - NFO0 - minorityClaim + carvedArmStake) / sh;
    const fcffPer = EV_FCFF == null ? null : (EV_FCFF - NFO0 - minorityClaim + carvedArmStake) / sh;
    const fcfePer = equityModelsBlocked || V_FCFE == null ? null : V_FCFE / sh;
    const ddmPer = V_DDM == null ? null : V_DDM / sh;
    const aegPer = equityModelsBlocked ? null : V_AEG / sh;

    const latestCSE_T = periods[periods.length - 1]!.bs.CSE;
    return {
      intrinsic_re_per_share: rePer,
      intrinsic_reoi_per_share: reoiPer,
      intrinsic_fcff_per_share: fcffPer,
      intrinsic_fcfe_per_share: fcfePer,
      intrinsic_ddm_per_share: ddmPer,
      intrinsic_aeg_per_share: aegPer,
      // On the industrial claim: its value over its own book and earnings.
      implied_pb_re: !equityModelsBlocked && rePer != null && latestCSE_T > 0
        ? (rePer * sh - carvedArmStake) / latestCSE_T
        : null,
      implied_pe_re: !equityModelsBlocked && rePer != null && periods[periods.length - 1]!.is.CNI !== 0
        ? (rePer * sh - carvedArmStake) / periods[periods.length - 1]!.is.CNI
        : null,
      margin_of_safety_re: !equityModelsBlocked && rePer != null && cfg.market_price
        ? (rePer - cfg.market_price) / cfg.market_price
        : null,
      implied_growth_rate: impliedGrowthRE ?? null,
    };
  })();

  // Per-share growth accounting
  const growthAccountingPerShare = (() => {
    if (!cfg.shares_outstanding || cfg.shares_outstanding <= 0) return undefined;
    const sh = cfg.shares_outstanding;
    if (equityModelsBlocked || V_no_growth == null || growthValue == null || growthFraction == null) {
      return {
        vNoGrowthPerShare: null,
        growthValuePerShare: null,
        growthFraction: null,
        noGrowthFraction: null,
      };
    }
    return {
      vNoGrowthPerShare: V_no_growth / sh,
      growthValuePerShare: growthValue / sh,
      growthFraction,
      noGrowthFraction: V_total !== 0 && V_total != null ? 1 - growthFraction : 0,
    };
  })();

  return {
    reSeries,
    pvRE,
    pvReOI,
    CV_RE: CV_RE_3,
    CV_ReOI: CV_W_3,
    EV_ReOI: CV_W_3 == null ? null : NOA0 + pvReOI + CV_W_3 / discW,
    // Phase J2: equity-side values nulled when latest CSE ≤ 0.
    V_RE_CV1: equityModelsBlocked ? null : CSE0 + pvRE + CV_RE_1 / discE + carvedArmStake,
    V_RE_CV2: equityModelsBlocked ? null : CSE0 + pvRE + CV_RE_2 / discE + carvedArmStake,
    V_RE_CV3: equityModelsBlocked || CV_RE_3 == null ? null : CSE0 + pvRE + CV_RE_3 / discE + carvedArmStake,
    // Enterprise→common-equity bridge: subtract net debt (NFO) AND minority
    // interest (MI0). Keeps V_ReOI_CV03/sh === intrinsic_reoi_per_share and
    // makes the RE-vs-ReOI identity a common-vs-common comparison (V_RE_* is
    // CSE-anchored common equity). EV_ReOI above stays operating-entity value.
    V_ReOI_CV01: (NOA0 + pvReOI + CV_W_1 / discW) - NFO0 - minorityClaim + carvedArmStake,
    V_ReOI_CV02: (NOA0 + pvReOI + CV_W_2 / discW) - NFO0 - minorityClaim + carvedArmStake,
    V_ReOI_CV03: CV_W_3 == null ? null : (NOA0 + pvReOI + CV_W_3 / discW) - NFO0 - minorityClaim + carvedArmStake,
    CSE0,
    NOA0,
    // The enterprise→equity bridge is taken at the ANCHOR (period 0), the date
    // every value here is discounted to. NFO_latest is the LAST period's NFO —
    // on a latest-anchored forecast that is year T, so subtracting it from an
    // anchor-dated EV mixes dates. Consumers bridge with NFO0 + MI0.
    NFO0,
    MI0,
    /** The minority claim the enterprise→common bridges subtract: its residual-income value, or MI0 at book. */
    minorityClaim,
    minorityClaimBasis: minorityValue != null ? "residual-income" as const : "book" as const,
    /** The carved lending-arm stake every equity value above adds (0 when nothing was carved). */
    carvedArmStake,
    NFO_latest,
    ke,
    kw,
    g,
    separationScore: periods[periods.length - 1]!.bs.separationScore,
    lowConfidence: periods[periods.length - 1]!.bs.separationScore < (cfg.separation_confidence_threshold ?? 70),
    equityModelsBlocked,
    equityBlockedReason,
    continuingValueGuards,
    impliedGrowthRE,
    // S-11.1: AR(1) reversion continuing values
    CV_RE_reversion,
    CV_ReOI_reversion,
    RE_phi: RE_phi.phi,
    ReOI_phi: ReOI_phi.phi,
    RE_phi_r_squared: RE_phi.r_squared,
    ReOI_phi_r_squared: ReOI_phi.r_squared,
    RE_CV_divergence,
    ReOI_CV_divergence,
    // S-17.2: Growth accounting decomposition
    V_no_growth,
    growthValue,
    growthFraction,
    growthAccountingPerShare,
    fcf: {
      fcff_series,
      fcfe_series,
      EV_FCFF,
      /** Common-equity value from FCFF: EV_FCFF − NFO0 − MI0, plus a carved stake when there is one (matches intrinsic_fcff_per_share). */
      V_FCFF_equity: EV_FCFF == null ? null : EV_FCFF - NFO0 - minorityClaim + carvedArmStake,
      V_FCFE,
      CV_FCFF,
      CV_FCFE,
    },
    ddm: {
      V_DDM,
      pvDividends,
      CV_DDM: ddmCv,
    },
    aeg: {
      aeg_series,
      V_AEG,
      implied_pe: periods[periods.length - 1]!.is.CNI !== 0 ? V_AEG / periods[periods.length - 1]!.is.CNI : null,
      normalised_pe: cni1 !== 0 ? V_AEG / cni1 : null,
    },
    perShare,
  };
}
