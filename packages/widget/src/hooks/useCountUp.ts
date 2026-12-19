import { useEffect, useRef, useState, useSyncExternalStore } from "react";

const REDUCED_MOTION_QUERY = "(prefers-reduced-motion: reduce)";

function subscribeReducedMotion(onStoreChange: () => void): () => void {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return () => {};
  }
  const query = window.matchMedia(REDUCED_MOTION_QUERY);
  query.addEventListener("change", onStoreChange);
  return () => query.removeEventListener("change", onStoreChange);
}

function getReducedMotionSnapshot(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return false;
  }
  return window.matchMedia(REDUCED_MOTION_QUERY).matches;
}

/** Live-updating `(prefers-reduced-motion: reduce)` flag. */
function usePrefersReducedMotion(): boolean {
  return useSyncExternalStore(
    subscribeReducedMotion,
    getReducedMotionSnapshot,
    () => false,
  );
}

/** Rises toward a higher target with this time constant… */
const RISE_MS = 700;
/** …and drifts toward a lower one this slowly, so the meter climbs, then
 * settles and keeps moving gently instead of bouncing with each sample. */
const FALL_MS = 3000;

/** Retarget the meter from its last displayed reading. Never invent a zero
 * sample when switching directions or waiting for the first measurement. */
export function useCountUp(target: number | null): number | null {
  const reduced = usePrefersReducedMotion();
  const [value, setValue] = useState(target);
  const reading = useRef(target);

  useEffect(() => {
    if (
      reduced ||
      target === null ||
      reading.current === null ||
      reading.current === target
    ) {
      reading.current = target;
      setValue(target);
      return;
    }

    let previous = performance.now();
    let frame: number;
    const step = (now: number): void => {
      const elapsed = Math.max(0, now - previous);
      previous = now;
      // Exponential decay keeps the same response at any display refresh rate.
      const current = reading.current ?? target;
      const tau = current < target ? RISE_MS : FALL_MS;
      const remaining = (current - target) * Math.exp(-elapsed / tau);
      const next = Math.abs(remaining) < 1 ? target : target + remaining;
      reading.current = next;
      setValue(next);
      if (next !== target) {
        frame = requestAnimationFrame(step);
      }
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [target, reduced]);

  return reduced || target === null ? target : (value ?? target);
}
