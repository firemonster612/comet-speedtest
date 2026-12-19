/**
 * Records traces of the real createWorker and WorkerPool for trace validation
 * against formal/pool/PoolTrace.tla. `pnpm formal` and `pnpm formal:quick`
 * run this file with vitest.trace.config.ts and read each scenario's trace
 * from `task.meta`.
 *
 * Each scenario gets fresh modules (createWorker's `preferInline` and Blob URL
 * cache are module state), a `Worker` stand-in that logs what the pool does to
 * it, and inline worker sources that exist or not (built package or not).
 * Lines are the calls a phase makes (create, start, stop), the environment's
 * inputs (worker messages and errors, the fallback being called and settling,
 * stop's timers terminating workers), and what the pool does (posting,
 * terminating, delivering to onEvent, reporting errors).
 */
import { afterEach, describe, it, vi } from "vitest";

import type { WorkerHandle } from "../../workers/createWorker";
import type { WorkerPool } from "../../workers/workerPool";
import type { WorkerCommand, WorkerEvent } from "../../workers/workerProtocol";

type Role = "P" | "F";

interface TraceLine {
  k: string;
  i?: number;
  w?: Role;
  x?: string;
  ps?: { i: number; w: Role }[];
}

const KIND = "fetch-stream-download";

/** Let fallbacks, retries and stop()'s terminate timers run. */
async function settle(): Promise<void> {
  for (let tick = 0; tick < 5; tick += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

let recorder: PoolRecorder;

/** The `Worker` global: logs every call the pool or createWorker makes on it. */
class FakeWorker {
  onmessage: ((message: MessageEvent<WorkerEvent>) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;
  terminated = false;
  readonly i: number;
  readonly w: Role;

  constructor(url: string | URL, options: { name: string }) {
    this.i = Number(options.name.slice(1));
    this.w = recorder.creating ? "P" : "F";
    recorder.workers.set(`${this.i}${this.w}`, this);
    recorder.log({
      k: "new",
      i: this.i,
      w: this.w,
      x: String(url).startsWith("blob:") ? "blob" : "url",
    });
  }

  postMessage(command: WorkerCommand): void {
    if (command.type === "stop") {
      recorder.stopPosts?.push({ i: this.i, w: this.w });
      return;
    }
    recorder.log({ k: "post", i: this.i, w: this.w, x: "start" });
  }

  terminate(): void {
    this.terminated = true;
    recorder.log({ k: "terminate", i: this.i, w: this.w });
  }
}

class PoolRecorder {
  readonly trace: TraceLine[] = [];
  readonly workers = new Map<string, FakeWorker>();
  creating = false;
  stopPosts: { i: number; w: Role }[] | null = null;
  private logging = false;
  private readonly handles = new Map<number, WorkerHandle>();
  private readonly fallbacks: Promise<unknown>[] = [];
  private createWorker!: (kind: typeof KIND, name: string) => Promise<WorkerHandle>;
  private pool!: WorkerPool;

  constructor(
    private readonly inline: boolean,
    private readonly prefer: boolean,
  ) {}

  /** Fresh modules; with `prefer`, an earlier phase's fallback set preferInline. */
  async setup(): Promise<void> {
    vi.resetModules();
    vi.doMock("../../workers/inlineWorkerSources", () => ({
      INLINE_WORKER_SOURCES: this.inline
        ? { [KIND]: "self.onmessage = () => {};" }
        : {},
    }));
    vi.stubGlobal("Worker", FakeWorker);
    ({ createWorker: this.createWorker } = await import("../../workers/createWorker"));
    const { WorkerPool } = await import("../../workers/workerPool");
    this.pool = new WorkerPool((event) => {
      const i = Number(event.workerId.slice(1));
      this.log(event.type === "error" ? { k: "report", i } : { k: "deliver", i });
    });
    if (this.prefer) {
      await (await this.createWorker(KIND, "s0")).fallback?.();
    }
    this.logging = true;
  }

  log(line: TraceLine): void {
    if (this.logging) {
      this.trace.push(line);
    }
  }

  async create(i: number): Promise<void> {
    this.log({ k: "create", i });
    this.creating = true;
    const handle = await this.createWorker(KIND, `s${i}`);
    this.creating = false;
    this.handles.set(i, handle);
    this.log({ k: "handle", i, x: handle.fallback ? "fallback" : "no-fallback" });
  }

  start(i: number): void {
    const handle = this.handles.get(i)!;
    const { fallback } = handle;
    this.log({ k: "start", i });
    this.pool.start(
      `s${i}`,
      handle.worker,
      {
        type: "start-download",
        job: { workerId: `s${i}`, target: "/d", runId: "run" },
      },
      fallback &&
        (() => {
          this.log({ k: "fallback-called", i });
          const settled = fallback().then((worker) => {
            this.log({ k: "fallback-settled", i, x: worker ? "worker" : "null" });
            return worker;
          });
          this.fallbacks.push(settled);
          return settled;
        }),
    );
  }

  private worker(i: number, w: Role): FakeWorker {
    return this.workers.get(`${i}${w}`)!;
  }

  msg(i: number, w: Role): void {
    this.log({ k: "msg", i, w });
    this.worker(i, w).onmessage?.({
      data: { type: "ready", workerId: `s${i}` },
    } as MessageEvent<WorkerEvent>);
  }

  error(i: number, w: Role): void {
    this.log({ k: "error", i, w });
    this.worker(i, w).onerror?.({ message: "failed to load" } as ErrorEvent);
  }

  stop(): void {
    this.stopPosts = [];
    this.pool.stop("phase complete");
    this.log({ k: "stop", ps: this.stopPosts });
    this.stopPosts = null;
  }

  /** Wait for pending fallbacks, then for retries and terminate timers. */
  async settle(): Promise<void> {
    await Promise.allSettled(this.fallbacks);
    await settle();
  }

  finish(): [{ constants: Record<string, number | boolean[]> }, ...TraceLine[]] {
    const constants = {
      Slots: this.handles.size,
      InlineChoices: [this.inline],
      PreferChoices: [this.prefer],
    };
    return [{ constants }, ...this.trace];
  }
}

type Scenario = (rec: PoolRecorder) => Promise<void>;

async function startSlots(rec: PoolRecorder, count: number): Promise<void> {
  for (let i = 1; i <= count; i += 1) {
    await rec.create(i);
    rec.start(i);
  }
}

const scenarios: Record<string, [{ inline?: boolean; prefer?: boolean }, Scenario]> = {
  "workers start, deliver and stop": [
    {},
    async (rec) => {
      await startSlots(rec, 2);
      rec.msg(1, "P");
      rec.msg(2, "P");
      rec.stop();
    },
  ],
  "a load failure swaps in the inline fallback": [
    {},
    async (rec) => {
      await startSlots(rec, 1);
      rec.error(1, "P");
      await rec.settle();
      rec.msg(1, "F");
      rec.stop();
    },
  ],
  "a fallback that arrives after stop is terminated": [
    {},
    async (rec) => {
      await startSlots(rec, 1);
      rec.error(1, "P");
      rec.stop();
    },
  ],
  "without inline workers a load failure is reported": [
    { inline: false },
    async (rec) => {
      await startSlots(rec, 1);
      rec.error(1, "P");
      await rec.settle();
      rec.stop();
    },
  ],
  "without inline workers, stop during the pending fallback": [
    { inline: false },
    async (rec) => {
      await startSlots(rec, 1);
      rec.error(1, "P");
      rec.stop();
    },
  ],
  "an error after the first message is reported, not retried": [
    {},
    async (rec) => {
      await startSlots(rec, 1);
      rec.msg(1, "P");
      rec.error(1, "P");
      rec.stop();
    },
  ],
  "the fallback worker's error is reported": [
    {},
    async (rec) => {
      await startSlots(rec, 1);
      rec.error(1, "P");
      await rec.settle();
      rec.error(1, "F");
      rec.stop();
    },
  ],
  "messages and errors queued after stop are dropped": [
    {},
    async (rec) => {
      await startSlots(rec, 2);
      rec.msg(1, "P");
      rec.stop();
      rec.msg(1, "P");
      rec.error(2, "P");
    },
  ],
  "after a fallback, later slots start inline": [
    {},
    async (rec) => {
      await startSlots(rec, 1);
      rec.error(1, "P");
      await rec.settle();
      await rec.create(2);
      rec.start(2);
      rec.error(2, "P");
      rec.stop();
    },
  ],
  "an earlier fallback makes every slot inline": [
    { prefer: true },
    async (rec) => {
      await startSlots(rec, 2);
      rec.error(1, "P");
      rec.msg(2, "P");
      rec.stop();
    },
  ],
  "an earlier fallback without inline workers keeps the URL worker": [
    { inline: false, prefer: true },
    async (rec) => {
      await startSlots(rec, 1);
      rec.error(1, "P");
      await rec.settle();
      rec.stop();
    },
  ],
  "one slot swapped before stop, another's fallback after": [
    {},
    async (rec) => {
      await startSlots(rec, 2);
      rec.error(1, "P");
      await rec.settle();
      rec.error(2, "P");
      rec.stop();
    },
  ],
  "stop with no workers": [
    {},
    async (rec) => {
      rec.stop();
    },
  ],
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.doUnmock("../../workers/inlineWorkerSources");
});

describe("worker pool traces", () => {
  for (const [name, [{ inline = true, prefer = false }, scenario]] of Object.entries(
    scenarios,
  )) {
    it(name, async ({ task }) => {
      recorder = new PoolRecorder(inline, prefer);
      await recorder.setup();
      await scenario(recorder);
      await recorder.settle();
      (task.meta as { trace?: unknown }).trace = recorder.finish();
    });
  }
});
