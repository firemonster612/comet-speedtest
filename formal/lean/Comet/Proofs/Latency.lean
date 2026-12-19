import Comet.Model.Latency
import Comet.Proofs.Percentile

/-!
# Latency aggregation proofs (over `Rat`)
-/

namespace Comet
open RatFacts

/-- The latencies of the successful samples, in arrival order. -/
def okLatencies (samples : List (LatencySample Rat)) : List Rat :=
  (samples.filter (·.ok)).map (·.latencyMs)

theorem fold_successful (ss : List (LatencySample Rat)) :
    ∀ acc, (ss.foldl latencyStep acc).successful = acc.successful ++ okLatencies ss := by
  induction ss with
  | nil => simp [okLatencies]
  | cons s ss ih =>
    intro acc
    simp only [List.foldl_cons, ih]
    by_cases h : s.ok <;> simp [h, latencyStep, okLatencies]

theorem fold_sum (ss : List (LatencySample Rat)) :
    ∀ acc, (ss.foldl latencyStep acc).sum = (okLatencies ss).foldl (· + ·) acc.sum := by
  induction ss with
  | nil => simp [okLatencies]
  | cons s ss ih =>
    intro acc
    simp only [List.foldl_cons, ih]
    by_cases h : s.ok <;> simp [h, latencyStep, okLatencies]

theorem fold_deltaSum_nonneg (ss : List (LatencySample Rat)) :
    ∀ acc, 0 ≤ acc.deltaSum → 0 ≤ (ss.foldl latencyStep acc).deltaSum := by
  induction ss with
  | nil => simp
  | cons s ss ih =>
    intro acc h
    apply ih
    unfold latencyStep
    cases s.ok
    · simpa using h
    · simp only [Bool.not_true, Bool.false_eq_true, ite_false]
      split
      · simp only [abs_eq]; split <;> grind
      · exact h

/-- Sums of values in `[lo, hi]`. -/
theorem foldl_sum_bounds {lo hi : Rat} (l : List Rat) (h : ∀ x ∈ l, lo ≤ x ∧ x ≤ hi) :
    ∀ init, init + lo * l.length ≤ l.foldl (· + ·) init ∧ l.foldl (· + ·) init ≤ init + hi * l.length := by
  induction l with
  | nil =>
    intro init
    have : ((0 : Nat) : Rat) = 0 := rfl
    simp only [List.foldl_nil, List.length_nil]; grind
  | cons x l ih =>
    intro init
    have ⟨h1, h2⟩ := ih (fun y hy => h y (by simp [hy])) (init + x)
    have := h x (by simp)
    simp only [List.foldl_cons, List.length_cons, Rat.natCast_add]
    grind

theorem sorted_first_last {s : List Rat} (hs : s.Pairwise (· ≤ ·)) (hn : 0 < s.length) :
    ∀ x ∈ s, s[0]?.getD 0 ≤ x ∧ x ≤ s[s.length - 1]?.getD 0 := by
  intro x hx
  obtain ⟨i, hi, rfl⟩ := List.getElem_of_mem hx
  have h1 := sorted_getD_le hs (Nat.zero_le i) hi
  have h2 := sorted_getD_le hs (show i ≤ s.length - 1 by omega) (by omega)
  rw [List.getElem?_eq_getElem hi] at h1 h2
  exact ⟨h1, h2⟩

/-- The interquartile mean lies within the data's range. -/
theorem iqm_in_range (s : List Rat) (hn : 0 < s.length) : WithinRange s (interquartileMeanFromSorted s) := by
  unfold interquartileMeanFromSorted
  dsimp only
  split
  · exact WithinRange.of_mem (getD_mem hn)
  rename_i hn1
  have hn2 : 2 ≤ s.length := by omega
  simp only [floor_eq, natCast_eq, ofNat_eq]
  generalize hq : (s.length : Rat) / 4 = q
  have hq0 : 0 ≤ q := by rw [← hq]; exact div_nonneg (by exact_mod_cast Nat.zero_le _) (by decide +kernel)
  have hk0 := floor_nonneg hq0
  have hkle := floor_le q
  have hklt := lt_floor_add_one q
  generalize hk : q.floor = k at *
  -- 4k ≤ n < 4k + 4, as integers
  have hq4 : q * 4 = (s.length : Rat) := by rw [← hq]; exact Rat.div_mul_cancel (by decide +kernel)
  have h4k : 4 * k ≤ (s.length : Int) := by
    have : ((4 * k : Int) : Rat) ≤ ((s.length : Int) : Rat) := by
      have := Rat.mul_le_mul_of_nonneg_left hkle (show (0 : Rat) ≤ 4 by decide +kernel)
      rw [Rat.intCast_mul, Rat.intCast_natCast]
      have h4 : ((4 : Int) : Rat) = 4 := rfl
      grind
    exact Rat.intCast_le_intCast.mp this
  have hhi : (s.length : Rat) - 1 - (k : Rat) = ((s.length - 1 - k : Int) : Rat) := by
    rw [Rat.intCast_sub, Rat.intCast_sub, Rat.intCast_natCast, Rat.intCast_one]
  rw [hhi, toIndex_intCast hk0, toIndex_intCast (by omega), at?_intCast s hk0, at?_intCast s (by omega)]
  simp only [Option.getD_some]
  generalize ha : k.toNat = a
  generalize hb : (s.length - 1 - k : Int).toNat = b
  have hab : a + 1 ≤ b := by omega
  have hbn : b < s.length := by omega
  have hakR : (a : Rat) = (k : Rat) := by rw [← ha]; exact natCast_toNat hk0
  have hcnt : ((b - (a + 1) : Nat) : Rat) = (s.length : Rat) - 2 - 2 * (k : Rat) := by
    have hbR : (b : Rat) = (s.length : Rat) - 1 - (k : Rat) := by
      rw [← hb, natCast_toNat (by omega), Rat.intCast_sub, Rat.intCast_sub, Rat.intCast_natCast, Rat.intCast_one]
    have : ((b - (a + 1) : Nat) : Rat) + (a : Rat) + 1 = (b : Rat) := by
      have : (b - (a + 1)) + a + 1 = b := by omega
      have := congrArg (fun m : Nat => (m : Rat)) this
      simpa [Rat.natCast_add] using this
    grind
  have hidx : ∀ i ∈ List.range' (a + 1) (b - (a + 1)), i < s.length := by
    intro i hi; simp [List.mem_range'] at hi; omega
  intro lo hi hbd
  have hel : ∀ i, i < s.length → lo ≤ s[i]?.getD 0 ∧ s[i]?.getD 0 ≤ hi := fun i h => hbd _ (getD_mem h)
  have ⟨hA1, hA2⟩ := hel a (by omega)
  have ⟨hB1, hB2⟩ := hel b hbn
  have he0 : 0 ≤ 1 - (q - (k : Rat)) := by grind
  have hm1 := Rat.mul_le_mul_of_nonneg_left (show lo + lo ≤ s[a]?.getD 0 + s[b]?.getD 0 by grind) he0
  have hm2 := Rat.mul_le_mul_of_nonneg_left (show s[a]?.getD 0 + s[b]?.getD 0 ≤ hi + hi by grind) he0
  have hsum := fun init => foldl_sum_bounds (lo := lo) (hi := hi)
    ((List.range' (a + 1) (b - (a + 1))).map (s[·]?.getD 0))
    (fun x hx => by obtain ⟨i, hi', rfl⟩ := List.mem_map.mp hx; exact hel i (hidx i hi')) init
  simp only [List.foldl_map, List.length_map, List.length_range'] at hsum
  have ⟨hs1, hs2⟩ := hsum ((s[a]?.getD 0 + s[b]?.getD 0) * (1 - (q - (k : Rat))))
  rw [hcnt] at hs1 hs2
  have hhalf : (0 : Rat) < (s.length : Rat) / 2 :=
    div_pos (by have : (2 : Rat) ≤ (s.length : Rat) := by exact_mod_cast hn2
                grind) (by decide +kernel)
  have hq' : q = (s.length : Rat) / 4 := hq.symm
  have hl2 : (s.length : Rat) / 2 * 2 = (s.length : Rat) := Rat.div_mul_cancel (by decide +kernel)
  have key : ∀ c : Rat, (1 - (q - (k : Rat))) * (c + c) + c * ((s.length : Rat) - 2 - 2 * (k : Rat)) =
      c * ((s.length : Rat) / 2) := fun c => by rw [hq']; grind
  have klo := key lo
  have khi := key hi
  clear hel hidx hsum hcnt hhi hab hbn hakR hb ha hbd
  refine ⟨le_div_of_mul_le hhalf ?_, div_le_of_le_mul hhalf ?_⟩ <;> grind

theorem aggregate_unfold (samples : List (LatencySample Rat)) (h : okLatencies samples ≠ []) :
    let ok := okLatencies samples
    let sorted := sortNumbers ok
    aggregateLatency samples =
      { meanMs := some ((samples.foldl latencyStep ⟨[], 0, 0, 0⟩).sum / (ok.length : Rat))
        medianMs := some (percentileFromSorted sorted 50)
        iqmMs := some (interquartileMeanFromSorted sorted)
        minMs := sorted[0]?
        maxMs := sorted[ok.length - 1]?
        p95Ms := some (percentileFromSorted sorted 95)
        jitterMs := if ok.length ≥ 2 then
          some ((samples.foldl latencyStep ⟨[], 0, 0, 0⟩).deltaSum / ((ok.length : Rat) - 1)) else none } := by
  have hs := fold_successful samples ⟨[], 0, 0, 0⟩
  simp only [List.nil_append] at hs
  unfold aggregateLatency
  simp only [hs, natCast_eq]
  have : (okLatencies samples).length ≠ 0 := by simpa using h
  simp [this]

namespace Guarantees

/-- min ≤ median ≤ p95 ≤ max, where min and max are the true extremes of the successful samples. -/
def LatencyStatsOrdered (agg : List (LatencySample Rat) → LatencyResult Rat) : Prop :=
  ∀ samples, okLatencies samples ≠ [] → ∃ mn med p95 mx,
    (agg samples).minMs = some mn ∧ (agg samples).medianMs = some med ∧
    (agg samples).p95Ms = some p95 ∧ (agg samples).maxMs = some mx ∧
    mn ∈ okLatencies samples ∧ mx ∈ okLatencies samples ∧
    (∀ x ∈ okLatencies samples, mn ≤ x ∧ x ≤ mx) ∧ mn ≤ med ∧ med ≤ p95 ∧ p95 ≤ mx

/-- The mean latency lies within the successful samples' range. -/
def LatencyMeanInRange (agg : List (LatencySample Rat) → LatencyResult Rat) : Prop :=
  ∀ samples, okLatencies samples ≠ [] → ∃ m, (agg samples).meanMs = some m ∧ WithinRange (okLatencies samples) m

/-- The interquartile mean lies within the successful samples' range. -/
def LatencyIqmInRange (agg : List (LatencySample Rat) → LatencyResult Rat) : Prop :=
  ∀ samples, okLatencies samples ≠ [] → ∃ m, (agg samples).iqmMs = some m ∧ WithinRange (okLatencies samples) m

/-- Jitter is reported once there are two successful samples, and is never negative. -/
def LatencyJitter (agg : List (LatencySample Rat) → LatencyResult Rat) : Prop :=
  ∀ samples, ((agg samples).jitterMs = none ↔ (okLatencies samples).length < 2) ∧
    ∀ j, (agg samples).jitterMs = some j → 0 ≤ j

theorem latency_stats_ordered : LatencyStatsOrdered aggregateLatency := by
  intro samples hne
  rw [aggregate_unfold samples hne]
  generalize hok : okLatencies samples = ok at *
  have hn : 0 < ok.length := List.length_pos_iff.mpr hne
  have hs := sortNumbers_sorted ok
  have hlen := length_sortNumbers ok
  generalize hsorted : sortNumbers ok = s at *
  have hsn : 0 < s.length := by omega
  have hb := sorted_first_last hs hsn
  have h0 : s[0]? = some (s[0]?.getD 0) := by rw [List.getElem?_eq_getElem hsn]; rfl
  have hl : s[ok.length - 1]? = some (s[s.length - 1]?.getD 0) := by
    rw [hlen, List.getElem?_eq_getElem (by omega)]; rfl
  have hmem : ∀ x, x ∈ s ↔ x ∈ ok := fun x => by rw [← hsorted]; exact mem_sortNumbers
  unfold percentileFromSorted
  simp only [show s.length ≠ 0 by omega, ite_false]
  have ⟨r50a, r50b⟩ := percentileRank_bounds s.length 50 hsn
  have ⟨r95a, r95b⟩ := percentileRank_bounds s.length 95 hsn
  have hmed := interpolateAt_in_range s _ r50a r50b
  have hp95 := interpolateAt_in_range s _ r95a r95b
  refine ⟨_, _, _, _, h0, rfl, rfl, hl, (hmem _).mp (getD_mem hsn), (hmem _).mp (getD_mem (by omega)),
    fun x hx => hb x ((hmem x).mpr hx), (hmed _ _ hb).1,
    interpolateAt_mono hs r50a (percentileRank_mono hsn (by decide +kernel)) r95b, (hp95 _ _ hb).2⟩

theorem latency_mean_in_range : LatencyMeanInRange aggregateLatency := by
  intro samples hne
  rw [aggregate_unfold samples hne]
  refine ⟨_, rfl, ?_⟩
  rw [fold_sum]
  intro lo hi hb
  have hn : (0 : Rat) < ((okLatencies samples).length : Rat) := by
    have := List.length_pos_iff.mpr hne; exact_mod_cast this
  have ⟨h1, h2⟩ := foldl_sum_bounds (okLatencies samples) hb (0 : Rat)
  exact ⟨le_div_of_mul_le hn (by grind), div_le_of_le_mul hn (by grind)⟩

theorem latency_iqm_in_range : LatencyIqmInRange aggregateLatency := by
  intro samples hne
  rw [aggregate_unfold samples hne]
  refine ⟨_, rfl, ?_⟩
  have hn : 0 < (okLatencies samples).length := List.length_pos_iff.mpr hne
  exact (iqm_in_range _ (by rw [length_sortNumbers]; exact hn)).mono fun x hx => mem_sortNumbers.mp hx

theorem latency_jitter : LatencyJitter aggregateLatency := by
  intro samples
  by_cases hne : okLatencies samples = []
  · have hs := fold_successful samples ⟨[], 0, 0, 0⟩
    simp only [List.nil_append, hne] at hs
    simp [aggregateLatency, hs, hne]
  rw [aggregate_unfold samples hne]
  have hd := fold_deltaSum_nonneg samples ⟨[], 0, 0, 0⟩ Rat.le_refl
  dsimp only
  split
  · rename_i h2
    refine ⟨by simp; omega, fun j hj => ?_⟩
    simp only [Option.some.injEq] at hj
    rw [← hj]
    have h2' : (2 : Rat) ≤ ((okLatencies samples).length : Rat) := by exact_mod_cast h2
    have hpos : (0 : Rat) < ((okLatencies samples).length : Rat) - 1 := by grind
    exact div_nonneg hd hpos
  · exact ⟨by simp; omega, by simp⟩

end Guarantees
end Comet
