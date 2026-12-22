import type { SpeedTestDiagnostics } from "@comet-speedtest/core";

import { speed } from "../lib/format";

type Range = NonNullable<SpeedTestDiagnostics["variability"]["download"]>;

/** A direction can be flagged for the other's change while its own range is flat. */
const spread = (range: Range | null) =>
  range?.varied && range.low !== null && range.high !== null
    ? range.high / range.low
    : 0;

/**
 * The measured range of the direction that varied most; download on a tie. A
 * change that ended with slow start leaves a flat range and nothing to say.
 */
export function VariedNote({
  variability: { download, upload },
  downloadText,
  uploadText,
}: {
  variability: SpeedTestDiagnostics["variability"];
  downloadText: string;
  uploadText: string;
}) {
  const [range, text] =
    spread(download) >= spread(upload)
      ? [download, downloadText]
      : [upload, uploadText];
  if (!text || !range?.varied || range.low === null || range.high === null) return null;
  const [low, high] = [speed(range.low), speed(range.high)];
  if (low === high) return null;
  return (
    <p className="ls-subtitle">
      {text.replaceAll("{low}", low).replaceAll("{high}", high)}
    </p>
  );
}
