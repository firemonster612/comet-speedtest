# @comet-speedtest/core

Browser-first speed-test engine for custom clients. The package owns the run
lifecycle: target reachability, idle latency, download throughput, upload
throughput, latency under load, bufferbloat grading, diagnostics, and final
scoring. It also owns the runtime config (`comet.config.json`): loading,
validation, normalization, export, and its JSON Schema. You bring the config and
the UI; the package does the measurement.

This is the npm quick reference. The full guides live in
[`docs/library/core.md`](https://github.com/firemonster612/comet-speedtest/blob/main/docs/library/core.md)
and
[`docs/library/config.md`](https://github.com/firemonster612/comet-speedtest/blob/main/docs/library/config.md).

## Install

```sh
pnpm add @comet-speedtest/core
```

### Bundler, SSR, and protocol setup

- **Bundlers (Vite, Webpack, esbuild, Parcel):** works out of the box with zero worker configuration. Bundlers that emit `new URL("./worker.js", import.meta.url)` workers as files (Vite, Webpack 5, Parcel) produce static module workers, compatible with a strict `worker-src 'self'` CSP. Where the worker files aren't emitted (plain esbuild, pre-bundled dev servers), core falls back to inline Blob workers, which a CSP must allow with `worker-src 'self' blob:`. With esbuild, bundle with `--format=esm` and load the output as `<script type="module">`: its default IIFE format drops the `import.meta.url` core needs to start workers.
- **Next.js / SSR:** call `createSpeedTest`, `engine.run()`, or `useSpeedTest` in client-only code (`"use client"` / event handlers / browser effects).
- Automatic uploads use `xhr-chunked` on HTTP/1.1 and prefer streaming fetch over HTTP/2 or later when supported. Set `test.upload.transport: "xhr-chunked"` to always upload with XHR, or `transport: "fetch-stream"` with `allowFallback: false` to disallow fallback.

## Mental model

A run has three moving parts:

1. An **engine**, created with `createSpeedTest(config, options?)`. The engine is
   stateful: it holds the normalized config and tracks whether a run is active.
   Create one engine and reuse it, or create one per run. Both patterns work.
2. **Events**, subscribed with `engine.subscribe(...)` (all events plus cloned
   state snapshot) or `engine.on(type, ...)` (one event type). Events stream live
   progress while a run is in flight.
3. An **outcome**, returned by `await engine.run({ signal?, selection? })`. The
   outcome is the final answer for one run. Pass an `AbortSignal` to cancel a run
   from a React effect or timeout without calling `engine.stop()`. A measurement
   failure is a value on the outcome, not a thrown exception.

Once a run finishes, the `SpeedTestResult` is plain data. Helpers operate on that
result without re-running the test: `createResultRecord` wraps it for storage,
`compareAgainstPlan` checks it against an advertised plan, and
`scoreConnectionQuality` rates it for common activities.

## Basic run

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
  const downloadMbps = outcome.result.download
    ? outcome.result.download.bitsPerSecond / 1_000_000
    : null;

  console.log(`Download: ${downloadMbps?.toFixed(1) ?? "n/a"} Mbps`);
} else {
  console.error(outcome.error.code, outcome.error.message);
}
```

`createSpeedTest` accepts either a `RuntimeConfig`, the loose JSON shape of
`comet.config.json`, or a `NormalizedSpeedTestConfig`, the fully defaulted
shape ([Runtime config](#runtime-config)). If you pass relative target URLs and your test endpoints are not
same-origin, pass `baseUrl`:

```ts
const engine = createSpeedTest(config, {
  baseUrl: "https://speed.example.com/",
});
```

## Runtime config

There are two config shapes:

- **`RuntimeConfig`** is the raw, author-facing shape: what a person writes in
  `comet.config.json`, what a config editor manipulates, and what
  `validateConfig` checks. Most fields are optional, and URLs may be relative.
- **`NormalizedSpeedTestConfig`** is the engine-facing shape `normalizeConfig`
  returns. Defaults are filled, relative URLs are resolved, diagnostics are
  recorded, and the object is deep-frozen.

Passing a raw `RuntimeConfig` to `createSpeedTest` is the convenience path; the
engine runs the same normalization. Normalize yourself when your app needs the
config before a run: showing validation errors, checking final target URLs,
reading the `configHash`, selecting a target profile, or exporting it back to
JSON.

`targets.download` and `targets.upload` each take a URL or a nonempty list of
URLs. Workers cycle through their phase's list in order. `targets.latency`
defaults to the first download URL. Everything else has defaults.

### Loading, validating, normalizing

```ts
import {
  loadAndNormalizeConfig,
  normalizeConfig,
  RuntimeConfigError,
  validateConfig,
} from "@comet-speedtest/core";

// Fetch /comet.config.json and normalize it, ready for createSpeedTest.
const config = await loadAndNormalizeConfig({ url: "/comet.config.json" });

// Untrusted input: validateConfig never throws.
const validation = validateConfig(unknownInput);
if (!validation.ok) {
  for (const issue of validation.issues) {
    console.error(`${issue.path}: ${issue.message}`);
  }
}

// normalizeConfig throws RuntimeConfigError for a malformed known section.
try {
  normalizeConfig(runtimeConfig, { baseUrl: "https://speed.example.com/" });
} catch (error) {
  if (error instanceof RuntimeConfigError) {
    console.error(error.message);
  }
}
```

- `loadRuntimeConfig` only fetches and parses; `loadAndNormalizeConfig` also
  normalizes. Both default to `/comet.config.json` and accept an `AbortSignal`.
- `validateConfig(input, { baseUrl })` also checks that every URL resolves
  against `baseUrl` (default: `location.href` in a browser, `http://localhost/`
  elsewhere). Pass the same base you will pass to `normalizeConfig`.
- Unknown fields are warnings unless you pass `strict: true` to
  `normalizeConfig`.
- Relative URLs resolve against `baseUrl` or the current page, not the config
  file.
- `exportConfig(config)` serializes a runtime or normalized config back to JSON
  text, without diagnostics, for `comet.config.json`.
- `isNormalizedConfig(value)` tells a config `normalizeConfig` returned from a
  copy.

`test.selection` picks the phases a run measures, `targetProfiles` with
`targetSelection` offer several endpoint sets (pick one with
`selectConfiguredTarget`), and `result` configures where the production app
submits results. The [config guide](https://github.com/firemonster612/comet-speedtest/blob/main/docs/library/config.md)
covers every field.

### Editor autocomplete (JSON Schema)

`@comet-speedtest/core/schema.json` is a Draft-07 JSON Schema for
`comet.config.json`. Reference it for autocomplete and inline validation:

```json
{
  "$schema": "https://unpkg.com/@comet-speedtest/core/dist/comet.config.schema.json",
  "targets": {
    "download": "/speedtest/download/large.bin",
    "upload": "/speedtest/upload"
  }
}
```

## Events and cancellation

Subscribe to all events with `engine.subscribe((state, event) => ...)`, or listen
to individual event types with `engine.on(event, handler)`:

```ts
const unsubscribe = engine.subscribe((state, event) => {
  if (event.type === "sample") {
    console.log(state.phase, event.sample.bitsPerSecond);
  }
});

const controller = new AbortController();
const outcome = await engine.run({ signal: controller.signal });
unsubscribe();
```

Events cover run start, phase changes, throughput samples, throughput windows,
latency samples, phase completion, final result, and run errors. You do not need
events to get the final numbers; the outcome carries those. Events are for
showing work in progress.

Comet measures the change in bytes between the first and last arrivals
after a 3-second warmup. Three cumulative estimates within 0.7% can end
a phase early. The usual 8-second cap extends on long paths to allow ten
idle round trips of measurement, subject to a 12-second phase ceiling.
A significant downward trend keeps the phase running to the cap.
Set `targets.downloadReceipts` and `targets.uploadReceipts` to count bytes
at the server.
Latency results include `medianMs`, `iqmMs` (interquartile mean), `p95Ms`, and
`jitterMs`.

## Outcome and nullability

`run()` resolves to one of:

```ts
type RunOutcome =
  | { ok: true; result: SpeedTestResult }
  | { ok: false; error: SpeedTestError; partial: PartialResult | null };
```

Measurement failures are not thrown. Check `outcome.ok`:

```ts
const outcome = await engine.run();

if (!outcome.ok) {
  // partial holds the phases measured before the failure, or null.
  renderError(outcome.error.message, outcome.partial);
  return;
}

renderResult(outcome.result);
```

`run()` only throws for caller misuse: starting a second run while one is
already active rejects with a `RunActiveError` (`code: "run-active"`).

Throughput buckets are nullable because a phase can be skipped, or run on a line
too slow to measure reliably. `result.diagnostics.unmeasured` gives the reason for
the second case, and the run still completes with the other direction. Latency
buckets are nullable too, and individual latency numbers can be `null` when no
successful probes exist. Always check before reading:

```ts
const downloadMbps = outcome.result.download
  ? outcome.result.download.bitsPerSecond / 1_000_000
  : null;

const idleMedianMs = outcome.result.latency.idle?.medianMs ?? null;
```

`bitsPerSecond` is bits per second. Divide by `1_000_000` for Mbps.

## Result records

`createResultRecord(result, options?)` wraps a completed `SpeedTestResult` in a
portable envelope for storage, submission, analytics, support tickets, or saved
files.

It is intentionally small in scope:

- It does not run a test. You pass it a result you already have.
- It does not submit anything. It returns an object; sending that object is your
  job.
- It structured-clones the result, so the record is independent from the result
  your UI is still rendering.

A record contains:

```ts
interface SpeedTestResultRecord<TContext = Record<string, unknown>> {
  schemaVersion: "comet-result-record/v1";
  createdAt: string;
  result: SpeedTestResult;
  selectedTarget?: { id: string; label?: string; metadata?: Record<string, unknown> };
  context?: TContext;
  privacy: {
    rawSamples: "included" | "stripped" | "not-present";
  };
}
```

Use `selectedTarget` when a run selected among multiple server locations. Use
`context` for caller-owned metadata such as `accountId`, `planId`, `region`,
`appVersion`, or `deploymentId`. Do not put secrets or auth tokens in `context`.

Prefer `rawSamples: "strip"` for stored or submitted records. Raw throughput
samples make payloads larger and expose more detail about one connection at one
moment. Preserve them only when you need per-sample diagnostics.

```ts
import { createResultRecord } from "@comet-speedtest/core";

const record = createResultRecord(result, {
  rawSamples: "strip",
  selectedTarget: { id: "iad", label: "Ashburn" },
  context: {
    accountId: "acct_123",
    planId: "fiber-1000",
    appVersion: "2.4.0",
  },
});

await fetch("/api/speed-results", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify(record),
});
```

## Plan comparison

`compareAgainstPlan` answers whether the measured connection is delivering the
advertised plan:

```ts
import { compareAgainstPlan } from "@comet-speedtest/core";

const comparison = compareAgainstPlan(result, {
  downloadMbps: 500,
  uploadMbps: 50,
  acceptableRatio: 0.8,
});

console.log(comparison.status); // "meets-plan" | "below-plan" | "unknown"
```

## Quality scoring

`scoreConnectionQuality` rates a result for everyday activities instead of raw
numbers:

```ts
import { scoreConnectionQuality } from "@comet-speedtest/core";

const quality = scoreConnectionQuality(result);

console.log(quality.overall.grade);
console.log(quality.gaming.limitingFactors);
```

## React hook

React 18+ apps can import `useSpeedTest` from `@comet-speedtest/core/react` (`react` is an optional peer dependency, so non-React consumers pay zero cost):

```tsx
import { useSpeedTest } from "@comet-speedtest/core/react";

const config = {
  targets: {
    download: "/speedtest/download/large.bin",
    upload: "/speedtest/upload",
    latency: "/speedtest/latency",
  },
};

export function SpeedTest() {
  const { state, result, start, stop } = useSpeedTest(config);
  return state.status === "running" ? (
    <button onClick={stop}>Stop</button>
  ) : (
    <button onClick={() => void start()}>
      {result?.download
        ? `${(result.download.bitsPerSecond / 1_000_000).toFixed(1)} Mbps, run again`
        : "Start"}
    </button>
  );
}
```

`useSpeedTest` manages engine identity, StrictMode / unmount cancellation, and live throughput (`samples`) and latency (`latencySamples`) history, and `await start()` resolves to the `RunOutcome` (or `null` if superseded or unmounted).

## Entry points

- `@comet-speedtest/core` exports `createSpeedTest`, `selectConfiguredTarget`,
  `selectTarget`, `TargetSelectionError`, `RunActiveError`, the result and config
  types, `createResultRecord`, `compareAgainstPlan`, `scoreConnectionQuality`,
  `gradeBufferbloat`, and the config helpers: `loadRuntimeConfig`,
  `loadAndNormalizeConfig`, `validateConfig`, `normalizeConfig`,
  `normalizeConfigWithTargets`, `normalizeTestSelection`, `isNormalizedConfig`,
  `exportConfig`, `defaultRuntimeConfig`, and `RuntimeConfigError`.
- `@comet-speedtest/core/schema.json` is the JSON Schema for `comet.config.json`.
- `@comet-speedtest/core/fields` exports the `test` section's field specs
  (`testSectionFields`, `testFieldDefault`, `TestFieldSpec`), for building a
  config editor.
- `@comet-speedtest/core/react` exports `useSpeedTest`, `UseSpeedTestOptions` and `UseSpeedTestResult`.
- `@comet-speedtest/core/diagnostics` exports lower-level helpers such as
  capability detection, latency aggregation, percentile math, and throughput
  windowing.
- `@comet-speedtest/core/testing` exports deterministic helpers such as
  `createTestSpeedTest` and `SyntheticMeasurementAdapter`.

Most production apps import from the root only. Test adapters belong in test code.
