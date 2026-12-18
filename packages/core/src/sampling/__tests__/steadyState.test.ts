import { normalizeConfig } from "@comet-speedtest/config";
import { describe, expect, it } from "vitest";

import type { SpeedSample, SpeedWindow } from "../../results/resultTypes";
import { estimateSteadyState } from "../steadyState";
import { buildWindows, finalBitsPerSecond } from "../windows";

function makeWindows(ratesMbps: readonly number[], windowMs = 1000): SpeedWindow[] {
  return ratesMbps.map((mbps, index) => ({
    phase: "download",
    index,
    sampleCount: 2,
    startedAtMs: index * windowMs,
    endedAtMs: (index + 1) * windowMs,
    averageBitsPerSecond: mbps * 1_000_000,
    sampleIndexes: [index * 2, index * 2 + 1],
    warmup: false,
  }));
}

function makeRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function randNormal(rng: () => number): number {
  const u1 = Math.max(1e-9, rng());
  const u2 = rng();
  return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
}

interface SimScenario {
  name: string;
  trueMbps: number;
  rttMs: number;
  corrNoise: number;
  rampMs?: number;
  burstMbps?: number;
  burstMs?: number;
  coarseReportMs?: number;
  dipAtMs?: number;
  dipDurationMs?: number;
  dipFactor?: number;
}

function simulateScenarioSamples(
  scenario: SimScenario,
  seed: number,
  alignFirstByte: boolean,
): SpeedSample[] {
  const rng = makeRng(seed);
  const dt = 25;
  const ttfbMs = scenario.rttMs * (1.8 + rng() * 0.6) + 25;
  const rampMs = scenario.rampMs ?? Math.max(150, scenario.rttMs * 4);
  const phi = Math.exp(-dt / 1500);
  const innovScale = scenario.corrNoise * Math.sqrt(1 - phi * phi);
  let ou = randNormal(rng) * scenario.corrNoise;
  const events: Array<{ at: number; bytes: number }> = [];
  let pendingBytes = 0;
  let nextReportAt =
    ttfbMs + (scenario.coarseReportMs ? rng() * scenario.coarseReportMs : 0);

  for (let t = 0; t <= 26_000; t += dt) {
    if (t < ttfbMs) {
      continue;
    }
    const elapsed = t - ttfbMs;
    ou = phi * ou + innovScale * randNormal(rng);
    const fadeFactor = Math.exp(ou - 0.5 * scenario.corrNoise * scenario.corrNoise);
    const rampFactor =
      1 - Math.exp(-Math.pow(elapsed / Math.max(1, rampMs * 0.45), 1.8));
    let instMbps = scenario.trueMbps;
    if (scenario.burstMbps && scenario.burstMs && elapsed < scenario.burstMs) {
      instMbps = scenario.burstMbps;
    }
    if (
      scenario.dipAtMs &&
      scenario.dipDurationMs &&
      scenario.dipFactor !== undefined &&
      elapsed >= scenario.dipAtMs &&
      elapsed < scenario.dipAtMs + scenario.dipDurationMs
    ) {
      instMbps *= scenario.dipFactor;
    }
    const stepMbps = instMbps * rampFactor * fadeFactor;
    pendingBytes += Math.max(0, (stepMbps * 1_000_000 * (dt / 1000)) / 8);
    if (!scenario.coarseReportMs || t >= nextReportAt) {
      if (pendingBytes > 0) {
        events.push({ at: t, bytes: pendingBytes });
        pendingBytes = 0;
      }
      if (scenario.coarseReportMs) {
        nextReportAt = t + scenario.coarseReportMs * (0.6 + rng() * 0.8);
      }
    }
  }

  let clock = 0;
  if (alignFirstByte && events.length > 0) {
    while (clock + 500 < events[0]!.at && clock < 3000) {
      clock += 500;
    }
  }
  let idx = 0;
  const samples: SpeedSample[] = [];
  for (let i = 0; i < 36; i += 1) {
    const nextClock = clock + 500;
    let bytes = 0;
    while (idx < events.length && events[idx]!.at <= nextClock) {
      bytes += events[idx]!.bytes;
      idx += 1;
    }
    samples.push({
      phase: "download",
      startedAtMs: clock,
      endedAtMs: nextClock,
      durationMs: 500,
      bytes,
      bitsPerSecond: (bytes * 8 * 1000) / 500,
      warmup: false,
      workerBreakdown: [{ workerId: "w", bytes }],
    });
    clock = nextClock;
  }
  return samples;
}

describe("estimateSteadyState", () => {
  it("trims an ISP PowerBoost prefix burst and recovers the sustained rate", () => {
    const windows = makeWindows([
      220, 215, 210, 205, 100, 99, 101, 100, 98, 102, 100, 99, 101, 100, 99, 100,
    ]);
    const mbps = estimateSteadyState(windows) / 1_000_000;
    expect(mbps).toBeGreaterThan(98);
    expect(mbps).toBeLessThan(102);
  });

  it("trims a high-RTT slow-start ramp and recovers the steady plateau", () => {
    const windows = makeWindows([
      12, 24, 38, 46, 50, 51, 49, 50, 50, 51, 49, 50, 50, 49, 51, 50,
    ]);
    const mbps = estimateSteadyState(windows) / 1_000_000;
    expect(mbps).toBeGreaterThan(49);
    expect(mbps).toBeLessThan(51);
  });

  it("coalesces oscillating coarse XHR chunk windows without upward bias", () => {
    const windows = makeWindows([
      0, 10, 0, 10, 0, 10, 0, 10, 0, 10, 0, 10, 0, 10, 0, 10,
    ]);
    const mbps = estimateSteadyState(windows) / 1_000_000;
    expect(mbps).toBeCloseTo(5, 1);
  });

  it("rejects localized micro-outages and handover fades", () => {
    const windows = makeWindows([
      100, 101, 99, 100, 0, 0, 101, 99, 100, 100, 98, 102, 100, 99, 101, 100,
    ]);
    const mbps = estimateSteadyState(windows) / 1_000_000;
    expect(mbps).toBeGreaterThan(98.5);
    expect(mbps).toBeLessThan(101.5);
  });

  it("preserves zero windows when a slow upload stalls between buffer drains", () => {
    // Real Chromium + Nginx 5 Mbps upload traces: initial buffer-fill bursts
    // (67 Mbps or bursty 36/0/109 Mbps) followed by zero-rate drain gaps.
    const cleanBurst = makeWindows([
      0, 0, 0, 67.1, 67.2, 0, 0, 0, 0, 0, 0, 12.6, 0, 12.6, 25.2, 0,
    ]);
    const cleanMbps = estimateSteadyState(cleanBurst) / 1_000_000;
    expect(cleanMbps).toBeGreaterThan(4);
    expect(cleanMbps).toBeLessThan(5.5);

    const spikyBurst = makeWindows([
      0, 0, 0, 36.4, 0, 109.3, 0, 0, 0, 0, 0, 12.6, 0, 0, 21.0, 10.5,
    ]);
    const spikyMbps = estimateSteadyState(spikyBurst) / 1_000_000;
    expect(spikyMbps).toBeGreaterThan(4);
    expect(spikyMbps).toBeLessThan(5.5);

    // Identical sparse deliveries separated by 8s must yield the same throughput
    // whether the idle gap precedes or follows the first delivery.
    const earlyDeliveries = makeWindows([
      1, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0,
    ]);
    const lateDeliveries = makeWindows([
      0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 1,
    ]);
    expect(estimateSteadyState(lateDeliveries)).toBeCloseTo(
      estimateSteadyState(earlyDeliveries),
      3,
    );
  });

  it("outperforms legacy P75 across diverse simulated network conditions", () => {
    const scenarios: SimScenario[] = [
      { name: "fiber-steady", trueMbps: 500, rttMs: 8, corrNoise: 0.03 },
      { name: "geo-sat-ramp", trueMbps: 50, rttMs: 650, corrNoise: 0.06, rampMs: 6500 },
      {
        name: "powerboost-8s",
        trueMbps: 50,
        rttMs: 18,
        corrNoise: 0.04,
        burstMbps: 120,
        burstMs: 8000,
      },
      {
        name: "xhr-coarse",
        trueMbps: 5,
        rttMs: 40,
        corrNoise: 0.05,
        coarseReportMs: 1200,
      },
      { name: "wifi-noisy", trueMbps: 120, rttMs: 20, corrNoise: 0.22 },
      {
        name: "micro-outage",
        trueMbps: 100,
        rttMs: 20,
        corrNoise: 0.05,
        dipAtMs: 8000,
        dipDurationMs: 2000,
        dipFactor: 0,
      },
      {
        name: "persist-slowdown",
        trueMbps: 40,
        rttMs: 18,
        corrNoise: 0.05,
        burstMbps: 100,
        burstMs: 6500,
      },
    ];

    const legacySampling = normalizeConfig({
      targets: { download: "/d", upload: "/u" },
      test: {
        sampling: {
          method: "percentile",
          intervalMs: 500,
          samplesPerWindow: 6,
          measuredWindowCount: 5,
          warmupWindowCount: 1,
          percentile: 75,
        },
      },
    }).test.sampling;
    const steadySampling = normalizeConfig({
      targets: { download: "/d", upload: "/u" },
    }).test.sampling;

    let legacyAbsSum = 0;
    let steadyAbsSum = 0;
    let legacyBiasSum = 0;
    let steadyBiasSum = 0;
    const trialsPerScenario = 15;
    const totalTrials = scenarios.length * trialsPerScenario;

    for (let s = 0; s < scenarios.length; s += 1) {
      const scenario = scenarios[s]!;
      for (let t = 0; t < trialsPerScenario; t += 1) {
        const seed = (0x202600 + s * 104_729 + t * 7919) >>> 0;
        const legacySamples = simulateScenarioSamples(scenario, seed, false);
        const steadySamples = simulateScenarioSamples(scenario, seed, true);

        const legacyBps = finalBitsPerSecond(
          buildWindows("download", legacySamples, legacySampling),
          legacySampling,
        );
        const steadyBps = finalBitsPerSecond(
          buildWindows("download", steadySamples, steadySampling),
          steadySampling,
        );

        const legacyErr =
          ((legacyBps / 1_000_000 - scenario.trueMbps) / scenario.trueMbps) * 100;
        const steadyErr =
          ((steadyBps / 1_000_000 - scenario.trueMbps) / scenario.trueMbps) * 100;

        legacyAbsSum += Math.abs(legacyErr);
        steadyAbsSum += Math.abs(steadyErr);
        legacyBiasSum += legacyErr;
        steadyBiasSum += steadyErr;
      }
    }

    const legacyMape = legacyAbsSum / totalTrials;
    const steadyMape = steadyAbsSum / totalTrials;
    const legacyBias = Math.abs(legacyBiasSum / totalTrials);
    const steadyBias = Math.abs(steadyBiasSum / totalTrials);

    // Steady-state cuts error by >3x and nearly eliminates upward bias.
    expect(steadyMape).toBeLessThan(legacyMape * 0.4);
    expect(steadyMape).toBeLessThan(5);
    expect(steadyBias).toBeLessThan(legacyBias * 0.25);
  });
});
