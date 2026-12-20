import type { SpeedTestError } from "@comet-speedtest/core";

export async function checkBeforeStart(
  check: () => boolean | Promise<boolean>,
  timeoutMs = 10_000,
): Promise<boolean | SpeedTestError> {
  let deadline: AbortSignal | undefined;
  try {
    deadline = AbortSignal.timeout(timeoutMs);
    const timeout = new Promise<never>((_, reject) => {
      deadline!.onabort = () => reject(deadline!.reason);
    });
    return await Promise.race([check(), timeout]);
  } catch (cause) {
    const timedOut = deadline?.aborted;
    return {
      code: timedOut ? "timeout" : "internal-error",
      message: timedOut
        ? `beforeStart timed out after ${timeoutMs} ms.`
        : cause instanceof Error
          ? cause.message
          : String(cause),
      cause,
      recoverable: true,
    };
  } finally {
    if (deadline) deadline.onabort = null;
  }
}
