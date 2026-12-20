import { configInvalidError } from "./configErrors";
import { defaultRuntimeConfig } from "./defaults";
import type {
  NormalizedTargetProfile,
  NormalizedTargets,
  NormalizedTargetSelectionConfig,
  NormalizedTestSelectionConfig,
  NormalizedRuntimeTheme,
  NormalizedSpeedTestConfig,
  RuntimeConfig,
  RuntimeTheme,
  RuntimeThemePalette,
  RuntimeTargetSelectionConfig,
  RuntimeTargets,
} from "./runtimeConfig";
import { runtimeSectionKeys, themePaletteKeys } from "./runtimeSchema";
import { testSectionKeys } from "./schema";
import { normalizeTestSelection } from "./selection";
import { defaultBaseUrl, targetUrls } from "./urls";
import { validateConfig } from "./validateRuntimeConfig";

/** Every config `normalizeConfig` returned. Copies of one, even frozen, are not. */
const normalizedConfigs = new WeakSet<object>();

/**
 * True only for a config `normalizeConfig` (or `normalizeConfigWithTargets`)
 * returned. An edited copy carries the original's `diagnostics` but isn't one,
 * so callers normalize it again instead of trusting its `configHash`.
 */
export function isNormalizedConfig(value: unknown): value is NormalizedSpeedTestConfig {
  return typeof value === "object" && value !== null && normalizedConfigs.has(value);
}

function deepFreeze<T>(value: T): T {
  if (typeof value !== "object" || value === null || Object.isFrozen(value)) {
    return value;
  }
  Object.freeze(value);
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record);
  for (let i = 0; i < keys.length; i += 1) {
    deepFreeze(record[keys[i] as string]);
  }
  return value;
}

function stableStringify(value: unknown): string {
  if (Array.isArray(value)) {
    let out = "[";
    for (let i = 0; i < value.length; i += 1) {
      if (i > 0) {
        out += ",";
      }
      out += stableStringify(value[i]);
    }
    return `${out}]`;
  }
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record).sort();
    let out = "{";
    for (let i = 0; i < keys.length; i += 1) {
      const key = keys[i] as string;
      if (i > 0) {
        out += ",";
      }
      out += `${JSON.stringify(key)}:${stableStringify(record[key])}`;
    }
    return `${out}}`;
  }
  return JSON.stringify(value);
}

function fnv1a(input: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < input.length; index += 1) {
    hash ^= input.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

// Only called after validateConfig has checked that the value resolves against this baseUrl.
function absoluteUrl(value: string, baseUrl: string): string {
  return new URL(value, baseUrl).toString();
}

function normalizeTargets(targets: RuntimeTargets, baseUrl: string): NormalizedTargets {
  const resolve = (target: string | string[]) =>
    targetUrls(target).map((url) => absoluteUrl(url, baseUrl));
  const download = resolve(targets.download);
  return {
    download,
    upload: resolve(targets.upload),
    ...(targets.downloadReceipts
      ? { downloadReceipts: absoluteUrl(targets.downloadReceipts, baseUrl) }
      : {}),
    ...(targets.uploadReceipts
      ? { uploadReceipts: absoluteUrl(targets.uploadReceipts, baseUrl) }
      : {}),
    latency: targets.latency ? absoluteUrl(targets.latency, baseUrl) : download[0]!,
  };
}

function normalizeTargetProfiles(
  config: RuntimeConfig,
  baseUrl: string,
): NormalizedTargetProfile[] {
  return (config.targetProfiles ?? []).map((profile) => ({
    id: profile.id,
    ...(profile.label ? { label: profile.label } : {}),
    // Copy so freezing the normalized config leaves the caller's object writable.
    ...(profile.metadata ? { metadata: structuredClone(profile.metadata) } : {}),
    targets: normalizeTargets(profile.targets, baseUrl),
  }));
}

function normalizeTargetSelection(
  selection: RuntimeTargetSelectionConfig | null | undefined,
): NormalizedTargetSelectionConfig | null {
  if (!selection) {
    return null;
  }
  return {
    strategy: selection.strategy ?? "lowest-latency",
    ...(selection.targetId ? { targetId: selection.targetId } : {}),
  };
}

function pickKnown(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return {};
  }
  const record = value as Record<string, unknown>;
  const picked: Record<string, unknown> = {};
  for (let i = 0; i < keys.length; i += 1) {
    const key = keys[i] as string;
    if (record[key] !== undefined) {
      picked[key] = record[key];
    }
  }
  return picked;
}

function pickThemePalette(value: unknown): Partial<RuntimeThemePalette> {
  return pickKnown(value, themePaletteKeys) as Partial<RuntimeThemePalette>;
}

function normalizeTheme(
  theme: RuntimeTheme | undefined,
  defaults: NormalizedRuntimeTheme,
): NormalizedRuntimeTheme {
  const legacyPalette = pickThemePalette(theme);
  const legacyDarkBrand: Partial<RuntimeThemePalette> = {};
  if (legacyPalette.primaryColor) {
    legacyDarkBrand.primaryColor = legacyPalette.primaryColor;
  }
  if (legacyPalette.accentColor) {
    legacyDarkBrand.accentColor = legacyPalette.accentColor;
  }

  return {
    colorScheme: theme?.colorScheme ?? defaults.colorScheme,
    light: {
      ...defaults.light,
      ...legacyPalette,
      ...pickThemePalette(theme?.light),
    },
    dark: {
      ...defaults.dark,
      ...legacyDarkBrand,
      ...pickThemePalette(theme?.dark),
    },
    fontFamily: theme?.fontFamily ?? defaults.fontFamily,
    radius: theme?.radius ?? defaults.radius,
  };
}

export function normalizeConfig(
  config: RuntimeConfig,
  options: { source?: string; baseUrl?: string; strict?: boolean } = {},
): NormalizedSpeedTestConfig {
  const baseUrl = options.baseUrl ?? defaultBaseUrl();
  const validation = validateConfig(config, { baseUrl });
  if (
    !validation.ok ||
    (options.strict === true && validation.unknownFields.length > 0)
  ) {
    throw configInvalidError(validation.issues, validation.unknownFields);
  }

  const defaults = defaultRuntimeConfig;
  const normalizedWithoutDiagnostics = {
    brand: {
      ...defaults.brand,
      ...pickKnown(config.brand, runtimeSectionKeys("brand")),
    },
    theme: normalizeTheme(config.theme, defaults.theme as NormalizedRuntimeTheme),
    content: {
      ...defaults.content,
      ...pickKnown(config.content, runtimeSectionKeys("content")),
    },
    targets: normalizeTargets(config.targets, baseUrl),
    targetProfiles: normalizeTargetProfiles(config, baseUrl),
    targetSelection: normalizeTargetSelection(config.targetSelection),
    test: {
      download: {
        ...defaults.test?.download,
        ...pickKnown(config.test?.download, testSectionKeys("download")),
      },
      upload: {
        ...defaults.test?.upload,
        ...pickKnown(config.test?.upload, testSectionKeys("upload")),
      },
      sampling: {
        ...defaults.test?.sampling,
        ...pickKnown(config.test?.sampling, testSectionKeys("sampling")),
      },
      latency: {
        ...defaults.test?.latency,
        ...pickKnown(config.test?.latency, testSectionKeys("latency")),
      },
      selection: normalizeTestSelection(
        pickKnown(config.test?.selection, ["phases", "loadedLatency"]),
        defaults.test?.selection as NormalizedTestSelectionConfig,
      ),
    },
    result: {
      ...defaults.result,
      ...pickKnown(config.result, runtimeSectionKeys("result")),
      submitUrl: config.result?.submitUrl
        ? absoluteUrl(config.result.submitUrl, baseUrl)
        : (config.result?.submitUrl ?? defaults.result?.submitUrl ?? null),
    },
  };

  const configHash = fnv1a(stableStringify(normalizedWithoutDiagnostics));
  const normalized = deepFreeze({
    ...normalizedWithoutDiagnostics,
    diagnostics: {
      source: options.source ?? "object",
      configHash,
      unknownFields: validation.unknownFields,
      normalizedAt: new Date().toISOString(),
    },
  } as NormalizedSpeedTestConfig);
  normalizedConfigs.add(normalized);
  return normalized;
}

export function normalizeConfigWithTargets(
  config: NormalizedSpeedTestConfig,
  targets: RuntimeTargets,
  options: { baseUrl?: string } = {},
): NormalizedSpeedTestConfig {
  return normalizeConfig(
    {
      brand: config.brand,
      theme: config.theme,
      content: config.content,
      targets,
      targetProfiles: config.targetProfiles,
      targetSelection: config.targetSelection,
      test: config.test,
      result: config.result,
    },
    {
      source: config.diagnostics.source,
      ...options,
    },
  );
}
