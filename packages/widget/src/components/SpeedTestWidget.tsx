import {
  type ColorScheme,
  defaultRuntimeConfig,
  type RuntimeBrand,
  type RuntimeContent,
  type RuntimeTheme,
} from "@comet-speedtest/config";
import type {
  SpeedTestConfig,
  SpeedTestError,
  SpeedTestResult,
  SpeedTestRunOptions,
} from "@comet-speedtest/core";
import { useSpeedTest } from "@comet-speedtest/core/react";
import { Check, RotateCcw, Server, Square } from "lucide-react";
import { type ReactNode, useCallback, useRef, useState } from "react";

import { useSpeedTestView } from "../hooks/useSpeedTestView";
import { useThemeRoot } from "../hooks/useTheme";
import { defaultThemeTokens } from "../theme/tokens";
import { CometMark } from "./CometMark";
import { ErrorNotice } from "./ErrorNotice";
import { Signal } from "./Signal";
import { SpeedTape } from "./SpeedTape";
import { Button } from "./ui/button";
import { PortalContainer } from "./ui/tooltip";
import { WidgetResultsPanel } from "./WidgetResultsPanel";

export interface SpeedTestWidgetProps {
  config: SpeedTestConfig;
  theme?: RuntimeTheme | undefined;
  /** Light, dark, or follow the OS. Defaults to `theme.colorScheme`. */
  colorScheme?: ColorScheme | undefined;
  brand?: RuntimeBrand | undefined;
  content?: RuntimeContent | undefined;
  /**
   * Called once a run has started, with the engine's run id (the same
   * `runId` the result carries) and the options it was started with.
   */
  onStart?:
    | ((run: { runId: string; options: SpeedTestRunOptions }) => void)
    | undefined;
  onResult?: ((result: SpeedTestResult) => void | Promise<void>) | undefined;
  onError?: ((error: SpeedTestError) => void) | undefined;
  /** Rendered below the results, inside the widget, sharing its theme and width. */
  children?: ReactNode;
}

/** The widget starts every run with the config's own phase selection. */
const RUN_OPTIONS: SpeedTestRunOptions = {};

export function SpeedTestWidget(props: SpeedTestWidgetProps) {
  const { onError, onResult, onStart } = props;
  const callbacksRef = useRef({ onError, onResult, onStart });
  const rootRef = useRef<HTMLElement | null>(null);
  const themeRoot = useThemeRoot(
    props.theme,
    props.colorScheme ?? props.theme?.colorScheme ?? defaultThemeTokens.colorScheme,
  );
  const setRoot = useCallback(
    (root: HTMLElement | null) => {
      rootRef.current = root;
      themeRoot(root);
    },
    [themeRoot],
  );
  const controller = useSpeedTest(props.config);
  const [dismissedErrorKey, setDismissedErrorKey] = useState<string | null>(null);
  const [showChart, setShowChart] = useState(false);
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

  async function handlePrimary(): Promise<void> {
    if (active) {
      controller.stop();
      return;
    }
    setDismissedErrorKey(null);
    setShowChart(false);
    const outcome = await controller.start(RUN_OPTIONS, (runId) =>
      callbacksRef.current.onStart?.({ runId, options: RUN_OPTIONS }),
    );
    if (!outcome) {
      return;
    }
    if (outcome.ok) {
      void callbacksRef.current.onResult?.(outcome.result);
    } else {
      callbacksRef.current.onError?.(outcome.error);
    }
  }

  const primaryLabel = active
    ? content.stopLabel
    : idle
      ? content.startLabel
      : content.restartLabel;

  return (
    <section
      ref={setRoot}
      className="comet ls-widget"
      data-comet="widget"
      data-status={status}
    >
      <PortalContainer value={rootRef}>
        <header className="ls-brand">
          {brand.homeUrl ? (
            <a className="contents" href={brand.homeUrl}>
              <BrandMark brand={brand} />
            </a>
          ) : (
            <BrandMark brand={brand} />
          )}
        </header>

        <div
          className="ls-test"
          // Sync callback refs at commit time (keeps render pure without adding a useEffect).
          ref={(node) => {
            if (node) {
              callbacksRef.current = { onError, onResult, onStart };
            }
          }}
        >
          <h1 className="ls-title">{content.title}</h1>
          {idle && content.subtitle ? (
            <p className="ls-subtitle">{content.subtitle}</p>
          ) : null}
          <p
            aria-live="polite"
            className={idle || active ? "sr-only" : "ls-status"}
            data-comet="status"
          >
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
            <div className="ls-sheet" data-comet="error">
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
              <button
                type="button"
                className="ls-launch"
                data-comet="action"
                onClick={handlePrimary}
              >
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
              data-comet="action"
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

          <div className="ls-sheet ls-slot">{props.children}</div>
        </div>
      </PortalContainer>
    </section>
  );
}

function errorKey(error: SpeedTestError): string {
  return `${error.code}:${error.phase ?? ""}:${error.message}`;
}

/** The logo (swapped for `logoDarkUrl` in dark mode) and the brand name. */
function BrandMark({ brand }: { brand: Required<RuntimeBrand> }) {
  const logo = "max-h-10 max-w-24 object-contain";
  return (
    <>
      <span className={brand.logoDarkUrl ? "contents dark:hidden" : "contents"}>
        {brand.logoUrl ? (
          <img alt="" className={logo} src={brand.logoUrl} />
        ) : (
          <CometMark />
        )}
      </span>
      {brand.logoDarkUrl ? (
        <img alt="" className={`hidden dark:block ${logo}`} src={brand.logoDarkUrl} />
      ) : null}
      <span>{brand.name}</span>
    </>
  );
}
