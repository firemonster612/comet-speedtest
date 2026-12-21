import type { SpeedTestError } from "@comet-speedtest/core";

export async function checkBeforeStart(
  check: () => boolean | Promise<boolean>,
  timeoutMs = 10_000,
): Promise<boolean | SpeedTestError> {
  let deadline: AbortSignal | undefined;
  try {
    // Older Safari and Firefox lack AbortSignal.timeout; there the check runs
    // without a deadline rather than failing every run.
    deadline =
      typeof AbortSignal.timeout === "function"
        ? AbortSignal.timeout(timeoutMs)
        : undefined;
    const timeout = new Promise<never>((_, reject) => {
      if (deadline) deadline.onabort = () => reject(deadline!.reason);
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
