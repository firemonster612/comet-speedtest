import { withTestId } from "../engine/receipts";
import type {
  SpeedTestDiagnostics,
  UploadMethod,
  UploadMethodFallback,
} from "../results/resultTypes";
import { composeAbortSignal } from "../shared/abortSignals";

const CHECK_BYTES = 1024;

interface UploadRequest {
  uploadTransport: "fetch-stream" | "xhr-chunked";
  workerTargets: string[];
  runId: string;
  idleRttMs: number;
  signal: AbortSignal;
}

/**
 * Settles the method of every upload request in a test and records it in
 * the diagnostics. Streaming uploads POST. XHR uploads use PUT when one PUT
 * succeeds before any worker starts, because WebKit on Linux opens a new
 * connection for each XHR POST but reuses connections for PUT.
 */
export async function withUploadMethod<T extends UploadRequest>(
  request: T,
  diagnostics: Pick<SpeedTestDiagnostics, "uploadMethod" | "uploadMethodFallback">,
): Promise<T & { uploadMethod: UploadMethod }> {
  const { method, fallback } =
    request.uploadTransport === "xhr-chunked"
      ? await checkPut(request)
      : ({ method: "POST", fallback: null } as const);
  diagnostics.uploadMethod = method;
  diagnostics.uploadMethodFallback = fallback;
  return { ...request, uploadMethod: method };
}

/** Any failure (an HTTP error, a CORS refusal, a reset or a timeout) means POST. */
async function checkPut({
  workerTargets,
  runId,
  idleRttMs,
  signal,
}: UploadRequest): Promise<{
  method: UploadMethod;
  fallback: UploadMethodFallback | null;
}> {
  // The same allowance a starting upload worker gets (WorkerStartup).
  const timeoutMs = Math.max(2500, Math.ceil(12 * idleRttMs));
  const request = composeAbortSignal({ signal, timeoutMs });
  try {
    const response = await fetch(withTestId(workerTargets[0]!, runId), {
      method: "PUT",
      // The workers' Content-Type, so the CORS preflight asks the same question.
      body: new Blob([new Uint8Array(CHECK_BYTES)], {
        type: "application/octet-stream",
      }),
      signal: request.signal,
    });
    await response.body?.cancel();
    return response.ok
      ? { method: "PUT", fallback: null }
      : { method: "POST", fallback: { reason: "http-error", status: response.status } };
  } catch (error) {
    if (signal.aborted) throw error;
    const reason = request.signal.aborted ? "timeout" : "network";
    return { method: "POST", fallback: { reason } };
  } finally {
    request.dispose();
  }
}
