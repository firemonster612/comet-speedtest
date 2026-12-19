import Lean
import Comet

/-!
# Audit, run by `run.mjs` after `lake build`

Fails unless every `Comet.Guarantees.<name>` theorem
* depends only on Lean's standard axioms (no `sorry`, no `native_decide`), and
* has at least one `Comet.Guarantees.<name>.catches_<bug>` theorem refuting the
  same guarantee for a deliberately broken copy of the modeled function,
  itself checked the same way.
Prints one line per guarantee.
-/

open Lean Elab Command

elab "#audit_guarantees" : command => do
  let env ← getEnv
  let root := `Comet.Guarantees
  let theorems := env.constants.fold (init := #[]) fun acc name info =>
    if info matches .thmInfo _ && !name.isInternal && root.isPrefixOf name then acc.push name else acc
  let isMutant (n : Name) := match n with
    | .str _ last => last.startsWith "catches_"
    | _ => false
  let guarantees := (theorems.filter (·.getPrefix == root)).qsort (·.toString < ·.toString)
  let allowed := #[``propext, ``Classical.choice, ``Quot.sound]
  let mut failed := false
  let mut report := #[]
  for g in guarantees do
    let mutants := (theorems.filter fun n => n.getPrefix == g && isMutant n).qsort (·.toString < ·.toString)
    let mut problems := #[]
    if mutants.isEmpty then problems := problems.push "no mutant refutation"
    for n in #[g] ++ mutants do
      for ax in ← collectAxioms n do
        unless allowed.contains ax do problems := problems.push s!"{n} uses axiom {ax}"
    let short := g.replacePrefix root .anonymous
    let caught := ", ".intercalate (mutants.map (·.getString!)).toList
    if problems.isEmpty then
      report := report.push s!"  proved  {short}  (mutants refuted: {caught})"
    else
      failed := true
      report := report.push s!"  FAILED  {short}: {"; ".intercalate problems.toList}"
  let summary := s!"{guarantees.size} guarantees, {(theorems.filter isMutant).size} mutants refuted"
  let text := "\n".intercalate (report.push summary).toList
  if failed || guarantees.isEmpty then logError text else logInfo text

#audit_guarantees
