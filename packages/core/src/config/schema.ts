import {
  absolutePhaseLimitMs,
  defaultMaxBytes,
  defaultRuntimeConfig,
  minimumDefaultWorkers,
  maxWorkers,
} from "./defaults";

/**
 * Single source of truth for the tunable `test` section fields.
 *
 * Each field's range, editor label, and parent section live here once. Validation
 * (validateRuntimeConfig), normalization (normalize), and the playground editor
 * panels all derive from this table instead of re-declaring the same ranges and
 * key lists. Default *values* remain in `defaults.ts` and are read back through
 * {@link testFieldDefault}, so there is exactly one literal source for each.
 */
export type TestSection = "download" | "upload" | "sampling" | "latency";

type RuntimeFieldKind =
  | "string"
  | "nullableString"
  | "nullableUrl"
  | "linkUrl"
  | "boolean"
  | "object";

export type RuntimeObjectSection = "brand" | "content" | "result";

export interface RuntimeFieldSpec {
  section: RuntimeObjectSection;
  key: string;
  label: string;
  kind: RuntimeFieldKind;
}

type TestFieldKind = "integer" | "number" | "nullableInteger" | "boolean" | "enum";

export interface TestFieldSpec {
  section: TestSection;
  key: string;
  label: string;
  kind: TestFieldKind;
  min?: number;
  max?: number;
  allowed?: readonly string[];
  step?: number;
}

const MAX_DURATION_MS = 30 * 60 * 1000;

export const runtimeFieldSchema: readonly RuntimeFieldSpec[] = [
  { section: "brand", key: "name", label: "Brand name", kind: "string" },
  { section: "brand", key: "logoUrl", label: "Logo URL", kind: "string" },
  { section: "brand", key: "logoDarkUrl", label: "Dark logo URL", kind: "string" },
  { section: "brand", key: "homeUrl", label: "Home URL", kind: "linkUrl" },
  { section: "brand", key: "faviconUrl", label: "Favicon URL", kind: "string" },
  {
    section: "brand",
    key: "serverLabel",
    label: "Server label",
    kind: "string",
  },
  { section: "content", key: "title", label: "Title", kind: "string" },
  { section: "content", key: "subtitle", label: "Subtitle", kind: "string" },
  { section: "content", key: "startLabel", label: "Start label", kind: "string" },
  { section: "content", key: "stopLabel", label: "Stop label", kind: "string" },
  {
    section: "content",
    key: "restartLabel",
    label: "Restart label",
    kind: "string",
  },
  {
    section: "content",
    key: "downloadLabel",
    label: "Download label",
    kind: "string",
  },
  { section: "content", key: "uploadLabel", label: "Upload label", kind: "string" },
  {
    section: "content",
    key: "latencyLabel",
    label: "Latency label",
    kind: "string",
  },
  {
    section: "content",
    key: "runningStatus",
    label: "Running status",
    kind: "string",
  },
  {
    section: "content",
    key: "completeStatus",
    label: "Complete status",
    kind: "string",
  },
  {
    section: "content",
    key: "restrictedNotice",
    label: "Blocked ports notice",
    kind: "string",
  },
  {
    section: "content",
    key: "highSpeedNote",
    label: "High-speed note",
    kind: "string",
  },
  {
    section: "content",
    key: "longPathNote",
    label: "Long latency note",
    kind: "string",
  },
  {
    section: "content",
    key: "lossLimitedNote",
    label: "Packet loss note",
    kind: "string",
  },
  {
    section: "content",
    key: "speedDropNotice",
    label: "Speed drop notice",
    kind: "string",
  },
  {
    section: "content",
    key: "dataLimitNotice",
    label: "Data limit notice",
    kind: "string",
  },
  {
    section: "result",
    key: "submitUrl",
    label: "Submit URL",
    kind: "nullableUrl",
  },
  {
    section: "result",
    key: "includeRawSamples",
    label: "Include raw samples",
    kind: "boolean",
  },
];

/** Color fields shared by `theme.light`, `theme.dark`, and the legacy flat `theme` palette. */
export const themePaletteKeys = [
  "primaryColor",
  "accentColor",
  "backgroundColor",
  "surfaceColor",
  "textColor",
  "mutedTextColor",
  "borderColor",
] as const;

export const themeStyleKeys = ["fontFamily", "radius"] as const;

export const testFieldSchema: readonly TestFieldSpec[] = [
  ...(["download", "upload"] as const).map(
    (section): TestFieldSpec => ({
      section,
      key: "autoMaxBytes",
      label: `Automatic ${section} limit (bytes)`,
      kind: "integer",
      min: 1,
      max: Number.MAX_SAFE_INTEGER,
    }),
  ),
  // Download throughput
  {
    section: "download",
    key: "workers",
    label: "Download workers",
    kind: "integer",
    min: 1,
    max: maxWorkers,
  },
  {
    section: "download",
    key: "transport",
    label: "Download transport",
    kind: "enum",
    allowed: ["auto", "fetch-stream"],
  },
  {
    section: "download",
    key: "maxBytes",
    label: "Download max bytes",
    kind: "nullableInteger",
    min: 1,
    max: Number.MAX_SAFE_INTEGER,
  },
  {
    section: "download",
    key: "maxDurationMs",
    label: "Download max duration ms",
    kind: "nullableInteger",
    min: 0,
    max: MAX_DURATION_MS,
  },
  {
    section: "download",
    key: "firstByteTimeoutMs",
    label: "Download first-byte timeout ms",
    kind: "integer",
    min: 0,
    max: 60_000,
  },

  // Upload throughput
  {
    section: "upload",
    key: "workers",
    label: "Upload workers",
    kind: "integer",
    min: 1,
    max: maxWorkers,
  },
  {
    section: "upload",
    key: "transport",
    label: "Upload transport",
    kind: "enum",
    allowed: ["auto", "fetch-stream", "xhr-chunked"],
  },
  {
    section: "upload",
    key: "allowFallback",
    label: "Allow upload fallback",
    kind: "boolean",
  },
  {
    section: "upload",
    key: "fallbackTransport",
    label: "Fallback transport",
    kind: "enum",
    allowed: ["xhr-chunked"],
  },
  {
    section: "upload",
    key: "fallbackChunkSizeBytes",
    label: "Fallback chunk bytes",
    kind: "integer",
    min: 1024,
    max: 256 * 1024 * 1024,
  },
  {
    section: "upload",
    key: "streamChunkSizeBytes",
    label: "Fetch stream chunk bytes",
    kind: "integer",
    min: 1024,
    max: 16 * 1024 * 1024,
  },
  {
    section: "upload",
    key: "maxBytes",
    label: "Upload max bytes",
    kind: "nullableInteger",
    min: 1,
    max: Number.MAX_SAFE_INTEGER,
  },
  {
    section: "upload",
    key: "maxDurationMs",
    label: "Upload max duration ms",
    kind: "nullableInteger",
    min: 0,
    max: MAX_DURATION_MS,
  },
  {
    section: "upload",
    key: "firstByteTimeoutMs",
    label: "Upload first-byte timeout ms",
    kind: "integer",
    min: 0,
    max: 60_000,
  },

  // Sampling
  {
    section: "sampling",
    key: "intervalMs",
    label: "Sample interval ms",
    kind: "integer",
    min: 100,
    max: 10000,
  },
  {
    section: "sampling",
    key: "warmupMs",
    label: "Warmup ms",
    kind: "integer",
    min: 0,
    max: 60000,
  },
  {
    section: "sampling",
    key: "minMeasuredMs",
    label: "Minimum measurement ms",
    kind: "integer",
    min: 0,
    max: 60000,
  },
  {
    section: "sampling",
    key: "stableBins",
    label: "Recent estimates",
    kind: "integer",
    min: 3,
    max: 60,
  },
  {
    section: "sampling",
    key: "tolerance",
    label: "Stability tolerance",
    kind: "number",
    step: 0.001,
    min: 0,
    max: 1,
  },
  {
    section: "sampling",
    key: "capMs",
    label: "Phase cap ms",
    kind: "integer",
    min: 100,
    max: absolutePhaseLimitMs,
  },
  // Latency
  { section: "latency", key: "enabled", label: "Enabled", kind: "boolean" },
  {
    section: "latency",
    key: "reachabilityCheck",
    label: "Reachability check",
    kind: "boolean",
  },
  {
    section: "latency",
    key: "idleRequests",
    label: "Idle request count",
    kind: "integer",
    min: 0,
    max: 100,
  },
  {
    section: "latency",
    key: "loadedIntervalMs",
    label: "Loaded interval ms",
    kind: "integer",
    min: 100,
    max: 60_000,
  },
  {
    section: "latency",
    key: "timeoutMs",
    label: "Timeout ms",
    kind: "integer",
    min: 100,
    max: 60_000,
  },
  {
    section: "latency",
    key: "method",
    label: "Method",
    kind: "enum",
    allowed: ["HEAD", "GET"],
  },
];

export function runtimeSectionFields(
  section: RuntimeObjectSection,
): RuntimeFieldSpec[] {
  return runtimeFieldSchema.filter((field) => field.section === section);
}

export function runtimeSectionKeys(section: RuntimeObjectSection): string[] {
  return runtimeSectionFields(section).map((field) => field.key);
}

export function testSectionFields(section: TestSection): TestFieldSpec[] {
  return testFieldSchema.filter((field) => field.section === section);
}

export function testSectionKeys(section: TestSection): string[] {
  return testSectionFields(section).map((field) => field.key);
}

/** The default value for a field, read from the single literal in `defaults.ts`. */
export function testFieldDefault(
  spec: TestFieldSpec,
): number | string | boolean | null {
  if (spec.key === "maxBytes") return defaultMaxBytes();
  if (spec.key === "workers") return minimumDefaultWorkers;
  const section = defaultRuntimeConfig.test?.[spec.section] as
    | Record<string, number | string | boolean | null>
    | undefined;
  return section?.[spec.key] ?? null;
}
