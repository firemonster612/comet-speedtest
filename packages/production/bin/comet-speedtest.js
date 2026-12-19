#!/usr/bin/env node
import { createReadStream } from "node:fs";
import { access, cp, readFile, rm, stat } from "node:fs/promises";
import { createServer } from "node:http";
import { dirname, extname, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

import { validateConfig } from "@comet-speedtest/config";

import { handleMockRequest, readMockContext } from "./mock-endpoints.js";

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const bundledAppDir = resolve(packageRoot, "dist-app");

const mimeTypes = new Map([
  [".css", "text/css; charset=utf-8"],
  [".html", "text/html; charset=utf-8"],
  [".ico", "image/x-icon"],
  [".js", "text/javascript; charset=utf-8"],
  [".json", "application/json; charset=utf-8"],
  [".mjs", "text/javascript; charset=utf-8"],
  [".map", "application/json; charset=utf-8"],
  [".png", "image/png"],
  [".svg", "image/svg+xml"],
  [".txt", "text/plain; charset=utf-8"],
  [".wasm", "application/wasm"],
  [".webp", "image/webp"],
  [".woff", "font/woff"],
  [".woff2", "font/woff2"],
]);

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});

async function main() {
  const { command, options } = parseArgs(process.argv.slice(2));
  const root = resolve(options.root ?? process.cwd());
  if (options.mock && command !== "dev" && command !== "help") {
    throw new Error("--mock is only supported with the dev command.");
  }

  switch (command) {
    case "build":
      await build(root);
      return;
    case "check":
      await check(root);
      return;
    case "dev":
      await checkBundledApp();
      await serve({
        host: options.host ?? (options.mock ? "127.0.0.1" : "0.0.0.0"),
        port: Number(options.port ?? 4173),
        roots: [resolve(root, "public"), bundledAppDir],
        mockRoot: options.mock ? root : null,
      });
      return;
    case "preview":
      await serve({
        host: options.host ?? "0.0.0.0",
        port: Number(options.port ?? 4173),
        roots: [resolve(root, "dist")],
        mockRoot: null,
      });
      return;
    case "help":
      printHelp();
      return;
    default:
      throw new Error(`Unknown command "${command}". Run comet-speedtest --help.`);
  }
}

function parseArgs(args) {
  const options = {};
  let command = "help";
  let helpRequested = false;
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === "--help" || arg === "-h") {
      helpRequested = true;
      continue;
    }
    // `pnpm dev:mock -- --port 5000` forwards the separator itself.
    if (arg === "--") {
      continue;
    }
    if (!arg.startsWith("-") && command === "help") {
      command = arg;
      continue;
    }
    if (arg === "--mock") {
      options.mock = true;
      continue;
    }
    if (arg === "--host" || arg === "--port" || arg === "--root") {
      const value = args[index + 1];
      if (!value) {
        throw new Error(`${arg} requires a value.`);
      }
      options[arg.slice(2)] = value;
      index += 1;
      continue;
    }
    if (arg.startsWith("-")) {
      throw new Error(`Unknown option "${arg}". Run comet-speedtest --help.`);
    }
  }
  return { command: helpRequested ? "help" : command, options };
}

async function build(root) {
  await check(root);
  await checkBundledApp();

  const publicDir = resolve(root, "public");
  const distDir = resolve(root, "dist");
  await rm(distDir, { force: true, recursive: true });
  await cp(bundledAppDir, distDir, { recursive: true });
  await cp(publicDir, distDir, { recursive: true });
  console.log(`Built Comet production app at ${distDir}`);
}

async function check(root) {
  const publicDir = resolve(root, "public");
  const configPath = resolve(publicDir, "comet.config.json");
  await assertDirectory(publicDir, "Missing public directory.");
  await assertFile(configPath, "Missing public/comet.config.json.");

  let parsed;
  try {
    parsed = JSON.parse(await readFile(configPath, "utf8"));
  } catch (error) {
    throw new Error(
      `Invalid public/comet.config.json: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }

  const result = validateConfig(parsed);
  if (!result.ok) {
    for (const issue of result.issues) {
      console.error(`${issue.path}: ${issue.message}`);
    }
    throw new Error("public/comet.config.json is invalid.");
  }

  for (const field of result.unknownFields) {
    console.warn(`Unknown config field: ${field}`);
  }
  console.log("public/comet.config.json is valid.");
}

async function serve({ host, port, roots, mockRoot }) {
  for (const root of roots) {
    await assertDirectory(root, `Missing static directory: ${root}`);
  }
  let hintedMock = false;
  const maybeHintMock = (pathname) => {
    if (!mockRoot && !hintedMock && pathname.startsWith("/speedtest/")) {
      hintedMock = true;
      console.warn(
        'Hint: speed test endpoints are not served by default. Run "comet-speedtest dev --mock" for local loopback endpoints.',
      );
    }
  };

  const server = createServer(async (request, response) => {
    try {
      const url = new URL(request.url ?? "/", `http://${request.headers.host}`);
      if (
        mockRoot &&
        (await handleMockRequest(request, response, url.pathname, mockRoot))
      ) {
        return;
      }

      if (request.method !== "GET" && request.method !== "HEAD") {
        maybeHintMock(url.pathname);
        response.writeHead(405);
        response.end("Method not allowed");
        return;
      }

      const file = await findStaticFile(roots, url.pathname);
      if (!file) {
        maybeHintMock(url.pathname);
        response.writeHead(404);
        response.end("Not found");
        return;
      }

      response.writeHead(200, {
        "content-type": mimeTypes.get(extname(file)) ?? "application/octet-stream",
      });
      if (request.method === "HEAD") {
        response.end();
        return;
      }
      createReadStream(file).pipe(response);
    } catch (error) {
      if (!response.headersSent) {
        response.writeHead(500);
        response.end(error instanceof Error ? error.message : String(error));
      } else {
        response.destroy();
      }
    }
  });

  await new Promise((resolveServer) => {
    server.listen(port, host, resolveServer);
  });
  const address = server.address();
  const actualPort = typeof address === "object" && address ? address.port : port;
  console.log(`Comet production app running at http://${host}:${actualPort}/`);
  if (mockRoot) {
    try {
      const { paths } = await readMockContext(mockRoot);
      console.log(
        `Local mock endpoints active (external targets & result submission disabled): download=${paths.download} upload=${paths.upload} latency=${paths.latency}`,
      );
    } catch (error) {
      console.error(error instanceof Error ? error.message : String(error));
    }
  }
}

async function findStaticFile(roots, pathname) {
  const decoded = decodeURIComponent(pathname);
  const normalized = decoded === "/" ? "/index.html" : decoded;
  for (const root of roots) {
    const candidate = resolve(root, `.${normalized}`);
    if (!isInside(root, candidate)) {
      continue;
    }
    if (await isFile(candidate)) {
      return candidate;
    }
  }
  if (!extname(normalized)) {
    for (const root of roots) {
      const fallback = resolve(root, "index.html");
      if (await isFile(fallback)) {
        return fallback;
      }
    }
  }
  return null;
}

function isInside(root, candidate) {
  const path = relative(root, candidate);
  return path === "" || (!path.startsWith("..") && !path.includes(`..${sep}`));
}

async function checkBundledApp() {
  await assertDirectory(
    bundledAppDir,
    "Missing bundled production app. Rebuild @comet-speedtest/production.",
  );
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

async function assertFile(path, message) {
  try {
    await access(path);
  } catch {
    throw new Error(message);
  }
}

async function isFile(path) {
  try {
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}

function printHelp() {
  console.log(`Usage: comet-speedtest <command> [options]

Commands:
  dev       Serve the bundled production app overlaid with ./public
  check     Validate the structure of ./public/comet.config.json
  build     Check, then build static files into ./dist
  preview   Serve ./dist
  help      Show this help (also -h, --help)

Options:
  --host <host>   Host for dev/preview. Default: 0.0.0.0 (127.0.0.1 with --mock)
  --port <port>   Port for dev/preview. Default: 4173
  --root <path>   Project root. Default: current directory
  --mock          Serve isolated local speed test endpoints in dev mode

dev and preview serve static files by default. Pass --mock to dev to test the UI
locally against loopback endpoints before pointing comet.config.json at a real
server. check never contacts the endpoints.

Example:
  comet-speedtest dev --mock --port 5173 --root ./my-speedtest`);
}
