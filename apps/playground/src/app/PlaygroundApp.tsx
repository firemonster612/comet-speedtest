import {
  defaultRuntimeConfig,
  loadRuntimeConfig,
  normalizeConfig,
  validateConfig,
  type RuntimeConfig,
  type RuntimeTheme,
} from "@comet-speedtest/config";
import { CometThemeProvider } from "@comet-speedtest/internal-ui";
import {
  Alert,
  AlertDescription,
} from "@comet-speedtest/internal-ui/components/ui/alert";
import { Button } from "@comet-speedtest/internal-ui/components/ui/button";

import "@comet-speedtest/internal-ui/styles.css";
import { Check, RotateCcw } from "lucide-react";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";

import { ConfigPanel } from "../panels/ConfigPanel";
import { EndpointPanel } from "../panels/EndpointPanel";
import { LatencyPanel } from "../panels/LatencyPanel";
import { SamplingPanel } from "../panels/SamplingPanel";
import { ThemePanel, type PreviewScheme } from "../panels/ThemePanel";
import { ThroughputPanel } from "../panels/ThroughputPanel";
import {
  DismissibleErrorNotice,
  DismissibleValidationAlert,
  PlaygroundPreview,
  PreviewThemeToggle,
} from "./PlaygroundChrome";
import { PlaygroundConfigBench, SECTIONS, type Tab } from "./PlaygroundConfigBench";
import {
  completeRuntimeConfig,
  endpointProbeKey,
  loadSavedState,
  persistSavedState,
  probeConfiguredEndpoints,
} from "./playgroundState";

import "./playground.css";

export function PlaygroundApp() {
  const [savedState] = useState(loadSavedState);

  const [activeTab, setActiveTab] = useState<Tab>(() => {
    const saved = savedState?.activeTab;
    if (saved && SECTIONS.some((section) => section.id === saved)) {
      return saved;
    }
    return "endpoints";
  });
  const [configUrl, setConfigUrl] = useState(() => {
    const url = new URL(location.href);
    return (
      url.searchParams.get("config") ?? savedState?.configUrl ?? "/comet.config.json"
    );
  });
  const [reloadNonce, setReloadNonce] = useState(0);
  const [fetched, setFetched] = useState<{ url: string; config: RuntimeConfig } | null>(
    null,
  );
  const [initialDraft] = useState(() => {
    const savedUrl = savedState?.configUrl ?? "/comet.config.json";
    if (savedState?.draft && savedUrl === configUrl) {
      try {
        return {
          config: completeRuntimeConfig(savedState.draft),
          restoredUrl: configUrl,
        };
      } catch {
        // Saved draft is stale or invalid; fall back to defaults.
      }
    }
    return { config: completeRuntimeConfig(defaultRuntimeConfig), restoredUrl: null };
  });
  const restoreDraftUrlRef = useRef<string | null>(initialDraft.restoredUrl);
  const [draftState, setDraftState] = useState<{
    url: string | null;
    config: RuntimeConfig;
  }>({
    url: initialDraft.restoredUrl,
    config: initialDraft.config,
  });
  const draft = draftState.config;
  const [loadError, setLoadError] = useState<{
    url: string;
    reloadNonce: number;
    error: Error;
  } | null>(null);
  const [resetNonce, setResetNonce] = useState(0);
  const [loading, setLoading] = useState(true);
  const [probeResult, setProbeResult] = useState<{
    key: string;
    output: string;
  } | null>(null);
  const probeSeqRef = useRef(0);
  const [previewScheme, setPreviewScheme] = useState<PreviewScheme>("config");

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setLoadError(null);
    loadRuntimeConfig({ url: configUrl, signal: controller.signal })
      .then((runtime) => {
        if (controller.signal.aborted) {
          return;
        }
        const complete = completeRuntimeConfig(runtime);
        setFetched({ url: configUrl, config: complete });
        const preserveSaved =
          restoreDraftUrlRef.current === configUrl && reloadNonce === 0;
        restoreDraftUrlRef.current = null;
        if (!preserveSaved) {
          setDraftState({ url: configUrl, config: complete });
        }
      })
      .catch((nextError: unknown) => {
        if (!controller.signal.aborted) {
          const resolved =
            nextError instanceof Error ? nextError : new Error(String(nextError));
          restoreDraftUrlRef.current = null;
          setFetched((current) => (current?.url === configUrl ? null : current));
          setLoadError({ url: configUrl, reloadNonce, error: resolved });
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
    persistSavedState({
      configUrl,
      activeTab,
      ...(draftState.url === configUrl ? { draft: draftState.config } : {}),
    });
  }, [configUrl, draftState, activeTab]);

  const validation = useMemo(() => validateConfig(draft), [draft]);
  const issueCount = validation.ok ? 0 : validation.issues.length;
  const validationMessage = validation.issues
    .map((issue) => `${issue.path}: ${issue.message}`)
    .join(" ");
  const validationKey = validation.ok ? null : validationMessage;
  const error =
    loadError && loadError.url === configUrl && loadError.reloadNonce === reloadNonce
      ? loadError.error
      : null;
  const fetchedForUrl = fetched?.url === configUrl ? fetched.config : null;
  const targetsKey = endpointProbeKey(draft);
  const visibleProbeResult = probeResult?.key === targetsKey ? probeResult.output : "";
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
    setDraftState((current) => ({
      url: current.url,
      config: mutator(structuredClone(current.config)),
    }));
  }

  function importConfig(next: RuntimeConfig): void {
    setDraftState({ url: configUrl, config: completeRuntimeConfig(next) });
  }

  async function probeEndpoints(): Promise<void> {
    const seq = ++probeSeqRef.current;
    const output = await probeConfiguredEndpoints(draft);
    if (probeSeqRef.current === seq) {
      setProbeResult({ key: targetsKey, output });
    }
  }

  function resetToFetched(): void {
    if (fetchedForUrl) {
      setDraftState({ url: configUrl, config: fetchedForUrl });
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
            probeResult={visibleProbeResult}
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
            hasFetched={fetchedForUrl !== null}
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
            <div className="flex flex-col gap-3 empty:hidden">
              {loading ? (
                <Alert>
                  <AlertDescription>Loading runtime config…</AlertDescription>
                </Alert>
              ) : null}
              {error ? (
                <DismissibleErrorNotice
                  error={error}
                  key={`${configUrl}:${reloadNonce}`}
                />
              ) : null}
              {!validation.ok ? (
                <DismissibleValidationAlert
                  key={validationKey ?? "invalid"}
                  message={validationMessage}
                />
              ) : null}
            </div>
          ) : null}

          <PlaygroundConfigBench
            activeTab={activeTab}
            key={resetNonce}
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
              onClick={() => {
                setDraftState({
                  url: configUrl,
                  config: completeRuntimeConfig(defaultRuntimeConfig),
                });
                probeSeqRef.current += 1;
                setProbeResult(null);
                setResetNonce((current) => current + 1);
              }}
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
