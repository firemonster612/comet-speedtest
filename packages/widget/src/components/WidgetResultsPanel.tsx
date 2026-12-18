import type { SpeedSample, SpeedTestResult } from "@comet-speedtest/core";
import { scoreConnectionQuality } from "@comet-speedtest/core";
import { LineChart } from "lucide-react";
import { useMemo } from "react";

import type { MetricValues } from "../hooks/useSpeedTestView";
import { ConnectionQualitySummary } from "./ConnectionQualitySummary";
import { type MetricLabels, type ResolvedJitter, ResultReadout } from "./ResultReadout";
import { SampleChart } from "./SampleChart";

export function WidgetResultsPanel({
  displayedResult,
  samples,
  scaleMaxMbps,
  metrics,
  labels,
  showChart,
  onToggleChart,
}: {
  displayedResult: SpeedTestResult | null;
  samples: SpeedSample[];
  scaleMaxMbps: number;
  metrics: MetricValues;
  labels: MetricLabels;
  showChart: boolean;
  onToggleChart: () => void;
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
    <>
      <ResultReadout
        downloadBufferbloat={bufferbloat?.download ?? null}
        jitter={jitter}
        labels={labels}
        uploadBufferbloat={bufferbloat?.upload ?? null}
        values={metrics}
      />
      <div className="ls-sheet grid gap-1">
        {quality ? (
          <ConnectionQualitySummary
            jitterUnderLoad={jitter?.underLoad ?? false}
            quality={quality}
          />
        ) : null}
        {samples.length > 0 ? (
          <div className="grid gap-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <button
                type="button"
                className="ls-disclosure"
                aria-expanded={showChart}
                onClick={onToggleChart}
              >
                <LineChart aria-hidden="true" className="size-4" />
                {showChart ? "Hide chart" : "Show chart"}
              </button>
              {showChart ? (
                <div className="flex items-center gap-3 text-xs text-muted-foreground">
                  <span className="inline-flex items-center gap-1.5">
                    <span className="ls-download size-2 rounded-full bg-current" />
                    {labels.download}
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span className="ls-upload size-2 rounded-full bg-current" />
                    {labels.upload}
                  </span>
                </div>
              ) : null}
            </div>
            {showChart ? (
              <SampleChart
                className="h-32 w-full sm:h-36"
                samples={samples}
                scaleMaxMbps={scaleMaxMbps}
              />
            ) : null}
          </div>
        ) : null}
      </div>
    </>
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
