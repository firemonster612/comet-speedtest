# Formal verification

Comet's riskiest code is concurrent: runs, stops, adapter callbacks and promise
settlements interleave at every `await`. This layer checks those state machines
with real model checkers. It does not use property tests or fuzzers: the
randomized invariants in `packages/core/src/__tests__/properties.test.ts` are
ordinary unit tests.

| Check                                 | Code                                       | Status                                    |
| ------------------------------------- | ------------------------------------------ | ----------------------------------------- |
| [`formal/engine/`](../formal/engine/) | `SpeedTestEngine` run lifecycle            | Model checked, inductive, trace validated |
| Worker pool                           | `workers/workerPool.ts`, `createWorker.ts` | Pending                                   |
| React hook                            | `react/useSpeedTest.ts`                    | Pending                                   |
| [`formal/lean/`](../formal/lean/)     | sampling, latency and bufferbloat math     | Proved in Lean 4, mutants refuted         |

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

| Property                     | Rule                                                                                                            | Tools                 | Spec mutant the checkers catch                            | Witnesses                                          | Regressions caught            |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------- | --------------------- | --------------------------------------------------------- | -------------------------------------------------- | ----------------------------- |
| `SingleActiveRun`            | The engine never has two runs in flight; a concurrent `run()` is rejected                                       | TLA-ts, TLC, Apalache | `run()` skips the `RunActiveError` guard                  | `W_RejectedWhileRunning`                           |                               |
| `OneTerminalPerRun`          | Each run settles once; every event comes from a live run, none after it settled or from a rejected call         | TLA-ts, TLC, Apalache | a late adapter result after settling is still handled     | `W_InvalidSelection`                               |                               |
| `ReleasedBeforeTerminal`     | A run releases the engine before publishing `result`/`error`, so a listener can start the next run              | TLA-ts, TLC, Apalache | `settleRun` publishes before recording the terminal state | `W_RunFromTerminalListener`                        | #4 settle before publishing   |
| `StoppedRunNeverSucceeds`    | A stopped run never succeeds; it settles as `aborted`                                                           | TLA-ts, TLC, Apalache | no `throwIfAborted` before success                        | `W_StopBeforeFirstPhase`                           | #4 abort check before success |
| `PhaseOrder`                 | Only selected phases start; each starts after every earlier selected phase completed; success needs all of them | TLA-ts, TLC, Apalache | upload runs before download                               |                                                    |                               |
| `FallbackSound`              | The runtime upload fallback happens once, only from fetch-stream, never after a stop                            | TLA-ts, TLC, Apalache | the fallback ignores the abort signal                     | `W_StopDuringFetchUpload`, `W_FallbackThenSuccess` |                               |
| `StickyFallback`             | After an xhr retry worked, later runs start on xhr                                                              | TLA-ts, TLC, Apalache | later runs retry fetch-stream                             | `W_StickyRun`                                      |                               |
| `StickyOnlyAfterRetryWorked` | Only a successful xhr retry makes later runs skip fetch-stream (action property)                                | TLA-ts, TLC           | any successful upload marks fetch as failed               |                                                    |                               |
| `EmitOnlyWhileOpen`          | Every adapter callback (sample, window, latency) is forwarded only while its own adapter call is in flight      | TLA-ts, TLC, Apalache | callbacks of the failed upload attempt stay open          | `W_LateEmitDropped`                                |                               |
| `PartialSound`               | A failed run's partial result keeps every completed phase and names no phase that did not start                 | TLA-ts, TLC, Apalache | a failure drops completed phases                          | `W_PartialAfterStop`                               |                               |
| `EveryRunSettles`            | Every started run settles and its `run()` promise resolves; every rejection arrives (liveness)                  | TLA-ts, TLC           | `run()`'s promise may never resolve                       |                                                    |                               |
| `StopEndsRun`                | `stop()` during a run ends it as `aborted` (liveness)                                                           | TLA-ts, TLC           | an adapter ignores the abort forever                      |                                                    |                               |

Some of these properties restate a guard in the spec itself (`EmitOnlyWhileOpen`
restates `Open`, `StickyFallback` restates `UploadTransport`,
`StickyOnlyAfterRetryWorked` restates the `sticky` update, part of
`FallbackSound` restates `PhaseFail`'s guard, `ReleasedBeforeTerminal` holds
because `SettleState` sets `status`/`active` in the step that outputs the
terminal event, and `PartialSound` holds because `PhaseFail`/`Fail` pass
`done[r]` straight through). Model checking them only shows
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
  a browser with every transport, fallback allowed. 103,935 distinct states.
- **CI model** (`EngineRunFull.cfg`, TLC): two `run()` calls, every combination
  of fetch-stream support, xhr support and `allowFallback`. 402,590 distinct
  states, with action coverage: the runner fails if any action never fires.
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
  failure at any time, stopped or not. The reachability probe (skipped with an
  adapter) and download transport errors count as phase failures. Samples,
  windows and result contents aren't modelled; the sampling math belongs to the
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
   20 scenarios. They include races: a stop during the fetch-stream upload, an
   adapter that succeeds after a stop (download and upload), a stop from the
   `start` and finalize listeners, a run started from a `result` listener, a
   `run()` during a run, late adapter callbacks (including from a finished
   idle-latency phase, and a returned run's callbacks during the next run),
   the upload fallback, a failed xhr retry, and 5 of the 8 fetch/xhr/fallback
   capability combinations. The recorder only uses public observation points.
   It logs the environment's inputs: each `run()` and `stop()`, each adapter
   settlement, and each callback, with every `emit` driving all of the call's
   callbacks. It logs each adapter call the engine makes (`invoke`, from the
   `DeterministicPhaseAdapter` methods), the events the engine dispatches
   (including `window` and `latency-sample`), and how `run()` settles. It adds
   no instrumentation to product code.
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
the 20 traces each patch makes the spec reject. Deleting or weakening a
scenario a patch relies on fails the run.

| Patch                                      | Kind       | Bug                                                                                                                                | Rejected traces | Named scenario                                |
| ------------------------------------------ | ---------- | ---------------------------------------------------------------------------------------------------------------------------------- | --------------- | --------------------------------------------- |
| `settle-after-publish.patch`               | regression | #4 (88bdf95): `settleRun` emitted `result` before releasing the engine, so a `result` listener's next `run()` got `RunActiveError` | 16/20           | next run started from the result listener     |
| `no-abort-check-before-success.patch`      | regression | #4 (88bdf95): no abort check before success, so a `stop()` during finalize still reported a complete result                        | 1/20            | stop from the finalize listener               |
| `idle-failure-counts-as-success.patch`     | mutation   | A failed idle-latency call counts as success                                                                                       | 1/20            | invalid selection, then a valid run           |
| `partial-download-dropped.patch`           | mutation   | A failed download's partial data is dropped                                                                                        | 1/20            | download fails with partial data              |
| `latency-callback-ungated.patch`           | mutation   | The `latency` callback is forwarded after its call closed                                                                          | 2/20            | late emits from finished phases are dropped   |
| `window-callback-ungated.patch`            | mutation   | The `window` callback is forwarded after its call closed                                                                           | 2/20            | late emits from finished phases are dropped   |
| `fallback-ignores-xhr-support.patch`       | mutation   | The fallback ignores missing xhr upload support                                                                                    | 1/20            | no xhr upload means no fallback               |
| `upload-adapter-before-enter-phase.patch`  | mutation   | The upload adapter is called before `enterPhase` checks the signal and emits `phase-start`                                         | 10/20           | stopped adapter that still succeeds           |
| `abort-check-before-upload-complete.patch` | mutation   | A `stop()` during upload fails the run before `phase-complete`, though the adapter succeeded                                       | 1/20            | stopped upload adapter that still succeeds    |
| `controller-released-after-publish.patch`  | mutation   | `settleRun` releases the controller after publishing, so `stop()` misses a run started from the `result` listener                  | 1/20            | stop the run started from the result listener |
| `stopped-run-reported-as-failure.patch`    | mutation   | A stopped run's outcome is reported as a failure, not `aborted`                                                                    | 7/20            | stop from the finalize listener               |

### What isn't proved

- That the TypeScript refines the spec in general. Trace validation checks the
  20 recorded scenarios, not every execution.
- The caller's `options.signal` (`run({ signal })`, linked to the run's
  controller in `SpeedTestEngine.run`). The spec models only `stop()`; aborting
  through the caller's signal is assumed to act the same and is unit-tested
  only.
- The real worker path: `runWorkerPhase`, worker messages, and network
  behaviour. The spec abstracts it as an adapter call; the worker pool check is
  pending.
- Liveness beyond the bounds (Apalache's checks are safety only), and liveness
  of adapters that never settle: the model assumes every adapter call ends.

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
`formal/lean/lean-toolchain`, no Mathlib), 15 guarantees about the pure math in
`sampling/percentile.ts`, `sampling/steadyState.ts`, `sampling/windows.ts`,
`sampling/sampleCollector.ts`, `latency/latencyProbe.ts` and
`results/bufferbloat.ts`: for example, a percentile stays within the data's
range and is monotone in `p`; the final speed uses exactly the first measured
(non-warmup) windows; min ≤ median ≤ p95 ≤ max; jitter and added latency are
never negative; more added latency never earns a better grade. The full
theorem table is in [`formal/lean/README.md`](../formal/lean/README.md).

- **What is proved:** each TS function is transcribed once in Lean and proved
  over exact rationals (`Rat`), for every input; no bounds. Every guarantee
  has a broken copy of its function (off-by-one, missing filter, flipped
  comparison) with a kernel-checked counterexample, and an audit fails unless
  all proofs use only Lean's standard axioms (no `sorry`).
- **The link to the TypeScript is a test, not a proof:** the same transcription
  runs over IEEE doubles (with V8's `Math.log`/`exp`) and is compared bit for
  bit with the real TS on seeded inputs covering empty arrays, NaN, ±Infinity,
  -0, subnormals and partial windows.
- **Not proved:** the TypeScript itself; floating-point rounding, NaN and
  Infinity behaviour (the proofs are over rationals); that `buildWindows`
  partitions the samples; the quality of the steady-state estimate.
- **Correction found while proving:** "adding a sample above the result can't
  lower a percentile" is false for interpolated percentiles
  (`percentile([0, 10], 25) = 2.5`, adding `3` gives `1.5`); the kept theorem is
  the true version (a new sample ≥ every existing sample never lowers it).

`pnpm formal:quick` runs `formal/lean/run.mjs` (toolchain check, `lake build`
of the proofs and mutant refutations, the audit, the differential test). It
needs [elan](https://github.com/leanprover/elan); the runner fails with the
install command when it is missing, and elan fetches the pinned toolchain on
first use (about 3 GB on disk). A warm run takes about 3 s.
