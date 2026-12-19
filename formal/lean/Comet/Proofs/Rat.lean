import Comet.Num

/-!
# Facts about the `JsNum Rat` instance

Core Lean has `Rat` but only a thin lemma library; these fill the gaps the
proofs need (division by a positive, floor/ceil, and what `JsNum Rat` unfolds to).
-/

namespace Comet.RatFacts

theorem div_le_of_le_mul {a b c : Rat} (hb : 0 < b) (h : a ≤ c * b) : a / b ≤ c :=
  Rat.not_lt.mp fun h' => by have := (Rat.lt_div_iff hb).mp h'; grind

theorem le_div_of_mul_le {a b c : Rat} (hb : 0 < b) (h : c * b ≤ a) : c ≤ a / b :=
  Rat.not_lt.mp fun h' => by have := (Rat.div_lt_iff hb).mp h'; grind

theorem div_nonneg {a b : Rat} (ha : 0 ≤ a) (hb : 0 < b) : 0 ≤ a / b :=
  le_div_of_mul_le hb (by grind)

theorem div_pos {a b : Rat} (ha : 0 < a) (hb : 0 < b) : 0 < a / b :=
  (Rat.lt_div_iff hb).mpr (by grind)

theorem div_le_div_of_le {a b c : Rat} (hc : 0 < c) (h : a ≤ b) : a / c ≤ b / c := by
  rw [Rat.div_def, Rat.div_def, Rat.mul_comm a, Rat.mul_comm b]
  exact Rat.mul_le_mul_of_nonneg_left h (Rat.le_of_lt (Rat.inv_pos.mpr hc))

theorem div_eq_zero_iff {a b : Rat} (hb : 0 < b) : a / b = 0 ↔ a = 0 := by
  constructor
  · intro h
    have : a / b * b = a := Rat.div_mul_cancel (by grind)
    grind
  · intro h; subst h; simp [Rat.div_def]

/-- `a + (b - a) * t` stays above any common lower bound of `a` and `b`. -/
theorem lerp_ge {lo a b t : Rat} (ha : lo ≤ a) (hb : lo ≤ b) (t0 : 0 ≤ t) (t1 : t ≤ 1) :
    lo ≤ a + (b - a) * t := by
  have h1 := Rat.mul_le_mul_of_nonneg_left ha (show 0 ≤ 1 - t by grind)
  have h2 := Rat.mul_le_mul_of_nonneg_left hb t0
  grind

/-- `a + (b - a) * t` stays below any common upper bound of `a` and `b`. -/
theorem lerp_le {hi a b t : Rat} (ha : a ≤ hi) (hb : b ≤ hi) (t0 : 0 ≤ t) (t1 : t ≤ 1) :
    a + (b - a) * t ≤ hi := by
  have h1 := Rat.mul_le_mul_of_nonneg_left ha (show 0 ≤ 1 - t by grind)
  have h2 := Rat.mul_le_mul_of_nonneg_left hb t0
  grind

theorem lerp_mono {a b t u : Rat} (hab : a ≤ b) (htu : t ≤ u) :
    a + (b - a) * t ≤ a + (b - a) * u := by
  have := Rat.mul_le_mul_of_nonneg_left htu (show 0 ≤ b - a by grind)
  grind

/-! ## Floor -/

theorem floor_le (x : Rat) : (x.floor : Rat) ≤ x := Rat.floor_le x

theorem lt_floor_add_one (x : Rat) : x < (x.floor : Rat) + 1 := by
  have := Rat.lt_floor_add_one x
  rwa [Rat.intCast_add, Rat.intCast_one] at this

theorem floor_nonneg {x : Rat} (h : 0 ≤ x) : 0 ≤ x.floor := by
  have h1 := lt_floor_add_one x
  have : ((-1 : Int) : Rat) < (x.floor : Rat) := by
    have : ((-1 : Int) : Rat) = -1 := by decide +kernel
    grind
  have := Rat.intCast_lt_intCast.mp this
  omega

/-- For integers, `m < k + 1` (as rationals) means `m ≤ k`. -/
theorem int_le_of_lt_add_one {m k : Int} (h : (m : Rat) < (k : Rat) + 1) : m ≤ k := by
  have : (m : Rat) < ((k + 1 : Int) : Rat) := by rwa [Rat.intCast_add, Rat.intCast_one]
  have := Rat.intCast_lt_intCast.mp this
  omega

theorem le_floor_of_le {x : Rat} {k : Int} (h : (k : Rat) ≤ x) : k ≤ x.floor :=
  int_le_of_lt_add_one (by have := lt_floor_add_one x; grind)

theorem floor_mono {x y : Rat} (h : x ≤ y) : x.floor ≤ y.floor :=
  le_floor_of_le (Rat.le_trans (floor_le x) h)

theorem natCast_toNat {k : Int} (h : 0 ≤ k) : ((k.toNat : Nat) : Rat) = (k : Rat) := by
  rw [← Rat.intCast_natCast, Int.toNat_of_nonneg h]

/-! ## What the `JsNum Rat` operations are -/

theorem max_eq (a b : Rat) : JsNum.max a b = if a ≤ b then b else a := rfl
theorem min_eq (a b : Rat) : JsNum.min a b = if a ≤ b then a else b := rfl
theorem abs_eq (a : Rat) : JsNum.abs a = if a < 0 then -a else a := rfl
theorem floor_eq (a : Rat) : JsNum.floor a = (a.floor : Rat) := rfl
theorem ceil_eq (a : Rat) :
    JsNum.ceil a = if (a.floor : Rat) = a then (a.floor : Rat) else (a.floor : Rat) + 1 := rfl
theorem natCast_eq (n : Nat) : (JsNum.natCast n : Rat) = (n : Rat) := rfl
theorem eqv_eq (a b : Rat) : JsNum.eqv a b = decide (a = b) := rfl
/-- Model literals (`JsNum.natCast`) are Rat literals. -/
@[simp] theorem ofNat_eq (n : Nat) : (@OfNat.ofNat Rat n (instOfNatJs n)) = (@OfNat.ofNat Rat n _) := rfl

/-- `toIndex` of an integer-valued rational. -/
theorem toIndex_intCast {k : Int} (h : 0 ≤ k) : JsNum.toIndex (k : Rat) = some k.toNat := by
  show (if ((k : Rat).floor : Rat) = (k : Rat) ∧ 0 ≤ (k : Rat) then some (k : Rat).floor.toNat else none) = _
  have : (0 : Rat) ≤ (k : Rat) := by
    have := Rat.intCast_le_intCast.mpr h; simpa using this
  simp [this]

end Comet.RatFacts
