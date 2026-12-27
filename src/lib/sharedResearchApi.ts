import { CompanyRegistry } from "../engine/types";
import { buildCompanyRegistrySnapshot, mergeCompanyRegistries, readCompanyRegistrySnapshot } from "./companyRegistrySnapshot";
import { AfesBlackboardSnapshot, readAfesBlackboardSnapshot } from "./afesBlackboardSnapshot";
import {
  WorkspaceAnalysisSnapshot,
  WorkspaceCompanyRecord,
  WorkspacePortfolioPlan,
  WorkspaceResearchJournalEntry,
  WorkspaceValuationSnapshot,
} from "./researchWorkspace";

export interface SharedApiResult<T> {
  ok: boolean;
  data: T | null;
  error: string | null;
  status: number | null;
}

function sharedApiErrorForStatus(status: number, path: string) {
  if (status === 401) {
    if (path.startsWith("/api/research")) {
      return "Shared sync disabled (configure admin token to enable). Current analysis unaffected.";
    }
    if (path.startsWith("/api/blackboard")) {
      return "Shared AFES state is protected (configure admin token to enable shared persistence).";
    }
    return "Authentication required for shared sync. Current analysis unaffected.";
  }
  return `Request failed: ${status}`;
}

// The local Express server requires `x-penman-local: 1` on every API request
// (CSRF guard — browsers cannot set custom headers on cross-origin no-cors
// fetches, so this blocks drive-by writes from hostile pages). On Vercel the
// header is harmless metadata — the deployed handlers do not enforce it.
const LOCAL_API_HEADERS: Record<string, string> = { "x-penman-local": "1" };

async function postJsonWithStatus<T>(path: string, payload: unknown): Promise<SharedApiResult<T>> {
  try {
    const response = await fetch(path, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...LOCAL_API_HEADERS,
      },
      body: JSON.stringify(payload),
    });
    if (!response.ok) {
      return {
        ok: false,
        data: null,
        error: sharedApiErrorForStatus(response.status, path),
        status: response.status,
      };
    }
    return {
      ok: true,
      data: await response.json() as T,
      error: null,
      status: response.status,
    };
  } catch (error) {
    return {
      ok: false,
      data: null,
      error: error instanceof Error ? error.message : "Network request failed.",
      status: null,
    };
  }
}

async function getJsonWithStatus<T>(path: string): Promise<SharedApiResult<T>> {
  try {
    const response = await fetch(path, { headers: LOCAL_API_HEADERS });
    if (!response.ok) {
      return {
        ok: false,
        data: null,
        error: sharedApiErrorForStatus(response.status, path),
        status: response.status,
      };
    }
    return {
      ok: true,
      data: await response.json() as T,
      error: null,
      status: response.status,
    };
  } catch (error) {
    return {
      ok: false,
      data: null,
      error: error instanceof Error ? error.message : "Network request failed.",
      status: null,
    };
  }
}

async function postJson(path: string, payload: unknown) {
  const result = await postJsonWithStatus(path, payload);
  return result.data;
}

async function getJson(path: string) {
  const result = await getJsonWithStatus(path);
  return result.data;
}

export function formatSharedApiStatus(result: SharedApiResult<unknown> | null | undefined, successLabel: string) {
  if (!result) return "Shared sync idle.";
  return result.ok ? successLabel : (result.error ?? "Shared sync failed.");
}

export function sharedApiHasError(result: SharedApiResult<unknown> | null | undefined) {
  return Boolean(result?.ok === false && result.error);
}

export function sharedApiStatusKind(result: SharedApiResult<unknown> | null | undefined) {
  if (!result) return "idle" as const;
  return result.ok ? "success" as const : "error" as const;
}

export function sharedApiBanner(result: SharedApiResult<unknown> | null | undefined, successLabel: string) {
  if (!result) return null;
  return {
    kind: sharedApiStatusKind(result),
    message: formatSharedApiStatus(result, successLabel),
  };
}

export function idleSharedApiResult<T>(): SharedApiResult<T> {
  return {
    ok: false,
    data: null,
    error: null,
    status: null,
  };
}

export function successSharedApiResult<T>(data: T | null, status: number | null = 200): SharedApiResult<T> {
  return {
    ok: true,
    data,
    error: null,
    status,
  };
}

export function failureSharedApiResult<T>(error: string, status: number | null = null): SharedApiResult<T> {
  return {
    ok: false,
    data: null,
    error,
    status,
  };
}

export function sharedApiData<T>(result: SharedApiResult<T> | null | undefined) {
  return result?.data ?? null;
}

export function sharedApiResultFromData<T>(data: T | null, successLabel = "Request completed."): SharedApiResult<T> {
  return data != null ? successSharedApiResult(data) : failureSharedApiResult(successLabel);
}

export function sharedApiStatusText(result: SharedApiResult<unknown> | null | undefined, successLabel: string) {
  return formatSharedApiStatus(result, successLabel);
}

export function sharedApiIsOk(result: SharedApiResult<unknown> | null | undefined) {
  return Boolean(result?.ok);
}

export function sharedApiIsIdle(result: SharedApiResult<unknown> | null | undefined) {
  return !result || (result.status == null && result.error == null && result.data == null);
}

export function sharedApiNotice(result: SharedApiResult<unknown> | null | undefined, successLabel: string) {
  const banner = sharedApiBanner(result, successLabel);
  return banner ?? { kind: "idle" as const, message: "Shared sync idle." };
}

export function sharedApiStatusTone(result: SharedApiResult<unknown> | null | undefined) {
  const kind = sharedApiStatusKind(result);
  return kind === "success" ? "emerald" : kind === "error" ? "amber" : "slate";
}

export function readResultOrNull<T>(result: SharedApiResult<T> | null | undefined) {
  return result?.data ?? null;
}

export interface SharedResearchBundle {
  companyId: string;
  profile?: {
    companyId?: string | undefined;
    updatedAt?: string | null | undefined;
    issuer?: WorkspaceCompanyRecord["issuer"] | null | undefined;
    notebook?: WorkspaceCompanyRecord["notes"] | null | undefined;
    portfolio?: WorkspaceCompanyRecord["portfolio"] | null | undefined;
  } | null;
  filings: WorkspaceCompanyRecord["filings"];
  valuations: WorkspaceValuationSnapshot[];
  journal: WorkspaceResearchJournalEntry[];
  alerts: Array<Record<string, unknown>>;
  analysis: WorkspaceAnalysisSnapshot[];
}

export async function syncWorkspaceProfile(company: WorkspaceCompanyRecord | null) {
  if (!company) return null;
  return postJson("/api/research", {
    companyId: company.companyId,
    kind: "profile",
    issuer: company.issuer,
    notebook: company.notes,
    portfolio: company.portfolio,
  });
}

export async function syncWorkspaceProfileWithStatus(company: WorkspaceCompanyRecord | null) {
  if (!company) return failureSharedApiResult("No company selected.");
  return postJsonWithStatus<Record<string, unknown>>("/api/research", {
    companyId: company.companyId,
    kind: "profile",
    issuer: company.issuer,
    notebook: company.notes,
    portfolio: company.portfolio,
  });
}

export async function syncWorkspaceFilingsWithStatus(companyId: string, filings: WorkspaceCompanyRecord["filings"]) {
  const latest = filings[0];
  if (!companyId || !latest) return failureSharedApiResult("No filing to sync.");
  return postJsonWithStatus<Record<string, unknown>>("/api/research", {
    companyId,
    kind: "filing",
    filing: latest,
  });
}

export async function syncWorkspaceJournalWithStatus(companyId: string, journal: WorkspaceResearchJournalEntry | null) {
  if (!companyId || !journal) return failureSharedApiResult("No journal entry to sync.");
  return postJsonWithStatus<Record<string, unknown>>("/api/research", {
    companyId,
    kind: "journal",
    journal,
  });
}

export async function syncWorkspacePortfolioWithStatus(companyId: string, portfolio: WorkspacePortfolioPlan) {
  if (!companyId) return failureSharedApiResult("No company selected.");
  return postJsonWithStatus<Record<string, unknown>>("/api/research", {
    companyId,
    kind: "portfolio",
    portfolio,
  });
}

export async function fetchSharedResearchBundleWithStatus(companyId: string) {
  if (!companyId) return failureSharedApiResult<SharedResearchBundle>("No company selected.");
  return getJsonWithStatus<SharedResearchBundle>(`/api/research?companyId=${encodeURIComponent(companyId)}`);
}

/**
 * Version of the shared comparison registry this tab last read or wrote.
 *
 * The registry is replaced wholesale on every sync, so a tab writing over a
 * version it never saw drops the companies another tab added. Sending the
 * version back lets the server refuse the stale write (409); the tab then
 * re-reads, merges per company, and retries once.
 */
let sharedRegistryVersion: number | null = null;

function readRegistryVersion(value: unknown): number | null {
  if (value == null || typeof value !== "object") return null;
  const version = (value as { version?: unknown }).version;
  return typeof version === "number" && Number.isInteger(version) && version >= 0 ? version : null;
}

export function resetSharedRegistryVersionForTests() {
  sharedRegistryVersion = null;
}

export async function fetchSharedComparisonRegistryWithStatus(): Promise<SharedApiResult<CompanyRegistry>> {
  const result = await getJsonWithStatus<unknown>("/api/research?kind=comparison-registry");
  if (!result.ok || !result.data) return failureSharedApiResult<CompanyRegistry>("Shared comparison registry unavailable.", result.status);
  // An empty store has no version field: that is version 0, not "unknown".
  sharedRegistryVersion = readRegistryVersion(result.data) ?? 0;
  return successSharedApiResult(readCompanyRegistrySnapshot(result.data), result.status);
}

async function postSharedRegistry(registry: CompanyRegistry) {
  const result = await postJsonWithStatus<Record<string, unknown>>("/api/research", {
    kind: "comparison-registry",
    comparisonRegistry: buildCompanyRegistrySnapshot(registry),
    ...(sharedRegistryVersion != null ? { expectedVersion: sharedRegistryVersion } : {}),
  });
  if (result.ok) sharedRegistryVersion = readRegistryVersion(result.data) ?? sharedRegistryVersion;
  return result;
}

/**
 * The result of a shared-registry write. When the sync had to read the shared
 * registry first (no version known, or another writer won), it wrote the merge
 * of theirs and ours, and `writtenRegistry` is that merge. The caller must take
 * it into local state: its next write holds a current version, so it would
 * otherwise send the local registry alone and drop the companies the merge kept.
 */
export type SharedRegistrySyncResult = SharedApiResult<Record<string, unknown>> & {
  writtenRegistry?: CompanyRegistry | undefined;
};

async function postMergedSharedRegistry(shared: CompanyRegistry, registry: CompanyRegistry): Promise<SharedRegistrySyncResult> {
  const merged = mergeCompanyRegistries(shared, registry);
  const written = await postSharedRegistry(merged);
  return written.ok ? { ...written, writtenRegistry: merged } : written;
}

export async function syncSharedComparisonRegistryWithStatus(registry: CompanyRegistry): Promise<SharedRegistrySyncResult> {
  if (!Object.keys(registry.companies).length) return failureSharedApiResult("No comparison companies to sync.");
  // A tab that never read the shared registry (its hydrate failed) has no
  // version to send, and a write without one is an unconditional replace on
  // the server: this tab's companies would drop every other tenant's. Read it
  // first and merge; if it still cannot be read, do not write.
  if (sharedRegistryVersion == null) {
    const current = await fetchSharedComparisonRegistryWithStatus();
    if (!current.ok || !current.data) {
      return failureSharedApiResult<Record<string, unknown>>("Shared comparison registry could not be read, so it was not written.", current.status);
    }
    return postMergedSharedRegistry(current.data, registry);
  }
  const first = await postSharedRegistry(registry);
  if (first.status !== 409) return first;
  // Another writer won. Re-read, fold their companies into ours
  // (mergeCompanyRegistries: union of companies, richer data and newer
  // traceability per company), and retry once against the version just read.
  const latest = await fetchSharedComparisonRegistryWithStatus();
  if (!latest.ok || !latest.data) return first;
  return postMergedSharedRegistry(latest.data, registry);
}

export async function syncWorkspaceAnalysis(companyId: string, analysis: WorkspaceAnalysisSnapshot | null) {
  if (!companyId || !analysis) return null;
  return postJson("/api/research", {
    companyId,
    kind: "analysis",
    analysis,
  });
}

export async function syncWorkspaceFilings(companyId: string, filings: WorkspaceCompanyRecord["filings"]) {
  const latest = filings[0];
  if (!companyId || !latest) return null;
  return postJson("/api/research", {
    companyId,
    kind: "filing",
    filing: latest,
  });
}

export async function syncWorkspaceValuation(companyId: string, valuation: WorkspaceValuationSnapshot | null) {
  if (!companyId || !valuation) return null;
  return postJson("/api/research", {
    companyId,
    kind: "valuation",
    valuation,
  });
}

export async function syncWorkspacePortfolio(companyId: string, portfolio: WorkspacePortfolioPlan) {
  if (!companyId) return null;
  return postJson("/api/research", {
    companyId,
    kind: "portfolio",
    portfolio,
  });
}

export async function syncWorkspaceJournal(companyId: string, journal: WorkspaceResearchJournalEntry | null) {
  if (!companyId || !journal) return null;
  return postJson("/api/research", {
    companyId,
    kind: "journal",
    journal,
  });
}

export async function syncWorkspaceAlert(companyId: string, alert: Record<string, unknown> | null) {
  if (!companyId || !alert) return null;
  return postJson("/api/research", {
    companyId,
    kind: "alert",
    alert,
  });
}

export async function syncSharedComparisonRegistry(registry: CompanyRegistry) {
  if (!Object.keys(registry.companies).length) return null;
  return postJson("/api/research", {
    kind: "comparison-registry",
    comparisonRegistry: buildCompanyRegistrySnapshot(registry),
  });
}

export async function fetchSharedResearchBundle(companyId: string) {
  if (!companyId) return null;
  return getJson(`/api/research?companyId=${encodeURIComponent(companyId)}`) as Promise<SharedResearchBundle | null>;
}

export async function fetchSharedComparisonRegistry() {
  const payload = await getJson("/api/research?kind=comparison-registry");
  if (!payload) return null;
  return readCompanyRegistrySnapshot(payload);
}

export interface AfesBlackboardOperationPayload {
  session: string;
  operation: "upsert-finding" | "append-debate-log" | "patch-code-state" | "patch-session-metadata" | "replace-snapshot";
  agentId?: string | undefined;
  findingKey?: string | undefined;
  finding?: Record<string, unknown>;
  entry?: Record<string, unknown>;
  code_state?: Record<string, unknown>;
  round?: number | undefined;
  agents_completed?: number | undefined;
  agents_pending?: number | undefined;
  consensus_score?: number | undefined;
  environment?: Record<string, unknown>;
  snapshot?: Record<string, unknown>;
}

export async function fetchAfesBlackboard(session: string) {
  if (!session) return null;
  const payload = await getJson(`/api/blackboard?session=${encodeURIComponent(session)}`);
  if (!payload) return null;
  return readAfesBlackboardSnapshot(payload, session) as AfesBlackboardSnapshot;
}

export async function postAfesBlackboardOperation(payload: AfesBlackboardOperationPayload) {
  if (!payload?.session || !payload?.operation) return null;
  return postJson("/api/blackboard", payload);
}
