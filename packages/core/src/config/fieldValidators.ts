import type { ValidationIssue } from "./runtimeConfig";
import { isSpeedTestRunPhase, throughputRunPhases } from "./selection";
import { isResolvableUrl } from "./urls";

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function metadataIssue(
  issues: ValidationIssue[],
  path: string,
  value: unknown,
): void {
  if (value === undefined) {
    return;
  }
  if (!isRecord(value)) {
    issues.push({ path, message: "Expected an object.", severity: "error" });
  } else if (!isJsonValue(value)) {
    issues.push({
      path,
      message:
        "Expected plain JSON data (objects, arrays, strings, finite numbers, booleans and null).",
      severity: "error",
    });
  }
}

/**
 * Plain JSON data: no cycles, functions, class instances or extra array keys.
 * `undefined` values are allowed so callers can spread optional fields.
 */
function isJsonValue(value: unknown, ancestors: Set<object> = new Set()): boolean {
  if (
    value === null ||
    value === undefined ||
    typeof value === "string" ||
    typeof value === "boolean"
  ) {
    return true;
  }
  if (typeof value === "number") {
    return Number.isFinite(value);
  }
  if (typeof value !== "object" || ancestors.has(value)) {
    return false;
  }
  const keys = Object.keys(value);
  const isPlainArray =
    Array.isArray(value) &&
    keys.length === value.length &&
    keys.every((key, index) => key === String(index));
  const isPlainObject = Object.getPrototypeOf(value) === Object.prototype;
  if (!isPlainArray && !isPlainObject) {
    return false;
  }
  ancestors.add(value);
  try {
    return Object.values(value).every((item) => isJsonValue(item, ancestors));
  } finally {
    ancestors.delete(value);
  }
}

export function numberIssue(
  issues: ValidationIssue[],
  path: string,
  value: unknown,
  min: number,
  max: number,
): void {
  if (value === undefined) {
    return;
  }
  if (
    typeof value !== "number" ||
    !Number.isFinite(value) ||
    value < min ||
    value > max
  ) {
    issues.push({
      path,
      message: `Expected a finite number between ${min} and ${max}.`,
      severity: "error",
    });
  }
}

export function integerIssue(
  issues: ValidationIssue[],
  path: string,
  value: unknown,
  min: number,
  max: number,
): void {
  if (value === undefined) {
    return;
  }
  if (!Number.isInteger(value) || Number(value) < min || Number(value) > max) {
    issues.push({
      path,
      message: `Expected an integer between ${min} and ${max}.`,
      severity: "error",
    });
  }
}

export function stringIssue(
  issues: ValidationIssue[],
  path: string,
  value: unknown,
  required = false,
): void {
  if (value === undefined) {
    if (required) {
      issues.push({ path, message: "Field is required.", severity: "error" });
    }
    return;
  }
  if (typeof value !== "string" || value.trim().length === 0) {
    issues.push({
      path,
      message: "Expected a non-empty string.",
      severity: "error",
    });
  }
}

export function optionalStringIssue(
  issues: ValidationIssue[],
  path: string,
  value: unknown,
): void {
  if (value !== undefined && typeof value !== "string") {
    issues.push({
      path,
      message: "Expected a string.",
      severity: "error",
    });
  }
}

export function nullableStringIssue(
  issues: ValidationIssue[],
  path: string,
  value: unknown,
): void {
  if (value === undefined || value === null) {
    return;
  }
  optionalStringIssue(issues, path, value);
}

export function unresolvableUrlIssue(
  issues: ValidationIssue[],
  path: string,
  value: unknown,
  baseUrl: string,
): void {
  if (typeof value === "string" && !isResolvableUrl(value, baseUrl)) {
    issues.push({
      path,
      message: `Expected a URL that resolves against ${baseUrl}, got ${JSON.stringify(value)}.`,
      severity: "error",
    });
  }
}

/** A link target: empty for none, otherwise an http(s) URL (never `javascript:`). */
export function linkUrlIssue(
  issues: ValidationIssue[],
  path: string,
  value: unknown,
  baseUrl: string,
): void {
  if (typeof value !== "string" || value === "") {
    return;
  }
  if (
    !isResolvableUrl(value, baseUrl) ||
    !/^https?:$/.test(new URL(value, baseUrl).protocol)
  ) {
    issues.push({
      path,
      message: `Expected an http(s) URL, got ${JSON.stringify(value)}.`,
      severity: "error",
    });
  }
}

export function urlIssue(
  issues: ValidationIssue[],
  path: string,
  value: unknown,
  baseUrl: string,
  required = false,
): void {
  stringIssue(issues, path, value, required);
  unresolvableUrlIssue(issues, path, value, baseUrl);
}

export function booleanIssue(
  issues: ValidationIssue[],
  path: string,
  value: unknown,
): void {
  if (value !== undefined && typeof value !== "boolean") {
    issues.push({ path, message: "Expected a boolean.", severity: "error" });
  }
}

export function nullableIntegerIssue(
  issues: ValidationIssue[],
  path: string,
  value: unknown,
  min: number,
  max: number,
): void {
  if (value === undefined || value === null) {
    return;
  }
  integerIssue(issues, path, value, min, max);
}

export function enumIssue<T extends string>(
  issues: ValidationIssue[],
  path: string,
  value: unknown,
  allowed: readonly T[],
): void {
  if (value === undefined) {
    return;
  }
  if (typeof value !== "string" || !allowed.includes(value as T)) {
    issues.push({
      path,
      message: `Expected one of: ${allowed.join(", ")}.`,
      severity: "error",
    });
  }
}

export function phaseListIssue(
  issues: ValidationIssue[],
  path: string,
  value: unknown,
): void {
  if (value === undefined) {
    return;
  }
  if (!Array.isArray(value) || value.length === 0) {
    issues.push({
      path,
      message:
        "Expected a non-empty array containing idle-latency, download, or upload.",
      severity: "error",
    });
    return;
  }
  const seen = new Set<string>();
  for (const [index, phase] of value.entries()) {
    if (!isSpeedTestRunPhase(phase)) {
      issues.push({
        path: `${path}.${index}`,
        message: "Expected one of: idle-latency, download, or upload.",
        severity: "error",
      });
      continue;
    }
    if (seen.has(phase)) {
      issues.push({
        path: `${path}.${index}`,
        message: `Duplicate phase "${phase}".`,
        severity: "error",
      });
    }
    seen.add(phase);
  }
}

export function loadedLatencyIssue(
  issues: ValidationIssue[],
  path: string,
  value: unknown,
): void {
  if (value === undefined || typeof value === "boolean") {
    return;
  }
  if (!isRecord(value)) {
    issues.push({
      path,
      message: "Expected a boolean or an object with download/upload booleans.",
      severity: "error",
    });
    return;
  }
  for (const phase of throughputRunPhases) {
    booleanIssue(issues, `${path}.${phase}`, value[phase]);
  }
}

export function phaseUrlIssue(
  issues: ValidationIssue[],
  path: string,
  value: unknown,
  baseUrl: string,
): void {
  if (!Array.isArray(value)) {
    urlIssue(issues, path, value, baseUrl, true);
    return;
  }
  if (!value.length) {
    issues.push({ path, message: "Expected at least one URL.", severity: "error" });
  }
  const seen = new Set<string>();
  for (const [i, url] of value.entries()) {
    const field = `${path}.${i}`;
    const before = issues.length;
    urlIssue(issues, field, url, baseUrl, true);
    if (issues.length !== before) continue;
    const resolved = new URL(url, baseUrl).href;
    if (seen.has(resolved)) {
      issues.push({ path: field, message: "Duplicate target URL.", severity: "error" });
    }
    seen.add(resolved);
  }
}
