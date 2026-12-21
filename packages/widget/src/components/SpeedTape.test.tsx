import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { SpeedTape } from "./SpeedTape";

function meter(progress: number | null) {
  return renderToStaticMarkup(
    <SpeedTape
      hero={{ tone: "idle", label: "Checking latency", value: null }}
      progress={progress}
      labels={{ idle: "Idle", download: "Down", upload: "Up" }}
      finished={{}}
    />,
  );
}

describe("SpeedTape", () => {
  it("shows and announces the estimated percentage, including zero", () => {
    expect(meter(0)).toContain('aria-valuenow="0"');
    expect(meter(42)).toContain("42%");
  });

  it("keeps a labelled progress bar without reporting a value when indeterminate", () => {
    const markup = meter(null);
    expect(markup).toContain('role="progressbar"');
    expect(markup).toContain('aria-label="Test progress"');
    expect(markup).not.toContain("aria-valuenow");
    expect(markup).not.toMatch(/>\d+%</);
    expect(markup).toContain("Checking latency");
  });
});
