/** The `brand`, `content`, and `result` fields: labels and kinds for validation and the JSON schema. */
type RuntimeFieldKind =
  | "string"
  | "nullableString"
  | "nullableUrl"
  | "linkUrl"
  | "boolean"
  | "object";

export type RuntimeObjectSection = "brand" | "content" | "result";

export interface RuntimeFieldSpec {
  section: RuntimeObjectSection;
  key: string;
  label: string;
  kind: RuntimeFieldKind;
}

export const runtimeFieldSchema: readonly RuntimeFieldSpec[] = [
  { section: "brand", key: "name", label: "Brand name", kind: "string" },
  { section: "brand", key: "logoUrl", label: "Logo URL", kind: "string" },
  { section: "brand", key: "logoDarkUrl", label: "Dark logo URL", kind: "string" },
  { section: "brand", key: "homeUrl", label: "Home URL", kind: "linkUrl" },
  { section: "brand", key: "faviconUrl", label: "Favicon URL", kind: "string" },
  {
    section: "brand",
    key: "serverLabel",
    label: "Server label",
    kind: "string",
  },
  { section: "content", key: "title", label: "Title", kind: "string" },
  { section: "content", key: "subtitle", label: "Subtitle", kind: "string" },
  { section: "content", key: "startLabel", label: "Start label", kind: "string" },
  { section: "content", key: "stopLabel", label: "Stop label", kind: "string" },
  {
    section: "content",
    key: "restartLabel",
    label: "Restart label",
    kind: "string",
  },
  {
    section: "content",
    key: "downloadLabel",
    label: "Download label",
    kind: "string",
  },
  { section: "content", key: "uploadLabel", label: "Upload label", kind: "string" },
  {
    section: "content",
    key: "latencyLabel",
    label: "Latency label",
    kind: "string",
  },
  {
    section: "content",
    key: "runningStatus",
    label: "Running status",
    kind: "string",
  },
  {
    section: "content",
    key: "completeStatus",
    label: "Complete status",
    kind: "string",
  },
  {
    section: "content",
    key: "restrictedNotice",
    label: "Blocked ports notice",
    kind: "string",
  },
  {
    section: "content",
    key: "highSpeedNote",
    label: "High-speed note",
    kind: "string",
  },
  {
    section: "content",
    key: "longPathNote",
    label: "Long latency note",
    kind: "string",
  },
  {
    section: "content",
    key: "lossLimitedNote",
    label: "Packet loss note",
    kind: "string",
  },
  { section: "content", key: "checkingLabel", label: "Checking label", kind: "string" },
  {
    section: "content",
    key: "variedDownloadNote",
    label: "Download variation note",
    kind: "string",
  },
  {
    section: "content",
    key: "variedUploadNote",
    label: "Upload variation note",
    kind: "string",
  },
  {
    section: "content",
    key: "unmeasuredNote",
    label: "Unmeasured direction note",
    kind: "string",
  },
  {
    section: "content",
    key: "speedDropNotice",
    label: "Speed drop notice",
    kind: "string",
  },
  {
    section: "content",
    key: "dataLimitNotice",
    label: "Data limit notice",
    kind: "string",
  },
  {
    section: "result",
    key: "submitUrl",
    label: "Submit URL",
    kind: "nullableUrl",
  },
  {
    section: "result",
    key: "includeRawSamples",
    label: "Include raw samples",
    kind: "boolean",
  },
];

/** Color fields shared by `theme.light`, `theme.dark`, and the legacy flat `theme` palette. */
export const themePaletteKeys = [
  "primaryColor",
  "accentColor",
  "backgroundColor",
  "surfaceColor",
  "textColor",
  "mutedTextColor",
  "borderColor",
] as const;

export const themeStyleKeys = ["fontFamily", "radius"] as const;

export function runtimeSectionFields(
  section: RuntimeObjectSection,
): RuntimeFieldSpec[] {
  return runtimeFieldSchema.filter((field) => field.section === section);
}

export function runtimeSectionKeys(section: RuntimeObjectSection): string[] {
  return runtimeSectionFields(section).map((field) => field.key);
}
