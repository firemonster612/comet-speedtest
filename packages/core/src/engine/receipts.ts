import type {
  CountingFallback,
  SpeedSample,
  SpeedTestDiagnostics,
  ThroughputPhase,
} from "../results/resultTypes";
import type { MeasurementRun } from "../sampling/measurementRun";
import { bitsPerSecond } from "../sampling/sampleCollector";
import { BLOCK_BYTES } from "../sampling/variation";
import { abortableDelay, composeAbortSignal } from "../shared/abortSignals";
import type { ThroughputPhaseResult } from "./phaseResult";
import { proxyBeside, SHORT_PATH_MS } from "./proxyRule";

export function withTestId(target: string, runId: string): string {
  const url = new URL(target);
  url.searchParams.set("cometTest", runId);
  return url.href;
}

/** The upload transferred, but the server's counts of it didn't arrive. */
export class UncountedUploadError extends Error {}

interface Receipt {
  bytes: number;
  serverMs: number;
  nowMs: number;
  minRttMs?: number;
  /** Download receipts: requests the server registered for this test. */
  requests?: number;
  /**
   * Download receipts: TCP segments the server sent, resent, and resent
   * although the receiver already had them (D-SACK).
   */
  segsOut?: number;
  segsRetrans?: number;
  dsackDups?: number;
}

/** A receipt whose TCP segment counters can be compared. */
function lossCounters(receipt: Receipt | undefined) {
  if (!receipt) return undefined;
  const { segsOut, segsRetrans, dsackDups } = receipt;
  return [segsOut, segsRetrans, dsackDups].every(Number.isSafeInteger)
    ? { sent: segsOut!, lost: segsRetrans! - dsackDups! }
    : undefined;
}

const pollMs = 250;

/**
 * Polls a server byte counter for one phase: the upload sink's reads, or the
 * bytes each download socket delivered. Rates come from server timestamps.
 */
export class Receipts {
  private latest?: Receipt;
  private baseline?: Receipt;
  private errors = 0;
  private failure?: CountingFallback;
  private deadline = Infinity;
  private firstReceiptAt: number | null = null;
  // Align warmup and the chart to client events. Rates always use
  // differences between the original server timestamps.
  private clockOffset = 0;
  private warmAt = Infinity;
  private responses = 0;
  /** Responses the latest accepted receipt covered. */
  private checked = 0;
  /** Download receipts in a row that repeated the last reading. */
  private stale = 0;
  /** The first receipt after warmup: where the retransmit rate starts. */
  private warmReceipt?: Receipt;

  constructor(
    private readonly run: MeasurementRun,
    private readonly phase: ThroughputPhase,
    private readonly url: string,
    private readonly warmupMs: number,
    private readonly startedAt: number,
    private readonly proxy: SpeedTestDiagnostics["proxy"],
    private readonly connections: number,
  ) {}

  get failed(): boolean {
    if (this.failure) return true;
    return this.latest ? this.errors >= 3 : performance.now() >= this.deadline;
  }

  /** A download response arrived: the server registered its request first. */
  responded(): void {
    this.responses += 1;
  }

  // A byte or time limit may force browser counting before polling fails.
  fallback(): CountingFallback {
    if (this.failure) return this.failure;
    if (!this.latest && this.failed) {
      return { reason: "no-first-receipt", atMs: this.deadline - this.startedAt };
    }
    return {
      reason: "insufficient-receipts",
      atMs: performance.now() - this.startedAt,
    };
  }

  // The browser side is the idle median (see proxyRule.ts): a 45 ms path whose
  // minimum dips to 30 ms could never show a proxy 10 ms from the server.
  private checkProxy(receipt: Receipt, warmedUp: boolean, idleRttMs: number): void {
    const proxy = this.proxy;
    if (!proxy || proxy.serverRttMs !== null) return;
    const browserRttMs = proxy.browserMinRttMs === null ? null : idleRttMs;
    const { minRttMs } = receipt;
    if (minRttMs !== undefined && Number.isFinite(minRttMs) && minRttMs >= 0) {
      proxy.serverRttMs = minRttMs;
      const beside = browserRttMs !== null && proxyBeside(minRttMs, browserRttMs);
      // Under a 36 ms fastest probe, HTTP time alone can open the same gap on a
      // direct path (a busy phone, Wi-Fi power save): count in the browser, as
      // on a short path, without calling it a proxy.
      proxy.detected = beside && proxy.browserMinRttMs! >= SHORT_PATH_MS;
      if (beside && !proxy.detected && this.phase === "download") {
        this.failure = {
          reason: "short-path",
          atMs: performance.now() - this.startedAt,
        };
      }
    } else if (this.phase === "download" && warmedUp && browserRttMs !== null) {
      const estimate = this.run.downloadLead(receipt.bytes, browserRttMs);
      if (estimate)
        proxy.detected =
          estimate.lead > 10 * estimate.bdp + 8_000_000 * this.connections;
    }
    if (proxy.detected && this.phase === "download") {
      this.failure = {
        reason: "proxy-suspected",
        atMs: performance.now() - this.startedAt,
      };
    }
  }

  async poll(signal: AbortSignal, idleRttMs: number): Promise<void> {
    const progressAt = performance.now();
    this.warmAt = progressAt + this.warmupMs;
    // Receipt requests share the saturated link. Allow for queueing
    // without extending the phase or the overall test budget.
    const pollTimeout = Math.max(2000, Math.ceil(6 * idleRttMs));
    // On a slow line the queue holds seconds of data, so the first receipt
    // may lag the warmup by several round trips. Browser counts run alongside.
    this.deadline = progressAt + Math.max(3000, this.warmupMs + 8 * idleRttMs);
    let next = progressAt + pollMs;
    while (!signal.aborted && !this.failed) {
      try {
        await abortableDelay(Math.max(0, next - performance.now()), signal);
      } catch {
        return;
      }
      if (this.failed) return;
      next = performance.now() + pollMs;
      // Aborting a poll closes its HTTP/1.1 connection, and on a slow line the
      // next one waits for a handshake through the full queue. So a poll runs
      // until the first-receipt deadline, then for three timeouts, when it
      // fails as three timed-out polls would.
      const request = composeAbortSignal({
        signal,
        timeoutMs: this.latest
          ? 3 * pollTimeout
          : Math.ceil(this.deadline - performance.now()),
      });
      let response: Response | undefined;
      // The server registers a download before it responds, so this many
      // requests were registered before the poll left.
      const responded = this.responses;
      try {
        response = await fetch(this.url, {
          signal: request.signal,
          cache: "no-store",
        });
        if (response.status === 409) {
          this.failure = await uncounted(response, this.startedAt);
          return;
        }
        if (!response.ok) throw new Error("Receipt unavailable");
        const receipt: Receipt = await response.json();
        if (this.failed || request.signal.aborted) return;
        const { bytes, serverMs, nowMs, requests } = receipt;
        const previous = this.latest;
        if (
          (this.phase === "download" && !Number.isSafeInteger(requests)) ||
          !Number.isSafeInteger(bytes) ||
          bytes < 0 ||
          !Number.isFinite(serverMs) ||
          serverMs < 0 ||
          !Number.isFinite(nowMs) ||
          nowMs < serverMs ||
          (previous &&
            (bytes < previous.bytes ||
              serverMs < previous.serverMs ||
              (bytes > previous.bytes && serverMs === previous.serverMs)))
        ) {
          throw new Error("Invalid receipt");
        }
        // A download the server never saw would make its count read low.
        if ((requests ?? Infinity) < responded) {
          const atMs = performance.now() - this.startedAt;
          this.failure = { reason: "registration-mismatch", atMs };
          return;
        }
        this.errors = 0;
        this.checked = responded;
        // The server repeats its last reading when it can't take a new one
        // (a starved CPU). Readings that stop arriving can't be trusted.
        this.stale = previous?.serverMs === serverMs ? this.stale + 1 : 0;
        if (this.phase === "download" && this.stale >= 3) {
          const atMs = performance.now() - this.startedAt;
          this.failure = { reason: "stale-receipts", atMs };
          return;
        }
        if (!this.baseline) {
          this.firstReceiptAt = performance.now();
          this.clockOffset = this.firstReceiptAt - nowMs;
          this.baseline = receipt;
        }
        const at = serverMs + this.clockOffset;
        const warm = this.warmAt;
        this.latest = receipt;
        if (at >= warm) this.warmReceipt ??= receipt;
        this.checkProxy(receipt, at >= warm, idleRttMs);
        if (this.failure) return;
        if (at >= this.run.workerStart) {
          this.run.serverRate.record(serverMs, bytes, at >= warm);
        }
      } catch {
        // The server returns 404 until it counts the first byte.
        // During startup only the deadline can disable receipts.
        if (!this.latest || signal.aborted) continue;
        this.errors = request.signal.aborted ? 3 : this.errors + 1;
        if (this.failed) {
          this.failure = pollFailure(
            response,
            request.signal.aborted,
            performance.now() - this.startedAt,
          );
        }
      } finally {
        request.dispose();
      }
    }
  }

  /**
   * At the end of a download phase. A response that arrived after the last
   * poll left may belong to a request the server never registered, which
   * would leave the last reading low, so one more receipt must cover every
   * response. If it can't, or polling failed after the last bin, the phase
   * counts in the browser.
   */
  async confirm(signal: AbortSignal, idleRttMs: number): Promise<void> {
    if (this.phase !== "download" || !this.latest || signal.aborted) return;
    const responded = this.responses;
    if (!this.failed && responded > this.checked) {
      const timeoutMs = Math.max(2000, Math.ceil(6 * idleRttMs));
      const request = composeAbortSignal({ signal, timeoutMs });
      let response: Response | undefined;
      try {
        response = await fetch(this.url, { signal: request.signal, cache: "no-store" });
        if (response.status === 409) {
          this.failure = await uncounted(response, this.startedAt);
          return this.run.useClientCounts();
        }
        const receipt: Receipt = await response.json();
        const { requests } = receipt;
        if (!response.ok || !Number.isSafeInteger(requests))
          throw new Error("Invalid receipt");
        if (requests! < responded) {
          const atMs = performance.now() - this.startedAt;
          this.failure = { reason: "registration-mismatch", atMs };
        } else {
          this.checkProxy(
            receipt,
            receipt.serverMs + this.clockOffset >= this.warmAt,
            idleRttMs,
          );
        }
      } catch {
        const atMs = performance.now() - this.startedAt;
        this.failure = pollFailure(response, request.signal.aborted, atMs);
      } finally {
        request.dispose();
      }
    }
    if (this.failed) this.run.useClientCounts();
  }

  /**
   * A phase these receipts didn't cover. Browser counts of a slow line read
   * high: an upload's include bytes still in socket buffers, many times what
   * arrived, and a slow download's read 22% high at 0.25 Mbit/s. So a slow
   * upload keeps two measured server bins or reports none, and a slow download
   * reports none; a faster line falls back to browser counts. A slow upload
   * whose receipts carried under one block reports none either: its lumps can
   * read 50% high. A byte limit only ends a fast phase early.
   */
  uncounted(limitReached: boolean): Error | null {
    if (limitReached) return null;
    const message = `Couldn't measure your ${this.phase} speed reliably on this connection.`;
    const reason = () => this.fallback().reason;
    if (this.phase === "download") {
      // Browser counts are the short-path basis, as in 0.7.0.
      return this.run.slowBrowserDownload && this.failure?.reason !== "short-path"
        ? new Error(message, {
            cause: `The server's counts of delivered bytes stopped (${reason()}), and browser counts read high on a line this slow.`,
          })
        : null;
    }
    if (!this.run.keepReceipts()) {
      return this.run.slowUpload
        ? new UncountedUploadError(message, {
            cause: `The server's counts of received bytes stopped (${reason()}) on a slow line, where browser counts include bytes still waiting to be sent.`,
          })
        : null;
    }
    return this.run.thinUpload
      ? new UncountedUploadError(message, {
          cause: `The server counted under ${BLOCK_BYTES} bytes across the upload, too few for a reliable rate on a line this slow.`,
        })
      : null;
  }

  /**
   * Adds what these receipts saw to the phase result. Polling that stopped is
   * reported even when the phase kept its measured server bins.
   */
  annotate(result: ThroughputPhaseResult, phaseStartedAt: number): void {
    if (result.counting === "client" || this.failed) {
      result.countingFallback = this.fallback();
    }
    if (this.firstReceiptAt === null) return;
    result.receiptsStartMs = this.firstReceiptAt - phaseStartedAt;
    result.retransmitRate = this.retransmitRate();
  }

  /**
   * Share of the download's segments lost after warmup: segments the server
   * resent, less those the receiver reported it already had, over segments
   * sent. A full bottleneck queue drops packets too, so this is loss while
   * the download filled the line, not the idle line's loss.
   */
  private retransmitRate(): number | null {
    const start = lossCounters(this.warmReceipt);
    const end = lossCounters(this.latest);
    if (!start || !end || end.sent <= start.sent) return null;
    return Math.max(0, end.lost - start.lost) / (end.sent - start.sent);
  }

  // A missed poll extends the next bin. Never invent a zero-duration rate
  // or subtract a browser counter from a server counter.
  sample(warmup: boolean): SpeedSample | null {
    const start = this.baseline;
    const end = this.latest;
    if (!start || !end || end.serverMs === start.serverMs) return null;
    this.baseline = end;
    const durationMs = end.serverMs - start.serverMs;
    const bytes = end.bytes - start.bytes;
    return {
      phase: this.phase,
      warmup,
      startedAtMs: start.serverMs + this.clockOffset,
      endedAtMs: end.serverMs + this.clockOffset,
      durationMs,
      bytes,
      bitsPerSecond: bitsPerSecond(bytes, durationMs),
      workerBreakdown: [],
    };
  }
}

/** A server that can't count this test answers 409 `{"uncounted": reason}`. */
async function uncounted(
  response: Response,
  startedAt: number,
): Promise<CountingFallback> {
  const body: unknown = await response.json().catch(() => null);
  const detail = (body as { uncounted?: unknown } | null)?.uncounted;
  return {
    reason: "server-uncounted",
    ...(typeof detail === "string" && /^[a-z-]{1,32}$/.test(detail) && { detail }),
    atMs: performance.now() - startedAt,
  };
}

function pollFailure(
  response: Response | undefined,
  timedOut: boolean,
  atMs: number,
): CountingFallback {
  if (timedOut) return { reason: "timeout", atMs };
  if (!response) return { reason: "network", atMs };
  if (response.ok) return { reason: "invalid-receipt", atMs };
  const { status } = response;
  return { reason: status === 429 ? "http-429" : "http-error", status, atMs };
}
