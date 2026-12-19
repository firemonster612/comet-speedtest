import Comet.Fdlibm

/-!
# The number model

Every Comet function is modeled once, generically over `JsNum α`, so the same
definition is both proved and executed:

* `JsNum Rat` is the proof model: exact rational arithmetic, total order.
* `JsNum Float` is the execution model: IEEE-754 doubles with JavaScript
  semantics for `Math.max`/`Math.min` (NaN propagation, `+0 > -0`), `===`,
  `Math.floor`/`Math.ceil` and array indexing. The differential test runs this
  instance against the real TypeScript.

`JsNum` only carries the operations the TypeScript uses. Arithmetic, order and
literals come from the usual Lean classes so that `grind` sees plain `Rat`
arithmetic in proofs.
-/

namespace Comet

class JsNum (α : Type) extends Add α, Sub α, Mul α, Div α, Neg α, LT α, LE α,
    OfScientific α where
  natCast : Nat → α
  decLt : DecidableRel (fun a b : α => a < b)
  decLe : DecidableRel (fun a b : α => a ≤ b)
  /-- `Math.max(a, b)` -/
  max : α → α → α
  /-- `Math.min(a, b)` -/
  min : α → α → α
  /-- `Math.abs(a)` -/
  abs : α → α
  /-- `Math.floor(a)` -/
  floor : α → α
  /-- `Math.ceil(a)` -/
  ceil : α → α
  /-- The array slot `arr[x]` reads: `some i` iff `x` is a non-negative integer `i`. -/
  toIndex : α → Option Nat
  /-- `a === b` -/
  eqv : α → α → Bool

instance instOfNatJs {α : Type} [JsNum α] (n : Nat) : OfNat α n := ⟨JsNum.natCast n⟩
instance {α : Type} [JsNum α] : DecidableRel (fun a b : α => a < b) := JsNum.decLt
instance {α : Type} [JsNum α] : DecidableRel (fun a b : α => a ≤ b) := JsNum.decLe

/-- `Math.log`, `Math.exp`, `Math.sqrt`. Passed explicitly so proofs can hold
for every implementation of them (they have no exact rational model). -/
structure Transcendental (α : Type) where
  log : α → α
  exp : α → α
  sqrt : α → α

/-- `xs[i] ?? fallback` for a JavaScript-number index `i`. -/
def at? {α : Type} [JsNum α] (xs : List α) (i : α) : Option α :=
  (JsNum.toIndex i).bind (xs[·]?)

/-! ## Proof model: exact rationals -/

instance : JsNum Rat where
  natCast n := (n : Rat)
  decLt := inferInstance
  decLe := inferInstance
  max a b := if a ≤ b then b else a
  min a b := if a ≤ b then a else b
  abs a := if a < 0 then -a else a
  floor a := (a.floor : Rat)
  ceil a := if (a.floor : Rat) = a then (a.floor : Rat) else (a.floor : Rat) + 1
  toIndex a := if (a.floor : Rat) = a ∧ 0 ≤ a then some a.floor.toNat else none
  eqv a b := decide (a = b)

/-! ## Execution model: IEEE doubles with JavaScript semantics -/

namespace JsFloat

def nan : Float := 0.0 / 0.0

def isNegZero (x : Float) : Bool := x == 0 && x.toBits != (0 : Float).toBits

/-- `Math.max(a, b)`: NaN if either is NaN, and `+0` beats `-0`. -/
def max (a b : Float) : Float :=
  if a.isNaN || b.isNaN then nan
  else if a > b then a
  else if b > a then b
  else if isNegZero a then b else a

/-- `Math.min(a, b)`: NaN if either is NaN, and `-0` beats `+0`. -/
def min (a b : Float) : Float :=
  if a.isNaN || b.isNaN then nan
  else if a < b then a
  else if b < a then b
  else if isNegZero a then a else b

def toIndex (x : Float) : Option Nat :=
  if x.isNaN || x.isInf || x < 0 || x.floor != x || x ≥ 9007199254740992 then none
  else some x.toUInt64.toNat

end JsFloat

instance : JsNum Float where
  natCast := Float.ofNat
  decLt := fun a b => inferInstanceAs (Decidable (a < b))
  decLe := fun a b => inferInstanceAs (Decidable (a ≤ b))
  max := JsFloat.max
  min := JsFloat.min
  abs := Float.abs
  floor := Float.floor
  ceil := Float.ceil
  toIndex := JsFloat.toIndex
  eqv a b := a == b

/-- `Math.log`/`Math.exp` as V8 computes them (fdlibm); `Math.sqrt` is
correctly rounded everywhere. -/
def floatMath : Transcendental Float := ⟨Fdlibm.log, Fdlibm.exp, Float.sqrt⟩

end Comet
