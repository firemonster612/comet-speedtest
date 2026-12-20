import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";

function checkout(t) {
  const root = mkdtempSync(join(tmpdir(), "comet-guardrails-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  cpSync("scripts", join(root, "scripts"), { recursive: true });
  symlinkSync(resolve("node_modules"), join(root, "node_modules"), "dir");
  return root;
}

function write(root, path, text) {
  const file = join(root, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
}

const timer = "Use abortableDelay or composeAbortSignal";
const layer = "Core must stay UI-agnostic";
const suppression = "Fix the type or narrow at the boundary";
const fixtures = [
  ["timer", "setTimeout(fn, 1)", timer],
  ["alias", "const t = setTimeout; t(fn, 1)", timer],
  [
    "imported",
    'import { setTimeout as wait } from "node:timers/promises"; await wait(1)',
    timer,
  ],
  ["sleep", 'import { sleep as pause } from "./clock"; await pause(1)', timer],
  ["defaultSleep", 'import pause from "./sleep"; await pause(1)', timer],
  ["react/effect", "useEffect(fn, [])", "subscribe via useSyncExternalStore"],
  ["lint", "// oxlint-disable", suppression],
  ["type", "// @ts-ignore", suppression],
  ["layer", 'import { Widget } from "@comet-speedtest/widget"', layer],
  ["sideEffect", 'import "@comet-speedtest/widget"', layer],
  ["require", 'require("@comet-speedtest/widget")', layer],
  ["typeImport", 'type Widget = import("@comet-speedtest/widget").Widget', layer],
  ["relative", 'export * from "../../widget/src/index"', layer],
  ["size", "\n".repeat(400), "Split by responsibility"],
  [
    "sync",
    "export const changed = true",
    "node scripts/update-formal-sync.mjs fixture",
  ],
];

test("guardrails reject each violation with repair advice", async (t) => {
  const root = checkout(t);
  write(root, "scripts/guardrail-baselines.json", "{}");
  write(root, "packages/core/package.json", '{"version":"1.0.0"}');
  write(root, "CHANGELOG.md", "## 1.0.0\nFirst release");
  for (const [name, source] of fixtures) {
    write(root, `packages/core/src/${name}.ts`, source);
  }
  write(root, "formal/fixture/check.json", '{"covers":["packages/core/src/sync.ts"]}');
  write(
    root,
    "formal/fixture/sync.json",
    JSON.stringify({ coveredFiles: { "packages/core/src/sync.ts": "0".repeat(64) } }),
  );
  const result = spawnSync(process.execPath, ["scripts/check-guardrails.mjs"], {
    cwd: root,
    encoding: "utf8",
  });
  assert.equal(result.status, 1, result.stderr);
  const lines = result.stderr.split("\n");
  for (const [name, , advice] of fixtures) {
    await t.test(name, () => {
      assert.ok(
        lines.some(
          (line) =>
            line.includes(`packages/core/src/${name}.ts:`) && line.includes(advice),
        ),
        `Missing advice for ${name}: ${advice}`,
      );
    });
  }
});

test("formal rejects missing spec mutants", (t) => {
  const root = checkout(t);
  symlinkSync(resolve("packages"), join(root, "packages"), "dir");
  cpSync("formal/pool", join(root, "formal/pool"), { recursive: true });
  cpSync("formal/tools.json", join(root, "formal/tools.json"));
  const file = join(root, "formal/pool/check.json");
  const config = JSON.parse(readFileSync(file, "utf8"));
  config.mutants = config.mutants.filter(
    ({ property }) => !["NoEventAfterStop", "ReplacementResolves"].includes(property),
  );
  writeFileSync(file, JSON.stringify(config));
  const result = spawnSync(process.execPath, ["scripts/formal.mjs", "--quick"], {
    cwd: root,
    encoding: "utf8",
  });
  assert.equal(result.status, 1, result.stdout);
  assert.match(
    result.stderr,
    /pool.*check.json.*NoEventAfterStop.*ReplacementResolves/,
  );
});
