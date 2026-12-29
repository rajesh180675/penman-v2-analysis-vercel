import { useCallback, useEffect, useState } from "react";
import { parseLibraryCompanyRegistry, type LibraryCompany } from "../components/data-entry/companyRegistry";
import type { CompanyTrackRecord, FiledYear, FiledYearToDate, ForecastSnapshot, ForecastSnapshotBasis, FrozenToScore } from "../engine/accountability";
import type { TieOutRow } from "../engine/filings";
import { CompanyRunCache, type CompanyRunState } from "./companyRun";
import type { FrozenForecast } from "./ui/MarginFadeChart";
import { formatRoute, parseRoute, type Route } from "./route";

/** The current route, following the URL hash. */
export function useRoute(): [Route, (route: Route) => void] {
  const [route, setRoute] = useState(() => parseRoute(window.location.hash));
  useEffect(() => {
    const onChange = () => setRoute(parseRoute(window.location.hash));
    window.addEventListener("hashchange", onChange);
    return () => window.removeEventListener("hashchange", onChange);
  }, []);
  const navigate = useCallback((next: Route) => {
    window.location.hash = formatRoute(next);
  }, []);
  return [route, navigate];
}

export type RegistryState =
  | { readonly status: "loading" }
  | { readonly status: "ready"; readonly companies: readonly LibraryCompany[] }
  | { readonly status: "error"; readonly message: string };

/** The company library, from the bundled registry. */
export function useRegistry(): RegistryState {
  const [state, setState] = useState<RegistryState>({ status: "loading" });
  useEffect(() => {
    let cancelled = false;
    fetch("/data/companies/registry.json")
      .then((response) => {
        if (!response.ok) throw new Error(`Company registry unavailable (${response.status}).`);
        return response.json() as Promise<unknown>;
      })
      .then((data) => {
        if (!cancelled) setState({ status: "ready", companies: parseLibraryCompanyRegistry(data).companies });
      })
      .catch((error: unknown) => {
        if (!cancelled) setState({ status: "error", message: error instanceof Error ? error.message : String(error) });
      });
    return () => { cancelled = true; };
  }, []);
  return state;
}

const sessionRuns = new CompanyRunCache();

/** The companies analysed this session, in the classic registry's shape (the Lab's Regression tool). */
export function sessionRegistry(cache: CompanyRunCache = sessionRuns) {
  return cache.registry();
}

/** Make an uploaded company's zip the source of its runs for this session. */
export function registerUploadedCompany(company: LibraryCompany, bytes: Uint8Array, cache: CompanyRunCache = sessionRuns) {
  cache.registerUpload(company, bytes);
}

/** The shared analysis run for one company (null while no company is selected). */
export function useCompanyRun(company: LibraryCompany | null, asOf: string | null = null, cache: CompanyRunCache = sessionRuns): CompanyRunState | null {
  const [state, setState] = useState<CompanyRunState | null>(null);
  useEffect(() => {
    if (!company) {
      setState(null);
      return;
    }
    let cancelled = false;
    setState({ status: "loading", step: "fetching" });
    void cache.get(company, (step) => {
      if (!cancelled) setState({ status: "loading", step });
    }, asOf).then((settled) => {
      if (!cancelled) setState(settled);
    });
    return () => { cancelled = true; };
  }, [company, asOf, cache]);
  return state;
}

export interface TrackRecordFile {
  readonly madeAt: string;
  readonly basis: string;
  readonly companies: readonly CompanyTrackRecord[];
}

let trackRecordRequest: Promise<TrackRecordFile | null> | null = null;

/** The backtest's per-company record (fetched once per session; null if unavailable). */
export function useTrackRecord(): TrackRecordFile | null {
  const [file, setFile] = useState<TrackRecordFile | null>(null);
  useEffect(() => {
    let cancelled = false;
    trackRecordRequest ??= fetch("/data/accountability/track-record.json")
      .then((response) => (response.ok ? (response.json() as Promise<TrackRecordFile>) : null))
      .catch(() => null);
    void trackRecordRequest.then((value) => { if (!cancelled) setFile(value); });
    return () => { cancelled = true; };
  }, []);
  return file;
}

/**
 * Peer runs, started only when `enabled` and one at a time (each is a full
 * analysis), through the same session cache as the Case. Null until enabled.
 * With `asOf`, each peer is run as of the same date as the company, so every
 * row of the comparison stands on one basis.
 */
export function usePeerRuns(
  peers: readonly LibraryCompany[],
  enabled: boolean,
  asOf: string | null = null,
  cache: CompanyRunCache = sessionRuns,
): ReadonlyMap<string, CompanyRunState> | null {
  const [runs, setRuns] = useState<ReadonlyMap<string, CompanyRunState> | null>(null);
  useEffect(() => {
    if (!enabled) {
      setRuns(null);
      return;
    }
    let cancelled = false;
    const update = (folder: string, state: CompanyRunState) => {
      if (!cancelled) setRuns((prev) => new Map(prev ?? []).set(folder, state));
    };
    setRuns(new Map());
    void (async () => {
      for (const peer of peers) {
        if (cancelled) return;
        update(peer.folder, { status: "loading", step: "fetching" });
        update(peer.folder, await cache.get(peer, undefined, asOf));
      }
    })();
    return () => { cancelled = true; };
  }, [peers, enabled, asOf, cache]);
  return runs;
}

/** A forecast frozen on the day it was made (accountability/snapshots/, published for the browser). */
export interface FrozenSnapshot extends FrozenForecast, FrozenToScore {
  readonly assumptions: { readonly ke: number; readonly kw: number; readonly g: number };
  readonly intrinsicPerShare: number | null;
  readonly years: ForecastSnapshot["years"];
  /** Absent on v1 snapshots. */
  readonly basis?: ForecastSnapshotBasis;
}

let snapshotsRequest: Promise<readonly FrozenSnapshot[] | null> | null = null;

/** Every frozen forecast snapshot (once per session; null if unavailable). */
export function useSnapshots(): readonly FrozenSnapshot[] | null {
  const [file, setFile] = useState<readonly FrozenSnapshot[] | null>(null);
  useEffect(() => {
    let cancelled = false;
    snapshotsRequest ??= fetch("/data/accountability/snapshots.json")
      .then((response) => (response.ok ? (response.json() as Promise<readonly FrozenSnapshot[]>) : null))
      .catch(() => null);
    void snapshotsRequest.then((value) => { if (!cancelled) setFile(value); });
    return () => { cancelled = true; };
  }, []);
  return file;
}

/** The company's most recently frozen forecast, if any. */
export function latestSnapshotFor(snapshots: readonly FrozenSnapshot[] | null, ticker: string): FrozenSnapshot | null {
  const own = (snapshots ?? []).filter((s) => s.ticker === ticker);
  return own.length ? [...own].sort((a, b) => b.madeAt.localeCompare(a.madeAt))[0]! : null;
}

/** One company's Capitaline-vs-as-filed comparisons (scripts/filings/tie-out.ts). */
export interface TieOutCompany {
  readonly symbol: string;
  readonly firstFiling: string | null;
  readonly rows: readonly TieOutRow[];
  /** The latest fiscal year the company has filed results for on NSE, and when it first filed them. */
  readonly latestFiling?: { readonly fiscalYearEnd: string; readonly filingDate: string; readonly sharesOutstandingCr?: number | null } | null;
  /** Each fiscal year as first filed (headline figures): what the Case's forecast is set against. */
  readonly filedYears?: readonly FiledYear[];
  /** The year in progress as first filed, quarter by quarter: what a year not yet filed is projected from. */
  readonly filedYearsToDate?: readonly FiledYearToDate[];
}

/**
 * The company's newer filed results, when it has filed a fiscal year the run's
 * data does not reach: the library's Capitaline exports are refreshed by hand,
 * so a case can be valued a year behind what the company has published
 * (20 of 23 on 2026-10-11, valued to FY2025 with FY2026 filed in April-May).
 */
export function newerResultsFiled(
  ledger: readonly TieOutCompany[] | null,
  ticker: string,
  analysedThrough: string | null,
): { readonly fiscalYearEnd: string; readonly filingDate: string } | null {
  const latest = ledger?.find((c) => c.symbol === ticker)?.latestFiling ?? null;
  if (!latest || !analysedThrough) return null;
  return latest.fiscalYearEnd > analysedThrough ? latest : null;
}

let tieOutRequest: Promise<readonly TieOutCompany[] | null> | null = null;

/** The as-filed tie-out for every company in the ledger (once per session; null if unavailable). */
export function useTieOut(): readonly TieOutCompany[] | null {
  const [file, setFile] = useState<readonly TieOutCompany[] | null>(null);
  useEffect(() => {
    let cancelled = false;
    tieOutRequest ??= fetch("/data/filings/tie-out.json")
      .then((response) => (response.ok ? (response.json() as Promise<readonly TieOutCompany[]>) : null))
      .catch(() => null);
    void tieOutRequest.then((value) => { if (!cancelled) setFile(value); });
    return () => { cancelled = true; };
  }, []);
  return file;
}
