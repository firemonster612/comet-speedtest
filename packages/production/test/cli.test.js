import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { describe, test } from "node:test";

import { createMockContext, handleMockRequest } from "../bin/mock-endpoints.js";

// Requires a built @comet-speedtest/config; the package test script builds it first.
const cliPath = resolve(import.meta.dirname, "../bin/comet-speedtest.js");

function runCli(args) {
  return spawnSync(process.execPath, [cliPath, ...args], { encoding: "utf8" });
}

describe("help", () => {
  for (const args of [["--help"], ["-h"], ["help"], [], ["dev", "--help"]]) {
    test(`comet-speedtest ${args.join(" ")} prints usage`, () => {
      const { status, stdout } = runCli(args);

      assert.equal(status, 0);
      assert.match(stdout, /^Usage: comet-speedtest <command> \[options\]/);
      for (const entry of [
        "dev",
        "check",
        "build",
        "preview",
        "--host",
        "--port",
        "--root",
        "--mock",
      ]) {
        assert.ok(stdout.includes(`  ${entry} `), `help is missing ${entry}`);
      }
      assert.match(stdout, /--port <port> {3}Port for dev\/preview\. Default: 4173/);
      assert.match(stdout, /comet-speedtest dev --mock --port 5173/);
    });
  }

  test("unknown options point at --help", () => {
    const { status, stderr } = runCli(["dev", "--frobnicate"]);

    assert.equal(status, 1);
    assert.match(
      stderr,
      /Unknown option "--frobnicate"\. Run comet-speedtest --help\./,
    );
  });

  test("unknown commands point at --help", () => {
    const { status, stderr } = runCli(["deploy"]);

    assert.equal(status, 1);
    assert.match(stderr, /Unknown command "deploy"\. Run comet-speedtest --help\./);
  });
});

describe("dev --mock", () => {
  test("isolates external config and streams full downloads without leaking listeners", async () => {
    const root = await mkdtemp(resolve(tmpdir(), "comet-cli-mock-"));
    await mkdir(resolve(root, "public"), { recursive: true });
    await writeFile(
      resolve(root, "public/comet.config.json"),
      JSON.stringify({
        brand: { name: "Acme" },
        targets: {
          download: "https://prod.example.com/dl.bin",
          upload: "/custom/ul",
          latency: "/custom/ping",
        },
        targetProfiles: [
          {
            id: "iad",
            targets: {
              download: "https://iad.example.com/dl.bin",
              upload: "https://iad.example.com/ul",
            },
          },
        ],
        targetSelection: { strategy: "lowest-latency" },
        result: {
          submitUrl: "https://prod.example.com/submit",
          includeRawSamples: false,
        },
      }),
    );

    const mock = await createMockContext(root);
    assert.deepEqual(mock.paths, {
      download: "/speedtest/download/large.bin",
      upload: "/custom/ul",
      latency: "/custom/ping",
    });

    let maxCloseListeners = 0;
    let activeDownloadDone = Promise.resolve();
    const server = createServer(async (request, response) => {
      const url = new URL(request.url ?? "/", "http://127.0.0.1");
      if (url.pathname === mock.paths.download && request.method === "GET") {
        response.on("drain", () => {
          maxCloseListeners = Math.max(
            maxCloseListeners,
            response.listenerCount("close"),
          );
        });
      }
      const handlePromise = handleMockRequest(request, response, url.pathname, mock);
      if (url.pathname === mock.paths.download && request.method === "GET") {
        activeDownloadDone = handlePromise;
      }
      const handled = await handlePromise;
      if (!handled) {
        response.writeHead(404);
        response.end("Not found");
      }
    });

    const warnings = [];
    const onWarning = (warning) => warnings.push(warning);
    process.on("warning", onWarning);

    try {
      await new Promise((resolveListen) =>
        server.listen(0, "127.0.0.1", resolveListen),
      );
      const { port } = server.address();
      const base = `http://127.0.0.1:${port}`;

      const isolatedConfig = await (await fetch(`${base}/comet.config.json`)).json();
      assert.deepEqual(isolatedConfig.targets, mock.paths);
      assert.deepEqual(isolatedConfig.targetProfiles, []);
      assert.equal(isolatedConfig.targetSelection, null);
      assert.equal(isolatedConfig.result.submitUrl, null);
      assert.equal(isolatedConfig.brand.name, "Acme");

      const latency = await fetch(`${base}/custom/ping`, { method: "HEAD" });
      assert.equal(latency.status, 204);

      const downloadHead = await fetch(`${base}/speedtest/download/large.bin`, {
        method: "HEAD",
      });
      assert.equal(downloadHead.status, 200);
      assert.equal(
        downloadHead.headers.get("content-length"),
        String(64 * 1024 * 1024),
      );

      // Drain more than 2 MiB (>32 chunks) to verify backpressure does not leak close listeners.
      const controller = new AbortController();
      const download = await fetch(`${base}/speedtest/download/large.bin`, {
        signal: controller.signal,
      });
      assert.equal(download.status, 200);
      const reader = download.body.getReader();
      let received = 0;
      while (received < 2 * 1024 * 1024) {
        const chunk = await reader.read();
        if (chunk.done) {
          break;
        }
        received += chunk.value.byteLength;
      }
      controller.abort();
      await activeDownloadDone;
      assert.ok(received >= 2 * 1024 * 1024);
      assert.equal(warnings.length, 0, `Unexpected warnings: ${warnings.join(", ")}`);
      assert.ok(
        maxCloseListeners <= 2,
        `Expected <=2 close listeners during active drain, saw ${maxCloseListeners}`,
      );

      const upload = await fetch(`${base}/custom/ul`, {
        method: "POST",
        body: new Uint8Array(64 * 1024),
      });
      assert.equal(upload.status, 204);

      const badMethod = await fetch(`${base}/custom/ul`, { method: "DELETE" });
      assert.equal(badMethod.status, 405);
    } finally {
      process.off("warning", onWarning);
      server.close();
      await rm(root, { force: true, recursive: true });
    }
  });
});
