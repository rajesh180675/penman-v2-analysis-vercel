/** @vitest-environment jsdom (mounts through react-dom/client) */
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CompanyRegistry } from "../../engine/types";
import { resetSharedRegistryVersionForTests } from "../../lib/sharedResearchApi";

vi.mock("../../lib/comparisonRegistryKv", () => ({
  loadComparisonRegistryFromKv: vi.fn(async () => null),
  saveComparisonRegistryToKv: vi.fn(async () => undefined),
}));
vi.mock("../../lib/companyRegistryStore", () => ({ persistCompanyRegistry: vi.fn() }));

import { useRegistryPersistence } from "../useRegistryPersistence";

function company(id: string) {
  return { id, label: id, rawData: [], recastData: [], traceability: null, companyType: null, sector: null };
}

/**
 * The shared registry endpoint, enforcing the expectedVersion contract. Its
 * first GET fails, as a hydrate read can.
 */
function fakeServer(initial: Record<string, unknown>) {
  const state = { version: 0, companies: { ...initial }, gets: 0 };
  const fetchMock = vi.fn(async (_path: string, init?: { method?: string; body?: string }) => {
    if (init?.method === "POST") {
      const body = JSON.parse(init.body ?? "{}");
      if (typeof body.expectedVersion === "number" && body.expectedVersion !== state.version) {
        return { ok: false, status: 409, json: async () => ({ error: "conflict" }) };
      }
      state.version += 1;
      state.companies = body.comparisonRegistry.companies;
      return { ok: true, status: 200, json: async () => ({ ok: true, version: state.version }) };
    }
    state.gets += 1;
    if (state.gets === 1) return { ok: false, status: 503, json: async () => ({ error: "unavailable" }) };
    return {
      ok: true,
      status: 200,
      json: async () => ({ schemaVersion: "2026-04-comparison-registry-v1", storedAt: null, companies: state.companies, version: state.version }),
    };
  });
  return { state, fetchMock };
}

let setRegistryFromTest: ((updater: (prev: CompanyRegistry) => CompanyRegistry) => void) | null = null;

function Harness({ initial }: { initial: CompanyRegistry }) {
  const [registry, setRegistry] = useState(initial);
  setRegistryFromTest = setRegistry;
  useRegistryPersistence(registry, setRegistry, { localWriteDelayMs: 0, remoteSyncDelayMs: 0 });
  return null;
}

const settle = async () => {
  for (let i = 0; i < 6; i += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
  }
};

describe("useRegistryPersistence after a failed hydrate", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    resetSharedRegistryVersionForTests();
    container = document.createElement("div");
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    vi.unstubAllGlobals();
    setRegistryFromTest = null;
  });

  it("keeps the shared companies the recovery write merged in when the next change syncs", async () => {
    // Shared HDFC, local TCS, the hydrate read fails. The recovery sync writes
    // HDFC + TCS; adding INFY then used to write TCS + INFY over it.
    const server = fakeServer({ HDFC: company("HDFC") });
    vi.stubGlobal("fetch", server.fetchMock);

    act(() => root.render(<Harness initial={{ companies: { TCS: company("TCS") } }} />));
    await settle();
    expect(Object.keys(server.state.companies).sort()).toEqual(["HDFC", "TCS"]);

    act(() => setRegistryFromTest!((prev) => ({ companies: { ...prev.companies, INFY: company("INFY") } })));
    await settle();
    expect(Object.keys(server.state.companies).sort()).toEqual(["HDFC", "INFY", "TCS"]);
  });

  it("does not write again when the recovery merge adds nothing the tab lacks", async () => {
    const server = fakeServer({ TCS: company("TCS") });
    vi.stubGlobal("fetch", server.fetchMock);

    act(() => root.render(<Harness initial={{ companies: { TCS: company("TCS") } }} />));
    await settle();
    const posts = server.fetchMock.mock.calls.filter(([, init]) => init?.method === "POST");
    expect(posts).toHaveLength(1);
  });
});
