/** @vitest-environment jsdom (mounts through react-dom/client) */
/**
 * Peers in an as-of view. The company's row is its run as of the date: the
 * latest year ending on or before it, valued at that year's valuation date,
 * with no price. The peers were run on their latest year and carried to
 * today's price, so one column held two bases. Each peer is now run as of the
 * same date.
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { LegacyAnalysisRunExecutionResult } from "../../engine/analysisRun";
import type { LibraryCompany } from "../../components/data-entry/companyRegistry";
import type { CompanyRunCache } from "../companyRun";
import { usePeerRuns } from "../hooks";
import { PeersSection } from "../sections/PeersSection";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const co = (ticker: string, name: string): LibraryCompany => ({ folder: ticker, name, ticker, sector: "", type: "it-services", description: "", emoji: "" });
const result = { status: "completed", run: {}, materialization: { pipelineResult: { periods: [] }, commandCenter: null } } as unknown as LegacyAnalysisRunExecutionResult;

function Probe({ peers, asOf, cache }: { peers: readonly LibraryCompany[]; asOf: string | null; cache: CompanyRunCache }) {
  usePeerRuns(peers, true, asOf, cache);
  return null;
}

describe("Peers in an as-of view", () => {
  let root: Root | null = null;
  afterEach(() => {
    act(() => root?.unmount());
    root = null;
    document.body.replaceChildren();
  });

  async function runPeers(asOf: string | null) {
    const get = vi.fn(async () => ({ status: "ready" as const, result }));
    const cache = { get } as unknown as CompanyRunCache;
    const container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    const peers = [co("INFY", "Infosys"), co("WIPRO", "Wipro")];
    await act(async () => {
      root!.render(<Probe peers={peers} asOf={asOf} cache={cache} />);
    });
    return get.mock.calls.map((call) => [(call as unknown[])[0] as LibraryCompany, (call as unknown[])[2]]);
  }

  it("runs each peer as of the view's date", async () => {
    const calls = await runPeers("2023-03-31");
    expect(calls.map(([peer, asOf]) => [(peer as LibraryCompany).ticker, asOf])).toEqual([["INFY", "2023-03-31"], ["WIPRO", "2023-03-31"]]);
  });

  it("runs each peer on its latest year outside an as-of view", async () => {
    const calls = await runPeers(null);
    expect(calls.map(([, asOf]) => asOf)).toEqual([null, null]);
  });

  it("says the peers stand as of the same date", () => {
    const me = co("TCS", "TCS");
    const html = renderToStaticMarkup(
      <PeersSection company={me} result={result} peers={[co("INFY", "Infosys")]} peerRuns={null} onLoadPeers={() => {}} asOf="2023-03-31" />,
    );
    expect(html).toContain("each as of <strong>2023-03-31</strong> like the company");
    expect(html).not.toContain("latest reported year");
    const latest = renderToStaticMarkup(
      <PeersSection company={me} result={result} peers={[co("INFY", "Infosys")]} peerRuns={null} onLoadPeers={() => {}} />,
    );
    expect(latest).toContain("latest reported year");
  });
});
