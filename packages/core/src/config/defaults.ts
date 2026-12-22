import type { RuntimeConfig } from "./runtimeConfig";

export const minimumDefaultWorkers = 4;
export const maxWorkers = 32;
export const absolutePhaseLimitMs = 12_000;

export const automaticByteFloor = 1_000_000_000;
const automaticByteCeiling = 10_000_000_000;

export function defaultMaxBytes(): number {
  type NetworkNavigator = Navigator & {
    connection?: { saveData?: boolean; type?: string };
  };
  const connection = (globalThis.navigator as NetworkNavigator | undefined)?.connection;
  return connection?.saveData === true || connection?.type === "cellular"
    ? 250_000_000
    : automaticByteFloor;
}

export const defaultRuntimeConfig: RuntimeConfig = {
  brand: {
    name: "Comet",
    logoUrl: "",
    logoDarkUrl: "",
    homeUrl: "",
    faviconUrl: "",
    serverLabel: "",
  },
  theme: {
    colorScheme: "system",
    light: {
      primaryColor: "#5834df",
      accentColor: "#be2063",
      backgroundColor: "#f7f6ff",
      surfaceColor: "#ffffff",
      textColor: "#231b40",
      mutedTextColor: "#5e5776",
      borderColor: "#d9d5ea",
    },
    dark: {
      primaryColor: "#ad9aff",
      accentColor: "#ff83b7",
      backgroundColor: "#1b1633",
      surfaceColor: "#251f40",
      textColor: "#f7f5ff",
      mutedTextColor: "#beb7d7",
      borderColor: "#484161",
    },
    fontFamily:
      '"Comet Space Grotesk", "Avenir Next", "Helvetica Neue", ui-sans-serif, system-ui, sans-serif',
    radius: "6px",
  },
  content: {
    title: "Internet Speed Test",
    subtitle: "Check your download speed, upload speed and latency.",
    startLabel: "Go",
    stopLabel: "Stop",
    restartLabel: "Run again",
    downloadLabel: "Download",
    uploadLabel: "Upload",
    latencyLabel: "Latency",
    runningStatus: "Measuring your connection…",
    completeStatus: "Test complete.",
    restrictedNotice:
      "Some test ports were blocked on this network, so this test used fewer connections. Your line may be faster than shown.",
    longPathNote:
      "Long-latency connection: this test took longer to measure accurately.",
    speedDropNotice: "Speed dropped during the test; showing the sustained rate.",
    dataLimitNotice: "Stopped early to limit data use.",
    highSpeedNote: "Browser tests can underestimate speeds above 1 Gbit/s.",
    variedDownloadNote:
      "Download speed varied during the test, between {low} and {high}.",
    variedUploadNote: "Upload speed varied during the test, between {low} and {high}.",
    unmeasuredNote: "Couldn't measure on this connection.",
    lossLimitedNote: "Packet loss limited the upload speed on this connection.",
    checkingLabel: "Checking…",
  },
  targets: {
    download: "/speedtest/download/large.bin",
    upload: "/speedtest/upload",
    latency: "/speedtest/latency",
  },
  targetProfiles: [],
  targetSelection: null,
  test: {
    download: {
      transport: "auto",
      maxDurationMs: null,
      firstByteTimeoutMs: 3000,
      autoMaxBytes: automaticByteCeiling,
    },
    upload: {
      transport: "auto",
      allowFallback: true,
      fallbackTransport: "xhr-chunked",
      fallbackChunkSizeBytes: 16 * 1024 * 1024,
      streamChunkSizeBytes: 256 * 1024,
      maxDurationMs: null,
      firstByteTimeoutMs: 3000,
      autoMaxBytes: automaticByteCeiling,
    },
    sampling: {
      intervalMs: 500,
      warmupMs: 3000,
      minMeasuredMs: 500,
      stableBins: 3,
      tolerance: 0.007,
      capMs: 8000,
    },
    latency: {
      idleRequests: 5,
      loadedIntervalMs: 400,
      timeoutMs: 2500,
      method: "HEAD",
      enabled: true,
      reachabilityCheck: true,
    },
    selection: {
      phases: ["idle-latency", "download", "upload"],
      loadedLatency: {
        download: true,
        upload: true,
      },
    },
  },
  result: {
    submitUrl: null,
    includeRawSamples: false,
  },
};
