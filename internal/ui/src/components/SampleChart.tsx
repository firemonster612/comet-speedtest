import type { SpeedSample } from "@comet-speedtest/core";
import { memo, type PointerEvent, useMemo, useState } from "react";

import { selectChartSamples } from "../lib/chartSamples";
import { niceCeil, speed } from "../lib/format";
import { cn } from "../lib/utils";

const VIEW_W = 600;
const VIEW_H = 160;
const PAD_X = 8;
const PAD_Y = 12;
const INNER_W = VIEW_W - PAD_X * 2;
const BASELINE = VIEW_H - PAD_Y;
const MAX_CHART_POINTS = 180;
const GRID_YS = [0, 0.5, 1].map(
  (ratio) => VIEW_H - PAD_Y - ratio * (VIEW_H - PAD_Y * 2),
);

const TONE: Record<SpeedSample["phase"], string> = {
  download: "var(--download-ink)",
  upload: "var(--upload-ink)",
};

/** Keep sample geometry independent of the animated speed readout. */
export const SampleChart = memo(function SampleChart({
  samples,
  scaleMaxMbps,
  className,
}: {
  samples: SpeedSample[];
  scaleMaxMbps?: number;
  className?: string;
}) {
  const [hoverIndex, setHoverIndex] = useState<number | null>(null);

  const geometry = useMemo(() => {
    const data = selectChartSamples(samples, MAX_CHART_POINTS);
    let peak = 1;
    for (let i = 0; i < data.length; i += 1) {
      const mbps = (data[i] as SpeedSample).bitsPerSecond / 1_000_000;
      if (mbps > peak) {
        peak = mbps;
      }
    }
    const max = scaleMaxMbps && scaleMaxMbps > 0 ? scaleMaxMbps : niceCeil(peak);
    const stepX = data.length > 1 ? INNER_W / (data.length - 1) : 0;
    const innerH = VIEW_H - PAD_Y * 2;

    const points = data.map((sample, index) => ({
      x: data.length > 1 ? PAD_X + index * stepX : VIEW_W / 2,
      y: BASELINE - Math.min(1, sample.bitsPerSecond / 1_000_000 / max) * innerH,
      phase: sample.phase,
    }));

    const segments: Array<{ phase: SpeedSample["phase"]; linePath: string }> = [];
    for (const point of points) {
      const current = segments.at(-1);
      const position = `${point.x} ${point.y}`;
      if (current?.phase === point.phase) {
        current.linePath += ` L ${position}`;
      } else {
        segments.push({ phase: point.phase, linePath: `M ${position} l 0 0` });
      }
    }

    const head = points.at(-1) ?? null;
    return { data, points, segments, head, stepX, max };
  }, [samples, scaleMaxMbps]);

  const { data, points, segments, head, stepX, max } = geometry;
  const hasData = data.length > 0;
  const hovered =
    hoverIndex !== null && points[hoverIndex] && data[hoverIndex]
      ? { point: points[hoverIndex], sample: data[hoverIndex] }
      : null;

  function handlePointerMove(event: PointerEvent<HTMLDivElement>): void {
    if (!hasData) {
      return;
    }
    const rect = event.currentTarget.getBoundingClientRect();
    const x = ((event.clientX - rect.left) / rect.width) * VIEW_W;
    const clampedX = Math.min(VIEW_W - PAD_X, Math.max(PAD_X, x));
    const index = stepX > 0 ? Math.round((clampedX - PAD_X) / stepX) : 0;
    const clamped = Math.min(data.length - 1, Math.max(0, index));
    setHoverIndex((current) => (current === clamped ? current : clamped));
  }

  function handlePointerLeave(): void {
    setHoverIndex(null);
  }

  return (
    <div
      aria-label="Speed over time"
      className={cn("grid h-32 w-full grid-cols-[auto_minmax(0,1fr)] gap-2", className)}
      role="img"
    >
      <div
        aria-hidden="true"
        className="flex flex-col items-end justify-between py-1 text-xs leading-none text-muted-foreground tabular-nums"
      >
        <span>{formatScaleTick(max)}</span>
        <span>{formatScaleTick(max / 2)}</span>
        <span>0</span>
      </div>
      <div
        className="relative min-h-0"
        onPointerLeave={handlePointerLeave}
        onPointerMove={handlePointerMove}
      >
        <svg
          className="absolute inset-0 size-full"
          preserveAspectRatio="none"
          viewBox={`0 0 ${VIEW_W} ${VIEW_H}`}
        >
          {GRID_YS.map((y) => (
            <line
              className="text-border"
              key={y}
              stroke="currentColor"
              strokeDasharray="3 5"
              strokeOpacity="0.85"
              strokeWidth="1"
              vectorEffect="non-scaling-stroke"
              x1="0"
              x2={VIEW_W}
              y1={y}
              y2={y}
            />
          ))}

          {hasData ? (
            <g className="ls-chart-trace">
              {segments.map((segment, index) => (
                <path
                  d={segment.linePath}
                  fill="none"
                  key={`line-${index}`}
                  stroke={TONE[segment.phase]}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth="2.25"
                  vectorEffect="non-scaling-stroke"
                />
              ))}
              {head ? (
                <>
                  <circle
                    cx={head.x}
                    cy={head.y}
                    fill={TONE[head.phase]}
                    fillOpacity="0.2"
                    r="7"
                    vectorEffect="non-scaling-stroke"
                  />
                  <circle
                    cx={head.x}
                    cy={head.y}
                    fill={TONE[head.phase]}
                    r="3.25"
                    vectorEffect="non-scaling-stroke"
                  />
                </>
              ) : null}
              {hovered ? (
                <>
                  <line
                    stroke="var(--foreground)"
                    strokeOpacity="0.3"
                    strokeWidth="1"
                    vectorEffect="non-scaling-stroke"
                    x1={hovered.point.x}
                    x2={hovered.point.x}
                    y1={PAD_Y}
                    y2={BASELINE}
                  />
                  <circle
                    cx={hovered.point.x}
                    cy={hovered.point.y}
                    fill="var(--popover)"
                    r="4.5"
                    stroke={TONE[hovered.sample.phase]}
                    strokeWidth="2.25"
                    vectorEffect="non-scaling-stroke"
                  />
                </>
              ) : null}
            </g>
          ) : null}
        </svg>

        {hovered ? (
          <ChartTooltip
            firstSample={data[0] as SpeedSample}
            point={hovered.point}
            sample={hovered.sample}
          />
        ) : null}

        {!hasData ? (
          <span className="absolute inset-0 flex items-center justify-center text-xs font-medium text-muted-foreground">
            Throughput graph appears as samples arrive.
          </span>
        ) : null}
      </div>
    </div>
  );
});

function formatScaleTick(mbps: number): string {
  if (mbps >= 1000) {
    const gbps = mbps / 1000;
    return `${gbps >= 10 ? gbps.toFixed(0) : gbps.toFixed(1)} Gbps`;
  }
  return `${mbps >= 10 ? Math.round(mbps) : mbps.toFixed(1)} Mbps`;
}

function ChartTooltip({
  firstSample,
  point,
  sample,
}: {
  firstSample: SpeedSample;
  point: { x: number; y: number; phase: SpeedSample["phase"] };
  sample: SpeedSample;
}) {
  const leftPercent = (point.x / VIEW_W) * 100;
  const topPercent = (point.y / VIEW_H) * 100;
  const elapsedMs = Math.max(0, sample.endedAtMs - firstSample.startedAtMs);
  const align = leftPercent < 50 ? "translate-x-0" : "-translate-x-full";
  const vertical =
    topPercent < 50 ? "translate-y-2" : "-translate-y-[calc(100%+0.5rem)]";

  return (
    <div
      className={cn(
        "pointer-events-none absolute z-10 min-w-28 rounded-lg border bg-popover px-2.5 py-1.5 text-xs text-popover-foreground shadow-lg",
        align,
        vertical,
      )}
      style={{
        left: `${leftPercent}%`,
        top: `${topPercent}%`,
      }}
    >
      <div className="flex items-center gap-1.5 font-medium">
        <span
          className="size-1.5 rounded-full"
          style={{ backgroundColor: TONE[sample.phase] }}
        />
        <span className="capitalize">{sample.phase}</span>
        <span className="text-muted-foreground">{formatElapsed(elapsedMs)}</span>
      </div>
      <div className="mt-0.5 font-semibold tabular-nums">
        {speed(sample.bitsPerSecond)}
      </div>
    </div>
  );
}

function formatElapsed(ms: number): string {
  const seconds = ms / 1000;
  return `${seconds < 10 ? seconds.toFixed(1) : seconds.toFixed(0)}s`;
}
