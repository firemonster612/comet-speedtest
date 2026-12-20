import { describe, expect, it } from "vitest";

import { defaultRuntimeConfig, normalizeConfig } from "../index";

const minimal = {
  targets: {
    download: "/speedtest/download/large.bin",
    upload: "/speedtest/upload",
  },
};

describe("normalizeConfig", () => {
  it("fills defaults, sampling, reachability knobs, and relative URLs", () => {
    const normalized = normalizeConfig(minimal, {
      baseUrl: "https://speed.example.test/app/",
    });

    expect(normalized.test.download).toMatchObject({
      firstByteTimeoutMs: 3000,
    });
    expect(normalized.test.download.maxBytes).toBeUndefined();
    expect(normalized.test.upload.firstByteTimeoutMs).toBe(3000);
    expect(normalized.test.latency.idleRequests).toBe(5);
    expect(normalized.test.latency.reachabilityCheck).toBe(true);
    expect(normalized.test.sampling).toMatchObject({
      intervalMs: 500,
      warmupMs: 3000,
      minMeasuredMs: 500,
      capMs: 8000,
      stableBins: 3,
      tolerance: 0.007,
    });
    expect(normalized.test.selection).toEqual({
      phases: ["idle-latency", "download", "upload"],
      loadedLatency: { download: true, upload: true },
    });
    expect(normalized.targets).toEqual({
      download: ["https://speed.example.test/speedtest/download/large.bin"],
      upload: ["https://speed.example.test/speedtest/upload"],
      latency: "https://speed.example.test/speedtest/download/large.bin",
    });
    expect(normalized.targetProfiles).toEqual([]);
    expect(normalized.targetSelection).toBeNull();
  });

  it("resolves each worker URL and uses the first download for latency", () => {
    const targets = { download: ["/a", "https://other.test/b"], upload: ["/u", "/v"] };
    const config = normalizeConfig({ targets }, { baseUrl: "https://speed.test" });
    expect(config.targets).toEqual({
      download: ["https://speed.test/a", "https://other.test/b"],
      upload: ["https://speed.test/u", "https://speed.test/v"],
      latency: "https://speed.test/a",
    });
    expect(() => normalizeConfig({ targets: { ...targets, download: [] } })).toThrow();
    expect(() =>
      normalizeConfig({ targets: { ...targets, upload: ["/u", ""] } }),
    ).toThrow();
  });

  it.each([[], ["/d", "/d"], ["/d", "http://localhost/d"], ["http://["]])(
    "rejects empty, duplicate or invalid targets %j",
    (...urls) => {
      expect(() =>
        normalizeConfig({ targets: { ...minimal.targets, download: urls } }),
      ).toThrow();
    },
  );

  it("applies overrides for selection, reachability, and submit URLs", () => {
    const normalized = normalizeConfig(
      {
        ...minimal,
        result: { submitUrl: "/results" },
        test: {
          latency: { reachabilityCheck: false },
          download: { firstByteTimeoutMs: 0 },
          upload: { firstByteTimeoutMs: 8000 },
          selection: {
            phases: ["upload", "download"],
            loadedLatency: { upload: false },
          },
        },
      },
      { baseUrl: "https://x.test/app/" },
    );

    expect(normalized.result.submitUrl).toBe("https://x.test/results");
    expect(normalized.test.latency.idleRequests).toBe(5);
    expect(normalized.test.latency.reachabilityCheck).toBe(false);
    expect(normalized.test.download.firstByteTimeoutMs).toBe(0);
    expect(normalized.test.download.maxBytes).toBeUndefined();
    expect(normalized.test.upload.firstByteTimeoutMs).toBe(8000);
    expect(normalized.test.selection).toEqual({
      phases: ["download", "upload"],
      loadedLatency: { download: true, upload: false },
    });
  });

  it("normalizes explicit light/dark palettes and legacy flat theme shorthand", () => {
    const explicit = normalizeConfig({
      ...minimal,
      theme: {
        colorScheme: "system",
        light: {
          primaryColor: "#123456",
          backgroundColor: "#f8fafc",
          textColor: "#111827",
        },
        dark: {
          primaryColor: "#abcdef",
          backgroundColor: "#020617",
          textColor: "#f9fafb",
        },
      },
    });
    expect(explicit.theme.colorScheme).toBe("system");
    expect(explicit.theme.light).toMatchObject({
      primaryColor: "#123456",
      backgroundColor: "#f8fafc",
      surfaceColor: defaultRuntimeConfig.theme?.light?.surfaceColor,
      textColor: "#111827",
    });
    expect(explicit.theme.dark).toMatchObject({
      primaryColor: "#abcdef",
      backgroundColor: "#020617",
      surfaceColor: defaultRuntimeConfig.theme?.dark?.surfaceColor,
      textColor: "#f9fafb",
    });

    const flat = normalizeConfig({
      ...minimal,
      theme: {
        primaryColor: "#335577",
        accentColor: "#aa6633",
        backgroundColor: "#fafafa",
        dark: { backgroundColor: "#050505" },
      },
    });
    expect(flat.theme.light).toMatchObject({
      primaryColor: "#335577",
      accentColor: "#aa6633",
      backgroundColor: "#fafafa",
    });
    expect(flat.theme.dark).toMatchObject({
      primaryColor: "#335577",
      accentColor: "#aa6633",
      backgroundColor: "#050505",
    });
  });

  it("normalizes target profiles without mutating or freezing caller-owned metadata", () => {
    const metadata = { region: "east", tags: ["primary"] };
    const normalized = normalizeConfig(
      {
        ...minimal,
        targetProfiles: [
          {
            id: "nyc",
            label: "New York",
            metadata,
            targets: { download: "/nyc/download.bin", upload: "/nyc/upload" },
          },
          {
            id: "dal",
            targets: {
              download: ["https://dal.example.test/download.bin"],
              upload: ["https://dal.example.test/upload"],
              latency: "/dal/latency",
            },
          },
        ],
        targetSelection: { strategy: "forced", targetId: "dal" },
      },
      { baseUrl: "https://speed.example.test/app/" },
    );

    metadata.region = "west";
    metadata.tags.push("edited");

    expect(Object.isFrozen(normalized.targetProfiles[0]?.metadata)).toBe(true);
    expect(normalized.targetProfiles).toEqual([
      {
        id: "nyc",
        label: "New York",
        metadata: { region: "east", tags: ["primary"] },
        targets: {
          download: ["https://speed.example.test/nyc/download.bin"],
          upload: ["https://speed.example.test/nyc/upload"],
          latency: "https://speed.example.test/nyc/download.bin",
        },
      },
      {
        id: "dal",
        targets: {
          download: ["https://dal.example.test/download.bin"],
          upload: ["https://dal.example.test/upload"],
          latency: "https://speed.example.test/dal/latency",
        },
      },
    ]);
    expect(normalized.targetSelection).toEqual({ strategy: "forced", targetId: "dal" });
  });

  it("keeps defaults for fields set to undefined", () => {
    const normalized = normalizeConfig({
      ...minimal,
      test: { download: { workers: undefined } },
    } as typeof minimal);
    expect(normalized.test.download.workers).toBeUndefined();
  });

  it("strips unknown fields from normalized output and throws config-invalid on bad values", () => {
    const normalized = normalizeConfig({
      ...minimal,
      test: { sampling: { intervalMs: 500, unexpectedSamplingField: true } },
    } as typeof minimal);
    expect(normalized.diagnostics.unknownFields).toContain(
      "test.sampling.unexpectedSamplingField",
    );
    expect(
      "unexpectedSamplingField" in
        (normalized.test.sampling as unknown as Record<string, unknown>),
    ).toBe(false);

    expect(() =>
      normalizeConfig({
        targets: { download: "", upload: "/upload" },
        test: { sampling: { tolerance: 120 } },
      }),
    ).toThrowError(
      expect.objectContaining({
        code: "config-invalid",
        diagnostics: expect.objectContaining({
          validation: expect.objectContaining({
            issues: expect.arrayContaining([
              expect.objectContaining({ path: "targets.download" }),
              expect.objectContaining({ path: "test.sampling.tolerance" }),
            ]) as unknown[],
          }),
        }),
      }),
    );
  });
});
