import { normalizeConfig, type RuntimeConfig } from "@comet-speedtest/core";

import type { Tab } from "./PlaygroundConfigBench";

const STORAGE_KEY = "comet:playground";

export interface SavedPlaygroundState {
  configUrl?: string;
  draft?: RuntimeConfig;
  activeTab?: Tab;
}

/** Best-effort read of the persisted playground session; never throws. */
export function loadSavedState(): SavedPlaygroundState | null {
  if (typeof localStorage === "undefined") {
    return null;
  }
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? (JSON.parse(raw) as SavedPlaygroundState) : null;
  } catch {
    return null;
  }
}

export function persistSavedState(state: SavedPlaygroundState): void {
  if (typeof localStorage === "undefined") {
    return;
  }
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Storage may be unavailable (private mode, quota); persistence is best-effort.
  }
}

export function latencyTarget({ latency, download }: RuntimeConfig["targets"]): string {
  return latency ?? (typeof download === "string" ? download : download[0]!);
}

export function completeRuntimeConfig(config: RuntimeConfig): RuntimeConfig {
  const baseUrl = typeof location === "undefined" ? "http://localhost/" : location.href;
  const normalized = normalizeConfig(config, {
    source: "playground-draft",
    baseUrl,
  });

  const complete: RuntimeConfig = {
    brand: { ...normalized.brand },
    theme: { ...normalized.theme },
    content: { ...normalized.content },
    targets: {
      download: config.targets.download,
      upload: config.targets.upload,
      latency: latencyTarget(config.targets),
    },
    test: {
      download: { ...normalized.test.download },
      upload: { ...normalized.test.upload },
      sampling: { ...normalized.test.sampling },
      latency: { ...normalized.test.latency },
      selection: {
        phases: [...normalized.test.selection.phases],
        loadedLatency: { ...normalized.test.selection.loadedLatency },
      },
    },
    result: {
      submitUrl: config.result?.submitUrl ?? normalized.result.submitUrl,
      includeRawSamples: normalized.result.includeRawSamples,
    },
  };

  if (config.targetProfiles) {
    complete.targetProfiles = config.targetProfiles.map((profile) => ({
      id: profile.id,
      ...(profile.label ? { label: profile.label } : {}),
      ...(profile.metadata ? { metadata: profile.metadata } : {}),
      targets: {
        download: profile.targets.download,
        upload: profile.targets.upload,
        latency: latencyTarget(profile.targets),
      },
    }));
  }
  if (normalized.targetSelection) {
    complete.targetSelection = { ...normalized.targetSelection };
  } else if (config.targetSelection !== undefined) {
    complete.targetSelection = config.targetSelection;
  }

  return complete;
}

export function endpointProbeKey(config: RuntimeConfig): string {
  return JSON.stringify([
    config.targets.download,
    config.targets.upload,
    config.targets.latency ?? "",
    config.test?.latency?.method ?? "HEAD",
  ]);
}

export async function probeConfiguredEndpoints(config: RuntimeConfig): Promise<string> {
  const { targets } = config;
  const checks = [
    ...[targets.download].flat().map((url) => ["download", url, "HEAD"] as const),
    ["latency", latencyTarget(targets), config.test?.latency?.method ?? "HEAD"],
    ...[targets.upload].flat().map((url) => ["upload", url, "OPTIONS"] as const),
  ] as const;
  const lines = await Promise.all(
    checks.map(async ([label, target, method]) => {
      try {
        const response = await fetch(new URL(target, location.href), {
          method,
          cache: "no-store",
        });
        await response.body?.cancel().catch(() => {});
        const status = response.statusText
          ? `${response.status} ${response.statusText}`
          : String(response.status);
        return `${label}: ${status}`;
      } catch (nextError) {
        return `${label}: ${nextError instanceof Error ? nextError.message : String(nextError)}`;
      }
    }),
  );
  return lines.join("\n");
}
