import { renderToString } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { ResultReadout } from "./ResultReadout";

describe("ResultReadout", () => {
  it("places host content in a scoped slot between speeds and latency", () => {
    const markup = renderToString(
      <ResultReadout
        belowSpeeds={<aside>Router speed</aside>}
        labels={{
          download: "Down",
          upload: "Up",
          idleLatency: "Idle",
          downloadLatency: "Down latency",
          uploadLatency: "Up latency",
        }}
        values={{
          downloadBps: 100,
          uploadBps: null,
          idleLatencyMs: 1,
          downloadLatencyMs: null,
          uploadLatencyMs: null,
        }}
      />,
    );
    expect(markup).toContain('<div class="ls-slot"><aside>Router speed</aside></div>');
    expect(markup.indexOf("Router speed")).toBeGreaterThan(
      markup.indexOf('data-comet-metric="upload"'),
    );
    expect(markup.indexOf("Router speed")).toBeLessThan(
      markup.indexOf('data-comet-metric="idle-latency"'),
    );
  });

  it("renders accessible info controls for each result measurement", () => {
    const markup = renderToString(
      <ResultReadout
        downloadBufferbloat={{ addedLatencyMs: 21.4, grade: "A" }}
        jitter={{ valueMs: 9.8, underLoad: true, otherMs: 2.3 }}
        labels={{
          download: "Download",
          upload: "Upload",
          idleLatency: "Latency",
          downloadLatency: "Download latency",
          uploadLatency: "Upload latency",
        }}
        uploadBufferbloat={{ addedLatencyMs: 44.8, grade: "B" }}
        values={{
          downloadBps: 120_000_000,
          uploadBps: 42_000_000,
          idleLatencyMs: 12,
          downloadLatencyMs: 38,
          uploadLatencyMs: 57,
        }}
      />,
    );

    expect(markup).not.toContain("ls-slot");
    expect(markup).toContain('aria-label="About Download"');
    expect(markup).toContain('aria-label="About Upload"');
    expect(markup).toContain('aria-label="About Latency"');
    expect(markup).toContain('aria-label="About Jitter"');
    expect(markup).toContain('aria-label="About Download latency"');
    expect(markup).toContain('aria-label="About Upload latency"');
    expect(markup).toContain('aria-label="About Bufferbloat grade"');
    expect(markup).not.toContain("title=");
    expect(markup).not.toContain("Data resent");
  });

  it.each([
    [0, "0%"],
    [0.0004, "&lt;0.1%"],
    [0.0123, "1.2%"],
  ])("shows a resent share of %d as %s", (resentRate, text) => {
    const markup = renderToString(
      <ResultReadout
        labels={{
          download: "Download",
          upload: "Upload",
          idleLatency: "Latency",
          downloadLatency: "Download latency",
          uploadLatency: "Upload latency",
        }}
        resentRate={resentRate}
        values={{
          downloadBps: 120_000_000,
          uploadBps: 42_000_000,
          idleLatencyMs: 12,
          downloadLatencyMs: 38,
          uploadLatencyMs: 57,
        }}
      />,
    );
    const metric = markup.slice(markup.indexOf('data-comet-metric="data-resent"'));
    expect(metric).toContain(`data-comet-value="${resentRate}"`);
    expect(metric).toContain(text);
  });
});
