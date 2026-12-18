import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

// Release helpers shared by the guardrails and .github/workflows/release.yml.
// Every non-private package under packages/ is published, always at one version.

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** The published packages: `{ path, manifest }` for each non-private packages/* manifest. */
export function publishedPackages() {
  return readdirSync(resolve(root, "packages"), { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => `packages/${entry.name}/package.json`)
    .map((path) => ({ path, manifest: readJson(path) }))
    .filter(({ manifest }) => manifest && !manifest.private);
}

/** The newest released version in CHANGELOG.md (an "## Unreleased" section is skipped). */
export function changelogVersion() {
  return readChangelog().match(/^## (\d+\.\d+\.\d+\S*)/m)?.[1] ?? null;
}

function changelogNotes(version) {
  const sections = readChangelog().split(/^## /m);
  const section = sections.find((text) => text.startsWith(`${version} `));
  if (!section) {
    throw new Error(`CHANGELOG.md has no "## ${version}" section.`);
  }
  return section.slice(section.indexOf("\n") + 1).trim();
}

function setVersion(version) {
  if (!/^\d+\.\d+\.\d+\S*$/.test(version ?? "")) {
    throw new Error(`Usage: node scripts/release.mjs set-version <x.y.z>`);
  }
  for (const { path, manifest } of publishedPackages()) {
    writeFileSync(
      resolve(root, path),
      `${JSON.stringify({ ...manifest, version }, null, 2)}\n`,
    );
    console.log(`${manifest.name} -> ${version}`);
  }
}

function verifyTag(tag) {
  const versions = new Set(publishedPackages().map(({ manifest }) => manifest.version));
  const [version] = versions;
  if (versions.size !== 1 || tag !== `v${version}` || changelogVersion() !== version) {
    throw new Error(
      `Tag ${tag} must equal v<version> of every published package and the newest CHANGELOG.md release (packages: ${[...versions].join(", ")}; changelog: ${changelogVersion()}).`,
    );
  }
  console.log(`Releasing ${version}.`);
}

// npm serves package metadata minutes before the tarballs, so a post-publish
// install can 404. Poll each tarball until it downloads.
async function waitForNpm() {
  const pending = new Set(
    publishedPackages().map(({ manifest }) => {
      const [, name] = manifest.name.split("/");
      return `https://registry.npmjs.org/${manifest.name}/-/${name}-${manifest.version}.tgz`;
    }),
  );
  for (let attempt = 0; attempt < 60 && pending.size > 0; attempt += 1) {
    for (const url of pending) {
      const response = await fetch(url, { method: "HEAD" });
      if (response.ok) {
        pending.delete(url);
      }
    }
    if (pending.size > 0) {
      await new Promise((settle) => setTimeout(settle, 15_000));
    }
  }
  if (pending.size > 0) {
    throw new Error(
      `Tarballs still missing after 15 minutes:\n${[...pending].join("\n")}`,
    );
  }
  console.log("Every tarball is downloadable from npm.");
}

function readJson(path) {
  try {
    return JSON.parse(readFileSync(resolve(root, path), "utf8"));
  } catch {
    return null;
  }
}

function readChangelog() {
  return readFileSync(resolve(root, "CHANGELOG.md"), "utf8");
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const [command, arg] = process.argv.slice(2);
  const commands = {
    "set-version": () => setVersion(arg),
    "verify-tag": () => verifyTag(arg),
    "wait-for-npm": waitForNpm,
    notes: () => console.log(changelogNotes(arg)),
  };
  if (!(command in commands)) {
    console.error(
      `Usage: node scripts/release.mjs <${Object.keys(commands).join("|")}> [arg]`,
    );
    process.exit(1);
  }
  try {
    await commands[command]();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
