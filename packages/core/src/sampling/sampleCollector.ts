import type { NormalizedSamplingConfig } from "@comet-speedtest/config";

import type { SpeedSample, ThroughputPhase } from "../results/resultTypes";

export interface ByteEvent {
  workerId: string;
  bytes: number;
  at: number;
}

export function bitsPerSecond(bytes: number, durationMs: number): number {
  return (bytes * 8 * 1000) / durationMs;
}

export class SampleCollector {
  private readonly workerSlots = new Map<string, number>();
  private readonly workerIds: string[] = [];
  private readonly workerBytes: number[] = [];
  private readonly samples: SpeedSample[] = [];
  private readonly warmupSampleCount: number;
  private lastWorkerId = "";
  private lastWorkerSlot = -1;
  private pendingBytes = 0;
  private lastSampleAt: number;
  private sampleIndex = 0;

  constructor(
    private readonly phase: ThroughputPhase,
    config: NormalizedSamplingConfig,
    startedAtMs: number,
  ) {
    this.lastSampleAt = startedAtMs;
    this.warmupSampleCount = config.warmupWindowCount * config.samplesPerWindow;
  }

  record(event: ByteEvent): void {
    let slot: number;
    if (event.workerId === this.lastWorkerId && this.lastWorkerSlot >= 0) {
      slot = this.lastWorkerSlot;
    } else {
      const existing = this.workerSlots.get(event.workerId);
      if (existing !== undefined) {
        slot = existing;
      } else {
        slot = this.workerIds.length;
        this.workerSlots.set(event.workerId, slot);
        this.workerIds.push(event.workerId);
        this.workerBytes.push(0);
      }
      this.lastWorkerId = event.workerId;
      this.lastWorkerSlot = slot;
    }
    this.workerBytes[slot] = (this.workerBytes[slot] as number) + event.bytes;
    this.pendingBytes += event.bytes;
  }

  resetClock(startedAtMs: number): void {
    this.lastSampleAt = startedAtMs;
  }

  sample(now: number): SpeedSample {
    const workerBreakdown: Array<{ workerId: string; bytes: number }> = [];
    for (let i = 0; i < this.workerIds.length; i += 1) {
      const bytes = this.workerBytes[i] as number;
      if (bytes > 0) {
        workerBreakdown.push({ workerId: this.workerIds[i] as string, bytes });
        this.workerBytes[i] = 0;
      }
    }
    const bytes = this.pendingBytes;
    const durationMs = Math.max(1, now - this.lastSampleAt);
    const sample: SpeedSample = {
      phase: this.phase,
      startedAtMs: this.lastSampleAt,
      endedAtMs: now,
      durationMs,
      bytes,
      bitsPerSecond: bitsPerSecond(bytes, durationMs),
      warmup: this.sampleIndex < this.warmupSampleCount,
      workerBreakdown,
    };
    this.samples.push(sample);
    this.sampleIndex += 1;
    this.pendingBytes = 0;
    this.lastSampleAt = now;
    return sample;
  }

  getSamples(): SpeedSample[] {
    return [...this.samples];
  }
}
