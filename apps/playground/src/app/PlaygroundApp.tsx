import {
  defaultRuntimeConfig,
  loadRuntimeConfig,
  normalizeConfig,
  validateConfig,
  type RuntimeConfig,
  type RuntimeTheme,
} from "@comet-speedtest/config";
import {
  ErrorNotice,
  CometThemeProvider,
  SpeedTestWidget,
} from "@comet-speedtest/internal-ui";
import {
  Alert,
  AlertAction,
  AlertDescription,
} from "@comet-speedtest/internal-ui/components/ui/alert";
import { Button } from "@comet-speedtest/internal-ui/components/ui/button";

import "@comet-speedtest/internal-ui/styles.css";
import { Check, Monitor, Moon, RotateCcw, Sun, X } from "lucide-react";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";

import { ConfigPanel } from "../panels/ConfigPanel";
import { EndpointPanel } from "../panels/EndpointPanel";
import { LatencyPanel } from "../panels/LatencyPanel";
import { SamplingPanel } from "../panels/SamplingPanel";
import { ThemePanel, type PreviewScheme } from "../panels/ThemePanel";
import { ThroughputPanel } from "../panels/ThroughputPanel";
import { PlaygroundConfigBench, SECTIONS, type Tab } from "./PlaygroundConfigBench";
import {
  completeRuntimeConfig,
  loadSavedState,
  persistSavedState,
} from "./playgroundState";

import "./playground.css";

const PREVIEW_ORDER: PreviewScheme[] = ["config", "light", "dark"];
const PREVIEW_META: Record<PreviewScheme, { label: string; icon: typeof Monitor }> = {
  config: { label: "Config", icon: Monitor },
  light: { label: "Light", icon: Sun },
  dark: { label: "Dark", icon: Moon },
};

function PreviewThemeToggle({
  value,
  onChange,
}: {
  value: PreviewScheme;
  onChange: (scheme: PreviewScheme) => void;
}) {
  const next =
    PREVIEW_ORDER[(PREVIEW_ORDER.indexOf(value) + 1) % PREVIEW_ORDER.length] ??
    "config";
  const current = PREVIEW_META[value];
  const nextMeta = PREVIEW_META[next];
  const Icon = current.icon;
  return (
    <Button
      aria-label={`Preview theme: ${current.label}. Switch to ${nextMeta.label}.`}
      className="h-10 gap-2 rounded-full px-3 text-muted-foreground"
      onClick={() => onChange(next)}
      title={`Preview theme: ${current.label}`}
      variant="ghost"
    >
      <Icon aria-hidden="true" className="size-[18px]" />
      <span>{current.label}</span>
    </Button>
  );
}

function PreviewValidationNotice() {
  const [dismissed, setDismissed] = useState(false);
  if (dismissed) {
    return null;
  }
  return (
    <div className="mx-auto w-full max-w-xl px-5">
      <Alert variant="destructive">
        <AlertDescription>Fix config validation before running.</AlertDescription>
        <AlertAction>
          <Button
            aria-label="Dismiss validation error"
            onClick={() => setDismissed(true)}
            size="icon-xs"
            type="button"
            variant="ghost"
          >
            <X aria-hidden="true" />
          </Button>
        </AlertAction>
      </Alert>
    </div>
  );
}

/** The live preview pane: the speed-test widget, or a validation notice. */
function PlaygroundPreview({
  normalized,
  invalidKey,
}: {
  normalized: ReturnType<typeof normalizeConfig> | null;
  invalidKey: string | null;
}) {
  if (!normalized) {
    return <PreviewValidationNotice key={invalidKey ?? "invalid"} />;
  }
  return (
    <SpeedTestWidget
      brand={normalized.brand}
      config={normalized}
      content={normalized.content}
    />
  );
}

export function PlaygroundApp() {
  const savedStateRef = useRef(loadSavedState());
  const restoreDraftRef = useRef(false);

  const [activeTab, setActiveTab] = useState<Tab>(() => {
    const saved = savedStateRef.current?.activeTab;
    if (saved && SECTIONS.some((section) => section.id === saved)) {
      return saved;
    }
    return "endpoints";
  });
  const [configUrl, setConfigUrl] = useState(() => {
    const url = new URL(location.href);
    return (
      url.searchParams.get("config") ??
      savedStateRef.current?.configUrl ??
      "/comet.config.json"
    );
  });
  const [reloadNonce, setReloadNonce] = useState(0);
  const [fetched, setFetched] = useState<RuntimeConfig | null>(null);
  const [draft, setDraft] = useState<RuntimeConfig>(() => {
    const saved = savedStateRef.current;
    const savedUrl = saved?.configUrl ?? "/comet.config.json";
    if (saved?.draft && savedUrl === configUrl) {
      try {
        const hydrated = completeRuntimeConfig(saved.draft);
        restoreDraftRef.current = true;
        return hydrated;
      } catch {
        // Saved draft is stale or invalid; fall back to defaults.
      }
    }
    return completeRuntimeConfig(defaultRuntimeConfig);
  });
  const [error, setError] = useState<Error | null>(null);
  const [dismissedErrorKey, setDismissedErrorKey] = useState<string | null>(null);
  const [dismissedValidationKey, setDismissedValidationKey] = useState<string | null>(
    null,
  );
  const [loading, setLoading] = useState(true);
  const [probeResult, setProbeResult] = useState<string>("");
  const [previewScheme, setPreviewScheme] = useState<PreviewScheme>("config");

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    loadRuntimeConfig({ url: configUrl, signal: controller.signal })
      .then((runtime) => {
        const complete = completeRuntimeConfig(runtime);
        setFetched(complete);
        if (restoreDraftRef.current) {
          restoreDraftRef.current = false;
        } else {
          setDraft(complete);
        }
        setError(null);
        setDismissedErrorKey(null);
      })
      .catch((nextError: unknown) => {
        if (!controller.signal.aborted) {
          const resolved =
            nextError instanceof Error ? nextError : new Error(String(nextError));
          setError(resolved);
          setDismissedErrorKey(null);
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setLoading(false);
        }
      });
    return () => controller.abort();
  }, [configUrl, reloadNonce]);

  useEffect(() => {
    persistSavedState({ configUrl, draft, activeTab });
  }, [configUrl, draft, activeTab]);

  const validation = useMemo(() => validateConfig(draft), [draft]);
  const issueCount = validation.ok ? 0 : validation.issues.length;
  const validationMessage = validation.issues
    .map((issue) => `${issue.path}: ${issue.message}`)
    .join(" ");
  const loadErrorKey = error ? errorKey(error) : null;
  const validationKey = validation.ok ? null : validationMessage;
  const normalized = useMemo(() => {
    if (!validation.ok) {
      return null;
    }
    try {
      return normalizeConfig(draft, { source: configUrl, baseUrl: location.href });
    } catch {
      return null;
    }
  }, [configUrl, draft, validation.ok]);

  const previewTheme = useMemo<RuntimeTheme | undefined>(() => {
    if (previewScheme === "config") {
      return draft.theme;
    }
    return { ...draft.theme, colorScheme: previewScheme };
  }, [draft.theme, previewScheme]);

  function update(mutator: (config: RuntimeConfig) => RuntimeConfig): void {
    setDraft((current) => mutator(structuredClone(current)));
  }

  function importConfig(next: RuntimeConfig): void {
    setDraft(completeRuntimeConfig(next));
  }

  async function probeEndpoints(): Promise<void> {
    const targets = draft.targets;
    const checks = [
      ["download", targets.download, "HEAD"],
      [
        "latency",
        targets.latency ?? targets.download,
        draft.test?.latency?.method ?? "HEAD",
      ],
      ["upload", targets.upload, "OPTIONS"],
    ] as const;
    const lines = await Promise.all(
      checks.map(async ([label, target, method]) => {
        try {
          const response = await fetch(new URL(target, location.href), {
            method,
            cache: "no-store",
          });
          return `${label}: ${response.status} ${response.statusText || "OK"}`;
        } catch (nextError) {
          return `${label}: ${nextError instanceof Error ? nextError.message : String(nextError)}`;
        }
      }),
    );
    setProbeResult(lines.join("\n"));
  }

  function resetToFetched(): void {
    if (fetched) {
      setDraft(fetched);
    }
  }

  function renderPanel(id: Tab): ReactNode {
    switch (id) {
      case "endpoints":
        return (
          <EndpointPanel
            config={draft}
            onProbe={() => void probeEndpoints()}
            onUpdate={update}
            probeResult={probeResult}
          />
        );
      case "throughput":
        return <ThroughputPanel config={draft} onUpdate={update} />;
      case "sampling":
        return <SamplingPanel config={draft} onUpdate={update} />;
      case "latency":
        return <LatencyPanel config={draft} onUpdate={update} />;
      case "theme":
        return (
          <ThemePanel
            config={draft}
            onPreviewSchemeChange={setPreviewScheme}
            onUpdate={update}
            previewScheme={previewScheme}
          />
        );
      case "config":
        return (
          <ConfigPanel
            config={draft}
            configUrl={configUrl}
            onImport={importConfig}
            onConfigUrlChange={setConfigUrl}
            onReloadConfig={() => setReloadNonce((current) => current + 1)}
            onResetFetched={resetToFetched}
          />
        );
    }
  }

  return (
    <CometThemeProvider theme={previewTheme}>
      <main className="ls-playground">
        <section className="ls-editor">
          <h1 className="text-[1.875rem] font-semibold tracking-[-0.05em] leading-tight">
            Speed test playground
          </h1>
          {loading || error || !validation.ok ? (
            <div className="flex flex-col gap-3">
              {loading ? (
                <Alert>
                  <AlertDescription>Loading runtime config…</AlertDescription>
                </Alert>
              ) : null}
              {error && loadErrorKey !== dismissedErrorKey ? (
                <ErrorNotice
                  error={error}
                  onDismiss={() => setDismissedErrorKey(loadErrorKey)}
                />
              ) : null}
              {!validation.ok && validationKey !== dismissedValidationKey ? (
                <Alert variant="destructive">
                  <AlertDescription className="[overflow-wrap:anywhere]">
                    {validationMessage}
                  </AlertDescription>
                  <AlertAction>
                    <Button
                      aria-label="Dismiss validation error"
                      onClick={() => setDismissedValidationKey(validationKey)}
                      size="icon-xs"
                      type="button"
                      variant="ghost"
                    >
                      <X aria-hidden="true" />
                    </Button>
                  </AlertAction>
                </Alert>
              ) : null}
            </div>
          ) : null}

          <PlaygroundConfigBench
            activeTab={activeTab}
            onTab={setActiveTab}
            renderPanel={renderPanel}
          />
          <footer className="flex items-center justify-between gap-2 border-t pt-5 text-sm text-muted-foreground">
            <span className="inline-flex items-center gap-2" role="status">
              {loading ? (
                "Loading…"
              ) : error ? (
                "Load failed"
              ) : validation.ok ? (
                <>
                  <Check aria-hidden="true" className="size-4" /> Config valid
                </>
              ) : (
                `${issueCount} issue${issueCount === 1 ? "" : "s"}`
              )}
            </span>
            <Button
              onClick={() => setDraft(completeRuntimeConfig(defaultRuntimeConfig))}
              type="button"
              variant="ghost"
            >
              <RotateCcw aria-hidden="true" />
              Reset all
            </Button>
          </footer>
        </section>

        <aside className="ls-preview-stage" aria-label="Speed test preview">
          <div className="ls-preview-theme">
            <PreviewThemeToggle onChange={setPreviewScheme} value={previewScheme} />
          </div>
          <PlaygroundPreview invalidKey={validationKey} normalized={normalized} />
        </aside>
      </main>
    </CometThemeProvider>
  );
}

function errorKey(error: Error): string {
  return `${error.name}:${error.message}`;
}
