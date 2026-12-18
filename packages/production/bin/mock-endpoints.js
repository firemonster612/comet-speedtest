import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const mockDownloadChunks = 1024;
const mockDownloadChunk = Buffer.alloc(64 * 1024, 0x5a);
const mockDownloadBytes = mockDownloadChunks * mockDownloadChunk.length;
const defaultMockPaths = {
  download: "/speedtest/download/large.bin",
  upload: "/speedtest/upload",
  latency: "/speedtest/latency",
};

export async function createMockContext(root) {
  let raw = {};
  try {
    raw = JSON.parse(await readFile(resolve(root, "public/comet.config.json"), "utf8"));
  } catch {
    // Missing or unreadable config falls back to default mock paths.
  }
  const targets = raw?.targets ?? {};
  const paths = {
    download: pathnameOf(targets.download) ?? defaultMockPaths.download,
    upload: pathnameOf(targets.upload) ?? defaultMockPaths.upload,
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

export async function handleMockRequest(request, response, pathname, mock) {
  const method = request.method ?? "GET";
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
  if (!isLatency && !isDownload && !isUpload) {
    return false;
  }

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
