import type { SpeedSample } from "@comet-speedtest/core";
import { type PointerEvent, useState } from "react";

import { chartSeries } from "../lib/chartSamples";
import { speed } from "../lib/format";
import { cn } from "../lib/utils";

const VIEW_W = 600;
const VIEW_H = 160;
const PAD_X = 8;
const PAD_Y = 12;
const INNER_W = VIEW_W - PAD_X * 2;
const BASELINE = VIEW_H - PAD_Y;

const GRID_YS = [0, 0.5, 1].map(
  (ratio) => VIEW_H - PAD_Y - ratio * (VIEW_H - PAD_Y * 2),
);

const TONE: Record<SpeedSample["phase"], string> = {
  download: "var(--download-ink)",
  upload: "var(--upload-ink)",
};

export function SampleChart({
  samples,
  scaleMaxMbps,
  labels,
}: {
  samples: SpeedSample[];
  scaleMaxMbps: number;
  labels: Record<SpeedSample["phase"], string>;
}) {
  const series = chartSeries(samples);
  if (!series.length) return null;
  return (
    <div role="img" aria-label="Speed over time" className="ls-charts grid gap-6">
      {series.map((data) => {
        const first = data[0]!;
        return (
          <Trace
            key={first.phase}
            label={labels[first.phase]}
            data={data}
            max={scaleMaxMbps}
          />
        );
      })}
    </div>
  );
}

function Trace({
  data,
  max,
  label,
}: {
  data: SpeedSample[];
  max: number;
  label: string;
}) {
  const [hoverIndex, setHoverIndex] = useState<number | null>(null);
  const first = data[0]!;
  const last = data[data.length - 1]!;
  const duration = last.endedAtMs - first.startedAtMs;
  const tone = TONE[first.phase];
  const points = data.map((sample) => ({
    x: PAD_X + (INNER_W * (sample.endedAtMs - first.startedAtMs)) / duration,
    y: BASELINE - (sample.bitsPerSecond / 1_000_000 / max) * (BASELINE - PAD_Y),
  }));
  // Horizontal tangents keep each curve between its two measured values.
  const path = points
    .map(({ x, y }, index) => {
      const previous = points[index - 1];
      if (!previous) return `M ${x} ${y} l 0 0`;
      const mid = (previous.x + x) / 2;
      return `C ${mid} ${previous.y} ${mid} ${y} ${x} ${y}`;
    })
    .join(" ");
  const hovered =
    hoverIndex !== null && points[hoverIndex] && data[hoverIndex]
      ? { point: points[hoverIndex], sample: data[hoverIndex] }
      : null;

  function handlePointerMove(event: PointerEvent<HTMLDivElement>): void {
    const rect = event.currentTarget.getBoundingClientRect();
    const x = ((event.clientX - rect.left) / rect.width) * VIEW_W;
    setHoverIndex(
      points.reduce(
        (best, point, index) =>
          Math.abs(point.x - x) < Math.abs(points[best]!.x - x) ? index : best,
        0,
      ),
    );
  }

  return (
    <div className="grid gap-2">
      <div className="flex items-center justify-between text-sm font-semibold">
        <span style={{ color: tone }}>{label}</span>
        <span className="text-xs font-normal text-muted-foreground">
          {formatElapsed(duration)}
        </span>
      </div>
      <div className="grid h-32 grid-cols-[auto_minmax(0,1fr)] gap-2">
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
          onPointerLeave={() => setHoverIndex(null)}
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

            <g className="ls-chart-trace">
              <path
                d={path}
                fill="none"
                stroke={tone}
                strokeLinecap="round"
                strokeWidth="2.25"
                vectorEffect="non-scaling-stroke"
              />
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
          </svg>

          {hovered ? (
            <ChartTooltip
              firstSample={first}
              point={hovered.point}
              sample={hovered.sample}
            />
          ) : null}
        </div>
      </div>
    </div>
  );
}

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
  point: { x: number; y: number };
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
