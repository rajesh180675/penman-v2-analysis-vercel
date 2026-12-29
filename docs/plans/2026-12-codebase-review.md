# Codebase review and strengthening plan (December 2026)

Status: in progress. Started at scorecard 8.7/10; 8.9/10 since #605 (`docs/valuation-maturity-scorecard.md`).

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
| #576 | Reverse DCF | The implied-growth solver returned its [−25%, 45%] bound as a solution: 12 of 23 industrial companies read "the market implies 45.00% growth", and negative owner earnings solved to 45%. It now returns null with the side ("above" or "below" every path searched). The signal reads that as the bound and the ledger as saturated. The price is brought back to the valuation date before solving. The implied ke carries each candidate value to the price date at that candidate ke, and scans for its crossing (a carried stake makes it non-monotonic). The stake comes off after discounting, and kw and ke are the base card's. Measured with a recorded-price probe, because the audit runs without a price (item 26). |
| #578 | UI | A malformed URL hash threw before the app rendered; it now opens the Library. A company switch showed the previous company's price until the new quote arrived, and kept it if the quote failed; each quote is now held with its request. |
| #579 | Market packs | The beta refresh wrote an empty pack dated 0000-00-00 when every fetch failed, and silently dropped companies whose fetch failed. It now leaves the pinned pack alone unless `--allow-partial` is passed. |
| #580 | Structural reconciliation | The kw provenance check could not fail and, with no other gating check, confirmed reconciliation on its own; diagnostic checks decided the verdict when no gating check ran. Neither is now evidence: the verdict is insufficient evidence unless a gate failed. No library company moves. Six report-spec fixtures had reached "Economically plausible" on one diagnostic check, and now show the first rung. |
| #581 | Accountability | A business sold or demerged ended the comparison only when an annual filing reported it. A year to date that files it first now ends it too. No score moves today. |
| #582 | XBRL upload | An uploaded XBRL fact was read as filed. Filings state money in rupees, so a ₹1,000 crore line read as 10,000,000,000 crore. A fact in INR is now divided by 10^7. A fact in another currency is not read and counts as a parser error, and a fact with no unit is read as filed with a warning. |
| #583 | Screener upload | A column header was dated 31 March whatever its month, so a December year-end was valued nine months early. A header is now dated at the end of its own month. |
| #584 | Capitaline upload | Where two files of the same standard carry one line with different values, the archive's listing order picked the figure. Files are now merged in name order, and these conflicts are counted in the parse debug. No library zip is reordered and none has such a conflict; all 33 parity runs are unchanged. |
| #585 | Run envelope | A run that failed at its transformation DAG kept a production-ready envelope, because the DAG is recorded after the last terminal stamp. The envelope is now stamped once, after the DAG. The stamp had also run twice on every terminal run, so each blocked library run counted its one terminal blocker twice; 11 blocking counts fall by one and nothing else moves. |
| #586 | Anomaly flags | The terminal flags took every detector's latest-period flags, the RE anchor's among them, and then appended the RE anchor flags again, so one critical terminal-RE flag scored GUARDED instead of CAUTION. No decision reads that tier; the audit's anomaly keys do. Bharti Airtel and ITC each lose one duplicated entry. |
| #587 | Market packs | The ERP and sovereign-spread pins (Damodaran, January 2026) reached the lint's 7-day lead on 2026-12-29, failing every PR. They are re-pinned from Damodaran's July 2026 file: 6.92% (4.20% + 2.72%) and 1.75%. No outcome moves; base values move −0.8% to +1.1%. |
| #588 | Cost of capital | Three sites divided the book weights by \|NOA\|, so over a negative NOA they summed to −1 and kw was no blend of ke and kd. A negative NOA now takes the zero-NOA fallback at each site. Only Nestlé's 2018–2020 history moves: kw 7% (the floor) → ke, and those years' ReOI moves −0.8% to +1.6%. |
| #589 | UI | The Forecast section's shift fields rebuilt their text from the shift on every keystroke, so a cleared field came back as "0" (no negative number could be typed into it) and 7 showed as 7.000000000000001. The field now keeps the reader's text. |
| #590 | UI | An upload's ticker was refused only on an exact ticker match, but a case link resolves by ticker, name or folder, ignoring case and separators, library first: TATA-STEEL opened Tata Steel's case. Such a ticker is now refused, naming the company it would open. |
| #591 | UI | With a share count set, the classic FI period table gave each row two per-share cells the header lacked, so every later column sat under the wrong heading. The header now carries them. |
| #592 | UI | In an as-of view, Peers set the company's as-of run beside peers on their latest year at today's price. Each peer now runs as of the same date. |
| #593 | Accountability | `scenario-bands` aggregated a company's band file from an earlier run when that company's run failed, under the new date's heading, and exited 0. Band files now record their date; the aggregate refuses any file not made for its date, names the companies and exits 1, as `run-all.ts` does. |
| #594 | Filings | The annual fetcher rewrote `as-filed.json` from the listings, so an annual listing answered with `[]` dropped every year before FY2025. Held filings this run did not read now stay, matched by archive and year (one NTPC archive reports two years). A held full-year record outranks a re-read without one, and a basis change in either direction leaves the ledger as it was. |
| #595 | Reverse DCF | The Monte Carlo reverse DCF priced FCFF against the equity price at ke. It now prices it against enterprise value per share at the valuation date, at the base card's kw, and no longer clamps a draw's rate to its explicit growth. A market-implied diagnostic: no value or rung moves. |
| #596 | Valuation | EV/EBITDA left the minority interest out of the enterprise a consolidated EBITDA prices, and out of the peer-multiple equity. The classic dashboard's reverse DCF bridged its no-growth value, RNOA solver, advantage period and sensitivity table from NOA − NFO (CSE + MI), and its near-term growth summed each year's increment only. EPV and the Monte Carlo's history read years after a fallback anchor. |
| #597 | Tests | No CI check ran a price-dependent model: the audit and parity harnesses run every company without a price. A new spec runs Asian Paints, M&M, Grasim and Tata Steel at their NSE close on 2026-12-24 and snapshots the reverse DCF, the Monte Carlo, EV/EBITDA, the margins of safety and the signal. |
| #598 | Rigor | `external-equity-bridge` confirmed the filed total equity against itself when no stockholders' equity line was filed, and `share-capital-face-value` confirmed capital ÷ face value against itself when that quotient was the share count. Both are skipped there. No library company reaches either branch. |
| #600 | Plan | Recorded what the telecom rows lack beyond subscriber data: Idea's FCFF is negative whatever its subscribers, and Airtel's condensed export has no spectrum line. |
| #601 | Sector cases | The cyclical case charged the median historical capex share, growth capex included, while growing the business only at g. Sustaining capex is now depreciation + max(0, g × NOA). Tata Steel's case computes (₹26 a share, against the base card's ₹23.66), and the sector-native scorecard family moves from 5.8 to 6.2. |
| #603 | Sector templates | A company's type maps to a template only for telecom, utility, consumer, IT services and cyclicals, so every industrial and conglomerate inferred its template from its ratios: ITC as commodities, L&T as retail, Maruti as services. The library registry now declares consumer staples for ITC and industrials for L&T and Maruti, and every loader takes the declaration. Only those three runs move (base value per share −11% to +14%); no outcome or rung moves. |
| #605 | Sector cases | No conglomerate reached a sector case: SEADE had no conglomerate module. The case now values the run's own filed-segment SOTP, bridged as the run's SOTP per share is, and only where the run prefers the SOTP (three or more segments across two or more templates, every segment valued). ITC, L&T and Reliance are credited; the sector-native family moves from 6.2 to 7.7 and the overall score from 8.7 to 8.9. The discount heuristic stays unsourced, and the case is not a second independent lens. |
| #606 | SOTP | A segment took the growth form whenever RONIC > g and NOPAT/kw below it, so its value fell to nothing as RONIC came down to g and jumped back beneath it. It is now worth the better of growing and not growing. Only SOTP fields move, in 15 runs: Reliance's SOTP per share is ₹252.69 → ₹329.76, Grasim's −₹183.74 → ₹302.49. |
| #607 | Reverse DCF | The classic dashboard's reverse DCF set today's price against the latest filed year, and read historical growth from NOA, which reads 97% for Nestlé. It now brings a quoted price back to the year-end at ke, as the command center's does since #576, and reads growth from sales. Only the classic dashboard panel moves. |
| #608 | Expected return | The classic dashboard's expected return, accounting-anchor layers and conglomerate discount set today's price against the latest year-end's book, NOA and segment values, and the expected return read growth from NOA. They now take the price brought back to the year-end, and the expected return reads annualised sales growth. Nestlé's expected return falls from 26.9% ("attractive") to 12.9% ("fair"). Only classic dashboard panels move. |

## Queued, in order

### Wave 2: core valuation dating and capital cost

Items 1 to 3 are fixed in #576. The probe behind its numbers runs each industrial company through the app's run with one recorded price, because the audit harness runs without a price and its reverse DCF is null for every company. That is itself a gap: no CI check sees a price-dependent model. Item 26 below covers it.

The rules these break: values are dated at the valuation date, and a comparison with the price carries the value to the price's date (#448, #451, #452; `carryValueToPriceDate`). Every lens on a run also uses the kw its base card settled on (S-9.4C).

1. ~~**Reverse DCF prices today's market against valuation-date fundamentals.**~~ (#576) `valuationCommandCenter/models.ts:82-93` passes the price-date price with anchor-date owner earnings, CSE and NOA to `helpers.ts:245-310`. The price must first be brought back to the valuation date, using the inverse of `carryValueToPriceDate` (helpers.ts:96) at the base card's ke and dividends. Test: a run whose price date is a year after the anchor implies the same growth as a run priced at the anchor at the carried value.
2. ~~**Reverse DCF uses `kwBase`, not the base card's kw.**~~ (#576) The implied terminal ROIC and narrative space are solved at the pre-solve kw. Pass `baseCard.assumptions.kw` as the cash DCF and SOTP already do.
3. ~~**The implied-growth solver returns its bracket bounds as solutions.**~~ (#576) `solvers.ts:223-249`. When the target lies outside the bracket, return null with the reason, not the bound.
4. ~~The Monte Carlo reverse DCF discounts FCFF at ke with no equity bridge~~ (#595). Follow-up: a path whose price is below its value at −5% terminal growth is dropped, and the percentiles are taken over the paths that converge, so a company that drops many (Infosys keeps 3,865 of 10,000) reports a median that leans upward. Reporting those paths as below the range, rather than dropping them, changes what the result means, and nothing renders it yet.
5. ~~EPV reads a different slice from the cash DCF~~ (#596). Only Paytm and Vodafone Idea use a fallback anchor today, and their EPV is null, so no audited output moved. The Monte Carlo's history had the same gap and is fixed with it.
6. ~~`reverseDCF.ts` near-term growth arithmetic and minority handling, and EV from price omits minority interest~~ (#596). Follow-ups, both fixed in #607: the classic panel's growth input was the median NOA growth of the last five years, which read 97% for Nestlé (NOA ₹1,363 Cr to ₹5,845 Cr in two years) and made five years of near-term growth ₹4,257 a share, 3.3× its ₹1,281.50 price on today's share count (the 6.6× first recorded was on the pre-bonus count); it is now median annualised sales growth, 10.4% for Nestlé. And the panel set today's price against the latest filed year; a quoted price is now brought back to that year-end at ke, paying the latest year's distributions in each year between (Nestlé ₹1,281.50 on 2026-12-24 → ₹1,077.61 at 31 March 2025). The panels beside it had the same two defects and are fixed in #608: the Penman expected return, the accounting anchor's valuation layers and the conglomerate discount now take the year-end price, and the expected return reads growth as the reverse DCF does (Nestlé: 26.9% "attractive" at P/B 60.0 on NOA growth clamped at 25% → 12.9% "fair" at P/B 50.5 on 10.4% sales growth).
7. ~~Negative-NOA companies get inverted weights~~ (#588). The kw floor at the gross G-Sec rate, while ke nets the default spread, is left as is: it binds today for NTPC and Power Grid, whose structural kw is the 7.27% floor, and a warning there would guard both runs' cost of capital. (The paired claim, that the panic case is recorded as "stress", was not reproduced: the scenario cards, the frozen snapshots and the accountability bands all key historical panic on its own. It is listed under "Reviewed and not changed".)

### Wave 3: structural gates that pass on identities

8. **Structural reconciliation passes on checks that cannot fail.** Every gating check in `evaluateReconciliationResiduals` was audited across 23 industrial companies (331 periods). Four test the recast against filed totals: the comprehensive-income, profit, operating-cost and OL-coverage bridges. The kw check is fixed in #580. The rest, ranked:
   - The telecom and utility readiness checks never return "failed" (`reconciliationResiduals.ts:299, 350`), and two of their three opex clauses hold by construction. No library run reaches them: they run only on the `detected-telecom-unmodelled` and `detected-utility-unmodelled` scopes, which no parity dump carries. Queued until an upload needs them.
   - ~~`recast-equity-side-vs-raw` cannot see an FO/OL misclassification~~: reviewed and not changed (see below).
   - ~~`external-equity-bridge` is identically zero when "Total Stockholders' Equity" is absent~~ (#598): skipped there.
   - ~~`recast-ta-vs-raw` compares filed with filed~~ (#598): it does, by design, and catches a misparsed total or subtotal. Its comment claimed it also sees a line falling into the OA plug, which neither side reads, and is corrected.
   - ~~`share-capital-face-value` is identically zero in its fallback branch~~ (#598): the share count records when it is capital ÷ face value, and the tie-out is skipped there.

   Before changing any gating check, grep each company's `expectations.json` and `scripts/__tests__/auditCompanyRun.spec.ts` for the outcome it pins.
9. ~~A terminal RE flag can be counted twice~~ (#586).
10. ~~A transformation-DAG failure leaves the envelope green~~ (#585).

### Wave 4: parsers

11. ~~XBRL parser applies no unit scaling~~ (#582).
12. ~~Screener parser drops the month from period labels~~ (#583).
13. ~~Capitaline merge depends on file order~~ (#584).

### Wave 5: UI

14. ~~`useLiveMarketData` keeps the previous company's price after a switch~~ (#578).
15. ~~A malformed URL hash throws in `src/next/route.ts:43`~~ (#578).
16. Not reproduced: EconomicsSection shows neither ATO nor FLEV, and every surface that does shows them as multiples (see "Reviewed and not changed").
17. ~~The ForecastSection number input loses intermediate input~~ (#589).
18. ~~Upload ticker collision~~ (#590). The defect was a ticker that resolves to another company by name or folder, not two uploads with one ticker.
19. ~~FinancialInstitutionReport shifts a column~~ (#591). The shift came from a share count, not a missing year.
20. ~~Peers mixes as-of dates across rows~~ (#592).

### Wave 6: accountability and scripts

21. ~~The demerger stop misses the year-to-date filing~~ (#581).
22. ~~`scenario-bands` reads stale files and exits 0~~ (#593).
23. ~~`fetch-nse-annual` drops history it already fetched~~ (#594). Follow-up from its review: `firstOfEach` (`accountability/snapshot.ts`) reads each year's earliest filing even when that filing has no full-year context, so an original without one shadows a usable revision. Measured on 2026-12-29: no ledger holds a filing without full-year figures (all 282 records are `id-convention` or `id-convention-undeclared`), so no year of the 276 company-years is shadowed. Left as is.
24. ~~`refresh-beta-pack` can write an empty pack~~ (#579).
25. ~~Scripts date "today" in UTC~~: reviewed and not changed (see below). Separately, `scripts/accountability/scenario-bands.ts` aggregated stale band files and exited 0 (item 22, #593), and `fetch-nse-annual` dropped held history (item 23, #594).
26. ~~The audit harness values every company without a market price~~ (#597, in part). Four companies, one per equity-bridge path, now run at a pinned close in a unit shard. The other 19 industrial companies are still probed by hand. The audit itself stays priceless, because a pinned price there would move every outcome it certifies on each pack re-pin.

## Scorecard blockers that need sourced data or a new model

These keep the scorecard below 10. Engineering cannot close them by changing code alone.

| Blocker | Rows | What closes it |
|---|---|---|
| Telecom has no subscriber or ARPU source | BHARTIARTL, IDEA | Measured on 2026-12-29, sourced subscribers and ARPU are not enough. **Idea** lacks only that input, but with any figures there the case stays blocked, because subscribers and ARPU enter only the revenue bridge: normalized FCFF is negative, as FY25 EBITDA at 41.6% of revenue is below maintenance capex (23.7%) plus spectrum renewal (20.0%). **Airtel** also lacks network cash-flow evidence. Its Capitaline export uses the condensed layout, with one "Intangible Assets" line (₹1,84,954 Cr in FY25) and no spectrum line, so spectrum renewal falls to a prior. It needs a detailed-layout re-export. Airtel is also India plus Africa, so the case's single subscribers × ARPU bridge against consolidated revenue needs a per-segment contract. |
| ~~No conglomerate model~~ | ITC, LT, RELIANCE | Closed by #605, on the SOTP #606 corrected. Still open from the SOTP inputs: Tata Steel's export labels its FY2025 segment columns with headers 201603 to 200203 and needs a re-export. Of the six companies whose own templates were inferred, #603 declared ITC, L&T and Maruti, and Grasim and Reliance infer industrials, which fits. Sun Pharma still infers "paint": the engine has no pharma template, and declaring an unsourced one would trade one wrong label for another. |
| No sector model for a payments loss-maker | PAYTM | A loss-maker case with a sourced path to profitability. |
| ~~Tata Steel EV below net debt~~ | TATASTEEL | Closed by #601. The case charged the median historical capex share (₹15,962 Cr, growth capex included) for a business it grows at 2.25%. At depreciation + g × NOA (₹13,971 Cr), EV is ₹1,26,329 Cr and the equity ₹26 a share. |
| Bank and NBFC readiness guarded | HDFCBANK, ICICIBANK, KOTAKBANK, BAJFINANCE, MUTHOOTFIN, SHRIRAMFIN | Readiness needs two independent lens groups within 30%. HDFC Bank's are 53% apart, which the FI review traced to real economics: private-bank prices imply a ke about 2.5pp below CAPM. Each row's gap is to be measured. None is to be closed by widening the band. |
| Reviewer-pack evidence | DMART, CHOLAFIN, GRASIM, PAYTM, RELIANCE, IDEA | A second independent valuation evidence group for each. |

## Reviewed and not changed

- **"Scripts date today in UTC, a day early in IST evenings."** The window is wrong: a UTC date trails the Indian calendar date only from 00:00 to 05:29 IST, not in the evening. The app dates its runs in UTC too (`companyRun.ts`, `now.slice(0, 10)`), so dating only the scripts in IST would set them against the app. No look-ahead refusal follows, because an observation dated an IST day cannot exist before UTC reaches that day. The only effect is that a run started between midnight and 05:30 IST names its snapshot folder a day early. Left as is.
- **"The DDM mixes two ROEs."** `coreModels.ts` `sustainableDDM` uses current earnings × (1 − g / stable ROE) × (1 + g) / (ke − g). That is Damodaran's stable-growth DDM. The stable ROE sets the payout that funds g, and current earnings are the base, so it is not a mix.
- **"Bank moat and capital-allocation scorers use the sector-prior ke."** `moatScoring/bank.ts:25` resolves ke without the market packs. Neither scorer has a production caller, so no output uses that ke. Whoever wires them must pass the run's cost of capital.
- **"`migrateEnvelope` has no production caller."** True: a schema bump drops stored envelopes instead of migrating them. Nothing renders the "synthetic-clean" sentinel a migration would produce, and #573 keeps the stored envelope when the incoming record has none. Wiring it waits until a reader needs migrated envelopes.

- **"`recast-equity-side-vs-raw` cannot see an FO/OL misclassification."** True, and it is not that check's job. OL is the plug TL − FO and TL is TA − (CSE + MI), so CSE + MI + FO + OL is TA, and the check is filed TA against filed Total Equity and Liabilities: whether the balance sheet balances as parsed. A misclassification moves a line between FO and the OL plug, and `ol-coverage-bridge` sees it, because it sets the itemised OL lines against the plug. It gates wherever the export itemises OL.
- **"The panic case is recorded as stress."** Not reproduced. `buildScenarioCards`, the frozen snapshot writer (`scripts/accountability/appSnapshot.ts:53`) and the accountability bands (`scenarioBands.ts:42`) each key `historical-panic` separately from `stress`.
- **"EconomicsSection shows ATO and FLEV as percentages."** Not reproduced. The next UI's EconomicsSection shows neither. Peers (`PeersSection.tsx:129`) and ComparisonReport (`:435`) show both as multiples. The classic RatioReport benchmark label formats only ATO as a multiple, but no caller passes it FLEV.

## Dated items

- **ERP and sovereign default spread.** #587 re-pinned both from Damodaran's July 2026 country risk table (`ctrypremJuly26.xlsx`, dated 2026-07-09): ERP 6.92% (4.20% mature + 2.72% country), default spread 1.75%. The pin lapses on 2027-07-09, and the pack lint fails every PR from 2027-07-02. Re-pin from the January 2027 table once it is published.
- **G-Sec risk-free rate.** Pinned at 7.27% on 2026-12-24 with a 30-day window. The lint fails every PR from 2027-01-16, so it must be refreshed by then.
