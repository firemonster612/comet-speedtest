// Runs every formal check in formal/<check>/ (see docs/formal-verification.md).
//
//   pnpm formal:quick  TLA-ts, no Java (part of `pnpm check`): the model, each
//                      spec mutant (must fail), each reachability witness (must
//                      be reached), and trace validation of the real code; plus
//                      each runner check (formal/lean: proofs, refuted mutants).
//   pnpm formal        all of that, plus TLC at the larger bounds with action
//                      coverage, Apalache inductive invariants, and code
//                      patches (past bugs and kept mutations put into a copy
//                      of the code: the named scenario's trace must be rejected).
//
// Exits non-zero on any unexpected result.
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { formalChecks } from "./formal-sync-config.mjs";
import { jvmTools, TLA_TS } from "./formal-tools.mjs";
import {
  CORE,
  patchedCore,
  recordTraces,
  run,
  writeTraceModule,
} from "./formal-traces.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const quick = process.argv.includes("--quick");
const work = mkdtempSync(join(tmpdir(), "comet-formal-"));
const results = [];

// Each checker process is single-threaded except TLC, so run them side by side.
const slots = availableParallelism();
let running = 0;
const waiting = [];
function limited(task) {
  return new Promise((done, fail) => {
    waiting.push(() => task().then(done, fail));
    pump();
  });
}
function pump() {
  while (running < slots && waiting.length > 0) {
    running += 1;
    waiting
      .shift()()
      .finally(() => {
        running -= 1;
        pump();
      });
  }
}

function exec(cmd, args, cwd) {
  return limited(() => run(cmd, args, cwd));
}

/** "pass", the name of the violated property, or "error" (parse error, crash). */
function verdict(output) {
  const violated = output.match(
    /(?:Invariant|Temporal property|Action property) (\w+) (?:is|was) violated/,
  );
  if (violated) {
    return violated[1];
  }
  return output.includes("No error has been found") ? "pass" : "error";
}

function record(check, stage, name, expected, got, output = "") {
  results.push({ check, stage, name, expected, got, ok: expected === got, output });
}

/** A fresh directory holding the check's .tla files (and any extra files). */
let jobs = 0;
function jobDir(check, files = {}) {
  jobs += 1;
  const dir = join(work, `${check.name}-${jobs}`);
  mkdirSync(dir, { recursive: true });
  for (const file of readdirSync(check.dir).filter((name) => name.endsWith(".tla"))) {
    copyFileSync(join(check.dir, file), join(dir, file));
  }
  for (const [name, content] of Object.entries(files)) {
    writeFileSync(join(dir, name), content);
  }
  return dir;
}

function tlaTs(dir, spec, cfg) {
  return exec(process.execPath, [TLA_TS, "-config", cfg, `${spec}.tla`], dir);
}

function loadChecks() {
  return formalChecks(root)
    .filter(({ config }) => config.spec)
    .map(({ name, dir, config }) => {
      const spec = readFileSync(join(dir, `${config.spec}.tla`), "utf8");
      const cfg = readFileSync(join(dir, `${config.spec}.cfg`), "utf8");
      return {
        ...config,
        name,
        dir,
        source: spec,
        cfg,
        // The model's CONSTANTS block, reused for mutant and witness configs.
        constants: cfg.slice(0, cfg.indexOf("SPECIFICATION")),
        witnesses: [...spec.matchAll(/^(W_\w+) ==/gm)].map((match) => match[1]),
      };
    });
}

/** Checks with their own runner (formal/lean): it proves, refutes its mutants, and exits 0. */
async function runnerCheck({ name, dir, config }) {
  const { code, output } = await exec(process.execPath, [config.runner], dir);
  record(
    name,
    "proofs (runner)",
    config.runner,
    "pass",
    code === 0 ? "pass" : "fail",
    output,
  );
}

async function modelCheck(check) {
  const dir = jobDir(check, { [`${check.spec}.cfg`]: check.cfg });
  const { output } = await tlaTs(dir, check.spec, `${check.spec}.cfg`);
  record(check.name, "model (TLA-ts)", check.spec, "pass", verdict(output), output);
}

async function mutant(check, { property, change, find, replace }) {
  const occurrences = check.source.split(find).length - 1;
  if (occurrences !== 1) {
    record(
      check.name,
      "mutants",
      change,
      property,
      `find matched ${occurrences} times`,
    );
    return;
  }
  // Temporal and action properties are listed under PROPERTIES in the model.
  const kind = new RegExp(`^PROPERTIES .*\\b${property}\\b`, "m").test(check.cfg)
    ? "PROPERTY"
    : "INVARIANT";
  const dir = jobDir(check, {
    [`${check.spec}.tla`]: check.source.replace(find, replace),
    "Mutant.cfg": `${check.constants}SPECIFICATION Spec\n${kind} ${property}\nCHECK_DEADLOCK FALSE\n`,
  });
  const { output } = await tlaTs(dir, check.spec, "Mutant.cfg");
  record(check.name, "mutants", change, property, verdict(output), output);
}

async function witness(check, name) {
  const dir = jobDir(check, {
    "Witness.cfg": `${check.constants}INIT Init\nNEXT Next\nINVARIANT ${name}\nCHECK_DEADLOCK FALSE\n`,
  });
  const { output } = await tlaTs(dir, check.spec, "Witness.cfg");
  record(check.name, "witnesses", name, name, verdict(output), output);
}

/** "accepted" when some spec behaviour produces the whole trace. */
async function validate(check, trace) {
  const dir = jobDir(check);
  writeTraceModule(dir, check.traces, trace.lines);
  const { output } = await tlaTs(
    dir,
    check.traces.traceSpec,
    `${check.traces.traceSpec}.cfg`,
  );
  const got = verdict(output);
  return got === "TraceUnmatched" ? "accepted" : got === "pass" ? "rejected" : "error";
}

async function traceValidation(check) {
  const traces = await recordTraces(
    root,
    check.traces.recorder,
    resolve(root, CORE),
    join(work, `${check.name}-traces`),
  );
  await Promise.all(
    traces.map(async (trace) => {
      const got = await validate(check, trace);
      record(check.name, "traces", trace.name, "accepted", got, `trace: ${trace.file}`);
    }),
  );
}

async function tlcFull(check, tlc) {
  const dir = jobDir(check, {
    [`${check.spec}Full.cfg`]: readFileSync(
      join(check.dir, `${check.spec}Full.cfg`),
      "utf8",
    ),
  });
  const { output } = await exec(
    "java",
    [
      "-XX:+UseParallelGC",
      "-cp",
      tlc,
      "tlc2.TLC",
      "-workers",
      "auto",
      "-coverage",
      "1",
      "-metadir",
      join(dir, "states"),
      "-config",
      `${check.spec}Full.cfg`,
      `${check.spec}.tla`,
    ],
    dir,
  );
  record(
    check.name,
    "model (TLC)",
    `${check.spec}Full`,
    "pass",
    verdict(output),
    output,
  );
  // The last coverage report lists each action as "<Name line ...>: distinct:total".
  const report = output.slice(output.lastIndexOf("The coverage statistics"));
  const actions = [...report.matchAll(/^<(\w+) line [^>]*>: (\d+):\d+$/gm)].filter(
    ([, action]) => action !== "Init",
  );
  // No rows means TLC's report format changed, not that every action fired.
  if (actions.length === 0) {
    record(check.name, "coverage", "coverage report", "parsed", "missing", output);
  }
  for (const [, action, distinct] of actions) {
    record(
      check.name,
      "coverage",
      action,
      "fires",
      distinct === "0" ? "dead" : "fires",
    );
  }
}

/**
 * Init => IndInv and IndInv /\ Next => IndInv', under the spec's ConstInit
 * bounds. IndInv includes Safety, so the two together make Safety hold in every
 * reachable state of that bounded model. The step check starts from
 * IndInvStart, IndInv with the observation variable emptied (see the spec for
 * why that is sound).
 */
async function apalache(check, bin) {
  const steps = [
    ["Init => IndInv", "Init", "IndInv", "0"],
    ["IndInv /\\ Next => IndInv'", "IndInvStart", "IndInv", "1"],
  ];
  await Promise.all(
    steps.map(async ([name, init, inv, length]) => {
      const dir = jobDir(check);
      const { code, output } = await exec(
        bin,
        [
          "check",
          "--cinit=ConstInit",
          `--init=${init}`,
          `--inv=${inv}`,
          `--length=${length}`,
          `--out-dir=${join(dir, "out")}`,
          `${check.spec}.tla`,
        ],
        dir,
      );
      const got = code === 0 && output.includes("NoError") ? "holds" : "fails";
      record(check.name, "inductive (Apalache)", name, "holds", got, output);
    }),
  );
}

/**
 * A code patch puts a bug into a copy of packages/core/src: a past bug
 * (kind "regression") or a kept mutation (kind "mutation"). Every scenario is
 * recorded from the patched copy; its named scenario must be rejected.
 */
const patchRows = [];
async function codePatch(check, { kind, change, patch, scenario }, order) {
  const dir = join(work, `${check.name}-${patch.replace(/\W+/g, "-")}`);
  const copy = await patchedCore(root, join(check.dir, patch), dir);
  const traces = await recordTraces(
    root,
    check.traces.recorder,
    copy,
    join(dir, "traces"),
  );
  const verdicts = await Promise.all(traces.map((trace) => validate(check, trace)));
  const rejected = traces.filter((_, index) => verdicts[index] === "rejected");
  const named = traces.findIndex((trace) => trace.name === scenario);
  const got = named === -1 ? `no "${scenario}" trace` : verdicts[named];
  patchRows.push({
    check: check.name,
    order,
    kind,
    change,
    patch,
    rejected,
    total: traces.length,
  });
  record(
    check.name,
    kind === "regression" ? "regressions" : "code mutations",
    `${patch}: ${scenario}`,
    "rejected",
    got,
    rejected.map((trace) => trace.file).join("\n"),
  );
}

const checks = loadChecks();
const tools = quick ? null : await jvmTools();
await Promise.all([
  ...formalChecks(root)
    .filter(({ config }) => config.runner)
    .map((check) => runnerCheck(check)),
  ...checks.flatMap((check) => [
    modelCheck(check),
    traceValidation(check),
    ...check.mutants.map((item) => mutant(check, item)),
    ...check.witnesses.map((name) => witness(check, name)),
    ...(tools
      ? [
          tlcFull(check, tools.tlc),
          apalache(check, tools.apalache),
          ...check.codePatches.map((item, order) => codePatch(check, item, order)),
        ]
      : []),
  ]),
]);

const stages = Map.groupBy(results, (row) => `${row.check}\t${row.stage}`);
console.log(
  `\nFormal checks (${quick ? "quick: TLA-ts, Lean" : "full: TLA-ts, TLC, Apalache, Lean"})\n`,
);
console.log("check     stage                   passed");
for (const [key, rows] of stages) {
  const [check, stage] = key.split("\t");
  const passed = rows.filter((row) => row.ok).length;
  console.log(`${check.padEnd(10)}${stage.padEnd(24)}${passed}/${rows.length}`);
}
if (patchRows.length > 0) {
  console.log("\nCode patches (each must make trace validation reject its scenario)\n");
  const ordered = patchRows.toSorted(
    (a, b) => a.check.localeCompare(b.check) || a.order - b.order,
  );
  for (const row of ordered) {
    console.log(
      `${row.check.padEnd(10)}${row.kind.padEnd(12)}${`${row.rejected.length}/${row.total}`.padEnd(7)}${row.patch}`,
    );
    console.log(`${"".padEnd(29)}${row.change}`);
    console.log(
      `${"".padEnd(29)}rejected: ${row.rejected.map((trace) => trace.name).join("; ")}`,
    );
  }
}
const failures = results.filter((row) => !row.ok);
for (const row of failures) {
  console.error(
    `\nFAIL ${row.check} ${row.stage}: ${row.name}\n  expected ${row.expected}, got ${row.got}\n` +
      row.output.split("\n").slice(-40).join("\n"),
  );
}
if (failures.length > 0) {
  console.error(
    `\n${failures.length} unexpected result(s). Work files kept in ${work}`,
  );
  process.exit(1);
}
rmSync(work, { recursive: true, force: true });
console.log(`\nAll ${results.length} formal results as expected.`);
