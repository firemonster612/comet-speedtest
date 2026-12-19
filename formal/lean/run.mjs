// Runs the Lean formal check: toolchain check, `lake build` (models, proofs,
// mutant refutations, the model executable), the audit, then the Lean-vs-TS
// differential test. Exits non-zero on any failure or Lean warning.
//   node formal/lean/run.mjs [--seed N] [--cases N]   (flags go to differential.mjs)
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const toolchain = readFileSync(join(here, "lean-toolchain"), "utf8").trim();
const elanBin = join(process.env.ELAN_HOME ?? join(homedir(), ".elan"), "bin");
const env = { ...process.env, PATH: `${elanBin}:${process.env.PATH}` };

function run(command, args, { echo = false } = {}) {
  const result = spawnSync(command, args, {
    cwd: here,
    env,
    encoding: "utf8",
    stdio: echo ? "inherit" : "pipe",
  });
  return {
    ok: result.status === 0,
    output: `${result.stdout ?? ""}${result.stderr ?? ""}`,
    error: result.error,
  };
}

function fail(message) {
  console.error(`formal/lean: ${message}`);
  process.exit(1);
}

function step(title, action) {
  const started = performance.now();
  action();
  console.log(`  ${title} (${((performance.now() - started) / 1000).toFixed(1)}s)`);
}

const started = performance.now();
console.log("Lean formal check");

step(`toolchain ${toolchain}`, () => {
  if (run("elan", ["--version"]).error) {
    fail(
      "elan (the Lean toolchain manager) is not installed. Install it with\n" +
        "  curl -sSf https://raw.githubusercontent.com/leanprover/elan/master/elan-init.sh | sh -s -- -y --default-toolchain none\n" +
        `then re-run; elan fetches the pinned toolchain (${toolchain}) on first use.`,
    );
  }
  if (!run("elan", ["toolchain", "list"]).output.includes(toolchain)) {
    console.log(
      `  installing pinned toolchain ${toolchain} with elan (one-time download)`,
    );
  }
  const version = run("lean", ["--version"]);
  const expected = toolchain.split(":v")[1];
  if (!version.ok || !version.output.includes(`version ${expected}`)) {
    fail(
      `expected Lean ${expected} from lean-toolchain, got: ${version.output.trim()}`,
    );
  }
});

step("lake build: models, proofs, mutant refutations, model executable", () => {
  const build = run("lake", ["build"]);
  if (!build.ok) fail(`lake build failed:\n${build.output}`);
  const warnings = build.output
    .split("\n")
    .filter((line) => /warning|sorry/i.test(line));
  if (warnings.length > 0)
    fail(`lake build reported warnings:\n${warnings.join("\n")}`);
});

let audit = "";
step("audit: standard axioms only, every guarantee has a refuted mutant", () => {
  const result = run("lake", ["env", "lean", "Audit.lean"]);
  audit = result.output
    .replace(/^Audit\.lean:\d+:\d+: (info|error): ?/gm, "")
    .trimEnd();
  if (!result.ok) fail(`audit failed:\n${audit}`);
});
console.log(audit.replace(/^/gm, "  "));

step("differential test (a test, not a proof): Lean Float model vs TypeScript", () => {
  const result = run(process.execPath, [
    "--experimental-transform-types",
    "--no-warnings",
    "differential.mjs",
    ...process.argv.slice(2),
  ]);
  console.log(result.output.trimEnd().replace(/^/gm, "  "));
  if (!result.ok)
    fail(
      "differential test found a mismatch between the Lean model and the TypeScript",
    );
});

console.log(
  `Lean formal check passed in ${((performance.now() - started) / 1000).toFixed(1)}s`,
);
