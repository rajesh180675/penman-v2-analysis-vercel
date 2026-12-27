/**
 * Whether a beta-pack refresh may overwrite the pinned pack
 * (src/engine/marketPacks/indiaEquityBetaPack.ts).
 *
 * The refresh used to write whatever it had. With every fetch failing (Yahoo
 * rate-limiting, no network) that was an empty pack dated "0000-00-00", and
 * every company's ke fell back to its sector prior. With some failing, those
 * companies silently lost a measured beta. A company whose series was fetched
 * but is too short to regress is a fact about the company and is listed; a
 * failed fetch is a fact about this run, and leaves the pinned pack alone.
 */
export interface BetaPackWriteDecision {
  readonly write: boolean;
  /** Why the pinned pack is left as it is; null when it may be written. */
  readonly reason: string | null;
}

export function betaPackWriteDecision(args: {
  /** Constituents with a regression. */
  readonly regressed: number;
  /** Constituents whose price series could not be fetched. */
  readonly fetchFailures: number;
  readonly allowPartial: boolean;
}): BetaPackWriteDecision {
  if (args.regressed === 0) {
    return {
      write: false,
      reason: "No constituent regressed, so the pinned pack is left as it is: writing would empty it and date it 0000-00-00.",
    };
  }
  if (args.fetchFailures > 0 && !args.allowPartial) {
    return {
      write: false,
      reason: `${args.fetchFailures} price series could not be fetched, so the pinned pack is left as it is. ` +
        "Rerun, or pass --allow-partial to write without them (each then resolves to its sector prior).",
    };
  }
  return { write: true, reason: null };
}
