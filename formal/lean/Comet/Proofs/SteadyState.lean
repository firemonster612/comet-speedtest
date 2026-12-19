import Comet.Model.SteadyState
import Comet.Proofs.Percentile

/-!
# Steady-state proofs (over `Rat`, for every `Math.log`/`exp`/`sqrt`)
-/

namespace Comet
open RatFacts

theorem foldl_add_ge (lo : Rat) (ws : List (RateWindow Rat)) (hws : ∀ w ∈ ws, lo ≤ w.bps ∧ 0 < w.durationMs) :
    ∀ s t, lo * t ≤ s →
      lo * ws.foldl (fun acc w => acc + w.durationMs) t ≤ ws.foldl (fun acc w => acc + w.bps * w.durationMs) s := by
  induction ws with
  | nil => simp
  | cons w ws ih =>
    intro s t h
    have ⟨hb, hd⟩ := hws w (by simp)
    have := Rat.mul_le_mul_of_nonneg_left hb (Rat.le_of_lt hd)
    exact ih (fun w hw => hws w (by simp [hw])) _ _ (by grind)

theorem foldl_add_le (hi : Rat) (ws : List (RateWindow Rat)) (hws : ∀ w ∈ ws, w.bps ≤ hi ∧ 0 < w.durationMs) :
    ∀ s t, s ≤ hi * t →
      ws.foldl (fun acc w => acc + w.bps * w.durationMs) s ≤ hi * ws.foldl (fun acc w => acc + w.durationMs) t := by
  induction ws with
  | nil => simp
  | cons w ws ih =>
    intro s t h
    have ⟨hb, hd⟩ := hws w (by simp)
    have := Rat.mul_le_mul_of_nonneg_left hb (Rat.le_of_lt hd)
    exact ih (fun w hw => hws w (by simp [hw])) _ _ (by grind)

theorem foldl_duration_pos (ws : List (RateWindow Rat)) (hws : ∀ w ∈ ws, 0 < w.durationMs) :
    ∀ t, 0 ≤ t → (ws ≠ [] ∨ 0 < t) → 0 < ws.foldl (fun acc w => acc + w.durationMs) t := by
  induction ws with
  | nil => intro t _ h; simpa using h
  | cons w ws ih =>
    intro t ht _
    have := hws w (by simp)
    exact ih (fun w hw => hws w (by simp [hw])) _ (by grind) (Or.inr (by grind))

/-- A duration-weighted mean of windows with positive durations lies within their rates' range. -/
theorem durationWeightedMean_in_range (ws : List (RateWindow Rat)) (hne : ws ≠ [])
    (hd : ∀ w ∈ ws, 0 < w.durationMs) : WithinRange (ws.map (·.bps)) (durationWeightedMean ws) := by
  intro lo hi hb
  have hb' : ∀ w ∈ ws, lo ≤ w.bps ∧ w.bps ≤ hi := fun w hw => hb _ (List.mem_map_of_mem hw)
  have htot := foldl_duration_pos ws hd 0 Rat.le_refl (Or.inl hne)
  unfold durationWeightedMean
  simp only [htot, ite_true]
  have hlo := foldl_add_ge lo ws (fun w hw => ⟨(hb' w hw).1, hd w hw⟩) 0 0 (by grind)
  have hhi := foldl_add_le hi ws (fun w hw => ⟨(hb' w hw).2, hd w hw⟩) 0 0 (by grind)
  exact ⟨le_div_of_mul_le htot (by grind), div_le_of_le_mul htot (by grind)⟩

/-- `max(a, min(b, e))` with `a` and `b` in range is in range. -/
theorem clamp_in_range {xs : List Rat} {a b e : Rat} (ha : a ∈ xs) (hb : b ∈ xs) :
    WithinRange xs (JsNum.max a (JsNum.min b e)) := by
  intro lo hi hbd
  have := hbd a ha
  have := hbd b hb
  simp only [max_eq, min_eq]
  split <;> split <;> grind

/-- A fold whose step keeps either the accumulator or the next element ends on a member. -/
theorem foldl_choose_mem {S : List Rat} (f : Rat → Rat → Rat) (hf : ∀ m r, f m r = m ∨ f m r = r) :
    ∀ (rest : List Rat) m, m ∈ S → (∀ r ∈ rest, r ∈ S) → rest.foldl f m ∈ S := by
  intro rest
  induction rest with
  | nil => intro m hm _; exact hm
  | cons r rest ih =>
    intro m hm hr
    have hr' : ∀ x ∈ rest, x ∈ S := fun x hx => hr x (by simp [hx])
    rcases hf m r with h | h <;> (simp only [List.foldl_cons, h]; exact ih _ (by first | exact hm | exact hr r (by simp)) hr')

theorem minRate_mem (first : Rat) (rest : List Rat) : minRate first rest ∈ first :: rest :=
  foldl_choose_mem _ (fun m r => by by_cases h : r < m <;> simp [h]) rest first (by simp)
    (fun r hr => by simp [hr])

theorem maxRate_mem (first : Rat) (rest : List Rat) : maxRate first rest ∈ first :: rest :=
  foldl_choose_mem _ (fun m r => by by_cases h : r > m <;> simp [h]) rest first (by simp)
    (fun r hr => by simp [hr])


theorem leadingIdle_all {all : List (RateWindow Rat)} (h : leadingIdle all ≥ all.length) :
    ∀ w ∈ all, w.bps ≤ 0 := by
  unfold leadingIdle at h
  have heq : all.takeWhile (fun w => decide (w.bps ≤ 0)) = all :=
    (List.takeWhile_prefix _).eq_of_length (Nat.le_antisymm (List.takeWhile_prefix _).length_le h)
  intro w hw
  rw [← heq] at hw
  simpa using List.all_eq_true.mp List.all_takeWhile w hw

theorem chooseWork_sub (all : List (RateWindow Rat)) : ∀ w ∈ chooseWork all, w ∈ all := by
  unfold chooseWork; dsimp only; split
  · exact fun w hw => List.mem_of_mem_drop hw
  · exact fun w hw => hw

theorem chooseWork_ne {all : List (RateWindow Rat)} (h : leadingIdle all < all.length) (hne : all ≠ []) :
    chooseWork all ≠ [] := by
  unfold chooseWork; dsimp only; split
  · simp; omega
  · exact hne

theorem clampedEstimate_in_range (T : Transcendental Rat) (all work : List (RateWindow Rat))
    (hd : ∀ w ∈ all, 0 < w.durationMs) (hsub : ∀ w ∈ work, w ∈ all) (hne : work ≠ []) :
    WithinRange (all.map (·.bps)) (clampedEstimate T all work) := by
  unfold clampedEstimate
  split
  · exact (durationWeightedMean_in_range work hne fun w hw => hd w (hsub w hw)).mono fun x hx => by
      obtain ⟨v, hv, rfl⟩ := List.mem_map.mp hx
      exact List.mem_map_of_mem (hsub v hv)
  · dsimp only
    cases hm : all.map (·.bps) with
    | nil =>
      obtain ⟨w, hw⟩ := List.exists_mem_of_ne_nil work hne
      have := List.mem_map_of_mem (f := (·.bps)) (hsub w hw)
      simp_all
    | cons first rest => exact clamp_in_range (minRate_mem first rest) (maxRate_mem first rest)

namespace Guarantees

/-- Steady-state throughput of non-negative window rates lies within those rates' range. -/
def SteadyStateInRange (f : List (SpeedWindow Rat) → Rat) : Prop :=
  ∀ ws : List (SpeedWindow Rat), ws ≠ [] → (∀ w ∈ ws, 0 ≤ w.averageBitsPerSecond) →
    WithinRange (ws.map (·.averageBitsPerSecond)) (f ws)

theorem steady_state_in_range (T : Transcendental Rat) : SteadyStateInRange (estimateSteadyState T) := by
  intro ws hne hnn
  unfold estimateSteadyState
  have hne' : ws.isEmpty = false := by cases ws <;> simp_all
  simp only [hne', Bool.false_eq_true, ite_false]
  generalize hall : ws.map (fun w => ({ durationMs := JsNum.max 1 (w.endedAtMs - w.startedAtMs), bps := w.averageBitsPerSecond } : RateWindow Rat)) = all
  have hbps : all.map (·.bps) = ws.map (·.averageBitsPerSecond) := by rw [← hall]; simp
  have hd : ∀ w ∈ all, 0 < w.durationMs := by
    intro w hw
    rw [← hall] at hw
    obtain ⟨v, _, rfl⟩ := List.mem_map.mp hw
    simp only [max_eq]
    split <;> grind
  have hallne : all ≠ [] := by rw [← hall]; simpa using hne
  have hnn' : ∀ w ∈ all, 0 ≤ w.bps := by
    intro w hw
    have := List.mem_map_of_mem (f := (·.bps)) hw
    rw [hbps] at this
    obtain ⟨v, hv, he⟩ := List.mem_map.mp this
    rw [← he]; exact hnn v hv
  rw [← hbps]
  split
  · exact durationWeightedMean_in_range all hallne hd
  split
  · rename_i hidle
    have hz := leadingIdle_all hidle
    obtain ⟨w, hw⟩ := List.exists_mem_of_ne_nil all hallne
    intro lo hi hb
    have := hb _ (List.mem_map_of_mem (f := (·.bps)) hw)
    have := hz w hw
    have := hnn' w hw
    grind
  · rename_i hlen hfirst
    exact clampedEstimate_in_range T all _ hd (chooseWork_sub all) (chooseWork_ne (by omega) hallne)

end Guarantees

end Comet
