import type { NormalizedSamplingConfig } from "../config";
import type {
  SpeedSample,
  SpeedWindow,
  StopReason,
  ThroughputPhase,
  ThroughputResult,
} from "../results/resultTypes";
import { type ByteEvent, bitsPerSecond, SampleCollector } from "./sampleCollector";
import { assessRates } from "./steadyState";
import { BLOCK_BYTES, latestLevel, moving, SETTLE_MS, warmupLevel } from "./variation";
import { ArrivalRate, buildWindows, finalBitsPerSecond } from "./windows";

/**
 * Receiver holdback workaround: how far each end of a rate window may move to
 * skip data that loss recovery held back from in-order counts, which lag the
 * wire for one or two round trips. Delete once every count includes SACKed
 * data, as download receipts do.
 */
export function holdbackSpanMs(idleRttMs: number): number {
  return Math.max(500, Math.ceil(3 * idleRttMs));
}

/**
 * Satellite lines hold one rate for about 3 s at a time. After the ramp, a
 * stable stop sees a little more than that: 4.5 s from the first byte at the
 * defaults, when three measured bins can agree anyway.
 */
const steadySpanMs = 3500;
/** Warmup this far from the measured rate rules out a stable stop. */
const unstableGap = 0.1;
// At the normal end, a phase runs on while its measured mean still moves more
// than this share over the last few seconds, and stops once it holds. A line
// that rose this much since warmup may fall back after the window, so it runs
// on for at least a few seconds either way.
const movingShare = 0.02;
const risenGap = 0.25;

/**
 * A line is slow under one block a bin, for bins of at least this long: 4 Mbit/s
 * at the defaults, less on long paths' wider bins. A bin that size holds a few
 * dozen packets, so counts move in lumps. A shorter configured bin doesn't make
 * more lines slow.
 */
const SLOW_BIN_MS = 500;

export class MeasurementRun {
  private readonly collector: SampleCollector;
  private readonly clientRate: ArrivalRate;
  readonly serverRate: ArrivalRate;
  workerStart = -Infinity;
  private clientBytes = 0;
  private readonly receipts: SpeedSample[] = [];
  private startedAt: number;
  private falling = false;
  private server = false;
  /** When the phase ran past its normal end to cover a slow rate change. */
  extendedAt: number | null = null;
  /** Bytes of upload requests the server answered, and when the last one ended. */
  private uploadedBytes = 0;
  private uploadedAt = -Infinity;
  /** The extension covers a rise since warmup, not a moving mean. */
  private risen = false;
  /**
   * A download fell since warmup and ended at its normal end. Its rate is no
   * higher than its latest level: a satellite line's step down reads as a
   * settling fall, and a mean across the step read 11% over the line's mean.
   */
  declined = false;
  stopReason: StopReason | null = null;

  constructor(
    private readonly phase: ThroughputPhase,
    private readonly sampling: NormalizedSamplingConfig,
    private readonly includeRawSamples: boolean,
    private readonly clock: () => number,
    /** How far each end of the rate window may move; see {@link ArrivalRate}. */
    readonly boundarySpanMs = 0,
    /** The same for server receipts. */
    readonly serverSpanMs = boundarySpanMs,
  ) {
    this.clientRate = new ArrivalRate(boundarySpanMs);
    this.serverRate = new ArrivalRate(serverSpanMs);
    this.startedAt = clock();
    this.collector = new SampleCollector(phase, sampling, this.startedAt);
  }

  record(event: ByteEvent): void {
    this.collector.record(event);
    this.clientBytes += event.bytes;
    const warm = this.startedAt + this.sampling.warmupMs;
    if (event.bytes > 0 && event.at >= this.workerStart) {
      if (event.at >= warm - this.boundarySpanMs) {
        this.clientRate.record(event.at, this.clientBytes, event.at >= warm);
      }
    }
  }

  /** Compare cumulative counts using the last two complete browser bins. */
  downloadLead(
    serverBytes: number,
    rttMs: number,
  ): { lead: number; bdp: number } | null {
    const bins = this.collector.getSamples();
    const first = bins.at(-2);
    const last = bins.at(-1);
    if (!first || !last) return null;
    const bytesPerMs =
      (first.bytes + last.bytes) / (first.durationMs + last.durationMs);
    return { lead: serverBytes - this.clientBytes, bdp: bytesPerMs * rttMs };
  }

  /** A worker sent its first bytes; earlier lead-in readings ran without it. */
  joined(): void {
    this.clientRate.dropLeadIn();
    this.serverRate.dropLeadIn();
  }

  resetClock(at: number): void {
    this.startedAt = at;
    this.collector.resetClock(at);
  }

  // Keep the entire client timeline so fallback can change clocks without
  // splicing incompatible totals at the switch.
  sample(
    at: number = this.clock(),
    receipt?: (warmup: boolean) => SpeedSample | null,
    limitReached = false,
    capped = false,
  ): SpeedSample | null {
    const client = this.collector.sample(at);
    if (client.startedAtMs < this.workerStart) client.warmup = true;
    this.server = receipt !== undefined;
    const sample = receipt ? receipt(client.warmup) : client;
    if (this.server && sample) {
      if (sample.startedAtMs < this.workerStart) sample.warmup = true;
      this.receipts.push(sample);
    }
    const cap =
      capped ||
      (this.extendedAt === null && at - this.startedAt >= this.sampling.capMs);
    // A very short byte-limited transfer may end before two polls.
    if (
      (cap || limitReached) &&
      !this.receipts.some((bin) => bin.warmup === client.warmup)
    ) {
      this.server = false;
    }
    let assessment =
      !this.falling && sample ? assessRates(this.samples(), this.sampling) : null;
    // A flat slice of a line whose rate steps is not a stable line: the
    // transfer after the ramp must outlast such a step and agree with warmup.
    if (
      assessment === "stable" &&
      (at - this.startedAt < this.rampMs + steadySpanMs ||
        warmupLevel(this.samples(), this.rampMs, unstableGap))
    ) {
      assessment = null;
    }
    if (assessment === "trend") this.falling = true;
    if (limitReached) this.stopReason = "dataLimit";
    else if (cap) this.stopReason = this.falling ? "trend" : "cap";
    else if (assessment === "stable") this.stopReason = "stable";
    return this.server ? sample : client;
  }

  /** The transfer after slow start: two bins or a second, whichever is longer. */
  private get rampMs(): number {
    return Math.max(1000, 2 * this.sampling.intervalMs);
  }

  /**
   * At the normal end of the phase: run on if the rate changes more slowly
   * than the window averages, unless it has fallen since warmup (slow start
   * overshooting a lossy line, or a policer's burst: it settles on its own).
   * Returns whether the phase is extended.
   */
  extend(at: number): boolean {
    const samples = this.samples();
    const level = warmupLevel(samples, this.rampMs, risenGap);
    const declining =
      this.falling && warmupLevel(samples, this.rampMs, unstableGap) === "above";
    if (this.extendedAt === null && !declining) {
      this.risen = level === "below";
      if (this.risen || moving(samples, movingShare)) this.extendedAt = at;
    }
    this.declined = declining && this.extendedAt === null && this.phase === "download";
    return this.extendedAt !== null;
  }

  /** An extended phase's measured mean holds (after a few seconds, for a rise). */
  get settled(): boolean {
    const samples = this.samples();
    const since =
      (samples.at(-1)?.endedAtMs ?? -Infinity) - (this.extendedAt ?? Infinity);
    return (
      this.extendedAt !== null &&
      (!this.risen || since >= SETTLE_MS) &&
      !moving(samples, movingShare)
    );
  }

  /**
   * Upload receipts didn't cover the phase. A browser upload count includes
   * bytes still in socket buffers, many times what arrived on a slow line, so
   * keep the measured server bins if there are two. Returns whether the run
   * counts on the server.
   */
  keepReceipts(): boolean {
    if (this.receipts.filter((bin) => !bin.warmup).length >= 2) this.server = true;
    return this.server;
  }

  /** An upload request got its response: the server read its whole body. */
  uploaded(at: number, bytes: number): void {
    this.uploadedBytes += bytes;
    this.uploadedAt = at;
  }

  /**
   * An upload's rate as the server confirmed it is slow: the receipts' rate
   * once they carried one block (two lumpy readings can read either way),
   * else the bodies of answered requests. With neither, nothing shows the
   * line is fast, so it counts as slow.
   */
  get slowUpload(): boolean {
    const answered =
      this.uploadedAt > this.startedAt
        ? bitsPerSecond(this.uploadedBytes, this.uploadedAt - this.startedAt)
        : null;
    const receipts =
      this.serverRate.countedBytes >= BLOCK_BYTES
        ? this.serverRate.plainBitsPerSecond
        : null;
    const confirmed = receipts ?? answered;
    return confirmed === null || this.slow(confirmed);
  }

  /**
   * A server-counted upload whose receipts carried under one block in all: its
   * server counts move in lumps (42 kB in one poll on a 0.1 Mbit/s line, faster
   * than the line), so a rate across a few of them can read 50% high.
   */
  get thinUpload(): boolean {
    return (
      this.phase === "upload" &&
      this.server &&
      this.sparse(this.serverRate.plainBitsPerSecond) &&
      this.serverRate.countedBytes < BLOCK_BYTES
    );
  }

  /** A download counted in the browser at under one block a bin. */
  get slowBrowserDownload(): boolean {
    return (
      this.phase === "download" &&
      !this.server &&
      this.sparse(this.clientRate.bitsPerSecond)
    );
  }

  private slow(rate: number): boolean {
    return (
      (rate * Math.max(SLOW_BIN_MS, this.sampling.intervalMs)) / 8000 < BLOCK_BYTES
    );
  }

  private sparse(rate: number | null): boolean {
    return rate !== null && this.slow(rate);
  }

  /**
   * Server counts gave out after the last bin. The stop reason stays: it says
   * why the phase ended, and the server bins decided that.
   */
  useClientCounts(): void {
    this.server = false;
  }

  private samples(): SpeedSample[] {
    return this.server ? this.receipts : this.collector.getSamples();
  }

  finish(budgetReached = false) {
    const budget = budgetReached && this.stopReason !== "dataLimit";
    // A clipped upload can miss part of a rate cycle, so its rate runs to the
    // last receipt. The start still moves past data TCP held back.
    const clipped =
      budget && this.server && this.receipts.some((sample) => !sample.warmup);
    const samples = this.samples();
    const windows: SpeedWindow[] = buildWindows(this.phase, samples);
    const measuredWindowCount = samples.filter((s) => !s.warmup).length;
    const measuredFromWarmup =
      (this.stopReason === "dataLimit" || this.stopReason === "cap") &&
      measuredWindowCount === 0;
    // A slow upload's bins hold a few dozen packets each, so moving the window's
    // ends to the reading furthest ahead chases lumps (+17% at 0.5 Mbit/s), and
    // a window that starts in the catch-up after slow start reads high (+19%):
    // under one block a bin, its receipts count from the phase's first one.
    const plain =
      this.server && this.phase === "upload"
        ? this.serverRate.plainBitsPerSecond
        : null;
    const rate = this.sparse(plain)
      ? plain
      : clipped
        ? this.serverRate.clippedBitsPerSecond
        : (this.server ? this.serverRate : this.clientRate).bitsPerSecond;
    const throughput: ThroughputResult = {
      bitsPerSecond: Math.min(
        this.declined ? latestLevel(samples) : Infinity,
        rate ??
          finalBitsPerSecond(
            measuredFromWarmup
              ? samples.map((s) => ({ ...s, warmup: false }))
              : samples,
          ),
      ),
      bytesTransferred: samples.reduce((sum, sample) => sum + sample.bytes, 0),
      durationMs: samples.reduce((sum, sample) => sum + sample.durationMs, 0),
      sampleIntervalMs: this.sampling.intervalMs,
      samplesPerWindow: 1,
      measuredWindowCount,
      warmupWindowCount: samples.length - measuredWindowCount,
      windows,
    };
    if (this.includeRawSamples) throughput.samples = samples;
    return {
      throughput,
      windows,
      measuredFromWarmup,
      stopReason: budget ? ("budget" as const) : this.stopReason,
      counting: this.server ? ("server" as const) : ("client" as const),
    };
  }
}
