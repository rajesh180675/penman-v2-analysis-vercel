import { EmptyState } from "../components/shared/EmptyState";
import type { LibraryCompany } from "../components/data-entry/companyRegistry";
import type { CompanyRunState } from "./companyRun";
import { latestSnapshotFor, newerResultsFiled, type FrozenSnapshot, type TieOutCompany, type TrackRecordFile } from "./hooks";
import { CASE_SECTIONS, formatRoute, LIBRARY, type CaseRoute, type CaseSection } from "./route";
import type { RecastPeriod } from "../engine/types";
import { EconomicsSection } from "./sections/EconomicsSection";
import { EvidenceSection } from "./sections/EvidenceSection";
import { ForecastSection } from "./sections/ForecastSection";
import { PeersSection } from "./sections/PeersSection";
import { ValuationSection } from "./sections/ValuationSection";
import { VerdictSection } from "./sections/VerdictSection";

const STEP_LABEL = { fetching: "Fetching filings…", parsing: "Reading statements…", analysing: "Running the analysis…" } as const;

export function CasePage({
  route,
  company,
  run,
  trackRecords = null,
  snapshots = null,
  tieOut = null,
  peers = [],
  peerRuns = null,
  onLoadPeers = () => {},
}: {
  route: CaseRoute;
  company: LibraryCompany | null;
  run: CompanyRunState | null;
  trackRecords?: TrackRecordFile | null;
  /** Frozen forecast snapshots; null when not loaded or unavailable. */
  snapshots?: readonly FrozenSnapshot[] | null;
  /** The as-filed tie-out ledger; null when not loaded or unavailable. */
  tieOut?: readonly TieOutCompany[] | null;
  peers?: readonly LibraryCompany[];
  peerRuns?: ReadonlyMap<string, CompanyRunState> | null;
  onLoadPeers?: () => void;
}) {
  if (!company) {
    return (
      <EmptyState
        icon="search"
        title={`No company "${route.company}" in the library`}
        body="Pick a company from the Library."
      />
    );
  }
  const section = CASE_SECTIONS.find((s) => s.id === route.section)!;
  // Not in an as-of view, which is older on purpose.
  const analysedThrough = run?.status === "ready" && !route.asOf
    ? (run.result.materialization.rawData ?? []).reduce<string | null>((max, p) => (max == null || p.period_end > max ? p.period_end : max), null)
    : null;
  const newer = newerResultsFiled(tieOut, company.ticker, analysedThrough);

  return (
    <article aria-labelledby="case-heading" className="space-y-5">
      <header className="space-y-1">
        <a href={formatRoute(LIBRARY)} className="text-xs text-slate-500 hover:underline">Library</a>
        <h1 id="case-heading" className="text-2xl font-semibold text-slate-900 dark:text-slate-100">
          {company.name} <span className="font-mono text-base text-slate-500">{company.ticker}</span>
        </h1>
        <RunStatus run={run} />
        <AsOfControl route={route} run={run} />
        {newer && analysedThrough && (
          <p role="note" className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:border-amber-700 dark:bg-amber-950 dark:text-amber-200">
            <strong>Newer results are on file.</strong> {company.name} filed its results for the year to {newer.fiscalYearEnd} on NSE
            on {newer.filingDate.slice(0, 10)}. This case runs on Capitaline data to {analysedThrough} and does not reflect them;
            the company&rsquo;s Capitaline export needs refreshing.{" "}
            <a href={formatRoute({ ...route, section: "forecast" })} className="underline">See the forecast beside them</a>.
          </p>
        )}
        {run?.status === "ready" && run.basis === "standalone" && (
          <p role="note" className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:border-amber-700 dark:bg-amber-950 dark:text-amber-200">
            <strong>Standalone accounts.</strong> The consolidated export covers too few years to value, so this case uses the standalone history.
          </p>
        )}
      </header>

      <nav aria-label="Case sections">
        <ul className="flex flex-wrap gap-1 border-b border-slate-200 dark:border-slate-700">
          {CASE_SECTIONS.map((s) => {
            const active = s.id === route.section;
            return (
              <li key={s.id}>
                <a
                  href={formatRoute({ ...route, section: s.id })}
                  aria-current={active ? "page" : undefined}
                  className={`block border-b-2 px-3 py-2 text-sm ${active ? "border-sky-600 font-medium text-slate-900 dark:text-slate-100" : "border-transparent text-slate-500 hover:text-slate-800 dark:hover:text-slate-200"}`}
                >
                  {s.label}
                </a>
              </li>
            );
          })}
        </ul>
      </nav>

      <section aria-label={section.label}>
        {run?.status === "ready"
          ? renderSection(route.section, run.result, { asOf: route.asOf, accounts: run.basis ?? "consolidated", trackRecords, snapshots, tieOut, company, peers, peerRuns, onLoadPeers })
          : null}
      </section>
    </article>
  );
}

function renderSection(
  section: CaseSection,
  result: Extract<CompanyRunState, { status: "ready" }>["result"],
  context: {
    asOf: string | null;
    accounts: "consolidated" | "standalone";
    trackRecords: TrackRecordFile | null;
    snapshots: readonly FrozenSnapshot[] | null;
    tieOut: readonly TieOutCompany[] | null;
    company: LibraryCompany;
    peers: readonly LibraryCompany[];
    peerRuns: ReadonlyMap<string, CompanyRunState> | null;
    onLoadPeers: () => void;
  },
) {
  const trackRecord = context.trackRecords?.companies.find((c) => c.ticker === context.company.ticker) ?? null;
  switch (section) {
    case "verdict":
      return <VerdictSection result={result} trackRecord={trackRecord} asOf={context.asOf} />;
    case "economics":
      // The run's periods are deeply readonly; the section only reads them.
      return <EconomicsSection periods={(result.materialization.pipelineResult?.periods ?? []) as unknown as readonly RecastPeriod[]} />;
    case "evidence":
      return <EvidenceSection result={result} tieOut={context.tieOut} ticker={context.company.ticker} />;
    case "forecast":
      return (
        <ForecastSection
          result={result}
          trackRecord={trackRecord}
          frozen={latestSnapshotFor(context.snapshots, context.company.ticker)}
          frozenSets={(context.snapshots ?? []).filter((s) => s.ticker === context.company.ticker)}
          setsMade={new Set((context.snapshots ?? []).map((s) => s.madeAt)).size}
          filedYears={context.tieOut?.find((c) => c.symbol === context.company.ticker)?.filedYears ?? null}
          filedYearsToDate={context.tieOut?.find((c) => c.symbol === context.company.ticker)?.filedYearsToDate ?? []}
          accounts={context.accounts}
          asOf={context.asOf}
        />
      );
    case "valuation":
      return <ValuationSection result={result} />;
    case "peers":
      return <PeersSection company={context.company} result={result} peers={context.peers} peerRuns={context.peerRuns} onLoadPeers={context.onLoadPeers} asOf={context.asOf} />;
  }
}

/**
 * The as-of time machine: view the Case as of an earlier reported year. The
 * choices are the years in the current run, so an as-of view offers only
 * earlier years; "Latest" returns to today.
 */
function AsOfControl({ route, run }: { route: CaseRoute; run: CompanyRunState | null }) {
  const years = run?.status === "ready"
    ? [...(run.result.materialization.pipelineResult?.periods ?? [])].map((p) => p.period_end).reverse()
    : [];
  const options = route.asOf && !years.includes(route.asOf) ? [route.asOf, ...years] : years;
  return (
    <div className="mt-2 space-y-1">
      <label className="text-sm">
        <span className="mr-2 text-slate-600 dark:text-slate-300">As of</span>
        <select
          value={route.asOf ?? ""}
          onChange={(e) => { window.location.hash = formatRoute({ ...route, asOf: e.target.value || null }); }}
          className="rounded border border-slate-300 bg-white px-2 py-1 text-sm dark:border-slate-600 dark:bg-slate-900"
        >
          <option value="">Latest</option>
          {options.slice(route.asOf ? 0 : 1).map((y) => <option key={y} value={y}>{y}</option>)}
        </select>
      </label>
      {route.asOf && (
        <p role="note" className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:border-amber-700 dark:bg-amber-950 dark:text-amber-200">
          Viewing the company as of <strong>{route.asOf}</strong>: only years ending on or before it, no market price, and capital-cost inputs dated after it refused as look-ahead.
          Capitaline serves restated figures, so these years may include later restatements; the as-filed ledger removes that when it is wired in.
        </p>
      )}
    </div>
  );
}

function RunStatus({ run }: { run: CompanyRunState | null }) {
  if (!run) return null;
  if (run.status === "loading") {
    return <p className="text-sm text-slate-500" role="status">{STEP_LABEL[run.step]}</p>;
  }
  if (run.status === "error") {
    return <p className="text-sm text-red-700 dark:text-red-400" role="alert">Analysis could not run: {run.message}</p>;
  }
  const { result } = run;
  if (!result.run) {
    return <p className="text-sm text-red-700 dark:text-red-400" role="alert">Analysis failed: {result.status === "failed" ? result.message : result.status}</p>;
  }
  const { confidence, rigor } = result.run.trustEnvelope;
  const tone = confidence.tone === "emerald"
    ? "text-emerald-700 dark:text-emerald-400"
    : confidence.tone === "amber" ? "text-amber-700 dark:text-amber-400" : "text-red-700 dark:text-red-400";
  return (
    <p className="text-sm" role="status">
      <span className={`font-medium ${tone}`}>{confidence.headline}</span>
      <span className="text-slate-500"> · Rigor: {rigor.currentLabel}</span>
    </p>
  );
}
