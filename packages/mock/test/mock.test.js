import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { describe, test } from "node:test";
import { setImmediate as nextMacrotask } from "node:timers/promises";

import {
  cometMockEndpoints,
  handleMockRequest,
  readMockContext,
} from "../src/index.js";

describe("mock endpoints", () => {
  test("isolates external config and streams full downloads without leaking listeners", async () => {
    const root = await mkdtemp(resolve(tmpdir(), "comet-mock-"));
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

    const mock = await readMockContext(root);
    assert.deepEqual(mock.paths, {
      download: "/speedtest/download/large.bin",
      upload: "/custom/ul",
      uploadReceipts: "/speedtest/upload/receipts",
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
      const handlePromise = handleMockRequest(request, response, url.pathname, root);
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

      for (const method of ["HEAD", "GET"]) {
        const uploadProbe = await fetch(`${base}/custom/ul`, { method });
        assert.equal(uploadProbe.status, 204);
      }

      const receipts = base + mock.paths.uploadReceipts + "?cometTest=";
      for (const id of ["bad", "A".repeat(21) + "B"]) {
        assert.equal((await fetch(receipts + id)).status, 400);
      }
      const id = "A".repeat(22);
      const unknown = await fetch(receipts + id);
      assert.equal(unknown.status, 404);
      assert.equal(await unknown.text(), "");
      const upload = await fetch(`${base}/custom/ul?cometTest=${id}`, {
        method: "POST",
        body: new Uint8Array(64 * 1024),
      });
      assert.equal(upload.status, 204);
      const receipt = await fetch(receipts + id);
      assert.equal(receipt.headers.get("cache-control"), "no-store");
      const { bytes, serverMs, nowMs } = await receipt.json();
      assert.equal(bytes, 65536);
      assert.ok(serverMs <= nowMs);

      const badMethod = await fetch(`${base}/custom/ul`, { method: "DELETE" });
      assert.equal(badMethod.status, 405);
    } finally {
      process.off("warning", onWarning);
      server.close();
      await rm(root, { force: true, recursive: true });
    }
  });

  test("re-reads comet.config.json per request and returns 500 on malformed JSON", async () => {
    const root = await mkdtemp(resolve(tmpdir(), "comet-mock-reload-"));
    const configPath = resolve(root, "public/comet.config.json");
    await mkdir(resolve(root, "public"), { recursive: true });
    await writeFile(configPath, JSON.stringify({ brand: { name: "Before" } }));

    let middleware;
    const plugin = cometMockEndpoints();
    assert.equal(plugin.apply, "serve");
    plugin.configResolved({ root });
    const logged = [];
    plugin.configureServer({
      config: { root, logger: { info: (message) => logged.push(message) } },
      middlewares: {
        use(fn) {
          middleware = fn;
        },
      },
    });

    const server = createServer((request, response) => {
      middleware(request, response, () => {
        response.writeHead(404);
        response.end("Not found");
      });
    });

    const errors = [];
    const originalError = console.error;
    console.error = (...args) => errors.push(args.join(" "));

    try {
      await new Promise((resolveListen) =>
        server.listen(0, "127.0.0.1", resolveListen),
      );
      const { port } = server.address();
      const base = `http://127.0.0.1:${port}`;

      assert.deepEqual(logged, [
        "Comet mock endpoints: speed test targets served locally; target profiles and result submission disabled.",
      ]);
      const first = await (await fetch(`${base}/comet.config.json`)).json();
      assert.equal(first.brand.name, "Before");

      await writeFile(
        configPath,
        JSON.stringify({
          brand: { name: "After" },
          targets: { upload: "/live/upload" },
        }),
      );
      const second = await (await fetch(`${base}/comet.config.json`)).json();
      assert.equal(second.brand.name, "After");
      const liveUploadProbe = await fetch(`${base}/live/upload`, { method: "GET" });
      assert.equal(liveUploadProbe.status, 204);

      await writeFile(configPath, "{not valid json");
      const malformed = await fetch(`${base}/comet.config.json`);
      assert.equal(malformed.status, 500);
      assert.match(await malformed.text(), /Invalid .*comet\.config\.json/);
      assert.equal(errors.length, 1);
      assert.match(errors[0], /Invalid .*comet\.config\.json/);

      const unrelated = await fetch(`${base}/index.html`);
      assert.equal(unrelated.status, 404);
    } finally {
      console.error = originalError;
      server.close();
      await rm(root, { force: true, recursive: true });
    }
  });

  test("a receipt counts bytes before an aborted upload finishes", async () => {
    const root = await mkdtemp(resolve(tmpdir(), "comet-mock-abort-"));
    let middleware;
    cometMockEndpoints({ root }).configureServer({
      config: { root, logger: { info() {} } },
      middlewares: {
        use(fn) {
          middleware = fn;
        },
      },
    });
    const nextCalls = [];
    let serverRequestClosed;
    const closed = new Promise((resolveClosed) => {
      serverRequestClosed = resolveClosed;
    });
    const server = createServer((request, response) => {
      if (request.method === "POST") request.once("close", serverRequestClosed);
      middleware(request, response, (error) => nextCalls.push(error));
    });

    try {
      await new Promise((resolveListen) =>
        server.listen(0, "127.0.0.1", resolveListen),
      );
      const client = httpRequest({
        host: "127.0.0.1",
        port: server.address().port,
        path: "/speedtest/upload?cometTest=BBBBBBBBBBBBBBBBBBBBBA",
        method: "POST",
        headers: { "content-length": String(1024 * 1024) },
      });
      client.on("error", () => {});
      client.write(new Uint8Array(64 * 1024));
      const url = `http://127.0.0.1:${server.address().port}/speedtest/upload/receipts?cometTest=BBBBBBBBBBBBBBBBBBBBBA`;
      let bytes = 0;
      for (let attempt = 0; attempt < 20 && bytes < 65536; attempt++) {
        const response = await fetch(url);
        if (response.ok) bytes = (await response.json()).bytes;
      }
      client.destroy();
      await closed;
      await nextMacrotask();

      assert.equal(bytes, 65536);
      assert.deepEqual(nextCalls, []);
    } finally {
      server.close();
      await rm(root, { force: true, recursive: true });
    }
  });
});
