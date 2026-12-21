import type { SpeedTestDiagnostics } from "@comet-speedtest/core";

import { speed } from "../lib/format";

export function VariedNote({
  variability: { download, upload },
  text,
}: {
  variability: SpeedTestDiagnostics["variability"];
  text: string;
}) {
  const range = download?.varied ? download : upload;
  if (!text || !range?.varied) return null;
  return (
    <p className="ls-subtitle">
      {text
        .replaceAll("{low}", speed(range.low))
        .replaceAll("{high}", speed(range.high))}
    </p>
  );
}
