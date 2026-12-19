/**
 * Records traces of the real createWorker and WorkerPool for trace validation
 * against formal/pool/PoolTrace.tla. `pnpm formal` and `pnpm formal:quick`
 * run this file with vitest.trace.config.ts and read each scenario's trace
 * from `task.meta`.
 *
 * Each scenario gets fresh modules (createWorker's `preferInline` and Blob URL
 * cache are module state), a `Worker` stand-in that logs what the pool does to
 * it, and an inline path that works, is missing (no built sources), or throws
 * (CSP forbids blob: workers). Lines are the calls a phase makes (create,
 * start, stop), the environment's inputs (worker messages and errors, the
 * fallback being called and settling, stop's timers terminating workers, and
 * the points where nothing is left pending), and what the code does (creating workers, posting, terminating, delivering to
 * onEvent, reporting errors).
 */
import { afterEach, describe, it, vi } from "vitest";

import type { WorkerHandle } from "../../workers/createWorker";
import type { WorkerPool } from "../../workers/workerPool";
import type { WorkerCommand, WorkerEvent } from "../../workers/workerProtocol";

type Role = "P" | "F";
/** What the inline path does: make a worker, yield null, or throw. */
type Inline = "ok" | "none" | "throws";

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
    const blob = String(url).startsWith("blob:");
    if (blob && recorder.inline === "throws") {
      throw new DOMException("blob: workers are blocked by CSP", "SecurityError");
    }
    this.i = Number(options.name.slice(1));
    // A slot's first worker is its primary; a second one is the fallback.
    this.w = recorder.workers.has(`${this.i}P`) ? "F" : "P";
    recorder.workers.set(`${this.i}${this.w}`, this);
    recorder.log({
      k: "new",
      i: this.i,
      w: this.w,
      x: blob ? "blob" : "url",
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
  stopPosts: { i: number; w: Role }[] | null = null;
  private logging = false;
  private readonly handles = new Map<number, WorkerHandle>();
  private created = 0;
  private readonly fallbacks: Promise<unknown>[] = [];
  private createWorker!: (kind: typeof KIND, name: string) => Promise<WorkerHandle>;
  private pool!: WorkerPool;

  constructor(
    readonly inline: Inline,
    private readonly prefer: boolean,
  ) {}

  /** Fresh modules; with `prefer`, an earlier phase's fallback set preferInline. */
  async setup(): Promise<void> {
    vi.resetModules();
    vi.doMock("../../workers/inlineWorkerSources", () => ({
      INLINE_WORKER_SOURCES:
        this.inline === "none" ? {} : { [KIND]: "self.onmessage = () => {};" },
    }));
    vi.stubGlobal("Worker", FakeWorker);
    ({ createWorker: this.createWorker } = await import("../../workers/createWorker"));
    const { WorkerPool } = await import("../../workers/workerPool");
    this.pool = new WorkerPool((event) => {
      const i = Number(event.workerId.slice(1));
      this.log(event.type === "error" ? { k: "report", i } : { k: "deliver", i });
    });
    if (this.prefer) {
      await (await this.createWorker(KIND, "s0")).fallback?.().catch(() => null);
    }
    this.logging = true;
  }

  log(line: TraceLine): void {
    if (this.logging) {
      this.trace.push(line);
    }
  }

  async create(i: number): Promise<void> {
    this.created += 1;
    this.log({ k: "create", i });
    try {
      const handle = await this.createWorker(KIND, `s${i}`);
      this.handles.set(i, handle);
      this.log({ k: "handle", i, x: handle.fallback ? "fallback" : "no-fallback" });
    } catch {
      this.log({ k: "create-threw", i });
    }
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
          const settled = fallback().then(
            (worker) => {
              this.log({ k: "fallback-settled", i, x: worker ? "worker" : "null" });
              return worker;
            },
            (error: unknown) => {
              this.log({ k: "fallback-settled", i, x: "threw" });
              throw error;
            },
          );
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

  /** Wait for pending fallbacks, then for retries and terminate timers; log the quiet point. */
  async settle(): Promise<void> {
    await Promise.allSettled(this.fallbacks);
    await settle();
    this.log({ k: "quiet" });
  }

  finish(): [
    { constants: Record<string, number | boolean[] | string[]> },
    ...TraceLine[],
  ] {
    const constants = {
      Slots: this.created,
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

const scenarios: Record<string, [{ inline?: Inline; prefer?: boolean }, Scenario]> = {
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
    { inline: "none" },
    async (rec) => {
      await startSlots(rec, 1);
      rec.error(1, "P");
      await rec.settle();
      rec.stop();
    },
  ],
  "without inline workers, stop during the pending fallback": [
    { inline: "none" },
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
  "a slot created while the fallback is pending starts inline": [
    {},
    async (rec) => {
      await startSlots(rec, 1);
      rec.error(1, "P");
      await rec.create(2);
      rec.start(2);
      await rec.settle();
      rec.stop();
    },
  ],
  "a throwing inline fallback is reported like a missing one": [
    { inline: "throws" },
    async (rec) => {
      await startSlots(rec, 1);
      rec.error(1, "P");
      await rec.settle();
      rec.stop();
    },
  ],
  "after a throwing fallback, createWorker rejects": [
    { inline: "throws" },
    async (rec) => {
      await startSlots(rec, 1);
      rec.error(1, "P");
      await rec.settle();
      await rec.create(2);
      rec.stop();
    },
  ],
  "an earlier fallback with a throwing inline path makes createWorker reject": [
    { inline: "throws", prefer: true },
    async (rec) => {
      await rec.create(1);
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
    { inline: "none", prefer: true },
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
  for (const [name, [{ inline = "ok", prefer = false }, scenario]] of Object.entries(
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
