# Comet Library

Comet is a browser speed test library: `@comet-speedtest/core`, plus the
optional React widget and local mock endpoints. This page explains what core
does and points you to the right guide for what you are building.

- **`@comet-speedtest/core`** runs the test. It owns target reachability, idle
  latency, download, upload, latency under load, bufferbloat grading, and run
  diagnostics, and it turns a finished run into a typed `SpeedTestResult`. On top
  of that result it offers helpers that do not re-run anything:
  `createResultRecord` for storage and submission envelopes, `compareAgainstPlan`
  for plan checks, `scoreConnectionQuality` for activity-focused ratings, and
  `gradeBufferbloat` for direct bufferbloat grading. A separate
  `@comet-speedtest/core/testing` entry point provides deterministic test
  helpers.
- **The runtime config**, also in `@comet-speedtest/core`, is the JSON that
  drives a run. Core provides its defaults, validation, normalization,
  `/comet.config.json` loading, target profiles, phase selection, result
  submission settings, config export, and JSON Schema
  (`@comet-speedtest/core/schema.json`). It is the input the production app
  reads and the same shape a custom client hands to `createSpeedTest`.

You bring the configuration and the UI. Core does the measurement and the config
plumbing.

To use Comet's own UI in your React app instead of building one, install
**`@comet-speedtest/widget`** with its peers:

```sh
pnpm add @comet-speedtest/widget @comet-speedtest/core
```

`SpeedTestWidget` takes a config (raw or
normalized), a theme and a controlled color scheme, and renders the full test
with prebuilt CSS scoped to the widget. It needs no Tailwind and adds no global
styles. Its [README](../../packages/widget/README.md) covers props, theming, the
slot for your own panel, and stable test hooks.

To try a UI before your endpoints exist, add **`@comet-speedtest/mock`** as a
dev dependency: its Vite plugin serves loopback endpoints from the dev server
([README](../../packages/mock/README.md)).

## Check a session before starting

`SpeedTestWidget` calls `beforeStart` on every start, including **Run again**
and retries. The engine waits for `true` before sending any probes. Return
`false` to leave the widget idle without calling `onError`.

```tsx
<SpeedTestWidget
  config={config}
  beforeStart={async () => {
    const response = await fetch("/api/session", { cache: "no-store" });
    if (response.status === 401) return false;
    if (!response.ok) throw new Error("Could not check the session.");
    return true;
  }}
  beforeStartTimeoutMs={5000}
  onError={(error) => console.error(error.code, error.message)}
/>
```

The button shows “Checking…” and ignores repeat clicks while the check is
pending. A throw or rejection calls `onError` with code `"internal-error"`
and the original `cause`. If the check takes longer than `beforeStartTimeoutMs`
(default 10,000 ms), the widget reports `"timeout"` and enables the button
again. Neither error starts a run. The widget ignores late answers after a
timeout or unmount. The host owns cancellation of any request it started.

## Package docs

The package READMEs ([`packages/core/README.md`](../../packages/core/README.md),
[`packages/widget/README.md`](../../packages/widget/README.md),
[`packages/mock/README.md`](../../packages/mock/README.md)) are short npm quick
references. The widget and mock READMEs also cover their full APIs.

- [`core.md`](./core.md) covers running a test, events, outcomes, result records,
  plan comparison, quality scoring, diagnostics, and testing.
- [`config.md`](./config.md) covers the config shape, validation vs
  normalization, loading the config file, target profiles, phase selection, and
  result submission.
- [`theme-tokens.md`](./theme-tokens.md) lists light and dark defaults, CSS
  properties, Tailwind aliases and runtime color mixes.

## Reference integration

The production app in [`apps/production`](../../apps/production) is the canonical
example. It is a deployable speed test built on core and the widget, so when
a doc says "the production app does this", you can read the actual integration.
Treat it as the worked reference for custom clients.

## What to read next

**Using Comet's UI in your own React app.** Install `@comet-speedtest/widget`
and read its [README](../../packages/widget/README.md). Load the config with
`loadAndNormalizeConfig` from [`config.md`](./config.md), pass it to
`SpeedTestWidget`, and handle `onResult`.

**Deploying the production app.** Read [`config.md`](./config.md) to write
`/comet.config.json`: targets, branding, theme, phase selection, and optional
`result.submitUrl`. The "A realistic /comet.config.json" section is the fastest
start.

**Building a custom UI.** Read [`core.md`](./core.md) first, especially
"Listening for events" and "Handling the outcome". Events (`sample`, `window`,
`latency-sample`, `phase-start`, `phase-reset`, `phase-complete`) drive a live
progress UI, and the `RunOutcome` carries the final numbers. Then skim
[`config.md`](./config.md) for `normalizeConfig` so you know what shape the
engine runs.

**Accepting config JSON.** Read "Validation vs normalization" and "Loading
/comet.config.json" in [`config.md`](./config.md). Use `validateConfig` to inspect
untrusted input and report problems. Use `normalizeConfig`, or
`loadAndNormalizeConfig`, to fill defaults and produce the strict shape the
engine runs against.

**Submitting or storing results.** Read "Result Records" in [`core.md`](./core.md)
and "Result submission" in [`config.md`](./config.md). `createResultRecord`
builds the envelope. Sending it is your job. Prefer `rawSamples: "strip"` for
anything stored or transmitted at volume.

**Writing tests.** Read "Testing your integration" in [`core.md`](./core.md).
Import `createTestSpeedTest` and `SyntheticMeasurementAdapter` from
`@comet-speedtest/core/testing` for stable, network-free results. Keep these out
of production code: the root `createSpeedTest` does not accept an adapter on
purpose.

## A custom client, end to end

This is the full path from config file to submitted result. Each step is covered
in depth in the guides above.

`createSpeedTest` measures the `targets` in the config it is given. It does not
read `targetProfiles` or `targetSelection`, so choosing a profile is the
caller's job: `selectConfiguredTarget` picks one and rebuilds the config around
its endpoints. The production app does the same.

```ts
import {
  createResultRecord,
  createSpeedTest,
  loadAndNormalizeConfig,
  selectConfiguredTarget,
} from "@comet-speedtest/core";

// selectedTarget keeps the profile's id, label and metadata (not its URLs), or
// is null when the config has no profiles. Pass { signal } to cancel selection.
const { config, selectedTarget } = await selectConfiguredTarget(
  await loadAndNormalizeConfig({ url: "/comet.config.json" }),
);
const engine = createSpeedTest(config);

const stopSamples = engine.on("sample", (event) => {
  // event.sample.phase is "download" | "upload".
  renderThroughput(event.sample.bitsPerSecond / 1_000_000);
});

const stopLatency = engine.on("latency-sample", (event) => {
  renderLatency(event.sample.latencyMs);
});

const outcome = await engine.run();
stopSamples();
stopLatency();

if (!outcome.ok) {
  // outcome.error.code is a known string. outcome.partial holds finished phases.
  showError(outcome.error.code, outcome.error.message);
} else {
  const result = outcome.result;
  renderResult(result);

  if (config.result.submitUrl) {
    const record = createResultRecord(result, {
      rawSamples: "strip",
      ...(selectedTarget ? { selectedTarget } : {}),
    });
    await fetch(config.result.submitUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(record),
    });
  }
}
```

`selectConfiguredTarget` throws `TargetSelectionError` when it cannot pick a profile: every
latency probe failed, or a forced `targetId` matches no profile. Its
`diagnostics` lists each candidate's result.

`run()` only throws (a `RunActiveError`) if you start a second run while one is active, so guard
against double-clicks instead of using `try/catch` for normal measurement
failures. Throughput and latency buckets on the result are nullable because a
phase can be skipped or fail, so check before reading. Both points are detailed
in [`core.md`](./core.md).
