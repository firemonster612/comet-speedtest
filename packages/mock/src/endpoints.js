import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const mockDownloadChunks = 1024;
const mockDownloadChunk = Buffer.alloc(64 * 1024, 0x5a);
const mockDownloadBytes = mockDownloadChunks * mockDownloadChunk.length;
const defaultMockPaths = {
  download: "/speedtest/download/large.bin",
  upload: "/speedtest/upload",
  uploadReceipts: "/speedtest/upload/receipts",
  latency: "/speedtest/latency",
};

// Map insertion order tracks the most recent read across all upload ports.
const receipts = new Map();

function receiptFor(id, now) {
  const receipt = receipts.get(id);
  if (receipt && now - receipt.serverMs >= 120_000) {
    receipts.delete(id);
    return undefined;
  }
  return receipt;
}

function recordBytes(id, bytes) {
  const serverMs = performance.now();
  const previous = receiptFor(id, serverMs);
  receipts.delete(id);
  if (receipts.size >= 4096) receipts.delete(receipts.keys().next().value);
  receipts.set(id, { bytes: (previous?.bytes ?? 0) + bytes, serverMs });
}

export async function readMockContext(root) {
  const configPath = resolve(root, "public/comet.config.json");
  let raw = {};
  try {
    const parsed = JSON.parse(await readFile(configPath, "utf8"));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("Expected a JSON object.");
    }
    raw = parsed;
  } catch (error) {
    if (error?.code !== "ENOENT") {
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(`Invalid ${configPath}: ${message}`, { cause: error });
    }
  }
  const targets = raw?.targets ?? {};
  const paths = {
    download: pathnameOf(targets.download) ?? defaultMockPaths.download,
    upload: pathnameOf(targets.upload) ?? defaultMockPaths.upload,
    uploadReceipts:
      pathnameOf(targets.uploadReceipts) ?? defaultMockPaths.uploadReceipts,
    latency:
      pathnameOf(targets.latency) ??
      pathnameOf(targets.download) ??
      defaultMockPaths.latency,
  };
  const isolatedConfig = {
    ...raw,
    targets: { ...paths },
    targetProfiles: [],
    targetSelection: null,
    result: {
      ...(raw?.result && typeof raw.result === "object" ? raw.result : {}),
      submitUrl: null,
    },
  };
  return {
    paths,
    configJson: `${JSON.stringify(isolatedConfig, null, 2)}\n`,
  };
}

function pathnameOf(value) {
  if (typeof value !== "string" || !value.startsWith("/")) {
    return null;
  }
  return new URL(value, "http://localhost").pathname;
}

export async function handleMockRequest(request, response, pathname, root) {
  const method = request.method ?? "GET";
  let mock;
  try {
    mock = await readMockContext(root);
  } catch (error) {
    if (pathname === "/comet.config.json" && (method === "GET" || method === "HEAD")) {
      const message = error instanceof Error ? error.message : String(error);
      console.error(message);
      response.writeHead(500, {
        "content-type": "text/plain; charset=utf-8",
        "cache-control": "no-store",
      });
      response.end(method === "HEAD" ? undefined : message);
      return true;
    }
    return false;
  }

  if (pathname === "/comet.config.json" && (method === "GET" || method === "HEAD")) {
    response.writeHead(200, {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    });
    response.end(method === "HEAD" ? undefined : mock.configJson);
    return true;
  }

  const { paths } = mock;
  const isLatency = pathname === paths.latency;
  const isDownload = pathname === paths.download;
  const isUpload = pathname === paths.upload;
  const isReceipt = pathname === paths.uploadReceipts;
  if (!isLatency && !isDownload && !isUpload && !isReceipt) {
    return false;
  }

  if (method === "OPTIONS") {
    response.writeHead(204, {
      allow: "GET, HEAD, POST, PUT, OPTIONS",
      "cache-control": "no-store",
    });
    response.end();
    return true;
  }

  const id = new URL(request.url, "http://localhost").searchParams.get("cometTest");
  if (
    (isReceipt || (isUpload && id !== null)) &&
    !/^[A-Za-z0-9_-]{21}[AQgw]$/.test(id)
  ) {
    response.writeHead(400, { "cache-control": "no-store" });
    response.end();
    return true;
  }
  if (isReceipt && method === "GET") {
    const nowMs = performance.now();
    const receipt = receiptFor(id, nowMs);
    response.writeHead(receipt ? 200 : 404, {
      "cache-control": "no-store",
      "content-type": "application/json",
    });
    response.end(receipt ? JSON.stringify({ ...receipt, nowMs }) : undefined);
    return true;
  }

  if (isUpload && (method === "POST" || method === "PUT")) {
    try {
      for await (const chunk of request) {
        if (id) recordBytes(id, chunk.length);
      }
    } catch {
      // The client aborted the upload (workers cancel in-flight POSTs): nobody to answer.
      return true;
    }
    response.writeHead(204, { "cache-control": "no-store" });
    response.end();
    return true;
  }

  if (isUpload && (method === "HEAD" || (method === "GET" && !isDownload))) {
    response.writeHead(204, { "cache-control": "no-store" });
    response.end();
    return true;
  }

  if (isLatency && (method === "HEAD" || (method === "GET" && !isDownload))) {
    const abort = new AbortController();
    request.once("close", () => abort.abort());
    try {
      await delay(12, undefined, { signal: abort.signal });
    } catch {
      return true;
    }
    response.writeHead(204, { "cache-control": "no-store" });
    response.end();
    return true;
  }

  if (isDownload && method === "HEAD") {
    response.writeHead(200, {
      "content-type": "application/octet-stream",
      "content-length": String(mockDownloadBytes),
      "cache-control": "no-store",
    });
    response.end();
    return true;
  }

  if (isDownload && method === "GET") {
    response.writeHead(200, {
      "content-type": "application/octet-stream",
      "content-length": String(mockDownloadBytes),
      "cache-control": "no-store",
    });
    for (let index = 0; index < mockDownloadChunks; index += 1) {
      if (response.destroyed || response.writableEnded) {
        break;
      }
      if (!response.write(mockDownloadChunk)) {
        await waitForDrainOrClose(response);
      }
    }
    if (!response.destroyed && !response.writableEnded) {
      response.end();
    }
    return true;
  }

  response.writeHead(405, { "cache-control": "no-store" });
  response.end("Method not allowed");
  return true;
}

function waitForDrainOrClose(response) {
  return new Promise((resolveWait) => {
    const done = () => {
      response.off("drain", done);
      response.off("close", done);
      resolveWait();
    };
    response.once("drain", done);
    response.once("close", done);
  });
}
