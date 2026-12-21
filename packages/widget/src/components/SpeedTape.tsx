import { useCountUp } from "../hooks/useCountUp";
import type { SpeedTestHero } from "../hooks/useSpeedTestView";
import { latency, liveSpeedParts, speed } from "../lib/format";
import { Signal } from "./Signal";

export type FinishedReadings = Partial<Record<SpeedTestHero["tone"], number | null>>;

export function SpeedTape({
  hero,
  progress,
  finished,
  labels,
}: {
  hero: SpeedTestHero;
  progress: number | null;
  finished: FinishedReadings;
  labels: { idle: string; download: string; upload: string };
}) {
  return (
    <>
      <Signal phase={hero.tone}>
        <div className={`ls-meter ls-${hero.tone}`}>
          <svg
            aria-label="Test progress"
            aria-valuenow={progress ?? undefined}
            className="absolute inset-0 size-full -rotate-90"
            fill="none"
            role="progressbar"
            strokeWidth="2"
            viewBox="0 0 100 100"
          >
            <circle cx="50" cy="50" r="48" stroke="var(--border)" />
            <circle
              className={progress === null ? "ls-spinner" : "ls-arc"}
              cx="50"
              cy="50"
              pathLength="100"
              r="48"
              stroke="currentColor"
              strokeDasharray={progress === null ? "25 75" : "100"}
              strokeDashoffset={progress === null ? undefined : 100 - progress}
              strokeLinecap="round"
            />
          </svg>
          <span className="text-sm font-medium">{hero.label}</span>
          {hero.tone !== "idle" ? (
            <LiveSpeed key={hero.tone} value={hero.value} />
          ) : null}
          {progress !== null ? (
            <span className="mt-2 text-sm text-muted-foreground tabular-nums">
              {progress}%
            </span>
          ) : null}
        </div>
      </Signal>
      <dl className="ls-sheet flex min-h-14 flex-wrap justify-center gap-x-8 gap-y-2 text-center text-sm">
        {(["idle", "download", "upload"] as const).map((phase) => {
          const value = finished[phase];
          return value == null ? null : (
            <div
              key={phase}
              data-comet-metric={phase === "idle" ? "idle-latency" : phase}
              data-comet-value={value}
            >
              <dt className="text-muted-foreground">{labels[phase]}</dt>
              <dd className={`ls-${phase} text-lg font-semibold tabular-nums`}>
                {phase === "idle" ? latency(value) : speed(value)}
              </dd>
            </div>
          );
        })}
      </dl>
    </>
  );
}

// Keep the animated digits independent of the signal paths.
function LiveSpeed({ value }: { value: number | null }) {
  const parts = liveSpeedParts(useCountUp(value));
  return (
    <>
      <strong className="ls-digits">{parts?.value ?? "--"}</strong>
      <span className="text-sm font-medium">{parts?.unit ?? "Mbps"}</span>
    </>
  );
}
