import {
  type ColorScheme,
  type NormalizedSpeedTestConfig,
  RuntimeConfigError,
} from "@comet-speedtest/config";
import {
  createResultRecord,
  selectConfiguredTarget,
  type SpeedTestResult,
  type TargetProfileSummary,
} from "@comet-speedtest/core";
import { SpeedTestWidget, ThemeToggle } from "@comet-speedtest/widget";

import "@comet-speedtest/widget/styles.css";
import { X } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";

import { loadProductionConfig } from "../config/loadProductionConfig";
import { useColorScheme } from "./useColorScheme";

import "./production.css";

type SubmissionDiagnostic = NonNullable<SpeedTestResult["diagnostics"]["submission"]>;
type LoadState =
  | { status: "loading" }
  | {
      status: "ready";
      config: NormalizedSpeedTestConfig;
      selectedTarget: TargetProfileSummary | null;
    }
  | { status: "error"; error: Error };
/** The submission of one run's result; `diagnostic` is null while in flight. */
type Submission = { runId: string; diagnostic: SubmissionDiagnostic | null };

const SUBMISSION_TIMEOUT_MS = 15_000;

export function ProductionApp() {
  const [state, setState] = useState<LoadState>({ status: "loading" });
  const [dismissedLoadErrorKey, setDismissedLoadErrorKey] = useState<string | null>(
    null,
  );

  const [scheme, setScheme] = useColorScheme(
    state.status === "ready" ? state.config.theme.colorScheme : "system",
  );

  useEffect(() => {
    const controller = new AbortController();
    loadProductionConfig(controller.signal)
      .then((config) => {
        return selectConfiguredTarget(config, { signal: controller.signal });
      })
      .then(({ config, selectedTarget }) => {
        if (controller.signal.aborted) {
          return;
        }
        setState({ status: "ready", config, selectedTarget });
        if (config.brand.faviconUrl) {
          setFavicon(config.brand.faviconUrl);
        }
        document.title = config.content.title;
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) {
          setDismissedLoadErrorKey(null);
          setState({
            status: "error",
            error: error instanceof Error ? error : new Error(String(error)),
          });
        }
      });
    return () => controller.abort();
  }, []);

  const loadErrorKey =
    state.status === "error" ? `${state.error.name}:${state.error.message}` : null;

  return (
    <main className="production-shell" data-color-scheme={scheme}>
      <div className="production-theme">
        <ThemeToggle onChange={setScheme} value={scheme} />
      </div>

      {state.status === "loading" ? (
        <p className="production-loading" role="status">
          <span aria-hidden="true" className="production-spinner" />
          Loading speed test
        </p>
      ) : null}
      {state.status === "error" && loadErrorKey !== dismissedLoadErrorKey ? (
        <section className="production-error">
          <Notice
            dismissLabel="Dismiss error"
            onDismiss={() => setDismissedLoadErrorKey(loadErrorKey)}
            title="Test unavailable"
          >
            <p>{state.error.message}</p>
            {state.error instanceof RuntimeConfigError ? (
              <code>{state.error.code}</code>
            ) : null}
          </Notice>
        </section>
      ) : null}
      {state.status === "ready" ? (
        <ProductionSpeedTest
          colorScheme={scheme}
          config={state.config}
          selectedTarget={state.selectedTarget}
        />
      ) : null}
    </main>
  );
}

/**
 * The loaded speed test plus its result submissions. Each submission belongs to
 * the run that produced it and is cleared when the next run starts, so a slow
 * response from an earlier run never shows during or over a later one.
 */
function ProductionSpeedTest({
  colorScheme,
  config,
  selectedTarget,
}: {
  colorScheme: ColorScheme;
  config: NormalizedSpeedTestConfig;
  selectedTarget: TargetProfileSummary | null;
}) {
  const [submission, setSubmission] = useState<Submission | null>(null);
  const [dismissedWarningRunId, setDismissedWarningRunId] = useState<string | null>(
    null,
  );

  async function handleResult(result: SpeedTestResult): Promise<void> {
    const { submitUrl } = config.result;
    if (!submitUrl) {
      return;
    }
    const { runId } = result;
    setSubmission({ runId, diagnostic: null });
    const diagnostic = await submitResult(submitUrl, result, {
      selectedTarget,
      includeRawSamples: config.result.includeRawSamples,
    });
    setSubmission((current) =>
      current?.runId === runId ? { runId, diagnostic } : current,
    );
  }

  const failure =
    submission?.diagnostic?.ok === false
      ? { runId: submission.runId, message: submission.diagnostic.message }
      : null;

  return (
    <SpeedTestWidget
      brand={config.brand}
      colorScheme={colorScheme}
      config={config}
      content={config.content}
      onResult={handleResult}
      onStart={() => setSubmission(null)}
      theme={config.theme}
    >
      {failure && failure.runId !== dismissedWarningRunId ? (
        <Notice
          dismissLabel="Dismiss warning"
          onDismiss={() => setDismissedWarningRunId(failure.runId)}
        >
          {failure.message}
        </Notice>
      ) : null}
    </SpeedTestWidget>
  );
}

/** A dismissible alert, drawn with the theme tokens of wherever it renders. */
function Notice({
  title,
  dismissLabel,
  onDismiss,
  children,
}: {
  title?: string;
  dismissLabel: string;
  onDismiss: () => void;
  children: ReactNode;
}) {
  return (
    <div className="production-notice" role="alert">
      {title ? <strong>{title}</strong> : null}
      <div>{children}</div>
      <button aria-label={dismissLabel} onClick={onDismiss} type="button">
        <X aria-hidden="true" />
      </button>
    </div>
  );
}

/** POSTs the result record and reports the outcome; never throws. */
async function submitResult(
  submitUrl: string,
  result: SpeedTestResult,
  options: { selectedTarget: TargetProfileSummary | null; includeRawSamples: boolean },
): Promise<SubmissionDiagnostic> {
  try {
    const record = createResultRecord(result, {
      ...(options.selectedTarget ? { selectedTarget: options.selectedTarget } : {}),
      rawSamples: options.includeRawSamples ? "preserve" : "strip",
    });
    const response = await fetch(submitUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(record),
      signal: AbortSignal.timeout(SUBMISSION_TIMEOUT_MS),
    });
    if (!response.ok) {
      return {
        ok: false,
        status: response.status,
        message: `Result submission failed with HTTP ${response.status}.`,
      };
    }
    return { ok: true, status: response.status };
  } catch (error) {
    if (error instanceof DOMException && error.name === "TimeoutError") {
      return {
        ok: false,
        message: `Result submission timed out after ${SUBMISSION_TIMEOUT_MS / 1000} seconds.`,
      };
    }
    return {
      ok: false,
      message: `Result submission failed: ${
        error instanceof Error ? error.message : String(error)
      }`,
    };
  }
}

function setFavicon(url: string): void {
  let link = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
  if (!link) {
    link = document.createElement("link");
    link.rel = "icon";
    document.head.append(link);
  }
  link.href = url;
}
