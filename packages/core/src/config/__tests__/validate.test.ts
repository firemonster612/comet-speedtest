import { describe, expect, it } from "vitest";

import { normalizeConfig, validateConfig } from "../index";

const minimal = {
  targets: {
    download: "/speedtest/download/large.bin",
    upload: "/speedtest/upload",
  },
};

describe("validateConfig", () => {
  it.each([
    [
      "malformed root sections",
      { ...minimal, brand: "Comet", content: null, test: "fast", result: false },
      ["brand", "content", "test", "result"],
    ],
    [
      "malformed nested test sections",
      {
        ...minimal,
        test: { download: "fast", upload: 4, sampling: [], latency: false },
      },
      ["test.download", "test.upload", "test.sampling", "test.latency"],
    ],
    [
      "malformed simple section fields",
      {
        ...minimal,
        $schema: 42,
        brand: { name: 12 },
        content: { title: 12 },
        result: { submitUrl: 42, includeRawSamples: "yes" },
      },
      [
        "$schema",
        "brand.name",
        "content.title",
        "result.submitUrl",
        "result.includeRawSamples",
      ],
    ],
    [
      "out-of-range sampling, transport, and reachability knobs",
      {
        targets: { download: "", upload: "/upload" },
        test: {
          download: { maxDurationMs: "fast", firstByteTimeoutMs: -1 },
          upload: {
            fallbackTransport: "fetch-stream",
            streamChunkSizeBytes: 0,
            maxDurationMs: -1,
            firstByteTimeoutMs: 999_999,
          },
          sampling: { intervalMs: 10, percentile: 200 },
          latency: { reachabilityCheck: "yes" },
        },
      },
      [
        "targets.download",
        "test.download.maxDurationMs",
        "test.download.firstByteTimeoutMs",
        "test.upload.fallbackTransport",
        "test.upload.streamChunkSizeBytes",
        "test.upload.maxDurationMs",
        "test.upload.firstByteTimeoutMs",
        "test.sampling.intervalMs",
        "test.sampling.percentile",
        "test.latency.reachabilityCheck",
      ],
    ],
    [
      "invalid test selection values",
      {
        ...minimal,
        test: {
          selection: {
            phases: ["upload", "upload", "packet-loss"],
            loadedLatency: { upload: "no" },
          },
        },
      },
      [
        "test.selection.phases.1",
        "test.selection.phases.2",
        "test.selection.loadedLatency.upload",
      ],
    ],
    [
      "wrong-type theme fields",
      {
        ...minimal,
        theme: {
          colorScheme: "night",
          primaryColor: 42,
          light: { textColor: false },
          dark: { borderColor: {} },
          fontFamily: [],
          radius: 8,
        },
      },
      [
        "theme.colorScheme",
        "theme.primaryColor",
        "theme.light.textColor",
        "theme.dark.borderColor",
        "theme.fontFamily",
        "theme.radius",
      ],
    ],
    [
      "non-object theme palette overrides",
      { ...minimal, theme: { dark: "auto" } },
      ["theme.dark"],
    ],
  ])("rejects %s", (_, input, expectedPaths) => {
    const result = validateConfig(input);
    expect(result.ok).toBe(false);
    expect(result.issues.map((issue) => issue.path)).toEqual(
      expect.arrayContaining(expectedPaths),
    );
  });

  it("reports unknown nested fields as non-fatal warnings", () => {
    const result = validateConfig({
      unknownRoot: true,
      targets: {
        download: "/download",
        upload: "/upload",
        unexpectedTarget: "/other",
      },
      theme: {
        light: { primaryColor: "#123456", shadowColor: "#000000" },
      },
      test: {
        sampling: { intervalMs: 500, unexpectedSamplingField: true },
      },
    });

    expect(result.ok).toBe(true);
    expect(result.unknownFields).toEqual(
      expect.arrayContaining([
        "unknownRoot",
        "targets.unexpectedTarget",
        "theme.light.shadowColor",
        "test.sampling.unexpectedSamplingField",
      ]),
    );
  });

  it("validates target profiles, duplicate ids, and forced selection requirements", () => {
    const invalid = validateConfig({
      ...minimal,
      targetProfiles: [
        {
          id: "nyc",
          targets: { download: "/nyc/download", upload: "/nyc/upload" },
          unknownProfileField: true,
        },
        {
          id: "nyc",
          targets: { download: "", upload: "/dup/upload", unknownTargetField: true },
        },
      ],
      targetSelection: { strategy: "forced", targetId: "missing" },
    });
    expect(invalid.ok).toBe(false);
    expect(invalid.issues.map((issue) => issue.path)).toEqual(
      expect.arrayContaining([
        "targetProfiles.1.id",
        "targetProfiles.1.targets.download",
        "targetSelection.targetId",
      ]),
    );
    expect(invalid.unknownFields).toEqual(
      expect.arrayContaining([
        "targetProfiles.0.unknownProfileField",
        "targetProfiles.1.targets.unknownTargetField",
      ]),
    );

    const missingId = validateConfig({
      ...minimal,
      targetProfiles: [
        { id: "nyc", targets: { download: "/nyc/download", upload: "/nyc/upload" } },
      ],
      targetSelection: { strategy: "forced" },
    });
    expect(missingId.ok).toBe(false);
    expect(missingId.issues.map((issue) => issue.path)).toContain(
      "targetSelection.targetId",
    );

    const noProfiles = validateConfig({
      ...minimal,
      targetSelection: { strategy: "forced", targetId: "lon" },
    });
    expect(noProfiles.ok).toBe(false);
    expect(noProfiles.issues.map((issue) => issue.path)).toContain(
      "targetSelection.targetId",
    );
  });

  it.each([
    ["a function", { onPick: () => "iad" }],
    [
      "an array with extra keys",
      { tags: Object.assign(["a"], { onPick: () => "iad" }) },
    ],
    [
      "a sparse array with an extra key",
      { tags: Object.assign(new Array(1), { extra: "x" }) },
    ],
    [
      "a cycle",
      (() => {
        const metadata: Record<string, unknown> = {};
        metadata.self = metadata;
        return metadata;
      })(),
    ],
  ])("rejects target profile metadata containing %s", (_, metadata) => {
    const validation = validateConfig({
      ...minimal,
      targetProfiles: [{ id: "iad", targets: minimal.targets, metadata }],
    });
    expect(validation.ok).toBe(false);
    expect(validation.issues).toContainEqual(
      expect.objectContaining({ path: "targetProfiles.0.metadata", severity: "error" }),
    );
  });

  it("accepts non-cyclic shared metadata objects and undefined fields", () => {
    const shared = { region: "us-east" };
    const validation = validateConfig({
      ...minimal,
      targetProfiles: [
        {
          id: "iad",
          targets: minimal.targets,
          metadata: { a: shared, b: [shared], optional: undefined },
        },
      ],
    });
    expect(validation.ok).toBe(true);
  });

  it("rejects unresolvable URLs in validateConfig and normalizeConfig", () => {
    const config = {
      targets: { download: "http://[", upload: "/upload", latency: "//[" },
      targetProfiles: [
        { id: "iad", targets: { download: "/download", upload: "http://[" } },
      ],
      result: { submitUrl: "https://[::1" },
    };

    const result = validateConfig(config);
    expect(result.ok).toBe(false);
    expect(result.issues.map((issue) => issue.path)).toEqual(
      expect.arrayContaining([
        "targets.download",
        "targets.latency",
        "targetProfiles.0.targets.upload",
        "result.submitUrl",
      ]),
    );
    expect(() =>
      normalizeConfig(config, { baseUrl: "https://speed.example.test/" }),
    ).toThrowError(
      expect.objectContaining({
        name: "RuntimeConfigError",
        code: "config-invalid",
        message: expect.stringContaining("targets.download") as string,
      }),
    );
  });

  it.each([
    ["javascript:alert(1)", false],
    ["data:text/html,hi", false],
    ["https://isp.example/", true],
    ["/home", true],
    ["", true],
  ])("brand.homeUrl %j is valid: %s", (homeUrl, ok) => {
    expect(validateConfig({ ...minimal, brand: { homeUrl } }).ok).toBe(ok);
  });
});
