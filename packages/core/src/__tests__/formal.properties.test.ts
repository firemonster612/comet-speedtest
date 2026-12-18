import { normalizeConfig } from "@comet-speedtest/config";
import { describe, expect, it } from "vitest";

import { aggregateLatency } from "../latency/latencyProbe";
import { gradeBufferbloat } from "../results/bufferbloat";
import type {
  BufferbloatGrade,
  LatencySample,
  SpeedTestEvent,
  SpeedTestRunPhase,
} from "../results/resultTypes";
import { MeasurementRun } from "../sampling/measurementRun";
import { percentile } from "../sampling/percentile";
import { bitsPerSecond, SampleCollector } from "../sampling/sampleCollector";
import { estimateSteadyState } from "../sampling/steadyState";
import { buildWindows, finalBitsPerSecond } from "../sampling/windows";
import { createTestSpeedTest, SyntheticMeasurementAdapter } from "../testing";

const envSeed = (
  globalThis as { process?: { env?: Record<string, string | undefined> } }
).process?.env?.COMET_FORMAL_SEED;
const BASE_SEED = Number(envSeed ?? 0x5eedc0de) >>> 0;
const TRIALS = 200;

function makeRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function intIn(rng: () => number, min: number, max: number): number {
  return min + Math.floor(rng() * (max - min + 1));
}

function shuffle<T>(items: readonly T[], rng: () => number): T[] {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = copy[i] as T;
    copy[i] = copy[j] as T;
    copy[j] = tmp;
  }
  return copy;
}

const GRADE_RANK: Record<BufferbloatGrade, number> = { A: 0, B: 1, C: 2, D: 3, F: 4 };

describe(`formal invariants (seed=${BASE_SEED})`, () => {
  it("percentile obeys bounds, monotonicity, permutation invariance, and non-mutation", () => {
    const rng = makeRng(BASE_SEED ^ 1);
    for (let trial = 0; trial < TRIALS; trial += 1) {
      const length = intIn(rng, 1, 40);
      const values = Array.from({ length }, () => (rng() - 0.25) * 10_000);
      const snapshot = [...values];
      const min = Math.min(...values);
      const max = Math.max(...values);

      const ps = [-25, 0, 10, 25, 50, 75, 90, 95, 99, 100, 140];
      let prev = -Infinity;
      const permuted = shuffle(values, rng);
      for (const p of ps) {
        const result = percentile(values, p);
        expect(
          result,
          `seed=${BASE_SEED} trial=${trial} p=${p}`,
        ).toBeGreaterThanOrEqual(min - 1e-9);
        expect(result, `seed=${BASE_SEED} trial=${trial} p=${p}`).toBeLessThanOrEqual(
          max + 1e-9,
        );
        expect(
          result,
          `seed=${BASE_SEED} trial=${trial} p=${p}`,
        ).toBeGreaterThanOrEqual(prev - 1e-9);
        expect(
          percentile(permuted, p),
          `permutation seed=${BASE_SEED} trial=${trial} p=${p}`,
        ).toBeCloseTo(result, 9);
        prev = result;
      }
      expect(values).toEqual(snapshot);
    }
  });

  it("SampleCollector and buildWindows conserve bytes and duration-weight every window", () => {
    const rng = makeRng(BASE_SEED ^ 2);
    for (let trial = 0; trial < TRIALS; trial += 1) {
      const samplesPerWindow = intIn(rng, 1, 6);
      const warmupWindowCount = intIn(rng, 0, 3);
      const measuredWindowCount = intIn(rng, 1, 5);
      const partialRatio = Number((0.1 + rng() * 0.85).toFixed(2));
      const config = normalizeConfig({
        targets: { download: "https://x.test/d", upload: "https://x.test/u" },
        test: {
          sampling: {
            method: trial % 2 === 0 ? "steady-state" : "percentile",
            intervalMs: intIn(rng, 100, 500),
            samplesPerWindow,
            warmupWindowCount,
            measuredWindowCount,
            percentile: intIn(rng, 1, 100),
            includePartialWindowAtLeastRatio: partialRatio,
          },
        },
      }).test.sampling;

      const workerCount = intIn(rng, 1, 6);
      const collector = new SampleCollector("download", config, 0);
      let now = 0;
      let totalRecordedBytes = 0;
      const sampleCount = intIn(
        rng,
        1,
        (warmupWindowCount + measuredWindowCount + 1) * samplesPerWindow,
      );

      for (let s = 0; s < sampleCount; s += 1) {
        const events = intIn(rng, 0, 8);
        let expectedSampleBytes = 0;
        for (let e = 0; e < events; e += 1) {
          const bytes = intIn(rng, 0, 2_000_000);
          totalRecordedBytes += bytes;
          expectedSampleBytes += bytes;
          collector.record({
            workerId: `download-${intIn(rng, 0, workerCount - 1)}`,
            bytes,
            at: now,
          });
        }
        now += intIn(rng, 1, 800);
        const sample = collector.sample(now);
        const breakdownSum = sample.workerBreakdown.reduce(
          (acc, w) => acc + w.bytes,
          0,
        );
        expect(sample.bytes, `seed=${BASE_SEED} trial=${trial} s=${s}`).toBe(
          expectedSampleBytes,
        );
        expect(breakdownSum, `breakdown seed=${BASE_SEED} trial=${trial} s=${s}`).toBe(
          sample.bytes,
        );
        expect(sample.durationMs).toBeGreaterThanOrEqual(1);
        expect(sample.bitsPerSecond).toBeCloseTo(
          bitsPerSecond(sample.bytes, sample.durationMs),
          6,
        );
      }

      const samples = collector.getSamples();
      const totalSampleBytes = samples.reduce((acc, s) => acc + s.bytes, 0);
      expect(totalSampleBytes).toBe(totalRecordedBytes);

      const windows = buildWindows("download", samples, config);
      const fullWindows = Math.floor(samples.length / samplesPerWindow);
      const remainder = samples.length % samplesPerWindow;
      const expectPartial =
        remainder > 0 && remainder / samplesPerWindow >= partialRatio;
      expect(windows.length).toBe(fullWindows + (expectPartial ? 1 : 0));

      for (const window of windows) {
        expect(window.warmup).toBe(window.index < warmupWindowCount);
        const windowSamples = window.sampleIndexes.map((idx) => samples[idx]!);
        const bytes = windowSamples.reduce((acc, s) => acc + s.bytes, 0);
        const durationMs = windowSamples.reduce((acc, s) => acc + s.durationMs, 0);
        expect(window.averageBitsPerSecond).toBeCloseTo(
          bitsPerSecond(bytes, durationMs),
          6,
        );
      }

      const finalRate = finalBitsPerSecond(windows, config);
      const measuredRates = windows
        .filter((w) => !w.warmup)
        .slice(0, measuredWindowCount)
        .map((w) => w.averageBitsPerSecond);
      if (measuredRates.length === 0) {
        expect(finalRate).toBe(0);
      } else {
        expect(finalRate).toBeGreaterThanOrEqual(Math.min(...measuredRates) - 1e-6);
        expect(finalRate).toBeLessThanOrEqual(Math.max(...measuredRates) + 1e-6);
      }
    }
  });

  it("aggregateLatency and gradeBufferbloat uphold order statistics and grade monotonicity", () => {
    const rng = makeRng(BASE_SEED ^ 3);
    for (let trial = 0; trial < TRIALS; trial += 1) {
      const count = intIn(rng, 0, 30);
      const samples: LatencySample[] = Array.from({ length: count }, (_, idx) => ({
        phase: "idle",
        startedAtMs: idx * 50,
        endedAtMs: idx * 50 + 10,
        latencyMs: rng() * 400,
        ok: rng() > 0.2,
      }));
      const agg = aggregateLatency(samples);
      expect(agg.samples).toHaveLength(count);
      const okValues = samples.filter((s) => s.ok).map((s) => s.latencyMs);
      if (okValues.length === 0) {
        expect(agg.meanMs).toBeNull();
        expect(agg.medianMs).toBeNull();
        expect(agg.iqmMs).toBeNull();
        expect(agg.minMs).toBeNull();
        expect(agg.maxMs).toBeNull();
        expect(agg.p95Ms).toBeNull();
        expect(agg.jitterMs).toBeNull();
      } else {
        expect(agg.minMs!).toBeLessThanOrEqual(agg.medianMs! + 1e-9);
        expect(agg.medianMs!).toBeLessThanOrEqual(agg.maxMs! + 1e-9);
        expect(agg.minMs!).toBeLessThanOrEqual(agg.iqmMs! + 1e-9);
        expect(agg.iqmMs!).toBeLessThanOrEqual(agg.maxMs! + 1e-9);
        expect(agg.minMs!).toBeLessThanOrEqual(agg.meanMs! + 1e-9);
        expect(agg.meanMs!).toBeLessThanOrEqual(agg.maxMs! + 1e-9);
        expect(agg.minMs!).toBeLessThanOrEqual(agg.p95Ms! + 1e-9);
        expect(agg.p95Ms!).toBeLessThanOrEqual(agg.maxMs! + 1e-9);
        if (okValues.length >= 2) {
          expect(agg.jitterMs!).toBeGreaterThanOrEqual(0);
        } else {
          expect(agg.jitterMs).toBeNull();
        }
        // IQM must reject top/bottom-quartile extremes for n >= 4 (unlike arithmetic mean).
        if (okValues.length >= 4) {
          const sorted = [...okValues].sort((a, b) => a - b);
          const q = Math.floor(sorted.length / 4);
          const stressed = sorted.map((value, idx) =>
            idx < q ? 0 : idx >= sorted.length - q ? 1_000_000 : value,
          );
          const stressedAgg = aggregateLatency(
            stressed.map((latencyMs, idx) => ({
              phase: "idle" as const,
              startedAtMs: idx * 50,
              endedAtMs: idx * 50 + 10,
              latencyMs,
              ok: true,
            })),
          );
          expect(stressedAgg.iqmMs!).toBeCloseTo(agg.iqmMs!, 6);
        }
      }

      // Exact fractional central-half mean for 3 samples: (0.25*10 + 10 + 0.25*100) / 1.5 = 25.
      if (trial === 0) {
        const three = aggregateLatency([
          { phase: "idle", startedAtMs: 0, endedAtMs: 10, latencyMs: 10, ok: true },
          { phase: "idle", startedAtMs: 50, endedAtMs: 60, latencyMs: 10, ok: true },
          { phase: "idle", startedAtMs: 100, endedAtMs: 200, latencyMs: 100, ok: true },
        ]);
        expect(three.iqmMs).toBeCloseTo(25, 6);
      }

      const idleMs = rng() * 100;
      const dlLow = rng() * 350;
      const dlHigh = dlLow + rng() * 200;
      const ulMs = rng() * 350;
      const mkLatency = (medianMs: number) => ({
        meanMs: medianMs,
        medianMs,
        minMs: medianMs,
        maxMs: medianMs,
        p95Ms: medianMs,
        jitterMs: 0,
        samples: [],
      });
      const bloatLow = gradeBufferbloat({
        idle: mkLatency(idleMs),
        underDownloadLoad: mkLatency(dlLow),
        underUploadLoad: mkLatency(ulMs),
      });
      const bloatHigh = gradeBufferbloat({
        idle: mkLatency(idleMs),
        underDownloadLoad: mkLatency(dlHigh),
        underUploadLoad: mkLatency(ulMs),
      });
      expect(bloatLow.addedLatencyMs!).toBeGreaterThanOrEqual(0);
      expect(bloatHigh.addedLatencyMs!).toBeGreaterThanOrEqual(
        bloatLow.addedLatencyMs!,
      );
      expect(GRADE_RANK[bloatHigh.grade!]).toBeGreaterThanOrEqual(
        GRADE_RANK[bloatLow.grade!],
      );
      const worstAdded = Math.max(
        bloatLow.download!.addedLatencyMs,
        bloatLow.upload!.addedLatencyMs,
      );
      expect(bloatLow.addedLatencyMs).toBeCloseTo(worstAdded, 9);
    }
  });

  it("SpeedTestEngine always settles cleanly, emits nothing after terminal events, and allows immediate re-run", async () => {
    const rng = makeRng(BASE_SEED ^ 4);
    const allPhases: SpeedTestRunPhase[] = ["idle-latency", "download", "upload"];
    const abortTriggers: Array<SpeedTestEvent["type"] | null> = [
      null,
      null,
      "start",
      "phase-start",
      "sample",
      "latency-sample",
      "phase-complete",
    ];

    for (let trial = 0; trial < 35; trial += 1) {
      const phases = allPhases.filter(() => rng() > 0.35);
      if (phases.length === 0) {
        phases.push("download");
      }
      const abortOn = abortTriggers[intIn(rng, 0, abortTriggers.length - 1)] ?? null;
      const engine = createTestSpeedTest(
        {
          targets: { download: "https://x.test/d", upload: "https://x.test/u" },
          test: {
            download: { workers: 1 },
            upload: { workers: 1 },
            sampling: {
              intervalMs: 100,
              samplesPerWindow: 1,
              warmupWindowCount: 0,
              measuredWindowCount: 1,
            },
            latency: { enabled: true, idleRequests: 1 },
            selection: { phases, loadedLatency: rng() > 0.5 },
          },
        },
        { measurementAdapter: new SyntheticMeasurementAdapter() },
      );

      let terminalCount = 0;
      let terminalStatus: string | null = null;
      let eventsAfterTerminal = 0;
      let aborted = false;
      const runController = new AbortController();
      const abortViaSignal = rng() > 0.5;
      const unsub = engine.subscribe((state, event) => {
        if (terminalCount > 0) {
          eventsAfterTerminal += 1;
        }
        if (event.type === "result" || event.type === "error") {
          terminalCount += 1;
          terminalStatus = state.status;
        }
        if (!aborted && abortOn === event.type) {
          aborted = true;
          if (abortViaSignal) {
            runController.abort("property-abort");
          } else {
            engine.stop("property-abort");
          }
        }
      });

      const outcome = await engine.run({ signal: runController.signal });
      unsub();

      expect(terminalCount, `seed=${BASE_SEED} trial=${trial}`).toBe(1);
      expect(eventsAfterTerminal, `seed=${BASE_SEED} trial=${trial}`).toBe(0);
      const state = engine.getState();
      expect(terminalStatus, `seed=${BASE_SEED} trial=${trial}`).toBe(state.status);
      if (outcome.ok) {
        expect(state.status).toBe("complete");
        expect(state.phase).toBeNull();
      } else {
        expect(["aborted", "error"]).toContain(state.status);
      }

      // Engine must be immediately reusable after settling.
      const followup = await engine.run({
        selection: { phases: ["idle-latency"], loadedLatency: false },
      });
      expect(followup.ok).toBe(true);
    }
  });

  it("estimateSteadyState obeys bounds, scale equivariance, constant exactness, and non-mutation", () => {
    const rng = makeRng(BASE_SEED ^ 6);
    expect(estimateSteadyState([])).toBe(0);

    for (let trial = 0; trial < TRIALS; trial += 1) {
      const length = intIn(rng, 1, 24);
      const scale = 0.25 + rng() * 15;
      const windows = Array.from({ length }, (_, index) => ({
        phase: "download" as const,
        index,
        sampleCount: 2,
        startedAtMs: index * 1000,
        endedAtMs: index * 1000 + intIn(rng, 500, 1500),
        averageBitsPerSecond: rng() < 0.08 ? 0 : rng() * 500_000_000,
        sampleIndexes: [index * 2, index * 2 + 1],
        warmup: false,
      }));
      const snapshot = windows.map((w) => ({ ...w }));
      const rates = windows.map((w) => w.averageBitsPerSecond);
      const est = estimateSteadyState(windows);

      expect(Number.isFinite(est), `finite seed=${BASE_SEED} trial=${trial}`).toBe(
        true,
      );
      expect(est, `min seed=${BASE_SEED} trial=${trial}`).toBeGreaterThanOrEqual(
        Math.min(...rates) - 1e-6,
      );
      expect(est, `max seed=${BASE_SEED} trial=${trial}`).toBeLessThanOrEqual(
        Math.max(...rates) + 1e-6,
      );
      expect(windows).toEqual(snapshot);

      const scaled = windows.map((w) => ({
        ...w,
        averageBitsPerSecond: w.averageBitsPerSecond * scale,
      }));
      const scaledEst = estimateSteadyState(scaled);
      expect(scaledEst, `scale seed=${BASE_SEED} trial=${trial}`).toBeCloseTo(
        est * scale,
        2,
      );

      const constantRate = 1_000_000 + rng() * 500_000_000;
      const constantWindows = windows.map((w) => ({
        ...w,
        averageBitsPerSecond: constantRate,
      }));
      expect(estimateSteadyState(constantWindows)).toBeCloseTo(constantRate, 3);
    }
  });

  it("MeasurementRun totalSamples matches warmup + measured windows", () => {
    const rng = makeRng(BASE_SEED ^ 5);
    for (let trial = 0; trial < 50; trial += 1) {
      const sampling = normalizeConfig({
        targets: { download: "https://x.test/d", upload: "https://x.test/u" },
        test: {
          sampling: {
            intervalMs: intIn(rng, 100, 500),
            samplesPerWindow: intIn(rng, 1, 8),
            warmupWindowCount: intIn(rng, 0, 4),
            measuredWindowCount: intIn(rng, 1, 6),
          },
        },
      }).test.sampling;
      const run = new MeasurementRun("download", sampling, false, () => 0);
      expect(run.totalSamples).toBe(
        (sampling.warmupWindowCount + sampling.measuredWindowCount) *
          sampling.samplesPerWindow,
      );
    }
  });
});
