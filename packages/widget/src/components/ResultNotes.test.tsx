import { normalizeConfig, type SpeedTestResult } from "@comet-speedtest/core";
import { renderToString } from "react-dom/server";
import { expect, it } from "vitest";

import { ResultNotes } from "./ResultNotes";

const { content } = normalizeConfig({ targets: { download: "/d", upload: "/u" } });

// A download that fell from 200 to 100 Mbit/s and ran to its cap.
function render(varied: boolean) {
  const windows = [200e6, 200e6, 200e6, 100e6, 100e6, 100e6].map(
    (averageBitsPerSecond) => ({ averageBitsPerSecond, warmup: false }),
  );
  const diagnostics = {
    dataLimit: {},
    stopReason: { download: "cap", upload: null },
    variability: { download: { varied, low: 100e6, high: 200e6 }, upload: null },
  };
  const result = {
    download: { bitsPerSecond: 150e6, windows },
    upload: null,
    diagnostics,
  };
  return renderToString(
    <ResultNotes
      complete
      content={content}
      diagnostics={result.diagnostics as never}
      result={result as unknown as SpeedTestResult}
    />,
  );
}

it("doesn't call the average of a varied line its sustained rate", () => {
  expect(render(false)).toContain(content.speedDropNotice);
  expect(render(true)).not.toContain(content.speedDropNotice);
  expect(render(true)).toContain("between 100 Mbps and 200 Mbps");
});
