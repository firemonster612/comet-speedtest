import Comet.Proofs.Latency

/-!
# Latency aggregation mutants
-/

namespace Comet.Mutants

/-- `aggregateLatency` with its loop step, sort and IQM swappable. -/
def aggregateWith (step : LatencyAcc Rat → LatencySample Rat → LatencyAcc Rat) (sort : List Rat → List Rat)
    (iqm : List Rat → Rat) (samples : List (LatencySample Rat)) : LatencyResult Rat :=
  let acc := samples.foldl step (⟨[], 0, 0, 0⟩ : LatencyAcc Rat)
  let count := acc.successful.length
  if count = 0 then ⟨none, none, none, none, none, none, none⟩ else
  let sorted := sort acc.successful
  { meanMs := some (acc.sum / JsNum.natCast count)
    medianMs := some (percentileFromSorted sorted 50)
    iqmMs := some (iqm sorted)
    minMs := sorted[0]?
    maxMs := sorted[count - 1]?
    p95Ms := some (percentileFromSorted sorted 95)
    jitterMs := if count ≥ 2 then some (acc.deltaSum / (JsNum.natCast count - 1)) else none }

example : aggregateWith latencyStep sortNumbers interquartileMeanFromSorted = aggregateLatency := rfl

/-- Misplaced line: `sum += ms` runs before the `ok` check, counting failed probes. -/
def stepSumsFailures (acc : LatencyAcc Rat) (sample : LatencySample Rat) : LatencyAcc Rat :=
  let acc := { acc with sum := acc.sum + sample.latencyMs }
  if !sample.ok then acc else
  { acc with successful := acc.successful ++ [sample.latencyMs],
             deltaSum := if acc.successful.length > 0 then acc.deltaSum + JsNum.abs (sample.latencyMs - acc.prev)
                         else acc.deltaSum,
             prev := sample.latencyMs }

/-- Missing `Math.abs` in the jitter delta. -/
def stepSignedDelta (acc : LatencyAcc Rat) (sample : LatencySample Rat) : LatencyAcc Rat :=
  if !sample.ok then acc else
  { successful := acc.successful ++ [sample.latencyMs], sum := acc.sum + sample.latencyMs,
    deltaSum := if acc.successful.length > 0 then acc.deltaSum + (sample.latencyMs - acc.prev) else acc.deltaSum,
    prev := sample.latencyMs }

/-- Flipped edge weight: `q - lo` instead of `1 - (q - lo)`. -/
def iqmFlippedEdge (sorted : List Rat) : Rat :=
  let n := sorted.length
  if n = 1 then (sorted[0]?).getD 0 else
  let q := JsNum.natCast n / 4
  let lo := JsNum.floor q
  let hi := JsNum.natCast n - 1 - lo
  let edgeWeight := q - lo
  let loN := (JsNum.toIndex lo).getD 0
  let hiN := (JsNum.toIndex hi).getD 0
  let edges := ((at? sorted lo).getD 0 + (at? sorted hi).getD 0) * edgeWeight
  let weightedSum := (List.range' (loN + 1) (hiN - (loN + 1))).foldl (fun acc i => acc + (sorted[i]?).getD 0) edges
  weightedSum / (JsNum.natCast n / 2)

def ok (ms : Rat) : LatencySample Rat := { latencyMs := ms, ok := true }
def failed (ms : Rat) : LatencySample Rat := { latencyMs := ms, ok := false }

end Comet.Mutants

namespace Comet.Guarantees
open Comet.Mutants

/-- Unsorted `[5, 1, 3]` would report min 5. -/
theorem latency_stats_ordered.catches_missing_sort :
    ¬ LatencyStatsOrdered (aggregateWith latencyStep id interquartileMeanFromSorted) := by
  intro h
  obtain ⟨mn, _, _, _, hmin, _, _, _, _, _, hall, _⟩ := h [ok 5, ok 1, ok 3] (by decide +kernel)
  have : (aggregateWith latencyStep id interquartileMeanFromSorted [ok 5, ok 1, ok 3]).minMs = some 5 := by
    decide +kernel
  rw [this, Option.some.injEq] at hmin
  have := (hall 1 (by decide +kernel)).1
  rw [← hmin] at this
  revert this; decide +kernel

/-- A failed 1000 ms probe would lift the mean of a single 10 ms success to 1010. -/
theorem latency_mean_in_range.catches_failed_samples_in_sum :
    ¬ LatencyMeanInRange (aggregateWith stepSumsFailures sortNumbers interquartileMeanFromSorted) := by
  intro h
  obtain ⟨m, hm, hr⟩ := h [ok 10, failed 1000] (by decide +kernel)
  have : (aggregateWith stepSumsFailures sortNumbers interquartileMeanFromSorted [ok 10, failed 1000]).meanMs =
      some 1010 := by decide +kernel
  rw [this, Option.some.injEq] at hm
  have := (hr 10 10 (by decide +kernel)).2
  rw [← hm] at this
  revert this; decide +kernel

/-- `[10, 10, 10]` would have an IQM of 16.7. -/
theorem latency_iqm_in_range.catches_flipped_edge_weight :
    ¬ LatencyIqmInRange (aggregateWith latencyStep sortNumbers iqmFlippedEdge) := by
  intro h
  obtain ⟨m, hm, hr⟩ := h [ok 10, ok 10, ok 10] (by decide +kernel)
  have : (aggregateWith latencyStep sortNumbers iqmFlippedEdge [ok 10, ok 10, ok 10]).iqmMs = some (50 / 3) := by
    decide +kernel
  rw [this, Option.some.injEq] at hm
  have := (hr 10 10 (by decide +kernel)).2
  rw [← hm] at this
  revert this; decide +kernel

/-- 10 ms then 5 ms would give jitter -5. -/
theorem latency_jitter.catches_missing_abs :
    ¬ LatencyJitter (aggregateWith stepSignedDelta sortNumbers interquartileMeanFromSorted) := by
  intro h
  have := (h [ok 10, ok 5]).2 (-5) (by decide +kernel)
  revert this; decide +kernel

end Comet.Guarantees
