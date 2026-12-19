import { spawnSync } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import {
  copyFile,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// Verifies what users install: packs the publishable packages from a clean state,
// compiles consumers against the packed core and widget, checks their
// declaration maps resolve, and builds a project from every create-app mode.

const workspaceRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const rootPackageManager = JSON.parse(
  await readFile(resolve(workspaceRoot, "package.json"), "utf8"),
).packageManager;
const coreVersion = JSON.parse(
  await readFile(resolve(workspaceRoot, "packages/core/package.json"), "utf8"),
).version;
const packageNames = {
  core: "@comet-speedtest/core",
  widget: "@comet-speedtest/widget",
  mock: "@comet-speedtest/mock",
  production: "@comet-speedtest/production",
  createApp: "@comet-speedtest/create-app",
};
const internalDependencies = {
  core: [],
  widget: ["core"],
  mock: [],
  production: ["core", "mock"],
  createApp: [],
};
// Source and core `check` scripts end with a build; the deployable one only
// validates config through the packed production CLI.
const createAppModes = [
  { name: "deployable", args: ["--deploy", "--nginx"], scripts: ["check", "build"] },
  { name: "source", args: ["--source"], scripts: ["check"] },
  { name: "core", args: ["--core"], scripts: ["check"] },
];
const libraryPackages = [packageNames.core, packageNames.widget];
const consumerEntryPoints = [
  "@comet-speedtest/core",
  "@comet-speedtest/core/diagnostics",
  "@comet-speedtest/core/fields",
  "@comet-speedtest/core/react",
  "@comet-speedtest/core/testing",
  "@comet-speedtest/widget",
];

const tempRoot = await mkdtemp(resolve(tmpdir(), "comet-package-smoke-"));
try {
  // A clean checkout has no built artifacts, so packing must build them via prepack.
  for (const relativeDir of [
    "packages/core/dist",
    "packages/widget/dist",
    "packages/production/dist-app",
    "packages/create-app/dist-templates",
  ]) {
    await rm(resolve(workspaceRoot, relativeDir), {
      force: true,
      recursive: true,
    });
  }
  const tarballs = await packPackages(resolve(tempRoot, "tarballs"));
  await checkConsumer(resolve(tempRoot, "consumer"), tarballs);
  const createAppRunner = resolve(tempRoot, "create-app-runner");
  await writePackageJson(createAppRunner, {
    [packageNames.createApp]: `file:${tarballs.createApp}`,
  });
  await installFromTarballs(createAppRunner, tarballs);
  for (const mode of createAppModes) {
    await checkGeneratedProject(
      createAppRunner,
      resolve(tempRoot, mode.name),
      mode,
      tarballs,
    );
  }
  console.log("\nPackage smoke test passed.");
} catch (error) {
  console.error(
    `\nPackage smoke test failed: ${error instanceof Error ? error.message : String(error)}`,
  );
  process.exitCode = 1;
} finally {
  await rm(tempRoot, { force: true, recursive: true });
}

async function packPackages(tarballRoot) {
  const tarballs = {};
  for (const [key, name] of Object.entries(packageNames)) {
    const destination = resolve(tarballRoot, key);
    await mkdir(destination, { recursive: true });
    run("pnpm", ["--filter", name, "pack", "--pack-destination", destination]);
    const [tarball] = await readdir(destination);
    if (!tarball) {
      throw new Error(`pnpm pack produced no tarball for ${name}.`);
    }
    tarballs[key] = resolve(destination, tarball);
  }
  return tarballs;
}

async function checkConsumer(root, tarballs) {
  await writePackageJson(root, {
    [packageNames.core]: `file:${tarballs.core}`,
    [packageNames.widget]: `file:${tarballs.widget}`,
    // The optional peer of @comet-speedtest/core/react, and the widget's peers.
    react: "19.2.7",
    "react-dom": "19.2.7",
    "@types/react": "19.2.17",
  });
  await installFromTarballs(root, tarballs);
  for (const file of ["consumer.ts", "widget-consumer.tsx"]) {
    await copyFile(resolve(workspaceRoot, "docs/npm-smoke", file), resolve(root, file));
  }
  // NodeNext is the strictest resolver for `exports` and declaration imports, and
  // skipLibCheck stays off so the packed declarations are checked too.
  await writeJson(resolve(root, "tsconfig.json"), {
    compilerOptions: {
      target: "ES2022",
      module: "NodeNext",
      moduleResolution: "NodeNext",
      lib: ["ES2022", "DOM", "DOM.Iterable"],
      types: [],
      jsx: "react-jsx",
      strict: true,
      noEmit: true,
      skipLibCheck: false,
    },
    files: ["consumer.ts", "widget-consumer.tsx"],
  });
  run("pnpm", ["exec", "tsc", "-p", resolve(root, "tsconfig.json")]);
  const imports = [
    ...consumerEntryPoints.map((entry) => `await import("${entry}");`),
    `await import("@comet-speedtest/core/schema.json", { with: { type: "json" } });`,
    // The stylesheet export and the font it references both ship.
    `const css = new URL(import.meta.resolve("@comet-speedtest/widget/styles.css"));`,
    `const { readFileSync } = await import("node:fs");`,
    `const font = /url\\(["']?([^"')]+)/.exec(readFileSync(css, "utf8"))[1];`,
    `readFileSync(new URL(font, css));`,
  ];
  run("node", ["--input-type=module", "--eval", imports.join(" ")], root);
  for (const name of libraryPackages) {
    await checkDeclarationMaps(realpathSync(resolve(root, "node_modules", name)));
  }
}

// Every declaration map must point at a source file shipped in the package, so
// editors can navigate from the installed types to the original TypeScript.
async function checkDeclarationMaps(packageRoot) {
  const maps = (await readdir(packageRoot, { recursive: true })).filter((path) =>
    path.endsWith(".d.ts.map"),
  );
  if (maps.length === 0) {
    throw new Error(`${packageRoot} ships no declaration maps.`);
  }
  for (const map of maps) {
    const mapPath = resolve(packageRoot, map);
    const { sourceRoot = "", sources } = JSON.parse(await readFile(mapPath, "utf8"));
    for (const source of sources) {
      const sourcePath = resolve(dirname(mapPath), sourceRoot, source);
      if (!existsSync(sourcePath)) {
        throw new Error(`${mapPath} points at missing source ${sourcePath}.`);
      }
    }
  }
}

async function checkGeneratedProject(createAppRunner, root, mode, tarballs) {
  run(
    "pnpm",
    [
      "exec",
      "create-comet-speedtest-app",
      root,
      ...mode.args,
      "--pm",
      "pnpm",
      "--no-install",
      "--no-git",
    ],
    createAppRunner,
  );
  await assertGeneratedFiles(root, mode.name);
  await installFromTarballs(root, tarballs);
  if (mode.name !== "deployable") {
    // Only deployable projects need the bundled app; the others mock with Vite.
    if (existsSync(resolve(root, "node_modules/@comet-speedtest/production"))) {
      throw new Error(`${mode.name} project installed @comet-speedtest/production.`);
    }
    run(
      "node",
      [
        "--input-type=module",
        "--eval",
        'const mod = await import("@comet-speedtest/mock"); if (typeof mod.cometMockEndpoints !== "function") throw new Error("Missing cometMockEndpoints export");',
      ],
      root,
    );
  }
  for (const script of mode.scripts) {
    run("pnpm", ["run", script], root);
  }
  // `check` validates the runtime config in every mode.
  const configPath = resolve(root, "public/comet.config.json");
  const config = JSON.parse(await readFile(configPath, "utf8"));
  await writeJson(configPath, {
    ...config,
    targets: { ...config.targets, upload: "" },
  });
  console.log(`\nExpecting ${mode.name} check to fail on an empty targets.upload:`);
  if (spawn("pnpm", ["run", "check"], root).status === 0) {
    throw new Error(`${mode.name} check passed with an empty targets.upload.`);
  }
}

async function assertGeneratedFiles(root, modeName) {
  const gitignorePath = resolve(root, ".gitignore");
  if (!existsSync(gitignorePath)) {
    throw new Error(`${modeName} generated project is missing .gitignore.`);
  }
  const gitignore = await readFile(gitignorePath, "utf8");
  for (const entry of ["node_modules/", "dist/", "*.tsbuildinfo"]) {
    if (!gitignore.includes(entry)) {
      throw new Error(`${modeName} .gitignore is missing "${entry}".`);
    }
  }
  const config = JSON.parse(
    await readFile(resolve(root, "public/comet.config.json"), "utf8"),
  );
  const expectedSchema = `https://unpkg.com/@comet-speedtest/core@${coreVersion}/dist/comet.config.schema.json`;
  if (config.$schema !== expectedSchema) {
    throw new Error(
      `${modeName} comet.config.json $schema mismatch: expected "${expectedSchema}", got "${config.$schema}".`,
    );
  }
  if (modeName === "core") {
    if ("brand" in config) {
      throw new Error("core comet.config.json should not include unused brand config.");
    }
    for (const asset of ["public/logo.svg", "public/favicon.svg"]) {
      if (existsSync(resolve(root, asset))) {
        throw new Error(`core generated project should not include unused ${asset}.`);
      }
    }
  }
  if (modeName === "source" && existsSync(resolve(root, "src/comet-ui"))) {
    throw new Error(
      "source generated project should depend on the widget, not copy it.",
    );
  }
}

async function writePackageJson(root, dependencies) {
  await mkdir(root, { recursive: true });
  await writeJson(resolve(root, "package.json"), {
    name: `comet-smoke-${basename(root)}`,
    private: true,
    type: "module",
    dependencies,
    ...(rootPackageManager ? { packageManager: rootPackageManager } : {}),
  });
}

// Overrides only the @comet-speedtest packages a scratch project depends on
// (including transitive ones), and pins pnpm to the workspace packageManager.
async function installFromTarballs(root, tarballs) {
  const packageJsonPath = resolve(root, "package.json");
  const pkg = JSON.parse(await readFile(packageJsonPath, "utf8"));
  if (rootPackageManager && pkg.packageManager !== rootPackageManager) {
    pkg.packageManager = rootPackageManager;
    await writeJson(packageJsonPath, pkg);
  }
  const allDeps = new Set([
    ...Object.keys(pkg.dependencies ?? {}),
    ...Object.keys(pkg.devDependencies ?? {}),
  ]);
  const needed = new Set();
  const queue = Object.entries(packageNames)
    .filter(([, name]) => allDeps.has(name))
    .map(([key]) => key);
  while (queue.length > 0) {
    const key = queue.pop();
    if (needed.has(key)) {
      continue;
    }
    needed.add(key);
    for (const dep of internalDependencies[key]) {
      queue.push(dep);
    }
  }
  const overrides = Object.entries(packageNames)
    .filter(([key]) => needed.has(key))
    .map(([key, name]) => `  "${name}": "file:${tarballs[key]}"`)
    .join("\n");
  await writeFile(resolve(root, "pnpm-workspace.yaml"), `overrides:\n${overrides}\n`);
  run("pnpm", ["install", "--prefer-offline"], root);
}

async function writeJson(path, value) {
  await writeFile(path, `${JSON.stringify(value, null, 2)}\n`);
}

function run(command, args, cwd = workspaceRoot) {
  const result = spawn(command, args, cwd);
  if (result.status !== 0) {
    throw new Error(
      `"${command} ${args.join(" ")}" exited with ${result.status} in ${cwd}.`,
    );
  }
}

function spawn(command, args, cwd) {
  console.log(`\n> ${command} ${args.join(" ")}  (in ${cwd})`);
  const result = spawnSync(command, args, {
    cwd,
    stdio: ["ignore", "inherit", "inherit"],
  });
  if (result.error) {
    throw new Error(`Could not run ${command}: ${result.error.message}`);
  }
  return result;
}
