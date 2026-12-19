import Comet.Proofs.Windows

/-!
# Windowing and steady-state mutants
-/

namespace Comet.Mutants

/-- Any `Math.log`/`exp`/`sqrt`: the guarantees hold for all of them. -/
def anyMath : Transcendental Rat := ⟨id, id, id⟩

def window (startedAtMs endedAtMs bps : Rat) (warmup : Bool) : SpeedWindow Rat :=
  { index := 0, sampleCount := 1, startedAtMs, endedAtMs, averageBitsPerSecond := bps, sampleIndexes := [], warmup }

def config (method : SamplingMethod) (measured warmup samplesPerWindow : Nat) : SamplingConfig Rat :=
  { samplesPerWindow, includePartialWindowAtLeastRatio := 0, warmupWindowCount := warmup,
    measuredWindowCount := measured, method, percentile := 100 }

/-- Missing guard: window durations without the `Math.max(1, …)` floor. -/
def steadyStateNoDurationFloor (T : Transcendental Rat) (windows : List (SpeedWindow Rat)) : Rat :=
  if windows.isEmpty then 0 else
  let all := windows.map fun w =>
    ({ durationMs := w.endedAtMs - w.startedAtMs, bps := w.averageBitsPerSecond } : RateWindow Rat)
  if all.length ≤ 2 then durationWeightedMean all
  else if leadingIdle all ≥ all.length then 0
  else clampedEstimate T all (chooseWork all)

/-- `finalBitsPerSecond` with a different window selection. -/
def finalWith (select : List (SpeedWindow Rat) → Nat → List (SpeedWindow Rat)) (T : Transcendental Rat)
    (windows : List (SpeedWindow Rat)) (cfg : SamplingConfig Rat) : Rat :=
  let measured := select windows cfg.measuredWindowCount
  match cfg.method with
  | .percentile => percentile (measured.map (·.averageBitsPerSecond)) cfg.percentile
  | .steadyState => estimateSteadyState T measured

example : finalWith (fun ws n => selectMeasured (·.warmup) n [] ws) = finalBitsPerSecond := rfl

/-- Off-by-one: the loop runs while `measured.length <= limit`. -/
def selectOffByOne (limit : Nat) : List (SpeedWindow Rat) → List (SpeedWindow Rat) → List (SpeedWindow Rat)
  | measured, [] => measured
  | measured, w :: ws =>
    if measured.length ≤ limit then selectOffByOne limit (if w.warmup then measured else measured ++ [w]) ws
    else measured

/-- Missing filter: warmup windows are not skipped. -/
def selectKeepsWarmup (windows : List (SpeedWindow Rat)) (limit : Nat) : List (SpeedWindow Rat) :=
  selectMeasured (fun _ => false) limit [] windows

/-- Wrong input: steady-state estimated over every window, not the measured ones. -/
def finalSteadyStateOnAll (T : Transcendental Rat) (windows : List (SpeedWindow Rat)) (cfg : SamplingConfig Rat) : Rat :=
  match cfg.method with
  | .percentile => finalBitsPerSecond T windows cfg
  | .steadyState => estimateSteadyState T windows

/-- Wrong index: the warmup flag compares the first sample's index, not the window's. -/
def buildWindowsWarmupBySample (samples : List (SpeedSample Rat)) (cfg : SamplingConfig Rat) : List (SpeedWindow Rat) :=
  let chunk := cfg.samplesPerWindow
  let starts := (List.range ((samples.length + chunk - 1) / chunk)).map (· * chunk)
  starts.foldl
    (fun windows start =>
      match buildWindow samples cfg windows.length start with
      | some w => windows ++ [{ w with warmup := decide (start < cfg.warmupWindowCount) }]
      | none => windows)
    []

/-- Off-by-one: divides by `durationMs - 1`. -/
def bitsPerSecondOffByOne (bytes durationMs : Rat) : Rat := bytes * 8 * 1000 / (durationMs - 1)

def sample (t : Rat) : SpeedSample Rat := { startedAtMs := t, endedAtMs := t + 1, durationMs := 1, bytes := 1 }

end Comet.Mutants

namespace Comet.Guarantees
open Comet.Mutants

/-- One window lasting 0 ms at 5 bit/s would report 0. -/
theorem steady_state_in_range.catches_missing_duration_floor :
    ¬ SteadyStateInRange (steadyStateNoDurationFloor anyMath) := by
  intro h
  have := h [window 0 0 5 false] (by simp) (by decide +kernel) 5 5 (by decide +kernel)
  revert this; decide +kernel

/-- Two measured windows, limit 1: the mutant takes both. -/
theorem final_uses_first_measured_windows.catches_off_by_one_limit :
    ¬ UsesFirstMeasuredWindows (finalWith fun ws n => selectOffByOne n [] ws) := by
  intro h
  have := h anyMath [window 0 1 1 false, window 1 2 3 false] (config .percentile 1 0 1)
  revert this; decide +kernel

/-- A 100 bit/s warmup window, then a 1 bit/s measured one: the mutant reports 100. -/
theorem final_uses_first_measured_windows.catches_warmup_not_skipped :
    ¬ UsesFirstMeasuredWindows (finalWith selectKeepsWarmup) := by
  intro h
  have := h anyMath [window 0 1 100 true, window 1 2 1 false] (config .percentile 1 1 1)
  revert this; decide +kernel

/-- Four samples, two per window, two warmup windows: the mutant marks window 1 measured. -/
theorem warmup_is_first_windows.catches_warmup_by_sample_index :
    ¬ WarmupIsFirstWindows buildWindowsWarmupBySample := by
  intro h
  let samples := [sample 0, sample 1, sample 2, sample 3]
  have hflag : ((buildWindowsWarmupBySample samples (config .percentile 1 2 2))[1]?.map (·.warmup)) = some false := by
    decide +kernel
  cases hw : (buildWindowsWarmupBySample samples (config .percentile 1 2 2))[1]? with
  | none => rw [hw] at hflag; contradiction
  | some w =>
    rw [hw] at hflag
    have := (h samples (config .percentile 1 2 2) 1 w hw).2
    simp only [Option.map_some, Option.some.injEq] at hflag
    simp [hflag, config] at this

/-- 1 byte over 0.5 ms would give negative throughput. -/
theorem throughput_sign.catches_duration_off_by_one : ¬ ThroughputSign bitsPerSecondOffByOne := by
  intro h
  have := (h 1 (1 / 2) (by decide +kernel) (by decide +kernel)).1
  revert this; decide +kernel

/-- A 100 bit/s warmup window drags the steady-state estimate above the only measured window's 1 bit/s. -/
theorem final_in_measured_range.catches_steady_state_on_all_windows :
    ¬ FinalInMeasuredRange finalSteadyStateOnAll := by
  intro h
  have := h anyMath [window 0 1 100 true, window 1 2 1 false] (config .steadyState 1 1 1)
    (by decide +kernel) (by decide +kernel) 1 1 (by decide +kernel)
  revert this; decide +kernel

end Comet.Guarantees
