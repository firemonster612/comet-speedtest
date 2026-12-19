import Lean
import Comet

/-!
# Audit, run by `run.mjs` after `lake build`

Fails unless every `Comet.Guarantees.<name>` theorem
* states `∀ …, P model…`, where `P` is a property defined in `Comet.Guarantees`,
* depends only on Lean's standard axioms (no `sorry`, no `native_decide`), and
* has at least one `Comet.Guarantees.<name>.catches_<bug>` theorem stating
  exactly `¬ P broken…`: the same property `P` with different arguments (the
  deliberately broken copy of the model), itself checked the same way.
Every `catches_*` theorem must belong to a guarantee. Prints one line per guarantee.
-/

open Lean Elab Command Meta

/-- A guarantee's property and arguments: its type with leading `∀`s stripped
(without unfolding) must be `P args` for a definition `P` in `root`. -/
def propertyOf (root : Name) (type : Expr) : MetaM (Option (Name × Array Expr)) :=
  forallTelescope type fun _ body => do
    let body := body.consumeMData
    let .const p _ := body.getAppFn | return none
    let some (.defnInfo _) := (← getEnv).find? p | return none
    return if root.isPrefixOf p then some (p, body.getAppArgs) else none

/-- A mutant refutation's type must be exactly `¬ P args` (closed). -/
def refutedProperty (type : Expr) : Option (Name × Array Expr) :=
  match type.consumeMData with
  | .app (.const ``Not _) body =>
    match body.consumeMData.getAppFn with
    | .const p _ => some (p, body.consumeMData.getAppArgs)
    | _ => none
  | _ => none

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
    let gType := (env.find? g).get!.type
    match ← liftTermElabM (propertyOf root gType) with
    | none => problems := problems.push s!"statement is not a `{root}` property applied to the model"
    | some (prop, args) =>
      for m in mutants do
        match refutedProperty (env.find? m).get!.type with
        | some (prop', args') =>
          if prop' != prop then
            problems := problems.push s!"{m} refutes {prop'}, not {prop}"
          else if args' == args then
            problems := problems.push s!"{m} applies {prop} to the same arguments as the guarantee"
        | none => problems := problems.push s!"{m} is not of the form ¬ {prop} …"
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
  for m in theorems.filter isMutant do
    unless guarantees.contains m.getPrefix do
      failed := true
      report := report.push s!"  FAILED  {m}: mutant refutation without a guarantee"
  let summary := s!"{guarantees.size} guarantees, {(theorems.filter isMutant).size} mutants refuted"
  let text := "\n".intercalate (report.push summary).toList
  if failed || guarantees.isEmpty then logError text else logInfo text

#audit_guarantees
