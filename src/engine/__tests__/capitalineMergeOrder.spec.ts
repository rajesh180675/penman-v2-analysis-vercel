/**
 * Two files of the same standard that disagree on a line: which one is kept
 * must not depend on the order the archive happens to list them in.
 *
 * The merge keeps the first non-null value it reads for a line at equal
 * precedence. Before the entries were sorted by name, that "first" was the
 * archive's central-directory order, so re-zipping the same export in another
 * order changed the figure the run valued.
 */
import { describe, expect, it } from "vitest";
import { parseCapitalineZip } from "../capitalineParser";

function balanceSheet(totalAssets2025: number): string {
  return `
  <table>
    <tr><td>Particulars</td><td>202403</td><td>202503</td></tr>
    <tr><td><label style="padding-left:15px;">Total Assets</label></td><td>1000</td><td>${totalAssets2025}</td></tr>
    <tr><td><label style="padding-left:15px;">Total Shareholders Funds</label></td><td>400</td><td>480</td></tr>
  </table>`;
}

async function zipInOrder(members: Array<[string, string]>): Promise<Uint8Array> {
  const JSZip = (await import("jszip")).default;
  const zip = new JSZip();
  for (const [name, content] of members) zip.file(name, content);
  return zip.generateAsync({ type: "uint8array" });
}

function totalAssets(periods: Array<{ period_end: string; raw_metric_values: Record<string, number | null> }>, periodEnd: string): number | null | undefined {
  const period = periods.find((p) => p.period_end === periodEnd);
  if (!period) return undefined;
  const key = Object.keys(period.raw_metric_values).find((k) => /total assets/i.test(k));
  return key ? period.raw_metric_values[key] : undefined;
}

describe("Capitaline merge order between files of the same standard", () => {
  const first: [string, string] = ["a/BalanceSheet_INDAS.xls", balanceSheet(1200)];
  const second: [string, string] = ["b/BalanceSheet_INDAS.xls", balanceSheet(1300)];

  it("keeps the same figure whichever order the archive lists the files in", async () => {
    const forward = await parseCapitalineZip(await zipInOrder([first, second]), { companyId: "TEST", filename: "TEST.zip" });
    const reversed = await parseCapitalineZip(await zipInOrder([second, first]), { companyId: "TEST", filename: "TEST.zip" });

    expect(totalAssets(forward.periods, "2025-03-31")).toBe(1200);
    expect(totalAssets(reversed.periods, "2025-03-31")).toBe(1200);
    expect(reversed.periods).toEqual(forward.periods);
  });

  it("counts the line the two files disagree on, and only that line", async () => {
    const parsed = await parseCapitalineZip(await zipInOrder([second, first]), { companyId: "TEST", filename: "TEST.zip" });
    expect(parsed.debug.metrics.samePrecedenceConflicts).toBe(1);
  });

  it("counts nothing when the files agree", async () => {
    const parsed = await parseCapitalineZip(
      await zipInOrder([["b/BalanceSheet_INDAS.xls", balanceSheet(1200)], first]),
      { companyId: "TEST", filename: "TEST.zip" },
    );
    expect(parsed.debug.metrics.samePrecedenceConflicts).toBe(0);
  });
});
