import { describe, expect, it } from "vitest";

import { gradeBufferbloat, uploadLossLimited } from "../bufferbloat";
import type { LatencyResult } from "../resultTypes";

function latencyWithMedian(medianMs: number): LatencyResult {
  return {
    meanMs: medianMs,
    medianMs,
    minMs: medianMs,
    maxMs: medianMs,
    p95Ms: medianMs,
    jitterMs: null,
    samples: [],
  };
}

describe("gradeBufferbloat", () => {
  it("grades each direction independently and takes the worst direction overall", () => {
    expect(
      gradeBufferbloat({
        idle: latencyWithMedian(20),
        underDownloadLoad: latencyWithMedian(40),
        underUploadLoad: latencyWithMedian(35),
      }),
    ).toEqual({
      idleLatencyMs: 20,
      loadedLatencyMs: 40,
      addedLatencyMs: 20,
      grade: "A",
      download: { loadedLatencyMs: 40, addedLatencyMs: 20, grade: "A" },
      upload: { loadedLatencyMs: 35, addedLatencyMs: 15, grade: "A" },
    });

    expect(
      gradeBufferbloat({
        idle: latencyWithMedian(10),
        underDownloadLoad: latencyWithMedian(15),
        underUploadLoad: latencyWithMedian(410),
      }),
    ).toMatchObject({
      loadedLatencyMs: 410,
      addedLatencyMs: 400,
      grade: "F",
      download: { addedLatencyMs: 5, grade: "A" },
      upload: { addedLatencyMs: 400, grade: "F" },
    });
  });

  it("returns null grades when idle or loaded latency is missing", () => {
    expect(
      gradeBufferbloat({
        idle: latencyWithMedian(20),
        underDownloadLoad: null,
        underUploadLoad: null,
      }),
    ).toEqual({
      idleLatencyMs: 20,
      loadedLatencyMs: null,
      addedLatencyMs: null,
      grade: null,
      download: null,
      upload: null,
    });
  });
});

describe("uploadLossLimited", () => {
  it("flags an upload that left latency within 3% of idle", () => {
    const flagged = (loadedMs: number) =>
      uploadLossLimited({
        idle: latencyWithMedian(200),
        underUploadLoad: latencyWithMedian(loadedMs),
      });
    // A bottleneck queue at capacity adds latency; loss-limited senders leave it empty.
    expect(flagged(205.9)).toBe(true);
    expect(flagged(206)).toBe(false);
    expect(
      uploadLossLimited({ idle: latencyWithMedian(20), underUploadLoad: null }),
    ).toBe(false);
  });
});
