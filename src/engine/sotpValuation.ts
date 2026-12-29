import { ValuationSectorTemplate } from "./types";
import { VALUATION_SECTOR_TEMPLATES } from "./valuationSectorTemplates";

/**
 * Exact consolidated anchor required by the SOTP formula. `is.OI` is the
 * recast's operating income, which is already after tax (CNI + after-tax NFE
 * + MII), so it is NOPAT as it stands.
 */
export interface SotpValuationAnchorInput {
  readonly bs: { readonly NOA: number };
  readonly is: { readonly OI: number };
}

/** Definition of a single business segment for SOTP valuation. */
export interface SegmentDefinition {
  name: string;
  /** Share of consolidated operating profit / EBIT (0-1). */
  operatingProfitShare: number;
  /** Optional revenue share (0-1) for context. */
  revenueShare?: number | undefined;
  /** Sector template to use for this segment's valuation. */
  sectorTemplate: Exclude<ValuationSectorTemplate, "auto">;
  /** Optional override: terminal growth rate for this segment. */
  terminalGrowthOverride?: number | undefined;
  /** Optional override: fade speed (higher = faster mean reversion). */
  growthFadeAlphaOverride?: number | undefined;
  /** Optional: actual segment assets (₹ Cr) for NOA allocation. */
  segmentAssets?: number | undefined;
  /** Optional: sector risk adjustment, added to the operating cost of capital (e.g. 0.02 = +2%). */
  keAdjustment?: number | undefined;
}

/** One segment's standalone valuation output. */
export interface SegmentValue {
  name: string;
  operatingProfit: number;
  allocatedNOA: number;
  sectorTemplateId: string;
  /** The segment's growth band rate; its value assumes it only when `growthCredited`. */
  terminalGrowth: number;
  impliedMultiple: number | null;
  segmentValue: number;
  /** The rate the segment is discounted at: the operating cost of capital plus its sector adjustment. */
  segmentKw: number;
  /** True when growing at `terminalGrowth` is worth more than not growing, and the value assumes it. */
  growthCredited: boolean;
}

/** Full SOTP result. */
export interface SOTPResult {
  segments: SegmentValue[];
  operatingSum: number;
  conglomerateDiscountPct: number;
  discountedSum: number;
  unallocatedNOA: number;
  totalEnterpriseValue: number;
  explanation: string[];
}

/** Estimate a conglomerate discount based on segment diversity.
 *  Empirical evidence: Indian conglomerates trade at 5-15% discount.
 *  More diverse segments → higher discount.
 */
export function estimateConglomerateDiscount(
  segments: SegmentDefinition[],
): { discount: number; rationale: string } {
  if (segments.length <= 1) {
    return { discount: 0, rationale: "Single segment — no conglomerate discount." };
  }

  // Count distinct sector templates as a diversity proxy
  const distinctTemplates = new Set(segments.map((s) => s.sectorTemplate));
  const shareWeights = segments.map((s) => s.operatingProfitShare);
  const maxShare = Math.max(...shareWeights);

  // Base discount scales with diversification complexity
  let discount = 0;
  if (distinctTemplates.size >= 4) {
    discount = 0.12;
  } else if (distinctTemplates.size >= 3) {
    discount = 0.08;
  } else if (distinctTemplates.size >= 2) {
    discount = 0.05;
  }

  // Higher dominance by one segment reduces discount
  if (maxShare > 0.7) {
    discount *= 0.6;
  } else if (maxShare > 0.5) {
    discount *= 0.8;
  }

  const rationale =
    segments.length <= 1
      ? "Single segment — no conglomerate discount."
      : `${segments.length} segments across ${distinctTemplates.size} distinct sectors` +
        (maxShare > 0.5
          ? `, with dominant segment at ${(maxShare * 100).toFixed(0)}% — discount moderated`
          : ", broadly balanced — full discount applied") +
        ".";

  return { discount, rationale };
}

/**
 * At or below this rate a segment has no rate to capitalise at: it is not
 * valued, and its `segmentValue` is recorded as 0.
 */
export const MIN_SEGMENT_KW = 0.01;

/**
 * Build a SOTP valuation from segment definitions and consolidated data.
 *
 * `kw` is the operating cost of capital. Each segment value is an operating
 * (enterprise) value, bridged to common equity later by net debt and the
 * minority's claim, so it is discounted at the rate operating flows carry, not
 * at the cost of equity (S-9.4C).
 */
export function buildSOTPValuation(
  latest: SotpValuationAnchorInput,
  segments: SegmentDefinition[],
  kw: number,
): SOTPResult {
  const totalOP = latest.is.OI;
  const totalNOA = latest.bs.NOA;

  // Check if any segments have actual asset data for NOA allocation
  const hasSegmentAssets = segments.some(s => s.segmentAssets != null && s.segmentAssets > 0);
  const totalSegmentAssets = hasSegmentAssets
    ? segments.reduce((sum, s) => sum + (s.segmentAssets ?? 0), 0)
    : 0;

  const segmentValues: SegmentValue[] = segments.map((seg) => {
    // The segment's share of the recast's operating income, which is already
    // after tax. It was multiplied by (1 − tax rate) again here, so every
    // segment was valued on about three quarters of its NOPAT, and its RONIC
    // read low enough that growth often fell to the no-growth branch below.
    const nopat = totalOP * seg.operatingProfitShare;

    // Phase C5: use actual segment assets when available, else proportional allocation
    const allocatedNOA = hasSegmentAssets && totalSegmentAssets > 0
      ? (seg.segmentAssets ?? 0) / totalSegmentAssets * totalNOA
      : totalNOA * seg.operatingProfitShare;

    const template = VALUATION_SECTOR_TEMPLATES[seg.sectorTemplate];
    const g = seg.terminalGrowthOverride ?? template.terminalGrowthCap;

    // Phase C5: the sector's risk adjustment, on the operating cost of capital.
    const segmentKw = kw + (seg.keAdjustment ?? 0);

    // Value-driver Gordon growth (McKinsey form), consistent with
    // terminalEconomics.ts (reinvestmentRate = g / RONIC):
    //   V = NOPAT0 · (1 − g/RONIC) · (1+g) / (kw − g)
    // The prior `NOPAT0 / (ke − g)` granted growth for free — it discounted at
    // (ke − g) but charged no reinvestment, and used the CURRENT flow (CF0)
    // rather than next year's (CF1 = CF0·(1+g)). Sustaining growth g requires
    // reinvesting g/RONIC of NOPAT, so only (1 − g/RONIC) is distributable.
    // RONIC = the segment's steady-state after-tax return on its operating
    // assets (new capital earns what existing capital earns).
    const ronic = allocatedNOA > 0 ? nopat / allocatedNOA : null;
    const denom = segmentKw - g;
    // The segment is worth the better of growing at g and not growing: the
    // value-driver form at g, or at g = 0, which is NOPAT/kw. Growth is credited
    // where it is worth more than not growing. Because the growth form takes
    // next year's flow, NOPAT·(1+g), that break-even sits a little below kw:
    // RONIC 11.97% at kw 13% and g 4%. Taking the growth form only above kw
    // would put a (1+g) jump at kw; the better-of rule has none, so the value
    // rises continuously with RONIC. The growth form alone was taken whenever
    // RONIC > g, and the no-growth value below g, so the value fell to nothing
    // as RONIC came down to g and jumped back to NOPAT/kw beneath it: a segment
    // earning less was worth more. Grasim's cement (RONIC 4.47% against g 4%)
    // was ₹5,602 Cr, where at 3.9% it would have been ₹36,262 Cr. Growth the
    // segment cannot fund (RONIC ≤ g) or its rate cannot carry (kw − g within a
    // point) has no growth form and takes the no-growth value, as before. A thin
    // spread used to null the segment, which the sum then read as ₹0: Tata
    // Steel's Neelachal Ispat, at 5.9% against 7% growth.
    let segmentVal: number | null;
    let growthCredited = false;
    if (segmentKw <= MIN_SEGMENT_KW) {
      // No rate to capitalise at.
      segmentVal = null;
    } else if (nopat <= 0) {
      // No positive operating income to capitalise — preserve prior behaviour
      // (negative/zero value, null implied multiple).
      segmentVal = nopat / segmentKw;
    } else {
      const noGrowth = nopat / segmentKw;
      const growing = denom > 0.01 && ronic != null && ronic > g && g > 0
        ? (nopat * (1 - g / ronic) * (1 + g)) / denom // FCF0 · (1+g): CF1 in the numerator
        : null;
      growthCredited = growing != null && growing > noGrowth;
      segmentVal = growthCredited ? growing : noGrowth;
    }
    const impliedMultiple = segmentVal != null && nopat > 0 ? segmentVal / nopat : null;

    return {
      name: seg.name,
      operatingProfit: nopat,
      allocatedNOA,
      sectorTemplateId: seg.sectorTemplate,
      terminalGrowth: g,
      impliedMultiple,
      segmentValue: segmentVal ?? 0,
      segmentKw,
      growthCredited,
    };
  });

  const operatingSum = segmentValues.reduce((s, sv) => s + sv.segmentValue, 0);

  const { discount, rationale } = estimateConglomerateDiscount(segments);
  const discountedSum = operatingSum * (1 - discount);

  // Any NOA not captured by segment allocations
  const allocatedNOATotal = segmentValues.reduce((s, sv) => s + sv.allocatedNOA, 0);
  const unallocatedNOA = totalNOA - allocatedNOATotal;
  const totalEV = discountedSum + unallocatedNOA;

  const explanation: string[] = [
    `SOTP across ${segments.length} segment(s) using consolidated EBIT allocation.`,
    ...segmentValues.map(
      (sv) =>
        `${sv.name}: OP ${sv.operatingProfit.toFixed(0)} (${sv.sectorTemplateId}, ${sv.growthCredited ? `g=${(sv.terminalGrowth * 100).toFixed(1)}%` : "no growth"}) → ${sv.segmentValue.toFixed(0)}${sv.impliedMultiple ? ` (~${sv.impliedMultiple.toFixed(1)}x OP)` : ""}`,
    ),
    `Sum-of-parts: ${operatingSum.toFixed(0)}`,
    `Conglomerate discount: ${(discount * 100).toFixed(1)}% — ${rationale}`,
    `After discount: ${discountedSum.toFixed(0)}`,
    ...(unallocatedNOA !== 0 ? [`Unallocated NOA: ${unallocatedNOA.toFixed(0)}`] : []),
    `Total EV (SOTP): ${totalEV.toFixed(0)}`,
  ];

  return {
    segments: segmentValues,
    operatingSum,
    conglomerateDiscountPct: discount,
    discountedSum,
    unallocatedNOA,
    totalEnterpriseValue: totalEV,
    explanation,
  };
}

/** Common SOTP presets for well-known Indian conglomerates. */
export const SOTP_PRESETS: Record<string, SegmentDefinition[]> = {
  ITC: [
    {
      name: "Cigarettes",
      operatingProfitShare: 0.60,
      revenueShare: 0.28,
      sectorTemplate: "consumer-staples",
    },
    {
      name: "FMCG — Others",
      operatingProfitShare: 0.20,
      revenueShare: 0.32,
      sectorTemplate: "consumer-staples",
    },
    {
      name: "Agribusiness",
      operatingProfitShare: 0.10,
      revenueShare: 0.24,
      sectorTemplate: "commodities",
    },
    {
      name: "Hotels",
      operatingProfitShare: 0.05,
      revenueShare: 0.08,
      sectorTemplate: "services",
    },
    {
      name: "Paperboard & Packaging",
      operatingProfitShare: 0.05,
      revenueShare: 0.08,
      sectorTemplate: "industrials",
    },
  ],
  "Reliance Industries": [
    {
      name: "O2C (Oil-to-Chemicals)",
      operatingProfitShare: 0.35,
      revenueShare: 0.55,
      sectorTemplate: "commodities",
    },
    {
      name: "Digital Services (Jio)",
      operatingProfitShare: 0.30,
      revenueShare: 0.18,
      sectorTemplate: "services",
    },
    {
      name: "Retail",
      operatingProfitShare: 0.15,
      revenueShare: 0.20,
      sectorTemplate: "retail",
    },
    {
      name: "Oil & Gas (E&P)",
      operatingProfitShare: 0.12,
      revenueShare: 0.04,
      sectorTemplate: "commodities",
    },
    {
      name: "Financial Services & Others",
      operatingProfitShare: 0.08,
      revenueShare: 0.03,
      sectorTemplate: "services",
    },
  ],
};
