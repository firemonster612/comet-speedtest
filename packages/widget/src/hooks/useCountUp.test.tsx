import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";

import { useCountUp } from "./useCountUp";

function Digits({ target }: { target: number }) {
  return <output>{useCountUp(target)}</output>;
}

it("keeps easing between samples and snaps to the target with reduced motion", async () => {
  const container = document.createElement("div");
  const root = createRoot(container);
  const preference = new EventTarget();
  let reduced = false;
  vi.stubGlobal("matchMedia", () => Object.assign(preference, { matches: reduced }));
  vi.useFakeTimers();
  try {
    await act(() => root.render(<Digits target={10} />));
    await act(() => root.render(<Digits target={100} />));
    await act(() => vi.advanceTimersByTimeAsync(320));
    const midway = Number(container.textContent);
    expect(midway).toBeGreaterThan(10);
    expect(midway).toBeLessThan(100);
    await act(() => vi.advanceTimersByTimeAsync(160));
    expect(Number(container.textContent)).toBeGreaterThan(midway);
    await act(() => vi.advanceTimersByTimeAsync(5000));
    expect(Number(container.textContent)).toBeCloseTo(100);
    reduced = true;
    await act(() => {
      preference.dispatchEvent(new Event("change"));
    });
    await act(() => root.render(<Digits target={25} />));
    expect(container.textContent).toBe("25");
  } finally {
    await act(() => root.unmount());
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it("falls toward a lower target more slowly than it rises", async () => {
  const container = document.createElement("div");
  const root = createRoot(container);
  vi.stubGlobal("matchMedia", () =>
    Object.assign(new EventTarget(), { matches: false }),
  );
  vi.useFakeTimers();
  try {
    await act(() => root.render(<Digits target={0} />));
    await act(() => root.render(<Digits target={100} />));
    await act(() => vi.advanceTimersByTimeAsync(700));
    const risen = Number(container.textContent); // share of the gap covered in 700 ms
    await act(() => vi.advanceTimersByTimeAsync(10_000));
    await act(() => root.render(<Digits target={0} />));
    await act(() => vi.advanceTimersByTimeAsync(700));
    const fallen = 100 - Number(container.textContent);
    expect(risen).toBeGreaterThan(50);
    expect(fallen).toBeLessThan(risen / 2);
  } finally {
    await act(() => root.unmount());
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});
