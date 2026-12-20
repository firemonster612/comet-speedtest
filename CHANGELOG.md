# Changelog

## Unreleased

### Shorter measurements

- Idle latency now uses five probes. Each direction measures bytes over time after a 3-second warmup. Three cumulative estimates within 0.7% can end the phase at 4.5 seconds. The reported rate uses the first and last measured arrivals. A significant decline keeps the phase running to the cap, normally 8 seconds from the first payload byte. Long paths get at least two RTTs per bin and room for ten RTTs of measurement. Each phase has a 12-second ceiling including setup. If time runs out during warmup, Comet reports the available rate and sets `measuredFromWarmup`.
- Set `targets.uploadReceipts` to count incoming bytes at the server. After the first successful receipt, three consecutive errors switch to client counting. The local mock advertises receipts.
- Diagnostics include `stopReason` per direction, `uploadCounting` and `uploadReceiptsStartMs`. The widget flags drops over 10% on time-limited results.
- **Breaking config change.** Remove `method`, `percentile`, `samplesPerWindow`, `measuredWindowCount`, `warmupWindowCount` and `includePartialWindowAtLeastRatio` from `test.sampling`. Keep `intervalMs` or use the [new defaults](docs/library/config.md#sampling).
- Throughput results no longer include `method` or `percentile`. The diagnostics helpers now take `buildWindows(phase, samples)` and `finalBitsPerSecond(samples)`. Run IDs are 22-character base64url strings.

### Transport and data use

- Download and upload accept ordered URL lists. Round 1 passed 55 of 72 condition-direction pairs on eight HTTP/2 ports, up from 46 on one.
- Before idle latency, Comet probes all selected origins in parallel with the configured latency method and timeout. A blocked latency port falls back to the first reachable download URL. Diagnostics and the widget flag restricted runs. Round 1 still passed 50 pairs with two ports.
- Comet chooses 4 to 32 workers during warmup. Set a fixed count to override it. The new `connections` diagnostics record the initial count, final count and changes per direction. Round 2 needed 32 uploads to reach 1 Gbit/s link accuracy at 0.1% loss.
- Fetch uploads stream from the first request. At 50 Mbit/s and 200 ms RTT, round 1 mean upload rose from 14.9 to 41.3 Mbit/s.
- The first-byte deadline now allows at least 20 idle RTTs when enabled. Round 2 observed a successful 4.8-second startup at 600 ms RTT.
- A separate latency origin kept probes off busy connections in round 1, cutting median error against ping from roughly 150 ms to 2 ms.
- Round 2's 30-second trial averaged 3.06 GB per run. The default cap is 1 GB per phase, or 250 MB on cellular or Save-Data connections. Set `maxBytes` to override it or `null` to opt out. If the cap ends warmup early, Comet reports the available data and sets `measuredFromWarmup`.

### Breaking TypeScript changes

- Normalized download and upload targets are arrays. Omitted worker counts and byte caps resolve at run time. Hand-built diagnostics now need `connections`, `origins`, `restricted`, `dataLimit`, `stopReason`, `uploadCounting` and `uploadReceiptsStartMs`.

- `SpeedTestState` is now a readonly union keyed by `status`. All snapshot
  fields and runtime values stay the same. A complete snapshot requires a
  result. Failed and aborted snapshots require an error. Update hand-built
  snapshots to match their status, copy before editing, and use an intersection
  instead of extending or merging the old interface.

### Fixed

- **`useSpeedTest`: a kept `start` runs the current engine.** `start` used to
  capture the engine of the render it came from, so a `start` kept across a
  config change (in a timer, say) ran the replaced engine, which nothing
  listened to. It now reads the current engine when called, and `start` keeps
  its identity across renders, like `stop`. Found by the hook's formal check.

## 0.4.1 - 2026-12-19

### Changed

- **Widget: the live speed moves smoothly.** During a phase the dial eases
  toward the throughput of the last ~1.5 s (bytes over time), rising quickly and
  falling slowly, and shows four significant digits ("94.27 Mbps"), so it climbs,
  settles and keeps moving instead of jumping with every sample. Each phase's
  result is still exactly the engine's value.
- **Widget: finished results stay visible.** When download finishes, its result
  is pinned under the dial while upload runs.
- **Widget: details are collapsed by default.** Jitter, loaded latency, the
  connection-quality breakdown and the charts sit behind a "Details" button
  (`aria-expanded`). Their `data-comet-metric` hooks stay in the page.
- **Widget: separate download and upload charts.** Each phase is its own series
  on a shared scale, with no drop to zero where one phase ends and the next
  begins.

### Internal

- Formal verification: TLA+ checks of the engine run lifecycle (TLA-ts in
  `pnpm check`; TLC, Apalache and trace validation of the real engine in CI) and
  Lean 4 proofs of the sampling and latency math. See
  `docs/formal-verification.md`.

## 0.4.0 - 2026-12-19

### Added

- `@comet-speedtest/widget`: Comet's speed test UI as one React component,
  `SpeedTestWidget`, with prebuilt CSS scoped to the widget
  (`@scope (.comet) to (.ls-slot > *)`): no Tailwind, path alias or global
  styles needed. It also exports `ThemeToggle` and the `ColorScheme` type, and
  ships TypeScript types for `@comet-speedtest/widget/styles.css`. Children
  render in a slot below the results and keep their own styles. Stable
  `data-comet` test hooks. See `packages/widget/README.md`.
- `@comet-speedtest/mock`: local loopback speed test endpoints, with no runtime
  dependencies. `cometMockEndpoints()` is a Vite plugin that serves them from the
  dev server and logs one line at startup saying it serves the targets locally
  and disables result submission. `comet-speedtest dev --mock` uses the same
  handler. See `packages/mock/README.md`.
- `selectConfiguredTarget(config, { signal })` in `@comet-speedtest/core` applies
  `targetProfiles` and `targetSelection` the way the production app does.
- `useSpeedTest(config, { baseUrl, createEngine })`, and `start(options, onStart)`
  calls `onStart` with the engine's run id once the run starts.
- `selectTarget` takes `method` (`"HEAD"` by default) for its latency probe.
- create-app: `-y`/`--yes` accepts defaults for any prompt a flag doesn't set;
  generated projects get a `.gitignore` and a `$schema` pinned to their
  `@comet-speedtest/core` version; every mode has a `dev:mock` script.
- Releases run from `v*` tags (`.github/workflows/release.yml`), and `pnpm check`
  keeps every published package at one version that matches this changelog.

### Changed

- The widget takes `brand`, `content` and `theme` from its `config`; the props of
  the same names override only the keys they set (`theme.light` and `theme.dark`
  key by key).
- `--source` and `--core` projects validate `public/comet.config.json` with
  `validateConfig` (in a generated `scripts/check-config.mjs`) as part of
  `check`, so an invalid config fails it.
- The mock endpoints re-read `public/comet.config.json` on every request and
  answer malformed JSON with a 500 naming the file.
- Target selection probes with `test.latency.method`, so a deployment that sets
  `"GET"` (because its CDN blocks `HEAD`) can use target profiles.
- `@comet-speedtest/production` depends on `@comet-speedtest/core` and
  `@comet-speedtest/mock` with caret ranges, and the widget's UI libraries are
  caret ranges too, so hosts dedupe them.

### Breaking

- `@comet-speedtest/config` is now part of `@comet-speedtest/core`. Uninstall
  it and change the import specifiers; every name is the same:

  | Before                                | After                               |
  | ------------------------------------- | ----------------------------------- |
  | `@comet-speedtest/config`             | `@comet-speedtest/core`             |
  | `@comet-speedtest/config/schema.json` | `@comet-speedtest/core/schema.json` |
  | `@comet-speedtest/config/fields`      | `@comet-speedtest/core/fields`      |

  The form-builder metadata (`testSectionFields`, `testFieldDefault`,
  `TestFieldSpec`) is only on `@comet-speedtest/core/fields`. Point a
  `comet.config.json` `$schema` at
  `https://unpkg.com/@comet-speedtest/core/dist/comet.config.schema.json`. The
  widget's peer dependencies are `react`, `react-dom` and
  `@comet-speedtest/core`.

- `content.loadedLatencyLabel`, `content.readyStatus` and `content.shareLabel`
  are removed; they did nothing. Delete them from your config.
- `@comet-speedtest/core/diagnostics` no longer re-exports `selectTarget`.
  Import it from `@comet-speedtest/core`, or use `selectConfiguredTarget`.
- A second concurrent `run()` rejects with `RunActiveError`
  (`code: "run-active"`) instead of a plain object with code `"aborted"`. Code
  that treated that `"aborted"` as a user stop should check for `"run-active"`.
- `phase-complete` events are a per-phase union: narrow on `event.phase` before
  reading the phase's result.
- The bundled UI moved from the private `internal/ui` to
  `@comet-speedtest/widget`. `CometThemeProvider` is gone: the widget themes its
  own root. Pass `colorScheme` (and `theme`) to `SpeedTestWidget`, and
  `ThemeToggle` is controlled (`value`, `onChange`).
- `create-app --source` projects depend on `@comet-speedtest/widget` instead of
  copying the UI into `src/comet-ui`. To migrate an older project, follow
  "Migrating from a `--source` copy" in `packages/widget/README.md`.
- The default `theme.fontFamily` starts with `"Comet Space Grotesk"` (was
  `"Space Grotesk"`), the name the widget's `@font-face` uses. A custom
  `fontFamily` that named `"Space Grotesk"` to get the bundled font should use
  the new name.

### Fixed

- `{ workers: undefined }` and other `undefined` config fields keep their
  defaults instead of running at 0 Mbps.
- A forced `targetSelection.targetId` must name an existing profile.
- `createSpeedTest` accepts a parsed config with `diagnostics: null` (it threw a
  `TypeError`), and throws a `RuntimeConfigError` for a `null` config.
- `selectConfiguredTarget` rejects for an already-aborted signal even when there
  are no target profiles.
- The widget's scoped reset beats host element rules (`button { … }`,
  `h1 { … }`) for margin, padding, border, background, color and font.
- Mock endpoints end an upload the browser aborts quietly, instead of a Vite
  "Internal server error: aborted" overlay after every run.
- `create-app --source` no longer copies an orphaned `public/fonts/OFL.txt`.
- `comet-speedtest` accepts the `--` that `pnpm dev:mock -- --port 5000`
  forwards.
- An edited copy of a normalized config (`{ ...config, targets }`, frozen or
  not) is normalized again instead of trusted by its old `configHash`, so
  `createSpeedTest` and `useSpeedTest` run its new targets rather than the
  original's. `isNormalizedConfig` (from `@comet-speedtest/core`) tells a
  config `normalizeConfig` returned from a copy.
- The release workflow checks the tag and changelog notes before the full check,
  writes the release notes before publishing, publishes create-app last, fails
  clearly on an empty `NPM_TOKEN`, and retries transient network errors while
  waiting for npm.

## 0.3.1 - 2026-12-18

### Added

- `useSpeedTest` returns `latencySamples`: the run's idle and loaded latency
  probes so far, for a live latency readout. Like `samples`, a phase's entries
  are dropped when the engine resets that phase on upload fallback.

## 0.3.0 - 2026-12-18

### Added

- `@comet-speedtest/core/react` exports `useSpeedTest`, the hook the bundled UI
  uses. `react` (18+) is an optional peer dependency.
- `result.diagnostics.httpProtocol` records the HTTP protocol each direction ran
  over (`"h2"`, `"http/1.1"`, `"h3"`). Cross-origin endpoints must send
  `Timing-Allow-Origin` for the browser to expose it; otherwise it is `null`.
- `brand.logoDarkUrl` (logo for the dark color scheme) and `brand.homeUrl`
  (where the logo links; http(s) only) in `comet.config.json`.

### Changed

- Vite no longer needs `optimizeDeps: { exclude: ["@comet-speedtest/core"] }`.
  When worker URLs can't resolve (Vite dev pre-bundling, or a bundler that drops
  worker assets), core falls back to inline Blob workers. Those load as a lazy
  chunk, so production bundles don't pay for them.
- `SpeedTestDiagnostics` gains the required `httpProtocol` field, so code that
  builds diagnostics objects by hand must add it.

### Fixed

- `@comet-speedtest/config/schema.json` now ships in the package. 0.2.0 declared
  the export without the file.

### Docs

- Upload endpoints must answer the reachability probe (`HEAD`, or `GET` when
  `test.latency.method` is `"GET"`). A `403`/`405` still counts as reachable, but
  the browser logs it as a console error.

## 0.2.0 - 2026-10-12

This release fixes measurement accuracy, run lifecycle and config bugs found in a
codebase audit, and several developer-experience problems. It contains breaking
changes; see "Changed".

### Changed

- `DeterministicPhaseAdapter` (from `@comet-speedtest/core/testing`) now requires a
  `runIdleLatency` method. Custom adapters must add it.
- A listener that throws no longer fails the run. Every event is dispatched like
  DOM `EventTarget`: the exception is reported as uncaught and the other listeners
  still run. Call `stop()` to end a run from a listener.
- Errors outside a measured phase use the new `internal-error` code instead of
  `upload-failed` or `download-failed`, and `SpeedTestEvent` gains `phase-reset`.
  Both widen public unions, so an exhaustive `switch` over error codes or event
  types needs a new case. A live display that collects `sample`, `window` or
  `latency-sample` events should drop that phase's data on `phase-reset`.
- With a `measurementAdapter`, `createTestSpeedTest` now reports every transport
  as supported unless you pass `capabilities`; 0.1.0 detected them.
- `createSpeedTest` and `createTestSpeedTest` no longer swap in the synthetic
  adapter when `NODE_ENV` is `test`; pass `measurementAdapter` explicitly.
- A throughput phase that ends before any measured window now fails instead of
  reporting 0 bps.
- Quality scores for an activity are `unknown` when any of its inputs is missing.
- `createResultRecord(..., { rawSamples: "strip" })` also strips latency samples.
- `validateConfig` rejects URLs that can't be resolved against the base URL
  (pass `{ baseUrl }`), theme fields of the wrong type, and profile `metadata`
  that isn't plain JSON data.

### Added

- `phase-reset` event, emitted before the engine retries upload on `xhr-chunked`.
- With `SyntheticMeasurementAdapter`, `createTestSpeedTest` runs without network
  calls or Workers and gives identical measurements for identical config (only
  `runId` and the timestamps differ). Without an adapter it detects capabilities
  and measures over the network as before. `@comet-speedtest/core/testing` also
  exports `IdleLatencyOptions`, `PhaseOptions` and `PhaseEventSink` for adapter
  authors.
- `--help` / `-h` for `create-comet-speedtest-app` and `comet-speedtest`.
- Generated projects explain that the endpoints need a real server and mark
  placeholder URLs.
- The packages ship their sources, so declaration maps resolve.

### Fixed

- Upload streaming is detected correctly, so Firefox and Safari use XHR upload.
- Fetch-stream upload counts a chunk only after fetch takes it.
- Window throughput is total bytes over total duration, not a mean of per-sample
  rates.
- `maxDurationMs` can no longer hide a phase where every worker failed.
- GET latency and reachability probes cancel their response bodies, and abort
  listeners no longer leak.
- A run started from a `result` or `error` listener can be stopped, and stopping
  from the last `phase-complete` listener ends the run as aborted.
- Messages from a failed upload attempt no longer arrive after the fallback, and
  the fallback is remembered only after the retry succeeds.
- Quality scoring reads loaded latency without requiring the idle phase.
- The React controller stops the run on unmount, ignores events from superseded
  runs, and no longer gets stuck at "running" under StrictMode or `<Activity>`.
- The production app ties result submissions to their run, times them out after
  15 seconds, and clears them when a new run starts.
- `normalizeConfig` no longer freezes the caller's `metadata` or throws a bare
  `TypeError` for a bad URL, and `loadRuntimeConfig` wraps network failures in
  `RuntimeConfigError`.
- `pnpm pack` builds the packages before packing and fails if an entry point is
  missing.

## 0.1.0 - 2026-06-30

### Added

- Initial `@comet-speedtest/core` package for browser speed-test runs, result
  records, plans, quality scoring, diagnostics, and test helpers.
- Initial `@comet-speedtest/config` package for runtime config defaults, validation,
  normalization, loading, and export helpers.
- Production app source for deployments that load `/comet.config.json`.
- Playground source for tuning runtime config and endpoint behavior.
- Open-source project files: MIT license, contribution guide, security policy,
  issue templates, and pull request template.
