import { describe, expect, it } from "vitest";

import { exportConfig, normalizeConfig } from "../index";
import { buildRuntimeConfigJsonSchema } from "../jsonSchema";
import { runtimeSectionKeys, themePaletteKeys, themeStyleKeys } from "../runtimeSchema";
import { testFieldSchema } from "../schema";

const minimal = {
  targets: {
    download: "/speedtest/download/large.bin",
    upload: "/speedtest/upload",
  },
};

describe("exportConfig", () => {
  it("preserves relative URLs on runtime drafts and strips diagnostics on normalized config", () => {
    const draft = JSON.parse(exportConfig(minimal));
    expect(draft.targets).toEqual(minimal.targets);

    const normalized = normalizeConfig(
      {
        ...minimal,
        targetProfiles: [
          { id: "nyc", targets: { download: "/nyc/download", upload: "/nyc/upload" } },
        ],
        targetSelection: { strategy: "lowest-latency" },
      },
      { baseUrl: "https://x.test/" },
    );
    const exported = JSON.parse(exportConfig(normalized));
    expect(exported.diagnostics).toBeUndefined();
    expect(exported.targets.download).toEqual([
      "https://x.test/speedtest/download/large.bin",
    ]);
    expect(exported.targetProfiles[0].targets.download).toEqual([
      "https://x.test/nyc/download",
    ]);
    expect(exported.targetSelection).toEqual({ strategy: "lowest-latency" });
  });
});

describe("buildRuntimeConfigJsonSchema", () => {
  it("matches runtime validator fields, bounds, and targetSelection rules", () => {
    const schema = buildRuntimeConfigJsonSchema() as {
      $schema: string;
      required: string[];
      properties: Record<string, Record<string, unknown>>;
    };
    expect(schema.$schema).toBe("http://json-schema.org/draft-07/schema#");
    expect(schema.required).toEqual(["targets"]);
    expect(Object.keys(schema.properties).sort()).toEqual(
      [
        "$schema",
        "brand",
        "theme",
        "content",
        "targets",
        "targetProfiles",
        "targetSelection",
        "test",
        "result",
      ].sort(),
    );

    const propKeys = (node: Record<string, unknown>) =>
      Object.keys((node.properties as Record<string, unknown>) ?? {}).sort();
    expect(propKeys(schema.properties.brand!)).toEqual(
      runtimeSectionKeys("brand").sort(),
    );
    expect(propKeys(schema.properties.content!)).toEqual(
      runtimeSectionKeys("content").sort(),
    );
    expect(propKeys(schema.properties.result!)).toEqual(
      runtimeSectionKeys("result").sort(),
    );
    expect(propKeys(schema.properties.theme!)).toEqual(
      ["colorScheme", "light", "dark", ...themePaletteKeys, ...themeStyleKeys].sort(),
    );
    const themeProps = schema.properties.theme!.properties as Record<
      string,
      Record<string, unknown>
    >;
    expect(propKeys(themeProps.light!)).toEqual([...themePaletteKeys].sort());
    expect(propKeys(themeProps.dark!)).toEqual([...themePaletteKeys].sort());
    expect(propKeys(schema.properties.targets!)).toEqual([
      "download",
      "downloadReceipts",
      "latency",
      "upload",
      "uploadReceipts",
    ]);

    const targetProps = schema.properties.targets!.properties as Record<
      string,
      Record<string, unknown>
    >;
    for (const phase of ["download", "upload"]) {
      expect(targetProps[phase]?.oneOf).toMatchObject([
        { type: "string" },
        { type: "array", minItems: 1, uniqueItems: true, items: { type: "string" } },
      ]);
    }
    expect(targetProps.latency).not.toHaveProperty("default");

    const selectionBranches = schema.properties.targetSelection!.oneOf as Array<
      Record<string, unknown>
    >;
    const selectionObject = selectionBranches.find((b) => b.type === "object");
    expect(propKeys(selectionObject!)).toEqual(["strategy", "targetId"]);
    expect(selectionObject?.then).toEqual({ required: ["targetId"] });

    const profileItem = schema.properties.targetProfiles!.items as {
      properties: Record<string, Record<string, unknown>>;
    };
    expect(profileItem.properties.label?.minLength).toBe(1);

    const testProps = schema.properties.test!.properties as Record<
      string,
      { properties: Record<string, Record<string, unknown>> }
    >;
    expect(Object.keys(testProps).sort()).toEqual([
      "download",
      "latency",
      "sampling",
      "selection",
      "upload",
    ]);
    for (const field of testFieldSchema) {
      const node = testProps[field.section]?.properties[field.key];
      expect(node, `schema missing test.${field.section}.${field.key}`).toBeDefined();
      if (field.key === "workers") {
        expect(node).not.toHaveProperty("default");
        expect(node?.description).toContain("reachable");
      }
      if (field.min !== undefined) {
        expect(node?.minimum).toBe(field.min);
      }
      if (field.max !== undefined) {
        expect(node?.maximum).toBe(field.max);
      }
      if (field.allowed) {
        expect(node?.enum).toEqual([...field.allowed]);
      }
    }
  });
});
