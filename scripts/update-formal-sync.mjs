import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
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

const syncCommit = execFileSync("git", ["rev-parse", "HEAD"], {
  cwd: root,
  encoding: "utf8",
}).trim();

const coveredFiles = Object.fromEntries(
  coveredPaths.map((rel) => [
    rel,
    execFileSync("git", ["hash-object", resolve(root, rel)], {
      cwd: root,
      encoding: "utf8",
    }).trim(),
  ]),
);

const payload = {
  syncCommit,
  formalTest,
  coveredFiles,
};

writeFileSync(
  resolve(root, "scripts/formal-sync.json"),
  `${JSON.stringify(payload, null, 2)}\n`,
);
console.log(
  `Synced scripts/formal-sync.json at ${syncCommit.slice(0, 7)} (${coveredPaths.length} covered files).`,
);
