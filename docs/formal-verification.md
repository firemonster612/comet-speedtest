# Formal verification

Comet's riskiest code is concurrent: runs, stops, adapter callbacks and promise
settlements interleave at every `await`. This layer checks those state machines
with real model checkers. It does not use property tests or fuzzers: the
randomized invariants in `packages/core/src/__tests__/properties.test.ts` are
ordinary unit tests.

| Check                                 | Code                                     | Status                                    |
| ------------------------------------- | ---------------------------------------- | ----------------------------------------- |
| [`formal/engine/`](../formal/engine/) | `SpeedTestEngine` run lifecycle          | Model checked, inductive, trace validated |
| [`formal/pool/`](../formal/pool/)     | `WorkerPool` and `createWorker` fallback | Model checked, inductive, trace validated |
| [`formal/hook/`](../formal/hook/)     | `react/useSpeedTest.ts`                  | Model checked, inductive, trace validated |
| [`formal/lean/`](../formal/lean/)     | sampling, latency and bufferbloat math   | Proved in Lean 4, mutants refuted         |

## Commands

```sh
pnpm formal:quick   # TLA-ts and Lean, no Java; part of `pnpm check`
pnpm formal         # everything; needs Java 17+ (CI's `formal` job)
node scripts/formal-tools.mjs   # fetch TLC and Apalache ahead of time
```

`pnpm formal:quick` runs, for each check: the model at small bounds, every spec
mutant (each must fail), every reachability witness (each must be reached), and
trace validation of the real TypeScript. `pnpm formal` adds TLC at larger
bounds with action coverage, the Apalache inductive checks, and the code patches
(past bugs and kept mutations). Both print a summary table and exit non-zero on any unexpected result.

Both commands check the quick and full model configs before running. Every
invariant and property needs a spec mutant in `check.json`, except `TypeOK`,
reachability witnesses named `W_*` and internal lemmas named `Lemma_*`.

Tools are pinned: TLA-ts (`tla` 0.0.22) as a devDependency, TLC 1.7.4 and
Apalache 0.63.0 in [`formal/tools.json`](../formal/tools.json) with SHA-256
hashes. `scripts/formal-tools.mjs` downloads them to `~/.cache/comet-formal`
(or `$COMET_FORMAL_CACHE`) and checks the hashes.

## Engine run lifecycle

[`EngineRun.tla`](../formal/engine/EngineRun.tla) models `SpeedTestEngine.run()`
as the synchronous slices between its awaits, plus the calls a caller or
adapter can make at any time: `run()`, `stop()`, an adapter settling its call
(success, failure, failure with partial data), an adapter calling one of its
callbacks (sample, window, latency). Each step records in `out` what it makes
observable: those inputs, each adapter call the engine makes (`invoke`), the
events the engine dispatches, and `run()` settling. Trace validation matches recorded runs against `out`.

### Properties

| Property                     | Rule                                                                                                                                                                                                                                            | Tools                 | Spec mutant the checkers catch                                                | Witnesses                                          | Regressions caught            |
| ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------- | ----------------------------------------------------------------------------- | -------------------------------------------------- | ----------------------------- |
| `SingleActiveRun`            | The engine never has two runs in flight; a concurrent `run()` is rejected                                                                                                                                                                       | TLA-ts, TLC, Apalache | `run()` skips the `RunActiveError` guard                                      | `W_RejectedWhileRunning`                           |                               |
| `OneTerminalPerRun`          | Each run settles once; every event comes from a live run, none after it settled or from a rejected call                                                                                                                                         | TLA-ts, TLC, Apalache | a late adapter result after settling is still handled                         | `W_InvalidSelection`                               |                               |
| `ReleasedBeforeTerminal`     | A run releases the engine before publishing `result`/`error`, so a listener can start the next run                                                                                                                                              | TLA-ts, TLC, Apalache | `settleRun` publishes before recording the terminal state                     | `W_RunFromTerminalListener`                        | #4 settle before publishing   |
| `StoppedRunNeverSucceeds`    | A stopped run never succeeds; it settles as `aborted`                                                                                                                                                                                           | TLA-ts, TLC, Apalache | no `throwIfAborted` before success                                            | `W_StopBeforeFirstPhase`                           | #4 abort check before success |
| `PhaseOrder`                 | Only selected phases start; each starts after every earlier selected phase completed; success needs all of them                                                                                                                                 | TLA-ts, TLC, Apalache | upload runs before download                                                   |                                                    |                               |
| `FallbackSound`              | The runtime upload fallback happens once, only from fetch-stream, never after a stop                                                                                                                                                            | TLA-ts, TLC, Apalache | the fallback ignores the abort signal                                         | `W_StopDuringFetchUpload`, `W_FallbackThenSuccess` |                               |
| `StickyFallback`             | After an xhr retry worked, later runs start on xhr                                                                                                                                                                                              | TLA-ts, TLC, Apalache | later runs retry fetch-stream                                                 | `W_StickyRun`                                      |                               |
| `StickyOnlyAfterRetryWorked` | Only a successful xhr retry makes later runs skip fetch-stream (action property)                                                                                                                                                                | TLA-ts, TLC           | any successful upload marks fetch as failed                                   |                                                    |                               |
| `EmitOnlyWhileOpen`          | Every adapter callback (sample, window, latency) is forwarded only while its own adapter call is in flight                                                                                                                                      | TLA-ts, TLC, Apalache | callbacks of the failed upload attempt stay open                              | `W_LateEmitDropped`                                |                               |
| `PartialSound`               | A failed run's partial result keeps every completed phase that has a value and names no phase that did not start or has none                                                                                                                    | TLA-ts, TLC, Apalache | a failure drops completed phases; an unmeasured direction counts as completed | `W_PartialAfterStop`                               |                               |
| `CompleteHasValue`           | A run goes on, and completes, only while a selected direction has a value or can still get one                                                                                                                                                  | TLA-ts, TLC, Apalache | a run that measured no direction completes                                    | `W_OneDirectionMissing`                            |                               |
| `EveryRunSettles`            | Every started run settles and its `run()` promise resolves; every rejection arrives (liveness)                                                                                                                                                  | TLA-ts, TLC           | `run()`'s promise may never resolve                                           |                                                    |                               |
| `StopEndsRun`                | `stop()` during a run ends it as `aborted` (liveness)                                                                                                                                                                                           | TLA-ts, TLC           | an adapter ignores the abort forever                                          |                                                    |                               |
| `ReceiptFallback`            | After startup, polling stops on the third consecutive error or a poll that ran out three timeouts. The initial state checks every four-poll pattern.                                                                                            | TLA-ts, TLC           | Two failures disable polling; a timeout counts once                           |                                                    |                               |
| `StopPriority`               | Byte limit precedes the run budget, then the phase cap. A decline blocks stability and changes the phase cap reason. An extended phase ignores both until its mean holds or its line goes silent, then reports the cap. All combinations count. | TLA-ts, TLC           | Stability overrides the trend; the cap ends an extension                      |                                                    |                               |

Some of these properties restate a guard in the spec itself (`EmitOnlyWhileOpen`
restates `Open`, `StickyFallback` restates `UploadTransport`,
`StickyOnlyAfterRetryWorked` restates the `sticky` update, part of
`FallbackSound` restates `PhaseFail`'s guard, `ReleasedBeforeTerminal` holds
because `SettleState` sets `status`/`active` in the step that outputs the
terminal event, and `PartialSound` holds because `PhaseFail`/`Fail` pass
`Valued(r)` straight through). Model checking them only shows
the spec is consistent; **what checks the code against them is trace
validation** (below), which rejects an engine that forwards any callback of a
finished phase, starts a later run on the wrong transport, or falls back after a
stop.

The mutants live in [`formal/engine/check.json`](../formal/engine/check.json):
each is a one-line change to the spec, and the runner checks that the model
checker reports a violation of that property. Witnesses are the `W_*`
definitions in the spec, written as negations, so the checker must find a
behaviour that reaches the situation. That shows the dangerous cases are
actually explored: a `run()` during a run, a stop while the fetch-stream upload
is pending, a run started from the previous run's `result` listener, a late
callback from a finished phase, an upload fallback mid-run, a stop before any
phase.

### Bounds, fairness and assumptions

- **Quick model** (`EngineRun.cfg`, TLA-ts in `pnpm check`): two `run()` calls,
  a browser with every transport, fallback allowed.
- **CI model** (`EngineRunFull.cfg`, TLC): two `run()` calls, every combination
  of fetch-stream support, xhr support and `allowFallback`. With action coverage, the runner fails if any action never fires.
- **Callback kinds**: the spec gives all three callbacks the same gate, so both
  models explore one representative kind (`EmitChoices`). Apalache and trace
  validation take every kind. If a kind ever gets its own gate, `EmitChoices`
  must widen.
- **Inductive invariant** (`IndInv`, Apalache): three `run()` calls, every
  capability combination. Apalache proves `Init ⇒ IndInv` and
  `IndInv ∧ Next ⇒ IndInv'`; `IndInv` includes the safety properties, so they
  hold in every reachable state of the three-call model, without enumerating
  the states. No action reads `out`, so the step check starts from `IndInv`
  with `out` empty: a state's successors don't depend on its `out`.
- **Fairness**: the engine's own continuations eventually run (weak fairness),
  and **every adapter call eventually settles, whether or not it was aborted**.
  That is a strong assumption about adapters (a measurement that ends on its
  own), and both liveness properties lean on it: `EveryRunSettles` needs it
  outright, and `StopEndsRun` as checked holds even if `stop()` never reached
  the adapter, because the call settles anyway. `StopEndsRun` also relies on the
  engine passing the run's signal to the adapter, which the spec assumes and
  only unit tests check: trace validation can't see a missing signal, because
  the scripted adapter settles when the scenario says so. Callers are never
  assumed to call `run()` or `stop()`.
- **Abstractions**: transports are `auto`. An adapter call ends in success or
  failure at any time, stopped or not. `NoTargets` fails the run before idle
  latency. `PhaseLimit` completes a phase even during warmup. `PhaseUnmeasured`
  ends a phase that transferred data but has no reliable rate: it completes
  without a value, or fails the run if no selected direction has one.
  `FailedAtLimit` fails a phase without the upload fallback: every upload
  worker failed on its last byte report and the budget is spent. The trace check models sample and
  window events for the scripted network runs. The sampling math belongs to the
  Lean track. A run's record is cleared once `run()` has returned, which
  nothing reads again; its adapter callbacks stay callable.

TLAPS is not used. Apalache's inductive checks stand in for it: they prove the
induction obligations by SMT for the stated constants, which covers every
reachable state without hand-written proofs. Unlike TLAPS, they are bounded by
those constants (three calls).

### Trace validation

The TypeScript is **not** proven to refine the spec. What links them is trace
validation (Cirstea, Kuppe and Merz, 2024, [arXiv 2404.16075](https://arxiv.org/abs/2404.16075)):

1. [`engine.trace.test.ts`](../packages/core/src/__tests__/trace/engine.trace.test.ts)
   drives the real engine (`createTestSpeedTest` with a scripted adapter) through
   24 scenarios. They include races: a stop during the fetch-stream upload, an
   adapter that succeeds after a stop (download and upload), a stop from the
   `start` and finalize listeners, a run started from a `result` listener, a
   `run()` during a run, late adapter callbacks (including from a finished
   idle-latency phase, and a returned run's callbacks during the next run),
   the upload fallback, a failed xhr retry, directions without a reliable rate
   (each one, both, and one before a stop), and 5 of the 8 fetch/xhr/fallback
   capability combinations. The recorder only uses public observation points.
   It logs the environment's inputs: each `run()` and `stop()`, each adapter
   settlement, and each callback, with every `emit` driving all of the call's
   callbacks. It logs each adapter call the engine makes (`invoke`, from the
   `DeterministicPhaseAdapter` methods), the events the engine dispatches
   (including `window` and `latency-sample`), and how `run()` settles. It adds
   no instrumentation to product code.
   Forty-eight more scenarios exercise the production measurement path with
   scripted browser APIs. The spec checks probes before idle latency, the
   fallback latency URL, round-robin assignments and the response to losing
   every data origin. It derives the phase outcome from the scripted worker
   reports, byte budget and first-byte deadline. It compares cumulative bytes
   at the worker, sample and phase boundaries, checks the warmup and restricted
   flags, and checks when the watchdog fires. A 20 ms idle RTT extends the
   configured 100 ms deadline to 400 ms. Data at 350 ms succeeds and data at
   450 ms arrives too late. The watchdog starts at first request dispatch.
   A late transfer receives its full bin budget unless the absolute 12 s
   ceiling intervenes, in which case warmup data supplies the estimate.
   A mixed-protocol upload checks that a fourth worker uses the HTTP/1.1
   origin and the phase starts on XHR with server receipts. Before any XHR
   worker starts, one PUT goes to the first upload origin. Two more mixed
   traces answer it with 405 or drop the connection. The spec requires that
   answer alone to pick the method, every XHR worker of the test to use it
   (PUT after a 2xx, POST otherwise), and the diagnostics to report it. Two downloads
   report 40 MB in 100 ms. Their automatic caps must reach 2.4 GB and the
   lower operator ceiling of 2 GB respectively. Browser checks cover the
   resource timing API separately.
   Four scripts delay dispatch of the fourth worker. Downloads allow
   one second or eight idle round trips. Uploads allow 2.5 seconds or
   twelve idle round trips. The traces check the first measured bin,
   missing payload errors, and late uploads that continue to send bytes.
   Thirteen scenarios log upload receipt bytes, server timestamps and 404s,
   with an 8 s cap. A flat rate stops as stable 4.5 s after the first byte:
   the ramp (a second, or two bins) plus 3.5 s. One records 4.5 seconds left
   after probes, so the budget and stability rules trigger on the same bin.
   The spec checks that the budget wins and the rate's start moves past
   held-back data while its end stays on the last receipt. That upload counts
   in 10 kB units, 1 MB a bin: an upload under 250 kB a bin, like the other
   scripts, takes its rate from the phase's first receipt to the last, and a
   download never moves either end. One extra unit early and a last receipt
   two units short make the clipped rate 19.93 Mbit/s, where the first
   measured receipt gives 19.97 and the shifted window 20.00.
   A variable-rate trace checks that a flat cumulative average alone cannot
   end the upload while the measured bin rates vary by more than 5%.
   Upload receipts count in units of 1 kB (100 bytes for the rising script,
   2 kB for the stalled ones), so each upload's receipts carry over one
   250 kB block in all. One flat upload counts single bytes: under one block
   a bin and under one block in all, it fails with no rate.
   They check the first successful receipt time, the startup deadline (3000 ms,
   or the 500 ms warmup plus eight idle RTTs), bin durations, byte totals, the
   counting source and the reason for stopping. When polling stops, a download
   switches counting to the browser; the traces check the reason, HTTP status
   and elapsed time against the startup deadline or third consecutive 404. An
   upload keeps two measured server bins. Otherwise, on a slow line (under
   one 250 kB block a 500 ms bin) it fails with no XHR retry, and on a faster
   one it counts in the browser. The rate comes from the receipts once they
   carried one block, else from the bodies of answered requests; with
   neither the line counts as slow. One upload's two receipts run at 250 kB
   a bin but carry only 100 kB, so they don't count, and it fails. The upload with no first receipt and the one with three 404s
   after a single measured bin both fail. Another with no receipts has one
   1 MB request answered at 1 s, 8 Mbit/s, and counts in the browser.
   A 200 ms server clock step per 250 ms client poll exposes use of the
   wrong clock. Two more traces stall a poll after four successful receipts.
   It runs three timeouts (2 seconds, or six idle round trips at 400 ms) and
   then stops polling as three failures would. The first keeps its two
   measured bins and still reports the `timeout`; the second, with one
   measured bin at 4 Mbit/s, counts in the browser. In two uploads with
   receipts every streaming worker fails after its first byte, and the
   phase retries over XHR in the time the first attempt left. With flat
   receipts, polling carries on into the retry. With a server that answers
   409, the failed workers still decide the first attempt, so it retries;
   the retry then has no value, which fails this upload-only run.
   One download streams 100 kB a 250 ms bin through a 2 s warmup and 250 kB
   after. At its 3 s cap the line has risen since slow start, so the phase
   runs on for at least three seconds and until the mean of every bin after
   slow start moved by at most 2% in the last three, at 12.75 s, and then
   reports the cap. The same stream as an upload ends at its cap:
   a browser's upload counts vary on any line.
   Downloads whose browser path is under 36 ms count in the browser and poll no
   receipts (reason `short-path`); the download receipt scripts therefore run at
   40 ms. In one, receipts report a server RTT of 0.2 ms: the first receipt
   switches counting to the browser with the reason `proxy-suspected`. Two
   more take three idle requests and a 10 ms server RTT; the check compares
   with their median. At 40, 50 and 50 ms the fastest probe took 36 ms or
   more, so the first receipt suspects a proxy. At 30, 45 and 45 ms it did
   not: HTTP time alone can open that gap, so the first receipt switches
   counting with the reason `short-path`. That download trickles two bytes,
   a slow line, and still reports a number, as a short path does. The 30 ms
   minimum would have found no gap at all.
   A download run without idle latency, whose browser RTT is unknown, also
   counts in the browser with the reason `short-path`.
   In one download, workers see responses the server never registered. The
   first receipt then switches counting to the browser with the reason
   `registration-mismatch`. In two, the server answers every poll with 409: it
   can't count the test, and the first poll switches counting to the browser
   with the reason `server-uncounted`. One of them trickles a byte at 2 s and
   6 s, far under one 250 kB block a bin, and has no value, which fails the
   download-only run: a browser count reads high on a line that slow. A phase whose workers
   receive nothing after warmup has none either.
   The trace model uses flat, falling, rising, alternating and stepped rates. The Lean differential test
   checks the numeric decisions on a wider set of inputs.
2. `scripts/formal-traces.mjs` saves each trace as NDJSON and turns it into a
   TLA+ module.
3. [`EngineTrace.tla`](../formal/engine/EngineTrace.tla) accepts a trace when
   some behaviour of `EngineRun` produces exactly those observations in that
   order **and leaves no run unsettled at the end**, so a run that hangs after
   its last observation is rejected. TLA-ts checks every trace.

Trace validation checks the recorded behaviours only. It covers liveness just
for the recorded runs (each must end settled); it cannot show that every
possible run settles, which the model checks under the fairness assumption
above.

A trace the spec rejects means the code did something the spec does not allow,
or the spec is wrong. Either way the check fails.

### Code patches: regressions and kept mutations

Each patch in `formal/engine/patches/` puts a bug into a copy of
`packages/core/src`: a past bug (`kind: "regression"`) or a kept mutation of the
engine (`kind: "mutation"`). Both kinds are listed in `check.json`'s
`codePatches`. `pnpm formal` records every scenario from the patched copy and
requires the spec to reject the named scenario's trace. It prints how many of
the 73 traces each patch makes the spec reject. Deleting or weakening a
scenario a patch relies on fails the run.

| Patch                                      | Kind       | Bug                                                                                                                                                              | Rejected traces | Named scenario                                                                            |
| ------------------------------------------ | ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------- | ----------------------------------------------------------------------------------------- |
| `first-origin-only.patch`                  | mutation   | Every worker uses the first reachable origin.                                                                                                                    | 48/73           | workers skip the blocked origin after idle latency                                        |
| `settle-after-publish.patch`               | regression | #4 (88bdf95): settle before publishing. A result listener that started the next run got RunActiveError, because settleRun emitted before it released the engine. | 29/73           | next run started from the result listener                                                 |
| `no-abort-check-before-success.patch`      | regression | #4 (88bdf95): abort checked before success is published. A stop() during finalize still reported a complete result.                                              | 1/73            | stop from the finalize listener                                                           |
| `idle-failure-counts-as-success.patch`     | mutation   | A failed idle-latency adapter call counts as success.                                                                                                            | 1/73            | invalid selection, then a valid run                                                       |
| `partial-download-dropped.patch`           | mutation   | A failed download's partial data is dropped from the partial result.                                                                                             | 1/73            | download fails with partial data                                                          |
| `latency-callback-ungated.patch`           | mutation   | The latency callback is forwarded after its adapter call closed.                                                                                                 | 2/73            | late emits from finished phases are dropped                                               |
| `window-callback-ungated.patch`            | mutation   | The window callback is forwarded after its adapter call closed.                                                                                                  | 2/73            | late emits from finished phases are dropped                                               |
| `fallback-ignores-xhr-support.patch`       | mutation   | The runtime upload fallback ignores missing xhr upload support.                                                                                                  | 1/73            | no xhr upload means no fallback                                                           |
| `upload-adapter-before-enter-phase.patch`  | mutation   | The upload adapter is called before enterPhase checks the signal and emits phase-start.                                                                          | 18/73           | stopped adapter that still succeeds                                                       |
| `abort-check-before-upload-complete.patch` | mutation   | A stop() during upload fails the run before phase-complete, even when the adapter succeeded.                                                                     | 1/73            | stopped upload adapter that still succeeds                                                |
| `controller-released-after-publish.patch`  | mutation   | settleRun releases the engine's controller after publishing, so stop() misses a run started from the result listener.                                            | 1/73            | stop the run started from the result listener                                             |
| `stopped-run-reported-as-failure.patch`    | mutation   | A stopped run's outcome is reported as a failure, not aborted.                                                                                                   | 8/73            | stop from the finalize listener                                                           |
| `latency-gate-ignores-multiple.patch`      | mutation   | A blocked latency origin fails the run even with reachable downloads.                                                                                            | 1/73            | blocked latency falls back to the first reachable download                                |
| `limit-allows-upload-fallback.patch`       | mutation   | A failed stream retries after exhausting the upload budget.                                                                                                      | 1/73            | failed streams cannot retry after exhausting the upload budget                            |
| `limit-does-not-end-loop.patch`            | mutation   | The sampler takes another sample after the byte limit.                                                                                                           | 3/73            | upload reaches its cap during warmup                                                      |
| `limit-wake-throws.patch`                  | mutation   | Waking the sampler at the byte limit throws.                                                                                                                     | 4/73            | upload reaches its cap during warmup                                                      |
| `workers-start-after-limit.patch`          | mutation   | Workers start after the phase reaches its byte limit.                                                                                                            | 1/73            | upload reaches its cap during warmup                                                      |
| `early-receipt-fallback.patch`             | mutation   | Two errors disable server counting.                                                                                                                              | 4/73            | successful receipts reset the error streak                                                |
| `late-receipt-fallback.patch`              | mutation   | Polling continues past the third consecutive error.                                                                                                              | 5/73            | three consecutive receipt errors fail an upload with one measured bin                     |
| `receipt-success-keeps-errors.patch`       | mutation   | Successful receipts leave previous errors in the streak.                                                                                                         | 3/73            | successful receipts reset the error streak                                                |
| `receipt-uses-local-clock.patch`           | mutation   | Receipt bins use the client sampling interval.                                                                                                                   | 20/73           | flat receipts stop 4.5 seconds after the first byte                                       |
| `receipt-ignores-id.patch`                 | mutation   | Each upload port uses a different id.                                                                                                                            | 31/73           | flat receipts stop 4.5 seconds after the first byte                                       |
| `receipt-splice.patch`                     | mutation   | Fallback keeps the server timeline.                                                                                                                              | 2/73            | three consecutive download receipt errors select the worker timeline                      |
| `trend-not-latched.patch`                  | mutation   | Stability overrides an earlier downward trend.                                                                                                                   | 1/73            | falling receipts stay latched through a flat tail                                         |
| `cap-ignores-trend.patch`                  | mutation   | A latched decline is reported as an ordinary cap.                                                                                                                | 1/73            | falling receipts stay latched through a flat tail                                         |
| `ignore-stability.patch`                   | mutation   | Stability fails to end the phase.                                                                                                                                | 10/73           | flat receipts stop 4.5 seconds after the first byte                                       |
| `wrong-limit-reason.patch`                 | mutation   | Byte limit is reported as a time cap.                                                                                                                            | 3/73            | upload reaches its cap during warmup                                                      |
| `ignore-minimum.patch`                     | mutation   | The stability test ignores minimum duration.                                                                                                                     | 2/73            | minimum measured time delays a flat upload                                                |
| `ignore-tolerance.patch`                   | mutation   | A rising cumulative estimate passes the stability tolerance.                                                                                                     | 1/73            | rising receipts run to the cap                                                            |
| `ignore-trend.patch`                       | mutation   | Regression never blocks a stability stop.                                                                                                                        | 1/73            | falling receipts stay latched through a flat tail                                         |
| `watchdog-includes-worker-creation.patch`  | mutation   | Worker startup consumes the first-byte deadline.                                                                                                                 | 1/73            | worker startup leaves the first request its full deadline                                 |
| `receipt-polls-before-progress.patch`      | mutation   | Start an extra receipt poller before workers transfer data.                                                                                                      | 22/73           | three initial 404s precede a valid receipt                                                |
| `receipt-counts-startup-errors.patch`      | mutation   | Three initial 404s disable receipts.                                                                                                                             | 4/73            | three initial 404s precede a valid receipt                                                |
| `receipt-ignores-startup-rtt.patch`        | mutation   | Long paths lose the eight-RTT startup allowance.                                                                                                                 | 1/73            | eight idle RTTs allow a late first receipt                                                |
| `receipt-extends-startup.patch`            | mutation   | Polling continues past the 3000 ms startup deadline.                                                                                                             | 2/73            | an upload without a first receipt fails at the startup deadline                           |
| `cap-starts-at-phase.patch`                | mutation   | The phase cap consumes worker setup time.                                                                                                                        | 3/73            | worker startup leaves the first request its full deadline                                 |
| `no-absolute-ceiling.patch`                | mutation   | A late first byte extends the upload past 12 seconds.                                                                                                            | 2/73            | the absolute ceiling reports a late upload from warmup                                    |
| `omit-time-capped-warmup.patch`            | mutation   | Only a byte limit can use warmup samples.                                                                                                                        | 1/73            | the absolute ceiling reports a late upload from warmup                                    |
| `short-rtt-bins.patch`                     | mutation   | Ignore the two-RTT minimum bin width.                                                                                                                            | 5/73            | eight idle RTTs allow a late first receipt                                                |
| `short-rtt-cap.patch`                      | mutation   | Allow only ten round trips after the warmup, not thirty.                                                                                                         | 5/73            | a stalled poll gets three timeouts of six idle round trips                                |
| `early-rtt-stability.patch`                | mutation   | Accept stability before ten round trips of measurement.                                                                                                          | 1/73            | eight idle RTTs allow a late first receipt                                                |
| `rate-includes-early-receipts.patch`       | mutation   | Count arrivals before the warmup ends.                                                                                                                           | 1/73            | the run budget precedes stability and ends the rate on the last receipt                   |
| `no-budget.patch`                          | mutation   | Ignore the run deadline when the rate also meets the stability rule.                                                                                             | 1/73            | the run budget precedes stability and ends the rate on the last receipt                   |
| `clip-uses-window.patch`                   | mutation   | A budget-clipped upload moves the end of its rate window too.                                                                                                    | 1/73            | the run budget precedes stability and ends the rate on the last receipt                   |
| `clip-start-fixed.patch`                   | mutation   | A budget-clipped upload starts its rate at the first measured receipt.                                                                                           | 1/73            | the run budget precedes stability and ends the rate on the last receipt                   |
| `ignore-registration-mismatch.patch`       | mutation   | Keep server counting when the server registered fewer downloads than responded.                                                                                  | 1/73            | a download the server never registered selects the worker timeline                        |
| `ignore-server-rtt.patch`                  | mutation   | Keep server counting when receipts show a server RTT far below the browser's.                                                                                    | 3/73            | a proxied server is detected from its round-trip time                                     |
| `no-short-path.patch`                      | mutation   | Count a short-path download at the server instead of in the browser.                                                                                             | 9/73            | a fast download scales its automatic cap from warmup                                      |
| `unmeasured-rtt-counts-at-server.patch`    | mutation   | Count a download at the server when idle latency was not measured.                                                                                               | 2/73            | a download without idle latency counts in the browser                                     |
| `rate-from-grid.patch`                     | mutation   | Use the bin boundaries for the reported receipt rate.                                                                                                            | 1/73            | the run budget precedes stability and ends the rate on the last receipt                   |
| `drop-before-dispatch.patch`               | mutation   | Time the worker from construction instead of dispatch.                                                                                                           | 4/73            | a stalled download gets one second from dispatch                                          |
| `omit-worker-floor.patch`                  | mutation   | Omit the one-second download wait.                                                                                                                               | 1/73            | a stalled download gets one second from dispatch                                          |
| `omit-worker-rtt.patch`                    | mutation   | Give distant downloads only four round trips.                                                                                                                    | 1/73            | a distant download gets eight round trips from dispatch                                   |
| `count-silent-workers.patch`               | mutation   | Count silent workers as measured.                                                                                                                                | 3/73            | a stalled download gets one second from dispatch                                          |
| `include-worker-ramp.patch`                | mutation   | Measure bins that overlap a pending worker.                                                                                                                      | 4/73            | a stalled download gets one second from dispatch                                          |
| `omit-upload-floor.patch`                  | mutation   | Skip the 2.5 second upload allowance.                                                                                                                            | 1/73            | a late upload still contributes after the wait                                            |
| `omit-upload-rtt.patch`                    | mutation   | Give distant uploads only eight round trips.                                                                                                                     | 1/73            | a distant upload gets twelve round trips from dispatch                                    |
| `forget-late-upload.patch`                 | mutation   | Omit the late payload count.                                                                                                                                     | 1/73            | a late upload still contributes after the wait                                            |
| `omit-stalled-error.patch`                 | mutation   | Omit the error for a silent worker.                                                                                                                              | 3/73            | a stalled download gets one second from dispatch                                          |
| `late-in-measured.patch`                   | mutation   | Count an upload that first sent data after measurement began.                                                                                                    | 1/73            | a late upload still contributes after the wait                                            |
| `receipt-timeout-floor.patch`              | mutation   | Shorten the two-second receipt timeout.                                                                                                                          | 1/73            | a stalled poll gets three two-second timeouts                                             |
| `receipt-timeout-rtt.patch`                | mutation   | Ignore the loaded path allowance for receipt polls.                                                                                                              | 1/73            | a stalled poll gets three timeouts of six idle round trips                                |
| `ignore-h1-budget.patch`                   | mutation   | Every origin gets one connection even on HTTP/1.1.                                                                                                               | 4/73            | an HTTP/1.1 origin takes the fourth upload worker and uses XHR with receipts              |
| `stream-over-h1.patch`                     | mutation   | The engine starts streaming fetch on a known HTTP/1.1 upload.                                                                                                    | 4/73            | an HTTP/1.1 origin takes the fourth upload worker and uses XHR with receipts              |
| `no-cap-scaling.patch`                     | mutation   | The automatic allowance buys one second at the warmup rate.                                                                                                      | 2/73            | a fast download scales its automatic cap from warmup                                      |
| `ignore-operator-ceiling.patch`            | mutation   | The automatic allowance exceeds the configured ceiling.                                                                                                          | 1/73            | the operator ceiling bounds the warmup allowance                                          |
| `put-check-ignores-status.patch`           | mutation   | A failed PUT check still selects PUT.                                                                                                                            | 1/73            | a refused PUT check moves every XHR worker to POST                                        |
| `method-differs-after-first-worker.patch`  | mutation   | Workers after the first use PUT whatever the check decided.                                                                                                      | 2/73            | a refused PUT check moves every XHR worker to POST                                        |
| `no-extension.patch`                       | mutation   | A phase never runs past its normal end.                                                                                                                          | 1/73            | a rate that rose since warmup extends the phase until its mean holds                      |
| `early-stable.patch`                       | mutation   | A stable stop needs only the ramp, not 3.5 seconds after it.                                                                                                     | 9/73            | flat receipts stop 4.5 seconds after the first byte                                       |
| `slow-upload-moves-edges.patch`            | mutation   | A slow upload's rate moves its edges to the reading furthest ahead.                                                                                              | 2/73            | variable receipts cannot stop on a flat average                                           |
| `unmeasured-upload-retried.patch`          | regression | 35191b6: an upload whose receipts gave out was retried over XHR, which could not recover them and reported a streaming failure.                                  | 6/73            | an upload without a first receipt fails at the startup deadline                           |
| `plain-rate-from-measured.patch`           | mutation   | A slow upload's plain rate starts at the first measured receipt.                                                                                                 | 3/73            | rising receipts run to the cap                                                            |
| `browser-upload-extends.patch`             | mutation   | An upload counted in the browser shows a changing line.                                                                                                          | 1/73            | an upload counted in the browser ends at its cap though its rate rose                     |
| `slow-download-counts-in-browser.patch`    | mutation   | A slow download whose receipts failed reports browser counts.                                                                                                    | 1/73            | a slow download whose server can't count it fails                                         |
| `thin-upload-reports-rate.patch`           | mutation   | A slow upload whose receipts carried under one block reports a rate.                                                                                             | 1/73            | an upload whose receipts carry under one block reports no rate                            |
| `unmeasured-before-failure-checks.patch`   | mutation   | Receipts decide an upload before the failure checks, so a failed stream loses its XHR retry.                                                                     | 5/73            | failed streams retry over XHR before a server that can't count them fails the upload      |
| `fast-upload-fails.patch`                  | mutation   | An upload whose receipts gave out fails on a fast line too.                                                                                                      | 2/73            | a stalled poll gets three timeouts of six idle round trips                                |
| `answered-bodies-ignored.patch`            | mutation   | Answered upload requests don't show a fast line when receipts never arrived.                                                                                     | 1/73            | an upload without receipts whose answered requests show a fast line counts in the browser |
| `proxy-uses-minimum.patch`                 | mutation   | The proxy check compares the server's RTT with the minimum idle RTT, not the median.                                                                             | 1/73            | a server beside a fast probe counts a slow download in the browser as a short path        |
| `kept-bins-hide-fallback.patch`            | mutation   | Polling that stopped goes unreported when the upload kept its server bins.                                                                                       | 1/73            | a stalled poll gets three two-second timeouts                                             |
| `proxy-ignores-fastest-probe.patch`        | mutation   | A server beside the browser is called a proxy whatever the fastest probe took.                                                                                   | 1/73            | a server beside a fast probe counts a slow download in the browser as a short path        |
| `short-path-slow-download-fails.patch`     | mutation   | A slow download counted in the browser as a short path fails.                                                                                                    | 1/73            | a server beside a fast probe counts a slow download in the browser as a short path        |
| `receipts-evidence-without-block.patch`    | mutation   | Receipts under one block decide whether an upload whose receipts gave out is slow.                                                                               | 1/73            | an upload whose receipts carried under one block before they gave out fails               |
| `unmeasured-direction-fails-run.patch`     | regression | An upload too slow to count failed the whole run, so a measured download was lost.                                                                               | 3/73            | an unmeasured upload keeps the download and isn't retried over xhr                        |
| `no-measured-direction-completes.patch`    | mutation   | A run that measured no direction completes.                                                                                                                      | 9/73            | a run that measured no direction fails                                                    |
| `unmeasured-rate-published.patch`          | mutation   | An unmeasured direction's unreliable rate is published.                                                                                                          | 12/73           | an unmeasured download keeps the upload                                                   |
| `stalled-phase-reports-zero.patch`         | regression | A download whose connections all stalled after warmup reported 0 Mbit/s as its speed.                                                                            | 1/73            | a download whose connections all stall after warmup fails                                 |

### What isn't proved

- That the TypeScript refines the spec in general. Trace validation checks the
  73 recorded scenarios.
- The caller's `options.signal` (`run({ signal })`, linked to the run's
  controller in `SpeedTestEngine.run`). The spec models only `stop()`; aborting
  through the caller's signal is assumed to act the same and is unit-tested
  only.
- Network behaviour beyond the forty-eight recorded scripts. The lifecycle model
  abstracts byte accounting as phase settlements. The worker pool has a
  separate protocol check below.
- Liveness beyond the bounds (Apalache's checks are safety only), and liveness
  of adapters that never settle: the model assumes every adapter call ends.

## Worker pool

[`WorkerPool.tla`](../formal/pool/WorkerPool.tla) models the URL-first
`createWorker` path and one pool. When a worker fails before its first
message, the pool tries the fallback once. After a fallback attempt,
`createWorker` prefers inline workers. Each slot represents one
`pool.start()` call and at most one replacement. Model actions correspond
to synchronous steps in creation, event handling, fallback and shutdown.

The production entry point bundles the worker sources. When sources exist,
`createPreloadedWorker` tries a shared Blob URL first and falls back to
the module URL if browser policy blocks it. The pool model covers the
replacement protocol. It omits the preloaded factory's choice of URL
and individual slot removal after an error. The engine traces check
startup deadlines and payload counts separately.

### Properties

| Property                        | Rule                                                                                                                                                                                                                                                                            | Tools                 | Spec mutant the checkers catch                                                                 | Witnesses                                                                      | Regressions caught      |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------- | ---------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ | ----------------------- |
| `NoEventAfterStop`              | After `stop()`, nothing reaches `onEvent`: no message, no error report                                                                                                                                                                                                          | TLA-ts, TLC, Apalache | `stop()` leaves the handlers attached                                                          | `W_QueuedMessageDropped`, `W_ErrorDroppedAfterStop`                            |                         |
| `NoCommandAfterStop`            | After `stop()`, no worker gets the start command                                                                                                                                                                                                                                | TLA-ts, TLC, Apalache | retry attaches a fallback that arrives after `stop()`                                          | `W_StopDuringPendingFallback`, `W_FallbackAfterStopTerminated`                 | #11 fallback after stop |
| `StoppedPoolKeepsNoWorker`      | After `stop()`, no worker has handlers attached, and every live one has `terminate()` scheduled or is a fallback worker `retry` has yet to resume for                                                                                                                           | TLA-ts, TLC, Apalache | `stop()` schedules no `terminate()`                                                            |                                                                                | #11 fallback after stop |
| `OneWorkerPerSlot`              | A slot never has two live workers                                                                                                                                                                                                                                               | TLA-ts, TLC, Apalache | retry does not terminate the failed worker                                                     | `W_FallbackRuns`                                                               |                         |
| `FailureHandled`                | Every failure of a running worker is replaced or reported, exactly once: replaced only before its first message and with a fallback, and then reported if the replacement yields no worker while the pool runs; dropped only after `stop()`; nothing reported without a failure | TLA-ts, TLC, Apalache | a worker that already sent a message is replaced; a failure marked reported but never reported | `W_ErrorAfterMessageReported`, `W_NoInlineReported`, `W_FallbackThrewReported` |                         |
| `PreferInlineSticky`            | Once a fallback was needed, `preferInline` stays set and later slots use the inline worker directly                                                                                                                                                                             | TLA-ts, TLC, Apalache | calling the fallback does not set `preferInline`                                               | `W_StickyInlineSlot`, `W_CreateDuringPendingFallback`, `W_CreateRejected`      |                         |
| `StoppedPoolLeavesNoLiveWorker` | A stopped pool ends with no live worker (liveness)                                                                                                                                                                                                                              | TLA-ts, TLC           | `stop()`'s timers may never fire                                                               |                                                                                |                         |
| `ReplacementResolves`           | A replaced worker's slot ends with its fallback running, an error reported, or the pool stopped (liveness)                                                                                                                                                                      | TLA-ts, TLC           | the fallback may never settle                                                                  |                                                                                |                         |

`NoEventAfterStop`, `NoCommandAfterStop`, `PreferInlineSticky` and the
replacement rule in `FailureHandled` follow closely from guards in the spec
(`stop()` detaching handlers, retry's pool check, the fallback setting
`preferInline`, retry's first-message check). Model checking shows the spec is
consistent with them; trace validation and the code patches below are what
hold the code to them. `W_StickyInlineSlot` needs an earlier fallback in the
same phase, so it is reached through `Err`, not through `preferInline` being
set at the start.

### Bounds, fairness and assumptions

- **Quick model** (`WorkerPool.cfg`, TLA-ts in `pnpm check`): two slots, the
  inline path making a worker, yielding `null` or throwing, `preferInline` set
  at the start or not. 7,476 distinct states, about 1 s.
- **CI model** (`WorkerPoolFull.cfg`, TLC): three slots, same choices. 253,785
  distinct states, with action coverage, about 19 s on 32 workers.
- **Inductive invariant** (`IndInv`, Apalache): three slots, every choice.
  `Init ⇒ IndInv` and `IndInv ∧ Next ⇒ IndInv'`, starting the step from
  `IndInvStart` (`out` empty), as for the engine.
- **Fairness**: `createWorker` finishes, the fallback settles and `retry`
  resumes, and `stop()`'s timers fire, eventually. Worker messages and errors
  are never assumed.
- **Assumptions**, from `runWorkerPhase`: slots are created and started in
  order, each created slot is started before anything else is created or the
  pool stops, and `stop()` is called once, after every start or after
  `createWorker` rejects. A worker posts and fails only after `start()`
  attached it, only while it is not terminated, and at most once. Because a
  terminated worker sends nothing, the two lines in `retry` that detach the
  failed worker's handlers (`failed.onmessage = null`, `failed.onerror = null`)
  are untested: removing them changes no trace. A `/.vite/deps/` module URL
  acts like `preferInline` set from the start; that branch of `createWorker`
  has no code mutation, since the recorder cannot load the module from such a
  URL.

### Trace validation

[`pool.trace.test.ts`](../packages/core/src/__tests__/trace/pool.trace.test.ts)
drives the real `createWorker` and `WorkerPool` through 17 scenarios. They
cover a load failure swapped for the inline fallback, and a fallback that
arrives after `stop()`. The inline path is exercised missing (the fallback
yields nothing) and throwing (CSP), which also makes a later `createWorker`
reject. They also cover an error after the first message, the fallback
worker's own error, and messages and errors queued after `stop()`.
`preferInline` comes from this phase, from an earlier one, or is set while a
slot is created during a pending fallback. Two slots race `stop()`. Each
scenario gets fresh modules (`preferInline` and the Blob URL cache are module
state), a `Worker` stand-in that logs what is done to it and throws for
`blob:` URLs when CSP is simulated, and inline worker sources that exist or
not. The recorder logs:

- the calls a phase makes;
- the environment's inputs: worker messages and errors, the fallback being
  called and settling (including when it throws), and `stop()`'s timers;
- quiet points, where nothing is left pending, which pin down internal steps
  such as `retry` resuming after `stop()`;
- the code's responses: workers created, posts, terminations, deliveries,
  reports.

[`PoolTrace.tla`](../formal/pool/PoolTrace.tla) accepts a trace only if the
pool was stopped and nothing is left pending or alive at the end.

### Code patches

| Patch                                   | Kind       | Bug                                                                                                                             | Rejected traces | Named scenario                                             |
| --------------------------------------- | ---------- | ------------------------------------------------------------------------------------------------------------------------------- | --------------- | ---------------------------------------------------------- |
| `fallback-after-stop-attached.patch`    | regression | #11 (50457ec): a fallback worker that arrived after the pool stopped was attached, given the start command and never terminated | 3/17            | a fallback that arrives after stop is terminated           |
| `stop-keeps-handlers.patch`             | mutation   | `stop()` leaves `onmessage`/`onerror` attached                                                                                  | 1/17            | messages and errors queued after stop are dropped          |
| `stop-never-terminates.patch`           | mutation   | `stop()` never terminates the workers                                                                                           | 15/17           | workers start, deliver and stop                            |
| `retry-after-first-message.patch`       | mutation   | a worker is replaced on error even after its first message                                                                      | 1/17            | an error after the first message is reported, not retried  |
| `failed-worker-not-terminated.patch`    | mutation   | retry does not terminate the failed worker                                                                                      | 11/17           | a load failure swaps in the inline fallback                |
| `fallback-retried-again.patch`          | mutation   | the fallback worker is attached with the fallback again                                                                         | 1/17            | the fallback worker's error is reported                    |
| `missing-fallback-not-reported.patch`   | mutation   | a fallback that yields no worker drops the original error                                                                       | 4/17            | without inline workers a load failure is reported          |
| `fallback-not-sticky.patch`             | mutation   | calling the fallback does not set `preferInline`                                                                                | 5/17            | after a fallback, later slots start inline                 |
| `fallback-rejection-not-caught.patch`   | mutation   | retry does not catch a fallback that throws, so the failure is never reported                                                   | 2/17            | a throwing inline fallback is reported like a missing one  |
| `prefer-inline-set-on-settlement.patch` | mutation   | the fallback sets `preferInline` only once it settles                                                                           | 3/17            | a slot created while the fallback is pending starts inline |

### What isn't proved

- That the TypeScript refines the spec in general: trace validation checks the
  17 recorded scenarios against a `Worker` stand-in, not real browser workers.
- `runWorkerPhase` itself: the order of create and start calls is an assumption
  taken from it, not checked.
- The real Blob URL path (`inlineBlobUrl`) beyond whether
  it makes a worker, yields `null` or throws; worker scripts and their
  messages' contents.
- The `/.vite/deps/` branch of `createWorker`, and the handler detaching in
  `retry` (see the assumptions above).
- Several pools sharing `preferInline` at once: the model has one pool, with
  `preferInline` possibly already set by an earlier one.

## React hook

[`HookRun.tla`](../formal/hook/HookRun.tla) models `useSpeedTest` in
`react/useSpeedTest.ts` under React 19. The hook's state is its refs (the
engine slot, `activeRunRef`, `lastEngineRunRef`) and its view (`state`, `result`,
`error`, `partial`, `samples`, `latencySamples`). The steps are what can happen
between JavaScript tasks: the host renders with a new key, hides or shows an
`<Activity>`, unmounts, or calls `start()` or `stop()`. The engine emits an
event or settles its run. `start()` resumes after one of its two awaits. A
React commit runs its effects before anything else, and the spec queues them
the same way, including StrictMode's setup, cleanup, setup. Each step records
in `out` the host's inputs, each call the hook makes on an engine, the
engine's events and settlements, what `start()` returns, `onStart`, and the
rendered view.

The engine is the environment, and the spec assumes what
[`formal/engine/`](../formal/engine/) checks: one run at a time, events only
from the active run, `result`/`error` before `run()` resolves, a stopped run
settles as `aborted`.

### Properties

| Property                | Rule                                                                                                                                    | Tools                 | Spec mutant the checkers catch                                      | Witnesses                                             | Regressions caught                |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------- | --------------------- | ------------------------------------------------------------------- | ----------------------------------------------------- | --------------------------------- |
| `OneEnginePerKey`       | One engine per (config signature, `baseUrl`, `createEngine`); a new one only when a render changes the key                              | TLA-ts, TLC, Apalache | a render with the same key creates a new engine                     |                                                       |                                   |
| `NoRunWhileEngineBusy`  | The hook never calls `engine.run()` while that engine still runs, so `start()` never sees `RunActiveError`                              | TLA-ts, TLC, Apalache | `start()` does not wait for the previous run on the same engine     | `W_WaitForDisposedRun`, `W_DisposedRunOutlivesEngine` | #5 wait for the disposed run      |
| `BusyStartIsNoop`       | `start()` during an active run returns null, starts no engine run and calls no `onStart`                                                | TLA-ts, TLC, Apalache | the busy `start()` takes over                                       | `W_BusyStart`                                         |                                   |
| `StopIsNeverLost`       | A `stop()` before the engine run settled aborts it, including one made while `start()` waited (`stopRequested`)                         | TLA-ts, TLC, Apalache | the stop request is dropped when the run starts                     | `W_StopWhileWaiting`                                  |                                   |
| `NoOrphanRun`           | An engine run goes on unstopped only while its `start()` owns the hook and the effect is mounted on its engine (cleanup stops it)       | TLA-ts, TLC, Apalache | effect cleanup does not stop its run                                | `W_DisposedRunOutlivesEngine`                         |                                   |
| `ViewFromOwner`         | `result`, `error`, `partial`, `samples` and `latencySamples` come from one run, the one that last reset the view, on the view's engine  | TLA-ts, TLC, Apalache | a superseded run's events still write the view                      | `W_ResultKeptOnReveal`                                | #5 superseded result/error writes |
| `ViewFollowsEngine`     | A mounted effect shows its own engine's view; a new engine starts with an empty one                                                     | TLA-ts, TLC, Apalache | the effect keeps the old engine's view                              |                                                       |                                   |
| `OnStartOnce`           | `onStart` runs at most once per `start()`, only for one that started an engine run, with that run's id                                  | TLA-ts, TLC, Apalache | a superseded waiting `start()` calls `onStart`                      | `W_SupersededWhileWaiting`                            |                                   |
| `StateMirrorsEngine`    | While the effect is mounted, `state` is its engine's state, including a run that settled while unsubscribed                             | TLA-ts, TLC, Apalache | effect setup does not sync `state`                                  | `W_StateSyncedOnReveal`                               |                                   |
| `SupersededNeverWrites` | A superseded run's listeners and continuation never write `result`, `error`, `partial`, `samples` or `latencySamples` (action property) | TLA-ts, TLC           | a superseded run publishes its outcome when its engine run resolves | `W_SupersededWhileWaiting`                            | #5 superseded result/error writes |
| `PhaseResetDropsPhase`  | A `phase-reset` of the current run drops that phase's samples and latency samples (action property)                                     | TLA-ts, TLC           | `phase-reset` keeps the phase's samples                             | `W_PhaseReset`                                        |                                   |
| `EveryStartReturns`     | Every `start()` call returns (liveness)                                                                                                 | TLA-ts                | a waiting `start()` may never resume                                |                                                       |                                   |

Some properties restate a guard in the spec: `OneEnginePerKey` restates the
slot check in `Rerender`, `BusyStartIsNoop` restates the busy branch of
`StartCall`, `SupersededNeverWrites` and `ViewFromOwner` restate the
`isCurrentRun` guard on every run-owned listener and on `start()`'s result
write, and `PhaseResetDropsPhase` restates the filter in the `phase-reset`
listener, and `ViewFollowsEngine` mostly restates `Setup` taking the slot's
engine. Model checking them only shows the spec is consistent. **Trace
validation is what checks the code against them**: it rejects a hook that
creates an engine for an equal key, lets a superseded run write, or keeps a
reset phase's samples (see the code patches below).

The mutants and code patches live in
[`formal/hook/check.json`](../formal/hook/check.json). The witnesses show the
model reaches the dangerous cases: a `start()` waiting for a run StrictMode's
cleanup disposed, a `stop()` or a supersession while waiting, a busy
`start()`, a disposed run still running while the hook runs a new engine, and
an effect re-run that keeps a finished result and syncs a run that settled
while hidden.

### Bounds, fairness and assumptions

- **Quick model** (`HookRun.cfg`, TLA-ts in `pnpm check`): three `start()`
  calls, two engines, two keys, with and without StrictMode and a mount-effect
  `start()`. Events: `sample` and `phase-reset` of the upload phase. 149,870
  distinct states. Checks the invariants, both action properties and
  `EveryStartReturns`.
- **CI model** (`HookRunFull.cfg`, TLC): the same with both phases. 296,074
  distinct states, safety only, with action coverage: the runner fails if any
  action never fires. Liveness on this model costs about a minute of TLC time
  for no new behaviour, so it stays on the quick model.
- **Event kinds**: `sample` and `latency-sample` share one listener guard, so
  the models explore `sample` as the representative. Apalache and trace
  validation take every kind and phase.
- **Inductive invariant** (`IndInv`, Apalache): three `start()` calls, two
  engines, every event kind and phase. Apalache proves `Init ⇒ IndInv` and
  `IndInv ∧ Next ⇒ IndInv'`, so the invariants hold in every reachable state of
  that model. As in the engine check, no action reads `out`, so the step check
  starts with `out` empty.
- **Run to completion**: a `start()` continuation or a `run()` settlement runs
  before any host input or adapter step, as microtasks do.
- **Fairness**: React runs queued effects, `start()` resumes after each await
  and returns, and `run()` settles once its outcome is known (weak fairness).
  The engine run eventually settles (strong fairness, since host commits keep
  disabling it); that is the same adapter assumption the engine check makes.
  The host is never assumed to call anything.
- **Abstractions**: `SpeedTestState` is (status, run id). `window`,
  `phase-start` and `phase-complete` aren't modelled since the hook only
  mirrors them through `state`. Samples are sets of run ids per phase, not
  values. `start()` is called only while the component is mounted and
  visible. Callers pass no `signal` and a valid phase selection. One mount per
  behaviour. A `start()` call's record is cleared once it has returned.
  `start()` acts on the current engine slot, as the real `start` does: it
  reads the slot when called, so a `start` kept from an earlier render runs
  the engine the hook shows.

### Trace validation

[`hook.trace.test.ts`](../packages/core/src/__tests__/trace/hook.trace.test.ts)
renders the real hook with React 19 in jsdom, wrapped in `<Activity>` and
optionally `<StrictMode>`. Its engines come from the `createEngine` seam:
`createTestSpeedTest` on a scripted adapter, each wrapped to log the calls the
hook makes on it (`run`, `stop` with its reason, `on`/`off`,
`subscribe`/`unsubscribe`). The recorder logs the host's inputs (mount, render,
hide, show, unmount, `start()`, `stop()`), the engine's events (from a listener
registered before the hook's) and `run()` settling, and the hook's outputs:
`onStart` with its run id, what `start()` returns, and the rendered view after
each `act()`. It adds no instrumentation to product code.

The 17 scenarios include StrictMode's double mount with a mount-effect
`start()`, a `start()` during a run, a `stop()` while `start()` waits, a waiting
`start()` superseded by a config change, a config change mid-run with the old
run failing later, a run disposed by hiding that settles while hidden, an
upload fallback's `phase-reset`, `baseUrl`, factory and config changes, a
hidden render with a new config, an edited normalized config re-made on every
render (#21), a `start()` on a new engine while the old run still aborts, and
a `start` kept from before a config change. [`HookTrace.tla`](../formal/hook/HookTrace.tla)
accepts a trace only if some behaviour of `HookRun` produces it and leaves no
effect queued, no `start()` unreturned and no engine run unsettled.

### Code patches: regressions and kept mutations

Each patch in `formal/hook/patches/` breaks `useSpeedTest.ts` in a copy of
`packages/core/src`. `pnpm formal` records every scenario from the patched
copy and requires the spec to reject the named scenario's trace.

| Patch                                    | Kind       | Bug                                                                                                                                                                               | Rejected traces | Named scenario                                                                |
| ---------------------------------------- | ---------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------- | ----------------------------------------------------------------------------- |
| `superseded-result-error-write.patch`    | regression | #5 (f3b3b31): `result`/`error` listeners weren't tied to the run that owns the hook, so a stopped run's late error overwrote the next config's view                               | 6/17            | config change mid-run: the superseded run never writes                        |
| `no-wait-for-disposed-run.patch`         | regression | #5 (f3b3b31): `start()` didn't wait for a run the effect cleanup stopped, so a StrictMode mount-effect `start()` hit `RunActiveError`                                             | 4/17            | StrictMode mount-effect start waits for the disposed run                      |
| `start-uses-render-engine.patch`         | regression | `start` was `useCallback([engine])`, so a `start` kept from an earlier render ran the replaced engine, which no effect listened to, and its result reached the view               | 1/17            | a start() kept from before a config change runs the new engine                |
| `cleanup-keeps-run-going.patch`          | mutation   | Effect cleanup does not stop the run it owned                                                                                                                                     | 9/17            | unmount stops the run                                                         |
| `cleanup-keeps-ownership.patch`          | mutation   | Effect cleanup does not release `activeRunRef`                                                                                                                                    | 9/17            | start waits for a run disposed by hide and show                               |
| `waiting-run-ignores-supersession.patch` | mutation   | A superseded waiting run still starts the engine                                                                                                                                  | 1/17            | a superseded waiting start returns null                                       |
| `finally-always-releases.patch`          | mutation   | `start()`'s `finally` releases `activeRunRef` even when another run owns it                                                                                                       | 4/17            | start waits for a run disposed by hide and show                               |
| `stop-request-dropped.patch`             | mutation   | A `stop()` made while the run waited is dropped                                                                                                                                   | 1/17            | stop() while the run waits for the engine                                     |
| `superseded-run-writes.patch`            | mutation   | Every run-owned listener writes, superseded or not                                                                                                                                | 6/17            | config change mid-run: the superseded run never writes                        |
| `phase-reset-keeps-latency.patch`        | mutation   | `phase-reset` keeps the phase's latency samples                                                                                                                                   | 1/17            | upload fallback drops the reset phase's samples                               |
| `effect-skips-state-sync.patch`          | mutation   | Effect setup does not sync `state` from the engine                                                                                                                                | 5/17            | a run disposed by hide settles while hidden                                   |
| `view-kept-for-new-engine.patch`         | mutation   | A new engine keeps the previous engine's `result`, `error` and samples                                                                                                            | 3/17            | equal configs keep the engine; baseUrl, factory and config changes replace it |
| `signature-ignores-base-url.patch`       | mutation   | The engine slot ignores a `baseUrl` change                                                                                                                                        | 1/17            | equal configs keep the engine; baseUrl, factory and config changes replace it |
| `signature-keeps-diagnostics.patch`      | regression | #21 (2663bdb): the engine key kept `diagnostics.normalizedAt`, so an edited copy of a normalized config re-made each render built a new engine every render and cancelled the run | 1/17            | an edited normalized copy re-made each render keeps its engine                |
| `wait-on-any-engine.patch`               | mutation   | `start()` waits for any disposed run, not only one on its own engine                                                                                                              | 1/17            | start on a new engine while the old run is still aborting                     |
| `busy-guard-removed.patch`               | mutation   | `start()` during a run starts another run instead of returning `null`                                                                                                             | 1/17            | start() during a run returns null                                             |
| `outcome-write-unguarded.patch`          | mutation   | A run superseded while it waited for the engine still writes its outcome                                                                                                          | 9/17            | config change mid-run: the superseded run never writes                        |
| `signature-ignores-factory.patch`        | mutation   | The engine slot ignores a `createEngine` change                                                                                                                                   | 1/17            | equal configs keep the engine; baseUrl, factory and config changes replace it |

### What isn't proved

- That the TypeScript refines the spec in general. Trace validation checks the
  17 recorded scenarios, not every execution.
- The engine itself: the spec assumes the engine check's guarantees.
- `options.signal`, an invalid phase selection, `window`, `phase-start` and
  `phase-complete` events, and sample values. Unit tests cover them.
- Several mounts of one component, concurrent rendering beyond what
  StrictMode and `<Activity>` do, and `start()` during render or while hidden.
- `EveryStartReturns` beyond the quick bounds, and if an engine run never
  settles.

## TLA-ts and TLC

TLA-ts 0.0.22 was evaluated on the engine spec before choosing it for
`pnpm check`:

|                                                    | TLC 1.7.4            | TLA-ts 0.0.22                         |
| -------------------------------------------------- | -------------------- | ------------------------------------- |
| Parses the spec and `.cfg` as-is                   | Yes                  | Yes                                   |
| Quick model (103,935 states)                       | 8.5 s on 32 workers  | 6.5 s, single-threaded                |
| CI model (402,590 states)                          | 26.1 s on 32 workers | 14.6 s                                |
| State counts                                       | —                    | Identical to TLC on every model tried |
| Liveness mutant (fairness removed)                 | Caught               | Caught                                |
| Action-property mutant                             | Caught, same message | Caught, same message                  |
| Three calls, before records were cleared on return | Not run              | Ran out of memory after 8 minutes     |
| Action coverage (`-coverage`)                      | Fast                 | Over 5 minutes on the quick model     |

TLA-ts runs without Java and agrees with TLC on these specs, so it is the
in-check checker at small bounds. TLC runs the larger bounds and action
coverage in CI, and Apalache the inductive checks.

## Keeping checks in sync

Each check's `check.json` lists the source files it models (`covers`), and
`sync.json` beside it records their SHA-256 content hashes. `pnpm guardrails`
fails when a covered file changes. Review the spec against the change, run
`pnpm formal`, then `node scripts/update-formal-sync.mjs <check>`.

## Lean 4 (sampling math)

[`formal/lean/`](../formal/lean/) proves, in Lean 4 (pinned in
`formal/lean/lean-toolchain`, no Mathlib), 14 guarantees. The [theorem table](../formal/lean/README.md)
lists each statement and the mutant it refutes. For two distinct arrival times,
the reported rate times elapsed seconds equals the increase in the bit
counter. The bin rate conserves measured bits and excludes warmup.

The proofs use exact rational numbers. The audit checks the axioms and a
kernel-checked counterexample for each mutant. A seeded differential test
compares the executable double-precision model with the TypeScript, including
regression, cumulative stability and the 5% variability threshold. It tests floating-point
behavior on sampled inputs. The checks do not establish link accuracy.

- **Correction found while proving:** "adding a sample above the result can't
  lower a percentile" is false for interpolated percentiles
  (`percentile([0, 10], 25) = 2.5`, adding `3` gives `1.5`); the kept theorem is
  the true version (a new sample ≥ every existing sample never lowers it).

`pnpm formal:quick` runs `formal/lean/run.mjs` (toolchain check, `lake build`
of the proofs and mutant refutations, the audit, the differential test). It
needs [elan](https://github.com/leanprover/elan); the runner fails with the
install command when it is missing, and elan fetches the pinned toolchain on
first use (about 3 GB on disk). A warm run takes about 3 s.
