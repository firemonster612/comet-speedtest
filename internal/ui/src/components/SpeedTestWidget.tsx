import {
  defaultRuntimeConfig,
  type RuntimeBrand,
  type RuntimeContent,
  type RuntimeTheme,
} from "@comet-speedtest/config";
import type {
  SpeedTestConfig,
  SpeedTestError,
  SpeedTestResult,
} from "@comet-speedtest/core";
import { Check, RotateCcw, Server, Square } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { useSpeedTestController } from "../hooks/useSpeedTestController";
import { useSpeedTestView } from "../hooks/useSpeedTestView";
import { useApplyTheme } from "../hooks/useTheme";
import { CometMark } from "./CometMark";
import { ErrorNotice } from "./ErrorNotice";
import { Signal } from "./Signal";
import { SpeedTape } from "./SpeedTape";
import { Button } from "./ui/button";
import { WidgetResultsPanel } from "./WidgetResultsPanel";

export function SpeedTestWidget(props: {
  config: SpeedTestConfig;
  theme?: RuntimeTheme;
  brand?: RuntimeBrand;
  content?: RuntimeContent;
  /** Called when the user starts a run, before its result or error. */
  onStart?: () => void;
  onResult?: (result: SpeedTestResult) => void | Promise<void>;
  onError?: (error: SpeedTestError) => void;
}) {
  const { onError, onResult, onStart } = props;
  useApplyTheme(props.theme);
  const controller = useSpeedTestController(props.config);
  const [dismissedErrorKey, setDismissedErrorKey] = useState<string | null>(null);
  const [showChart, setShowChart] = useState(false);
  const reportedResultRunRef = useRef<string | null>(null);
  const reportedErrorRef = useRef<string | null>(null);
  const content = {
    ...(defaultRuntimeConfig.content as Required<RuntimeContent>),
    ...props.content,
  };
  const brand = {
    ...(defaultRuntimeConfig.brand as Required<RuntimeBrand>),
    ...props.brand,
  };
  const { status } = controller.state;
  const active = status === "running";

  const view = useSpeedTestView({
    state: controller.state,
    result: controller.result,
    partial: controller.partial,
    samples: controller.samples,
    config: controller.config,
    labels: { download: content.downloadLabel, upload: content.uploadLabel },
  });

  const visibleError =
    controller.error &&
    status !== "aborted" &&
    errorKey(controller.error) !== dismissedErrorKey
      ? controller.error
      : null;
  const hasReadings =
    controller.result ||
    (controller.partial && Object.values(view.metrics).some((value) => value !== null));
  const launch = !active && !hasReadings && !visibleError;

  const statusText =
    status === "running"
      ? content.runningStatus
      : status === "complete"
        ? content.completeStatus
        : status === "error"
          ? "Test failed."
          : status === "aborted"
            ? "Test stopped."
            : "";
  const idle = status === "idle";

  useEffect(() => {
    if (controller.result && reportedResultRunRef.current !== controller.result.runId) {
      reportedResultRunRef.current = controller.result.runId;
      void onResult?.(controller.result);
    }
  }, [controller.result, onResult]);

  useEffect(() => {
    if (controller.error) {
      const key = errorKey(controller.error);
      if (reportedErrorRef.current === key) {
        return;
      }
      reportedErrorRef.current = key;
      onError?.(controller.error);
    }
  }, [controller.error, onError]);

  function handlePrimary(): void {
    if (active) {
      controller.stop();
      return;
    }
    setDismissedErrorKey(null);
    setShowChart(false);
    reportedErrorRef.current = null;
    onStart?.();
    void controller.start();
  }

  const primaryLabel = active
    ? content.stopLabel
    : idle
      ? content.startLabel
      : content.restartLabel;

  return (
    <section className="ls-widget @container/widget" data-status={status}>
      <header className="ls-brand">
        {brand.logoUrl ? (
          <img
            alt=""
            className="max-h-10 max-w-24 object-contain"
            src={brand.logoUrl}
          />
        ) : (
          <CometMark />
        )}
        <span>{brand.name}</span>
      </header>

      <div className="ls-test">
        <h1 className="ls-title">{content.title}</h1>
        {idle && content.subtitle ? (
          <p className="ls-subtitle">{content.subtitle}</p>
        ) : null}
        <p aria-live="polite" className={idle || active ? "sr-only" : "ls-status"}>
          {status === "complete" ? (
            <Check aria-hidden="true" className="size-4" />
          ) : null}
          {statusText}
        </p>

        {active ? (
          <SpeedTape
            hero={view.hero}
            progress={view.progress}
            samples={controller.samples}
            scaleMaxMbps={view.scaleMaxMbps}
          />
        ) : null}

        {visibleError ? (
          <div className="ls-sheet">
            <ErrorNotice
              error={visibleError}
              onDismiss={() => setDismissedErrorKey(errorKey(visibleError))}
            />
          </div>
        ) : null}
        {hasReadings ? (
          <WidgetResultsPanel
            displayedResult={controller.result}
            labels={{
              download: content.downloadLabel,
              upload: content.uploadLabel,
              idleLatency: content.latencyLabel,
              downloadLatency: `${content.downloadLabel} latency`,
              uploadLatency: `${content.uploadLabel} latency`,
            }}
            metrics={view.metrics}
            onToggleChart={() => setShowChart((shown) => !shown)}
            samples={controller.samples}
            scaleMaxMbps={view.scaleMaxMbps}
            showChart={showChart}
          />
        ) : null}

        {launch ? (
          <Signal>
            <button type="button" className="ls-launch" onClick={handlePrimary}>
              <span
                className={
                  primaryLabel.length > 6
                    ? "ls-long-label"
                    : primaryLabel.length > 3
                      ? "ls-medium-label"
                      : undefined
                }
              >
                {primaryLabel}
              </span>
            </button>
          </Signal>
        ) : (
          <Button
            autoFocus={active}
            className="ls-action"
            onClick={handlePrimary}
            variant={active ? "outline" : "default"}
          >
            {active ? (
              <Square aria-hidden="true" fill="currentColor" />
            ) : (
              <RotateCcw aria-hidden="true" />
            )}
            {primaryLabel}
          </Button>
        )}

        {brand.serverLabel ? (
          <p className="ls-server">
            <Server aria-hidden="true" className="size-4 shrink-0" />
            <span>{brand.serverLabel}</span>
          </p>
        ) : null}
      </div>
    </section>
  );
}

function errorKey(error: SpeedTestError): string {
  return `${error.code}:${error.phase ?? ""}:${error.message}`;
}
