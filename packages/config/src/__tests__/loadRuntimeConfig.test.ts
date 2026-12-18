import { afterEach, describe, expect, it, vi } from "vitest";

import { loadRuntimeConfig, RuntimeConfigError } from "../index";

const minimal = {
  targets: {
    download: "/speedtest/download/large.bin",
    upload: "/speedtest/upload",
  },
};

describe("loadRuntimeConfig", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("loads runtime JSON through the fetch contract", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify(minimal), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );

    const loaded = await loadRuntimeConfig({
      url: "https://speed.example.test/comet.config.json",
    });

    expect(loaded.targets.download).toBe("/speedtest/download/large.bin");
    expect(fetch).toHaveBeenCalledWith(
      "https://speed.example.test/comet.config.json",
      expect.objectContaining({ headers: { accept: "application/json" } }),
    );
  });

  it("surfaces invalid JSON, HTTP errors, and network failures as config-load-failed", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response("<!doctype html>", {
        status: 200,
        headers: { "content-type": "text/html" },
      }),
    );
    await expect(
      loadRuntimeConfig({ url: "https://speed.example.test/comet.config.json" }),
    ).rejects.toMatchObject({
      code: "config-load-failed",
      recoverable: true,
    });

    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(null, { status: 404 }),
    );
    await expect(loadRuntimeConfig({ url: "/missing.json" })).rejects.toMatchObject({
      code: "config-load-failed",
      diagnostics: { status: 404, url: "/missing.json" },
    });

    const networkError = new TypeError("Failed to fetch");
    vi.spyOn(globalThis, "fetch").mockRejectedValueOnce(networkError);
    const loading = loadRuntimeConfig({ url: "/comet.config.json" });
    await expect(loading).rejects.toBeInstanceOf(RuntimeConfigError);
    await expect(loading).rejects.toMatchObject({
      code: "config-load-failed",
      cause: networkError,
      diagnostics: { url: "/comet.config.json" },
    });
  });

  it("rethrows caller aborts during fetch or body parsing without wrapping", async () => {
    const fetchController = new AbortController();
    const abortError = new DOMException("Aborted", "AbortError");
    vi.spyOn(globalThis, "fetch").mockImplementationOnce(async () => {
      fetchController.abort();
      throw abortError;
    });
    await expect(loadRuntimeConfig({ signal: fetchController.signal })).rejects.toBe(
      abortError,
    );

    const bodyController = new AbortController();
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce({
      ok: true,
      json: async () => {
        bodyController.abort();
        throw abortError;
      },
    } as unknown as Response);
    await expect(loadRuntimeConfig({ signal: bodyController.signal })).rejects.toBe(
      abortError,
    );
  });
});
