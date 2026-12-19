import Comet.Model.Windows
import Comet.Proofs.SteadyState

/-!
# Windowing proofs
-/

namespace Comet
open RatFacts

/-- The `measured` loop takes the first `limit` non-warmup windows (any number type). -/
theorem selectMeasured_eq {W : Type} (isWarmup : W → Bool) (limit : Nat) :
    ∀ (ws acc : List W), acc.length ≤ limit →
      selectMeasured isWarmup limit acc ws = acc ++ (ws.filter (fun w => !isWarmup w)).take (limit - acc.length) := by
  intro ws
  induction ws with
  | nil => intro acc _; simp [selectMeasured]
  | cons w ws ih =>
    intro acc hacc
    unfold selectMeasured
    split
    · rename_i hlt
      by_cases hw : isWarmup w
      · simp only [hw, ite_true, List.filter_cons, Bool.not_true, Bool.false_eq_true, ite_false]
        exact ih acc hacc
      · simp only [hw, Bool.false_eq_true, ite_false, List.filter_cons, Bool.not_false, ite_true]
        rw [ih _ (by simp; omega)]
        obtain ⟨k, hk⟩ : ∃ k, limit - acc.length = k + 1 := ⟨limit - acc.length - 1, by omega⟩
        have hk' : limit - (acc ++ [w]).length = k := by simp; omega
        rw [hk, hk', List.take_succ_cons]
        simp
    · simp; omega

/-- `finalBitsPerSecond` given the windows it selected. -/
def finalFromMeasured {α : Type} [JsNum α] (T : Transcendental α) (measured : List (SpeedWindow α))
    (cfg : SamplingConfig α) : α :=
  match cfg.method with
  | .percentile => percentile (measured.map (·.averageBitsPerSecond)) cfg.percentile
  | .steadyState => estimateSteadyState T measured

/-- `finalBitsPerSecond` uses exactly the first `measuredWindowCount`
non-warmup windows, for every number type (so for doubles too). -/
theorem finalBitsPerSecond_eq {α : Type} [JsNum α] (T : Transcendental α) (ws : List (SpeedWindow α))
    (cfg : SamplingConfig α) :
    finalBitsPerSecond T ws cfg =
      finalFromMeasured T ((ws.filter (fun w => !w.warmup)).take cfg.measuredWindowCount) cfg := by
  unfold finalBitsPerSecond finalFromMeasured
  rw [selectMeasured_eq _ _ ws [] (Nat.zero_le _)]
  cases cfg.method <;> simp

theorem buildWindow_index_warmup {α : Type} [JsNum α] {samples : List (SpeedSample α)} {cfg : SamplingConfig α}
    {index start : Nat} {w : SpeedWindow α} (h : buildWindow samples cfg index start = some w) :
    w.index = index ∧ w.warmup = decide (index < cfg.warmupWindowCount) := by
  unfold buildWindow at h
  dsimp only at h
  split at h
  · simp at h
  · simp only [Option.some.injEq] at h
    subst h
    simp

/-- `buildWindows` numbers windows `0, 1, …` and flags exactly the first
`warmupWindowCount` as warmup (any number type). -/
theorem buildWindows_index_warmup {α : Type} [JsNum α] (samples : List (SpeedSample α)) (cfg : SamplingConfig α) :
    ∀ i w, (buildWindows samples cfg)[i]? = some w → w.index = i ∧ (w.warmup ↔ i < cfg.warmupWindowCount) := by
  unfold buildWindows
  dsimp only
  generalize (List.range _).map _ = starts
  suffices ∀ acc : List (SpeedWindow α), (∀ i w, acc[i]? = some w → w.index = i ∧ (w.warmup ↔ i < cfg.warmupWindowCount)) →
      ∀ i w, (starts.foldl (fun windows start =>
        match buildWindow samples cfg windows.length start with
        | some w => windows ++ [w]
        | none => windows) acc)[i]? = some w → w.index = i ∧ (w.warmup ↔ i < cfg.warmupWindowCount) from
    this [] (by simp)
  induction starts with
  | nil => intro acc h; exact h
  | cons start starts ih =>
    intro acc h
    apply ih
    dsimp only
    split
    · rename_i w hw
      have ⟨hidx, hwarm⟩ := buildWindow_index_warmup hw
      intro i v hv
      rw [List.getElem?_append] at hv
      split at hv
      · exact h i v hv
      · have hi : i = acc.length := by
          have := (List.getElem?_eq_some_iff.mp hv).1; simp at this; omega
        subst hi
        simp at hv
        subst hv
        simp [hidx, hwarm]
    · exact h

namespace Guarantees

/-- `finalBitsPerSecond` computes from exactly the first `measuredWindowCount` non-warmup windows. -/
def UsesFirstMeasuredWindows
    (f : Transcendental Rat → List (SpeedWindow Rat) → SamplingConfig Rat → Rat) : Prop :=
  ∀ T ws cfg, f T ws cfg = finalFromMeasured T ((ws.filter (fun w => !w.warmup)).take cfg.measuredWindowCount) cfg

theorem final_uses_first_measured_windows : UsesFirstMeasuredWindows finalBitsPerSecond :=
  fun T ws cfg => finalBitsPerSecond_eq T ws cfg

/-- Windows are numbered in order and the warmup windows are exactly the first `warmupWindowCount`. -/
def WarmupIsFirstWindows (build : List (SpeedSample Rat) → SamplingConfig Rat → List (SpeedWindow Rat)) : Prop :=
  ∀ samples cfg i w, (build samples cfg)[i]? = some w → w.index = i ∧ (w.warmup ↔ i < cfg.warmupWindowCount)

theorem warmup_is_first_windows : WarmupIsFirstWindows buildWindows :=
  fun samples cfg => buildWindows_index_warmup samples cfg

/-- Throughput is non-negative, and zero exactly when no bytes arrived (for positive durations). -/
def ThroughputSign (bps : Rat → Rat → Rat) : Prop :=
  ∀ bytes durationMs, 0 ≤ bytes → 0 < durationMs →
    0 ≤ bps bytes durationMs ∧ (bps bytes durationMs = 0 ↔ bytes = 0)

theorem throughput_sign : ThroughputSign bitsPerSecond := by
  intro bytes d hb hd
  unfold bitsPerSecond
  simp only [ofNat_eq]
  refine ⟨div_nonneg (by grind) hd, ?_⟩
  rw [div_eq_zero_iff hd]
  grind

/-- The final speed lies within the range of the measured windows' rates
(for steady-state, given non-negative rates, which `bitsPerSecond` guarantees). -/
def FinalInMeasuredRange
    (f : Transcendental Rat → List (SpeedWindow Rat) → SamplingConfig Rat → Rat) : Prop :=
  ∀ T ws cfg,
    let measured := (ws.filter (fun w => !w.warmup)).take cfg.measuredWindowCount
    measured ≠ [] → (∀ w ∈ measured, 0 ≤ w.averageBitsPerSecond) →
      WithinRange (measured.map (·.averageBitsPerSecond)) (f T ws cfg)

theorem final_in_measured_range : FinalInMeasuredRange finalBitsPerSecond := by
  intro T ws cfg measured hne hnn
  rw [finalBitsPerSecond_eq]
  unfold finalFromMeasured
  split
  · exact percentile_in_range _ _ (by simpa using hne)
  · exact steady_state_in_range T _ hne hnn

end Guarantees
end Comet
