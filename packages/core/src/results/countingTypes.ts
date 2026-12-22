export interface CountingFallback {
  reason:
    | "http-429"
    | "http-error"
    | "network"
    | "timeout"
    | "invalid-receipt"
    | "short-path"
    | "proxy-suspected"
    | "no-receipts"
    | "no-first-receipt"
    | "insufficient-receipts"
    /** The server registered fewer download requests than had responded. */
    | "registration-mismatch"
    /** Three download receipts in a row brought no new reading. */
    | "stale-receipts"
    /** The server said it can't count this test; `detail` gives its reason. */
    | "server-uncounted";
  status?: number;
  /** The server's reason, such as `shared-connection`, with `server-uncounted`. */
  detail?: string;
  /** Elapsed from phase start to the switch to browser counting. */
  atMs: number;
}

/** Why a direction that transferred data has no value. */
export type UnmeasuredReason =
  /**
   * The server's counts stopped or can't be trusted, and browser counts read
   * high on a line this slow. `downloadCountingFallback` or
   * `uploadCountingFallback` says what happened to the server's counts. It is
   * null for an upload without receipts, whose requests went unanswered.
   */
  | "no-reliable-count"
  /**
   * The server counted under 250 kB in all, or next to nothing arrived after
   * warmup: too little for a reliable rate.
   */
  | "too-little-data";

export type UploadMethod = "PUT" | "POST";

/** Why the PUT check failed and XHR uploads used POST. */
export interface UploadMethodFallback {
  reason: "http-error" | "network" | "timeout";
  status?: number;
}
