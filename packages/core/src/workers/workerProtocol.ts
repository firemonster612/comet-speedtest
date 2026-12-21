import type { LatencyMethod } from "../config";
import type { ThroughputPhase, UploadMethod } from "../results/resultTypes";

interface DownloadWorkerJob {
  workerId: string;
  /** Carries `cometTest`, so download receipts can count its sockets. */
  target: string;
  reportIntervalMs?: number;
}

interface UploadWorkerJob {
  workerId: string;
  target: string;
  runId: string;
  chunkSizeBytes: number;
  /** XHR request bodies shared by every upload worker; see makeUploadBodies. */
  bodies?: Blob[];
  /** XHR request method, decided once per test. Streaming uploads always POST. */
  method?: UploadMethod;
  /** Paces XHR chunks; 0 when idle latency wasn't measured. */
  idleRttMs?: number;
  reportIntervalMs?: number;
}

interface LoadedLatencyWorkerJob {
  workerId: string;
  target: string;
  phase: Exclude<ThroughputPhase, never>;
  intervalMs: number;
  timeoutMs: number;
  method: LatencyMethod;
}

export type WorkerCommand =
  | { type: "start-download"; job: DownloadWorkerJob }
  | { type: "start-upload"; job: UploadWorkerJob }
  | { type: "start-loaded-latency"; job: LoadedLatencyWorkerJob }
  | { type: "stop"; reason?: string };

export type WorkerEvent =
  | { type: "ready"; workerId: string }
  | {
      type: "bytes";
      workerId: string;
      phase: ThroughputPhase;
      bytes: number;
      at: number;
    }
  | {
      type: "latency";
      workerId: string;
      phase: ThroughputPhase;
      latencyMs: number;
      at: number;
      ok: boolean;
    }
  | { type: "protocol"; workerId: string; protocol: string }
  /** A download request got its response, so the server has registered it. */
  | { type: "response"; workerId: string }
  /** An upload request got its response, so the server read all its bytes. */
  | { type: "uploaded"; workerId: string; bytes: number }
  | { type: "error"; workerId: string; error: { message: string; name?: string } };
