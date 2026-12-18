import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

export const FORMAL_SYNC_PATH = "scripts/formal-sync.json";
export const FORMAL_TEST_PATH = "packages/core/src/__tests__/formal.properties.test.ts";

export const COVERED_PATHS = [
  "packages/core/src/sampling/percentile.ts",
  "packages/core/src/sampling/sampleCollector.ts",
  "packages/core/src/sampling/steadyState.ts",
  "packages/core/src/sampling/windows.ts",
  "packages/core/src/sampling/measurementRun.ts",
  "packages/core/src/latency/latencyProbe.ts",
  "packages/core/src/results/bufferbloat.ts",
  "packages/core/src/engine/SpeedTestEngine.ts",
  "packages/core/src/engine/phases.ts",
];

/** Compute a line-ending-normalized SHA-256 content hash so CRLF checkouts match LF. */
export function hashFileSha256(filePath) {
  const normalized = readFileSync(filePath, "utf8").replaceAll("\r\n", "\n");
  return createHash("sha256").update(normalized, "utf8").digest("hex");
}
