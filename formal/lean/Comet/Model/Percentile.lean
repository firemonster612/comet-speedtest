import Comet.Num

/-!
# Model of `packages/core/src/sampling/percentile.ts`
-/

namespace Comet
variable {α : Type} [JsNum α]

/-- One pass of the TypeScript insertion sort's inner loop. The sorted prefix is
kept reversed (largest first), so walking this list is walking `j` downward
from `i - 1`: shift while `values[j] > key`, then place `key`. -/
def insertDesc (key : α) : List α → List α
  | [] => [key]
  | y :: ys => if y > key then y :: insertDesc key ys else key :: y :: ys

/-- `sortNumbersInPlace`. The TS insertion-sorts up to 64 values and calls the
engine's stable `Array.prototype.sort((a, b) => a - b)` above that. Both are
stable sorts by `<`, so they agree on every NaN-free input (the differential
test keeps NaN out of inputs longer than 64). -/
def sortNumbers (xs : List α) : List α :=
  (xs.foldl (fun acc x => insertDesc x acc) []).reverse

/-- `rank` in `percentileFromSorted`: `(clamp(p, 0, 100) / 100) * (length - 1)`. -/
def percentileRank (len : Nat) (p : α) : α :=
  JsNum.min 100 (JsNum.max 0 p) / 100 * (JsNum.natCast len - 1)

/-- The interpolation step of `percentileFromSorted` at a given rank. -/
def interpolateAt (sorted : List α) (rank : α) : α :=
  let lower := JsNum.floor rank
  let upper := JsNum.ceil rank
  let lowerValue := (at? sorted lower).getD 0
  let upperValue := (at? sorted upper).getD lowerValue
  if JsNum.eqv lower upper then lowerValue
  else lowerValue + (upperValue - lowerValue) * (rank - lower)

/-- `percentileFromSorted(sorted, p)` -/
def percentileFromSorted (sorted : List α) (p : α) : α :=
  if sorted.length = 0 then 0 else interpolateAt sorted (percentileRank sorted.length p)

/-- `percentile(values, p)` -/
def percentile (xs : List α) (p : α) : α :=
  if xs.length = 0 then 0 else percentileFromSorted (sortNumbers xs) p

end Comet
