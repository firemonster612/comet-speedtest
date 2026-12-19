import Comet.Num

/-!
# Model of `packages/core/src/results/bufferbloat.ts`
-/

namespace Comet
variable {α : Type} [JsNum α]

inductive Grade
  | A | B | C | D | F
  deriving DecidableEq, Repr

/-- Worse grades rank higher. -/
def Grade.rank : Grade → Nat
  | .A => 0 | .B => 1 | .C => 2 | .D => 3 | .F => 4

/-- `GRADE_BOUNDARIES` -/
def gradeBoundaries : List (Grade × α) := [(.A, 30), (.B, 60), (.C, 100), (.D, 200)]

structure BufferbloatDirection (α : Type) where
  loadedLatencyMs : α
  addedLatencyMs : α
  grade : Grade

structure BufferbloatResult (α : Type) where
  idleLatencyMs : Option α
  loadedLatencyMs : Option α
  addedLatencyMs : Option α
  grade : Option Grade
  download : Option (BufferbloatDirection α)
  upload : Option (BufferbloatDirection α)

/-- The `find(...)?.grade ?? "F"` lookup. -/
def gradeFor (addedLatencyMs : α) : Grade :=
  ((gradeBoundaries.find? fun b => decide (addedLatencyMs < b.2)).map (·.1)).getD .F

def gradeDirection (idle loaded : Option α) : Option (BufferbloatDirection α) := do
  let idle ← idle
  let loaded ← loaded
  let addedLatencyMs := JsNum.max 0 (loaded - idle)
  pure { loadedLatencyMs := loaded, addedLatencyMs, grade := gradeFor addedLatencyMs }

def worstDirection : Option (BufferbloatDirection α) → Option (BufferbloatDirection α) →
    Option (BufferbloatDirection α)
  | none, b => b
  | a, none => a
  | some a, some b => if a.addedLatencyMs ≥ b.addedLatencyMs then some a else some b

/-- `gradeBufferbloat` over the three latency medians (`null` → `none`). -/
def gradeBufferbloat (idle underDownload underUpload : Option α) : BufferbloatResult α :=
  let download := gradeDirection idle underDownload
  let upload := gradeDirection idle underUpload
  let worst := worstDirection download upload
  { idleLatencyMs := idle
    loadedLatencyMs := worst.map (·.loadedLatencyMs)
    addedLatencyMs := worst.map (·.addedLatencyMs)
    grade := worst.map (·.grade)
    download, upload }

end Comet
