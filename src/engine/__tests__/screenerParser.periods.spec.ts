import { describe, expect, it } from "vitest";
import { parseScreenerTabDelimited } from "../screenerParser";

const table = (headers: string[]) =>
  [["Narration", ...headers].join("\t"), ["Sales", ...headers.map((_, i) => String(100 + i))].join("\t")].join("\n");

describe("Screener column headers", () => {
  it("dates each column at the end of its own month", () => {
    // It used to keep only the year: "Dec 2023" was dated 2023-03-31.
    const periods = parseScreenerTabDelimited(table(["Dec 2022", "Dec 2023", "Mar 2024", "Jun 2024", "Sep-2024"])).map((p) => p.period_end);
    expect(periods).toEqual(["2022-12-31", "2023-12-31", "2024-03-31", "2024-06-30", "2024-09-30"]);
  });

  it("reads a year with no month as the 31 March fiscal year-end", () => {
    expect(parseScreenerTabDelimited(table(["FY2023", "2024"])).map((p) => p.period_end)).toEqual(["2023-03-31", "2024-03-31"]);
  });

  it("gives February its last day", () => {
    expect(parseScreenerTabDelimited(table(["Feb 2024"])).map((p) => p.period_end)).toEqual(["2024-02-29"]);
  });
});
