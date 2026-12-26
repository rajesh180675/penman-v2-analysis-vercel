/**
 * @vitest-environment node
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { NSE_SYMBOL_REGISTRY, resolveFolderFromSymbol, resolveNseSymbol } from "../nseSymbolRegistry";

const registry: Array<{ folder: string; ticker: string }> = JSON.parse(
  readFileSync(join(process.cwd(), "public", "data", "companies", "registry.json"), "utf8"),
);

describe("resolveNseSymbol", () => {
  it("resolves every registry ticker to itself and every folder to its ticker", () => {
    // The default UI asks the market-data route for the registry ticker. A
    // substring match sent "LT" to HDFC Life ("…Company Ltd"), so L&T's page
    // showed HDFC Life's price, labelled live.
    for (const { folder, ticker } of registry) {
      expect(resolveNseSymbol(ticker), ticker).toBe(ticker);
      expect(resolveNseSymbol(ticker.toLowerCase()), ticker.toLowerCase()).toBe(ticker);
      expect(resolveNseSymbol(folder), folder).toBe(ticker);
      expect(resolveFolderFromSymbol(ticker), ticker).toBe(folder);
    }
  });

  it("matches a partial name on whole words only", () => {
    expect(resolveNseSymbol("Larsen")).toBe("LT");
    expect(resolveNseSymbol("Tata Steel Ltd")).toBe("TATASTEEL");
    expect(resolveNseSymbol("Asian Paints Limited")).toBe("ASIANPAINT");
    expect(resolveNseSymbol("HDFC Life")).toBe("HDFCLIFE");
    // Inside a longer word is not a match.
    expect(resolveNseSymbol("paint")).toBeNull();
    expect(resolveNseSymbol("Unknown Co")).toBeNull();
  });

  it("is generated from registry.json", () => {
    const fromRegistry = Object.fromEntries(registry.map(({ folder, ticker }) => [folder, ticker]));
    expect(NSE_SYMBOL_REGISTRY).toEqual(fromRegistry);
  });
});
