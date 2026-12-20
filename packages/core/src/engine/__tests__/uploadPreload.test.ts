import { afterEach, expect, it, vi } from "vitest";

import { createTestSpeedTest } from "../../testing";
import type { WorkerCommand, WorkerEvent } from "../../workers/workerProtocol";

afterEach(() => {
  vi.unstubAllGlobals();
});

it.each([false, true])(
  "loads upload workers during download, abort = %s",
  async (abort) => {
    const events: string[] = [];
    vi.stubGlobal(
      "Worker",
      class {
        onmessage: ((message: MessageEvent<WorkerEvent>) => void) | null = null;
        readonly name: string;
        constructor(_url: URL, { name }: WorkerOptions) {
          this.name = name!;
          if (this.name.startsWith("upload-")) events.push("load " + this.name);
        }
        postMessage(command: WorkerCommand) {
          if (command.type !== "start-download" && command.type !== "start-upload")
            return;
          const phase = command.type === "start-download" ? "download" : "upload";
          if (phase === "upload") events.push("send " + this.name);
          const data: WorkerEvent = {
            type: "bytes",
            workerId: this.name,
            phase,
            bytes: 1000,
            at: performance.now(),
          };
          this.onmessage?.({ data } as MessageEvent<WorkerEvent>);
        }
        terminate() {
          if (this.name.startsWith("upload-")) events.push("terminate " + this.name);
        }
      },
    );
    const engine = createTestSpeedTest({
      targets: { download: "/d", upload: "/u" },
      test: {
        selection: { phases: ["download", "upload"], loadedLatency: false },
        latency: { reachabilityCheck: false },
        download: { workers: 1 },
        upload: { workers: 2 },
        sampling: { intervalMs: 100, capMs: 100, warmupMs: 0 },
      },
    });
    engine.on("phase-complete", ({ phase }) => {
      if (phase === "download") {
        events.push("download complete");
        if (abort) engine.stop();
      }
    });
    expect(await engine.run()).toMatchObject({ ok: !abort });
    expect(events).toEqual([
      "load upload-0",
      "load upload-1",
      "download complete",
      ...(abort
        ? ["terminate upload-0", "terminate upload-1"]
        : ["send upload-0", "send upload-1"]),
    ]);
  },
);
