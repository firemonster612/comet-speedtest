import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, before, describe, test } from "node:test";

// Requires dist-templates; the package test script builds them first.
const cliPath = resolve(import.meta.dirname, "../bin/create-comet-speedtest-app.js");
const coreVersion = JSON.parse(
  await readFile(resolve(import.meta.dirname, "../../core/package.json"), "utf8"),
).version;
const expectedSchemaUrl = `https://unpkg.com/@comet-speedtest/core@${coreVersion}/dist/comet.config.schema.json`;
const endpointContractUrl =
  "https://github.com/firemonster612/comet-speedtest/blob/main/docs/library/config.md#targets";

function runCli(args, cwd) {
  return spawnSync(process.execPath, [cliPath, ...args], { cwd, encoding: "utf8" });
}

describe("help", () => {
  for (const flag of ["--help", "-h"]) {
    test(`${flag} lists modes, flags, and an example`, () => {
      const { status, stdout } = runCli([flag]);

      assert.equal(status, 0);
      assert.match(stdout, /^Usage: create-comet-speedtest-app \[project-name\]/);
      for (const option of [
        "--deploy",
        "--source",
        "--core",
        "--pm, --package-manager <name>",
        "--nginx",
        "--no-install",
        "--no-git",
        "-y, --yes",
      ]) {
        assert.ok(stdout.includes(option), `help is missing ${option}`);
      }
      assert.match(stdout, /Modes \(default: --deploy\)/);
      assert.match(stdout, /create-comet-speedtest-app my-speedtest --deploy/);
    });
  }

  test("--help wins over an invalid flag", () => {
    const { status, stdout } = runCli(["--help", "--pm", "bogus"]);

    assert.equal(status, 0);
    assert.match(stdout, /^Usage: create-comet-speedtest-app/);
  });

  test("unknown arguments point at --help", () => {
    const { status, stderr } = runCli(["--frobnicate"]);

    assert.equal(status, 1);
    assert.match(
      stderr,
      /Unknown argument "--frobnicate"\. Run create-comet-speedtest-app --help/,
    );
  });
});

describe("deployable project with endpoints configured later", () => {
  let workDir;
  let result;

  before(async () => {
    workDir = await mkdtemp(join(tmpdir(), "comet-create-app-test-"));
    result = runCli(
      // A leading `--`, as `pnpm create ... -- --deploy` may forward, is ignored.
      ["--", "my-speedtest", "--deploy", "--pm", "pnpm", "--no-install", "--no-git"],
      workDir,
    );
  });

  after(async () => {
    await rm(workDir, { force: true, recursive: true });
  });

  test("closing output marks the endpoint URLs as placeholders", () => {
    assert.equal(result.status, 0, result.stderr);
    const lines = result.stdout.split("\n");
    for (const [name, url] of [
      ["download", "/speedtest/download/large.bin"],
      ["upload", "/speedtest/upload"],
      ["latency", "/speedtest/latency"],
    ]) {
      assert.ok(
        lines.some(
          (line) =>
            line.trim().startsWith(name) &&
            line.includes(url) &&
            line.trimEnd().endsWith("(placeholder)"),
        ),
        `no placeholder line for ${name}`,
      );
    }
    assert.ok(result.stdout.includes(endpointContractUrl));
    assert.match(result.stdout, /check and build never\s+contact the endpoints/);
    assert.match(result.stdout, /\n {2}pnpm dev:mock\s*$/);
  });

  test("README explains the endpoint requirement and next steps", async () => {
    const readme = await readFile(join(workDir, "my-speedtest/README.md"), "utf8");

    assert.match(readme, /## Speed test endpoints/);
    assert.ok(readme.includes(`[endpoint contract](${endpointContractUrl})`));
    assert.ok(
      readme.includes(
        "[NGINX example](https://github.com/firemonster612/comet-speedtest/tree/main/examples/nginx)",
      ),
    );
    assert.match(
      readme,
      /`check` validates the structure of `public\/comet\.config\.json`\. It does not\s+contact the endpoints/,
    );
    assert.match(readme, /the\s+`targets` URLs are placeholders/);
    assert.match(readme, /"upload": "\/speedtest\/upload"/);
    assert.match(readme, /Run `pnpm check`, then `pnpm build`/);
  });

  test("config holds $schema and the placeholder targets the output lists", async () => {
    const config = JSON.parse(
      await readFile(join(workDir, "my-speedtest/public/comet.config.json"), "utf8"),
    );

    assert.equal(config.$schema, expectedSchemaUrl);
    assert.deepEqual(config.targets, {
      download: "/speedtest/download/large.bin",
      upload: "/speedtest/upload",
      latency: "/speedtest/latency",
    });

    const gitignore = await readFile(join(workDir, "my-speedtest/.gitignore"), "utf8");
    assert.match(gitignore, /^node_modules\/$/m);
    assert.match(gitignore, /^dist\/$/m);
    assert.match(gitignore, /^\*\.tsbuildinfo$/m);
  });
});

describe("modes and flags", () => {
  let workDir;

  before(async () => {
    workDir = await mkdtemp(join(tmpdir(), "comet-create-app-modes-"));
  });

  after(async () => {
    await rm(workDir, { force: true, recursive: true });
  });

  test("-y scaffolds defaults and --nginx README creates download dir and installs snippets", async () => {
    const result = runCli(
      ["nginx-app", "-y", "--nginx", "--pm", "pnpm", "--no-install", "--no-git"],
      workDir,
    );
    assert.equal(result.status, 0, result.stderr);

    const nginxReadme = await readFile(
      join(workDir, "nginx-app/deploy/nginx/README.md"),
      "utf8",
    );
    assert.match(
      nginxReadme,
      /mkdir -p \/usr\/share\/nginx\/html\/speedtest\/download\ntruncate --size 10G \/usr\/share\/nginx\/html\/speedtest\/download\/large\.bin/,
    );
    assert.ok(
      nginxReadme.includes(
        "install -D -m 0644 upload-discard.conf /etc/nginx/snippets/comet-upload-discard.conf",
      ),
    );
  });

  test("--core omits unused brand config and default brand assets", async () => {
    const result = runCli(
      ["core-app", "--core", "--yes", "--pm", "pnpm", "--no-install", "--no-git"],
      workDir,
    );
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /\n {2}pnpm dev:mock\s*$/);

    const config = JSON.parse(
      await readFile(join(workDir, "core-app/public/comet.config.json"), "utf8"),
    );
    assert.equal(config.$schema, expectedSchemaUrl);
    assert.equal("brand" in config, false);
    assert.equal(existsSync(join(workDir, "core-app/public/logo.svg")), false);
    assert.equal(existsSync(join(workDir, "core-app/public/favicon.svg")), false);

    const pkg = JSON.parse(
      await readFile(join(workDir, "core-app/package.json"), "utf8"),
    );
    assert.equal(pkg.scripts["dev:mock"], "vite --mode mock --host 127.0.0.1");
    for (const deps of [pkg.dependencies, pkg.devDependencies]) {
      assert.equal("@comet-speedtest/production" in deps, false);
    }
    assert.equal("@comet-speedtest/mock" in pkg.devDependencies, true);
    assert.equal("oxlint-tsgolint" in pkg.devDependencies, false);
  });

  test("--source owns the app shell and depends on the published widget", async () => {
    const result = runCli(
      ["source-app", "--source", "--pm", "pnpm", "--no-install", "--no-git"],
      workDir,
    );
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /\n {2}pnpm dev:mock\s*$/);

    assert.equal(existsSync(join(workDir, "source-app/src/comet-ui")), false);
    const app = await readFile(
      join(workDir, "source-app/src/app/ProductionApp.tsx"),
      "utf8",
    );
    assert.match(app, /from "@comet-speedtest\/widget"/);

    const pkg = JSON.parse(
      await readFile(join(workDir, "source-app/package.json"), "utf8"),
    );
    const widgetVersion = JSON.parse(
      await readFile(resolve(import.meta.dirname, "../../widget/package.json"), "utf8"),
    ).version;
    assert.equal(pkg.dependencies["@comet-speedtest/widget"], `^${widgetVersion}`);
    for (const tailwind of ["tailwindcss", "@tailwindcss/vite"]) {
      assert.equal(tailwind in pkg.devDependencies, false);
    }
    assert.equal(pkg.scripts["dev:mock"], "vite --mode mock --host 127.0.0.1");
    for (const deps of [pkg.dependencies, pkg.devDependencies]) {
      assert.equal("@comet-speedtest/production" in deps, false);
    }
    assert.equal("@comet-speedtest/mock" in pkg.devDependencies, true);
    assert.equal("test" in pkg.scripts, false);
    assert.equal("vitest" in pkg.devDependencies, false);
    assert.equal("oxlint-tsgolint" in pkg.devDependencies, false);
  });
});
