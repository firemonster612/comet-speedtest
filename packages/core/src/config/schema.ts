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
    allowed: ["auto", "fetch-stream", "fetch-blob", "xhr-chunked"],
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
