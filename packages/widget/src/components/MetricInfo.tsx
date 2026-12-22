import { Info } from "lucide-react";
import { type ReactNode, useId, useState } from "react";

import { Button } from "./ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "./ui/tooltip";

export type MetricInfoKey =
  | "download"
  | "upload"
  | "idleLatency"
  | "jitter"
  | "downloadLatency"
  | "uploadLatency"
  | "dataResent"
  | "bufferbloat";

export const metricInfo: Record<MetricInfoKey, string> = {
  download:
    "How fast your device receives data. Higher speeds help videos load faster and large files download sooner.",
  upload:
    "How fast your device sends data. Higher speeds help with video calls and cloud backups.",
  idleLatency:
    "How long a request takes to reach the server and come back when the line is idle. Lower is better.",
  jitter:
    "How much the delay varies between requests. High jitter can make calls sound choppy.",
  downloadLatency:
    "The round-trip delay during a download. If it rises, games and calls may lag while someone streams video.",
  uploadLatency:
    "The round-trip delay during an upload. If it rises, a backup may slow down calls or games.",
  dataResent:
    "How much of the download was lost on the way and sent again. A full line loses a little even when it's healthy.",
  bufferbloat:
    "This grade measures how much delay a busy connection adds. A means it stayed responsive.",
};

export function MetricInfo({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  return (
    <Tooltip open={open} onOpenChange={setOpen}>
      <TooltipTrigger
        aria-describedby={open ? id : undefined}
        closeOnClick={false}
        onClick={() => setOpen(!open)}
        render={
          <Button
            aria-label={`About ${label}`}
            className="size-6 shrink-0 text-muted-foreground hover:text-foreground"
            size="icon-xs"
            type="button"
            variant="ghost"
          >
            <Info aria-hidden="true" className="size-3.5" />
          </Button>
        }
      />
      <TooltipContent
        id={id}
        role="tooltip"
        align="start"
        className="max-w-72 items-start text-left"
      >
        {children}
      </TooltipContent>
    </Tooltip>
  );
}
