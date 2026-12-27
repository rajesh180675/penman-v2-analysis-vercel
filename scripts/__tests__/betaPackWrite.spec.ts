import { describe, expect, it } from "vitest";
import { betaPackWriteDecision } from "../lib/betaPackWrite";

describe("betaPackWriteDecision", () => {
  it("never writes an empty pack", () => {
    // Every fetch failing used to write a pack with no constituents dated
    // 0000-00-00, and every ke fell back to its sector prior.
    const decision = betaPackWriteDecision({ regressed: 0, fetchFailures: 33, allowPartial: true });
    expect(decision.write).toBe(false);
  });

  it("leaves the pinned pack alone when any series could not be fetched", () => {
    const decision = betaPackWriteDecision({ regressed: 30, fetchFailures: 3, allowPartial: false });
    expect(decision).toMatchObject({ write: false });
    expect(decision.reason).toContain("--allow-partial");
  });

  it("writes a partial pack only when asked to", () => {
    expect(betaPackWriteDecision({ regressed: 30, fetchFailures: 3, allowPartial: true })).toEqual({ write: true, reason: null });
  });

  it("writes when every series was fetched, short ones listed rather than failed", () => {
    expect(betaPackWriteDecision({ regressed: 31, fetchFailures: 0, allowPartial: false })).toEqual({ write: true, reason: null });
  });
});
