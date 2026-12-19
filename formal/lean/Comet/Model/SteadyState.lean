import Comet.Model.Percentile

/-!
# Model of `packages/core/src/sampling/steadyState.ts`

A line-by-line transcription. Loops become folds over the same index ranges;
`arr[i]!` reads become `getD 0` (every such read in the TS is in range).
-/

namespace Comet
variable {α : Type} [JsNum α]

/-- The `SpeedWindow` fields the sampling code reads. -/
structure SpeedWindow (α : Type) where
  index : Nat
  sampleCount : Nat
  startedAtMs : α
  endedAtMs : α
  averageBitsPerSecond : α
  sampleIndexes : List Nat
  warmup : Bool

structure RateWindow (α : Type) where
  durationMs : α
  bps : α

def durationWeightedMean (windows : List (RateWindow α)) : α :=
  let weightedSum := windows.foldl (fun acc w => acc + w.bps * w.durationMs) 0
  let totalDuration := windows.foldl (fun acc w => acc + w.durationMs) 0
  if totalDuration > 0 then weightedSum / totalDuration else 0

/-- `meanAndVariance`, returned as `(mean, variance)`. -/
def meanAndVariance (values : List α) : α × α :=
  let n := values.length
  if n = 0 then (0, 0) else
  let mean := values.foldl (· + ·) 0 / JsNum.natCast n
  if n = 1 then (mean, 0) else
  let sq := values.foldl (fun acc v => acc + (v - mean) * (v - mean)) 0
  (mean, sq / (JsNum.natCast n - 1))

def lag1AutocorrelationValues (rates : List α) : α :=
  let n := rates.length
  if n < 4 then 0 else
  let (mean, variance) := meanAndVariance rates
  if variance ≤ 0 then 0 else
  let cov := (rates.zip rates.tail).foldl (fun acc (a, b) => acc + (a - mean) * (b - mean)) 0
  cov / ((JsNum.natCast n - 1) * variance)

def lag1Autocorrelation (windows : List (RateWindow α)) : α :=
  lag1AutocorrelationValues (windows.map (·.bps))

/-- Consecutive pairs (the last one may be a single window). -/
def pairs : List β → List (List β)
  | a :: b :: rest => [a, b] :: pairs rest
  | [a] => [[a]]
  | [] => []

def coalescePass (windows : List (RateWindow α)) : List (RateWindow α) :=
  (pairs windows).map fun pair =>
    { durationMs := pair.foldl (fun acc w => acc + w.durationMs) 0
      bps := durationWeightedMean pair }

def coalesceCoarseWindows (windows : List (RateWindow α)) : List (RateWindow α) :=
  let step (current : List (RateWindow α)) : Option (List (RateWindow α)) :=
    if current.length < 4 then none
    else if lag1Autocorrelation current ≥ -0.15 then none
    else some (coalescePass current)
  match step windows with
  | none => windows
  | some once => (step once).getD once

/-- Best Welch split so far: `(bestScore, bestSplit, bestIsRampUp)`. -/
abbrev SplitScore (α : Type) := α × Nat × Bool

def scoreSplit (T : Transcendental α) (work : List (RateWindow α)) (best : SplitScore α)
    (split : Nat) : SplitScore α :=
  let pre := (work.take split).map (·.bps)
  let post := (work.drop split).map (·.bps)
  let (aMean, aVar) := meanAndVariance pre
  let (bMean, bVar) := meanAndVariance post
  if bMean ≤ 0 then best else
  let rPost := JsNum.max 0 (JsNum.min 0.85 (lag1AutocorrelationValues post))
  let essScale := (1 + rPost) / (1 - rPost)
  let preVariance := if pre.length > 1 ∧ aMean ≤ bMean * 2.5 then aVar else bVar
  let se := T.sqrt ((preVariance / JsNum.natCast pre.length + bVar / JsNum.natCast post.length) * essScale)
  let diff := JsNum.abs (aMean - bMean)
  let relDiff := diff / bMean
  let tStat := if se > 0 then diff / se else if relDiff > 0.12 then 10 else 0
  let postCv := T.sqrt bVar / bMean
  let requiredT := 2.9 + JsNum.max 0 (JsNum.min postCv 0.5 - 0.12) * 4
  if relDiff > 0.12 ∧ tStat > requiredT ∧ tStat > best.1 then (tStat, split, decide (aMean < bMean))
  else best

/-- The shoulder walk after a ramp-up split: advance past up to two windows
still meaningfully below the plateau. -/
def advanceShoulder (T : Transcendental α) (work : List (RateWindow α)) : Nat → Nat → Nat
  | 0, split => split
  | steps + 1, split =>
    if work.length - split > 4 then
      let (mean, variance) := meanAndVariance ((work.drop (split + 1)).map (·.bps))
      let sd := T.sqrt variance
      if ((work[split]?.map (·.bps)).getD 0) < mean - JsNum.max (sd * 1.1) (mean * 0.04) then
        advanceShoulder T work steps (split + 1)
      else split
    else split

def trimPrefixTransient (T : Transcendental α) (work : List (RateWindow α)) : List (RateWindow α) :=
  let maxTrim := JsNum.min (JsNum.natCast work.length - 4) (JsNum.floor (JsNum.natCast work.length * 0.55))
  let splits := List.range' 1 ((JsNum.toIndex maxTrim).getD 0)
  let (_, bestSplit, bestIsRampUp) := splits.foldl (scoreSplit T work) (0, 0, false)
  let split := if bestSplit > 0 ∧ bestIsRampUp then advanceShoulder T work 2 bestSplit else bestSplit
  work.drop split

def logGatedLinearMean (T : Transcendental α) (steady : List (RateWindow α)) : α :=
  let positive := steady.filter (·.bps > 0)
  let logRates := positive.map (T.log ·.bps)
  let zeroCount := steady.length - positive.length
  if logRates.isEmpty then 0
  else if JsNum.natCast zeroCount > JsNum.natCast steady.length * 0.25 then durationWeightedMean steady
  else
    let logMed := percentile logRates 50
    let logMad := percentile (logRates.map (JsNum.abs <| · - logMed)) 50
    let logScale := JsNum.max (1.4826 * logMad) 0.045
    let inliers := positive.filter fun w => JsNum.abs (T.log w.bps - logMed) ≤ 3.0 * logScale
    let initNum := inliers.foldl (fun acc w => acc + w.bps * w.durationMs) (0 : α)
    let initDen := inliers.foldl (fun acc w => acc + w.durationMs) (0 : α)
    let center := if initDen > 0 then initNum / initDen else T.exp logMed
    -- The TS skips `bps <= 0` here (not `!(bps > 0)`), so NaN rates take part.
    let notIdle := steady.filter fun w => ¬ w.bps ≤ 0
    let reweight (center : α) : α :=
      let logCenter := T.log (JsNum.max 1e-9 center)
      let weighted := notIdle.map fun w =>
        let u := JsNum.abs (T.log w.bps - logCenter) / logScale
        let mWeight :=
          if u ≥ 3.8 then 0
          else if u > 2.2 then
            let t := (u - 2.2) / (3.8 - 2.2)
            let oneMinusT2 := 1 - t * t
            oneMinusT2 * oneMinusT2
          else 1
        (w.bps, w.durationMs * mWeight)
      let num := weighted.foldl (fun acc (bps, weight) => acc + bps * weight) 0
      let den := weighted.foldl (fun acc (_, weight) => acc + weight) 0
      if den > 0 then num / den else center
    reweight (reweight (reweight (reweight center)))

/-- The `minRate`/`maxRate` loops: keep the first value unless a later one is
strictly smaller (larger). -/
def minRate (first : α) (rest : List α) : α := rest.foldl (fun m r => if r < m then r else m) first
def maxRate (first : α) (rest : List α) : α := rest.foldl (fun m r => if r > m then r else m) first

/-- The leading zero-rate windows of `all` (`firstPositive`). -/
def leadingIdle (all : List (RateWindow α)) : Nat := (all.takeWhile (·.bps ≤ 0)).length

/-- Drop the leading idle windows only when the rest is mostly active. -/
def chooseWork (all : List (RateWindow α)) : List (RateWindow α) :=
  let firstPositive := leadingIdle all
  let tail := all.drop firstPositive
  let tailZeros := (tail.filter fun w => w.bps ≤ 0).length
  if firstPositive > 0 ∧ (JsNum.natCast tailZeros : α) / JsNum.natCast tail.length < 0.25 then tail else all

/-- The estimate from `work`, clamped to the range of every window's rate. -/
def clampedEstimate (T : Transcendental α) (all work : List (RateWindow α)) : α :=
  if work.length ≤ 2 then durationWeightedMean work else
  let work := if work.length ≥ 6 ∧ lag1Autocorrelation work < -0.22 then coalesceCoarseWindows work else work
  let estimate := logGatedLinearMean T (coalesceCoarseWindows (trimPrefixTransient T work))
  match all.map (·.bps) with
  | [] => 0
  | first :: rest => JsNum.max (minRate first rest) (JsNum.min (maxRate first rest) estimate)

/-- `estimateSteadyState(windows)` -/
def estimateSteadyState (T : Transcendental α) (windows : List (SpeedWindow α)) : α :=
  if windows.isEmpty then 0 else
  let all := windows.map fun w =>
    ({ durationMs := JsNum.max 1 (w.endedAtMs - w.startedAtMs), bps := w.averageBitsPerSecond } : RateWindow α)
  if all.length ≤ 2 then durationWeightedMean all
  else if leadingIdle all ≥ all.length then 0
  else clampedEstimate T all (chooseWork all)

end Comet
