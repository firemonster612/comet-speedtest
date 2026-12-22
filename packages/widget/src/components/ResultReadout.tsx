import { ArrowDown, ArrowUp, ChevronDown } from "lucide-react";
import { type ReactNode, useState } from "react";

import type { MetricValues } from "../hooks/useSpeedTestView";
import { latency, share, speedParts } from "../lib/format";
import { MetricInfo, metricInfo, type MetricInfoKey } from "./MetricInfo";
import { Signal } from "./Signal";
import { TooltipProvider } from "./ui/tooltip";

export interface MetricLabels {
  download: string;
  upload: string;
  idleLatency: string;
  downloadLatency: string;
  uploadLatency: string;
}

export interface DirectionBufferbloat {
  grade: string;
  addedLatencyMs: number;
}

export interface ResolvedJitter {
  valueMs: number;
  underLoad: boolean;
  otherMs: number | null;
}

export function ResultReadout({
  values,
  labels,
  downloadBufferbloat,
  uploadBufferbloat,
  jitter = null,
  resentRate = null,
  belowSpeeds,
  notes,
  children,
}: {
  values: MetricValues;
  labels: MetricLabels;
  downloadBufferbloat?: DirectionBufferbloat | null;
  uploadBufferbloat?: DirectionBufferbloat | null;
  jitter?: ResolvedJitter | null;
  /** Share of the download sent again; `null` when the server didn't measure it. */
  resentRate?: number | null;
  belowSpeeds?: ReactNode;
  /** Text shown in place of a direction's missing number. */
  notes?: Record<"download" | "upload", string>;
  children?: ReactNode;
}) {
  const [expanded, setExpanded] = useState(false);
  const jitterTag = jitter
    ? jitter.underLoad
      ? "load"
      : jitter.otherMs !== null
        ? "idle"
        : undefined
    : undefined;
  const jitterDetail = jitter
    ? [
        jitter.underLoad ? "Measured under load." : "Measured while idle.",
        jitter.otherMs !== null
          ? jitter.underLoad
            ? `Idle jitter was ${latency(jitter.otherMs)}.`
            : `Loaded jitter was ${latency(jitter.otherMs)}.`
          : "",
      ].join(" ")
    : undefined;

  return (
    <TooltipProvider>
      <div className="ls-results">
        <Signal>
          <div className="ls-speeds">
            <Reading
              label={labels.download}
              direction="download"
              value={values.downloadBps}
              note={notes?.download}
            />
            <Reading
              label={labels.upload}
              direction="upload"
              value={values.uploadBps}
              note={notes?.upload}
            />
          </div>
        </Signal>
        {belowSpeeds != null ? <div className="ls-slot">{belowSpeeds}</div> : null}

        <dl className="ls-idle-latency">
          <Timing
            infoKey="idleLatency"
            metric="idle-latency"
            label={labels.idleLatency}
            value={values.idleLatencyMs}
          />
        </dl>
      </div>
      <button
        type="button"
        className="ls-disclosure"
        aria-expanded={expanded}
        onClick={() => setExpanded(!expanded)}
      >
        Details{" "}
        <ChevronDown
          aria-hidden="true"
          className={expanded ? "size-4 rotate-180" : "size-4"}
        />
      </button>
      <div hidden={!expanded} className="ls-sheet grid gap-5">
        <dl className="ls-latency">
          {jitter !== null ? (
            <Timing
              infoKey="jitter"
              metric="jitter"
              label="Jitter"
              tag={jitterTag}
              value={jitter.valueMs}
              detail={jitterDetail}
            />
          ) : null}
          <Timing
            bloat={downloadBufferbloat}
            infoKey="downloadLatency"
            metric="download-latency"
            label={labels.downloadLatency}
            value={values.downloadLatencyMs}
          />
          <Timing
            bloat={uploadBufferbloat}
            infoKey="uploadLatency"
            metric="upload-latency"
            label={labels.uploadLatency}
            value={values.uploadLatencyMs}
          />
          {resentRate !== null ? (
            <Timing
              infoKey="dataResent"
              metric="data-resent"
              label="Data resent"
              tag="download"
              value={resentRate}
              format={share}
            />
          ) : null}
        </dl>
        {children}
      </div>
    </TooltipProvider>
  );
}

function Reading({
  label,
  value,
  direction,
  note,
}: {
  label: string;
  value: number | null;
  direction: "download" | "upload";
  note: string | undefined;
}) {
  const parts = speedParts(value);
  const Arrow = direction === "download" ? ArrowDown : ArrowUp;
  return (
    <div
      className={`ls-${direction}`}
      data-comet-metric={direction}
      data-comet-value={value ?? undefined}
    >
      <div className="flex items-center justify-center gap-1 font-semibold">
        <Arrow aria-hidden="true" className="size-[1.2em] shrink-0" />
        {label}
        <MetricInfo label={label}>{metricInfo[direction]}</MetricInfo>
      </div>
      {note ? (
        <p className="ls-unmeasured">{note}</p>
      ) : (
        <div className="ls-reading">
          <strong className="ls-digits">{parts?.value ?? "--"}</strong>
          <span className="font-medium">{parts?.unit ?? "Mbps"}</span>
        </div>
      )}
    </div>
  );
}

function Timing({
  label,
  value,
  infoKey,
  metric,
  bloat,
  detail,
  tag,
  format = latency,
}: {
  label: string;
  value: number | null;
  infoKey: MetricInfoKey;
  /** The stable `data-comet-metric` name. */
  metric:
    | "idle-latency"
    | "jitter"
    | "download-latency"
    | "upload-latency"
    | "data-resent";
  bloat?: DirectionBufferbloat | null | undefined;
  detail?: string | undefined;
  tag?: string | undefined;
  format?: (value: number | null) => string;
}) {
  return (
    <div data-comet-metric={metric} data-comet-value={value ?? undefined}>
      <dt className="flex items-center gap-0.5 text-muted-foreground">
        {label}
        <MetricInfo label={label}>
          {metricInfo[infoKey]} {detail}
        </MetricInfo>
      </dt>
      <dd className="flex flex-wrap items-baseline gap-x-2 text-lg font-semibold tabular-nums">
        {format(value)}
        {tag ? (
          <span className="text-xs font-normal text-muted-foreground">{tag}</span>
        ) : null}
        {bloat ? (
          <span className="inline-flex items-center text-sm">
            {bloat.grade}
            <MetricInfo label="Bufferbloat grade">
              {metricInfo.bufferbloat} This test added{" "}
              {Math.round(bloat.addedLatencyMs)} ms.
            </MetricInfo>
          </span>
        ) : null}
      </dd>
    </div>
  );
}
