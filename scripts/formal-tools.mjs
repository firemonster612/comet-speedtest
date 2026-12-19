// Fetches the JVM model checkers pinned in formal/tools.json into a cache
// outside git, verifying each download's SHA-256. TLA-ts (the `tla` package)
// is a pinned devDependency and needs no fetch.
//
//   node scripts/formal-tools.mjs   fetch TLC and Apalache
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const pins = JSON.parse(readFileSync(resolve(root, "formal/tools.json"), "utf8"));
const cache =
  process.env.COMET_FORMAL_CACHE ?? join(homedir(), ".cache", "comet-formal");

/** The TLA-ts command line, the `tla` package's bin. */
export const TLA_TS = join(
  dirname(fileURLToPath(import.meta.resolve("tla"))),
  "cli.js",
);

function sha256(file) {
  return createHash("sha256").update(readFileSync(file)).digest("hex");
}

async function fetchPinned({ url, sha256: expected, file }) {
  const target = join(cache, file);
  if (existsSync(target) && sha256(target) === expected) {
    return target;
  }
  mkdirSync(cache, { recursive: true });
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`Downloading ${url} failed: HTTP ${response.status}.`);
  }
  const partial = `${target}.partial`;
  writeFileSync(partial, Buffer.from(await response.arrayBuffer()));
  const actual = sha256(partial);
  if (actual !== expected) {
    throw new Error(
      `${url} has SHA-256 ${actual}; formal/tools.json pins ${expected}.`,
    );
  }
  renameSync(partial, target);
  return target;
}

function requireJava() {
  const java = spawnSync("java", ["-version"], { encoding: "utf8" });
  if (java.error || java.status !== 0) {
    throw new Error(
      "TLC and Apalache need Java 17 or newer on PATH (for example Temurin 21). " +
        "`pnpm formal:quick`, which `pnpm check` runs, needs no Java.",
    );
  }
}

/** Paths to the pinned TLC jar and Apalache launcher, fetching them if needed. */
export async function jvmTools() {
  requireJava();
  const [tlc, apalacheArchive] = await Promise.all([
    fetchPinned(pins.tlc),
    fetchPinned(pins.apalache),
  ]);
  const apalache = join(cache, pins.apalache.bin);
  if (!existsSync(apalache)) {
    const untar = spawnSync("tar", ["-xzf", apalacheArchive, "-C", cache]);
    if (untar.status !== 0) {
      throw new Error(`Extracting ${apalacheArchive} failed.`);
    }
  }
  return { tlc, apalache };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const { tlc, apalache } = await jvmTools();
  console.log(
    `TLC ${pins.tlc.version}: ${tlc}\nApalache ${pins.apalache.version}: ${apalache}`,
  );
}
