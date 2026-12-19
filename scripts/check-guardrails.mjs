import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  COVERED_PATHS,
  FORMAL_SYNC_PATH,
  FORMAL_TEST_PATH,
  hashFileSha256,
} from "./formal-sync-config.mjs";
import { latestRelease, publishedPackages, VERSION } from "./release.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const baselines = JSON.parse(
  readFileSync(resolve(root, "scripts/guardrail-baselines.json"), "utf8"),
);

const MAX_FILE_LINES = 400;
const SOURCE_ROOTS = ["apps", "packages", "scripts"];
const IGNORED_DIRS = new Set([
  "dist",
  "dist-templates",
  "dist-app",
  "node_modules",
  "__tests__",
  "test",
]);
const SOURCE_EXTS = new Set([".ts", ".tsx", ".js", ".mjs"]);

const violations = [];

const files = SOURCE_ROOTS.flatMap((dir) => collectFiles(resolve(root, dir)));

checkFileSizes(files);
checkSuppressions(files);
checkRawTimers(files);
checkRawEffects(files);
checkLayerImports(files);
checkFormalSync();
checkReleaseVersion();

if (violations.length > 0) {
  console.error(`Guardrail check failed (${violations.length} violation(s)):`);
  for (const violation of violations) {
    console.error(`  - ${violation}`);
  }
  process.exit(1);
}

console.log(`Guardrail check passed across ${files.length} product files.`);

function collectFiles(dir) {
  if (!existsSync(dir)) {
    return [];
  }
  const results = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (IGNORED_DIRS.has(entry.name)) {
        continue;
      }
      results.push(...collectFiles(resolve(dir, entry.name)));
      continue;
    }
    const ext = entry.name.slice(entry.name.lastIndexOf("."));
    if (!SOURCE_EXTS.has(ext)) {
      continue;
    }
    if (
      entry.name.includes(".test.") ||
      entry.name.includes(".spec.") ||
      entry.name.endsWith(".d.ts") ||
      entry.name.endsWith("vite.config.ts") ||
      entry.name.endsWith("vitest.config.ts")
    ) {
      continue;
    }
    const full = resolve(dir, entry.name);
    results.push({
      rel: relative(root, full).replaceAll("\\", "/"),
      content: readFileSync(full, "utf8"),
    });
  }
  return results;
}

function checkFileSizes(sourceFiles) {
  const baseline = baselines.maxLines ?? {};
  const seen = new Set();
  for (const { rel, content } of sourceFiles) {
    const lines = content.split("\n").length;
    const limit = baseline[rel] ?? MAX_FILE_LINES;
    if (rel in baseline) {
      seen.add(rel);
      if (lines <= MAX_FILE_LINES) {
        violations.push(
          `${rel}: now ${lines} lines (<= ${MAX_FILE_LINES}); remove it from scripts/guardrail-baselines.json maxLines.`,
        );
      } else if (lines < baseline[rel]) {
        violations.push(
          `${rel}: shrank to ${lines} lines (baseline ${baseline[rel]}); tighten scripts/guardrail-baselines.json maxLines.`,
        );
      }
    }
    if (lines > limit) {
      violations.push(
        `${rel}: ${lines} lines exceeds max ${limit}. Split by responsibility to keep product modules under ${MAX_FILE_LINES} lines.`,
      );
    }
  }
  for (const rel of Object.keys(baseline)) {
    if (!seen.has(rel)) {
      violations.push(
        `${rel}: stale entry in scripts/guardrail-baselines.json maxLines; delete it.`,
      );
    }
  }
}

function checkSuppressions(sourceFiles) {
  const pattern =
    /(?:\b(?:oxlint-disable|eslint-disable)\b|@ts-(?:ignore|expect-error|nocheck)\b)/;
  for (const { rel, content } of sourceFiles) {
    if (rel === "scripts/check-guardrails.mjs") {
      continue;
    }
    const lines = content.split("\n");
    for (let index = 0; index < lines.length; index += 1) {
      if (pattern.test(lines[index])) {
        violations.push(
          `${rel}:${index + 1}: bare lint/type suppression is banned in product code. Fix the type or narrow at the boundary instead.`,
        );
      }
    }
  }
}

function checkRawTimers(sourceFiles) {
  const allowed = new Set([
    "packages/core/src/shared/abortSignals.ts",
    "packages/core/src/workers/workerPool.ts",
    "packages/core/src/engine/syntheticAdapter.ts",
  ]);
  const baseline = baselines.rawTimers ?? {};
  const seen = new Set();
  const pattern = /\b(?:setTimeout|setInterval)\s*\(/g;

  for (const { rel, content } of sourceFiles) {
    if (rel.startsWith("scripts/") || allowed.has(rel)) {
      continue;
    }
    const count = [...content.matchAll(pattern)].length;
    if (rel in baseline) {
      seen.add(rel);
      if (count < baseline[rel]) {
        violations.push(
          `${rel}: raw timer count dropped to ${count} (baseline ${baseline[rel]}); tighten scripts/guardrail-baselines.json rawTimers.`,
        );
      }
    }
    const limit = baseline[rel] ?? 0;
    if (count > limit) {
      const replacement = rel.startsWith("packages/core/")
        ? "Use abortableDelay or composeAbortSignal from packages/core/src/shared/abortSignals.ts."
        : "Use an abortable timer helper or Web Animations/CSS transitions instead of raw setTimeout/setInterval.";
      violations.push(
        `${rel}: found ${count} raw timer call(s) (limit ${limit}). ${replacement}`,
      );
    }
  }
  for (const rel of Object.keys(baseline)) {
    if (!seen.has(rel)) {
      violations.push(
        `${rel}: stale entry in scripts/guardrail-baselines.json rawTimers; delete it.`,
      );
    }
  }
}

function checkRawEffects(sourceFiles) {
  const baseline = baselines.effects ?? {};
  const seen = new Set();
  const pattern = /\buse(?:Layout)?Effect\s*\(/g;

  for (const { rel, content } of sourceFiles) {
    if (
      !rel.startsWith("apps/") &&
      !rel.startsWith("packages/widget/src/") &&
      !rel.startsWith("packages/core/src/react")
    ) {
      continue;
    }
    const count = [...content.matchAll(pattern)].length;
    if (rel in baseline) {
      seen.add(rel);
      if (count < baseline[rel]) {
        violations.push(
          `${rel}: effect count dropped to ${count} (baseline ${baseline[rel]}); tighten scripts/guardrail-baselines.json effects.`,
        );
      }
    }
    const limit = baseline[rel] ?? 0;
    if (count > limit) {
      violations.push(
        `${rel}: found ${count} raw useEffect/useLayoutEffect call(s) (limit ${limit}). Derive state during render, run side effects in event handlers, or subscribe via useSyncExternalStore.`,
      );
    }
  }
  for (const rel of Object.keys(baseline)) {
    if (!seen.has(rel)) {
      violations.push(
        `${rel}: stale entry in scripts/guardrail-baselines.json effects; delete it.`,
      );
    }
  }
}

function checkLayerImports(sourceFiles) {
  const importPattern = /(?:from\s+|import\s*\(\s*)["']([^"']+)["']/g;

  for (const { rel, content } of sourceFiles) {
    if (rel.startsWith("scripts/")) {
      continue;
    }
    for (const match of content.matchAll(importPattern)) {
      const specifier = match[1];
      if (
        rel.startsWith("packages/config/src/") &&
        (specifier.startsWith("@comet-speedtest/core") ||
          specifier.startsWith("@comet-speedtest/widget") ||
          specifier.includes("/apps/"))
      ) {
        violations.push(
          `${rel}: packages/config cannot import "${specifier}". Config is the lowest layer.`,
        );
      }
      if (
        rel.startsWith("packages/core/src/") &&
        (specifier.startsWith("@comet-speedtest/widget") ||
          specifier.includes("/apps/"))
      ) {
        violations.push(
          `${rel}: packages/core cannot import "${specifier}". Core must stay UI-agnostic.`,
        );
      }
      if (
        rel.startsWith("apps/production/src/") &&
        (specifier === "@comet-speedtest/core/testing" ||
          specifier.includes("/playground/"))
      ) {
        violations.push(
          `${rel}: apps/production cannot import "${specifier}". Use production package exports only.`,
        );
      }
      if (
        specifier.startsWith("@comet-speedtest/widget/src/") &&
        !rel.startsWith("apps/playground/src/")
      ) {
        violations.push(
          `${rel}: only the workspace playground may import widget internals ("${specifier}"). Use the exports of "@comet-speedtest/widget".`,
        );
      }
      if (
        (rel.startsWith("apps/") || rel.startsWith("packages/widget/src/")) &&
        /packages\/(?:core|config|widget)\/src\//.test(specifier)
      ) {
        violations.push(
          `${rel}: do not import "${specifier}" by path; import the "@comet-speedtest/*" package.`,
        );
      }
      if (
        rel.startsWith("packages/core/src/") &&
        !rel.startsWith("packages/core/src/react") &&
        specifier === "react"
      ) {
        violations.push(
          `${rel}: only packages/core/src/react* may import "react". Core engine must stay framework-agnostic.`,
        );
      }
      if (
        rel === "packages/core/src/index.ts" &&
        (specifier.includes("syntheticAdapter") ||
          specifier.includes("./testing") ||
          specifier.includes("./diagnostics") ||
          specifier.includes("./react"))
      ) {
        violations.push(
          `${rel}: root @comet-speedtest/core must not re-export "${specifier}" (ADR 0001). Export it on /diagnostics, /react, or /testing instead.`,
        );
      }
    }
  }
}

function checkFormalSync() {
  const syncPath = resolve(root, FORMAL_SYNC_PATH);
  if (!existsSync(syncPath)) {
    violations.push(
      `Missing ${FORMAL_SYNC_PATH}. Run "node scripts/update-formal-sync.mjs" after verifying ${FORMAL_TEST_PATH}.`,
    );
    return;
  }
  const sync = JSON.parse(readFileSync(syncPath, "utf8"));
  const formalTestPath = resolve(root, sync.formalTest ?? "");
  if (sync.formalTest !== FORMAL_TEST_PATH || !existsSync(formalTestPath)) {
    violations.push(`Formal check file missing or mismatched: ${sync.formalTest}`);
    return;
  }
  const covered = sync.coveredFiles ?? {};
  const expectedPaths = new Set(COVERED_PATHS);
  for (const rel of COVERED_PATHS) {
    if (!(rel in covered)) {
      violations.push(
        `${rel}: missing from ${FORMAL_SYNC_PATH}. Run "node scripts/update-formal-sync.mjs" after verifying ${FORMAL_TEST_PATH}.`,
      );
    }
  }
  for (const [rel, expectedHash] of Object.entries(covered)) {
    if (!expectedPaths.has(rel)) {
      violations.push(
        `${rel}: stale entry in ${FORMAL_SYNC_PATH} (not in COVERED_PATHS). Run "node scripts/update-formal-sync.mjs".`,
      );
      continue;
    }
    const full = resolve(root, rel);
    if (!existsSync(full)) {
      violations.push(
        `${rel}: covered file listed in ${FORMAL_SYNC_PATH} does not exist. Update ${sync.formalTest} and run "node scripts/update-formal-sync.mjs".`,
      );
      continue;
    }
    if (hashFileSha256(full) !== expectedHash) {
      violations.push(
        `${rel}: covered by formal verification (${sync.formalTest}) and changed since last sync. Review/update the formal invariants and run "node scripts/update-formal-sync.mjs".`,
      );
    }
  }
}

// Every published package ships at one version, and CHANGELOG.md's newest
// release heading names it and has notes. scripts/release.mjs set-version keeps
// the versions in step.
function checkReleaseVersion() {
  const packages = publishedPackages();
  const versions = new Set(packages.map(({ manifest }) => manifest.version));
  if (versions.size !== 1) {
    violations.push(
      `Published packages must share one version: ${packages.map(({ path, manifest }) => `${path}=${manifest.version}`).join(", ")}. Run "node scripts/release.mjs set-version <x.y.z>".`,
    );
    return;
  }
  const [version] = versions;
  if (!VERSION.test(version)) {
    violations.push(
      `Published packages are at ${version}; releases use plain x.y.z versions. Run "node scripts/release.mjs set-version <x.y.z>".`,
    );
    return;
  }
  const release = latestRelease();
  if (release?.version !== version) {
    violations.push(
      `CHANGELOG.md's newest release is ${release?.version ?? "missing"} but the published packages are at ${version}. Rename "## Unreleased" to "## ${version} - YYYY-MM-DD" (or add that section).`,
    );
  } else if (!release.notes) {
    violations.push(`CHANGELOG.md's "## ${version}" section is empty.`);
  }
}
