import type {
  ConnectionQualityResult,
  QualityLimitingFactor,
  QualityScore,
} from "@comet-speedtest/core";
import { ChevronDown, Gamepad2, Globe2, MonitorPlay, PhoneCall } from "lucide-react";

export function ConnectionQualitySummary({
  quality,
  jitterUnderLoad = false,
}: {
  quality: ConnectionQualityResult;
  jitterUnderLoad?: boolean;
}) {
  const uses = [
    { icon: Globe2, label: "Web browsing", score: quality.webBrowsing },
    { icon: Gamepad2, label: "Gaming", score: quality.gaming },
    { icon: MonitorPlay, label: "Streaming", score: quality.streaming },
    { icon: PhoneCall, label: "Video calls", score: quality.videoCalling },
  ];
  if (quality.overall.score === null && uses.every((use) => use.score.score === null)) {
    return null;
  }
  const factors: Record<QualityLimitingFactor, string> = {
    download: "download speed",
    upload: "upload speed",
    "idle-latency": "idle latency",
    "loaded-latency": "latency under load",
    bufferbloat: "bufferbloat",
    jitter: jitterUnderLoad ? "jitter under load" : "jitter",
  };

  function limitation(score: QualityScore) {
    if (score.score === null) {
      return score.explanation;
    }
    return score.limitingFactors.length
      ? `Limited by ${score.limitingFactors.map((factor) => factors[factor]).join(", ")}`
      : null;
  }

  return (
    <section aria-label="Connection quality" className="grid gap-1">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-semibold tracking-tight">Connection quality</h2>
        <Score value={quality.overall} />
      </div>
      <p className="text-sm text-muted-foreground empty:hidden">
        {limitation(quality.overall)}
      </p>
      <details className="group">
        <summary className="ls-disclosure">
          <ChevronDown
            aria-hidden="true"
            className="size-4 transition-transform group-open:rotate-180"
          />
          <span className="group-open:hidden">Show breakdown</span>
          <span className="hidden group-open:inline">Hide breakdown</span>
        </summary>
        <dl className="ls-uses grid grid-cols-[auto_1fr_auto] gap-x-4 gap-y-3 py-4 text-sm">
          {uses.map(({ icon: Icon, label, score }) => (
            <div
              className="col-span-full grid grid-cols-subgrid items-center"
              key={label}
            >
              <dt className="flex items-center gap-2">
                <Icon aria-hidden="true" className="size-4 text-muted-foreground" />
                <span>{label}</span>
              </dt>
              <dd
                aria-hidden="true"
                className="ls-score-bar h-1 overflow-hidden rounded-full bg-border"
              >
                <div
                  className="ls-download h-full bg-current"
                  style={{ width: `${score.score ?? 0}%` }}
                />
              </dd>
              <dd className="text-right">
                <Score value={score} />
              </dd>
              <dd className="col-span-full text-muted-foreground empty:hidden">
                {limitation(score)}
              </dd>
            </div>
          ))}
        </dl>
      </details>
    </section>
  );
}

function Score({ value }: { value: QualityScore }) {
  return (
    <span className="inline-flex items-baseline gap-3 font-semibold tabular-nums">
      <span className="capitalize">{value.grade}</span>
      {value.score !== null ? (
        <span>
          {value.score}
          <span className="text-sm font-normal text-muted-foreground">/100</span>
        </span>
      ) : null}
    </span>
  );
}
