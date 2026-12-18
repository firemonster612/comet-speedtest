import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const mockDownloadBytes = 64 * 1024 * 1024;
const mockDownloadChunk = Buffer.alloc(64 * 1024, 0x5a);
const defaultMockPaths = {
  download: "/speedtest/download/large.bin",
  upload: "/speedtest/upload",
  latency: "/speedtest/latency",
};

export async function resolveMockPaths(root) {
  try {
    const raw = JSON.parse(
      await readFile(resolve(root, "public/comet.config.json"), "utf8"),
    );
    const targets = raw?.targets ?? {};
    return {
      download: pathnameOf(targets.download) ?? defaultMockPaths.download,
      upload: pathnameOf(targets.upload) ?? defaultMockPaths.upload,
      latency:
        pathnameOf(targets.latency) ??
        pathnameOf(targets.download) ??
        defaultMockPaths.latency,
    };
  } catch {
    return { ...defaultMockPaths };
  }
}

function pathnameOf(value) {
  if (typeof value !== "string" || !value.startsWith("/")) {
    return null;
  }
  return new URL(value, "http://localhost").pathname;
}

export async function handleMockRequest(request, response, pathname, mockPaths) {
  const isLatency = pathname === mockPaths.latency;
  const isDownload = pathname === mockPaths.download;
  const isUpload = pathname === mockPaths.upload;
  if (!isLatency && !isDownload && !isUpload) {
    return false;
  }

  const method = request.method ?? "GET";
  if (method === "OPTIONS") {
    response.writeHead(204, {
      allow: "GET, HEAD, POST, OPTIONS",
      "cache-control": "no-store",
    });
    response.end();
    return true;
  }

  if (isUpload && (method === "POST" || method === "PUT")) {
    for await (const _chunk of request) {
      // Drain upload stream completely before responding.
    }
    response.writeHead(204, { "cache-control": "no-store" });
    response.end();
    return true;
  }

  if (isUpload && method === "HEAD") {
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
    let remaining = mockDownloadBytes;
    while (remaining > 0 && !response.destroyed && !response.writableEnded) {
      const chunk =
        remaining >= mockDownloadChunk.length
          ? mockDownloadChunk
          : mockDownloadChunk.subarray(0, remaining);
      remaining -= chunk.length;
      if (!response.write(chunk)) {
        await new Promise((resolveDrain) => {
          response.once("drain", resolveDrain);
          response.once("close", resolveDrain);
        });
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
