// Trace recording and conversion for trace validation (scripts/formal.mjs).
//
// A recorder is a vitest file in packages/core that stores each scenario's
// trace in `task.meta.trace`: a header with the spec constants, then the
// observations. This module runs it, saves each trace as NDJSON, and turns it
// into the TLA+ module and config the check's trace spec reads.
import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

export const CORE = "packages/core";

/** Run a command to completion; resolves with its exit code and combined output. */
export function run(cmd, args, cwd) {
  return new Promise((done) => {
    const child = spawn(cmd, args, { cwd, stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    child.stdout.on("data", (chunk) => (output += chunk));
    child.stderr.on("data", (chunk) => (output += chunk));
    child.on("error", (error) => done({ code: -1, output: String(error) }));
    child.on("close", (code) => done({ code, output }));
  });
}

/**
 * Run `recorder` (a path inside packages/core/src) against `srcRoot`, the real
 * packages/core or a patched copy of its src, and save each trace as NDJSON.
 * Returns [{ name, file, lines }].
 */
export async function recordTraces(repoRoot, recorder, srcRoot, outDir) {
  const core = resolve(repoRoot, CORE);
  const report = join(outDir, "vitest.json");
  mkdirSync(outDir, { recursive: true });
  const { code, output } = await run(
    join(core, "node_modules/.bin/vitest"),
    [
      "run",
      recorder,
      "--config",
      join(core, "vitest.trace.config.ts"),
      "--root",
      srcRoot,
      // The default reporter puts a failing scenario's reason in the output.
      "--reporter=default",
      "--reporter=json",
      `--outputFile=${report}`,
    ],
    core,
  );
  if (code !== 0) {
    throw new Error(`Recording ${recorder} failed:\n${output.slice(-4000)}`);
  }
  const results = JSON.parse(readFileSync(report, "utf8")).testResults.flatMap(
    (file) => file.assertionResults,
  );
  return results.map((test) => {
    const lines = test.meta?.trace;
    if (!lines) {
      throw new Error(`Scenario "${test.title}" recorded no trace.`);
    }
    const file = join(outDir, `${test.title.replace(/[^a-z0-9]+/gi, "-")}.ndjson`);
    writeFileSync(file, `${lines.map((line) => JSON.stringify(line)).join("\n")}\n`);
    return { name: test.title, file, lines };
  });
}

/** A copy of packages/core's src in `dir` with a code patch applied. */
export async function patchedCore(repoRoot, patch, dir) {
  mkdirSync(dir, { recursive: true });
  const copy = await run("cp", [
    "-R",
    resolve(repoRoot, CORE, "src"),
    join(dir, "src"),
  ]);
  symlinkSync(
    resolve(repoRoot, CORE, "node_modules"),
    join(dir, "node_modules"),
    "dir",
  );
  const applied = await run("git", ["apply", "-p3", patch], dir);
  if (copy.code !== 0 || applied.code !== 0) {
    throw new Error(`Applying ${patch} failed:\n${copy.output}${applied.output}`);
  }
  return dir;
}

function tlaValue(value) {
  if (Array.isArray(value)) {
    return `{${value.map(tlaValue).join(", ")}}`;
  }
  if (typeof value === "string") {
    return JSON.stringify(value);
  }
  if (typeof value === "boolean") {
    return value ? "TRUE" : "FALSE";
  }
  if (typeof value === "object" && value !== null) {
    const fields = Object.entries(value).map(
      ([key, item]) => `${key} |-> ${tlaValue(item)}`,
    );
    return `[${fields.join(", ")}]`;
  }
  return String(value);
}

/**
 * Write `<dataModule>.tla` (the trace as `Trace`, plus one `Trace_<C>` per
 * constant) and `<traceSpec>.cfg` into `dir`. Every observation gets the
 * fields in `defaults` it lacks, so it compares equal to the spec's records.
 */
export function writeTraceModule(
  dir,
  { traceSpec, dataModule, defaults, constants: fixed = {} },
  lines,
) {
  const [header, ...observations] = lines;
  // The check's own constants (check.json) plus the scenario's (trace header).
  const constants = { ...fixed, ...header.constants };
  const records = observations.map((line) => {
    const fields = Object.entries({ ...defaults, ...line });
    return `  [${fields.map(([key, value]) => `${key} |-> ${tlaValue(value)}`).join(", ")}]`;
  });
  const names = Object.keys(constants);
  writeFileSync(
    join(dir, `${dataModule}.tla`),
    [
      `---- MODULE ${dataModule} ----`,
      ...names.map((name) => `Trace_${name} == ${tlaValue(constants[name])}`),
      `Trace == <<`,
      records.join(",\n"),
      `>>`,
      `====`,
      ``,
    ].join("\n"),
  );
  writeFileSync(
    join(dir, `${traceSpec}.cfg`),
    [
      `CONSTANTS`,
      ...names.map((name) => `  ${name} <- Trace_${name}`),
      `INIT TraceInit`,
      `NEXT TraceNext`,
      `INVARIANT TraceUnmatched`,
      `CHECK_DEADLOCK FALSE`,
      ``,
    ].join("\n"),
  );
}
