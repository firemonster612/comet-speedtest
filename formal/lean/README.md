# Lean proofs of Comet's sampling and latency math

Machine-checked Lean 4 proofs of the invariants callers rely on in Comet's
percentile, windowing, steady-state, latency and bufferbloat code, plus a
differential test that ties the Lean model to the shipped TypeScript.

```sh
node formal/lean/run.mjs              # toolchain check, lake build, audit, differential test
node formal/lean/run.mjs --seed 123   # differential run on another seed (default 1, printed)
```

Needs [elan](https://github.com/leanprover/elan) and Node ≥ 22.7. The runner
fails with install instructions when elan is missing; elan downloads the pinned
toolchain (`lean-toolchain`, Lean 4.36.0) on first use and says so. No Mathlib,
no other Lean dependencies. Measured on a 32-thread Linux machine: the one-time
toolchain download takes about 20 s, a cold run (empty `.lake`) about 6 s, and a
warm run about 3 s.

## How it fits together

- **One model, two number types.** Each TS function is transcribed once in
  `Comet/Model/*.lean`, generic over `JsNum α` (`Comet/Num.lean`), keeping the
  TS's algorithm, loop order, guards, `?? 0` fallbacks and `Math.*` semantics.
- **Proofs** (`Comet/Proofs/*.lean`) use `JsNum Rat`: exact rationals.
- **Execution** uses `JsNum Float`: IEEE doubles with JavaScript semantics for
  `Math.max`/`Math.min` (NaN propagation, `+0 > -0`), `===`, `Math.floor`/`ceil`
  and array indexing. `Math.log`/`Math.exp` use a port of the fdlibm routines
  V8 uses (`Comet/Fdlibm.lean`), because glibc's differ in the last bit on a few
  percent of inputs.
- **Mutants** (`Comet/Mutants/*.lean`): every guarantee has at least one broken
  copy of the modeled function (off-by-one, missing filter, flipped comparison)
  and a theorem `<guarantee>.catches_<bug>` proving, by a kernel-checked
  counterexample (`decide +kernel`), that the guarantee is false for it.
- **Audit** (`Audit.lean`): fails unless every `Comet.Guarantees.*` theorem
  states `∀ …, P model…` for a property `P` defined in `Comet.Guarantees`, has
  at least one mutant refutation stating exactly `¬ P broken…` (same `P`,
  different arguments), every `catches_*` theorem belongs to a guarantee, and
  all of them use only Lean's standard axioms (no `sorry`, no `native_decide`).
  The audit checks statement shapes; whether each property `P` says something
  worth guaranteeing is left to review of its definition.
- **Differential test** (`differential.mjs`, a test, not a proof): builds the
  Float model as `lake exe comet-model`, runs it and the real TS (imported from
  `packages/core/src`) on the same seeded inputs, and fails on any bit-level
  difference. Inputs cover empty arrays, NaN, ±Infinity, -0, subnormals,
  out-of-range and fractional percentiles, null medians, zero/negative window
  durations, partial windows, and rate series shaped like slow-start ramps,
  idle starts, oscillating chunks, bursts and fades. All NaNs count as equal.

## What is proved

All theorems are in `Comet.Guarantees` and hold over exact rationals. "Within
range" means inside every interval containing the inputs, i.e. in `[min, max]`.

| Theorem                             | Guarantee                                                                                                                         | TS function                                                      | Mutant it catches                                             |
| ----------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- | ------------------------------------------------------------- |
| `percentile_in_range`               | a percentile of non-empty data lies within the data's range, for any `p`                                                          | `percentile` (`sampling/percentile.ts`)                          | rank scaled by `length` instead of `length - 1`               |
| `percentile_monotone_in_p`          | `p ≤ q` implies `percentile(xs, p) ≤ percentile(xs, q)`                                                                           | `percentile`                                                     | interpolation weight `upper - rank`                           |
| `percentile_append_max_no_lower`    | a new sample ≥ every existing sample never lowers a percentile                                                                    | `percentile`                                                     | sort skipped                                                  |
| `steady_state_in_range`             | non-negative window rates give a steady-state rate within their range, for every `Math.log`/`exp`/`sqrt`                          | `estimateSteadyState` (`sampling/steadyState.ts`)                | `Math.max(1, …)` duration floor removed                       |
| `final_uses_first_measured_windows` | the final speed is computed from exactly the first `measuredWindowCount` non-warmup windows                                       | `finalBitsPerSecond` (`sampling/windows.ts`)                     | loop runs while `length <= limit`; warmup windows not skipped |
| `final_in_measured_range`           | the final speed lies within the measured windows' range (steady-state: given non-negative rates)                                  | `finalBitsPerSecond`                                             | steady-state estimated over all windows                       |
| `warmup_is_first_windows`           | windows are numbered `0, 1, …` and the warmup windows are exactly the first `warmupWindowCount`                                   | `buildWindows` (`sampling/windows.ts`)                           | warmup flag compares the sample index                         |
| `throughput_sign`                   | for `bytes ≥ 0`, `durationMs > 0`: throughput ≥ 0, and = 0 exactly when bytes = 0                                                 | `bitsPerSecond` (`sampling/sampleCollector.ts`)                  | divides by `durationMs - 1`                                   |
| `latency_stats_ordered`             | min ≤ median ≤ p95 ≤ max, with min/max the true extremes of successful samples                                                    | `aggregateLatency` (`latency/latencyProbe.ts`)                   | sort skipped                                                  |
| `latency_mean_in_range`             | the mean lies within the successful samples' range                                                                                | `aggregateLatency`                                               | failed probes added to the sum                                |
| `latency_iqm_in_range`              | the interquartile mean lies within the successful samples' range                                                                  | `aggregateLatency` → `interquartileMeanFromSorted`               | edge weight `q - lo`                                          |
| `latency_jitter`                    | jitter is reported once there are 2 successful samples, and is never negative                                                     | `aggregateLatency`                                               | `Math.abs` dropped                                            |
| `added_latency_nonneg`              | added latency under load is never negative                                                                                        | `gradeBufferbloat` → `gradeDirection` (`results/bufferbloat.ts`) | `Math.max(0, …)` dropped                                      |
| `grade_monotone`                    | more added latency never earns a better grade                                                                                     | `gradeBufferbloat` → grade lookup                                | `added > underMs`                                             |
| `overall_is_worst_direction`        | the overall reading is missing only when both directions are, and otherwise has at least each direction's added latency and grade | `gradeBufferbloat` → `worstDirection`                            | keeps the better direction                                    |

`finalBitsPerSecond_eq`, `buildWindows_index_warmup` and `selectMeasured_eq`
(behind the window-selection guarantees) are proved for every number type,
doubles included.

The brief's candidate "adding a sample above the result can't lower it" is
false for linear-interpolation percentiles: `percentile([0, 10], 25) = 2.5`,
but adding 3 gives `percentile([0, 3, 10], 25) = 1.5`. The Lean file keeps this
counterexample (`percentile_can_drop_when_adding_a_sample_above_it`);
`percentile_append_max_no_lower` is the version that holds.

## Number model and assumptions

Proofs are over `Rat`, not `Float`. Lean's `Float` has no usable algebraic
laws (it is opaque, and IEEE addition is not even associative), so order and
interpolation arguments cannot be carried out over it. The generic model is
the bridge: the definition proved over `Rat` is the same one executed over
`Float` and compared bit for bit with the TS.

Assumptions, all stated in the theorems:

- **Steady state** and **final speed (steady-state method)**: window rates are
  non-negative. `bitsPerSecond` of non-negative bytes guarantees this.
- **Throughput**: `durationMs > 0`. `SampleCollector` floors durations at 1 ms.
- **Steady state** holds for any `Math.log`/`exp`/`sqrt`: the proof uses the
  final clamp to `[minRate, maxRate]` and the duration-weighted fallbacks, not
  the internals of the trimming and log-gating heuristics.

## What is not proved

- **The TypeScript itself.** The link is the differential test: sampled, not
  exhaustive. A TS change can break the link without failing a proof, which is
  why `sync.json` pins the covered files' hashes.
- **Floating-point corner cases.** Rounding (an interpolated double can land an
  ulp outside `[min, max]`), NaN and ±Infinity propagation, and `-0` are outside
  the proofs; the differential test checks the model reproduces the TS's
  behavior on them.
- **Sorting above 64 values with NaN.** The TS hands those to the engine's
  `Array.prototype.sort`, whose result with an inconsistent comparator is
  implementation-defined. The model insertion-sorts every input; that matches
  the engine's stable sort on NaN-free inputs, so the differential test keeps
  NaN out of inputs longer than 64.
- **Estimation quality.** Nothing about how well steady-state trimming,
  coalescing or log-gating estimate the true rate; only the range guarantee.
- **`buildWindows` partitioning** (each sample in exactly one window) and window
  rates' sign beyond `bitsPerSecond`.

## Files

| Path                                  | Role                                   |
| ------------------------------------- | -------------------------------------- |
| `Comet/Num.lean`, `Comet/Fdlibm.lean` | number model, JS `Math` semantics      |
| `Comet/Model/*.lean`                  | the TS transcriptions                  |
| `Comet/Proofs/*.lean`                 | lemmas and `Comet.Guarantees` theorems |
| `Comet/Mutants/*.lean`                | broken copies and their refutations    |
| `Audit.lean`                          | axiom and mutant-coverage audit        |
| `Main.lean`, `differential.mjs`       | model executable and differential test |
| `run.mjs`                             | the runner                             |
| `sync.json`                           | SHA-256 of the covered TS files        |

When a covered TS file changes: update the model in `Comet/Model`, fix any
proof or mutant that breaks, run `node formal/lean/run.mjs`, then re-hash
`sync.json`.
