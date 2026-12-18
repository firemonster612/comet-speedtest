import { normalizeConfig } from "@comet-speedtest/config";
import { afterEach, describe, expect, it, vi } from "vitest";

import { detectCapabilities } from "../capabilities";
import { resolveTransports } from "../registry";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("detectCapabilities", () => {
  it("reports request streaming support when Request reads duplex and sets no Content-Type", () => {
    expect(detectCapabilities().fetchRequestStreaming).toBe(true);
  });

  it("rejects a Request that ignores duplex and stringifies the stream body", () => {
    class StringifyingRequest {
      readonly headers = new Headers({ "Content-Type": "text/plain;charset=UTF-8" });
    }
    vi.stubGlobal("Request", StringifyingRequest);

    expect(detectCapabilities().fetchRequestStreaming).toBe(false);
  });

  it("detects full browser capabilities from stubbed globals", () => {
    class MockRequest {
      readonly headers = new Headers();

      constructor(_url: string, init?: RequestInit & { duplex?: string }) {
        if (init?.duplex !== "half") {
          throw new Error("missing duplex");
        }
      }
    }
    class MockResponse {
      body = {};
    }
    vi.stubGlobal("ReadableStream", class {});
    vi.stubGlobal("Request", MockRequest);
    vi.stubGlobal("XMLHttpRequest", class {});
    vi.stubGlobal("Worker", class {});
    vi.stubGlobal("AbortController", class {});
    vi.stubGlobal("Response", MockResponse);

    expect(detectCapabilities()).toEqual({
      fetchResponseStreaming: true,
      fetchRequestStreaming: true,
      xhrUpload: true,
      workers: true,
      abortController: true,
    });
  });
});

describe("resolveTransports", () => {
  const baseConfig = normalizeConfig({ targets: { download: "/d", upload: "/u" } });
  const noFetchUpload = {
    fetchResponseStreaming: true,
    fetchRequestStreaming: false,
    xhrUpload: true,
    workers: true,
    abortController: true,
  };

  it("falls back to xhr-chunked for auto and explicit fetch-stream when unsupported", () => {
    expect(resolveTransports(baseConfig, noFetchUpload)).toMatchObject({
      actual: { upload: "xhr-chunked" },
      fallbackReasons: [
        "auto selected xhr-chunked because fetch upload streaming is unavailable",
      ],
    });
    expect(
      resolveTransports(
        normalizeConfig({
          targets: { download: "/d", upload: "/u" },
          test: { upload: { transport: "fetch-stream", allowFallback: true } },
        }),
        noFetchUpload,
      ),
    ).toMatchObject({
      actual: { upload: "xhr-chunked" },
      fallbackReasons: ["fetch upload streaming unsupported; fell back to xhr-chunked"],
    });
  });

  it("enforces required capabilities only for selected phases", () => {
    expect(() =>
      resolveTransports(baseConfig, { ...noFetchUpload, workers: false }),
    ).toThrow("Web Workers are required");
    expect(() =>
      resolveTransports(baseConfig, {
        ...noFetchUpload,
        fetchResponseStreaming: false,
      }),
    ).toThrow("Fetch response streaming is required");
    expect(
      resolveTransports(
        baseConfig,
        { ...noFetchUpload, fetchResponseStreaming: false },
        { phases: ["upload"] },
      ),
    ).toMatchObject({
      actual: { download: null, upload: "xhr-chunked" },
      requested: { download: null, upload: "auto" },
    });
  });
});
