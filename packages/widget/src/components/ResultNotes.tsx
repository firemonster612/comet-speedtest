import type {
  RuntimeContent,
  SpeedTestDiagnostics,
  SpeedTestResult,
} from "@comet-speedtest/core";

import { HighSpeedNote } from "./HighSpeedNote";
import { VariedNote } from "./VariedNote";

/** A direction that varied has its own note, and may show its average instead. */
function speedDropped(result: SpeedTestResult): boolean {
  return (["download", "upload"] as const).some((phase) => {
    if (result.diagnostics.variability[phase]?.varied) return false;
    const reason = result.diagnostics.stopReason[phase];
    if (reason !== "cap" && reason !== "trend" && reason !== "budget") return false;
    const bins = result[phase]?.windows?.filter((w) => !w.warmup) ?? [];
    const third = Math.floor(bins.length / 3);
    const total = (start: number) =>
      bins
        .slice(start, start + third)
        .reduce((sum, w) => sum + w.averageBitsPerSecond, 0);
    return total(bins.length - third) < 0.9 * total(0);
  });
}

/** The notes under a run's readings: what to keep in mind when reading them. */
export function ResultNotes({
  complete,
  content,
  diagnostics,
  result,
}: {
  complete: boolean;
  content: Required<RuntimeContent>;
  diagnostics: SpeedTestDiagnostics | undefined;
  result: SpeedTestResult | null;
}) {
  return (
    <>
      {result ? (
        <HighSpeedNote
          downloadBps={result.download?.bitsPerSecond ?? 0}
          uploadBps={result.upload?.bitsPerSecond ?? 0}
          text={content.highSpeedNote}
        />
      ) : null}
      {content.speedDropNotice && result && speedDropped(result) ? (
        <p className="ls-subtitle">{content.speedDropNotice}</p>
      ) : null}
      {result?.diagnostics.longPath &&
      Date.parse(result.completedAt) - Date.parse(result.startedAt) > 15_000 &&
      content.longPathNote ? (
        <p className="ls-subtitle">{content.longPathNote}</p>
      ) : null}
      {complete && result ? (
        <VariedNote
          variability={result.diagnostics.variability}
          downloadText={content.variedDownloadNote}
          uploadText={content.variedUploadNote}
        />
      ) : null}
      {result?.diagnostics.restricted ? (
        <p className="ls-subtitle">{content.restrictedNotice}</p>
      ) : null}
      {diagnostics &&
      Object.values(diagnostics.dataLimit).some((limit) => limit.reached) ? (
        <p className="ls-subtitle">{content.dataLimitNotice}</p>
      ) : null}
    </>
  );
}
