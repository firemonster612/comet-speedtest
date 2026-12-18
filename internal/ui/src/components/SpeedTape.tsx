import type { SpeedSample } from "@comet-speedtest/core";

import { useCountUp } from "../hooks/useCountUp";
import type { SpeedTestHero } from "../hooks/useSpeedTestView";
import { speedParts } from "../lib/format";
import { SampleChart } from "./SampleChart";
import { Signal } from "./Signal";

export function SpeedTape({
  hero,
  progress,
  samples,
  scaleMaxMbps,
}: {
  hero: SpeedTestHero;
  progress: number;
  samples: SpeedSample[];
  scaleMaxMbps: number;
}) {
  return (
    <>
      <Signal phase={hero.tone}>
        <div className={`ls-meter ls-${hero.tone}`}>
          <svg
            aria-label="Test progress"
            aria-valuenow={progress}
            className="absolute inset-0 size-full -rotate-90"
            fill="none"
            role="progressbar"
            strokeWidth="2"
            viewBox="0 0 100 100"
          >
            <circle cx="50" cy="50" r="48" stroke="var(--border)" />
            <circle
              className="ls-arc"
              cx="50"
              cy="50"
              pathLength="100"
              r="48"
              stroke="currentColor"
              strokeDasharray="100"
              strokeDashoffset={100 - progress}
              strokeLinecap="round"
            />
          </svg>
          <span className="text-sm font-medium">{hero.label}</span>
          {hero.tone !== "idle" ? (
            <LiveSpeed key={hero.tone} value={hero.value} />
          ) : null}
          <span className="mt-2 text-sm text-muted-foreground tabular-nums">
            {progress}%
          </span>
        </div>
      </Signal>
      <div className="ls-sheet h-28">
        {samples.length > 0 ? (
          <SampleChart
            className="h-full"
            samples={samples}
            scaleMaxMbps={scaleMaxMbps}
          />
        ) : null}
      </div>
    </>
  );
}

// Keep the animated digits independent of the graph and signal paths.
function LiveSpeed({ value }: { value: number | null }) {
  const parts = speedParts(useCountUp(value));
  return (
    <>
      <strong className="ls-digits">{parts?.value ?? "--"}</strong>
      <span className="text-sm font-medium">{parts?.unit ?? "Mbps"}</span>
    </>
  );
}
