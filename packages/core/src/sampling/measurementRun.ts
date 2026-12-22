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
import {
  BLOCK_BYTES,
  endOf,
  latestLevel,
  lineChange,
  type LineEvidence,
  mean,
  moving,
  SETTLE_MS,
  stalled,
  untilSilence,
  warmupLevel,
} from "./variation";
import { ArrivalRate, buildWindows, finalBitsPerSecond } from "./windows";

/**
 * Satellite lines hold one rate for about 3 s at a time. After the ramp, a
 * stable stop sees a little more than that: 4.5 s from the first byte at the
 * defaults, when three measured bins can agree anyway.
 */
const steadySpanMs = 3500;
/** Warmup this far from the measured rate rules out a stable stop. */
const unstableGap = 0.1;
/**
 * A line is slow under one block a bin, for bins of at least this long: 4 Mbit/s
 * at the defaults, less on long paths' wider bins. A bin that size holds a few
 * dozen packets, so counts move in lumps. A shorter configured bin doesn't make
 * more lines slow.
 */
const SLOW_BIN_MS = 500;

const middle = (bin: SpeedSample) => (bin.startedAtMs + bin.endedAtMs) / 2;

export class MeasurementRun {
  private readonly collector: SampleCollector;
  private readonly clientRate: ArrivalRate;
  readonly serverRate: ArrivalRate;
  workerStart = -Infinity;
  private clientBytes = 0;
  private clientAt = -Infinity;
  private readonly receipts: SpeedSample[] = [];
  private startedAt: number;
  private falling = false;
  private server = false;
  /** When the phase ran past its normal end to cover a slow rate change. */
  extendedAt: number | null = null;
  /** It wasn't slow then: falling under that later doesn't hide the fall. */
  private ranOnFast = false;
  /** Bytes of upload requests the server answered, and when the last one ended. */
  private uploadedBytes = 0;
  private uploadedAt = -Infinity;
  /** Kept current by the phase loop. */
  line: LineEvidence = { shows: true, told: false, queueMs: 0, idleRttMs: 0 };
  /**
   * A download fell since warmup and ended at its normal end, without a queue
   * to show that the line slowed down. Its rate is no higher than its latest
   * level.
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
    if (event.bytes > 0) this.clientAt = event.at;
    const warm = this.startedAt + this.sampling.warmupMs;
    const from = Math.max(this.workerStart, warm - this.boundarySpanMs);
    if (event.bytes > 0 && event.at >= from) {
      this.clientRate.record(event.at, this.clientBytes, event.at >= warm);
    }
  }

  /** Compare cumulative counts using the last two complete browser bins. */
  downloadLead(serverBytes: number, rttMs: number) {
    const bins = this.collector.getSamples().slice(-2);
    const bdp = (mean(bins) / 8000) * rttMs;
    return bins.length < 2 ? null : { lead: serverBytes - this.clientBytes, bdp };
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
      !this.falling && sample ? assessRates(this.bins(), this.sampling) : null;
    // A flat slice of a line whose rate steps is not a stable line: the
    // transfer after slow start must outlast such a step and agree with warmup.
    if (
      assessment === "stable" &&
      (at - this.startedAt < this.slowStartMs + steadySpanMs ||
        this.change ||
        warmupLevel(this.lineSamples(), unstableGap))
    ) {
      assessment = null;
    }
    if (assessment === "trend") this.falling = true;
    if (limitReached) this.stopReason = "dataLimit";
    else if (cap) this.stopReason = this.falling ? "trend" : "cap";
    else if (assessment === "stable") this.stopReason = "stable";
    return this.server ? sample : client;
  }

  /** Two bins or a second, whichever is longer. */
  private get slowStartMs(): number {
    return Math.max(1000, 2 * this.sampling.intervalMs);
  }

  /**
   * When slow start is over: ten round trips from the first bin. An upload's
   * receipts start up to a second after its first byte, and so does its climb.
   */
  private get rampEndMs(): number {
    const first = this.samples()[0]?.startedAtMs ?? Infinity;
    return first + Math.max(this.slowStartMs, 10 * this.line.idleRttMs);
  }

  /** Every bin mostly after slow start, with all workers in. */
  private lineSamples(): SpeedSample[] {
    const end = this.rampEndMs;
    return this.samples().filter(
      (sample) => middle(sample) >= end && sample.startedAtMs >= this.workerStart,
    );
  }

  /** Set when the line's rate changes slowly: a short slice of it isn't its rate. */
  private get change() {
    const samples = this.lineSamples();
    // A slow upload's counts move in lumps, and so do a browser's of any upload.
    const slow = !this.ranOnFast && this.slow(mean(samples));
    const lumpy = this.phase === "upload" && (!this.server || slow);
    const end = this.rampEndMs;
    const ramp = this.samples().filter((sample) => middle(sample) < end);
    const shows = this.line.shows && !lumpy;
    return lineChange(this.phase, ramp, samples, { ...this.line, shows });
  }

  /** Whether the line changes and its next step may still be ahead. */
  private get stepAhead(): boolean {
    const { change } = this;
    return change === "changes" || change === "falls";
  }

  /**
   * At the normal end of the phase: run on if the rate changes more slowly
   * than the window averages, unless it has fallen since warmup with no queue
   * (slow start overshooting a lossy line, or a policer's burst: it settles on
   * its own). Returns whether the phase is extended.
   */
  extend(at: number): boolean {
    const declining =
      !this.change &&
      this.falling &&
      warmupLevel(this.lineSamples(), unstableGap) === "above";
    if (!declining && (this.stepAhead || this.moving)) {
      this.extendedAt ??= at;
      this.ranOnFast = this.server && !this.slow(mean(this.lineSamples()));
    }
    this.declined = declining && this.extendedAt === null && this.phase === "download";
    return this.extendedAt !== null;
  }

  /** An extended phase's mean holds with no step likely ahead, or its line went silent. */
  get settled(): boolean {
    if (this.extendedAt === null) return false;
    const last = endOf(this.samples());
    // Slow receipts are not silence while the browser still counts.
    const heardAt = Math.max(last, this.clientAt);
    if (endOf(this.collector.getSamples()) - heardAt >= SETTLE_MS) return true;
    return !this.moving && (!this.stepAhead || last - this.extendedAt >= SETTLE_MS);
  }

  /** The bins a changing line's mean covers; a browser counts an upload's buffers filling in warmup. */
  private changingBins(): SpeedSample[] {
    const buffering = this.phase === "upload" && !this.server;
    return this.lineSamples().filter((bin) => !(buffering && bin.warmup));
  }

  private get moving(): boolean {
    const samples = this.change
      ? this.changingBins()
      : this.samples().filter((sample) => !sample.warmup);
    return moving(samples);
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
      this.slow(this.serverRate.plainBitsPerSecond) &&
      this.serverRate.countedBytes < BLOCK_BYTES
    );
  }

  /** A download counted in the browser at under one block a bin. */
  get slowBrowserDownload(): boolean {
    // Either rate can read past the line's own: late reports arrive faster, and
    // bins after warmup include what it held back.
    const bins = this.samples();
    const rate = finalBitsPerSecond(bins) || mean(bins);
    const cut = bins.length < this.bins().length;
    const slow = this.slow(rate) || (!cut && this.slow(this.clientRate.bitsPerSecond));
    return this.phase === "download" && !this.server && slow;
  }

  private slow(rate: number | null): boolean {
    const binMs = Math.max(SLOW_BIN_MS, this.sampling.intervalMs);
    return rate !== null && (rate * binMs) / 8000 < BLOCK_BYTES;
  }

  /**
   * Server counts gave out after the last bin. The stop reason stays: it says
   * why the phase ended, and the server bins decided that.
   */
  useClientCounts(): void {
    this.server = false;
  }

  private bins(): SpeedSample[] {
    return this.server ? this.receipts : this.collector.getSamples();
  }

  /** The bins without the silence a line died in. Slow lines have empty bins anyway. */
  private samples(): SpeedSample[] {
    const bins = this.bins();
    const lumpy = this.phase === "upload" && !this.server;
    const slow = lumpy || this.slow(mean(bins.filter((bin) => bin.warmup)));
    const died = !slow || this.extendedAt !== null || this.declined;
    return died ? untilSilence(bins) : bins;
  }

  finish(budgetReached = false) {
    const budget = budgetReached && this.stopReason !== "dataLimit";
    // A clipped upload can miss part of a rate cycle, so its rate runs to the
    // last receipt. The start still moves past data TCP held back.
    const clipped =
      budget && this.server && this.receipts.some((sample) => !sample.warmup);
    const samples = this.samples();
    const windows: SpeedWindow[] = buildWindows(this.phase, samples);
    const { change } = this;
    const line = change ? this.changingBins() : [];
    const measuredWindowCount = samples.filter((s) => !s.warmup).length;
    const measuredFromWarmup =
      (this.stopReason === "dataLimit" || this.stopReason === "cap") &&
      this.bins().every((bin) => bin.warmup);
    // A slow upload's bins hold a few dozen packets each, so moving the window's
    // ends to the reading furthest ahead chases lumps (+17% at 0.5 Mbit/s), and
    // a window that starts in the catch-up after slow start reads high (+19%):
    // under one block a bin, its receipts count from the phase's first one.
    const plain =
      this.server && this.phase === "upload"
        ? this.serverRate.plainBitsPerSecond
        : null;
    // Receipts and stragglers go on through a silence: only the bins leave it out.
    const cut = measuredWindowCount > 0 && samples.length < this.bins().length;
    const rate =
      this.slow(plain) && !cut
        ? plain
        : line.length > 0 && change !== "falls"
          ? mean(line)
          : cut
            ? null
            : clipped
              ? this.serverRate.clippedBitsPerSecond
              : (this.server ? this.serverRate : this.clientRate).bitsPerSecond;
    const throughput: ThroughputResult = {
      bitsPerSecond: Math.min(
        this.declined || change === "falls" ? latestLevel(samples) : Infinity,
        rate ?? (measuredFromWarmup ? mean(samples) : finalBitsPerSecond(samples)),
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
      stalled:
        this.stopReason !== "dataLimit" &&
        !measuredFromWarmup &&
        stalled(
          this.bins(),
          this.startedAt + this.sampling.warmupMs,
          throughput.bitsPerSecond,
        ),
      /** Where the bins that show a changing line start. */
      lineFromMs: line[0]?.startedAtMs,
      stopReason: budget ? ("budget" as const) : this.stopReason,
      changing: change !== null,
      counting: this.server ? ("server" as const) : ("client" as const),
    };
  }
}
