import Comet.Model.Percentile

/-!
# Model of `aggregateLatency` in `packages/core/src/latency/latencyProbe.ts`
-/

namespace Comet
variable {α : Type} [JsNum α]

structure LatencySample (α : Type) where
  latencyMs : α
  ok : Bool

/-- `LatencyResult` without the echoed `samples`; `none` is `null`. -/
structure LatencyResult (α : Type) where
  meanMs : Option α
  medianMs : Option α
  iqmMs : Option α
  minMs : Option α
  maxMs : Option α
  p95Ms : Option α
  jitterMs : Option α

/-- The accumulator of the TS loop: `successful`, `sum`, `deltaSum`, `prev`. -/
structure LatencyAcc (α : Type) where
  successful : List α
  sum : α
  deltaSum : α
  prev : α

def latencyStep (acc : LatencyAcc α) (sample : LatencySample α) : LatencyAcc α :=
  if !sample.ok then acc else
  let ms := sample.latencyMs
  { successful := acc.successful ++ [ms]
    sum := acc.sum + ms
    deltaSum := if acc.successful.length > 0 then acc.deltaSum + JsNum.abs (ms - acc.prev) else acc.deltaSum
    prev := ms }

/-- `interquartileMeanFromSorted(sorted)` for a non-empty `sorted`. -/
def interquartileMeanFromSorted (sorted : List α) : α :=
  let n := sorted.length
  if n = 1 then (sorted[0]?).getD 0 else
  let q := JsNum.natCast n / 4
  let lo := JsNum.floor q
  let hi := JsNum.natCast n - 1 - lo
  let edgeWeight := 1 - (q - lo)
  let loN := (JsNum.toIndex lo).getD 0
  let hiN := (JsNum.toIndex hi).getD 0
  let edges := ((at? sorted lo).getD 0 + (at? sorted hi).getD 0) * edgeWeight
  let weightedSum := (List.range' (loN + 1) (hiN - (loN + 1))).foldl (fun acc i => acc + (sorted[i]?).getD 0) edges
  weightedSum / (JsNum.natCast n / 2)

/-- `aggregateLatency(samples)` -/
def aggregateLatency (samples : List (LatencySample α)) : LatencyResult α :=
  let acc := samples.foldl latencyStep (⟨[], 0, 0, 0⟩ : LatencyAcc α)
  let count := acc.successful.length
  if count = 0 then ⟨none, none, none, none, none, none, none⟩ else
  let sorted := sortNumbers acc.successful
  { meanMs := some (acc.sum / JsNum.natCast count)
    medianMs := some (percentileFromSorted sorted 50)
    iqmMs := some (interquartileMeanFromSorted sorted)
    minMs := sorted[0]?
    maxMs := sorted[count - 1]?
    p95Ms := some (percentileFromSorted sorted 95)
    jitterMs := if count ≥ 2 then some (acc.deltaSum / (JsNum.natCast count - 1)) else none }

end Comet
