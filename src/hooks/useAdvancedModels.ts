import { useMemo } from "react";
import type { RecastPeriod, EngineConfig } from "../engine/types";
import type { AllSegmentData } from "../engine/segmentParser";
import type { LiveMarketDataSnapshot } from "../engine/marketData";
import { analyzeFadeRate, type FadeRateAnalysis } from "../engine/fadeRateEngine";
import { decomposeSegmentRNOA, type SegmentRNOADecomposition } from "../engine/segmentRNOAEngine";
import { computePenmanExpectedReturn, type PenmanExpectedReturn } from "../engine/penmanExpectedReturn";
import { computeERI, type ERIResult } from "../engine/earningsReliabilityIndex";
import { computeReverseDCF, reverseDcfPriceDate, yearEndPriceBasis, type PriceBasis, type ReverseDCFResult } from "../engine/reverseDCF";
import { computeAccountingAnchor, type AccountingAnchorResult } from "../engine/accountingAnchor";
import { analyzeCapitalAllocation, measureConglomerateDiscount, detectTransferPricingDistortion, type CapitalAllocationResult, type ConglomerateDiscountResult, type TransferPricingFlag } from "../engine/capitalAllocationEngine";
import { computeMertonCredit, computeRegimeConditionalValuation, type MertonCreditResult, type RegimeConditionalResult } from "../engine/mertonRegimeEngine";
import { resolveCostOfCapitalFromConfig } from "../engine/costOfCapital";

export interface AdvancedModelsResult {
  fadeRate: FadeRateAnalysis | null;
  eri: ERIResult | null;
  segmentRNOA: SegmentRNOADecomposition | null;
  penmanReturn: PenmanExpectedReturn | null;
  reverseDCF: ReverseDCFResult | null;
  accountingAnchor: AccountingAnchorResult | null;
  capitalAllocation: CapitalAllocationResult | null;
  conglomerateDiscount: ConglomerateDiscountResult | null;
  transferPricing: TransferPricingFlag[];
  mertonCredit: MertonCreditResult | null;
  regimeValuation: RegimeConditionalResult | null;
  /**
   * The price the market-facing models set against the latest year-end's
   * fundamentals: the quote, and the quote brought back to that year-end.
   */
  priceBasis: PriceBasis | null;
  /** The price basis the conglomerate discount used: null when its segments are not of the recast's latest year, and it took the quote. */
  segmentPriceBasis: PriceBasis | null;
}

interface Props {
  data: RecastPeriod[];
  config: EngineConfig;
  segmentData?: AllSegmentData | null | undefined;
  marketData?: LiveMarketDataSnapshot | null | undefined;
  shares?: number | null | undefined;
}

export default function useAdvancedModels({ data, config, segmentData, marketData, shares }: Props): AdvancedModelsResult {
  const capitalCostResult = useMemo(() => resolveCostOfCapitalFromConfig({
    config,
    current: data.at(-1) ?? null,
    previous: data.at(-2) ?? null,
    // Only a rate the snapshot actually carried, and only the rate's own
    // observation date. `?? config.risk_free_rate` made the resolver label an
    // engine constant "Pinned market snapshot" — a market attribution for a
    // number no market produced — and `?? fetchedAt` dated the rate by when the
    // HTTP call ran. The value is unchanged: with no snapshot the resolver falls
    // through to the same constant via the branch that says so. Matches
    // valuationCommandCenter/core.ts and analysisCase/assumptionResolution.ts.
    riskFreeRate: marketData?.riskFreeRate ?? undefined,
    marketAsOf: marketData?.rateAsOf ?? null,
  }), [config, data, marketData]);
  const costOfCapital = capitalCostResult.ke;
  const price = marketData?.price ?? config.market_price ?? null;
  const sharesOut = shares ?? null;
  const bizSegments = segmentData?.business ?? null;
  const companyType = config.company_type ?? undefined;

  // Layer 1: Quality & Signal (no market data needed)
  const eri = useMemo(() => data.length >= 3 ? computeERI(data) : null, [data]);

  const fadeRate = useMemo(
    () => data.length >= 4 ? analyzeFadeRate(data, costOfCapital, companyType, bizSegments) : null,
    [data, costOfCapital, companyType, bizSegments],
  );

  const omega = fadeRate?.firm.omega ?? 0.55;

  const mertonCredit = useMemo(
    () => data.length >= 2 ? computeMertonCredit(data) : null,
    [data],
  );

  // Layer 2: Segment Intelligence (needs segment data)
  const segmentRNOA = useMemo(
    () => bizSegments ? decomposeSegmentRNOA(bizSegments, costOfCapital) : null,
    [bizSegments, costOfCapital],
  );

  const capitalAllocation = useMemo(
    () => bizSegments ? analyzeCapitalAllocation(bizSegments, costOfCapital) : null,
    [bizSegments, costOfCapital],
  );

  const transferPricing = useMemo(
    () => bizSegments ? detectTransferPricingDistortion(bizSegments) : [],
    [bizSegments],
  );

  // Layer 3: Market-Facing (needs price + shares)
  // Each of these sets the price against the latest year-end's book, NOA,
  // RNOA or segment values, so a quoted price is brought back to that date at
  // ke first, as the command center does (#576). A quote with no date of its
  // own is dated by when it was fetched (readModel.ts, synthesis.ts). A typed
  // price (config.market_price) has no date and is used as it is.
  const priceAsOf = marketData?.price != null ? marketData.priceAsOf ?? marketData.fetchedAt ?? null : null;
  const priceTerms = useMemo(
    () => price != null ? reverseDcfPriceDate(data, priceAsOf, sharesOut, costOfCapital) : undefined,
    [data, price, priceAsOf, sharesOut, costOfCapital],
  );
  const priceBasis = useMemo(() => yearEndPriceBasis(price, priceTerms), [price, priceTerms]);
  const yearEndPrice = priceBasis?.yearEnd ?? null;

  const penmanReturn = useMemo(
    () => yearEndPrice != null && sharesOut != null && sharesOut > 0
      ? computePenmanExpectedReturn(data, costOfCapital, omega, yearEndPrice, sharesOut)
      : null,
    [data, costOfCapital, omega, yearEndPrice, sharesOut],
  );

  const reverseDCF = useMemo(
    () => price != null && sharesOut != null && sharesOut > 0
      ? computeReverseDCF(data, costOfCapital, omega, price, sharesOut, priceTerms)
      : null,
    [data, costOfCapital, omega, price, sharesOut, priceTerms],
  );

  const accountingAnchor = useMemo(
    () => yearEndPrice != null && sharesOut != null && sharesOut > 0
      ? computeAccountingAnchor(data, costOfCapital, omega, yearEndPrice, sharesOut)
      : null,
    [data, costOfCapital, omega, yearEndPrice, sharesOut],
  );

  // The segment values are the segment file's latest year, which need not be
  // the recast's. Only when it is does the year-end price set against them;
  // otherwise the quote is used as it is, and the panel adds no date note.
  const segmentsAtYearEnd = bizSegments != null && data.length > 0
    && bizSegments.years[0]?.replace(/\D/g, "") === data[data.length - 1]!.period_end.slice(0, 4);
  const segmentPriceBasis = segmentsAtYearEnd ? priceBasis : null;
  const segmentPrice = segmentPriceBasis?.yearEnd ?? price;
  const conglomerateDiscount = useMemo(
    () => bizSegments && segmentPrice != null && sharesOut != null && sharesOut > 0
      ? measureConglomerateDiscount(bizSegments, segmentPrice, sharesOut)
      : null,
    [bizSegments, segmentPrice, sharesOut],
  );

  const regimeValuation = useMemo(
    () => sharesOut != null && sharesOut > 0
      ? computeRegimeConditionalValuation(data, costOfCapital, omega, sharesOut)
      : null,
    [data, costOfCapital, omega, sharesOut],
  );

  return {
    fadeRate,
    eri,
    segmentRNOA,
    penmanReturn,
    reverseDCF,
    accountingAnchor,
    capitalAllocation,
    conglomerateDiscount,
    transferPricing,
    mertonCredit,
    regimeValuation,
    priceBasis,
    segmentPriceBasis,
  };
}
