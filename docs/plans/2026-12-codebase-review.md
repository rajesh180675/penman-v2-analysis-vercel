# Codebase review and strengthening plan (December 2026)

Status: in progress. Started at scorecard 8.7/10 (`docs/valuation-maturity-scorecard.md`).

This records what a whole-codebase review found, what has been fixed, and what is queued, in the order it will be done. Each finding names the file and line where the defect was found, the mechanism, and what a fix has to show.

## How the review was run

Five reviewers each read one area end to end. The areas were:

- financial-institution valuation (`src/engine/bankValuation/`, `src/engine/bankPipeline/`);
- core industrial valuation (`src/engine/valuationCommandCenter/`, `src/engine/valuation/`);
- parsing, recast and the rigor gates;
- the UI (`src/next/`, `src/components/`);
- the libraries, API handlers and scripts (`src/lib/`, `api/`, `server/`, `scripts/`).

Each finding is checked against the code and measured before it is fixed. Findings that do not survive that check move to "Reviewed and not changed", with the reason. Queued items below are as reported and not yet measured.

## Fixed

| PR | Area | Defect and fix |
|---|---|---|
| #568 | Market packs | The India 10Y G-Sec pin was refreshed to 7.27% at 2026-12-24, ahead of the lint lapse. |
| #569 | Security | Fixes in `api/audit/` and `server/`: artifact reads stay inside their run directory (`artifacts.js`). The run inspector returns 404 when it is disabled. Prune measures a run's age from its newest blob. Monitor GETs use the read secret and POSTs the write secret. Market-cache paths reject `..` and non-symbol characters (`server/store/fsStore.ts`). |
| #570 | Market data | The bare symbol "LT" resolved to HDFC Life through a substring match. A known symbol now passes through, and partial matching is whole-word (`scripts/sync-tickers.cjs`, `nseSymbolRegistry.ts`). |
| #571 | Sector-native cases | The cyclical, utility and telecom cases now value at the run's ke, kw, g, minority claim and stake. Their own arithmetic was also fixed: scale is the latest sales, telecom net debt excludes leases, and tax is charged after D&A. |
| #572 | Scorecard | Two scorecard families were fixed numbers. Workbook is now the share of rows with complete reviewer-pack evidence. Engineering is now CALC_ERROR-free share plus pack and catalog freshness, measured by the same functions CI lints with. |
| #573 | Registry persistence | A tab whose registry read failed wrote without a version, an unconditional replace that dropped other tabs' companies; it now reads and merges first, and does not write if the read fails. A merged record also paired one run's data with another run's envelope; data and envelope now come from the same run. Review then found three more defects, all fixed in the PR: the merge a recovery wrote never reached local state; taking it in could overwrite an edit made meanwhile; and an unchanged merge rescheduled syncs, so two tabs could loop. |
| #574 | FI valuation | Each item below was a separate defect. |
| | | **Minority interest.** Filed Total Equity includes minority interest (HDFC Bank FY2025: ₹16,359 Cr of ₹5,38,148 Cr), and the per-share division assumes it does not. Models now value shareholders' equity and profit attributable to shareholders. Base values move −3.0% (HDFC Bank), −1.9% (ICICI), −0.9% (SBI) and −1.7% (Bajaj Finance). Values rise where associates' profit, which PAT leaves out, outweighs the minority share: +1.5% (Kotak) and +5.0% (Shriram). |
| | | **Insurer EV dating.** An insurer EV older than the run's anchor is now stated and cannot certify production-ready. LIC's FY2025 IEV (₹7,76,876 Cr) and VNB (₹10,011 Cr) were added from its 27 May 2025 results release, so LIC stays production-ready on its own year. |
| | | **NBFC ECL fade.** The fade read the latest year with a Stage 3 ratio, however old, and assumed 0% coverage when it was blank. It now reads the anchor year only and falls back to that year's PCR. Cholamandalam's triangulated value moves +9.7%; the fade had been applied from FY2023 data. |
| #575 | Bank reconciliation | A bank with no applicable check was "confirmed". It is now `insufficient-evidence`, which cannot clear the structural gate, as for industrials. Three confirmed checks reported a coverage share as their residual ratio (interest paid ÷ earned, CASA ÷ deposits, debt not broken out). That share fed the residual score that can withhold production-ready. They now report 0. |

## Queued, in order

### Wave 2: core valuation dating and capital cost

Items 1 to 3 are in #576 (open). The probe behind its numbers runs each industrial company through the app's run with one recorded price, because the audit harness runs without a price and its reverse DCF is null for every company. That is itself a gap: no CI check sees a price-dependent model. Item 26 below covers it.

The rules these break: values are dated at the valuation date, and a comparison with the price carries the value to the price's date (#448, #451, #452; `carryValueToPriceDate`). Every lens on a run also uses the kw its base card settled on (S-9.4C).

1. **Reverse DCF prices today's market against valuation-date fundamentals.** `valuationCommandCenter/models.ts:82-93` passes the price-date price with anchor-date owner earnings, CSE and NOA to `helpers.ts:245-310`. The price must first be brought back to the valuation date, using the inverse of `carryValueToPriceDate` (helpers.ts:96) at the base card's ke and dividends. Test: a run whose price date is a year after the anchor implies the same growth as a run priced at the anchor at the carried value.
2. **Reverse DCF uses `kwBase`, not the base card's kw.** The implied terminal ROIC and narrative space are solved at the pre-solve kw. Pass `baseCard.assumptions.kw` as the cash DCF and SOTP already do.
3. **The implied-growth solver returns its bracket bounds as solutions.** `solvers.ts:223-249`. When the target lies outside the bracket, return null with the reason, not the bound.
4. **The Monte Carlo reverse DCF discounts FCFF at ke with no equity bridge.** `valuationCommandCenter/builders.ts:191-201` passes `FCF_cash / Sales` margins and `keBase` as its "wacc", against the equity price per share. Either solve against enterprise value per share (price plus NFO and minority per share) at kw, or use equity flows at ke. It ships in the run output; no UI renders it yet.
5. **EPV reads a different slice from the cash DCF.** `models.ts:122` passes `data`, the whole basis history, where the forecast and cash DCF use `valuationData`, the slice truncated at the anchor. First measure where the two differ (a run anchored before its latest filed year), then decide.
6. **`reverseDCF.ts` near-term growth arithmetic and minority handling**, and **EV from price omits minority interest** in the EV/EBITDA cross-check. One PR with item 5.
7. **The panic case is recorded as "stress"**, and **negative-NOA companies get inverted weights**. One small PR.

### Wave 3: structural gates that pass on identities

8. **Structural reconciliation passes on checks that cannot fail.** `recast.ts:113` and `picking.ts:269` build residuals from a line and the same line re-derived; the kw consistency check compares kw with itself after the solve. Each check must compare two independently sourced figures, or be marked diagnostic so it does not gate. Before changing any gating check, grep each company's `expectations.json` and `scripts/__tests__/auditCompanyRun.spec.ts` for the outcome it pins.
9. **A terminal RE flag can be counted twice** in the residual score.
10. **A pipeline DAG failure leaves the previous envelope in place**, so a failed run shows the last good run's confidence.

### Wave 4: parsers

11. **XBRL parser applies no unit scaling.** A filing in lakhs or millions is read as crore.
12. **Screener parser drops the month** from period labels, so a December year-end is dated March.
13. **Capitaline merge depends on file order** when two exports carry the same line.

### Wave 5: UI

14. `useLiveMarketData` keeps the previous company's price after a switch until the next quote, and one frame renders the old company's values.
15. A malformed URL hash throws in `src/next/route.ts:43`.
16. EconomicsSection shows ATO and FLEV as percentages; they are multiples.
17. The ForecastSection number input loses intermediate input such as "0.".
18. Upload ticker collision: two uploads with the same ticker overwrite each other.
19. FinancialInstitutionReport shifts a column when a year is missing.
20. Peers mixes as-of dates across rows without saying so.

### Wave 6: accountability and scripts

21. The demerger stop misses the year-to-date filing.
22. `scenario-bands` reads stale files and exits 0.
23. `fetch-nse-annual` drops history it already fetched.
24. `refresh-beta-pack` can write an empty pack.
25. Scripts date "today" in UTC, a day early in IST evenings.
26. **The audit harness values every company without a market price**, so the reverse DCF, the price-dependent margins of safety and the Monte Carlo reverse DCF are never exercised by CI. Pin one dated price per company in the registry (attributed, with its date) and pass it through `fetchMarketSnapshot`, so these models are audited like the rest.

## Scorecard blockers that need sourced data or a new model

These keep the scorecard below 10. Engineering cannot close them by changing code alone.

| Blocker | Rows | What closes it |
|---|---|---|
| Telecom has no subscriber or ARPU source | BHARTIARTL, IDEA | Sourced subscriber counts and ARPU from TRAI or company filings, by year, with attribution. |
| No conglomerate model | ITC, LT, RELIANCE | A SOTP case per segment on its own template. The open SOTP input defects come first: Tata Steel's export segment is mislabelled, and six companies' own templates are inferred from the wrong words (L&T as "retail", Sun Pharma as "paint"). |
| No sector model for a payments loss-maker | PAYTM | A loss-maker case with a sourced path to profitability. |
| Tata Steel EV below net debt | TATASTEEL | The cyclical case is blocked by the published-value guard; it needs a mid-cycle margin the filings support. |
| Bank and NBFC readiness guarded | HDFCBANK, ICICIBANK, KOTAKBANK, BAJFINANCE, MUTHOOTFIN, SHRIRAMFIN | Readiness needs two independent lens groups within 30%. HDFC Bank's are 53% apart, which the FI review traced to real economics: private-bank prices imply a ke about 2.5pp below CAPM. Each row's gap is to be measured. None is to be closed by widening the band. |
| Reviewer-pack evidence | DMART, CHOLAFIN, GRASIM, PAYTM, RELIANCE, IDEA | A second independent valuation evidence group for each. |

## Reviewed and not changed

- **"The DDM mixes two ROEs."** `coreModels.ts` `sustainableDDM` uses current earnings × (1 − g / stable ROE) × (1 + g) / (ke − g). That is Damodaran's stable-growth DDM. The stable ROE sets the payout that funds g, and current earnings are the base, so it is not a mix.
- **"Bank moat and capital-allocation scorers use the sector-prior ke."** `moatScoring/bank.ts:25` resolves ke without the market packs. Neither scorer has a production caller, so no output uses that ke. Whoever wires them must pass the run's cost of capital.
- **"`migrateEnvelope` has no production caller."** True: a schema bump drops stored envelopes instead of migrating them. Nothing renders the "synthetic-clean" sentinel a migration would produce, and #573 keeps the stored envelope when the incoming record has none. Wiring it waits until a reader needs migrated envelopes.

## Open dated item

The ERP and sovereign default-spread pin lapses on 2027-01-05, and the pack lint fails every PR from 2026-12-29. Refreshing it needs Damodaran's January 2027 country risk table, which was not published as of 2026-12-27.
