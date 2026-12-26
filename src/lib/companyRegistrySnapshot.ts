import type { AnalysisTraceabilityEnvelope } from "../engine/analysisTraceability";
import { TRACEABILITY_SCHEMA_VERSION } from "../engine/policyVersions";
import { CompanyRegistry, MultiCompanyRecord } from "../engine/types";
import { recordSchemaMigration } from "./schemaMigration";

export const COMPANY_REGISTRY_SNAPSHOT_SCHEMA_VERSION = "2026-04-comparison-registry-v1";

export interface CompanyRegistrySnapshot {
  schemaVersion: typeof COMPANY_REGISTRY_SNAPSHOT_SCHEMA_VERSION;
  storedAt: string | null;
  companies: Record<string, MultiCompanyRecord>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function sanitizeTraceabilityEnvelope(value: unknown, companyId?: string): AnalysisTraceabilityEnvelope | null {
  if (!isRecord(value)) return null;
  if (value.schemaVersion !== TRACEABILITY_SCHEMA_VERSION) {
    // Schema mismatch — reject loudly so the run is flagged for re-execution.
    // Telemetry lets ops see migration volume in DebugPanel.
    if (typeof value.schemaVersion === "string") {
      recordSchemaMigration(value.schemaVersion, TRACEABILITY_SCHEMA_VERSION, {
        source: "registry",
        companyId,
      });
    }
    return null;
  }
  if (!("generatedAt" in value) || (value.generatedAt !== null && typeof value.generatedAt !== "string")) return null;
  if (!isRecord(value.runContext) || !isRecord(value.policyVersions) || !isRecord(value.confidence) || !isRecord(value.rigor)) return null;
  return value as unknown as AnalysisTraceabilityEnvelope;
}

export function sanitizeCompanyRecord(value: unknown): MultiCompanyRecord | null {
  if (!isRecord(value)) return null;
  if (typeof value.id !== "string" || !value.id) return null;
  return {
    id: value.id,
    label: typeof value.label === "string" && value.label ? value.label : value.id,
    rawData: Array.isArray(value.rawData) ? value.rawData : [],
    recastData: Array.isArray(value.recastData) ? value.recastData : [],
    traceability: sanitizeTraceabilityEnvelope(value.traceability, value.id),
    companyType: typeof value.companyType === "string" ? value.companyType as MultiCompanyRecord["companyType"] : null,
    sector: typeof value.sector === "string" && value.sector ? value.sector : null,
  };
}

function sanitizeCompaniesMap(value: unknown) {
  if (!isRecord(value)) return {};
  return Object.entries(value).reduce<Record<string, MultiCompanyRecord>>((acc, [companyId, recordValue]) => {
    const record = sanitizeCompanyRecord(recordValue);
    if (!record) return acc;
    acc[companyId] = record.id === companyId ? record : { ...record, id: companyId };
    return acc;
  }, {});
}

export function readCompanyRegistrySnapshot(value: unknown): CompanyRegistry {
  if (!isRecord(value)) return { companies: {} };
  if ("schemaVersion" in value && value.schemaVersion !== COMPANY_REGISTRY_SNAPSHOT_SCHEMA_VERSION) {
    return { companies: {} };
  }
  return {
    companies: sanitizeCompaniesMap(value.companies),
  };
}

export function buildCompanyRegistrySnapshot(registry: CompanyRegistry, storedAt = new Date().toISOString()): CompanyRegistrySnapshot {
  return {
    schemaVersion: COMPANY_REGISTRY_SNAPSHOT_SCHEMA_VERSION,
    storedAt,
    companies: registry.companies,
  };
}

function compareIsoTimestamps(left: string | null | undefined, right: string | null | undefined) {
  const leftValue = typeof left === "string" ? left : "";
  const rightValue = typeof right === "string" ? right : "";
  if (leftValue === rightValue) return 0;
  return leftValue > rightValue ? 1 : -1;
}

/**
 * A record's data and its envelope are one run's output, so they are taken
 * together. They used to be picked separately — the data by length, the
 * envelope by `generatedAt` — so a corrected 8-period re-run over a stored
 * 10-period one kept the stale 10 periods under the new run's envelope, which
 * then certified a rigor level for data it never analysed.
 *
 * Both analysed: the newer run wins whole. One analysed: it wins unless the
 * other carries strictly more data (a newer upload not yet run), so an envelope
 * dropped on a schema mismatch does not erase the one stored beside it.
 * Neither: the longer data wins.
 */
function mergeCompanyRecord(current: MultiCompanyRecord, incoming: MultiCompanyRecord): MultiCompanyRecord {
  const analysed = (record: MultiCompanyRecord) => typeof record.traceability?.generatedAt === "string";
  let run: MultiCompanyRecord;
  if (analysed(incoming) && analysed(current)) {
    run = compareIsoTimestamps(incoming.traceability!.generatedAt, current.traceability!.generatedAt) >= 0 ? incoming : current;
  } else if (analysed(incoming) !== analysed(current)) {
    const [withRun, without] = analysed(incoming) ? [incoming, current] : [current, incoming];
    run = without.rawData.length > withRun.rawData.length ? without : withRun;
  } else {
    run = incoming.rawData.length >= current.rawData.length ? incoming : current;
  }

  return {
    id: incoming.id || current.id,
    label: incoming.label || current.label || incoming.id || current.id,
    rawData: run.rawData,
    recastData: run.recastData,
    traceability: run.traceability ?? null,
    companyType: incoming.companyType ?? current.companyType ?? null,
    sector: incoming.sector ?? current.sector ?? null,
  };
}

export function mergeCompanyRegistries(current: CompanyRegistry, incoming: CompanyRegistry): CompanyRegistry {
  const nextCompanies = { ...current.companies };
  for (const [companyId, incomingRecord] of Object.entries(incoming.companies)) {
    const currentRecord = nextCompanies[companyId];
    nextCompanies[companyId] = currentRecord ? mergeCompanyRecord(currentRecord, incomingRecord) : incomingRecord;
  }
  return { companies: nextCompanies };
}

/**
 * Takes the merge a sync wrote into local state without undoing what changed
 * locally while the write was in flight. `submitted` is the registry the sync
 * was given; `written` is what it stored (theirs merged with `submitted`).
 *
 * - A company the tab did not submit came from the shared side: it is added,
 *   or merged under a local record that appeared meanwhile (the local one
 *   winning a tie).
 * - A submitted company still holding the record it was submitted with takes
 *   the written one, which may carry the shared side's newer run.
 * - A submitted company edited or removed since is left as the tab has it. A
 *   plain merge would hand a tie to the stale written record (an upload stored
 *   with no envelope, against the same-length record submitted before it).
 */
export function reconcileWrittenRegistry(
  local: CompanyRegistry,
  submitted: CompanyRegistry,
  written: CompanyRegistry,
): CompanyRegistry {
  const companies = { ...local.companies };
  let changed = false;
  const take = (companyId: string, current: MultiCompanyRecord | undefined, next: MultiCompanyRecord) => {
    if (current && sameCompanyRun(current, next)) return;
    companies[companyId] = next;
    changed = true;
  };
  for (const [companyId, writtenRecord] of Object.entries(written.companies)) {
    const localRecord = companies[companyId];
    if (!Object.prototype.hasOwnProperty.call(submitted.companies, companyId)) {
      take(companyId, localRecord, localRecord ? mergeCompanyRecord(writtenRecord, localRecord) : writtenRecord);
    } else if (localRecord !== undefined && localRecord === submitted.companies[companyId]) {
      take(companyId, localRecord, writtenRecord);
    }
  }
  // Unchanged, the tab keeps the registry it has: a new object would schedule
  // another sync for nothing, and two tabs recovering from each other's writes
  // would then rewrite the shared registry indefinitely.
  return changed ? { companies } : local;
}

/** The same run of the same company: the merge picked these very arrays and envelope. */
function sameCompanyRun(a: MultiCompanyRecord, b: MultiCompanyRecord): boolean {
  return a.rawData === b.rawData
    && a.recastData === b.recastData
    && (a.traceability ?? null) === (b.traceability ?? null)
    && a.id === b.id
    && a.label === b.label
    && (a.companyType ?? null) === (b.companyType ?? null)
    && (a.sector ?? null) === (b.sector ?? null);
}
