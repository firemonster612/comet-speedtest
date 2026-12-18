import type { NormalizedSpeedTestConfig } from "@comet-speedtest/config";
import type {
  PartialResult,
  SpeedSample,
  SpeedTestResult,
  SpeedTestRunPhase,
  SpeedTestState,
} from "@comet-speedtest/core";
import { useMemo } from "react";

import { niceCeil } from "../lib/format";
import { rollingPercentileBitsPerSecond } from "../lib/rollingThroughput";

export interface MetricValues {
  downloadBps: number | null;
  uploadBps: number | null;
  idleLatencyMs: number | null;
  downloadLatencyMs: number | null;
  uploadLatencyMs: number | null;
}

const PHASE_WEIGHTS: Record<SpeedTestRunPhase | "finalize", number> = {
  "idle-latency": 10,
  download: 45,
  upload: 45,
  finalize: 4,
};

const PHASE_ORDER = ["idle-latency", "download", "upload"] as const;

export interface SpeedTestHero {
  tone: "idle" | "download" | "upload";
  label: string;
  value: number | null;
}

export interface SpeedTestView {
  hero: SpeedTestHero;
  metrics: MetricValues;
  scaleMaxMbps: number;
  progress: number;
}

/**
 * Turns engine state + the (normalized) config into the display-ready numbers
 * the widget renders: the hero readout, latencies, the graph scale,
 * and the progress estimate. Extracted from `SpeedTestWidget` so any second view
 * can reuse the same derivation rather than re-deriving it. Reads only the
 * normalized config, so there are no defaulting/`undefined` checks here.
 */
export function useSpeedTestView(input: {
  state: SpeedTestState;
  result: SpeedTestResult | null;
  partial: PartialResult | null;
  samples: SpeedSample[];
  config: NormalizedSpeedTestConfig;
  labels: { download: string; upload: string };
}): SpeedTestView {
  const { state, result, partial, samples, config, labels } = input;
  const { status, phase } = state;
  const sampling = config.test.sampling;
  const completed = partial?.completedPhases ?? null;

  const selectedPhases = useMemo<SpeedTestRunPhase[]>(() => {
    const selected = new Set(config.test.selection.phases);
    return PHASE_ORDER.filter((candidate) => selected.has(candidate));
  }, [config]);

  const liveDownloadBps = useMemo(
    () =>
      rollingPercentileBitsPerSecond(samples, "download", sampling.samplesPerWindow),
    [samples, sampling.samplesPerWindow],
  );
  const liveUploadBps = useMemo(
    () => rollingPercentileBitsPerSecond(samples, "upload", sampling.samplesPerWindow),
    [samples, sampling.samplesPerWindow],
  );

  // Headline metrics: finalized result or completed phase takes precedence over
  // rolling live samples so stopped/partial runs never overwrite a completed phase.
  const downloadBps =
    result?.download?.bitsPerSecond ??
    completed?.download?.bitsPerSecond ??
    liveDownloadBps ??
    null;
  const uploadBps =
    result?.upload?.bitsPerSecond ??
    completed?.upload?.bitsPerSecond ??
    liveUploadBps ??
    null;

  const latestLatency = state.latestLatencySample;
  const liveLatencyFor = (targetPhase: "idle" | "download" | "upload"): number | null =>
    latestLatency?.ok && latestLatency.phase === targetPhase
      ? latestLatency.latencyMs
      : null;
  // Report the median, not the mean: it's the typical latency (a single spike
  // shouldn't define it) and — crucially — it's the same statistic the
  // bufferbloat grade and the connection-quality scorer use, so the number shown
  // and its grade can never disagree (e.g. a higher mean grading better than a
  // lower one because their medians flip).
  const idleLatencyMs =
    result?.latency.idle?.medianMs ??
    completed?.idleLatency?.medianMs ??
    (phase === "idle-latency" ? liveLatencyFor("idle") : null) ??
    null;
  // The engine measures loaded latency separately per direction, so keep the
  // download and upload readings distinct rather than averaging them.
  const downloadLatencyMs =
    result?.latency.underDownloadLoad?.medianMs ??
    completed?.underDownloadLoad?.medianMs ??
    (phase === "download" ? liveLatencyFor("download") : null) ??
    null;
  const uploadLatencyMs =
    result?.latency.underUploadLoad?.medianMs ??
    completed?.underUploadLoad?.medianMs ??
    (phase === "upload" ? liveLatencyFor("upload") : null) ??
    null;

  const scaleMaxMbps = useMemo(() => {
    let peak = Math.max(
      0,
      (downloadBps ?? 0) / 1_000_000,
      (uploadBps ?? 0) / 1_000_000,
    );
    for (let i = 0; i < samples.length; i += 1) {
      const value = (samples[i] as SpeedSample).bitsPerSecond / 1_000_000;
      if (value > peak) {
        peak = value;
      }
    }
    return niceCeil(peak);
  }, [samples, downloadBps, uploadBps]);

  const expectedPerPhase =
    (sampling.warmupWindowCount + sampling.measuredWindowCount) *
    sampling.samplesPerWindow;

  const progress = useMemo(() => {
    if (status === "complete") {
      return 100;
    }
    if (status === "idle" || !phase) {
      return 0;
    }
    const phases: Array<SpeedTestRunPhase | "finalize"> = [
      ...selectedPhases,
      "finalize",
    ];
    const phaseIndex = phases.indexOf(phase);
    if (phaseIndex === -1) {
      return 0;
    }
    const totalWeight = phases.reduce((sum, item) => sum + PHASE_WEIGHTS[item], 0);
    const priorWeight = phases
      .slice(0, phaseIndex)
      .reduce((sum, item) => sum + PHASE_WEIGHTS[item], 0);
    const phaseWeight = PHASE_WEIGHTS[phase];
    const lo = (priorWeight / totalWeight) * 100;
    const hi = ((priorWeight + phaseWeight) / totalWeight) * 100;
    if (phase === "download" || phase === "upload") {
      let count = 0;
      for (let i = 0; i < samples.length; i += 1) {
        if ((samples[i] as SpeedSample).phase === phase) {
          count += 1;
        }
      }
      const ratio = expectedPerPhase > 0 ? Math.min(1, count / expectedPerPhase) : 0;
      return Math.min(99, Math.round(lo + (hi - lo) * ratio));
    }
    return Math.min(99, Math.max(1, Math.round(lo)));
  }, [status, phase, selectedPhases, samples, expectedPerPhase]);

  const hero: SpeedTestHero =
    phase === "download" || phase === "upload"
      ? {
          tone: phase,
          label: labels[phase],
          value: phase === "download" ? liveDownloadBps : liveUploadBps,
        }
      : {
          tone: "idle",
          label:
            phase === "idle-latency"
              ? "Measuring latency"
              : phase === "finalize"
                ? "Finishing up"
                : "Checking server",
          value: null,
        };

  return {
    hero,
    metrics: {
      downloadBps,
      uploadBps,
      idleLatencyMs,
      downloadLatencyMs,
      uploadLatencyMs,
    },
    scaleMaxMbps,
    progress,
  };
}
