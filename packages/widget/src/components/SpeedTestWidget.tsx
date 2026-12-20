import { createSpeedTest } from "@comet-speedtest/core";
import type {
  ColorScheme,
  RuntimeBrand,
  RuntimeContent,
  RuntimeTheme,
  SpeedTestConfig,
  SpeedTestError,
  SpeedTestResult,
} from "@comet-speedtest/core";
import { useSpeedTest } from "@comet-speedtest/core/react";
import { Check, RotateCcw, Server, Square } from "lucide-react";
import { type ReactNode, useCallback, useRef, useState } from "react";

import { useSpeedTestView } from "../hooks/useSpeedTestView";
import { useThemeRoot } from "../hooks/useTheme";
import { CometMark } from "./CometMark";
import { ErrorNotice } from "./ErrorNotice";
import { HighSpeedNote } from "./HighSpeedNote";
import { Signal } from "./Signal";
import { type FinishedReadings, SpeedTape } from "./SpeedTape";
import { Button } from "./ui/button";
import { PortalContainer } from "./ui/tooltip";
import { WidgetResultsPanel } from "./WidgetResultsPanel";

function speedDropped(result: SpeedTestResult): boolean {
  return (["download", "upload"] as const).some((phase) => {
    const reason = result.diagnostics.stopReason[phase];
    if (reason !== "cap" && reason !== "trend" && reason !== "budget") return false;
    const bins = result[phase]?.windows?.filter((w) => !w.warmup) ?? [];
    const third = Math.floor(bins.length / 3);
    const total = (start: number) =>
      bins
        .slice(start, start + third)
        .reduce((sum, w) => sum + w.averageBitsPerSecond, 0);
    return total(bins.length - third) < 0.9 * total(0);
  });
}

export interface SpeedTestWidgetProps {
  config: SpeedTestConfig;
  /** Overrides the keys it defines in the config's `theme`. */
  theme?: RuntimeTheme | undefined;
  /** Light, dark, or follow the OS. Defaults to `theme.colorScheme`. */
  colorScheme?: ColorScheme | undefined;
  /** Overrides the keys it defines in the config's `brand`. */
  brand?: RuntimeBrand | undefined;
  /** Overrides the keys it defines in the config's `content`. */
  content?: RuntimeContent | undefined;
  /** Called once a run has started, with the engine's run id (the same `runId` the result carries). */
  onStart?: ((run: { runId: string }) => void) | undefined;
  onResult?: ((result: SpeedTestResult) => void | Promise<void>) | undefined;
  onError?: ((error: SpeedTestError) => void) | undefined;
  /** Rendered below the results, inside the widget, sharing its theme and width. */
  children?: ReactNode;
}

export function SpeedTestWidget(props: SpeedTestWidgetProps) {
  const { onError, onResult, onStart } = props;
  const callbacksRef = useRef({ onError, onResult, onStart });
  const rootRef = useRef<HTMLElement | null>(null);
  // The controller exposes partial results only after a run stops. Capture
  // completed phases directly from the same engine while the next one runs.
  const [finished, setFinished] = useState<FinishedReadings>({});
  const createEngine = useCallback<typeof createSpeedTest>((config, options) => {
    const engine = createSpeedTest(config, options);
    engine.on("start", () => setFinished({}));
    engine.on("phase-complete", (event) => {
      const reading =
        event.phase === "idle-latency"
          ? { idle: event.result.medianMs }
          : { [event.phase]: event.result.bitsPerSecond };
      setFinished((current) => ({ ...current, ...reading }));
    });
    return engine;
  }, []);
  const controller = useSpeedTest(props.config, { createEngine });
  const theme = mergeTheme(controller.config.theme, props.theme);
  const content = withDefined(controller.config.content, props.content);
  const brand = withDefined(controller.config.brand, props.brand);
  const themeRoot = useThemeRoot(theme, props.colorScheme ?? theme.colorScheme);
  const setRoot = useCallback(
    (root: HTMLElement | null) => {
      rootRef.current = root;
      themeRoot(root);
    },
    [themeRoot],
  );
  const [dismissedErrorKey, setDismissedErrorKey] = useState<string | null>(null);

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
  const diagnostics = controller.result?.diagnostics ?? controller.partial?.diagnostics;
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

    const outcome = await controller.start({}, (runId) =>
      callbacksRef.current.onStart?.({ runId }),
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
              finished={finished}
              labels={{
                idle: content.latencyLabel,
                download: content.downloadLabel,
                upload: content.uploadLabel,
              }}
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
              samples={controller.samples}
              scaleMaxMbps={view.scaleMaxMbps}
            />
          ) : null}

          {controller.result ? (
            <HighSpeedNote
              downloadBps={controller.result.download?.bitsPerSecond ?? 0}
              uploadBps={controller.result.upload?.bitsPerSecond ?? 0}
              text={content.highSpeedNote}
            />
          ) : null}
          {controller.result && speedDropped(controller.result) ? (
            <p className="ls-subtitle">
              Speed dropped during the test; showing the sustained rate.
            </p>
          ) : null}
          {controller.result?.diagnostics.longPath &&
          Date.parse(controller.result.completedAt) -
            Date.parse(controller.result.startedAt) >
            15_000 &&
          content.longPathNote ? (
            <p className="ls-subtitle">{content.longPathNote}</p>
          ) : null}
          {controller.result?.diagnostics.restricted ? (
            <p className="ls-subtitle">{content.restrictedNotice}</p>
          ) : null}
          {diagnostics &&
          Object.values(diagnostics.dataLimit).some((limit) => limit.reached) ? (
            <p className="ls-subtitle">{content.dataLimitNotice}</p>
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

/** Like {@link withDefined}, but merges the light and dark palettes key by key. */
function mergeTheme<T extends RuntimeTheme>(
  base: T,
  overrides: RuntimeTheme | undefined,
): T {
  return {
    ...withDefined(base, overrides),
    light: withDefined(base.light ?? {}, overrides?.light),
    dark: withDefined(base.dark ?? {}, overrides?.dark),
  };
}

/** `base` with the keys `overrides` sets; a key set to `undefined` keeps the base value. */
function withDefined<T extends object>(base: T, overrides: object | undefined): T {
  return {
    ...base,
    ...Object.fromEntries(
      Object.entries(overrides ?? {}).filter(([, value]) => value !== undefined),
    ),
  };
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
