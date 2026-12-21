import type { SpeedSample, SpeedTestResult } from "@comet-speedtest/core";
import { scoreConnectionQuality } from "@comet-speedtest/core";
import { type ReactNode, useMemo } from "react";

import type { MetricValues } from "../hooks/useSpeedTestView";
import { ConnectionQualitySummary } from "./ConnectionQualitySummary";
import { type MetricLabels, type ResolvedJitter, ResultReadout } from "./ResultReadout";
import { SampleChart } from "./SampleChart";

export function WidgetResultsPanel({
  belowSpeeds,
  displayedResult,
  samples,
  scaleMaxMbps,
  metrics,
  labels,
}: {
  belowSpeeds?: ReactNode;
  displayedResult: SpeedTestResult | null;
  samples: SpeedSample[];
  scaleMaxMbps: number;
  metrics: MetricValues;
  labels: MetricLabels;
}) {
  const bufferbloat = displayedResult?.bufferbloat ?? null;
  const idleJitterMs = displayedResult?.latency.idle?.jitterMs ?? null;
  const loadedJitterSamples = [
    displayedResult?.latency.underDownloadLoad?.jitterMs,
    displayedResult?.latency.underUploadLoad?.jitterMs,
  ].filter((value): value is number => typeof value === "number");
  const loadedJitterMs =
    loadedJitterSamples.length > 0 ? Math.max(...loadedJitterSamples) : null;
  const jitter = resolveJitter(idleJitterMs, loadedJitterMs);
  const quality = useMemo(
    () => (displayedResult ? scoreConnectionQuality(displayedResult) : null),
    [displayedResult],
  );

  return (
    <ResultReadout
      belowSpeeds={belowSpeeds}
      downloadBufferbloat={bufferbloat?.download ?? null}
      jitter={jitter}
      labels={labels}
      uploadBufferbloat={bufferbloat?.upload ?? null}
      values={metrics}
    >
      {quality ? (
        <ConnectionQualitySummary
          jitterUnderLoad={jitter?.underLoad ?? false}
          quality={quality}
        />
      ) : null}
      <SampleChart samples={samples} scaleMaxMbps={scaleMaxMbps} labels={labels} />
    </ResultReadout>
  );
}

function resolveJitter(
  idleJitterMs: number | null,
  loadedJitterMs: number | null,
): ResolvedJitter | null {
  if (
    loadedJitterMs !== null &&
    (idleJitterMs === null || loadedJitterMs >= idleJitterMs)
  ) {
    return { valueMs: loadedJitterMs, underLoad: true, otherMs: idleJitterMs };
  }
  if (idleJitterMs !== null) {
    return { valueMs: idleJitterMs, underLoad: false, otherMs: loadedJitterMs };
  }
  return null;
}
