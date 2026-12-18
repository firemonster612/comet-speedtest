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
export function usePrefersReducedMotion(): boolean {
  return useSyncExternalStore(
    subscribeReducedMotion,
    getReducedMotionSnapshot,
    () => false,
  );
}

/** Retarget the meter from its last displayed reading. Never invent a zero
 * sample when switching directions or waiting for the first measurement. */
export function useCountUp(target: number | null, durationMs = 280): number | null {
  const reduced = usePrefersReducedMotion();
  const [value, setValue] = useState(target);
  const reading = useRef(target);

  useEffect(() => {
    const from = reading.current;
    if (
      reduced ||
      durationMs <= 0 ||
      target === null ||
      from === null ||
      from === target
    ) {
      reading.current = target;
      setValue(target);
      return;
    }

    const start = performance.now();
    let frame: number;
    const step = (now: number): void => {
      const t = Math.max(0, Math.min(1, (now - start) / durationMs));
      const next = target + (from - target) * (1 - t) ** 3;
      reading.current = next;
      setValue(next);
      if (t < 1) {
        frame = requestAnimationFrame(step);
      }
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [target, reduced, durationMs]);

  return reduced || target === null ? target : (value ?? target);
}
