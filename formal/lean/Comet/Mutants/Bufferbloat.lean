import Comet.Proofs.Bufferbloat

/-!
# Bufferbloat grading mutants
-/

namespace Comet.Mutants

/-- Missing clamp: added latency is `loaded - idle`, which can go negative. -/
def gradeDirectionNoClamp (idle loaded : Option Rat) : Option (BufferbloatDirection Rat) := do
  let idle ← idle
  let loaded ← loaded
  pure { loadedLatencyMs := loaded, addedLatencyMs := loaded - idle, grade := gradeFor (loaded - idle) }

/-- Wrong comparison: `find(b => added > b.underMs)`. -/
def gradeForFlipped (addedLatencyMs : Rat) : Grade :=
  ((gradeBoundaries.find? fun b => decide (b.2 < addedLatencyMs)).map (·.1)).getD .F

/-- Wrong comparison: `worstDirection` keeps the direction with less added latency. -/
def gradeBufferbloatBestDirection (idle underDownload underUpload : Option Rat) : BufferbloatResult Rat :=
  let download := gradeDirection idle underDownload
  let upload := gradeDirection idle underUpload
  let worst := match download, upload with
    | none, b => b
    | a, none => a
    | some a, some b => if a.addedLatencyMs ≤ b.addedLatencyMs then some a else some b
  { idleLatencyMs := idle, loadedLatencyMs := worst.map (·.loadedLatencyMs),
    addedLatencyMs := worst.map (·.addedLatencyMs), grade := worst.map (·.grade), download, upload }

end Comet.Mutants

namespace Comet.Guarantees
open Comet.Mutants

/-- Idle 50 ms, loaded 40 ms would add -10 ms. -/
theorem added_latency_nonneg.catches_missing_clamp : ¬ AddedLatencyNonneg gradeDirectionNoClamp := by
  intro h
  have := h (some 50) (some 40) _ rfl
  revert this; decide +kernel

/-- 10 ms added would grade F while 50 ms grades A. -/
theorem grade_monotone.catches_flipped_comparison : ¬ GradeMonotone gradeForFlipped := by
  intro h
  have := h 10 50 (by decide +kernel)
  revert this; decide +kernel

/-- Download adds 100 ms, upload 10 ms: the mutant reports 10 ms. -/
theorem overall_is_worst_direction.catches_best_direction_picked :
    ¬ OverallIsWorstDirection gradeBufferbloatBestDirection := by
  intro h
  obtain ⟨added, _, ha, _, hle, _⟩ := (h (some 0) (some 100) (some 10)).2 _ (Or.inl rfl)
  have : (gradeBufferbloatBestDirection (some 0) (some 100) (some 10)).addedLatencyMs = some 10 := by
    decide +kernel
  rw [this, Option.some.injEq] at ha
  rw [← ha] at hle
  revert hle; decide +kernel

end Comet.Guarantees
