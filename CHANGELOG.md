# Changelog

## Unreleased

### What changed for users

- Latency under load now shows long queues. Probes that got no answer within 2.5 s were left out, so the worst lines could look fine. They now count as 2.5 s. Probes from warmup no longer count.
- Bufferbloat grades follow the Waveform scale: C runs to 200 ms of added latency and D to 400 ms, instead of 100 and 200. The C, D and F grades were about twice as strict as the scale they were meant to match.
- Most uploads between about 0.2 and 0.35 Mbit/s get a reading instead of "Couldn't measure on this connection.", in a test of up to 28 s.
- A line that drops out just as a browser-counted phase would end no longer reads the first bytes after the gap as its speed.
- Quality scores move smoothly instead of jumping at thresholds. Scores change by a few points.

### Accuracy on the test farm

Both versions ran on the same machine, 3 repeats a line.

| Lines                              | Counts as close | 0.8.1      | This version |
| ---------------------------------- | --------------- | ---------- | ------------ |
| Blind, steady                      | -3% to +1.5%    | 95 of 105  | 94 of 105    |
| Blind, with packet loss            | -3% to +1.5%    | 18 of 18   | 18 of 18     |
| Blind, speed changes               | ±10%            | 40 of 54   | 42 of 54     |
| Blind, under 1 Mbit/s              | ±10%            | 8 of 15    | 15 of 15     |
| All earlier sets, steady           | -3% to +1.5%    | 300 of 318 | 302 of 318   |
| All earlier sets, with packet loss | -3% to +1.5%    | 57 of 66   | 57 of 66     |
| All earlier sets, speed changes    | ±10%            | 89 of 114  | 91 of 114    |
| All earlier sets, under 1 Mbit/s   | ±10%            | 36 of 56   | 41 of 56     |

- The blind set is 32 lines, frozen before any version ran them. An earlier blind set of 26 lines found a mistake in this version's upload requests, since fixed, so it doesn't count here.
- Under 1 Mbit/s, 0.8.1 showed no value for 7 blind readings and 20 earlier ones, this version for 0 and 12. Steady, lossy and changing lines read the same as in 0.8.1: the differences are within chance.
- Known limit: at 0.3 to 0.5 Mbit/s so little data arrives that one burst moves the result. Two of 71 readings under 1 Mbit/s were more than 10% high (+11% and +16%), where 0.8.1 had none.

### Accuracy without server receipts

- Slow XHR uploads (under about 4 Mbit/s) are counted by the requests the server answered instead of what the browser handed to its socket buffers. If a worker got no answer, the upload has no value. Streaming uploads (HTTPS over HTTP/2) keep the browser's count. A simulated 0.5 Mbit/s upload read 162% high before.
- Browser-counted uploads are no longer flagged as varied: their counts move in lumps on every line.

### API and behaviour changes

- `test.latency.loadedIntervalMs` defaults to 400 instead of 750, so more probes land after warmup.
- When the latency origin is also an HTTP/1.1 bulk origin, Comet plans four connections there instead of six. Probes and receipts waited behind the uploads before. An explicit `workers` count that takes all six leaves that direction without latency under load. A separate latency origin is still better.
- `selectTarget` sends four requests per candidate and takes the fastest, instead of timing one that also opened the connection. Endpoints see four times the requests.
- Without upload receipts, XHR upload requests start at 16 KiB instead of 64 KiB below 200 ms of idle delay.
- A `trend` stop needs a slope that is significant for the few bins a phase has. On a steady but noisy line, 27% to 29% of phases ended as `trend` before.
- A phase that a byte limit ends during warmup leaves slow start out of its rate.

## 0.8.1 - 2026-12-22

### What changed for users

- Details shows "Data resent": the share of the download that was lost on the way and sent again. It appears only when the server reports it. A full line loses a little even when it's healthy.

### API and behaviour changes

- `diagnostics.loss.download` is now also reported on short paths (under 36 ms), where the browser still counts the bytes. Comet polls `targets.downloadReceipts` twice a second there after warmup, for loss only. The speed doesn't depend on those polls.

## 0.8.0 - 2026-12-22

### What changed for users

- A direction too slow to measure reliably no longer costs the other one. When the upload can't be counted (usually about 0.3 Mbit/s and under), the test completes and shows the download, and the other way round. The widget shows "Couldn't measure on this connection." in place of the missing number. A direction that stalls after warmup (1% of its warmup rate or less arrives) is handled the same way, where 0.7 showed "0.00 Mbps". A direction the user stops before it has a usable measurement shows no number and no note. If no direction could be measured, the test still fails. Unreachable servers, failed workers and transfers without data fail as before.
- Lines whose speed holds for a few seconds and then jumps (satellite, cellular) are recognised by a rise after slow start, or a fall while the line's queue is full. Comet then runs on, averages everything after slow start instead of only the last few seconds, and flags both directions, including one that had already finished. A direction whose own rate only fell reports the level it settled at.
- A line that goes silent before a phase ends keeps the rate it had. In 0.7 the silence counted, so a steady 20 Mbit/s line that died after 5.6 s could read 1.8.
- When both directions varied, the note shows the one with the wider range. On a changing line the range covers everything after slow start, instead of the 10th to 90th percentile of the last bins. A direction with this note no longer also gets the "showing the sustained rate" note.

### Accuracy on the test farm

- Eight changing lines, nine start points each, same rig as 0.7.1: readings more than 10% off without a flag fell from 53 to 15 of 142 directions, readings more than 10% high from 33 to 17, and directions within 10% and flagged rose from 41 to 95.
- Blind set, frozen before any run and measured once against 0.7.1: on seven new changing lines, readings more than 10% off without a flag fell from 22 of 84 directions to 5 of 78, and readings more than 10% high from 17 to 13. Five new steady lines read the same, every direction within 5%, and took 0.6 s longer in the median. On three lines with an upload of 0.1 to 0.2 Mbit/s, every run showed its download, where 0.7.1 failed all nine. The set's goal for slow lines, every shown value within 10%, was missed on two of four: 10 Mbit/s with 0.15 Mbit/s up read 46% to 47% low (see known limits), and one of three downloads at 0.3 Mbit/s read 12% low without a flag (0.7.1: 4% to 5% low).
- Steady lines up to 50 ms: the same accuracy as 0.7.1, a median test of 10.4 s (10.1 and 10.3 s in two 0.7.1 runs), and 5 false flags in 204 directions (4 and 6).
- These runs used the release candidate (5895160). Review changed the rules after it, mainly for lines that only fell. Replaying 3,058 recorded runs with the final rules changes no other kind of line, and the blind set's changing lines keep their totals.

### Known limits

- On a line under about 4 Mbit/s, a server close by whose latency endpoint takes 36 ms or more on every probe still looks like one behind a TCP proxy. The download then has no value and the upload is shown.
- A test that sees only one step in both directions can't know about the others: an 8 s step still read +25% and a 6 s swing at 150 ms ±43%, unflagged. A flagged download that stopped inside one step still reads that step.
- Uploads counted in the browser (no `uploadReceipts`) can't show a changing line, because their counts move in lumps on every line.
- Tests on changing lines take longer: a median of 27 s instead of 18 s up to 50 ms, within the same 28 s budget. So do lines whose shaper lets a burst through first: a 50 Mbit/s line with a 25 MB burst read the same 47.8 as 0.7.1, in 24.5 s instead of 14.1 s, and is flagged. If its upload bursts too, the upload averages the burst in and read 55.3, flagged. Wi-Fi lines with a 4 s cycle take 18 s instead of 14 s.
- A download on a line whose upload is tiny can be slower than its nominal rate, because its acknowledgements fill the upload: 10 Mbit/s with 0.15 Mbit/s up carried and read about 5.
- Steady lines above 50 ms were flagged 3 times in 114 directions (0.7.1: none in two runs).

### API and behaviour changes

- `diagnostics.unmeasured` is a new required field: `{ download, upload }`, each `null`, `"no-reliable-count"` (the server's counts gave out on a slow line) or `"too-little-data"` (the server counted under 250 kB, or next to nothing arrived after warmup). `UnmeasuredReason` is exported.
- `phase-complete` carries `result: null` for an unmeasured direction. No `window` events come before it.
- `content.unmeasuredNote` sets the widget's text. `""` shows `--` instead.
- `DeterministicPhaseAdapter.runPhase` can return `unmeasured` to script this state in tests.

#### Migrating from 0.7

1. Runs that failed with `upload-failed` or `download-failed` because one direction was too slow to count now return `ok: true` with that direction `null`, reach `onResult`, and are submitted to `result.submitUrl`. Check that your store accepts a `null` direction.
2. `result.download` and `result.upload` were already nullable. If you read `null` as "not selected", check `result.diagnostics.unmeasured` first.
3. In a `phase-complete` listener, read `event.result?.bitsPerSecond`. TypeScript flags the places.
4. Add `unmeasured: { download: null, upload: null }` to typed `SpeedTestDiagnostics` fixtures. Records stored by 0.7 don't have the field.

## 0.7.1 - 2026-12-21

### What changed for users

- Speed-changing lines (satellite, cellular, Wi-Fi) run longer while their rate keeps moving, within a 28 s budget that includes the latency probes (measured: up to 28.8 s), and are flagged when the change shows within the test. A download that steps down reports its latest level instead of averaging across the step.
- Long-path uploads (200 ms and more) send longer requests and measure longer, and uploads plan their socket count from the download's bandwidth-delay product, so slow uplinks no longer stall the receipt polls (upload-only tests still plan 24 sockets).
- On slow lines (under about 4 Mbit/s) Comet no longer falls back to browser counts when the server's counts stop or can't be trusted (missing receipts, a suspected proxy, a server that can't count the test, a registration mismatch, stale receipts), because browser counts read far too high there (an upload's include bytes still waiting in socket buffers). It reports "Couldn't measure your upload speed reliably on this connection." (or download) instead, and **the whole test fails**, so a measured download is not shown either. Faster lines still fall back to browser counts, as in 0.7.0. A slow upload counts from its first server receipt.
- With a NetPulse server that counts HTTP/2 downloads, HTTP/2 downloads are counted on the server too.
- Keep result readings at three digits when rounding crosses a boundary, including the switch from Mbps to Gbps.
- Added an optional `belowSpeeds` slot to `SpeedTestWidget` for host content between the speed readings and idle latency.
- Added `indeterminateProgress` to `SpeedTestWidget` so hosts can hide the estimated percentage during variable-length tests.

### Accuracy on the test farm (3 repeats per cell, plain HTTP/1.1 unless stated)

- 72-cell suite: 46 of 50 steady directions within -3%/+1.5% on every run, and 4 of 4 speed-changing directions within 10% and flagged. Held-out set: 35 of 36 steady and 3 of 6 speed-changing.
- Frozen confirmation sets, run once on the release candidate core (dcf98c6, before the review fixes, and not rerun since; every completed direction there counted on the server or as a short path without a fallback, which the fixes leave unchanged): steady lines 21 of 24 directions; lines under 1 Mbit/s 8 of 24 (14 gave no value); speed-changing lines 8 of 24. The same sets on 0.7.0 with the same server: 21, 9 (5 over-reads above +10%) and 3 (9 over-reads).
- Over-reads above +10%: 5 on the confirmation sets, all on speed-changing lines whose steps last longer than the stop rule's 3.5 s span (a 5 s satellite step: +36.5%; a 6 s swing: up to +43%). None on the 72-cell suite; one held-out satellite download, whose steps last 3 s, read +27% unflagged in a later run on the review-fix core (b620030, 1 of 3): it stopped inside one step.
- HTTPS/HTTP/2 held-out set: the same as 0.7.0's HTTP/2 row cell for cell.
- Test time: steady lines with up to 50 ms of delay take at most about 15 s (policed lines up to about 16 s); above 50 ms, a median of 13.7 s, a 90th percentile of 24.8 s and at most 30.8 s on the 72-cell and held-out suites (a 0.15 Mbit/s line with 800 ms of delay took up to 40.8 s). Speed-changing lines take up to 28.8 s.

### Known limits

- Speed-changing lines whose steps last about 3 s or more can stop inside one step, unflagged, and read that step: a 3 s satellite step read +27%, a 5 s one +36.5% and a 6 s swing up to +43% (8 of 24 speed-changing confirmation directions pass). Sub-second Wi-Fi steps average out and can go unflagged while reading correctly.
- Cellular-style lines read low: down to -44% on downloads and -28% on uploads in 2 of 3 runs.
- Satellite-style downloads read up to about 34% low, usually flagged when they fall (the -34% run was not).
- Lines at or under about 0.3 Mbit/s upload usually report no value, and the whole test fails with them, as does a slow download whose server counts never arrive. Very slow uploads (0.05 Mbit/s) can instead report a value about 38% low, when a single receipt reading slips past the thin-receipt rule. With HTTPS/HTTP/2 uploads, a server whose receipt service is down reports no upload value at any speed.
- Uploads with 400 ms or more of delay read low (50 Mbit/s with 600 ms: about -55% to -60%), and lossy uploads read low as before.
- Over HTTP/2, lossy uploads read 34% to 79% low (few TCP connections), the same as 0.7.0.
- Lines over 50 ms use more data: steady lines +9.7% and speed-changing lines +51% on the same rig; 300 Mbit/s and 50 Mbit/s at 200 ms and 400 Mbit/s at 90 ms use 14% to 18% more without a measured accuracy gain.
- A single connection that receives data in periodic bursts can extend a phase to 8 to 13 s.
- Several slow-line tests at once behind one shared address can exceed the server's per-address counting limit and then fail rather than fall back.

### API and behaviour changes

- `SpeedTestDiagnostics.loss` is a new required field (`loss.download` is `{ retransmitRate, basis: "server" }` or `null`), so typed fixtures need it.
- `CountingFallback.reason` gains `server-uncounted` with an optional `detail` (for example `shared-connection`), so exhaustive switches need the new case.
- `variability.low`, `high`, `cv` and `varied` read consecutive measured bins merged into 250 kB blocks. `varied` fires at a 15% spread in both directions (uploads only below 100 ms of idle delay), and also for a download that fell since warmup.
- `short-path` is judged on the median idle RTT (36 ms), and the TCP proxy check compares the server's RTT with the same median. A download then reports `proxy-suspected` only if the fastest probe took 36 ms or more, and otherwise counts in the browser with `short-path`. `proxy.browserMinRttMs` still reports the fastest probe.
- On slow lines, a phase whose server counts stop no longer falls back to browser counts: the run fails with `upload-failed` or `download-failed`, a plain `message`, and the counting reason at `error.cause.cause`. `uploadCountingFallback` now reports why polling stopped even when the measured server bins were kept.
- `comet-result-record/v1` records carry the new `diagnostics.loss` field.

## 0.7.0 - 2026-12-21

### What changed for users

- Test length: on lines with up to 50 ms of delay the median test takes 10.5 s and at most about 15 s; longer-delay lines take a median of 13 to 15 s and at most about 27 s.
- Comet plans for plain HTTP/1.1 as well as HTTP/2; NetPulse 0.3.12 defaults to plain HTTP/1.1.
- Downloads and uploads are counted at the server where it can be verified, so receiver holdback after loss no longer skews long, lossy paths. Short paths and suspected TCP proxies use the browser's count.
- Uploads use PUT, with POST for the whole test when a server refuses PUT.
- Tab memory on slow devices fell: on a slowed desktop client, ordinary lines peak at about 110 to 135 MB above the idle page, down from 130 to 680 MB in 0.6.0.

### Accuracy on the test farm (final build, 3 repeats per cell)

- Plain HTTP/1.1: 64 of 72 cells within 5% of the line, plus 2 loss-limited cells within the matched-iperf3 rule.
- Held-out set (24 lines not used for tuning): 42 of 44 within 5%, plus 1 loss-limited; 1 failing (500 Mbit/s, 300 ms upload: -46.6%, -15.5% and -23.5%). Cellular- and satellite-style lines are reported separately as variable-rate lines.
- HTTPS/HTTP/2: 59 of 72 within 5%, plus 6 loss-limited.
- Test time on lines with up to 50 ms of delay: median 10.5 s, maximum 15.1 s from click to result (14.5 s in the engine; the rest is page and driver overhead); above 50 ms: median 13.4 s, maximum 26.8 s (HTTP/1.1 and held-out). HTTP/2: median 10.5 s and 15.3 s, maximum 14.7 s and 25.7 s.

### Known limits

- Uploads on long fast paths and satellite-style paths read low: 1000/200 about 5% to 7% low, and 50 Mbit/s with 600 ms of delay about 59% low (iperf3 with the same 24 streams reads 35% low).
- Uploads with delay at 5 and 10 Gbit/s read low over HTTP/1.1: about 6% at 5 Gbit/s and 24% at 10 Gbit/s with 20 ms. Chromium's HTTP/2 uploads top out near 4.5 Gbit/s.
- Variable-rate lines (Wi-Fi, cellular, satellite) are phase-dependent: a window shorter than the line's rate cycle reads the part of the cycle it lands on. The varied note shows the range when the measured bins vary, but a repeat that under-reads can come without the note.
- In HTTPS/HTTP/2 mode downloads are counted by the browser; on lines with long delay and loss recovery a result can read high by up to about 10%. Plain HTTP/1.1 mode counts on the server and doesn't have this. Server counting over TLS is planned for the next version.
- Long-delay gigabit-class downloads still use more memory: a 300 Mbit/s download at 200 ms adds about 240 MB on a slowed desktop client, mostly download buffering in the renderer.
- Many users behind one shared public IPv4 address (carrier-grade NAT) share the server's per-address download-counting limits: about 6 tests starting at once, or about 25 tests within two minutes (closed connections stay counted until the test expires). Tests past that fall back to browser counting; they never get a wrong number.
- `diagnostics.lossLimited` is experimental and was validated only on tail-drop queues. Flow-queuing AQM (fq_codel, CAKE) keeps latency near idle at full rate, so it can fire by mistake there; the widget therefore does not show its note.
- The widget's animations repaint every frame. On a throttled client the GPU process spends about 28% of a core on them. Reduced motion turns them off.
- Firefox uploads read 20% to 36% low at 1 Gbit/s on a slow three-core CPU.
- Real Safari (CFNetwork) and real phones are untested. WebKit was tested only as WPE and WebKitGTK on Linux; slow devices were emulated.
- A comparison against other speed tests is not published for this release.
- This release fixes a 0.6.0 measurement bug: download workers were not all ready when measurement started, so early readings missed some connections.

### API changes

- `SpeedTestDiagnostics` has new required fields, so typed fixtures need them: `downloadCounting`, `downloadReceiptsStartMs`, `uploadMethod`, `uploadMethodFallback`, `transport`, `connections`, `workers`, `lossLimited`, and `low`, `high` and `varied` in each `variability` direction.
- Runs without download receipts report `downloadCountingFallback: { reason: "no-receipts" }` by design, and downloads whose browser RTT is under 36 ms or unmeasured report `short-path`.
- `content.checkingLabel` (default "Checking…") labels the action button while `beforeStart` runs.

### Changes

- Downloads skip receipt polls below 36 ms minimum idle latency and switch to browser counts when a TCP proxy is suspected. See `diagnostics.downloadCountingFallback` and `diagnostics.proxy` for the reason and both RTTs. Upload counting stays unchanged.

- When the connection varies during a test, the widget shows the measured speed range in `content.variedDownloadNote` or `content.variedUploadNote`. Each direction in `diagnostics.variability` now reports `low`, `high` and `varied`.
- Comet plans up to six connections per HTTP/1.1 origin and one per HTTP/2 or HTTP/3 origin. Automatic HTTP/1.1 uploads start with XHR and use up to 24 connections. After a download of 2 Gbit/s or more, uploads open only enough connections to cover the bandwidth-delay product, because each extra connection costs the browser network thread time. Diagnostics include the connection plan and upload counting basis.
- Automatic byte limits now scale to six seconds at the warmup rate, from 1 GB to 10 GB per phase by default. Set `autoMaxBytes` to change the ceiling. Save-Data and cellular keep the 250 MB limit. Explicit `maxBytes` settings still take precedence.

- Download workers read into one reused 256 KiB buffer where the browser supports BYOB readers. At 1 Gbit/s the tab's renderer no longer grows by hundreds of megabytes while the garbage collector catches up.
- XHR upload workers share one set of request bodies, doubling from 64 KiB to 16 MiB, and send them whole. Slicing a body per request made the browser copy each slice into its blob storage until garbage collection, which held hundreds of megabytes at 1 Gbit/s.
- Fixed a 0.6.0 bug where some download workers started after measurement began. Comet bundles worker scripts with the app and shares a Blob URL per worker kind. Sites that block Blob workers can still use the emitted files.
- Warmup waits for the first bytes from each worker within the phase budget. Slow workers keep running after the wait. Diagnostics report selected, measured and late worker counts for each direction.
- When the whole-test deadline cuts an upload short, receipt bins now start after the usual 3-second warmup instead of 2 seconds. A draining speed boost no longer enters the reading. Its rate runs to the last receipt, and its start moves past data that TCP held back after a loss, as an ordinary window's does, so a busy device no longer reads a catch-up burst as speed.
- When upload latency stays within 3% of idle, Comet sets `diagnostics.lossLimited` (experimental). The widget does not show `content.lossLimitedNote` in this version.
- `SpeedTestWidget` now accepts [`beforeStart`](docs/library/README.md#check-a-session-before-starting) to approve or decline each run. The check times out after 10 seconds by default. Set `beforeStartTimeoutMs` to change the limit.
- XHR uploads use PUT instead of POST when one PUT succeeds before the workers start. WebKit on Linux (WPE and WebKitGTK) opens a new connection for every XHR POST, which read uploads 19.6%, 66.5% and 73.5% low on three long paths; with PUT the same paths read 0.1%, 2.0% and 5.7% low. If that first PUT fails in any way, the whole test uses POST, so POST-only servers keep working, one request slower to start. Upload endpoints should accept PUT and POST with the same body and list PUT in `Access-Control-Allow-Methods`. Diagnostics report `uploadMethod` and `uploadMethodFallback`. Real Safari (CFNetwork) is untested.
- Set `targets.downloadReceipts` to count downloads at the server, SACKed data included, so data the receiver holds back after a loss no longer skews long, lossy paths. Diagnostics report `downloadCounting`, `downloadCountingFallback` and `downloadReceiptsStartMs`. Download requests carry `cometTest` in place of `cometRun`, and `UploadCountingFallback` is now `CountingFallback`.

## 0.6.0 - 2026-12-20

### Known shortfall in this release

With the server's default 8 bulk ports, uploads on lossy paths can read low. The first run read about 55% low both at 50 Mbit/s with 80 ms RTT and 1% loss and at 300 Mbit/s with 200 ms RTT and 0.1% loss. Addressed in 0.7.0; see the accuracy numbers there (0.6.1 never shipped).

### Shorter speed tests

Tests took 15 seconds or less with up to 50 ms of latency. Higher-latency lines can take longer, up to about 30 seconds on satellite.

| Idle RTT    |  Median | 95th percentile | Maximum | Over 15 seconds |
| ----------- | ------: | --------------: | ------: | --------------: |
| Up to 50 ms | 12.42 s |         14.67 s | 14.68 s |       0/48 (0%) |
| Above 50 ms | 17.19 s |         27.24 s | 28.76 s |   32/39 (82.1%) |

All 48 low-latency trials used the final build. Of the 39 long-path trials, 33 used the earlier eight-port build (`release8`) and 6 used the final build.

- Comet sends five idle latency probes and normally measures each direction between the first and last arrivals after a 3-second warmup. Stable speeds can finish a phase in 4.5 seconds. The usual phase limit is 8 seconds from the first payload byte, with a 12-second ceiling including setup.
- Set [`targets.uploadReceipts`](docs/library/config.md#upload-receipts) to measure bytes received by the server. After the first receipt, three consecutive errors switch counting back to the client. When the whole-test deadline cuts an upload short, Comet can use receipt bins after the first 2 seconds. The local mock supports receipts.
- `diagnostics.stopReason` distinguishes stable speeds (`stable`), the whole-test deadline (`budget`), the phase limit (`cap`), a decline that kept the phase running until its limit (`trend`) and the byte cap (`dataLimit`). The widget shows `content.speedDropNotice` for drops over 10% on time-limited results.
- A steady average alone no longer ends a phase. Comet keeps measuring if the standard deviation of the measured rates exceeds 5% of their mean. `diagnostics.variability` reports this for each direction.
- Above 50 ms median idle latency, Comet sets `diagnostics.longPath` and allows more time. The widget shows `content.longPathNote` only if such a run takes longer than 15 seconds.
- If either speed exceeds 1.05 Gbit/s, the widget shows one note about browser limits. Customize `content.highSpeedNote` or set it to `""` to hide it. See [Known limits](docs/library/core.md#known-limits) for conditions that can skew a reading.

### Transport and data use

- Download and upload accept ordered URL lists. Comet probes origins in parallel and cycles through reachable URLs. The default is one worker per reachable origin, with a minimum of 4 and a maximum of 32. If the latency origin is blocked, Comet uses the first reachable download URL. The widget and diagnostics flag restricted runs.
- Fetch uploads stream from the first request. The first-byte timeout, when enabled, allows at least 20 idle round trips and starts at request dispatch.
- Each direction defaults to 1 GB, or 250 MB on cellular or Save-Data connections. Set `maxBytes` to override the cap or `null` to disable it. The widget reports when a byte cap ends a phase. If a byte or time limit leaves only warmup data, Comet uses it and sets `measuredFromWarmup`.

### Accuracy on eight ports

Comet passed **55/72** comparisons against expected link throughput and **55/72** against the paired eight-stream iperf3 receiver rate (P8). Each direction had to stay within ±5% on all three runs. The link reference was 95.5% of the configured rate on shaped links and the matching curl transfer on unshaped links.

For accuracy, the final measurements replace the earlier readings for the 18 conditions below. The other 18 conditions use `release8`.

| Link       | Conditions re-measured on the final build                                           |
| ---------- | ----------------------------------------------------------------------------------- |
| 10 Mbit/s  | 0 and 20 ms RTT                                                                     |
| 50 Mbit/s  | 0 ms, 20 ms, 20 ms with 5 ms jitter, 80 ms with 0.1% loss                           |
| 100 Mbit/s | 20 ms with 0.1% loss, 1% loss, policing or Wi-Fi steps, plus 80 ms with 5 ms jitter |
| 300 Mbit/s | 20 ms with no impairment, 5 ms jitter or Wi-Fi steps                                |
| 1 Gbit/s   | 0 ms, plus 20 ms with no loss, 0.1% loss or 1% loss                                 |

#### Synthetic Wi-Fi results

The rate changed every 4 seconds. Both downloads passed the three live runs but are **phase-dependent**. Shifting the start of the budget-limited download put 68 of 228 windows outside ±5% at 100 Mbit/s and 78 of 228 at 300 Mbit/s. On strongly oscillating links, the reading can be about 7% to 10% high or low.

| Link and direction  | Three runs (Mbit/s)    | Range (Mbit/s)   |
| ------------------- | ---------------------- | ---------------- |
| 100 Mbit/s download | 94.71, 92.80, 92.29    | 92.29 to 94.71   |
| 100 Mbit/s upload   | 99.32, 94.43, 93.01    | 93.01 to 99.32   |
| 300 Mbit/s download | 284.25, 284.55, 284.40 | 284.25 to 284.55 |
| 300 Mbit/s upload   | 285.61, 287.41, 281.68 | 281.68 to 287.41 |

### Breaking changes

- Remove `method`, `percentile`, `samplesPerWindow`, `measuredWindowCount`, `warmupWindowCount` and `includePartialWindowAtLeastRatio` from `test.sampling`. Keep `intervalMs` or use the [new defaults](docs/library/config.md#sampling).
- Every upload URL now carries `?cometTest=<id>`, even without upload receipts. Allow this query parameter on your upload endpoint.
- The public `SamplingMethod` type is gone. Throughput results drop `method` and `percentile`. The diagnostics helpers now take `buildWindows(phase, samples)` and `finalBitsPerSecond(samples)`. Run IDs are 22-character base64url strings.
- Normalized download and upload targets are arrays. Omitted worker counts and byte caps resolve at run time. Hand-built diagnostics need `origins`, `restricted`, `longPath`, `variability`, `dataLimit`, `stopReason`, `uploadCounting` and `uploadReceiptsStartMs`.
- `SpeedTestState` is a readonly union keyed by `status`. Complete snapshots require a result. Failed and aborted snapshots require an error. Copy snapshots before editing and use an intersection to extend the type.

### Fixed

- The `start` callback from `useSpeedTest` runs the current engine after a config change and keeps its identity across renders.
- The widget repaints moving pulses separately from the background ribbon.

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
