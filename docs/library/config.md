# Runtime config

`@comet-speedtest/core` owns the JSON-compatible runtime config that drives a
Comet speed test. It is the input the production app reads from a deployment file,
and the same shape custom clients pass to `createSpeedTest`. Core provides the
defaults, the validation, the normalization, the file loading, and the export
helpers so you do not have to hand-roll any of it.

This is the full guide. The "Runtime config" section of
`packages/core/README.md` is a shorter version of the same material.

## Mental model

There are two config shapes, and the distinction matters:

- **`RuntimeConfig`** is the loose, author-facing shape. Almost every field is
  optional. This is what a person writes in `comet.config.json`, and what
  `validateConfig` checks.
- **`NormalizedSpeedTestConfig`** is the strict, engine-facing shape. Relative
  URLs resolve to absolute URLs, the theme expands, and the engine freezes
  the object. An omitted worker count stays unset until the run checks which
  origins respond. This is what `createSpeedTest` actually
  runs against.

`normalizeConfig` turns the first into the second. `createSpeedTest` can do that
normalization internally, so a small custom client can pass a `RuntimeConfig`
straight to the engine:

```ts
const engine = createSpeedTest(runtimeConfig);
```

Normalize manually when your app needs to do something with the normalized config
before or outside the run:

- show validation errors or unknown-field warnings before creating the engine.
- resolve and inspect the final target URLs.
- read the `configHash` or `diagnostics.source` for logs, support tickets, or
  result grouping.
- select a target profile and rebuild the config for that target.
- cache, export, or hand the same frozen config to more than one engine.

```ts
const config = await loadAndNormalizeConfig({ url: "/comet.config.json" });
const engine = createSpeedTest(config);
```

Both paths run the same normalization logic. The difference is ownership: passing
raw config to `createSpeedTest` is the convenience path, while manual
normalization gives your app a chance to inspect and use the normalized shape
directly. Normalization fills defaults, resolves relative target URLs against a
base URL, records provenance under `diagnostics` (`source`, `configHash`,
`unknownFields`, `normalizedAt`), and freezes the result so nothing mutates it
after the fact. Your input objects, such as profile `metadata`, are copied rather
than frozen. `metadata` must be plain JSON data; validation rejects functions,
class instances, cycles and non-finite numbers. Fields set to `undefined` are
allowed.

## Install

```sh
pnpm add @comet-speedtest/core
```

Every helper on this page is a root export of `@comet-speedtest/core`. The
package also exports a Draft-07 JSON Schema at
`@comet-speedtest/core/schema.json` (generated during build at
`dist/comet.config.schema.json`) for `$schema` autocomplete and inline validation
in `comet.config.json`.

## A minimal config

The only required fields are the download and upload targets:

```ts
import { normalizeConfig } from "@comet-speedtest/core";

const config = normalizeConfig({
  targets: {
    download: "/speedtest/download/large.bin",
    upload: "/speedtest/upload",
  },
});
```

`targets.latency` is optional; when omitted it defaults to the first download URL.
Everything else (theme, content, test knobs, result submission) takes documented
defaults, so the minimal target config is a complete config.

## Validation vs normalization

These are two different operations and you will use both.

**`validateConfig(input)`** accepts `unknown` and never throws. It tells you
whether a config is usable and what is wrong with it:

```ts
import { validateConfig } from "@comet-speedtest/core";

const validation = validateConfig(untrustedInput);

if (!validation.ok) {
  // validation.issues: { path, message, severity: "error" | "warning" }[]
  for (const issue of validation.issues) {
    console.error(`${issue.path}: ${issue.message}`);
  }
}

// Fields the schema does not recognize, regardless of ok.
console.log(validation.unknownFields);
```

Use `validateConfig` when the input is untrusted - a pasted blob, an uploaded
file, a form - and you want to report problems without crashing.

**`normalizeConfig(config, options?)`** validates and then builds the strict
shape. It **throws** a `RuntimeConfigError` if a known section is malformed:

```ts
import { normalizeConfig, RuntimeConfigError } from "@comet-speedtest/core";

try {
  const config = normalizeConfig(input, { source: "comet.config.json" });
} catch (error) {
  if (error instanceof RuntimeConfigError) {
    console.error(error.message);
  }
}
```

Unknown fields are tolerated by default - they are reported as warnings and
carried in `diagnostics.unknownFields` so a deployment can ship forward-compatible
data without breaking. If you want unknown fields to be a hard error, pass
`strict: true`:

```ts
normalizeConfig(input, { strict: true }); // unknown fields now throw
```

The rule of thumb: validate when you want to inspect and report; normalize when
you are ready to run and want defaults filled in.

A normalized config is frozen. To change one, normalize an edited copy without
its `diagnostics` (which `strict: true` rejects as an unknown field), or call
`normalizeConfigWithTargets` for new targets:

```ts
const { diagnostics, ...input } = config;
const rebranded = normalizeConfig(
  { ...input, brand: { name: "Acme" } },
  { strict: true },
);
```

`isNormalizedConfig(value)` is true only for an object `normalizeConfig`
returned, so core and the React hook normalize an edited copy again instead of
trusting the `configHash` it inherited.

### baseUrl and relative URLs

`normalizeConfig` resolves relative target URLs (and a relative
`result.submitUrl`) against a base URL. Pass it explicitly:

```ts
const config = normalizeConfig(input, {
  baseUrl: "https://speed.example.com/",
});
```

When you do not pass `baseUrl`, the default is `location.href` in a browser and
`http://localhost/` outside a browser. A config full of relative URLs is portable
across deployments precisely because the base is supplied at normalization time,
not baked into the file. If your test endpoints live on a different origin than
the page, either write absolute URLs in the config or pass the matching
`baseUrl`.

`validateConfig` takes the same option, `validateConfig(input, { baseUrl })`, with
the same default. It reports every target URL, target profile URL, and
`result.submitUrl` that cannot be parsed against that base (for example
`"http://["`), with the field path and the bad value. `normalizeConfig` passes
its base to validation, so an unparseable URL surfaces as a `config-invalid`
`RuntimeConfigError`.

## Loading /comet.config.json

The production app and most custom clients keep their config in a file served at
`/comet.config.json`. Two helpers fetch it:

`loadRuntimeConfig` fetches and parses JSON only. It returns the loose
`RuntimeConfig` and does not normalize:

```ts
import { loadRuntimeConfig } from "@comet-speedtest/core";

const runtime = await loadRuntimeConfig({ url: "/comet.config.json" });
```

`loadAndNormalizeConfig` fetches and normalizes in one step, returning the strict
shape ready for `createSpeedTest`:

```ts
import { loadAndNormalizeConfig } from "@comet-speedtest/core";

const config = await loadAndNormalizeConfig({ url: "/comet.config.json" });
console.log(config.targets.download); // array of absolute URLs
```

Both default `url` to `/comet.config.json`, so you can call them with no
arguments. Both accept an `AbortSignal` for cancellation:

```ts
const controller = new AbortController();

const config = await loadAndNormalizeConfig({
  url: "/comet.config.json",
  signal: controller.signal,
});
```

`loadAndNormalizeConfig` also accepts `source` (defaults to the URL, recorded in
diagnostics), `baseUrl`, and `strict`. A fetch that fails (network error, CORS,
unreachable server, or a non-2xx status) or returns invalid JSON throws a
`RuntimeConfigError` with code `config-load-failed`. Aborting through `signal`
rejects with the abort error instead, so you can tell cancellation apart from a
failed load.

## Targets

`targets` is the one required section:

```ts
interface RuntimeTargets {
  download: string | string[];
  upload: string | string[];
  latency?: string;
}
```

A single URL still works. For multiple connections, give each phase an ordered,
nonempty list. Comet rejects duplicate URLs within a phase after resolving
relative paths. Normalized configs always hold arrays for download and upload,
including in target profiles.

```json
{
  "targets": {
    "download": ["https://speed.example.com/d", "https://speed.example.com:8444/d"],
    "upload": ["https://speed.example.com/u", "https://speed.example.com:8444/u"],
    "latency": "https://speed.example.com:8452/ping"
  }
}
```

Chrome typically shares one HTTP/2 connection across requests to the same
origin. Use different ports or hostnames to open independent connections.
Chrome can coalesce hostnames on the same IP when one certificate covers
both. Different ports avoid that problem. Allow CORS from the page on
each cross-origin endpoint.

- **Download** serves a large file or a stream.
- **Upload** accepts PUT or POST with the same body, and reads and discards
  it until EOF or cancellation. A fetch upload streams continuously from its
  first request until the worker stops. Replying before draining the body
  interrupts the stream. See [upload method](#upload-method).
- **Latency** responds quickly to HEAD or GET. It defaults to the first
  download URL. A separate origin keeps loaded-latency probes off the bulk
  connections. In round 1, median absolute error against simultaneous ping
  fell from about 150 ms to 2 ms.

### Upload method

Streaming fetch uploads always POST. XHR uploads use PUT when the server
accepts it, because WebKit on Linux (WPE and WebKitGTK, common on set-top boxes
and embedded browsers) opens a new connection for every XHR POST but reuses
connections for PUT. On a 300 Mbit/s, 200 ms path, POST read 66.5% low there and
PUT 2.0% low. Chromium and Firefox reuse connections for both.

Before any XHR worker starts, Comet sends one 1 KiB PUT to the first upload
URL. If it succeeds, every upload request in the test uses PUT. If it fails in
any way, the whole test uses POST: a non-2xx status such as 403, 405 or 501, a
CORS preflight that leaves out PUT, a reset connection, or no answer within
2.5 seconds or twelve idle round trips, whichever is longer. Only this first
request decides; a later PUT failure is an ordinary upload error, and a test
never mixes methods. `diagnostics.uploadMethod` and
`diagnostics.uploadMethodFallback` report the outcome.

POST-only servers keep working. Their uploads start one request later, or after
the timeout if the server never answers PUT. To use PUT cross-origin, list it
in `Access-Control-Allow-Methods`. Real Safari (CFNetwork) is untested.

### Upload receipts

Set `targets.uploadReceipts` to the receipt URL on the latency origin, for
example `https://probe.example.com/speedtest/upload/receipts`. All upload
ports must share a counter. Comet adds `cometTest=<runId>` to every upload
and receipt URL. The ID encodes 16 random bytes as 22 unpadded base64url characters.

Once an upload worker reports bytes, the client polls every 250 ms with
at most one request in flight. Return a non-cacheable JSON object such as
`{"bytes":420000,"serverMs":1340,"nowMs":1343}`. Count payload bytes as
they arrive. Both timestamps use the server's monotonic clock in milliseconds.
`serverMs` marks the last read. Return 400 for malformed IDs and an empty
404 for unknown or expired IDs. Allow the same browser origins as the probes.

Both upload and download receipts can include `minRttMs`, the smallest TCP
round-trip time across sockets registered to this `cometTest`. Report it in
milliseconds to one decimal place and omit it until a socket is registered.
Comet uses it to [detect TCP proxies](core.md#tcp-proxies-and-download-counting).
A suspected proxy leaves upload counting unchanged.

A 404 before the first receipt means the sink may still be waiting for
bytes. Starting at the first worker progress report, Comet allows 3 seconds
or the warmup plus eight idle round trips, whichever is longer, for the
first successful receipt: on a slow line the queue holds seconds of data.
A poll that hasn't answered keeps its connection until the first-receipt
deadline, or, after that, for three timeouts of 2 seconds or six idle round
trips each, when it counts as three failures: aborting it would close its
HTTP/1.1 connection, and the next poll would wait for a handshake through
the full queue. The phase limits still apply.
The rate uses differences in bytes and read timestamps. Without an
endpoint, Comet counts uploads in the browser, except XHR uploads on a slow line
(under about 4 Mbit/s): those count the requests the server answered, and have no
value if a running worker got no answer. Streaming uploads keep the browser's count. If polling stops (three
consecutive errors, including 404s) or the phase ends before a usable pair
arrives, Comet keeps two or more measured receipt bins. Otherwise a fast
upload falls back to browser counts, and a slow one (under about 4 Mbit/s, by
the receipts once they carried 250 kB, else by the XHR requests the server
answered) has no value, and
[`diagnostics.unmeasured`](core.md#when-one-direction-cant-be-measured) gives the
reason. With neither, the line counts as
slow, so an HTTPS/HTTP/2 (streaming) upload whose receipt service never answers
has no value at any speed: the browser counts bytes handed to socket buffers, many times
what arrived on a slow line. A byte limit that ended the upload early also
falls back. `diagnostics.uploadCountingFallback` reports why and when polling
stopped, also when the measured bins were kept.

### Download receipts

Set `targets.downloadReceipts` to a download counter on the latency origin,
for example `https://probe.example.com/speedtest/download/receipts`. Comet
adds `cometTest=<runId>` to every download request. If the fastest successful
idle probe took less than 36 ms, or no idle probe succeeded, Comet counts in
the browser and polls only for [loss](core.md). Otherwise it polls the counter as it polls [upload receipts](#upload-receipts), with the same
response, startup grace, error and fallback rules. Each download receipt also
carries `requests`, the number of this test's download requests the server
registered, for example `{"bytes":420000,"serverMs":1340,"nowMs":1343,"requests":6,"minRttMs":41.2}`.
Register a request before sending its response. If a receipt reports fewer
requests than had responded before Comet sent the poll, the server missed a
download and would count low, so Comet switches to browser counts with
`registration-mismatch`. When responses arrived after the last poll, Comet
polls once more as the phase ends, so every response is checked. A server
that can't count a test answers 409 with `{"uncounted": REASON}`, where
REASON is up to 32 lowercase letters and hyphens. Comet switches to browser
counts at once and reports the reason.

Download receipts can also carry `segsOut`, `segsRetrans` and `dsackDups`:
the TCP segments the server sent and resent on the test's connections, and
the resends the receiver reported it already had (D-SACK). Comet reports
(`segsRetrans` − `dsackDups`) ÷ `segsOut` after warmup as
`diagnostics.loss.download`.

Count what reached the client's sockets on every download origin: bytes the
client acknowledged in order plus data it acknowledged selectively (SACK).
A browser reads only in-order data. After a loss, later data waits in the
receiver's kernel until the resend fills the gap, so in-order counts lag the
wire, then catch up in a burst. On long, lossy paths that burst can land
inside the measured window. A server count that includes SACKed data does
not wait for the gap, so Comet uses fixed window ends for it. Browser counts
keep the window-edge shift that moves each end past held-back data.

Over HTTPS, report payload bytes: remove TLS record and HTTP/2 frame
overhead, and keep receipt polls and latency probes off the connections the
count reads. Count no test whose HTTP/2 connection also carried another
test's downloads.

NetPulse reads these counters from the kernel's `tcp_info` for each
registered connection. Without the endpoint, or when it falls back,
`diagnostics.downloadCounting` is `client` and
`diagnostics.downloadCountingFallback` reports why.

### Reachability and restricted results

Before idle latency, Comet probes each distinct origin needed for the run
in parallel, including the latency origin. It uses the first selected URL on
each origin and the same `test.latency.method` and `test.latency.timeoutMs`
for all requests (HEAD and 2500 ms by default). Any HTTP response proves
connectivity, including a 405 from a POST-only endpoint.

Warmup waits for each worker's first payload, up to the phase budget.
Downloads allow at least one second or eight idle round trips from dispatch,
whichever is longer. Uploads allow at least 2.5 seconds or twelve idle
round trips to account for preflight and the first request. A slow worker
keeps running after that wait. A worker that never delivers by the end
of the phase reports a recoverable error if its deadline passed.

If the latency origin is blocked, idle and loaded latency use the first
reachable download URL. An upload-only run uses the first reachable upload
URL instead. Either fallback marks the run as restricted.

Comet skips origins that time out or fail at the network or CORS layer for
this run. It checks again on the next run. If a selected phase loses all its
origins, the run fails with `target-unreachable`. Each phase defaults to one worker
per reachable origin, with a minimum of four and a maximum of 32. An explicit
`test.download.workers` or `test.upload.workers` count from 1 to 32 stays fixed,
even when some origins fail. Workers cycle through the reachable URLs.

`diagnostics.origins.download` and `.upload` report the counts `advertised`,
`reachable` and `used`. A worker override can leave reachable origins unused.
Only a failed reachability check sets `diagnostics.restricted`. The widget
then displays `content.restrictedNotice` under the result.
With `test.latency.reachabilityCheck: false`, Comet assumes every origin
is available.

### HTTP protocol and connection limits

Comet treats plain HTTP as HTTP/1.1. On HTTPS it reads the reachability
probe's `PerformanceResourceTiming.nextHopProtocol`. Send
`Timing-Allow-Origin` on cross-origin responses so the browser exposes this
field. Comet assumes HTTP/2 when the protocol is unknown, the header is
missing or probes are disabled on HTTPS.

- HTTP/1.1 allows up to six parallel connections per origin. Four bulk
  origins can supply up to 24 connections with an explicit worker count.
  Automatic counts plan four on an origin that also answers loaded-latency probes
  or receipts, which would otherwise wait for a free connection. An explicit count
  that takes all six there leaves that direction without latency under load.
- Automatic downloads plan one connection per 10 ms of idle RTT, and at least
  four or one per origin. Past that minimum they start in two waves: the
  minimum first, then the rest at the end of the first bin while the transfer
  is still in slow start, or only enough to cover the bandwidth-delay product
  at the rate seen. On a 0.25 Mbit/s line, 30 sockets of ten packets each
  overflowed the queue for seconds.
- Automatic uploads cover the bandwidth-delay product at the download rate,
  eight full packets per connection (2 MiB per connection after a download
  of 2 Gbit/s or more), with the same minimum and at most 24 HTTP/1.1
  connections. XHR upload requests start at 64 KiB. Without upload receipts they
  start at 16 KiB below 200 ms of known idle RTT, so a slow line answers enough of them to
  count. From 200 ms they last thirty round trips instead of ten, so connections
  idle less.
- HTTP/2 and HTTP/3 multiplex workers on one connection per origin. A single
  HTTP/2 origin still gets four workers by default.
- On a mixed set, workers take turns across URLs, skipping origins at their
  connection limit while another has room. Extra workers share connections
  or queue in the browser.

`diagnostics.connections.download` and `.upload` list the origin, protocol
and planned parallel connections for each assigned origin. These are
estimates. The browser manages sockets. `diagnostics.transport` reports
`h1`, `h2` (including HTTP/3), `mixed` or `null` for no planned transfers.

If any assigned upload origin uses HTTP/1.1, automatic upload starts with
`xhr-chunked` across the phase. Configure [upload receipts](#upload-receipts)
to count bytes received by the server. Without receipts, browser progress
events can count buffered bytes before delivery and overstate upload speed.
`diagnostics.measurementBasis.upload` identifies the source.

Use HTTPS on untrusted networks. Intermediaries can read or alter plain HTTP
traffic. A proxy that buffers or compresses transfers can distort the result.

See [examples/nginx](../../examples/nginx/README.md) for a ready-to-use HTTP/2
Nginx setup with a body-draining upload discard backend.

## Target profiles

A target profile is a named set of endpoints. Profiles let one deployment offer
several server locations and choose between them at run time, instead of
hard-coding one server.

```ts
const config = normalizeConfig({
  targets: {
    download: "/fallback/download.bin",
    upload: "/fallback/upload",
  },
  targetProfiles: [
    {
      id: "iad",
      label: "Ashburn",
      targets: {
        download: "https://iad.example.com/download.bin",
        upload: "https://iad.example.com/upload",
        latency: "https://iad.example.com/latency",
      },
    },
    {
      id: "sfo",
      label: "San Francisco",
      targets: {
        download: "https://sfo.example.com/download.bin",
        upload: "https://sfo.example.com/upload",
        latency: "https://sfo.example.com/latency",
      },
    },
  ],
  targetSelection: {
    strategy: "lowest-latency",
  },
});
```

`targetSelection.strategy` is either `"lowest-latency"` (probe each profile and
pick the fastest to respond) or `"forced"` (always use a specific profile, named
by `targetId`). The top-level `targets` stays as the fallback used when no profile
is selected.

Selection itself lives in `@comet-speedtest/core`. `selectConfiguredTarget`
picks a profile and rebuilds the normalized config around its endpoints:

```ts
import { selectConfiguredTarget } from "@comet-speedtest/core";

const { config: configForRun, selectedTarget } = await selectConfiguredTarget(config);
```

It combines `selectTarget` and `normalizeConfigWithTargets`, which you can call
directly for a custom flow.

The engine never applies `targetProfiles` or `targetSelection` itself: a config
passed straight to `createSpeedTest` measures the top-level fallback `targets`.
[A custom client, end to end](./README.md#a-custom-client-end-to-end) shows the
complete selection step.

## Phase selection

`test.selection` sets which phases run by default and whether latency is sampled
under load:

```ts
const config = normalizeConfig({
  targets: {
    download: "/speedtest/download/large.bin",
    upload: "/speedtest/upload",
  },
  test: {
    selection: {
      phases: ["idle-latency", "download"],
      loadedLatency: { download: true, upload: false },
    },
  },
});
```

`phases` is any subset of `"idle-latency"`, `"download"`, `"upload"`.
`loadedLatency` is a single boolean (both directions) or per-direction flags. The
default selection runs all three phases with loaded latency on for both
directions. A caller can override this per run via `engine.run({ selection })`
(see `docs/library/core.md`); the config sets the default.

## Test knobs

`test` also carries the measurement parameters. All have defaults, so set only
what you need to change.

Both `test.download` and `test.upload` accept `workers`, `transport` (default
`"auto"`) and these limits. Upload also accepts `allowFallback`,
`fallbackTransport` and chunk sizes.

- `firstByteTimeoutMs` sets the minimum deadline for the first data. Comet
  waits for the greater of this value (default 3000 ms) and 20 times the
  median idle RTT. Without an idle reading it uses the configured value.
  The clock starts when the first worker signals it is sending a request.
  Bytes from any worker satisfy the watchdog. Zero disables it.
- `maxDurationMs` defaults to `null`. Set it to impose an earlier deadline
  from phase start, including connection setup.
- With `maxBytes` omitted, the automatic cap starts at 1 GB per phase.
  During warmup it scales to six seconds at the average reported byte rate,
  with a 1 GB floor. At 400 MB/s the cap is 2.4 GB. Without warmup it stays
  at 1 GB. Save-Data and cellular connections use 250 MB without scaling.
- `autoMaxBytes` limits the automatic cap in each direction. It defaults to
  10,000,000,000 bytes (10 GB) and can lower even the starting cap.
  Set `test.download.autoMaxBytes` and `test.upload.autoMaxBytes` separately.
- An explicit `maxBytes` number stays fixed on every network. Set it to
  `null` for unlimited bytes. Both settings bypass `autoMaxBytes`.
  The counter includes warmup and any failed streaming upload before an XHR
  retry. Workers report in batches, so bytes already in flight can put actual
  data use above the limit.

The estimator uses the measured windows available. If a byte or time cap leaves
none, Comet estimates throughput from the windows after slow start, or from
all of them if those don't fill one bin. The phase's `diagnostics.dataLimit` entry
sets `measuredFromWarmup: true` in that case.

`diagnostics.dataLimit.download` and `.upload` report the effective
`maxBytes` and whether the byte cap ended the phase (`reached`). The widget shows
`content.dataLimitNotice` once if either cap ended a phase.

When either final speed exceeds 1.05 Gbit/s, the widget shows
`content.highSpeedNote` once below the results. It defaults to "Browser tests
can underestimate speeds above 1 Gbit/s." Set it to `""` to hide the note.
It has no effect on the measured speeds.

When median idle RTT exceeds 50 ms and the run takes longer than 15 seconds,
the widget shows `content.longPathNote`. It defaults to "Long-latency connection: this test took longer to measure accurately."

When the upload raised median latency by less than 3% over idle, it never
filled the bottleneck queue, so packet loss rather than the line set its speed.
Comet sets `diagnostics.lossLimited`. The flag is experimental: it was validated
only on tail-drop queues, and flow-queuing AQM (fq_codel, CAKE) keeps latency
near idle at full rate, so it can fire there by mistake. The widget does not show
`content.lossLimitedNote` in this version; the key is accepted and unused.

`content.checkingLabel` ("Checking…") labels the action button while
[`beforeStart`](README.md#check-a-session-before-starting) runs.

When a direction has `varied: true`, the completed result shows its measured
range below the other notes: `content.variedDownloadNote` ("Download speed
varied during the test, between {low} and {high}.") or
`content.variedUploadNote` ("Upload speed varied during the test, between {low}
and {high}."). The widget formats both ends with the same precision and
units as the headline. If both directions varied, it shows the one with the wider
range: a direction can be flagged because the other one showed the line changing.
Set a note to `""` to hide it.

When a direction [couldn't be measured](core.md#when-one-direction-cant-be-measured),
the widget shows `content.unmeasuredNote` in place of its number. It defaults to
"Couldn't measure on this connection." Set it to `""` to show `--` instead.

If a phase ends with `budget`, `cap` or `trend` and the average speed drops by
more than 10% from the first to the last third of its measured bins, the widget
shows `content.speedDropNotice` once, unless the direction has `varied: true`:
the range note covers those, for the direction with the wider range. It defaults to "Speed dropped during the test; showing the sustained rate."
Set the notice to `""` to hide it.

### Sampling

Both directions use `test.sampling`. The defaults are:

| Field           | Default | Meaning                                                                    |
| --------------- | ------- | -------------------------------------------------------------------------- |
| `intervalMs`    | 500     | Bin duration                                                               |
| `warmupMs`      | 3000    | Time before the first arrival eligible for the reported rate               |
| `minMeasuredMs` | 500     | Minimum elapsed measurement time before testing stability                  |
| `stableBins`    | 3       | Number of recent cumulative estimates to compare                           |
| `tolerance`     | 0.007   | Maximum difference from the latest estimate as a fraction of that estimate |
| `capMs`         | 8000    | Time from the first payload byte, shared across transport retries          |

Comet widens bins to at least twice the idle RTT. For the stability check
it rounds warmup up to whole bins, then requires at least ten idle RTTs
of measurement. The sampling cap extends to fit thirty round trips after
warmup when the configured cap leaves room, within the 12 s phase limit.
A stable stop needs 3.5 s of transfer after the first second (or two bins),
a little longer than one step of a satellite line's rate cycle. The earliest
stable stop at the defaults stays 4.5 seconds after the first payload byte.
A stable stop also requires the population standard deviation of the
measured bin rates to be at most 5% of their mean, and warmup after that
first second within 10% of the measured rate.

A line is **changing** when its rate rises by 15% or more after slow start (the
first second, or ten idle round trips) and the next level, if there is one, holds it,
or falls while latency under load is at least 30 ms above idle: by 15% or more
on a download and 25% on an upload, counted from slow start on. A steady line
does neither: a late packet lifts one level only, and a policer's burst or loss
slows a transfer without filling a queue. A level spans at least 700 ms and
250 kB. Uploads at 100 ms idle RTT or more, under 4 Mbit/s before they run on, or counted in the
browser can't show it, since their bins vary on a steady line, and neither can an
upload that loss holds back.

A direction on a changing line never stops as stable, reports the mean of every
bin after slow start (warmup included), and is flagged `varied`. One that only
fell, and never rose again, reports its latest level instead: a shaper's burst may
have ended. If the download was changing, the upload counts as changing too and
averages everything after slow start, a shaper's burst included (after warmup if
the browser counted it, as socket buffers fill first; from its first receipt if
it is under 4 Mbit/s, as always). If only the
upload was, the download that ended before it is flagged.

An upload whose server receipts carried under 250 kB in all doesn't stop as
stable. If they carried at least 100 kB by its normal end, it runs on until they
reach 250 kB. Most uploads from about 0.2 Mbit/s get a reading that way.

At its normal end (the cap or the time budget) a phase runs on while its running
mean still moves by more than 2% (and more than bin-to-bin noise explains) over
the last 3 seconds, and stops once it holds, or once the line went silent for
3 seconds. A phase counted in the browser also runs on if the line is
silent just then, to tell a dropout from a dead line (an upload at 100 ms idle RTT or
more only after a changing download). One counted on the server keeps the rate the
line had. On a changing line that hasn't both
risen and fallen yet, it runs on for at least 3 seconds. A change that first
shows in the last bin comes too late for that. A decline without a
queue doesn't extend, unless the line dropped out in between. Such a download reports no more than its latest level, the
mean of the second half of its measured span, and is flagged `varied`.
Extensions end within a 28 s test, or the normal budget where that is longer.

A line that dies keeps the rate it had. A silence at the end of a phase (under 1%
of the warmup rate) is left out, along with the bin it began in, when it lasts at
least 450 ms and twice as long as any gap before it, and the phase carried 250 kB.

A downward slope significant at 95% (Student's t for the number of bins) with a fitted
drop greater than 5% of the mean keeps the phase going to the cap.
Without an extension, the deadline is 12 seconds from phase start, including
connection setup. A byte limit or an explicit `maxDurationMs` can end a phase sooner.

The whole-test budget starts at Go and includes reachability and idle probes.
It is 14.6 seconds up to 50 ms median idle RTT, then adds 150 ms per extra
millisecond of RTT through 80 ms and 40 ms per millisecond thereafter.
Comet reserves 550 ms for scheduling and displaying the result. Upload gets
one extra second in the split and any unused download time. Even if probes
time out, each phase keeps its first-byte allowance from request dispatch.
The phase limits always apply. Comet skips the whole-test budget if every
idle probe fails. Browser stalls can still delay the result.

When the budget cuts a server-counted upload, the result uses the total
bytes and duration after the first two seconds of receipt bins. Missed polls
do not count as bins. Stability checks
still use the configured warmup. This gives variable rates more time to
average out without extending the test.

### Latency

- `test.latency` - `idleRequests` (default 5), `loadedIntervalMs` (default 400),
  `timeoutMs` (default 2500), `method`
  (`"HEAD"` or `"GET"`; with `"GET"` each probe's response body is cancelled once
  its headers arrive, so probes don't compete with the throughput phases),
  `enabled` (latency phase on by default), and
  `reachabilityCheck` (on by default, independent of `enabled`).

## Result submission

`result` controls what happens with a finished run's record:

```ts
interface RuntimeResultConfig {
  submitUrl?: string | null; // default null: no submission
  includeRawSamples?: boolean; // default false
}
```

When `submitUrl` is set, the production app builds a result record (see
`createResultRecord` in `docs/library/core.md`) and POSTs it as JSON to that URL.
A submission that gets no response within 15 seconds counts as failed. The
status is tied to the run it belongs to, so a slow response from an earlier run
never replaces the status of a newer one.
A relative `submitUrl` is resolved against the base URL during normalization, the
same as target URLs. When `submitUrl` is `null` (the default), no submission
happens. `includeRawSamples` defaults to `false`; leave it off unless a downstream
consumer needs per-sample detail, since raw samples make payloads larger and more
identifying.

## Other config sections

A full `RuntimeConfig` also carries presentation settings the production app uses.
The library does not need them to run a test, but they are part of the same file:

- `brand` - `name`, `logoUrl`, `logoDarkUrl` (dark-scheme logo), `homeUrl`
  (http(s) link for the logo), `faviconUrl`, `serverLabel`.
- `theme` - `colorScheme` (`"light" | "dark" | "system"`), `light` and `dark`
  palettes, `fontFamily`, `radius`. Palette colors, `fontFamily`, and `radius`
  must be strings; validation does not check their CSS syntax.
- `content` - the UI copy (`title`, `subtitle`, button labels, status strings).

`$schema` is allowed at the top level and ignored by normalization.

## A realistic /comet.config.json

```json
{
  "$schema": "https://unpkg.com/@comet-speedtest/core/dist/comet.config.schema.json",
  "brand": {
    "name": "Acme Speed",
    "logoUrl": "/brand/logo.svg",
    "logoDarkUrl": "/brand/logo-dark.svg",
    "homeUrl": "https://acme.example/",
    "faviconUrl": "/brand/favicon.svg",
    "serverLabel": "Acme Ashburn"
  },
  "theme": {
    "colorScheme": "system"
  },
  "content": {
    "title": "Acme Internet Speed Test",
    "subtitle": "Check your download, upload, and latency."
  },
  "targets": {
    "download": "/speedtest/download/large.bin",
    "upload": "/speedtest/upload",
    "latency": "/speedtest/latency"
  },
  "test": {
    "download": { "workers": 4 },
    "upload": { "workers": 4 },
    "selection": {
      "phases": ["idle-latency", "download", "upload"],
      "loadedLatency": { "download": true, "upload": true }
    }
  },
  "result": {
    "submitUrl": "/api/speed-results",
    "includeRawSamples": false
  }
}
```

This uses same-origin endpoints (no CORS to configure), runs all three phases with
loaded latency, and submits a stripped result record to a same-origin API.

## Exporting config

`exportConfig` serializes a config back to JSON text, formatted with two-space
indentation and a trailing newline, ready to write as `comet.config.json`:

```ts
import { exportConfig } from "@comet-speedtest/core";

const json = exportConfig(config);
// write `json` to comet.config.json
```

It accepts either a `RuntimeConfig` or a `NormalizedSpeedTestConfig`. Given a
normalized config it strips the `diagnostics` block so the output is a clean
runtime file. This is useful for a config editor: load, edit, normalize to
validate, then export the runtime shape.

`defaultRuntimeConfig` is also exported if you want to start from the built-in
defaults and override selectively.

## Common mistakes

- **Calling `normalizeConfig` on untrusted input and not catching.** It throws on
  malformed known sections. Use `validateConfig` first when the input might be
  bad, or wrap the call.
- **Expecting unknown fields to fail by default.** They do not - they are
  warnings carried in `diagnostics.unknownFields`. Pass `strict: true` to make
  them errors.
- **Sharing latency probes with the first download origin.** If you
  want a dedicated latency endpoint, set it explicitly.
- **Pointing at cross-origin endpoints without CORS.** Same-origin endpoints
  avoid the problem; cross-origin ones need CORS configured on the server.
- **Assuming relative URLs resolve against the config file's location.** They
  resolve against `baseUrl` (the page, by default). Set `baseUrl` when that is
  not what you want.
