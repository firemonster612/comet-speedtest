import Comet.Model.SteadyState

/-!
# Model of `packages/core/src/sampling/windows.ts` (and `bitsPerSecond` from
`sampleCollector.ts`)
-/

namespace Comet
variable {α : Type} [JsNum α]

/-- The `SpeedSample` fields `buildWindows` reads. -/
structure SpeedSample (α : Type) where
  startedAtMs : α
  endedAtMs : α
  durationMs : α
  bytes : α

inductive SamplingMethod
  | percentile
  | steadyState
  deriving DecidableEq

/-- The `NormalizedSamplingConfig` fields these functions read. The schema
validates `samplesPerWindow ≥ 1`, `measuredWindowCount ≥ 1` and
`warmupWindowCount ≥ 0` as integers. -/
structure SamplingConfig (α : Type) where
  samplesPerWindow : Nat
  includePartialWindowAtLeastRatio : α
  warmupWindowCount : Nat
  measuredWindowCount : Nat
  method : SamplingMethod
  percentile : α

/-- `bitsPerSecond(bytes, durationMs)` -/
def bitsPerSecond (bytes durationMs : α) : α := bytes * 8 * 1000 / durationMs

/-- The window built from `samples[start, start + count)`, or `none` when the
TS `continue`s past a too-small partial window. -/
def buildWindow (samples : List (SpeedSample α)) (cfg : SamplingConfig α)
    (index start : Nat) : Option (SpeedWindow α) :=
  let chunk := cfg.samplesPerWindow
  let stop := min samples.length (start + chunk)
  let sampleCount := stop - start
  if sampleCount < chunk ∧
      JsNum.natCast sampleCount / JsNum.natCast chunk < cfg.includePartialWindowAtLeastRatio then
    none
  else
    let chunkSamples := (samples.drop start).take sampleCount
    let bytes := chunkSamples.foldl (fun acc s => acc + s.bytes) 0
    let durationMs := chunkSamples.foldl (fun acc s => acc + s.durationMs) 0
    some {
      index
      sampleCount
      startedAtMs := (samples[start]?.map (·.startedAtMs)).getD 0
      endedAtMs := (samples[stop - 1]?.map (·.endedAtMs)).getD 0
      averageBitsPerSecond := bitsPerSecond bytes durationMs
      sampleIndexes := List.range' start sampleCount
      warmup := decide (index < cfg.warmupWindowCount) }

/-- `buildWindows(phase, samples, config)`; `starts` are the loop's `start`
values `0, chunk, 2·chunk, … < samples.length`. -/
def buildWindows (samples : List (SpeedSample α)) (cfg : SamplingConfig α) : List (SpeedWindow α) :=
  let chunk := cfg.samplesPerWindow
  let starts := (List.range ((samples.length + chunk - 1) / chunk)).map (· * chunk)
  starts.foldl
    (fun windows start =>
      match buildWindow samples cfg windows.length start with
      | some w => windows ++ [w]
      | none => windows)
    []

/-- The `measured` loop of `finalBitsPerSecond`: walk windows while fewer than
`limit` are collected, skipping warmup windows. -/
def selectMeasured {W : Type} (isWarmup : W → Bool) (limit : Nat) : List W → List W → List W
  | measured, [] => measured
  | measured, w :: ws =>
    if measured.length < limit then
      selectMeasured isWarmup limit (if isWarmup w then measured else measured ++ [w]) ws
    else measured

/-- `finalBitsPerSecond(windows, config)` -/
def finalBitsPerSecond (T : Transcendental α) (windows : List (SpeedWindow α))
    (cfg : SamplingConfig α) : α :=
  let measured := selectMeasured (·.warmup) cfg.measuredWindowCount [] windows
  match cfg.method with
  | .percentile => percentile (measured.map (·.averageBitsPerSecond)) cfg.percentile
  | .steadyState => estimateSteadyState T measured

end Comet
