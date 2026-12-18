import { afterEach, describe, expect, it, vi } from "vitest";

import { createByteReporter } from "../byteBatcher";
import type { WorkerEvent } from "../workerProtocol";

describe("createByteReporter", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("flushes first byte immediately, batches within interval, and flushes remainder", () => {
    const events: WorkerEvent[] = [];
    const reporter = createByteReporter({
      workerId: "download-0",
      phase: "download",
      post: (event) => events.push(event),
      reportIntervalMs: 25,
    });

    reporter.add(100, 10);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: "bytes", bytes: 100, at: 10 });

    reporter.add(200, 15);
    reporter.add(300, 20);
    expect(events).toHaveLength(1);

    reporter.add(400, 36);
    expect(events).toHaveLength(2);
    expect(events[1]).toMatchObject({ type: "bytes", bytes: 900, at: 36 });

    reporter.add(50, 40);
    reporter.flush(42);
    expect(events).toHaveLength(3);
    expect(events[2]).toMatchObject({ type: "bytes", bytes: 50, at: 42 });
  });

  it("flushes stalled batches after reportIntervalMs without a subsequent chunk", async () => {
    vi.useFakeTimers();
    const events: WorkerEvent[] = [];
    const reporter = createByteReporter({
      workerId: "upload-0",
      phase: "upload",
      post: (event) => events.push(event),
      reportIntervalMs: 25,
    });

    reporter.add(32_768, 0);
    reporter.add(65_536, 5);
    reporter.add(163_840, 10);
    expect(events).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(25);
    expect(events).toHaveLength(2);
    expect(events[1]).toMatchObject({ type: "bytes", bytes: 229_376 });
  });
});
