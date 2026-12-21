export type TransportPreference = "auto" | "fetch-stream" | "xhr-chunked";
export type DownloadTransportPreference = "auto" | "fetch-stream";
export type UploadTransportPreference = TransportPreference;
export type LatencyMethod = "HEAD" | "GET";
export type ColorScheme = "light" | "dark" | "system";
export type SpeedTestRunPhase = "idle-latency" | "download" | "upload";
export type ThroughputRunPhase = "download" | "upload";

export interface RuntimeBrand {
  name?: string;
  logoUrl?: string;
  /** Logo shown in the dark color scheme. Empty uses `logoUrl`. */
  logoDarkUrl?: string;
  /** Where the logo links, such as the provider's homepage. Must be http(s). */
  homeUrl?: string;
  faviconUrl?: string;
  serverLabel?: string;
}

export interface RuntimeThemePalette {
  primaryColor?: string;
  accentColor?: string;
  backgroundColor?: string;
  surfaceColor?: string;
  textColor?: string;
  mutedTextColor?: string;
  borderColor?: string;
}

export interface RuntimeTheme {
  colorScheme?: ColorScheme;
  light?: RuntimeThemePalette;
  dark?: RuntimeThemePalette;
  /** @deprecated Use `theme.light.primaryColor` instead. */
  primaryColor?: string;
  /** @deprecated Use `theme.light.accentColor` instead. */
  accentColor?: string;
  /** @deprecated Use `theme.light.backgroundColor` instead. */
  backgroundColor?: string;
  /** @deprecated Use `theme.light.surfaceColor` instead. */
  surfaceColor?: string;
  /** @deprecated Use `theme.light.textColor` instead. */
  textColor?: string;
  /** @deprecated Use `theme.light.mutedTextColor` instead. */
  mutedTextColor?: string;
  /** @deprecated Use `theme.light.borderColor` instead. */
  borderColor?: string;
  fontFamily?: string;
  radius?: string;
}

export interface RuntimeContent {
  title?: string;
  subtitle?: string;
  startLabel?: string;
  stopLabel?: string;
  restartLabel?: string;
  downloadLabel?: string;
  uploadLabel?: string;
  latencyLabel?: string;
  runningStatus?: string;
  completeStatus?: string;
  restrictedNotice?: string;
  speedDropNotice?: string;
  dataLimitNotice?: string;
  highSpeedNote?: string;
  longPathNote?: string;
  lossLimitedNote?: string;
  checkingLabel?: string;
  variedDownloadNote?: string;
  variedUploadNote?: string;
  unmeasuredNote?: string;
}

export interface RuntimeTargets {
  downloadReceipts?: string;
  uploadReceipts?: string;
  /** Workers cycle through an ordered, nonempty list of URLs. */
  download: string | string[];
  upload: string | string[];
  latency?: string;
}

export interface NormalizedTargets {
  downloadReceipts?: string;
  uploadReceipts?: string;
  download: string[];
  upload: string[];
  latency: string;
}

export interface RuntimeTargetProfile {
  id: string;
  label?: string;
  metadata?: Record<string, unknown>;
  targets: RuntimeTargets;
}

export type RuntimeTargetSelectionStrategy = "lowest-latency" | "forced";

export interface RuntimeTargetSelectionConfig {
  strategy?: RuntimeTargetSelectionStrategy;
  targetId?: string;
}

export interface RuntimeDownloadThroughputConfig {
  workers?: number;
  transport?: DownloadTransportPreference;
  maxDurationMs?: number | null;
  /** Stop after this many reported bytes. null disables the data limit. */
  maxBytes?: number | null;
  /** Ceiling on the automatic data limit, ignored when maxBytes is set. */
  autoMaxBytes?: number;
  /** Minimum first-byte deadline in ms. Extended to 20 idle RTTs. Zero disables it. */
  firstByteTimeoutMs?: number;
}

export interface RuntimeUploadThroughputConfig {
  workers?: number;
  transport?: UploadTransportPreference;
  allowFallback?: boolean;
  fallbackTransport?: "xhr-chunked";
  fallbackChunkSizeBytes?: number;
  streamChunkSizeBytes?: number;
  maxDurationMs?: number | null;
  /** Stop after this many reported bytes. null disables the data limit. */
  maxBytes?: number | null;
  /** Ceiling on the automatic data limit, ignored when maxBytes is set. */
  autoMaxBytes?: number;
  /** Minimum first-byte deadline in ms. Extended to 20 idle RTTs. Zero disables it. */
  firstByteTimeoutMs?: number;
}

export interface RuntimeSamplingConfig {
  intervalMs?: number;
  warmupMs?: number;
  minMeasuredMs?: number;
  stableBins?: number;
  tolerance?: number;
  capMs?: number;
}

export interface RuntimeLatencyConfig {
  idleRequests?: number;
  loadedIntervalMs?: number;
  timeoutMs?: number;
  method?: LatencyMethod;
  enabled?: boolean;
  /**
   * Probe data origins after idle latency and skip unreachable ones.
   * Independent of `enabled`, which only governs the latency measurement phase.
   */
  reachabilityCheck?: boolean;
}

export interface RuntimeTestSelectionConfig {
  phases?: SpeedTestRunPhase[];
  loadedLatency?: boolean | Partial<Record<ThroughputRunPhase, boolean>>;
}

export interface RuntimeTestConfig {
  download?: RuntimeDownloadThroughputConfig;
  upload?: RuntimeUploadThroughputConfig;
  sampling?: RuntimeSamplingConfig;
  latency?: RuntimeLatencyConfig;
  selection?: RuntimeTestSelectionConfig;
}

export interface RuntimeResultConfig {
  submitUrl?: string | null;
  includeRawSamples?: boolean;
}

export interface RuntimeConfig {
  $schema?: string;
  brand?: RuntimeBrand;
  theme?: RuntimeTheme;
  content?: RuntimeContent;
  targets: RuntimeTargets;
  targetProfiles?: RuntimeTargetProfile[];
  targetSelection?: RuntimeTargetSelectionConfig | null;
  test?: RuntimeTestConfig;
  result?: RuntimeResultConfig;
}

export interface NormalizedTargetProfile {
  id: string;
  label?: string;
  metadata?: Record<string, unknown>;
  targets: NormalizedTargets;
}

export interface NormalizedTargetSelectionConfig {
  strategy: RuntimeTargetSelectionStrategy;
  targetId?: string;
}

export interface NormalizedDownloadThroughputConfig {
  /** Omitted until the run knows how many origins are reachable. */
  workers?: number;
  transport: DownloadTransportPreference;
  maxDurationMs: number | null;
  /** Omitted until the run checks for cellular or Save-Data. */
  maxBytes?: number | null;
  autoMaxBytes: number;
  firstByteTimeoutMs: number;
}

export interface NormalizedUploadThroughputConfig {
  /** Omitted until the run knows how many origins are reachable. */
  workers?: number;
  transport: UploadTransportPreference;
  allowFallback: boolean;
  fallbackTransport: "xhr-chunked";
  fallbackChunkSizeBytes: number;
  streamChunkSizeBytes: number;
  maxDurationMs: number | null;
  /** Omitted until the run checks for cellular or Save-Data. */
  maxBytes?: number | null;
  autoMaxBytes: number;
  firstByteTimeoutMs: number;
}

export interface NormalizedSamplingConfig {
  intervalMs: number;
  warmupMs: number;
  minMeasuredMs: number;
  stableBins: number;
  tolerance: number;
  capMs: number;
}

export interface NormalizedLatencyConfig {
  idleRequests: number;
  loadedIntervalMs: number;
  timeoutMs: number;
  method: LatencyMethod;
  enabled: boolean;
  reachabilityCheck: boolean;
}

export interface NormalizedTestSelectionConfig {
  phases: SpeedTestRunPhase[];
  loadedLatency: Record<ThroughputRunPhase, boolean>;
}

export interface NormalizedRuntimeTheme {
  colorScheme: ColorScheme;
  light: Required<RuntimeThemePalette>;
  dark: Required<RuntimeThemePalette>;
  fontFamily: string;
  radius: string;
}

export interface NormalizedSpeedTestConfig {
  brand: Required<RuntimeBrand>;
  theme: NormalizedRuntimeTheme;
  content: Required<RuntimeContent>;
  targets: NormalizedTargets;
  targetProfiles: NormalizedTargetProfile[];
  targetSelection: NormalizedTargetSelectionConfig | null;
  test: {
    download: NormalizedDownloadThroughputConfig;
    upload: NormalizedUploadThroughputConfig;
    sampling: NormalizedSamplingConfig;
    latency: NormalizedLatencyConfig;
    selection: NormalizedTestSelectionConfig;
  };
  result: Required<RuntimeResultConfig>;
  diagnostics: {
    source: string;
    configHash: string;
    unknownFields: string[];
    normalizedAt: string;
  };
}

export interface ValidationIssue {
  path: string;
  message: string;
  severity: "error" | "warning";
}

export interface ValidationResult {
  ok: boolean;
  issues: ValidationIssue[];
  unknownFields: string[];
}
