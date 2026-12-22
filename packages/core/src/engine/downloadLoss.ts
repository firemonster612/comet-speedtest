import { abortableDelay, composeAbortSignal } from "../shared/abortSignals";

/** The loss fields of a download receipt. Servers that can't read them send none. */
export interface LossReading {
  /**
   * TCP segments the server sent, resent, and resent although the receiver
   * already had them (D-SACK).
   */
  segsOut?: number;
  segsRetrans?: number;
  dsackDups?: number;
  minRttMs?: number;
}

function lossCounters(reading: LossReading | undefined) {
  if (!reading) return undefined;
  const { segsOut, segsRetrans, dsackDups } = reading;
  return [segsOut, segsRetrans, dsackDups].every(Number.isSafeInteger)
    ? { sent: segsOut!, lost: segsRetrans! - dsackDups! }
    : undefined;
}

/**
 * Share of the download's segments lost between two readings: segments the
 * server resent, less those the receiver reported it already had, over segments
 * sent. A full bottleneck queue drops packets too, so this is loss while the
 * download filled the line, not the idle line's loss.
 */
export function retransmitRate(
  first: LossReading | undefined,
  last: LossReading | undefined,
): number | null {
  const start = lossCounters(first);
  const end = lossCounters(last);
  if (!start || !end || end.sent <= start.sent) return null;
  return Math.max(0, end.lost - start.lost) / (end.sent - start.sent);
}

const pollMs = 500;
const timeoutMs = 2000;

/**
 * Reads only the loss counters on a short path, where the browser counts the
 * bytes. It never affects the speed: a failed read just leaves no loss reading.
 */
export class LossReceipts {
  private first: LossReading | undefined;
  private last: LossReading | undefined;

  constructor(private readonly url: string) {}

  /** Reads from the end of warmup until the phase ends or the server refuses. */
  async poll(signal: AbortSignal, warmupMs: number): Promise<void> {
    let wait = warmupMs;
    while (!signal.aborted) {
      try {
        await abortableDelay(wait, signal);
      } catch {
        return;
      }
      wait = pollMs;
      const request = composeAbortSignal({ signal, timeoutMs });
      try {
        const response = await fetch(this.url, {
          signal: request.signal,
          cache: "no-store",
        });
        if (response.status === 409) {
          // Another test shares the connection, so its segments count too.
          this.last = undefined;
          return;
        }
        if (!response.ok) continue;
        this.last = (await response.json()) as LossReading;
        this.first ??= this.last;
      } catch {
        // The next poll reads the same running totals.
      } finally {
        request.dispose();
      }
    }
  }

  /**
   * A proxy in front of the server would show its own loss, and the counting
   * rule (proxyRule.ts) can't see one on a path this short. So the server's RTT
   * must be at least half the browser's fastest probe, which also spends HTTP time.
   */
  rate(browserMinRttMs: number | null | undefined): number | null {
    const serverRttMs = this.last?.minRttMs;
    if (browserMinRttMs == null || serverRttMs === undefined) return null;
    return serverRttMs >= browserMinRttMs / 2
      ? retransmitRate(this.first, this.last)
      : null;
  }
}
