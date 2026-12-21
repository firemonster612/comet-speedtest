import type { SpeedTestDiagnostics } from "@comet-speedtest/core";

import { speed } from "../lib/format";

/** The varied direction's measured range; download when both varied. */
export function VariedNote({
  variability: { download, upload },
  downloadText,
  uploadText,
}: {
  variability: SpeedTestDiagnostics["variability"];
  downloadText: string;
  uploadText: string;
}) {
  const [range, text] = download?.varied
    ? [download, downloadText]
    : [upload, uploadText];
  if (!text || !range?.varied || range.low === null || range.high === null) return null;
  return (
    <p className="ls-subtitle">
      {text
        .replaceAll("{low}", speed(range.low))
        .replaceAll("{high}", speed(range.high))}
    </p>
  );
}
