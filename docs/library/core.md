# @comet-speedtest/core

`@comet-speedtest/core` runs a browser speed test and returns a typed result. It
owns the run lifecycle so you do not have to: target reachability, idle latency,
download throughput, upload throughput, latency under load, bufferbloat grading,
diagnostics, and final scoring. You bring the configuration and the UI; the
package does the measurement.

This is the full guide. If you only want a quick reference, the npm README at
`packages/core/README.md` is a shorter version of the same material.

## Mental model

A run has three moving parts:

1. An **engine**, created with `createSpeedTest(config, options?)`. The engine is
   stateful: it holds the normalized config and tracks whether a run is active.
   Create one engine and reuse it across runs, or create one per run; both work.
2. **Events**, subscribed with `engine.subscribe(...)` (all events with a cloned
   state snapshot) or `engine.on(...)` (one event type). Events stream live
   progress while a run is in flight: throughput samples, latency samples, phase
   transitions. Use them to drive a progress UI.
3. An **outcome**, returned by `await engine.run({ signal?, selection? })`. The
   outcome is the final answer for one run. Pass an `AbortSignal` to cancel a run
   without calling `engine.stop()`. A measurement failure is a value on the
   outcome, not a thrown exception.

Once a run finishes, the `SpeedTestResult` it produces is a plain data object.
Everything else in the package operates on that result without re-running
anything: `createResultRecord` wraps it for storage, `compareAgainstPlan` checks
it against an advertised plan, and `scoreConnectionQuality` rates it for common
activities.

## Install

```sh
pnpm add @comet-speedtest/core
```

Core also loads, validates and normalizes `comet.config.json`
(`loadAndNormalizeConfig`, `validateConfig`, and the JSON Schema at
`@comet-speedtest/core/schema.json`). See [`config.md`](./config.md).

### Bundler and SSR setup

- **Bundlers (Vite, Webpack, esbuild, Parcel):** works out of the box with zero
  worker configuration. Bundlers that emit
  `new URL("./worker.js", import.meta.url)` workers as files (Vite, Webpack 5,
  Parcel) produce static module workers, compatible with a strict
  `worker-src 'self'` CSP. Where the worker files aren't emitted (plain esbuild,
  pre-bundled dev servers), core falls back to inline Blob workers, which a CSP
  must allow with `worker-src 'self' blob:`. With esbuild, bundle with
  `--format=esm` and load the output as `<script type="module">`: its default
  IIFE format drops the `import.meta.url` core needs to start workers.
- The built app includes the worker sources in its entry point. Slots of
  the same kind share one Blob URL. A policy that blocks Blob workers
  selects the emitted worker files instead.
- **Next.js / SSR:** call `createSpeedTest`, `engine.run()`, or `useSpeedTest`
  in client-only code.

## Entry points

The package has four import paths, separated so production code does not
accidentally depend on test-only or low-level internals.

- `@comet-speedtest/core` - the root. This is what production callers use:
  `createSpeedTest`, `selectConfiguredTarget`, `selectTarget`,
  `TargetSelectionError`, `RunActiveError`, `RuntimeConfigError`, the result
  types, the config types (`RuntimeConfig`, `NormalizedSpeedTestConfig`,
  `RuntimeTargets`, `RuntimeTargetProfile`, `RuntimeTargetSelectionConfig`),
  `createResultRecord`, `compareAgainstPlan`, `scoreConnectionQuality`, and
  `gradeBufferbloat`.
- `@comet-speedtest/core/react` - optional React 18+ hook (`useSpeedTest`,
  `UseSpeedTestOptions`, `UseSpeedTestResult`) for lifecycle, cancellation, and live throughput and latency samples.
- `@comet-speedtest/core/diagnostics` - lower-level building blocks:
  capability detection, transport resolution, latency aggregation, percentile
  math, and throughput windowing. Reach for this only when you need a piece of the pipeline on
  its own.
- `@comet-speedtest/core/testing` - deterministic adapters for your own tests:
  `createTestSpeedTest` and `SyntheticMeasurementAdapter`. The root entry point
  does not accept a measurement adapter, which keeps test-only behavior off the
  production surface.

Most apps import from the root only.

## A minimal run

```ts
import { createSpeedTest } from "@comet-speedtest/core";

const engine = createSpeedTest({
  targets: {
    download: "/speedtest/download/large.bin",
    upload: "/speedtest/upload",
    latency: "/speedtest/latency",
  },
});

const outcome = await engine.run();

if (outcome.ok) {
  const mbps = outcome.result.download
    ? outcome.result.download.bitsPerSecond / 1_000_000
    : null;
  console.log(`Download: ${mbps?.toFixed(1) ?? "n/a"} Mbps`);
} else {
  console.error(outcome.error.code, outcome.error.message);
}
```

`createSpeedTest` accepts either a `RuntimeConfig` (the loosely-typed JSON shape
of `comet.config.json`) or a `NormalizedSpeedTestConfig` (the fully
defaulted, frozen shape). If you pass a `RuntimeConfig`, the engine normalizes it
for you. The only required target fields are `targets.download` and
`targets.upload`; `targets.latency` defaults to the first download URL.

### baseUrl and relative URLs

Target URLs in the config may be relative (`"/speedtest/download/large.bin"`).
The engine resolves them against a base URL:

```ts
const engine = createSpeedTest(config, {
  baseUrl: "https://speed.example.com/",
});
```

If you do not pass `baseUrl`, the default is `location.href` in a browser and
`http://localhost/` outside a browser (for example in a test runner or on a
server). Relative URLs only make sense if the base resolves to where your
endpoints actually live, so set `baseUrl` explicitly when the page origin and the
test endpoints differ.

## Listening for events

`engine.on(event, handler)` registers a handler and returns an unsubscribe
function. Handlers are called synchronously as the run progresses.

```ts
const unsubscribe = engine.on("sample", (event) => {
  // event.sample.phase is "download" | "upload"
  console.log(event.sample.phase, event.sample.bitsPerSecond);
});

engine.on("latency-sample", (event) => {
  // event.sample.phase is "idle" | "download" | "upload"
  console.log(event.sample.latencyMs, event.sample.ok);
});

const outcome = await engine.run();
unsubscribe();
```

The events and their payloads:

- `start` - `{ runId, config }`. A run began. `config` is the normalized config
  the run will use.
- `phase-start` - `{ phase }`. `phase` is `"idle-latency"`, `"download"`,
  `"upload"`, or `"finalize"`.
- `sample` - `{ sample }`. A throughput sample. `sample.bitsPerSecond` is the
  instantaneous rate; `sample.warmup` is `true` for samples taken before
  measurement officially starts.
- `phase-reset` - `{ phase, reason }`. A throughput phase is starting over, so
  discard every `sample`, `window`, and `latency-sample` you already received for
  `phase`. Today this happens when fetch-stream upload fails at runtime and the
  engine retries the upload on `xhr-chunked` (see "Upload selection and retry"
  below). `reason` matches the entry added to `diagnostics.fallbackReasons`.
  `getState()` already reflects the reset when the event fires, and no event from
  the failed attempt arrives after it.
- `window` - `{ window }`. A throughput window (an aggregate of several
  samples). `window.averageBitsPerSecond` is the window's total bytes over its
  total duration, so a sample that ran long because a timer fired late counts
  for more than a short one. Windows are built once the phase's samples are in,
  so every `window` for a phase arrives together just before its
  `phase-complete`, not while the phase runs.
- `latency-sample` - `{ sample }`. One latency probe, idle or under load.
  `sample.ok` is `false` for a probe that failed, or an idle one that timed out. A
  loaded one without an answer in `test.latency.timeoutMs` counts as that slow.
- `phase-complete` - `{ phase, result }`. One phase finished. `result` is a
  `ThroughputResult` for download/upload phases, or a `LatencyResult` for
  `idle-latency`. Check `event.phase` and TypeScript narrows `result` to match.
  A direction that couldn't be measured reliably has `result: null`.
- `result` - `{ result }`. The run completed successfully. `result` is the full
  `SpeedTestResult`. This fires only on success.
- `error` - `{ error }`. The run failed or was stopped. `error` is a
  `SpeedTestError`.

For a progress UI, `sample` drives a live throughput readout or chart,
`latency-sample` drives a latency readout, and `phase-start`/`phase-complete`
drive a step indicator. Use `window` for the measured windows behind a phase's
final number, not for live updates. You do not need events to get the final numbers; the
outcome carries everything. Events are for showing work in progress.

`engine.getState()` and `engine.subscribe()` give you a readonly
`SpeedTestState` snapshot. Check `status` to narrow the type. A `complete`
snapshot has a `result`, while `error` and `aborted` have an `error`. Both
fields are null while idle or running. An invalid phase selection can fail
before the run starts, so check `runId` for null on an error.

## React hook

React 18+ apps can use `useSpeedTest` from `@comet-speedtest/core/react`
instead of wiring the engine and events by hand. `react` is an optional peer
dependency, so other consumers never load it.

```tsx
import { useSpeedTest } from "@comet-speedtest/core/react";

const config = {
  targets: {
    download: "/speedtest/download/large.bin",
    upload: "/speedtest/upload",
  },
};

export function SpeedTest() {
  const { state, result, error, samples, start, stop } = useSpeedTest(config);
  const latest = samples.at(-1);

  if (state.status === "running") {
    return (
      <div>
        <p>
          {state.phase}: {latest ? (latest.bitsPerSecond / 1_000_000).toFixed(1) : "-"}{" "}
          Mbps
        </p>
        <button onClick={stop}>Stop</button>
      </div>
    );
  }
  return (
    <div>
      {result?.download ? (
        <p>Download {(result.download.bitsPerSecond / 1_000_000).toFixed(1)} Mbps</p>
      ) : null}
      {error ? <p>{error.message}</p> : null}
      <button onClick={() => void start()}>Start</button>
    </div>
  );
}
```

`useSpeedTest(config, options?)` keeps one engine per config. The config is
compared by content (or by `diagnostics.configHash` for a normalized config), so
an inline object literal does not recreate the engine on every render.
`options` takes:

- `baseUrl` - forwarded to `createSpeedTest` to resolve relative target URLs.
- `createEngine` - builds the engine in place of `createSpeedTest`. This is the
  seam for component tests (see below). Pass a stable function, since a new one
  recreates the engine.

Changing `config`, `baseUrl`, or `createEngine` builds a new engine, stops any
run the old one owned, and clears the run fields below.

The hook returns a `UseSpeedTestResult`:

- `state` - the engine's `SpeedTestState`, updated on every event except
  `window`.
- `result` - the `SpeedTestResult` of the last successful run, or `null`.
- `error` - the `SpeedTestError` of the last failed or stopped run, or `null`.
- `partial` - the `PartialResult` that came with that error, or `null`.
- `samples` - every throughput `sample` of the current or last run, for a live
  chart.
- `latencySamples` - every idle and loaded `latency-sample` of the current or
  last run.
- `config` - the normalized config the engine runs.
- `start(options?, onStart?)` - starts a run with the same
  `SpeedTestRunOptions` as `engine.run()`. It resolves to the `RunOutcome`, or
  `null` when the run was superseded (a config change, or `start()` called while
  a run is active) or the component unmounted. `start()` clears `result`,
  `error`, `partial`, and both sample lists. `onStart(runId)` is called with the
  engine's run id once the run has actually started, so you can key your own
  records by the id the result will carry.
- `stop()` - stops the active run. The run then resolves to an `aborted` outcome.

On `phase-reset` the hook drops that phase's `samples` and `latencySamples`, so
a runtime upload fallback never leaves the failed attempt's points in a chart.

Unmounting stops the active run, and so does StrictMode's simulated unmount in
development. A `start()` from a mount effect under StrictMode waits for that
stopped run to settle, then starts a fresh one.

To test a component without the network, pass `createEngine` with a test engine:

```tsx
import type { SpeedTestConfig, SpeedTestOptions } from "@comet-speedtest/core";
import { useSpeedTest } from "@comet-speedtest/core/react";
import {
  createTestSpeedTest,
  SyntheticMeasurementAdapter,
} from "@comet-speedtest/core/testing";

const measurementAdapter = new SyntheticMeasurementAdapter();
const createEngine = (config: SpeedTestConfig, options: SpeedTestOptions) =>
  createTestSpeedTest(config, { ...options, measurementAdapter });

// In the component under test, or a wrapper that injects it:
useSpeedTest(config, { createEngine });
```

## Handling the outcome

`engine.run(options?)` resolves to a `RunOutcome`:

```ts
type RunOutcome =
  | { ok: true; result: SpeedTestResult }
  | { ok: false; error: SpeedTestError; partial: PartialResult | null };
```

A normal measurement failure (an unreachable target, a download that never
streams bytes, an aborted run) is reported as `{ ok: false, ... }`, not thrown.
This is deliberate: a failed speed test is an expected result, not a bug in your
code, so you handle it with a branch rather than a `try/catch`.

```ts
const outcome = await engine.run();

if (!outcome.ok) {
  // error.code is a known string: "target-unreachable", "download-failed",
  // "upload-failed", "latency-failed", "aborted", "timeout", "internal-error",
  // and others.
  console.error(outcome.error.code, outcome.error.message);

  // partial holds the phases measured before the failure, or null.
  if (outcome.partial?.completedPhases.download) {
    console.log("Download finished before the failure.");
  }
  return;
}

const result = outcome.result;
```

`run()` only **throws** for caller misuse - specifically, starting a second run
while one is still active, which rejects with a `RunActiveError`
(`code: "run-active"`). If you call `run()` from a UI, guard against
double-clicks rather than relying on a `try/catch`.

To stop an active run:

```ts
engine.stop("User stopped the run.");
```

`stop` ends the current run; the in-flight `run()` promise resolves to an
`{ ok: false }` outcome with an `aborted` error and whatever partial result was
collected. This holds even when you call `stop` from an event listener after the
last measured phase (for example in `phase-complete` for upload): the run ends as
aborted, never as a success, and its finished phases are in the partial result.
A listener for `result` or `error` may start the next run; `stop` then applies to
that new run. Listeners registered after that one still receive the earlier
run's `result` or `error`, after the new run's `start` event has fired, so key
results by `runId` rather than assuming the last `start` owns them.

Listener exceptions never affect a run. Like DOM `EventTarget` dispatch, a
listener that throws is reported as an uncaught error (through `reportError`
where the platform has it), the remaining listeners still receive the event,
and the run's measurements and outcome are unchanged. This holds for every
event. To end a run from a listener, call `stop`.

`internal-error` means an untyped failure outside any measured phase, before the
first phase starts or while finalizing the result. A failure inside a phase gets
that phase's code (`latency-failed`, `download-failed`, `upload-failed`).

## Selecting phases per run

A run measures phases in this order: idle latency, download, upload, with latency
sampled under download and upload load. The default selection comes from the
config (`test.selection`; see `docs/library/config.md`). You can override it for a
single run without touching the config:

```ts
import type { SpeedTestRunOptions } from "@comet-speedtest/core";

const options: SpeedTestRunOptions = {
  selection: {
    phases: ["idle-latency", "download"],
    loadedLatency: { download: true, upload: false },
  },
};

const outcome = await engine.run(options);
```

`phases` is any subset of `"idle-latency"`, `"download"`, `"upload"`.
`loadedLatency` can be a single boolean (applies to both directions) or an object
with per-direction flags. A "download only" run is useful when you want a fast
readout and do not care about upload or jitter.

Skipping a phase means its result bucket is `null`. Always check before reading
(see "Reading the result" below).

## Reading the result

`SpeedTestResult` is the central data type. Its shape:

```ts
interface SpeedTestResult {
  runId: string;
  startedAt: string; // ISO timestamp
  completedAt: string; // ISO timestamp
  configHash: string; // identifies the config used, for grouping results
  download: ThroughputResult | null;
  upload: ThroughputResult | null;
  latency: {
    idle: LatencyResult | null;
    underDownloadLoad: LatencyResult | null;
    underUploadLoad: LatencyResult | null;
  };
  bufferbloat: BufferbloatResult;
  diagnostics: SpeedTestDiagnostics;
}
```

### Throughput buckets are nullable

`download` and `upload` are `ThroughputResult | null`. They are `null` when the
phase did not run (you deselected it) or couldn't be measured reliably.
Never read `.bitsPerSecond` without checking first:

```ts
function toMbps(t: ThroughputResult | null): number | null {
  return t ? t.bitsPerSecond / 1_000_000 : null;
}

const downloadMbps = toMbps(result.download);
const uploadMbps = toMbps(result.upload);
```

### When one direction can't be measured

On a very slow line the server may count too little to give a reliable rate.
That direction is `null`, and the run still completes with the other one, the
latencies and the bufferbloat grade. `result.diagnostics.unmeasured` tells a
direction that couldn't be measured from one you deselected:

```ts
const { unmeasured } = result.diagnostics;
if (unmeasured.upload) {
  // "no-reliable-count" or "too-little-data"
  showUploadNote(unmeasured.upload);
}
```

- `no-reliable-count`: the server's counts stopped, never came or can't be
  trusted, and browser counts read too high on a line this slow. A slow XHR
  upload without receipts gets this if a worker's requests went unanswered.
  `downloadCountingFallback` or `uploadCountingFallback` says what happened, and is
  `null` for an upload without receipts.
- `too-little-data`: the server counted under 250 kB in all, or every connection
  stalled and next to nothing (1% of the warmup rate or less) arrived after warmup.
  Stopping the test during a phase's warmup gives that phase this reason too:
  ignore it for `error.phase` when `error.code` is `"aborted"`.

A run in which no selected direction could be measured fails with the last
one's code, `upload-failed` or `download-failed`. Its `partial.diagnostics`
carries the same reasons. Failures that aren't about reliability, such as an
unreachable server or no data at all, still fail the run whatever the other
direction measured.

Live `sample` events and the hook's `samples` for an unmeasured direction can
read far too high. Leave them out of a chart of the finished run.
[Quality scores](#scoring-connection-quality) and plan comparisons that need
the missing direction are `unknown`.

`bitsPerSecond` is bits per second. Divide by `1_000_000` for Mbps (decimal
megabits, the usual unit for advertised speeds), or by `1_048_576` if you want
mebibits.

A browser can underestimate multi-gigabit speeds when its network thread
runs out of CPU time. More workers can share that same thread. To check a
low reading, compare it with a native test on the same device and path.
The widget's [high-speed note](config.md#test-knobs) depends only on the final
speeds. It cannot identify the cause of a low reading.

A `ThroughputResult` carries these readings.

- `bitsPerSecond` divides the change in cumulative bytes by the time between
  the first arrival at or after warmup and the last arrival before the stop,
  converted to bits per second. The first arrival supplies the baseline.
  With fewer than two distinct arrival times, or when the line went silent
  before the stop, Comet uses the measured bins.
  On a [changing](config.md#sampling) line it averages from slow start on, or gives
  the latest level.
  A byte or time limit reached during warmup uses the available data.
- `bytesTransferred` and `durationMs` total the sampled intervals, including
  warmup. Server-counted uploads cover the interval between receipt readings.
- `sampleIntervalMs` is the nominal bin width. Each window holds one sample.
  `measuredWindowCount` and `warmupWindowCount` give actual counts.
- `samples?` and `windows?` - the raw per-sample and per-window data. These are
  optional. They are present when raw samples are kept and absent (or stripped)
  otherwise.

### Latency buckets are nullable, and so are their fields

```ts
interface LatencyResult {
  meanMs: number | null;
  medianMs: number | null;
  iqmMs?: number | null;
  minMs: number | null;
  maxMs: number | null;
  p95Ms: number | null;
  jitterMs: number | null;
  samples: LatencySample[];
}
```

A whole bucket (`latency.idle`, `latency.underDownloadLoad`,
`latency.underUploadLoad`) is `null` when that latency phase did not run. The
numeric fields inside are individually `null` when no successful sample exists -
for example, if every idle probe timed out, `samples` may be non-empty but `medianMs`
is `null`. Treat each number as possibly missing:

```ts
const idleMedian = result.latency.idle?.medianMs ?? null;
```

The loaded buckets' statistics cover the probes that ended after warmup, once the
test fills the line. `samples` keeps every probe. A loaded probe without an
answer within `test.latency.timeoutMs` counts as that slow: leaving it out would
hide the longest queues.

`jitterMs` is the mean of the absolute differences between consecutive successful
samples (it is `null` with fewer than two successful samples).

### Bufferbloat

`bufferbloat` compares latency under load to idle latency. Bufferbloat is the
extra delay that shows up when a link is saturated; high bufferbloat hurts video
calls and gaming even when raw throughput looks fine.

```ts
interface BufferbloatResult {
  idleLatencyMs: number | null;
  loadedLatencyMs: number | null;
  addedLatencyMs: number | null;
  grade: "A" | "B" | "C" | "D" | "F" | null;
  download: BufferbloatDirection | null; // { loadedLatencyMs, addedLatencyMs, grade }
  upload: BufferbloatDirection | null;
}
```

The top-level `grade` is the worse of the two loaded directions (whichever
saturated link adds more latency). Top-level fields are `null` when idle or
loaded latency was not measured. A direction field is `null` when that
direction's loaded latency is missing (for example, you ran a download-only test,
so `upload` is `null`).

Grades follow the Waveform scale of added latency: A under 30 ms, B under 60, C
under 200, D under 400, F from there. There is no A+.

### Diagnostics

`result.diagnostics` explains what the run actually did, which is what you want in
a support ticket or a bug report:

- `testSelection` - the phases and loaded-latency flags the run used.
- `unmeasured.download` / `unmeasured.upload` - why a direction that ran has no
  value, or `null`. See
  [When one direction can't be measured](#when-one-direction-cant-be-measured).
- `requestedTransports` / `actualTransports` - the transport you asked for versus
  the one that ran (`"fetch-stream"` or `"xhr-chunked"`), per direction.
- `fallbackReasons` - why a transport fell back, if it did.
- `uploadMethod` - `"PUT"` or `"POST"`, the method of every upload request
  (see [upload method](config.md#upload-method)), or `null` when the test sent
  none. Streaming uploads always POST.
- `uploadMethodFallback` - why XHR uploads used POST, or `null` when the PUT
  check passed or did not run. `{ reason: "http-error", status: 405 }` means the
  server refused PUT. `network` covers a CORS refusal and a reset connection,
  which the browser does not tell apart. `timeout` means no answer arrived.
- `httpProtocol` - the HTTP protocol each direction ran over (`"h2"`,
  `"http/1.1"`, `"h3"`), read from `PerformanceResourceTiming.nextHopProtocol`
  of the workers' finished requests, or of the page's own requests to the same
  origin when none finished during the phase. `null` when unknown: cross-origin
  endpoints must send `Timing-Allow-Origin` for the browser to expose it.

- `connections` lists each active origin, its planned protocol and the number
  of parallel connections per direction. `transport` groups those origins as
  `h1`, `h2` (including HTTP/3) or `mixed`. It is `null` for idle-only runs.
  See [connection limits](config.md#http-protocol-and-connection-limits).
- `measurementBasis.upload` identifies server receipts, fetch stream chunks
  or XHR progress. Browser counters can include bytes still waiting to reach
  the server.

### Upload selection and retry

Browsers require HTTP/2 or later for streaming fetch uploads. If any assigned
upload origin uses HTTP/1.1, Comet starts the whole upload on `xhr-chunked`
when available. This also applies to an explicit `fetch-stream` preference
with fallback enabled. To require a streaming attempt set `transport` to
`fetch-stream` and `allowFallback` to `false`.

A fetch stream can still fail, for example when a cross-origin HTTPS server
hides its protocol or replies before draining the upload. With fallback
enabled and XHR available, Comet emits `phase-reset` and retries the upload
on `xhr-chunked`. Discard the failed attempt's samples.

When the `xhr-chunked` retry succeeds, the engine instance remembers the
fetch-stream failure. Later runs on the same engine go straight to `xhr-chunked`
and record a `fallbackReasons` entry saying that fetch upload streaming failed on
an earlier run, including the original error message. Create a new engine to try
fetch-stream again. When the retry fails too, the problem was not the transport
(a server error, for example), so nothing is remembered and the next run tries
fetch-stream again.

- `stopReason.download` and `stopReason.upload` are `stable`, `cap`, `trend`,
  `budget`, `dataLimit` or `null` for a phase without a completed measurement. A
  `trend` stop reached the time cap after a significant decline. It records why
  the phase ended, judged on the counts in use then: a download whose final
  receipt check fails keeps the reason its server counts gave. When a
  `budget`, `trend` or `cap` result drops more than 10% between the first and last
  thirds, the widget shows a single drop notice. A direction marked `varied` has
  its own note instead.
- `budget` marks a phase shortened by the whole-test deadline. `longPath`
  is true above 50 ms median idle latency. On these paths the widget shows
  `content.longPathNote` only if the run exceeded 15 seconds.
- `lossLimited` is true when upload latency stayed within 3% of idle latency.
  A loss-based sender at link capacity fills the bottleneck queue, so a flat
  latency means packet loss set the upload speed. Experimental: validated
  only on tail-drop queues, and flow-queuing AQM (fq_codel, CAKE) keeps
  latency near idle at full rate. The widget does not show a note for it.
- `variability.download` and `variability.upload` report the population
  coefficient of variation `cv` of the final measured bin rates, or of those
  after slow start on a [changing](config.md#sampling) line. A value
  above 0.05 sets `variable`. An unmeasured direction is `null`. With no
  positive mean, `cv` is `null` and `variable` is false.
  `low` and `high` give the 10th and 90th percentiles in bits per second,
  or `null` with no measured bins. On a changing line they
  give the lowest and highest rate after slow start.
  The range and `varied` read consecutive measured bins merged into
  blocks of at least 250 kB: on a slow line a 500 ms bin holds a few dozen
  packets, and one held back for a resend swings it by half. With at least
  three blocks and a positive median, `varied` is true when
  `(high - low) / median` reaches 15%. A download that fell since warmup without
  a queue is `varied` too, even if its measured bins hold still. An upload's own
  bins need a measured idle median below 100 ms, because upload requests on long
  paths can produce uneven rates on a steady line. An upload counted in the browser is
  never flagged from its own bins, because those counts move in lumps. A line too slow to fill one
  block reports no range. Both directions are `varied` when either one
  showed the line [changing](config.md#sampling), so a flagged direction can
  report a narrow range: it saw one level of a line that has several.
- `downloadCounting` and `uploadCounting` are `server` for
  [download receipts](config.md#download-receipts) and
  [upload receipts](config.md#upload-receipts), and `client` otherwise.
- `downloadCountingFallback` and `uploadCountingFallback` explain why a
  phase used browser counting. Each is `null` if receipts held or the test
  skipped that direction. Uploads also report `null` without an endpoint. For example,
  `{ reason: "http-429", status: 429, atMs: 4250 }` means the server
  rate-limited the poll that triggered fallback 4.25 seconds after the phase
  started.
  - `short-path` counts in the browser below 36 ms median idle RTT, or when
    idle latency was not measured, because the proxy check cannot verify those paths.
    The median decides because jitter drags a 45 ms path's minimum below 36 ms.
    A download also switches to `short-path` after its first receipt when the
    server's RTT is far below the median but the fastest probe took under 36 ms
    (see the [proxy check](#tcp-proxies-and-download-counting)).
  - `no-receipts` means no download counter was configured on a longer or unknown path.
  - `proxy-suspected` switches the download to browser counts when the
    [proxy check](#tcp-proxies-and-download-counting) fires.
  - `no-first-receipt` means the startup grace period expired.
  - After the first receipt, the third consecutive failure determines the
    reason. HTTP responses give `http-429` or `http-error` and include `status`.
    Other failures give `network`, `timeout` or `invalid-receipt`.
  - `insufficient-receipts` means a byte or time limit ended the phase before
    Comet had a usable pair of readings for the final measurement.
  - On a slow line, under one 250 kB block per 500 ms (4 Mbit/s; less on
    long paths, whose bins are wider), browser counts read high: an upload's
    include bytes still in socket buffers, and a slow download's read 22%
    high at 0.25 Mbit/s. So with receipts configured, a slow upload whose
    polling stops keeps two or more measured server bins or has no value, and a
    slow download whose polling stops has none. Faster lines fall back to browser counts with the
    reason, as before. An upload's speed for this comes from what the server
    confirmed: the receipts' rate once they carried 250 kB, else the bodies of
    XHR requests the server answered. With neither, the line counts as slow,
    so an HTTPS/HTTP/2 (streaming) upload whose receipt service never answers
    reports no value. A byte limit that ended the phase early still falls
    back. A slow upload counts from the phase's first receipt, and has no value
    when its receipts carry under 250 kB in all, since a rate across a few lumpy
    readings can read 50% high. `diagnostics.unmeasured` then gives the reason
    ([When one direction can't be measured](#when-one-direction-cant-be-measured)).
    If that leaves the run without a measured direction, it fails with a plain
    `message` ("Couldn't measure your upload speed reliably on this
    connection.") and the counting reason in `error.cause.cause`.
  - When polling stops but the phase keeps its measured server bins,
    `uploadCountingFallback` still gives the reason.
  - `registration-mismatch` means a download receipt reported fewer
    registered requests than had responded, so the server missed a download.
  - `server-uncounted` means the server answered that it can't count this
    test. `detail` gives its reason, for example `shared-connection` when
    another test downloaded on the same HTTP/2 connection.
  - `stale-receipts` means three download receipts in a row repeated the
    server's last reading, so its count had stopped advancing.
- `downloadReceiptsStartMs` and `uploadReceiptsStartMs` measure time from
  phase start to the first successful receipt, or `null` if none arrived.
- `loss.download` is `{ retransmitRate, basis: "server" }` when download
  receipts reported TCP segment counters, and `null` when the server has no
  such receipts or can't count the test. On a short path, where the browser
  counts the bytes, the receipts are read for loss alone, and only believed when
  the server's RTT is at least half the browser's fastest probe: a proxy in
  between would report its own loss. The value is the share of
  segments the server resent after warmup, less resends the receiver already
  had. It is loss while the download filled the line, and on a shaped test
  rig it tracked the bottleneck's drops within 10%. Most of it is the
  bottleneck queue overflowing under the test's own load, which happens on a
  healthy line too, so it is not the idle line's loss.
- `origins` reports advertised, reachable and used origins per phase. `restricted`
  flags a run that lost a data or latency origin.
- `dataLimit` reports each phase's effective `maxBytes` and whether it was reached.
  `measuredFromWarmup: true` means a byte or time cap left no measured window and the
  estimator used the available warmup data.
- `workers.download` and `workers.upload` report `selected` (assigned slots),
  `measured` (workers with data by the start of the first measured window)
  and `late` (first payload after the worker deadline). A late worker can
  count as measured if the ordinary warmup was longer than its deadline.
- `workersRequested` / `workersStarted` - parallel worker counts per direction.
- `capabilityReport` - which browser features were available (streaming, workers,
  abort support). `fetchRequestStreaming` is true only when the browser really
  streams request bodies, so Firefox and Safari report `false` and upload uses
  `xhr-chunked`. Chrome reports `true` but refuses streaming uploads over HTTP/1.1;
  Comet selects XHR directly when it knows the protocol.
- `configSource` - where the config came from.
- `errors` - any `SpeedTestError`s collected during the run, including
  recoverable ones that did not fail the whole run.
- `submission` - present only if a submission was attempted; carries `ok` and an
  optional `status`/`message`.

### TCP proxies and download counting

A TCP proxy or load balancer that terminates the connection can acknowledge
bytes while they still sit in its buffer. The server then counts those bytes
before the browser receives them. Serve the test directly for reliable server
counts. A proxy near the browser can have almost the same RTT as the browser
and escape detection.

Comet records `diagnostics.proxy` for throughput runs. `browserMinRttMs` is
the fastest successful idle HTTP probe. The first phase with receipts supplies
`serverRttMs` from the first valid `minRttMs`. Missing times are `null`.
Comet compares the server RTT with the browser's median idle RTT, the same
value the short-path gate reads, because jitter drags a path's minimum low.
When the server RTT is below 0.3 times the median and at least 25 ms shorter,
a download uses the full worker timeline. If even the fastest probe took
36 ms or more, Comet sets `detected` and reports `proxy-suspected`. Below
that, HTTP time alone can open the same gap on a direct path (a busy phone,
Wi-Fi power save, a slow latency endpoint), so the download counts in the
browser as on a short path, reports `short-path`, and keeps its result on a
slow line too. A proxy on a jittery path whose fastest probe is under 36 ms
therefore also counts in the browser. Uploads keep server counting.

A direct path to a nearby server whose latency endpoint takes 36 ms or more on
every probe looks the same as a proxied one, since Comet compares only HTTP
probe times with the server's RTT. On a slow line that download has no value
(`no-reliable-count`), and the run completes with the upload.

Across 414 direct runs, the lowest ratio on paths with added delay was 0.428.
At zero added delay, ratios fell nearly to zero because HTTP processing took
longer than the TCP round trip. Even with sixfold CPU throttling, the gap on
those paths stayed below 25 ms. Neither threshold alone was reliable. Together
they flagged none of the 414 runs. That evidence used the fastest probe,
which is why `proxy-suspected` also needs the fastest probe at 36 ms or more.
On 1,358 recorded farm runs, including jittery satellite and cellular lines,
the median rule fired only on the 6 runs with a TCP proxy beside the server,
whose fastest probes took 37.8 to 46 ms. It fired on none of the 1,352 direct
runs.

At a ratio of 0.3, a 25 ms gap needs about 36 ms of browser RTT. Below a
36 ms median idle RTT Comet counts in the browser. Browser counts stayed within 1% on every short
path in the original test grid except wifi300, which also missed with server
counts. If idle probes were skipped or all failed, the path cannot be
verified, so Comet counts the download in the browser with the same reason.

For older counters without `minRttMs`, Comet checks each download receipt
after warmup. It flags a lead over ten times the bandwidth-delay product
plus 8 MB per connection. It uses the last two browser bins for the rate
and the median idle RTT for the delay. Direct runs reached 9.2 times the
bandwidth-delay product. This check catches only large proxy buffers.

## Result Records

`createResultRecord(result, options?)` wraps a completed `SpeedTestResult` in a
portable envelope built for leaving the browser: a POST body, a database row, a
message on a queue, an analytics event, an attachment on a support ticket, or a
saved file to compare against later.

It is worth being precise about what this function does, because the name can
mislead:

- It **does not run a test.** You pass it a result you already have.
- It **does not submit anything.** It returns an object. Sending that object is
  your job (see the `fetch` example below). The production app calls
  `createResultRecord` when `config.result.submitUrl` is set and then POSTs the
  returned JSON to that URL, but the function itself performs no network I/O.
- It **does not mutate your result.** It `structuredClone`s the result into the
  record, so the record is safe to serialize, store, or modify without disturbing
  the live result your UI is still rendering.

### Why a record instead of the raw result

A `SpeedTestResult` is the raw in-memory output of one run. A
`SpeedTestResultRecord` is the storage and submission envelope around it. The
envelope adds the things a stored or transmitted result needs that the raw result
does not carry:

```ts
interface SpeedTestResultRecord<TContext = Record<string, unknown>> {
  schemaVersion: "comet-result-record/v1";
  createdAt: string; // ISO timestamp
  result: SpeedTestResult; // a clone of the run result
  selectedTarget?: TargetProfileSummary;
  context?: TContext;
  privacy: {
    rawSamples: "included" | "stripped" | "not-present";
  };
}
```

- `schemaVersion` is a constant (`"comet-result-record/v1"`). Store it so a
  consumer reading old rows can branch on the version.
- `createdAt` marks when the record was created, distinct from the run's own
  `startedAt`/`completedAt`.
- `selectedTarget` identifies which target profile produced the result. Set it
  when a deployment chooses between several endpoint locations, so a stored
  result records which server it measured against.
- `context` is caller-owned metadata: an `accountId`, a `region`, an app version,
  a deployment id, a plan id or whatever you need to correlate results in your own
  system. It is typed by the `TContext` generic so you get type checking on your
  own shape. Do not put secrets, auth tokens, or unnecessary personal data here;
  the record is meant to travel and may be stored.
- `privacy.rawSamples` records what happened to the per-sample data (see below).

### Raw samples: strip or preserve

The `rawSamples` option controls whether the copied result keeps its per-sample
and per-window arrays:

- `"strip"` removes `samples` and `windows` from the `download` and `upload`
  results in the copy, and empties `samples` in each latency bucket (`idle`,
  `underDownloadLoad`, `underUploadLoad`). The summary numbers stay.
  `privacy.rawSamples` becomes `"stripped"`.
- `"preserve"` (the default when you do not pass the option, behaving as
  preserve) keeps them. `privacy.rawSamples` becomes `"included"` if the result
  actually had raw samples (throughput or latency), or `"not-present"` if it never
  had any to begin with.

Prefer `"strip"` for anything you submit or store at volume. Raw samples make
payloads larger and describe the moment-to-moment behavior of the connection in
detail, which is more identifying than the summary numbers. Keep them only when
you specifically need per-sample diagnostics - for instance, debugging a
particular run.

### A realistic submission

```ts
import { createResultRecord } from "@comet-speedtest/core";
import type { SpeedTestResult } from "@comet-speedtest/core";

interface AppContext {
  accountId: string;
  region: string;
  appVersion: string;
}

async function submitResult(result: SpeedTestResult): Promise<void> {
  const record = createResultRecord<AppContext>(result, {
    rawSamples: "strip",
    selectedTarget: { id: "iad", label: "Ashburn" },
    context: {
      accountId: "acct_123",
      region: "us-east",
      appVersion: "2.4.0",
    },
  });

  const response = await fetch("https://api.example.com/speed-results", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(record),
  });

  if (!response.ok) {
    throw new Error(`Submission failed: ${response.status}`);
  }
}
```

For tests or server-issued timestamps, pass `createdAt` so the record is
deterministic instead of stamped with the current time:

```ts
const record = createResultRecord(result, {
  rawSamples: "strip",
  createdAt: "2026-01-01T00:00:00.000Z",
});
```

## Comparing against a plan

`compareAgainstPlan` answers "is this connection delivering the speed it is
supposed to?" Pass the result and the advertised plan; it returns a verdict.

```ts
import { compareAgainstPlan } from "@comet-speedtest/core";

const comparison = compareAgainstPlan(result, {
  downloadMbps: 100,
  uploadMbps: 20,
  acceptableRatio: 0.8, // default; measured must be at least 80% of advertised
});

// comparison.status is "meets-plan" | "below-plan" | "unknown"
// comparison.downloadRatio / uploadRatio are measured / expected, or null
// comparison.limitingMetrics lists which directions fell short
```

The result is `comet-plan-comparison/v1`. Only the directions you supply count:
`{ downloadMbps: 100 }` compares download alone and ignores upload, and its
`uploadRatio` is `null`. `status` is `"unknown"` when you supply neither
direction, or when a supplied direction has no measured number (for example, the
phase did not run). `acceptableRatio` defaults
to `0.8`; lower it if you want to be more forgiving. `expected` and `measured`
echo the numbers used so you can show "got 78 of 100 Mbps".

## Scoring connection quality

`scoreConnectionQuality` rates a result for everyday activities rather than as raw
numbers. Use it when "is this good enough for video calls?" is a more useful
answer than "this is 43 Mbps".

```ts
import { scoreConnectionQuality } from "@comet-speedtest/core";

const quality = scoreConnectionQuality(result);

console.log(quality.overall.grade); // "excellent" | "good" | "fair" | "poor" | "unknown"
console.log(quality.gaming.score); // 0-100, or null
console.log(quality.videoCalling.explanation); // human-readable summary
```

The result is `comet-quality/v1`. It has an `overall` score plus four activity
scores: `webBrowsing`, `gaming`, `streaming`, and `videoCalling`. Each is a
`QualityScore`:

```ts
interface QualityScore {
  score: number | null; // 0-100, null when inputs are missing
  grade: "excellent" | "good" | "fair" | "poor" | "unknown";
  limitingFactors: string[]; // e.g. "loaded-latency", "jitter", "upload"
  explanation: string; // one-sentence summary
}
```

Each activity weights the underlying metrics differently - streaming leans on
download throughput, while gaming and video calling lean on latency and jitter.
A metric's score moves in proportion between its thresholds, without steps. `limitingFactors` names what dragged a score down, which is useful
for telling a user _why_ their connection is only "fair" for gaming.
`quality.inputs` echoes the raw numbers (download/upload Mbps, idle and loaded
latency, jitter, bufferbloat grade) the scores were derived from.

An activity needs every input it is scored from:

| Score          | Required inputs                                                     |
| -------------- | ------------------------------------------------------------------- |
| `webBrowsing`  | download, idle latency, loaded latency, bufferbloat                 |
| `gaming`       | download, upload, idle latency, loaded latency, jitter, bufferbloat |
| `streaming`    | download, loaded latency, jitter                                    |
| `videoCalling` | download, upload, loaded latency, jitter                            |
| `overall`      | all four activity scores                                            |

Loaded latency needs a download or upload phase with loaded-latency probes on;
it is the worse of the two directions. Bufferbloat needs both idle and loaded
latency. Jitter needs idle or loaded latency. If any required input is missing,
the score is `null`, the grade is `"unknown"`, and `explanation` lists what the
run did not produce. A download-only run with loaded-latency probes scores
`streaming` and leaves the other activities `"unknown"` instead of rating them
from a subset of their inputs.

`gradeBufferbloat` is also exported from the root if you want to grade
bufferbloat numbers directly, but `result.bufferbloat` already carries the grade
for a completed run.

## Testing your integration

For deterministic tests, import from `@comet-speedtest/core/testing`. The
synthetic adapter replaces the network, so a test runs in Node or a browser
without real endpoints:

```ts
import {
  createTestSpeedTest,
  SyntheticMeasurementAdapter,
} from "@comet-speedtest/core/testing";

const engine = createTestSpeedTest(config, {
  measurementAdapter: new SyntheticMeasurementAdapter(),
});

const outcome = await engine.run();
// outcome.ok is true, and the same config always gives the same measurements.
```

With a measurement adapter, the engine:

- takes idle latency, download, upload, and latency under load from the adapter
  and never calls `fetch` or starts a Worker;
- skips the reachability check;
- produces identical measurements for identical config, because the synthetic
  adapter runs on a virtual clock. `runId`, `startedAt`, and `completedAt` still
  differ per run.

`createTestSpeedTest` has the same surface as `createSpeedTest` plus the
`measurementAdapter` option. With an adapter it reports every transport as
supported unless you pass `capabilities`, so a test resolves the same transports
as a modern browser whatever runtime it runs in. Without an adapter the run uses
the network, so capabilities are detected as usual. Adapter authors can type
their methods with the exported `IdleLatencyOptions`, `PhaseOptions` and
`PhaseEventSink`. Pass a full `capabilities` report to test a
fallback. This one makes upload use `xhr-chunked`:

```ts
const engine = createTestSpeedTest(config, {
  measurementAdapter: new SyntheticMeasurementAdapter(),
  capabilities: {
    fetchResponseStreaming: true,
    fetchRequestStreaming: false,
    xhrUpload: true,
    workers: true,
    abortController: true,
  },
});
```

To simulate a failure, implement `DeterministicPhaseAdapter` yourself and
delegate to the synthetic adapter for the parts you don't change. An adapter
provides both `runIdleLatency` and `runPhase`:

```ts
import type { DeterministicPhaseAdapter } from "@comet-speedtest/core/testing";

const synthetic = new SyntheticMeasurementAdapter();
const failingUpload: DeterministicPhaseAdapter = {
  runIdleLatency: (options) => synthetic.runIdleLatency(options),
  runPhase: (options) =>
    options.phase === "upload"
      ? Promise.reject(new Error("HTTP 503"))
      : synthetic.runPhase(options),
};
// createTestSpeedTest(config, { measurementAdapter: failingUpload }).run()
// resolves to { ok: false, error: { code: "upload-failed" } }.
```

To simulate a direction that couldn't be measured, add a reason to the synthetic
result. A real one emits no `window` events, so drop those too:

```ts
const slowUpload: DeterministicPhaseAdapter = {
  runIdleLatency: (options) => synthetic.runIdleLatency(options),
  runPhase: async (options) => {
    if (options.phase === "download") return synthetic.runPhase(options);
    const emit = { ...options.emit, window: () => {} };
    const result = await synthetic.runPhase({ ...options, emit });
    return { ...result, unmeasured: "too-little-data" };
  },
};
```

Keep these helpers in test code: the root `createSpeedTest` intentionally does
not accept an adapter, so production paths cannot quietly run against synthetic
data.

## Target selection and lower-level diagnostics

`selectTarget` is exported from `@comet-speedtest/core`. It probes
several candidate endpoints and picks one (for example, the lowest-latency
server) before a run:

```ts
import { selectTarget } from "@comet-speedtest/core";

const selection = await selectTarget({
  targets: [
    {
      id: "iad",
      label: "Ashburn",
      targets: {
        download: "https://iad.example.com/download.bin",
        upload: "https://iad.example.com/upload",
      },
    },
    {
      id: "sfo",
      label: "San Francisco",
      targets: {
        download: "https://sfo.example.com/download.bin",
        upload: "https://sfo.example.com/upload",
      },
    },
  ],
});

// selection.selected is the chosen profile; selection.targets are its URLs.
// selection.diagnostics.candidates explains the per-candidate latency.
```

Each candidate gets four requests, one after another. The first opens the
connection, and `latencyMs` is the fastest of the four. `timeoutMs` covers all
four: a slow candidate that runs out of time keeps the fastest it had.

`@comet-speedtest/core/diagnostics` exports `detectCapabilities`, `resolveTransports`,
`aggregateLatency`, `percentile`, and `buildWindows` for callers building their
own measurement flow. Most apps never need them.

## Known limits

- In HTTPS/HTTP/2 mode downloads are counted by the browser; on lines with long delay
  and loss recovery a result can read high by up to about 10%. Plain HTTP/1.1 mode
  counts on the server and doesn't have this. Server counting over TLS is planned for
  the next version.
- With the server's default 8 bulk ports, the first upload reading was about
  55% low on two lossy paths. Comet 0.6.0 reported 21.9 Mbit/s on a
  50 Mbit/s link with 80 ms RTT and 1% loss, and 122 Mbit/s on a
  300 Mbit/s link with 200 ms RTT and 0.1% loss. Comet 0.6.1 adds automatic connection scaling
  up to 32 bulk ports.
- Lossy gigabit uploads can read low because the browser uses the operating
  system's loss-based congestion control. At 1 Gbit/s with 1% packet loss,
  upload measured 42% low even with 64 connections.
- On fast lines the browser's own network thread can be the limit, not the
  line. On a 10 Gbit/s line with 0 ms RTT and TCP offloads on, Chromium 141
  measured HTTPS over HTTP/2 at 7.8 to 9.3 Gbit/s down and about 4.5 Gbit/s
  up. Plain HTTP/1.1 uploaded 9.4 Gbit/s on the same line. The limits
  depend on the browser: on an earlier rig with offloads off, Firefox 142
  measured 36% lower down and 10% lower up than Chromium at 5 Gbit/s.
- An ISP speed boost that lasts longer than the test appears as the measured rate.
- Downloads on long, lossy paths can read high. The browser can only read data
  that arrived in order. After a loss, later data waits in the receiver's kernel
  until the retransmission fills the gap. At 200 ms RTT behind a 50 ms queue,
  the server's own TCP counters showed wire bytes growing at the line rate,
  while in-order bytes grew 6% to 14% faster as about 1 second of held-back
  data drained during the measured window. Readings were 2% to 8% high at
  50 Mbit/s and 300 Mbit/s. Starting some download connections later makes
  this worse. Their own startup overshoot then lands inside the window, so
  held-back data grows during the measurement and the reading drops 4% to 34%
  below the line.
  [Download receipts](config.md#download-receipts) avoid this: they count
  SACKed data on the server. On those paths they read within about 1% of the
  line in every repeat, where browser counts in the same runs read 40% low to
  20% high.
- Very high round-trip times, such as geostationary satellite links, can
  require more time than the phase cap allows and produce low readings.

## Common mistakes

- **Reading `result.download.bitsPerSecond` without a null check.** `download`
  and `upload` are `null` for skipped and unmeasured directions. Always guard.
- **Wrapping `run()` in `try/catch` to handle measurement failures.** Those are
  returned as `{ ok: false }`. The only thing `run()` throws for is starting a
  second concurrent run, which rejects with a `RunActiveError`
  (`code: "run-active"`).
- **Treating `bitsPerSecond` as bytes or as Mbps.** It is bits per second; divide
  by `1_000_000` for Mbps.
- **Submitting records with raw samples by default.** Use `rawSamples: "strip"`
  for stored or transmitted records unless you specifically need per-sample data.
- **Putting secrets in `context`.** The record is meant to travel and be stored.
- **Forgetting `baseUrl` when endpoints are not same-origin.** Relative target
  URLs resolve against the page in a browser; set `baseUrl` if your endpoints
  live elsewhere.
- **Importing test helpers in production code.** `createTestSpeedTest` and the
  synthetic adapter belong in `@comet-speedtest/core/testing`, used from tests
  only.
