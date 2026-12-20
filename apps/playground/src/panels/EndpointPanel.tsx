import type { RuntimeConfig } from "@comet-speedtest/core";
import { Button } from "@comet-speedtest/widget/src/components/ui/button";
import { Activity } from "lucide-react";
import { useState } from "react";

import { latencyTarget } from "../app/playgroundState";
import { Input } from "../components/ui/input";
import { type ConfigUpdater, Field, Panel, useDraftText } from "./shared";

export function EndpointPanel({
  config,
  onUpdate,
  onProbe,
  probeResult,
}: {
  config: RuntimeConfig;
  onUpdate: ConfigUpdater;
  onProbe: () => void;
  probeResult: string;
}) {
  const inferredOrigin = inferServerOrigin(config.targets);
  const [serverOrigin, setServerOrigin, resetServerOrigin] =
    useDraftText(inferredOrigin);
  const [serverOriginError, setServerOriginError] = useState("");
  const normalizedServerOrigin = normalizeServerOrigin(serverOrigin);
  const currentOrigin = getCurrentOrigin();
  const isCrossOrigin =
    normalizedServerOrigin !== null &&
    currentOrigin !== null &&
    normalizedServerOrigin !== currentOrigin;

  function applyServerOrigin(): void {
    const origin = normalizeServerOrigin(serverOrigin);
    if (!origin) {
      setServerOriginError("Enter a valid server IP, host, or origin.");
      return;
    }
    setServerOriginError("");
    resetServerOrigin();
    onUpdate((draft) => ({
      ...draft,
      targets: {
        download: withOrigin(origin, draft.targets.download),
        upload: withOrigin(origin, draft.targets.upload),
        latency: withOrigin(origin, latencyTarget(draft.targets)),
        ...(draft.targets.downloadReceipts && {
          downloadReceipts: withOrigin(origin, draft.targets.downloadReceipts),
        }),
        ...(draft.targets.uploadReceipts && {
          uploadReceipts: withOrigin(origin, draft.targets.uploadReceipts),
        }),
      },
    }));
  }

  return (
    <Panel>
      <div className="col-span-2 grid gap-3 pb-3 max-md:col-span-1">
        <div className="grid grid-cols-[minmax(0,1fr)_auto] items-end gap-2.5 max-[24rem]:grid-cols-1">
          <Field label="Server origin or IP">
            <Input
              className="w-full"
              placeholder="192.168.1.50:8080"
              value={serverOrigin}
              onChange={(event) => {
                setServerOrigin(event.target.value);
                setServerOriginError("");
              }}
            />
          </Field>
          <Button onClick={applyServerOrigin} type="button" variant="outline">
            Apply server
          </Button>
        </div>
        {serverOriginError ? (
          <p className="text-sm text-destructive">{serverOriginError}</p>
        ) : null}
        {isCrossOrigin ? (
          <p className="text-sm leading-relaxed text-muted-foreground">
            Allow cross-origin requests from {currentOrigin} on this server.
          </p>
        ) : null}
      </div>

      <div className="col-span-2 grid gap-5 max-md:col-span-1">
        {(["download", "upload"] as const).map((phase) => {
          const label = phase === "download" ? "Download URL" : "Upload URL";
          const urls = [config.targets[phase]].flat();
          return urls.map((url, index) => (
            <Field
              key={`${phase}-${index}`}
              label={urls.length === 1 ? label : `${label} ${index + 1}`}
            >
              <Input
                value={url}
                onChange={(event) => {
                  const value = event.target.value;
                  onUpdate((draft) => {
                    const current = draft.targets[phase];
                    const next = Array.isArray(current)
                      ? current.map((item, i) => (i === index ? value : item))
                      : value;
                    return { ...draft, targets: { ...draft.targets, [phase]: next } };
                  });
                }}
              />
            </Field>
          ));
        })}
        <Field label="Latency URL">
          <Input
            value={config.targets.latency ?? ""}
            onChange={(event) =>
              onUpdate((draft) => {
                const targets = { ...draft.targets };
                if (event.target.value) {
                  targets.latency = event.target.value;
                } else {
                  delete targets.latency;
                }
                return { ...draft, targets };
              })
            }
          />
        </Field>
      </div>
      <div className="col-span-2 flex flex-col gap-3 max-md:col-span-1">
        <Button className="w-fit" onClick={onProbe}>
          <Activity aria-hidden="true" />
          Check endpoints
        </Button>
        <output className="whitespace-pre-wrap empty:hidden [overflow-wrap:anywhere]">
          {probeResult}
        </output>
      </div>
    </Panel>
  );
}

function inferServerOrigin(targets: RuntimeConfig["targets"]): string {
  const baseUrl = getCurrentHref();
  const origins = [
    targets.download,
    targets.upload,
    targets.latency,
    targets.downloadReceipts,
    targets.uploadReceipts,
  ]
    .flat()
    .filter((value): value is string => Boolean(value))
    .map((value) => {
      try {
        return new URL(value, baseUrl).origin;
      } catch {
        return "";
      }
    })
    .filter(Boolean);
  const [first] = origins;
  return first && origins.every((origin) => origin === first) ? first : "";
}

function normalizeServerOrigin(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed) {
    return null;
  }
  const withProtocol = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)
    ? trimmed
    : `http://${trimmed}`;
  try {
    return new URL(withProtocol).origin;
  } catch {
    return null;
  }
}

function withOrigin(origin: string, target: string): string;
function withOrigin(origin: string, target: string | string[]): string | string[];
function withOrigin(origin: string, target: string | string[]): string | string[] {
  if (Array.isArray(target)) {
    return [...new Set(target.map((url) => withOrigin(origin, url)))];
  }
  try {
    const path = new URL(target, getCurrentHref());
    return `${origin}${path.pathname}${path.search}${path.hash}`;
  } catch {
    return target;
  }
}

function getCurrentHref(): string {
  return typeof location === "undefined" ? "http://localhost/" : location.href;
}

function getCurrentOrigin(): string | null {
  return typeof location === "undefined" ? null : location.origin;
}
