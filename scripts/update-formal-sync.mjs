import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const formalTest = "packages/core/src/__tests__/formal.properties.test.ts";
const coveredPaths = [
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

function sha256(filePath) {
  return createHash("sha256").update(readFileSync(filePath)).digest("hex");
}

const payload = {
  hashAlgorithm: "sha256",
  formalTest,
  coveredFiles: Object.fromEntries(
    coveredPaths.map((rel) => [rel, sha256(resolve(root, rel))]),
  ),
};

writeFileSync(
  resolve(root, "scripts/formal-sync.json"),
  `${JSON.stringify(payload, null, 2)}\n`,
);
console.log(
  `Synced scripts/formal-sync.json (${coveredPaths.length} covered files, sha256).`,
);
