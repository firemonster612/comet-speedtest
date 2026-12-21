import { absolutePhaseLimitMs } from "../config/defaults";
import type { ThroughputPhase } from "../results/resultTypes";
import { nowMs } from "./lifecycle";

// A phase whose rate changes slowly may run on until the whole test takes this long.
const extendedTestMs = 28_000;

// Absolute deadlines include reachability, idle probes, worker startup and retries.
export function budgetDeadlines(
  start: number,
  now: number,
  idle: number | null | undefined,
  phaseCount: number,
) {
  // Without an idle RTT there is no budget, and no phase runs past its cap.
  if (idle == null) {
    return {
      download: Infinity,
      upload: Infinity,
      extended: { download: -Infinity, upload: -Infinity },
    };
  }
  const extra =
    150 * Math.min(30, Math.max(0, idle - 50)) + 40 * Math.max(0, idle - 80);
  // Reserve 500 ms for the result UI and 50 ms for dispatch jitter.
  const split = (testMs: number) => {
    const remaining = Math.floor(start + testMs - 550 - now);
    const upload = now + remaining;
    // Upload starts later and needs receipt polls. It inherits unused download time.
    const download =
      phaseCount === 2
        ? now + Math.floor((remaining - Math.max(1000, 3 * idle)) / 2)
        : upload;
    return { download, upload };
  };
  const normal = split(14_600 + extra);
  return { ...normal, extended: split(Math.max(extendedTestMs, 14_600 + extra)) };
}

/** A phase's deadlines. An extended download leaves the upload its usual share. */
export function phaseDeadlines(
  deadlines: ReturnType<typeof budgetDeadlines>,
  phase: ThroughputPhase,
  downloadExtended: boolean | undefined,
) {
  const budgetDeadline =
    phase === "upload" && downloadExtended
      ? Math.max(deadlines.upload, nowMs() + deadlines.upload - deadlines.download)
      : deadlines[phase];
  return { budgetDeadline, extendDeadline: deadlines.extended[phase] };
}

/**
 * A phase's hard limit: 12 s, or from 400 ms thirty round trips (18 s at
 * 600 ms), where the first byte waits on handshakes through a full queue.
 */
export function phaseLimitMs(idleRttMs: number): number {
  return Math.max(absolutePhaseLimitMs, 30 * idleRttMs);
}
