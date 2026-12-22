import Comet.Model.Bufferbloat
import Comet.Proofs.Rat

/-!
# Bufferbloat grading proofs (over `Rat`)
-/

namespace Comet
open RatFacts

theorem gradeFor_eq (a : Rat) : gradeFor a =
    if a < 30 then .A else if a < 60 then .B else if a < 200 then .C else if a < 400 then .D else .F := by
  unfold gradeFor gradeBoundaries
  simp only [List.find?_cons, List.find?_nil, ofNat_eq]
  by_cases h1 : a < 30 <;> by_cases h2 : a < 60 <;> by_cases h3 : a < 200 <;> by_cases h4 : a < 400 <;> simp [*]

theorem gradeDirection_some {idle loaded : Option Rat} {d : BufferbloatDirection Rat}
    (h : gradeDirection idle loaded = some d) :
    0 ≤ d.addedLatencyMs ∧ d.grade = gradeFor d.addedLatencyMs := by
  cases idle <;> cases loaded <;> simp [gradeDirection] at h
  subst h
  refine ⟨?_, rfl⟩
  simp only [max_eq]
  split <;> grind

namespace Guarantees

/-- Added latency under load is never negative. -/
def AddedLatencyNonneg (grade : Option Rat → Option Rat → Option (BufferbloatDirection Rat)) : Prop :=
  ∀ idle loaded d, grade idle loaded = some d → 0 ≤ d.addedLatencyMs

theorem added_latency_nonneg : AddedLatencyNonneg gradeDirection :=
  fun _ _ _ h => (gradeDirection_some h).1

/-- More added latency never earns a better grade. -/
def GradeMonotone (grade : Rat → Grade) : Prop :=
  ∀ a b, a ≤ b → (grade a).rank ≤ (grade b).rank

theorem grade_monotone : GradeMonotone gradeFor := by
  intro a b hab
  rw [gradeFor_eq, gradeFor_eq]
  by_cases h1 : a < 30 <;> by_cases h2 : a < 60 <;> by_cases h3 : a < 200 <;> by_cases h4 : a < 400 <;>
    by_cases g1 : b < 30 <;> by_cases g2 : b < 60 <;> by_cases g3 : b < 200 <;> by_cases g4 : b < 400 <;>
    simp [*, Grade.rank] <;> grind

/-- The overall reading is the worse direction: it is missing only when both
directions are, and otherwise has at least each direction's added latency and grade. -/
def OverallIsWorstDirection (grade : Option Rat → Option Rat → Option Rat → BufferbloatResult Rat) : Prop :=
  ∀ idle down up,
    ((grade idle down up).grade = none ↔ (grade idle down up).download = none ∧ (grade idle down up).upload = none) ∧
    ∀ dir, ((grade idle down up).download = some dir ∨ (grade idle down up).upload = some dir) →
      ∃ added g, (grade idle down up).addedLatencyMs = some added ∧ (grade idle down up).grade = some g ∧
        dir.addedLatencyMs ≤ added ∧ dir.grade.rank ≤ g.rank

theorem overall_is_worst_direction : OverallIsWorstDirection gradeBufferbloat := by
  intro idle down up
  unfold gradeBufferbloat
  generalize hd : gradeDirection idle down = d
  generalize hu : gradeDirection idle up = u
  have rank_le : ∀ x y : BufferbloatDirection Rat, (gradeDirection idle down = some x ∨ gradeDirection idle up = some x) →
      (gradeDirection idle down = some y ∨ gradeDirection idle up = some y) →
      x.addedLatencyMs ≤ y.addedLatencyMs → x.grade.rank ≤ y.grade.rank := by
    intro x y hx hy hxy
    have gx : x.grade = gradeFor x.addedLatencyMs := by rcases hx with h | h <;> exact (gradeDirection_some h).2
    have gy : y.grade = gradeFor y.addedLatencyMs := by rcases hy with h | h <;> exact (gradeDirection_some h).2
    rw [gx, gy]; exact grade_monotone _ _ hxy
  cases d <;> cases u <;> simp only [worstDirection, Option.map_none, Option.map_some, reduceCtorEq,
      and_self, and_false, false_and, iff_false, true_and, Option.some.injEq, false_or, or_false]
  · intro dir h; simp at h
  · rename_i b
    intro dir h; subst h
    exact ⟨_, _, rfl, rfl, Rat.le_refl, Nat.le_refl _⟩
  · rename_i a
    intro dir h; subst h
    exact ⟨_, _, rfl, rfl, Rat.le_refl, Nat.le_refl _⟩
  · rename_i a b
    split
    · rename_i hge
      refine ⟨by simp, ?_⟩
      intro dir h
      rcases h with rfl | rfl
      · exact ⟨_, _, rfl, rfl, Rat.le_refl, Nat.le_refl _⟩
      · exact ⟨_, _, rfl, rfl, hge, rank_le _ _ (Or.inr hu) (Or.inl hd) hge⟩
    · rename_i hlt
      have hle : a.addedLatencyMs ≤ b.addedLatencyMs := Rat.le_of_lt (Rat.not_le.mp hlt)
      refine ⟨by simp, ?_⟩
      intro dir h
      rcases h with rfl | rfl
      · exact ⟨_, _, rfl, rfl, hle, rank_le _ _ (Or.inl hd) (Or.inr hu) hle⟩
      · exact ⟨_, _, rfl, rfl, Rat.le_refl, Nat.le_refl _⟩

end Guarantees
end Comet
