import { RawPeriodData } from "../types";
import { CapitalineMappingSpec } from "../mappingSpec";
import { BankQualityPeriod } from "../bankQualityIndicators";

/** Bank-specific metrics extracted from raw data */
export interface BankPeriodMetrics {
  period_end: string;

  // Balance Sheet
  totalAssets: number | null;
  totalEquity: number | null;
  /**
   * The minority's share of consolidated equity, and the equity and profit
   * that are the parent's shareholders' after it. "Total Equity" and "Profit
   * After Tax" include the minority (HDFC Bank FY2025: ₹16,359 Cr of
   * ₹5,38,148 Cr, ₹2,648 Cr of ₹73,440 Cr), so a value built on them is the
   * minority's as well as the shareholders', divided by the shareholders'
   * shares. Absent on metrics built by hand; readers fall back to the totals.
   */
  minorityInterest?: number | null | undefined;
  shareholdersEquity?: number | null | undefined;
  profitAttributable?: number | null | undefined;
  advances: number | null;       // Loan book
  /** "Loans - Long - Term" + "Loans - Short-term" as filed: the loan book where no loan-book line carries it. */
  loanLines?: number | null | undefined;
  deposits: number | null;       // Core funding
  investments: number | null;    // SLR + treasury
  /**
   * The investments schedule's own total where no investments line is filed:
   * Capitaline's bank template closes the schedule on a row labelled only
   * "Total" (HDFC Bank FY2025 1,186,472.89, SBI 2,205,601.11), and HDFC Bank,
   * ICICI, Kotak and SBI file no "Investments" line. A generic "Total" is
   * read as this only beside the schedule's component lines and where it is at
   * least their sum. Used for a bank's NIM only (ratios.ts), not as
   * `investments`: in NBFCs' pre-Ind AS years the same row is another
   * schedule's total (Shriram FY2011: 3,254 against components of 0).
   */
  investmentScheduleTotal?: number | null | undefined;
  borrowings: number | null;     // Non-deposit funding
  cashAndBalanceWithRBI: number | null;

  // P&L
  interestEarned: number | null;
  /**
   * What `interestEarned` was read from. "revenue-total" means the export
   * files no interest-income line (Capitaline's condensed consolidated NBFC
   * exports), so it is revenue from operations: NII, NIM, yield and spread
   * then include fee and other operating income.
   */
  interestIncomeBasis?: "interest-line" | "revenue-total" | null | undefined;
  interestExpended: number | null;
  nii: number | null;            // Net Interest Income (derived)
  otherIncome: number | null;    // Fee, commission, trading
  operatingExpenses: number | null;
  provisions: number | null;     // Credit cost
  pat: number | null;
  pbt: number | null;
  /** The filed tax charge, when there is one: lets PBT − tax = PAT be tested exactly. */
  taxExpense?: number | null | undefined;
  /** Dividend paid (Cr, absolute value). Sourced from CF statement. */
  dividendPaid: number | null;

  // Derived Ratios — common to bank and NBFC
  nim: number | null;            // NII / Avg Earning Assets (or Advances for NBFC)
  roa: number | null;            // PAT / Avg Total Assets
  roe: number | null;            // PAT / Avg Equity
  creditCost: number | null;     // Provisions / Avg Advances
  costToIncome: number | null;   // OpEx / (NII + Other Income)
  casaRatio: number | null;      // CASA Deposits / Total Deposits (if available)

  // Phase K — NBFC-specific funding mix (raw, sourced from mappingSpec).
  // Banks: these are typically null because banks fund through deposits.
  // NBFCs: these are the primary funding lens — leverage, NCD reliance,
  // bank-debt vs institutional-debt mix, etc.
  nonConvertibleDebentures: number | null;
  termLoansFromBanks: number | null;
  termLoansFromInstitutions: number | null;
  termLoansFromOthers: number | null;

  // Phase K — NBFC-specific derived metrics. Computed only when subtype
  // is "nbfc" or "generic-financial" (where borrowings are material).
  // For pure banks these stay null because the lens is wrong.
  /** Total Borrowings / Total Equity. Canonical NBFC gearing metric. */
  leverage: number | null;
  /** Cost of borrowings = |Interest Expended| / Avg Borrowings. NBFC-only;
   *  for banks this would mix deposits (cost-of-deposits) and borrowings. */
  costOfBorrowings: number | null;
  /** Yield on advances = Interest Earned / Avg Advances. */
  yieldOnAdvances: number | null;
  /** Spread = yieldOnAdvances - costOfBorrowings. Replaces "NIM" framing
   *  for NBFCs where the SLR-investment-adjusted NIM is meaningless. */
  spread: number | null;
  /** Debt mix at period end as fractions of borrowings (sum may be < 1
   *  when other components like commercial paper aren't separately
   *  identified by Capitaline). null when borrowings is missing. */
  debtMix: {
    ncdShare: number | null;
    bankLoanShare: number | null;
    institutionLoanShare: number | null;
    otherLoanShare: number | null;
  } | null;

  // Insurance Specific Fields (Tier 1 & Tier 2)
  premiumEarned?: number | null | undefined;
  claimsExpense?: number | null | undefined;
  policyholderFunds?: number | null | undefined;
  investmentIncome?: number | null | undefined;
  claimsRatio?: number | null | undefined;
  expenseRatio?: number | null | undefined;
  combinedRatio?: number | null | undefined;
  premiumGrowth?: number | null | undefined;
  floatToEquity?: number | null | undefined;
  investmentYield?: number | null | undefined;

  // Phase B5 — Asset-quality indicators sourced from the bank's annual
  // report (NOT Capitaline). Joined by period_end from the optional
  // sidecar `quality_indicators.json`. null when no sidecar is provided
  // or no record matches this period.
  quality: BankQualityPeriod | null;
}

// ─── Helpers ────────────────────────────────────────────────────────────────

const STATEMENT_KINDS = ["BalanceSheet", "ProfitLoss", "CashFlow"] as const;

/**
 * Validity test for an extracted raw value. We accept zero — a clean year
 * with zero provisions or zero borrowings is real data, not "missing". Only
 * null/undefined/NaN/non-finite values are rejected.
 *
 * Review C1: prior implementation also rejected `val !== 0`, which silently
 * dropped legitimate zeros (e.g., creditCost would be null instead of 0%).
 */
function isValidValue(v: unknown): v is number {
  return v != null && typeof v === "number" && Number.isFinite(v);
}

/**
 * One alias's value in a statement, or null.
 *
 * The bare key (no statement suffix) is a fallback for a line the parser could
 * not place in a statement. The parser also keeps a placed line under its bare
 * label, so a bare key whose label another statement files is that statement's
 * line, not this one's: read as a fallback, the cash flow's "Investment Income"
 * adjustment stood in for the P&L's at every financial in the library, and its
 * "Investments" (purchases in the year) for the balance-sheet investments of
 * SBI, Bajaj Finance and Muthoot Finance. (Its provisions add-back is now read
 * from the cash flow on purpose: mappingSpec provisionsCashFlowAddBack.)
 */
function valueIn(
  raw: Record<string, number | null | undefined>,
  key: string,
  statement: string,
): number | null {
  const val = raw[`${key}__${statement}`];
  if (isValidValue(val)) return val;
  const filedElsewhere = STATEMENT_KINDS.some((stmt) => stmt !== statement && raw[`${key}__${stmt}`] !== undefined);
  const baseVal = raw[key];
  return !filedElsewhere && isValidValue(baseVal) ? baseVal : null;
}

/**
 * Pick the first valid value from a list of label aliases.
 *
 * - When `statement` is supplied, only that statement is tried for each alias
 *   (then the bare key, if no other statement files the label: valueIn). This
 *   prevents cross-statement leakage, where a bank PL "Other Income" miss
 *   would silently fall back to a BalanceSheet value with the same string
 *   label (review C2).
 * - When `statement` is omitted, all statements are tried in BS → PL → CF order.
 */
function pickValue(
  raw: Record<string, number | null | undefined>,
  keys: readonly string[],
  statement?: string | undefined,
): number | null {
  for (const key of keys) {
    if (statement) {
      const val = valueIn(raw, key, statement);
      if (val != null) return val;
      continue;
    }
    for (const stmt of STATEMENT_KINDS) {
      const val = raw[`${key}__${stmt}`];
      if (isValidValue(val)) return val;
    }
    // Bare key (no statement suffix) as final fallback. Mapping spec keys
    // sometimes appear without a statement when the parser cannot classify.
    const baseVal = raw[key];
    if (isValidValue(baseVal)) return baseVal;
  }
  return null;
}

/**
 * The first alias with a non-zero value in the statement, else the first one
 * filed at zero. For a line Capitaline files under alternative labels, the
 * unused label is sometimes an explicit 0 beside the one in use: Shriram
 * Finance files "Investments: 0" beside "Total Investments" (FY2025: 15,585.34)
 * in every year from FY2018, and Cholamandalam in six. A field whose zero is
 * real data (provisions in a clean year) keeps pickValue.
 */
function pickFirstNonZero(
  raw: Record<string, number | null | undefined>,
  keys: readonly string[],
  statement: string,
): number | null {
  let zero: number | null = null;
  for (const key of keys) {
    const val = valueIn(raw, key, statement);
    if (val == null) continue;
    if (val !== 0) return val;
    zero ??= val;
  }
  return zero;
}

/**
 * pickValue for a line filed in both asset blocks. Pre-Ind AS NBFC balance
 * sheets file the loan book twice, non-current then current "Total Loans
 * Given" (Bajaj Finance FY16: 24,778.55 + 18,493.68); the parser keeps the
 * current row as "<label> - Current Assets" wherever the plain key already
 * holds the non-current one. Reading only the plain key halved the book and
 * doubled NIM. The book is the alias read plus its own current twin.
 */
function pickWithCurrentTwin(
  raw: Record<string, number | null | undefined>,
  keys: readonly string[],
  statement: string,
): number | null {
  for (const key of keys) {
    const filed = valueIn(raw, key, statement);
    if (filed == null) continue;
    const current = valueIn(raw, `${key} - Current Assets`, statement);
    return filed + (current ?? 0);
  }
  return null;
}

export function avg(a: number | null, b: number | null): number | null {
  // M5: when one value is null, return the non-null value as a point estimate
  // rather than silently degrading to null. This preserves ratio computation
  // for the first period of a new data series (prev is null for period 0).
  if (a == null && b == null) return null;
  if (a == null) return b;
  if (b == null) return a;
  return (a + b) / 2;
}

/**
 * Strict sum: returns null if any operand is null. Use this for ratio
 * denominators (e.g., earning assets = advances + investments) where
 * mixing null with zero would inflate the numerator-side ratio (review C3).
 */
export function sumStrict(a: number | null, b: number | null): number | null {
  if (a == null || b == null) return null;
  return a + b;
}

/**
 * Lenient sum: treats null as zero. Use for income-statement combinations
 * where one missing line item should not block the whole calculation
 * (e.g., total income = NII + Other Income — if other income is genuinely
 * absent we still want NII alone to drive cost-to-income).
 */
export function sumLenient(a: number | null, b: number | null): number | null {
  if (a == null && b == null) return null;
  return (a ?? 0) + (b ?? 0);
}

// ─── Extraction ─────────────────────────────────────────────────────────────

/**
 * Extract bank metrics from a single period's raw data.
 * All label lookups go through CapitalineMappingSpec.bankBalanceSheet /
 * bankProfitLoss so there is a single source of truth for label aliases.
 */
export function extractBankMetrics(period: RawPeriodData): BankPeriodMetrics {
  const raw = period.raw_metric_values ?? {};
  const bs = CapitalineMappingSpec.bankBalanceSheet;
  const pl = CapitalineMappingSpec.bankProfitLoss;

  // Balance Sheet
  const totalAssets        = pickValue(raw, bs.totalAssets,         "BalanceSheet");
  const totalEquity        = pickValue(raw, bs.totalEquity,         "BalanceSheet");
  const minorityInterest   = pickValue(raw, CapitalineMappingSpec.balanceSheet.minorityInterest, "BalanceSheet");
  const shareholdersEquity = totalEquity != null ? totalEquity - Math.max(0, minorityInterest ?? 0) : null;
  const advances           = pickWithCurrentTwin(raw, bs.advances,  "BalanceSheet");
  const deposits           = pickValue(raw, bs.deposits,            "BalanceSheet");
  const investments        = pickFirstNonZero(raw, bs.investments,  "BalanceSheet");
  const investmentComponents = sumLenient(
    sumLenient(pickValue(raw, bs.investmentsGovernment, "BalanceSheet"), pickValue(raw, bs.investmentsBonds, "BalanceSheet")),
    pickValue(raw, bs.investmentsOther, "BalanceSheet"),
  );
  const scheduleTotal = pickValue(raw, bs.investmentScheduleTotal, "BalanceSheet");
  const investmentScheduleTotal = investments == null && investmentComponents != null && investmentComponents > 0
    && scheduleTotal != null && scheduleTotal >= investmentComponents
    ? scheduleTotal
    : null;
  // A filed total of exactly 0 beside non-zero long- and short-term
  // borrowings is an export artifact, not zero borrowings: Capitaline's NBFC
  // exports carry an explicit "Borrowings = 0" next to the real lines
  // (Cholamandalam FY19-25, Shriram Finance FY18-25). Read as filed it zeroed
  // the funding side, defeated the NBFC fallback below, and failed
  // bank-liability-coverage at 80-89%. An absent total stays absent.
  const loanLines = sumLenient(
    pickValue(raw, bs.loansLongTerm, "BalanceSheet"),
    pickValue(raw, bs.loansShortTerm, "BalanceSheet"),
  );
  const borrowingsFiled    = pickValue(raw, bs.borrowings,          "BalanceSheet");
  const borrowingComponents = sumLenient(
    pickValue(raw, bs.longTermBorrowings, "BalanceSheet"),
    pickValue(raw, bs.shortTermBorrowings, "BalanceSheet"),
  );
  const borrowings = borrowingsFiled === 0 && borrowingComponents != null && borrowingComponents > 0
    ? borrowingComponents
    : borrowingsFiled;
  const cashAndBalanceWithRBI = pickValue(raw, bs.cashAndBalanceWithRBI, "BalanceSheet");

  // CASA sub-components — demand (current) + savings deposits.
  // casaRatio is derived here when Capitaline provides the breakdown;
  // it may be overwritten later by the quality sidecar join if a more
  // precise figure is available there.
  const demandDeposits  = pickValue(raw, bs.demandDeposits,  "BalanceSheet");
  const savingsDeposits = pickValue(raw, bs.savingsDeposits, "BalanceSheet");
  // CASA = (demand + savings) / total deposits.
  // Capitaline bank BS (HDFC, ICICI) only exposes current accounts ("in Current Accounts")
  // without a savings sub-line. Allow partial CASA when only one component is available.
  const casaDeposits =
    demandDeposits != null && savingsDeposits != null ? demandDeposits + savingsDeposits
    : demandDeposits != null ? demandDeposits
    : savingsDeposits != null ? savingsDeposits
    : null;
  const casaRatioRaw: number | null =
    casaDeposits != null && deposits != null && deposits > 0
      ? casaDeposits / deposits
      : null;

  // Phase K — NBFC funding mix breakdown
  const nonConvertibleDebentures   = pickValue(raw, bs.nonConvertibleDebentures,   "BalanceSheet");
  const termLoansFromBanks         = pickValue(raw, bs.termLoansFromBanks,         "BalanceSheet");
  const termLoansFromInstitutions  = pickValue(raw, bs.termLoansFromInstitutions,  "BalanceSheet");
  const termLoansFromOthers        = pickValue(raw, bs.termLoansFromOthers,        "BalanceSheet");

  // Insurance raw fields
  const policyholderFunds          = pickValue(raw, bs.policyholderFunds,          "BalanceSheet");

  // P&L
  const interestEarned     = pickValue(raw, pl.interestIncome,      "ProfitLoss");
  const interestAlias = pl.interestIncome.find((key) => valueIn(raw, key, "ProfitLoss") != null);
  const interestIncomeBasis = interestAlias == null
    ? null
    : (pl.revenueTotalAliases as readonly string[]).includes(interestAlias) ? "revenue-total" as const : "interest-line" as const;
  const interestExpended   = pickValue(raw, pl.interestExpended,    "ProfitLoss");
  const otherIncome        = pickValue(raw, pl.otherIncome,         "ProfitLoss");
  let   operatingExpenses  = pickValue(raw, pl.operatingExpenses,   "ProfitLoss");
  const provisions         = pickValue(raw, pl.provisions,          "ProfitLoss")
    ?? pickValue(raw, pl.provisionsCashFlowAddBack, "CashFlow")
    ?? pickValue(raw, pl.provisionComponents, "ProfitLoss");
  const pat                = pickValue(raw, pl.profitAfterTax,      "ProfitLoss");
  // Filed by every library lender and insurer: PAT less the minority's share,
  // plus associates' (Kotak, Shriram file it above PAT for that reason).
  const profitAttributable = pickValue(raw, pl.profitAttributableToShareholders, "ProfitLoss") ?? pat;
  const pbt                = pickValue(raw, pl.profitBeforeTax,     "ProfitLoss");
  const taxExpense         = pickValue(raw, pl.taxExpense,          "ProfitLoss");

  // Phase D2 — NBFC operating-expenses fallback. Bajaj/Cholamandalam/Muthoot
  // report separate IndAS line items (Employee Benefits + Other Expenses +
  // Depreciation) instead of a single "Operating Expenses" headline. Bank-
  // specific labels above don't match — without this fallback costToIncome
  // stays null and renders as 0 in the UI. Note: pickValue returns 0 (not
  // null) when Capitaline has the bank-label row but with a zero value
  // (universal label universe), so we trigger on `null OR 0`. We use the
  // industrial profitLoss aliases directly because they match Bajaj's
  // exact label names.
  //
  // X-Detail P&L fix: In the X-Detail format, "Other Expenses" includes
  // "Provision for Doubtful Loan / Deposit / Advances" as a sub-item.
  // Provisions are NOT operating expenses — they're credit costs. When
  // provisions is separately identifiable (non-null, non-zero), subtract
  // it from "Other Expenses" to get true operating expenses. This brings
  // cost-to-income from ~62% (with provisions) to ~33-40% (without).
  if (operatingExpenses == null || operatingExpenses === 0) {
    const indPL = CapitalineMappingSpec.profitLoss;
    const employeeExp     = pickValue(raw, indPL.employeeExpense,        "ProfitLoss");
    let   otherExp        = pickValue(raw, indPL.otherExpenses,          "ProfitLoss");
    const depAmort        = pickValue(raw, indPL.depreciationAmortization, "ProfitLoss");

    // Subtract provisions from "Other Expenses" when separately identifiable.
    // In X-Detail P&L, "Provision for Doubtful Loan / Deposit / Advances"
    // sits INSIDE "Other Expenses" but is a credit cost, not an opex item.
    if (otherExp != null && otherExp !== 0 && provisions != null && provisions !== 0) {
      otherExp = otherExp - Math.abs(provisions);
    }

    // Need at least two of three to consider this a meaningful sum
    const present = [employeeExp, otherExp, depAmort].filter(v => v != null && v !== 0).length;
    if (present >= 2) {
      operatingExpenses = (employeeExp ?? 0) + (otherExp ?? 0) + (depAmort ?? 0);
    }
  }

  // Cash Flow — dividend paid (for payout ratio derivation in DDM/RI models)
  const cf = CapitalineMappingSpec.cashFlow;
  const dividendPaidRaw    = pickValue(raw, cf.dividendPaid,        "CashFlow");
  const dividendPaid       = dividendPaidRaw != null ? Math.abs(dividendPaidRaw) : null;

  // Insurance P&L fields
  const premiumEarned      = pickValue(raw, pl.premiumEarned,      "ProfitLoss");
  const claimsExpense      = pickValue(raw, pl.claimsExpense,      "ProfitLoss");
  const investmentIncome   = pickValue(raw, pl.investmentIncome,   "ProfitLoss");

  // NII = Interest Earned − |Interest Expended|.
  // Sign sanity check: a going-concern bank must have NII > 0 and < interestEarned
  // (interest paid on deposits/borrowings cannot exceed interest earned on advances).
  // If a parser ever delivers sign-flipped values (interestEarned < 0), the math
  // would silently produce negative NII; we set it to null instead so downstream
  // ratios are blocked rather than misleading (review W7).
  let nii: number | null = null;
  if (interestEarned != null && interestExpended != null) {
    if (interestEarned > 0) {
      nii = interestEarned - Math.abs(interestExpended);
      // Reject negative NII (interest paid > interest earned — bad data).
      // Note: nii > interestEarned is impossible here since interestExpended
      // is always non-negative after Math.abs, so that branch is omitted.
      if (nii < 0) nii = null;
    }
    // else: interestEarned <= 0 is sign-flipped raw data; leave NII null
  }

  return {
    period_end: period.period_end,
    totalAssets,
    totalEquity,
    minorityInterest,
    shareholdersEquity,
    profitAttributable,
    advances,
    loanLines,
    deposits,
    investments,
    investmentScheduleTotal,
    borrowings,
    cashAndBalanceWithRBI,
    interestEarned,
    interestIncomeBasis,
    interestExpended,
    nii,
    otherIncome,
    operatingExpenses,
    provisions,
    pat,
    pbt,
    taxExpense,
    dividendPaid,
    nim: null,
    roa: null,
    roe: null,
    creditCost: null,
    costToIncome: null,
    // Capitaline-derived CASA ratio (demand + savings / total deposits).
    // null when Capitaline does not break out deposit sub-types.
    // May be overwritten by quality sidecar join below if sidecar has a value.
    casaRatio: casaRatioRaw,
    // Phase K — NBFC funding mix (raw)
    nonConvertibleDebentures,
    termLoansFromBanks,
    termLoansFromInstitutions,
    termLoansFromOthers,
    // Phase K — NBFC derived (computed in computeBankRatios)
    leverage: null,
    costOfBorrowings: null,
    yieldOnAdvances: null,
    spread: null,
    debtMix: null,
    // Insurance raw and derived
    policyholderFunds,
    premiumEarned,
    claimsExpense,
    investmentIncome,
    claimsRatio: null,
    expenseRatio: null,
    combinedRatio: null,
    premiumGrowth: null,
    floatToEquity: null,
    investmentYield: null,
    // Phase B5 — populated post-extraction by the join in processBankData
    quality: null,
  };
}
