/** @vitest-environment jsdom (mounts through react-dom/client) */
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { ShiftInput } from "../sections/ForecastSection";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** The field as the Forecast section holds it: the shift in fractions, set by the field or from outside. */
function Harness({ onRender, initial = 0 }: { onRender: (state: { shift: number; set: (shift: number) => void }) => void; initial?: number }) {
  const [shift, setShift] = useState(initial);
  onRender({ shift, set: setShift });
  return <ShiftInput shift={shift} onShift={setShift} />;
}

/** Type into the field the way a browser reports it: set the value, then fire `input`. */
function type(input: HTMLInputElement, text: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  setter.call(input, text);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

describe("ShiftInput", () => {
  let root: Root | null = null;
  afterEach(() => {
    act(() => root?.unmount());
    root = null;
    document.body.replaceChildren();
  });

  async function mount(initial = 0) {
    const container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    const state: { shift: number; set: (shift: number) => void } = { shift: initial, set: () => {} };
    await act(async () => {
      root!.render(<Harness initial={initial} onRender={(s) => Object.assign(state, s)} />);
    });
    return { input: container.querySelector("input")!, state };
  }

  it("shows a typed 7 as 7, and shifts by 7 points", async () => {
    // Rebuilt from the fraction, 0.07 × 100 read back as 7.000000000000001.
    const { input, state } = await mount();
    await act(async () => type(input, "7"));
    expect(state.shift).toBeCloseTo(0.07, 12);
    expect(input.value).toBe("7");
  });

  it("keeps a cleared field empty, so a negative number can be typed into it", async () => {
    // Rebuilt from the fraction, a cleared field came straight back as "0".
    const { input, state } = await mount(0.02);
    await act(async () => type(input, ""));
    expect(state.shift).toBe(0);
    expect(input.value).toBe("");
    await act(async () => type(input, "-1.5"));
    expect(state.shift).toBeCloseTo(-0.015, 12);
    expect(input.value).toBe("-1.5");
  });

  it("shows a shift set from outside, such as Reset", async () => {
    const { input, state } = await mount();
    await act(async () => type(input, "2"));
    expect(state.shift).toBeCloseTo(0.02, 12);
    await act(async () => state.set(0));
    expect(input.value).toBe("0");
  });

  it("starts from the shift it is given, without float noise", async () => {
    const { input } = await mount(0.07);
    expect(input.value).toBe("7");
  });
});
