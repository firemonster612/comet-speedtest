import Comet.Proofs.Percentile

/-!
# Percentile mutants

Each mutant is `percentile` with one deliberate bug, and each `catches_*`
theorem is a kernel-checked counterexample: the guarantee is false for the
mutant, so the guarantee is strong enough to catch that bug.
-/

namespace Comet.Mutants

/-- Off-by-one: rank scaled by `length` instead of `length - 1`. -/
def percentileRankUsesLength (xs : List Rat) (p : Rat) : Rat :=
  if xs.length = 0 then 0
  else interpolateAt (sortNumbers xs) (JsNum.min 100 (JsNum.max 0 p) / 100 * JsNum.natCast xs.length)

/-- Wrong weight: interpolate by `upper - rank` instead of `rank - lower`. -/
def percentileFlippedWeight (xs : List Rat) (p : Rat) : Rat :=
  if xs.length = 0 then 0 else
  let sorted := sortNumbers xs
  let rank := percentileRank sorted.length p
  let lower := JsNum.floor rank
  let upper := JsNum.ceil rank
  let lowerValue := (at? sorted lower).getD 0
  let upperValue := (at? sorted upper).getD lowerValue
  if JsNum.eqv lower upper then lowerValue else lowerValue + (upperValue - lowerValue) * (upper - rank)

/-- Missing step: interpolate over the unsorted input. -/
def percentileUnsorted (xs : List Rat) (p : Rat) : Rat :=
  if xs.length = 0 then 0 else percentileFromSorted xs p

end Comet.Mutants

namespace Comet.Guarantees
open Comet.Mutants

/-- `percentile [5] 100` would read past the end and return `0`. -/
theorem percentile_in_range.catches_rank_uses_length : ¬ PercentileInRange percentileRankUsesLength := by
  intro h
  have := h [5] 100 (by decide) 5 5 (by decide)
  revert this; decide +kernel

/-- `[0, 10]`: p10 would give 9 but p50 gives 5. -/
theorem percentile_monotone_in_p.catches_flipped_weight : ¬ PercentileMonotoneInP percentileFlippedWeight := by
  intro h
  have := h [0, 10] 10 50 (by decide +kernel)
  revert this; decide +kernel

/-- `[10, 0]` p50 is 5 unsorted, but `[10, 0, 20]` p50 is 0. -/
theorem percentile_append_max_no_lower.catches_missing_sort :
    ¬ PercentileAppendMaxNoLower percentileUnsorted := by
  intro h
  have := h [10, 0] 20 50 (by decide) (by decide +kernel)
  revert this; decide +kernel

end Comet.Guarantees
