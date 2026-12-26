/**
 * @vitest-environment node
 */
import path from "node:path";
import { describe, expect, it } from "vitest";
import { dataDir, marketCachePath } from "./fsStore";

describe("marketCachePath", () => {
  it("names a file inside the market cache for real symbols", () => {
    for (const symbol of ["TCS", "M&M", "BAJAJ-AUTO", "RELIANCE.NS"]) {
      const file = marketCachePath(symbol, "2026-12-24");
      expect(path.dirname(file)).toBe(path.join(dataDir(), "market-cache"));
      expect(path.basename(file)).toBe(`${symbol}-2026-12-24.json`);
    }
  });

  it.each(["../../../X", "..\\..\\X", "A/B", "..", "", "X".repeat(41)])(
    "refuses a symbol that could leave the cache: %j",
    (symbol) => {
      expect(() => marketCachePath(symbol, "2026-12-24")).toThrow(/Refusing market cache path/);
    },
  );

  it("refuses a date that is not a calendar day", () => {
    expect(() => marketCachePath("TCS", "../x")).toThrow(/Refusing/);
  });
});
