import { spawnSync } from "node:child_process";
import { cp, mkdir, readFile, readdir, stat, writeFile } from "node:fs/promises";
import { basename, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  endpointContractUrl,
  nginxExampleUrl,
  sameOriginTargets,
} from "./endpoint-setup.js";
import { collectFiles } from "./fs-utils.js";

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const templatesRoot = resolve(packageRoot, "dist-templates");

export async function scaffoldProject({
  projectName,
  mode,
  packageManager,
  brandName,
  endpoints,
  result,
  includeNginx,
  install,
  git,
}) {
  const root = resolve(projectName);
  const packageName = sanitizePackageName(basename(root));
  await assertAvailableDirectory(root);
  await copyProject(mode, root);
  if (includeNginx) {
    await cp(resolve(templatesRoot, "nginx"), resolve(root, "deploy/nginx"), {
      recursive: true,
    });
  }
  await replacePlaceholders(root, {
    __PROJECT_NAME__: packageName,
    __BRAND_NAME__: brandName,
    __RUN_SCRIPT__: runScriptPrefix(packageManager),
    COMET_PROJECT_NAME: packageName,
  });
  await writeGitignore(root);
  await writePackageManager(root, packageManager);
  await writeRuntimeConfig(root, mode, brandName, endpoints, result);

  if (git) {
    run("git", ["init"], root);
  }
  if (install) {
    run(packageManager, ["install"], root);
  }
}

export function printNextSteps({
  projectName,
  installed,
  packageManager,
  endpoints,
  includeNginx,
}) {
  const targets = Object.entries(endpointConfig(endpoints));
  const urlWidth = Math.max(...targets.map(([, url]) => url.length));
  const placeholderNote = endpoints.kind === "later" ? "  (placeholder)" : "";
  const targetLines = targets
    .map(([name, url]) =>
      `  ${name.padEnd(10)}${url.padEnd(urlWidth)}${placeholderNote}`.trimEnd(),
    )
    .join("\n");
  const installStep = installed ? "" : `\n  ${packageManager} install`;
  console.log(`
Created ${projectName}.

Speed test endpoints (targets in public/comet.config.json):
${targetLines}

A test needs real servers behind these URLs. Use HTTPS with HTTP/2 for production.
HTTP/1.1 is a fallback. Use dev:mock to try the app against local loopback
endpoints; dev and preview only serve the app. The commands check and build never
contact the endpoints.
  Endpoint contract: ${endpointContractUrl}
  NGINX example:     ${includeNginx ? "deploy/nginx" : nginxExampleUrl}
README.md has the full setup steps.

Next steps:
  cd ${projectName}${installStep}
  ${runScriptPrefix(packageManager)} dev:mock`);
}

async function copyProject(mode, root) {
  const source = resolve(templatesRoot, mode);
  await assertDirectory(source, `Missing generated ${mode} template.`);
  await cp(source, root, { recursive: true });
}

async function writeGitignore(root) {
  await writeFile(
    resolve(root, ".gitignore"),
    `node_modules/
dist/
dist-app/
*.tsbuildinfo
*.log
`,
  );
}

async function writeRuntimeConfig(root, mode, brandName, endpoints, result) {
  const { config: configVersion } = JSON.parse(
    await readFile(resolve(templatesRoot, "versions.json"), "utf8"),
  );
  const config = {
    $schema: `https://unpkg.com/@comet-speedtest/config@${configVersion}/dist/comet.config.schema.json`,
    ...(mode === "core"
      ? {}
      : {
          brand: {
            name: brandName,
            logoUrl: "/logo.svg",
            faviconUrl: "/favicon.svg",
          },
        }),
    targets: endpointConfig(endpoints),
    result,
  };
  await mkdir(resolve(root, "public"), { recursive: true });
  await writeFile(
    resolve(root, "public/comet.config.json"),
    `${JSON.stringify(config, null, 2)}\n`,
  );
}

function endpointConfig(endpoints) {
  if (endpoints.kind === "external") {
    return {
      download: endpoints.download,
      upload: endpoints.upload,
      ...(endpoints.latency ? { latency: endpoints.latency } : {}),
    };
  }
  return sameOriginTargets;
}

async function replacePlaceholders(root, replacements) {
  const files = await collectFiles(root);
  for (const file of files) {
    if (!isTextFile(file)) {
      continue;
    }
    let text = await readFile(file, "utf8");
    for (const [placeholder, value] of Object.entries(replacements)) {
      text = text.replaceAll(placeholder, value);
    }
    await writeFile(file, text);
  }
}

async function writePackageManager(root, packageManager) {
  const packageJsonPath = resolve(root, "package.json");
  const packageJson = JSON.parse(await readFile(packageJsonPath, "utf8"));
  const version = packageManagerVersion(packageManager);
  if (version) {
    packageJson.packageManager = `${packageManager}@${version}`;
  } else {
    delete packageJson.packageManager;
  }
  await writeFile(packageJsonPath, `${JSON.stringify(packageJson, null, 2)}\n`);
}

function packageManagerVersion(packageManager) {
  const result = spawnSync(packageManager, ["--version"], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  });
  if (result.status !== 0) {
    return null;
  }
  return result.stdout.trim() || null;
}

function runScriptPrefix(packageManager) {
  if (packageManager === "npm" || packageManager === "bun") {
    return `${packageManager} run`;
  }
  return packageManager;
}

function isTextFile(file) {
  return /\.(css|html|json|md|svg|ts|tsx|js|conf)$/.test(file);
}

async function assertAvailableDirectory(path) {
  try {
    const info = await stat(path);
    if (!info.isDirectory()) {
      throw new Error(`${path} already exists and is not a directory.`);
    }
    const entries = await readdir(path);
    if (entries.length > 0) {
      throw new Error(`${path} already exists and is not empty.`);
    }
  } catch (error) {
    if (error && error.code === "ENOENT") {
      return;
    }
    throw error;
  }
}

async function assertDirectory(path, message) {
  try {
    if (!(await stat(path)).isDirectory()) {
      throw new Error(message);
    }
  } catch {
    throw new Error(message);
  }
}

function sanitizePackageName(name) {
  return name
    .trim()
    .toLowerCase()
    .replaceAll(/[^a-z0-9._-]+/g, "-")
    .replaceAll(/^-+|-+$/g, "");
}

function run(command, args, cwd) {
  const result = spawnSync(command, args, { cwd, stdio: "inherit" });
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(" ")} failed.`);
  }
}
