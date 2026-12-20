import {
  booleanIssue,
  enumIssue,
  integerIssue,
  isRecord,
  linkUrlIssue,
  loadedLatencyIssue,
  metadataIssue,
  nullableIntegerIssue,
  nullableStringIssue,
  numberIssue,
  optionalStringIssue,
  phaseListIssue,
  stringIssue,
  unresolvableUrlIssue,
  urlIssue,
  phaseUrlIssue,
} from "./fieldValidators";
import type { RuntimeConfig, ValidationIssue, ValidationResult } from "./runtimeConfig";
import {
  runtimeFieldSchema,
  runtimeSectionKeys,
  themePaletteKeys,
  themeStyleKeys,
} from "./runtimeSchema";
import { testSectionKeys, type TestSection, testFieldSchema } from "./schema";
import { throughputRunPhases } from "./selection";
import { defaultBaseUrl } from "./urls";

const rootFields = new Set([
  "$schema",
  "brand",
  "theme",
  "content",
  "targets",
  "targetProfiles",
  "targetSelection",
  "test",
  "result",
]);

const targetKeys = [
  "download",
  "upload",
  "latency",
  "downloadReceipts",
  "uploadReceipts",
];

const knownFields = new Map<string, Set<string>>([
  ["brand", new Set(runtimeSectionKeys("brand"))],
  [
    "theme",
    new Set(["colorScheme", "light", "dark", ...themePaletteKeys, ...themeStyleKeys]),
  ],
  ["theme.light", new Set(themePaletteKeys)],
  ["theme.dark", new Set(themePaletteKeys)],
  ["content", new Set(runtimeSectionKeys("content"))],
  ["targets", new Set(targetKeys)],
  ["targetSelection", new Set(["strategy", "targetId"])],
  ["test", new Set(["download", "upload", "sampling", "latency", "selection"])],
  ["test.download", new Set(testSectionKeys("download"))],
  ["test.upload", new Set(testSectionKeys("upload"))],
  ["test.sampling", new Set(testSectionKeys("sampling"))],
  ["test.latency", new Set(testSectionKeys("latency"))],
  ["test.selection", new Set(["phases", "loadedLatency"])],
  ["test.selection.loadedLatency", new Set(throughputRunPhases)],
  ["result", new Set(runtimeSectionKeys("result"))],
]);

export function validateConfig(
  config: unknown,
  options: { baseUrl?: string } = {},
): ValidationResult {
  const baseUrl = options.baseUrl ?? defaultBaseUrl();
  const issues: ValidationIssue[] = [];
  const unknownSet = new Set<string>();

  if (!isRecord(config)) {
    return {
      ok: false,
      issues: [{ path: "$", message: "Config must be an object.", severity: "error" }],
      unknownFields: [],
    };
  }

  collectUnknownFields(config, "", unknownSet);

  const maybeConfig = config as Partial<RuntimeConfig>;
  optionalStringIssue(issues, "$schema", maybeConfig.$schema);

  for (const section of ["brand", "content", "result"] as const) {
    const sectionValue = maybeConfig[section];
    if (sectionValue !== undefined && !isRecord(sectionValue)) {
      issues.push({ path: section, message: "Expected an object.", severity: "error" });
    }
  }

  for (const field of runtimeFieldSchema) {
    const section = maybeConfig[field.section];
    const value = isRecord(section) ? section[field.key] : undefined;
    const path = `${field.section}.${field.key}`;
    switch (field.kind) {
      case "string":
        optionalStringIssue(issues, path, value);
        break;
      case "nullableString":
        nullableStringIssue(issues, path, value);
        break;
      case "nullableUrl":
        nullableStringIssue(issues, path, value);
        unresolvableUrlIssue(issues, path, value, baseUrl);
        break;
      case "linkUrl":
        optionalStringIssue(issues, path, value);
        linkUrlIssue(issues, path, value, baseUrl);
        break;
      case "boolean":
        booleanIssue(issues, path, value);
        break;
      case "object":
        metadataIssue(issues, path, value);
        break;
    }
  }

  validateThemeSection(issues, maybeConfig.theme);

  if (!isRecord(maybeConfig.targets)) {
    issues.push({
      path: "targets",
      message: "Targets object is required.",
      severity: "error",
    });
  } else {
    targetUrlIssues(issues, "targets", maybeConfig.targets, baseUrl);
  }

  const profileIds = validateTargetProfiles(
    issues,
    unknownSet,
    maybeConfig.targetProfiles,
    baseUrl,
  );
  validateTargetSelection(issues, maybeConfig.targetSelection, profileIds);
  validateTestSection(issues, maybeConfig.test);

  return {
    ok: issues.every((issue) => issue.severity !== "error"),
    issues,
    unknownFields: [...unknownSet],
  };
}

function validateThemeSection(issues: ValidationIssue[], theme: unknown): void {
  if (isRecord(theme)) {
    enumIssue(issues, "theme.colorScheme", theme.colorScheme, [
      "light",
      "dark",
      "system",
    ]);
    themePaletteFieldIssues(issues, "theme", theme);
    themePaletteIssue(issues, "theme.light", theme.light);
    themePaletteIssue(issues, "theme.dark", theme.dark);
    for (const key of themeStyleKeys) {
      optionalStringIssue(issues, `theme.${key}`, theme[key]);
    }
  } else if (theme !== undefined) {
    issues.push({ path: "theme", message: "Expected an object.", severity: "error" });
  }
}

function validateTargetProfiles(
  issues: ValidationIssue[],
  unknownSet: Set<string>,
  targetProfiles: unknown,
  baseUrl: string,
): Set<string> {
  const profileIds = new Set<string>();
  if (targetProfiles === undefined) {
    return profileIds;
  }
  if (!Array.isArray(targetProfiles)) {
    issues.push({
      path: "targetProfiles",
      message: "Expected an array of target profiles.",
      severity: "error",
    });
    return profileIds;
  }
  for (const [index, profile] of targetProfiles.entries()) {
    const path = `targetProfiles.${index}`;
    if (!isRecord(profile)) {
      issues.push({ path, message: "Expected an object.", severity: "error" });
      continue;
    }
    for (const key of Object.keys(profile)) {
      if (!["id", "label", "metadata", "targets"].includes(key)) {
        unknownSet.add(`${path}.${key}`);
      }
    }
    stringIssue(issues, `${path}.id`, profile.id, true);
    stringIssue(issues, `${path}.label`, profile.label);
    metadataIssue(issues, `${path}.metadata`, profile.metadata);
    if (typeof profile.id === "string" && profile.id.trim()) {
      if (profileIds.has(profile.id)) {
        issues.push({
          path: `${path}.id`,
          message: `Duplicate target profile id "${profile.id}".`,
          severity: "error",
        });
      }
      profileIds.add(profile.id);
    }
    if (!isRecord(profile.targets)) {
      issues.push({
        path: `${path}.targets`,
        message: "Targets object is required.",
        severity: "error",
      });
    } else {
      for (const key of Object.keys(profile.targets)) {
        if (!targetKeys.includes(key)) {
          unknownSet.add(`${path}.targets.${key}`);
        }
      }
      targetUrlIssues(issues, `${path}.targets`, profile.targets, baseUrl);
    }
  }
  return profileIds;
}

function validateTargetSelection(
  issues: ValidationIssue[],
  targetSelection: unknown,
  profileIds: Set<string>,
): void {
  if (targetSelection === undefined || targetSelection === null) {
    return;
  }
  if (!isRecord(targetSelection)) {
    issues.push({
      path: "targetSelection",
      message: "Expected an object or null.",
      severity: "error",
    });
    return;
  }
  enumIssue(issues, "targetSelection.strategy", targetSelection.strategy, [
    "lowest-latency",
    "forced",
  ]);
  stringIssue(issues, "targetSelection.targetId", targetSelection.targetId);
  if (targetSelection.strategy === "forced" && targetSelection.targetId === undefined) {
    issues.push({
      path: "targetSelection.targetId",
      message: "Forced target selection requires a targetId.",
      severity: "error",
    });
  }
  if (
    typeof targetSelection.targetId === "string" &&
    !profileIds.has(targetSelection.targetId)
  ) {
    issues.push({
      path: "targetSelection.targetId",
      message: `Target profile "${targetSelection.targetId}" does not exist.`,
      severity: "error",
    });
  }
}

function validateTestSection(issues: ValidationIssue[], rawTest: unknown): void {
  if (rawTest !== undefined && !isRecord(rawTest)) {
    issues.push({ path: "test", message: "Expected an object.", severity: "error" });
  }
  const test = isRecord(rawTest) ? rawTest : undefined;
  for (const section of ["download", "upload", "sampling", "latency"] as const) {
    const value = test?.[section];
    if (value !== undefined && !isRecord(value)) {
      issues.push({
        path: `test.${section}`,
        message: "Expected an object.",
        severity: "error",
      });
    }
  }

  const sectionRecord = (section: TestSection): Record<string, unknown> | undefined =>
    isRecord(test?.[section]) ? test[section] : undefined;

  for (const field of testFieldSchema) {
    const value = sectionRecord(field.section)?.[field.key];
    const path = `test.${field.section}.${field.key}`;
    switch (field.kind) {
      case "integer":
        integerIssue(issues, path, value, field.min ?? 0, field.max ?? 0);
        break;
      case "number":
        numberIssue(issues, path, value, field.min ?? 0, field.max ?? 0);
        break;
      case "nullableInteger":
        nullableIntegerIssue(issues, path, value, field.min ?? 0, field.max ?? 0);
        break;
      case "boolean":
        booleanIssue(issues, path, value);
        break;
      case "enum":
        enumIssue(issues, path, value, field.allowed ?? []);
        break;
    }
  }

  const selection = test?.selection;
  if (selection !== undefined && !isRecord(selection)) {
    issues.push({
      path: "test.selection",
      message: "Expected an object.",
      severity: "error",
    });
  } else if (selection) {
    phaseListIssue(issues, "test.selection.phases", selection.phases);
    loadedLatencyIssue(issues, "test.selection.loadedLatency", selection.loadedLatency);
  }
}

function targetUrlIssues(
  issues: ValidationIssue[],
  path: string,
  targets: Record<string, unknown>,
  baseUrl: string,
): void {
  for (const phase of throughputRunPhases) {
    phaseUrlIssue(issues, `${path}.${phase}`, targets[phase], baseUrl);
  }
  urlIssue(issues, `${path}.downloadReceipts`, targets.downloadReceipts, baseUrl);
  urlIssue(issues, `${path}.uploadReceipts`, targets.uploadReceipts, baseUrl);
  urlIssue(issues, `${path}.latency`, targets.latency, baseUrl);
}

function themePaletteIssue(
  issues: ValidationIssue[],
  path: string,
  value: unknown,
): void {
  if (value === undefined) {
    return;
  }
  if (!isRecord(value)) {
    issues.push({ path, message: "Expected an object.", severity: "error" });
    return;
  }
  themePaletteFieldIssues(issues, path, value);
}

function themePaletteFieldIssues(
  issues: ValidationIssue[],
  path: string,
  palette: Record<string, unknown>,
): void {
  for (const key of themePaletteKeys) {
    optionalStringIssue(issues, `${path}.${key}`, palette[key]);
  }
}

function collectUnknownFields(
  value: Record<string, unknown>,
  parentPath: string,
  unknownSet: Set<string>,
): void {
  const allowed = parentPath === "" ? rootFields : knownFields.get(parentPath);
  const keys = Object.keys(value);
  for (let i = 0; i < keys.length; i += 1) {
    const key = keys[i] as string;
    const child = value[key];
    const path = parentPath ? `${parentPath}.${key}` : key;
    if (allowed && !allowed.has(key)) {
      unknownSet.add(path);
    }
    if (isRecord(child) && knownFields.has(path)) {
      collectUnknownFields(child, path, unknownSet);
    }
  }
}
