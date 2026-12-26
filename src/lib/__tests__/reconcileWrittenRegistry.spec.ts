import { describe, expect, it } from "vitest";
import type { CompanyRegistry, MultiCompanyRecord, RawPeriodData } from "../../engine/types";
import { mergeCompanyRegistries, reconcileWrittenRegistry } from "../companyRegistrySnapshot";

const periods = (id: string, n: number, revenue: number): RawPeriodData[] =>
  Array.from({ length: n }, (_, i) => ({ company_id: id, period_end: `${2020 + i}-03-31`, raw_metric_values: { revenue } }));

const record = (id: string, n = 3, revenue = 1): MultiCompanyRecord => ({
  id, label: id, rawData: periods(id, n, revenue), recastData: [], traceability: null, companyType: null, sector: null,
});

const registry = (...records: MultiCompanyRecord[]): CompanyRegistry => ({
  companies: Object.fromEntries(records.map((r) => [r.id, r])),
});

describe("reconcileWrittenRegistry", () => {
  it("adds the companies the shared side contributed", () => {
    const tcs = record("TCS");
    const submitted = registry(tcs);
    const written = registry(record("HDFC"), tcs);
    const result = reconcileWrittenRegistry(submitted, submitted, written);
    expect(Object.keys(result.companies).sort()).toEqual(["HDFC", "TCS"]);
  });

  it("keeps a record edited while the write was in flight, where a plain merge hands the tie to the stale one", () => {
    // Codex (P2): an upload is stored with no envelope; against the same-length
    // record submitted before it, mergeCompanyRecord's tie goes to the incoming
    // (written, stale) record.
    const before = record("SBIN", 3, 1);
    const revised = record("SBIN", 3, 2);
    const submitted = registry(before);
    const written = registry(record("HDFC"), before);
    const local = registry(revised);
    expect(mergeCompanyRegistries(local, written).companies.SBIN!.rawData).toBe(before.rawData);

    const result = reconcileWrittenRegistry(local, submitted, written);
    expect(result.companies.SBIN).toBe(revised);
    expect(result.companies.HDFC).toBeDefined();
  });

  it("takes the written record for a company unchanged since it was submitted", () => {
    const submittedTcs = record("TCS", 3);
    const sharedNewer = record("TCS", 5);
    const submitted = registry(submittedTcs);
    const result = reconcileWrittenRegistry(submitted, submitted, registry(sharedNewer));
    expect(result.companies.TCS).toBe(sharedNewer);
  });

  it("returns the local registry itself when the written merge changes nothing", () => {
    // A new object would schedule another sync, and two tabs recovering from
    // each other would rewrite the shared registry indefinitely (Codex P2).
    const tcs = record("TCS");
    const local = registry(tcs);
    const written = registry({ ...tcs });
    expect(reconcileWrittenRegistry(local, local, written)).toBe(local);
  });

  it("leaves a company removed meanwhile removed", () => {
    const tcs = record("TCS");
    const infy = record("INFY");
    const submitted = registry(tcs, infy);
    const local = registry(tcs);
    const result = reconcileWrittenRegistry(local, submitted, registry(tcs, infy, record("HDFC")));
    expect(Object.keys(result.companies).sort()).toEqual(["HDFC", "TCS"]);
  });

  it("lets a local record that appeared meanwhile win a tie against the shared one", () => {
    const localHdfc = record("HDFC", 3, 2);
    const submitted = registry(record("TCS"));
    const local = registry(submitted.companies.TCS!, localHdfc);
    const result = reconcileWrittenRegistry(local, submitted, registry(record("HDFC", 3, 1), submitted.companies.TCS!));
    expect(result.companies.HDFC!.rawData).toBe(localHdfc.rawData);
  });
});
