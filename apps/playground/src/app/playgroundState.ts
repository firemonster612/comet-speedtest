import { normalizeConfig, type RuntimeConfig } from "@comet-speedtest/config";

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
      latency: config.targets.latency ?? config.targets.download,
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
        latency: profile.targets.latency ?? profile.targets.download,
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
