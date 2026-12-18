import { describe, expect, it } from "vitest";

import { gradeBufferbloat } from "../bufferbloat";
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
        underUploadLoad: latencyWithMedian(250),
      }),
    ).toMatchObject({
      loadedLatencyMs: 250,
      addedLatencyMs: 240,
      grade: "F",
      download: { addedLatencyMs: 5, grade: "A" },
      upload: { addedLatencyMs: 240, grade: "F" },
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
