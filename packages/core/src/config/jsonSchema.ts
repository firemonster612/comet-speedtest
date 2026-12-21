import { defaultRuntimeConfig } from "./defaults";
import {
  runtimeSectionFields,
  themePaletteKeys,
  themeStyleKeys,
  type RuntimeFieldSpec,
  type RuntimeObjectSection,
} from "./runtimeSchema";
import {
  testFieldDefault,
  testSectionFields,
  type TestFieldSpec,
  type TestSection,
} from "./schema";
import { speedTestRunPhases, throughputRunPhases } from "./selection";

type JsonSchemaNode = Record<string, unknown>;

function runtimeFieldNode(
  field: RuntimeFieldSpec,
  defaultValue: unknown,
): JsonSchemaNode {
  const node: JsonSchemaNode = { title: field.label };
  switch (field.kind) {
    case "string":
    case "linkUrl":
      node.type = "string";
      break;
    case "nullableString":
    case "nullableUrl":
      node.type = ["string", "null"];
      break;
    case "boolean":
      node.type = "boolean";
      break;
    case "object":
      node.type = "object";
      break;
  }
  if (defaultValue !== undefined) {
    node.default = defaultValue;
  }
  return node;
}

function testFieldNode(field: TestFieldSpec): JsonSchemaNode {
  const node: JsonSchemaNode = { title: field.label };
  switch (field.kind) {
    case "integer":
      node.type = "integer";
      break;
    case "number":
      node.type = "number";
      break;
    case "nullableInteger":
      node.type = ["integer", "null"];
      break;
    case "boolean":
      node.type = "boolean";
      break;
    case "enum":
      node.type = "string";
      if (field.allowed) {
        node.enum = [...field.allowed];
      }
      break;
  }
  if (field.min !== undefined) {
    node.minimum = field.min;
  }
  if (field.max !== undefined) {
    node.maximum = field.max;
  }
  if (field.key === "workers") {
    node.description =
      "Set a fixed worker count. By default each phase uses one worker per reachable origin, with at least 4 and at most 32.";
  } else if (field.key === "maxBytes") {
    node.description =
      "Defaults to six seconds at the warmup rate, at least 1 GB and at most autoMaxBytes. Cellular and Save-Data use up to 250 MB. Set null for no limit.";
  } else {
    node.default = testFieldDefault(field);
  }
  return node;
}

function runtimeSectionObject(section: RuntimeObjectSection): JsonSchemaNode {
  const defaults = defaultRuntimeConfig[section] as Record<string, unknown> | undefined;
  const properties: Record<string, JsonSchemaNode> = {};
  for (const field of runtimeSectionFields(section)) {
    properties[field.key] = runtimeFieldNode(field, defaults?.[field.key]);
  }
  return {
    type: "object",
    additionalProperties: false,
    properties,
  };
}

function testSectionObject(section: TestSection): JsonSchemaNode {
  const properties: Record<string, JsonSchemaNode> = {};
  for (const field of testSectionFields(section)) {
    properties[field.key] = testFieldNode(field);
  }
  return {
    type: "object",
    additionalProperties: false,
    properties,
  };
}

function themePaletteSchema(defaults?: Record<string, string>): JsonSchemaNode {
  const properties: Record<string, JsonSchemaNode> = {};
  for (const key of themePaletteKeys) {
    properties[key] =
      defaults?.[key] !== undefined
        ? { type: "string", default: defaults[key] }
        : { type: "string" };
  }
  return {
    type: "object",
    additionalProperties: false,
    properties,
  };
}

const targetUrl = { type: "string", minLength: 1 };
const phaseUrls = [
  targetUrl,
  { type: "array", minItems: 1, uniqueItems: true, items: targetUrl },
];

const targetsSchema: JsonSchemaNode = {
  type: "object",
  additionalProperties: false,
  required: ["download", "upload"],
  properties: {
    download: {
      oneOf: phaseUrls,
      description: "URL or ordered list of URLs serving a large file or stream.",
      default: defaultRuntimeConfig.targets.download,
    },
    upload: {
      oneOf: phaseUrls,
      description: "URL or ordered list of URLs that drain and discard POST bodies.",
      default: defaultRuntimeConfig.targets.upload,
    },
    downloadReceipts: {
      ...targetUrl,
      description:
        "TCP download counter on the probe origin. Comet skips polls below 36 ms minimum idle RTT and checks receipt minRttMs for TCP proxies.",
    },
    uploadReceipts: {
      ...targetUrl,
      description:
        "Upload byte counter on the probe origin. Optional receipt minRttMs reports TCP proxy suspicion without changing upload counting.",
    },
    latency: {
      ...targetUrl,
      description:
        "Optional fast HEAD/GET probe URL. Defaults to the first download URL.",
    },
  },
};

export function buildRuntimeConfigJsonSchema(): JsonSchemaNode {
  const themeDefaults = defaultRuntimeConfig.theme;
  const themeProperties: Record<string, JsonSchemaNode> = {
    colorScheme: {
      type: "string",
      enum: ["light", "dark", "system"],
      default: themeDefaults?.colorScheme ?? "system",
    },
    light: themePaletteSchema(
      themeDefaults?.light as Record<string, string> | undefined,
    ),
    dark: themePaletteSchema(themeDefaults?.dark as Record<string, string> | undefined),
  };
  for (const key of themeStyleKeys) {
    themeProperties[key] = {
      type: "string",
      default: themeDefaults?.[key],
    };
  }
  for (const key of themePaletteKeys) {
    themeProperties[key] = {
      type: "string",
      deprecated: true,
      description: `Deprecated. Use theme.light.${key} instead.`,
    };
  }

  const loadedLatencyFlags: Record<string, JsonSchemaNode> = {};
  for (const phase of throughputRunPhases) {
    loadedLatencyFlags[phase] = { type: "boolean", default: true };
  }

  return {
    $schema: "http://json-schema.org/draft-07/schema#",
    $id: "https://unpkg.com/@comet-speedtest/core/dist/comet.config.schema.json",
    title: "Comet Speed Test Runtime Configuration",
    type: "object",
    additionalProperties: false,
    required: ["targets"],
    properties: {
      $schema: {
        type: "string",
        description: "JSON Schema reference for editor autocomplete and validation.",
      },
      brand: runtimeSectionObject("brand"),
      theme: {
        type: "object",
        additionalProperties: false,
        properties: themeProperties,
      },
      content: runtimeSectionObject("content"),
      targets: targetsSchema,
      targetProfiles: {
        type: "array",
        default: [],
        items: {
          type: "object",
          additionalProperties: false,
          required: ["id", "targets"],
          properties: {
            id: { type: "string", minLength: 1 },
            label: { type: "string", minLength: 1 },
            metadata: { type: "object" },
            targets: targetsSchema,
          },
        },
      },
      targetSelection: {
        oneOf: [
          { type: "null" },
          {
            type: "object",
            additionalProperties: false,
            properties: {
              strategy: {
                type: "string",
                enum: ["lowest-latency", "forced"],
                default: "lowest-latency",
              },
              targetId: { type: "string", minLength: 1 },
            },
            if: {
              properties: { strategy: { const: "forced" } },
              required: ["strategy"],
            },
            then: {
              required: ["targetId"],
            },
          },
        ],
        default: null,
      },
      test: {
        type: "object",
        additionalProperties: false,
        properties: {
          download: testSectionObject("download"),
          upload: testSectionObject("upload"),
          sampling: testSectionObject("sampling"),
          latency: testSectionObject("latency"),
          selection: {
            type: "object",
            additionalProperties: false,
            properties: {
              phases: {
                type: "array",
                minItems: 1,
                uniqueItems: true,
                items: { type: "string", enum: [...speedTestRunPhases] },
                default: defaultRuntimeConfig.test?.selection?.phases,
              },
              loadedLatency: {
                oneOf: [
                  { type: "boolean" },
                  {
                    type: "object",
                    additionalProperties: false,
                    properties: loadedLatencyFlags,
                  },
                ],
                default: defaultRuntimeConfig.test?.selection?.loadedLatency,
              },
            },
          },
        },
      },
      result: runtimeSectionObject("result"),
    },
  };
}
