import Comet.Model.Percentile
import Comet.Proofs.Rat

/-!
# Percentile proofs (over `Rat`)
-/

namespace Comet
open RatFacts

/-! ## Sorting -/

theorem insertDesc_perm (key : α) [JsNum α] (l : List α) : (insertDesc key l).Perm (key :: l) := by
  induction l with
  | nil => simp [insertDesc]
  | cons y ys ih =>
    unfold insertDesc
    split
    · exact (List.Perm.cons y ih).trans (List.Perm.swap key y ys)
    · exact List.Perm.refl _

theorem sortNumbers_perm [JsNum α] (xs : List α) : (sortNumbers xs).Perm xs := by
  unfold sortNumbers
  refine List.reverse_perm _ |>.trans ?_
  suffices ∀ acc : List α, (xs.foldl (fun acc x => insertDesc x acc) acc).Perm (xs ++ acc) by
    simpa using this []
  induction xs with
  | nil => simp
  | cons x xs ih =>
    intro acc
    simp only [List.foldl_cons]
    refine (ih _).trans ?_
    exact ((insertDesc_perm x acc).append_left xs).trans List.perm_middle

theorem mem_sortNumbers [JsNum α] {xs : List α} {x : α} : x ∈ sortNumbers xs ↔ x ∈ xs :=
  (sortNumbers_perm xs).mem_iff

theorem length_sortNumbers [JsNum α] (xs : List α) : (sortNumbers xs).length = xs.length :=
  (sortNumbers_perm xs).length_eq

theorem insertDesc_sorted (key : Rat) (l : List Rat) (h : l.Pairwise (· ≥ ·)) :
    (insertDesc key l).Pairwise (· ≥ ·) := by
  induction l with
  | nil => simp [insertDesc]
  | cons y ys ih =>
    rw [List.pairwise_cons] at h
    unfold insertDesc
    split
    · rename_i hy
      refine List.pairwise_cons.mpr ⟨fun z hz => ?_, ih h.2⟩
      rcases List.mem_cons.mp ((insertDesc_perm key ys).mem_iff.mp hz) with rfl | hz
      · exact Rat.le_of_lt hy
      · exact h.1 z hz
    · rename_i hy
      refine List.pairwise_cons.mpr ⟨fun z hz => ?_, List.pairwise_cons.mpr h⟩
      rcases List.mem_cons.mp hz with rfl | hz
      · grind
      · have := h.1 z hz; grind

theorem sortNumbers_sorted (xs : List Rat) : (sortNumbers xs).Pairwise (· ≤ ·) := by
  unfold sortNumbers
  rw [List.pairwise_reverse]
  suffices ∀ acc : List Rat, acc.Pairwise (· ≥ ·) →
      (xs.foldl (fun acc x => insertDesc x acc) acc).Pairwise (· ≥ ·) by
    simpa using this [] List.Pairwise.nil
  induction xs with
  | nil => simp
  | cons x xs ih => intro acc h; exact ih _ (insertDesc_sorted x acc h)

/-- Appending a value at least as large as every sample appends it to the sorted output. -/
theorem sortNumbers_append_max (xs : List Rat) (x : Rat) (h : ∀ y ∈ xs, y ≤ x) :
    sortNumbers (xs ++ [x]) = sortNumbers xs ++ [x] := by
  unfold sortNumbers
  rw [List.foldl_append]
  simp only [List.foldl_cons, List.foldl_nil]
  generalize hacc : xs.foldl (fun acc x => insertDesc x acc) [] = acc
  have hmem : ∀ y ∈ acc, y ≤ x := by
    intro y hy
    apply h
    have : y ∈ sortNumbers xs := by unfold sortNumbers; rw [hacc]; simpa using hy
    exact mem_sortNumbers.mp this
  cases acc with
  | nil => simp [insertDesc]
  | cons y ys =>
    have : ¬ y > x := Rat.not_lt.mpr (hmem y (by simp))
    simp [insertDesc, this]

/-! ## The rank and the interpolation -/

theorem at?_intCast (s : List Rat) {k : Int} (h : 0 ≤ k) : at? s (k : Rat) = s[k.toNat]? := by
  simp [at?, toIndex_intCast h]

/-- `interpolateAt` on an in-range rank: either the rank is the integer `i` and
the result is `s[i]`, or it lies strictly between `i` and `i + 1` and the result
interpolates linearly between `s[i]` and `s[i + 1]`. -/
theorem interpolateAt_cases (s : List Rat) (r : Rat) (h0 : 0 ≤ r) (hn : r ≤ (s.length : Rat) - 1) :
    (r.floor.toNat : Rat) ≤ r ∧ r < (r.floor.toNat : Rat) + 1 ∧ r.floor.toNat < s.length ∧
    ((r = r.floor.toNat ∧ interpolateAt s r = s[r.floor.toNat]?.getD 0) ∨
     ((r.floor.toNat : Rat) < r ∧ r.floor.toNat + 1 < s.length ∧
       interpolateAt s r = s[r.floor.toNat]?.getD 0 +
         (s[r.floor.toNat + 1]?.getD 0 - s[r.floor.toNat]?.getD 0) * (r - r.floor.toNat))) := by
  have hf0 := floor_nonneg h0
  have hi : ((r.floor.toNat : Nat) : Rat) = (r.floor : Rat) := natCast_toNat hf0
  have hle := floor_le r
  have hlt := lt_floor_add_one r
  have hlen : r.floor.toNat < s.length := by
    have : ((r.floor.toNat : Nat) : Rat) < (s.length : Rat) := by grind
    exact Rat.natCast_lt_natCast.mp this
  refine ⟨by grind, by grind, hlen, ?_⟩
  unfold interpolateAt
  simp only [floor_eq, ceil_eq, eqv_eq]
  by_cases hr : (r.floor : Rat) = r
  · left
    refine ⟨by grind, ?_⟩
    rw [show (if (r.floor : Rat) = r then (r.floor : Rat) else (r.floor : Rat) + 1) = (r.floor : Rat) by
      simp [hr]]
    simp [at?_intCast s hf0]
  · right
    have hlt' : (r.floor : Rat) < r := by grind
    have hnext : r.floor.toNat + 1 < s.length := by
      have : r.floor + 1 ≤ ((s.length - 1 : Nat) : Int) := by
        have h1 : ((r.floor : Int) : Rat) < (((s.length : Int) - 1 : Int) : Rat) := by
          rw [Rat.intCast_sub, Rat.intCast_one, Rat.intCast_natCast]; grind
        have := Rat.intCast_lt_intCast.mp h1
        omega
      omega
    refine ⟨by grind, hnext, ?_⟩
    have hup : ((r.floor : Rat) + 1) = ((r.floor + 1 : Int) : Rat) := by
      rw [Rat.intCast_add, Rat.intCast_one]
    have hidx : (r.floor + 1).toNat = r.floor.toNat + 1 := by omega
    have hne : ¬ ((r.floor : Rat) = (r.floor : Rat) + 1) := by grind
    have hsome : ∃ v, s[r.floor.toNat + 1]? = some v := ⟨_, List.getElem?_eq_getElem hnext⟩
    obtain ⟨v, hv⟩ := hsome
    simp only [hr, ite_false, hup, at?_intCast s hf0, at?_intCast s (by omega : 0 ≤ r.floor + 1), hidx, hv]
    simp only [← hup, hne, decide_false, Bool.false_eq_true, ite_false, Option.getD_some, hi]

/-- The clamped fraction `clamp(p, 0, 100) / 100` of `percentileRank`. -/
def rankFraction (p : Rat) : Rat := JsNum.min 100 (JsNum.max 0 p) / 100

theorem rankFraction_bounds (p : Rat) : 0 ≤ rankFraction p ∧ rankFraction p ≤ 1 := by
  unfold rankFraction
  simp only [min_eq, max_eq]
  generalize hc : (if (100 : Rat) ≤ (if (0 : Rat) ≤ p then p else 0) then 100 else (if (0 : Rat) ≤ p then p else 0)) = c
  have c0 : 0 ≤ c := by grind
  have c1 : c ≤ 100 := by grind
  exact ⟨div_nonneg c0 (by decide +kernel), div_le_of_le_mul (by decide +kernel) (by grind)⟩

theorem rankFraction_mono {p q : Rat} (hpq : p ≤ q) : rankFraction p ≤ rankFraction q := by
  unfold rankFraction
  simp only [min_eq, max_eq]
  exact div_le_div_of_le (by decide +kernel) (by grind)

theorem percentileRank_eq (n : Nat) (p : Rat) : percentileRank n p = ((n : Rat) - 1) * rankFraction p := by
  rw [Rat.mul_comm]; rfl

/-- One more sample never moves the rank down. -/
theorem percentileRank_le_succ (n : Nat) (p : Rat) : percentileRank n p ≤ percentileRank (n + 1) p := by
  rw [percentileRank_eq, percentileRank_eq, Rat.mul_comm, Rat.mul_comm _ (rankFraction p)]
  exact Rat.mul_le_mul_of_nonneg_left (by rw [Rat.natCast_add]; grind) (rankFraction_bounds p).1

theorem percentileRank_bounds (n : Nat) (p : Rat) (hn : 0 < n) :
    0 ≤ percentileRank n p ∧ percentileRank n p ≤ (n : Rat) - 1 := by
  have hn1 : (1 : Rat) ≤ (n : Rat) := by exact_mod_cast hn
  have ⟨q0, q1⟩ := rankFraction_bounds p
  rw [percentileRank_eq]
  have := Rat.mul_le_mul_of_nonneg_left q1 (show 0 ≤ (n : Rat) - 1 by grind)
  exact ⟨Rat.mul_nonneg (by grind) q0, by grind⟩

theorem percentileRank_mono {n : Nat} (hn : 0 < n) {p q : Rat} (hpq : p ≤ q) :
    percentileRank n p ≤ percentileRank n q := by
  have hn1 : (1 : Rat) ≤ (n : Rat) := by exact_mod_cast hn
  rw [percentileRank_eq, percentileRank_eq]
  exact Rat.mul_le_mul_of_nonneg_left (rankFraction_mono hpq) (by grind)

theorem sorted_getD_le {s : List Rat} (hs : s.Pairwise (· ≤ ·)) {i j : Nat} (hij : i ≤ j) (hj : j < s.length) :
    s[i]?.getD 0 ≤ s[j]?.getD 0 := by
  rcases Nat.lt_or_eq_of_le hij with h | rfl
  · rw [List.getElem?_eq_getElem (by omega), List.getElem?_eq_getElem hj]
    exact List.pairwise_iff_getElem.mp hs i j (by omega) hj h
  · exact Rat.le_refl

theorem getD_mem {s : List Rat} {i : Nat} (h : i < s.length) : s[i]?.getD 0 ∈ s := by
  rw [List.getElem?_eq_getElem h]; exact List.getElem_mem h

/-- `r` lies in every interval containing all of `xs`, i.e. in `[min xs, max xs]`. -/
def WithinRange (xs : List Rat) (r : Rat) : Prop :=
  ∀ lo hi, (∀ x ∈ xs, lo ≤ x ∧ x ≤ hi) → lo ≤ r ∧ r ≤ hi

theorem WithinRange.of_mem {xs : List Rat} {r : Rat} (h : r ∈ xs) : WithinRange xs r :=
  fun _ _ hb => hb r h

theorem WithinRange.mono {xs ys : List Rat} {r : Rat} (h : WithinRange xs r) (hsub : ∀ x ∈ xs, x ∈ ys) :
    WithinRange ys r :=
  fun lo hi hb => h lo hi fun x hx => hb x (hsub x hx)

theorem interpolateAt_in_range (s : List Rat) (r : Rat) (h0 : 0 ≤ r) (hn : r ≤ (s.length : Rat) - 1) :
    WithinRange s (interpolateAt s r) := by
  obtain ⟨hle, hlt, hlen, hcase⟩ := interpolateAt_cases s r h0 hn
  rcases hcase with ⟨_, heq⟩ | ⟨hgt, hnext, heq⟩
  · rw [heq]; exact WithinRange.of_mem (getD_mem hlen)
  · intro lo hi hb
    rw [heq]
    have ha := hb _ (getD_mem hlen)
    have hb' := hb _ (getD_mem hnext)
    exact ⟨lerp_ge ha.1 hb'.1 (by grind) (by grind), lerp_le ha.2 hb'.2 (by grind) (by grind)⟩

theorem interpolateAt_ge_floor {s : List Rat} (hs : s.Pairwise (· ≤ ·)) {r : Rat} (h0 : 0 ≤ r)
    (hn : r ≤ (s.length : Rat) - 1) : s[r.floor.toNat]?.getD 0 ≤ interpolateAt s r := by
  obtain ⟨hle, hlt, hlen, hcase⟩ := interpolateAt_cases s r h0 hn
  rcases hcase with ⟨_, heq⟩ | ⟨hgt, hnext, heq⟩
  · rw [heq]; exact Rat.le_refl
  · rw [heq]
    exact lerp_ge Rat.le_refl (sorted_getD_le hs (by omega) hnext) (by grind) (by grind)

theorem interpolateAt_le_next {s : List Rat} (hs : s.Pairwise (· ≤ ·)) {r : Rat} (h0 : 0 ≤ r)
    (hn : r ≤ (s.length : Rat) - 1) (hnext : r.floor.toNat + 1 < s.length) :
    interpolateAt s r ≤ s[r.floor.toNat + 1]?.getD 0 := by
  obtain ⟨hle, hlt, hlen, hcase⟩ := interpolateAt_cases s r h0 hn
  rcases hcase with ⟨_, heq⟩ | ⟨hgt, _, heq⟩
  · rw [heq]; exact sorted_getD_le hs (by omega) hnext
  · rw [heq]
    exact lerp_le (sorted_getD_le hs (by omega) hnext) Rat.le_refl (by grind) (by grind)

/-- On sorted data, interpolation is monotone in the rank. -/
theorem interpolateAt_mono {s : List Rat} (hs : s.Pairwise (· ≤ ·)) {r₁ r₂ : Rat} (h0 : 0 ≤ r₁)
    (h12 : r₁ ≤ r₂) (hn : r₂ ≤ (s.length : Rat) - 1) : interpolateAt s r₁ ≤ interpolateAt s r₂ := by
  have hn₁ : r₁ ≤ (s.length : Rat) - 1 := Rat.le_trans h12 hn
  have h0₂ : 0 ≤ r₂ := Rat.le_trans h0 h12
  have hfl : r₁.floor.toNat ≤ r₂.floor.toNat := by have := floor_mono h12; omega
  obtain ⟨hle₁, hlt₁, hlen₁, hcase₁⟩ := interpolateAt_cases s r₁ h0 hn₁
  obtain ⟨hle₂, hlt₂, hlen₂, hcase₂⟩ := interpolateAt_cases s r₂ h0₂ hn
  rcases Nat.lt_or_eq_of_le hfl with hlt | heq
  · have h1 := interpolateAt_le_next hs h0 hn₁ (by omega)
    have h2 := sorted_getD_le hs (show r₁.floor.toNat + 1 ≤ r₂.floor.toNat by omega) hlen₂
    have h3 := interpolateAt_ge_floor hs h0₂ hn
    exact Rat.le_trans h1 (Rat.le_trans h2 h3)
  · rcases hcase₁ with ⟨hr₁, he₁⟩ | ⟨hgt₁, hnext₁, he₁⟩
    · rw [he₁, heq]; exact interpolateAt_ge_floor hs h0₂ hn
    · rcases hcase₂ with ⟨hr₂, he₂⟩ | ⟨hgt₂, hnext₂, he₂⟩
      · exfalso; rw [heq] at hgt₁; grind
      · rw [he₁, he₂, heq]
        rw [heq] at hgt₁
        exact lerp_mono (sorted_getD_le hs (by omega) hnext₂) (by grind)

/-- Entries past the rank's ceiling do not affect the interpolation. -/
theorem interpolateAt_append {s : List Rat} (t : List Rat) {r : Rat} (h0 : 0 ≤ r)
    (hn : r ≤ (s.length : Rat) - 1) : interpolateAt (s ++ t) r = interpolateAt s r := by
  have hn' : r ≤ ((s ++ t).length : Rat) - 1 := by
    simp only [List.length_append, Rat.natCast_add]
    have : (0 : Rat) ≤ (t.length : Rat) := by exact_mod_cast Nat.zero_le _
    grind
  obtain ⟨_, _, hlen, hcase⟩ := interpolateAt_cases s r h0 hn
  obtain ⟨_, _, _, hcase'⟩ := interpolateAt_cases (s ++ t) r h0 hn'
  have hget : ∀ k, k < s.length → (s ++ t)[k]? = s[k]? := fun k hk => List.getElem?_append_left hk
  rcases hcase with ⟨hr, he⟩ | ⟨hgt, hnext, he⟩ <;> rcases hcase' with ⟨hr', he'⟩ | ⟨hgt', hnext', he'⟩
  · rw [he, he', hget _ hlen]
  · exfalso; grind
  · exfalso; grind
  · rw [he, he', hget _ hlen, hget _ hnext]

namespace Guarantees

/-- A percentile of non-empty data lies within the data's range. -/
def PercentileInRange (f : List Rat → Rat → Rat) : Prop :=
  ∀ xs p, xs ≠ [] → WithinRange xs (f xs p)

/-- A higher percentile is never lower. -/
def PercentileMonotoneInP (f : List Rat → Rat → Rat) : Prop :=
  ∀ xs p q, p ≤ q → f xs p ≤ f xs q

/-- A new sample at least as large as every existing one never lowers a percentile. -/
def PercentileAppendMaxNoLower (f : List Rat → Rat → Rat) : Prop :=
  ∀ xs x p, xs ≠ [] → (∀ y ∈ xs, y ≤ x) → f xs p ≤ f (xs ++ [x]) p

theorem percentile_in_range : PercentileInRange percentile := by
  intro xs p hne
  have hlen : 0 < xs.length := List.length_pos_iff.mpr hne
  unfold percentile percentileFromSorted
  simp only [show xs.length ≠ 0 by omega, length_sortNumbers, ite_false]
  obtain ⟨h0, hn⟩ := percentileRank_bounds xs.length p hlen
  have hn : percentileRank xs.length p ≤ ((sortNumbers xs).length : Rat) - 1 := by
    rw [length_sortNumbers]; exact hn
  exact (interpolateAt_in_range _ _ h0 hn).mono fun x hx => mem_sortNumbers.mp hx

theorem percentile_monotone_in_p : PercentileMonotoneInP percentile := by
  intro xs p q hpq
  rcases Nat.eq_zero_or_pos xs.length with h | hlen
  · simp [percentile, h]
  unfold percentile percentileFromSorted
  simp only [show xs.length ≠ 0 by omega, length_sortNumbers, ite_false]
  obtain ⟨h0, _⟩ := percentileRank_bounds xs.length p hlen
  obtain ⟨_, hn⟩ := percentileRank_bounds xs.length q hlen
  have hn : percentileRank xs.length q ≤ ((sortNumbers xs).length : Rat) - 1 := by
    rw [length_sortNumbers]; exact hn
  exact interpolateAt_mono (sortNumbers_sorted xs) h0 (percentileRank_mono hlen hpq) hn

theorem percentile_append_max_no_lower : PercentileAppendMaxNoLower percentile := by
  intro xs x p hne hmax
  have hlen : 0 < xs.length := List.length_pos_iff.mpr hne
  have hsorted : (sortNumbers xs ++ [x]).Pairwise (· ≤ ·) := by
    rw [← sortNumbers_append_max xs x hmax]; exact sortNumbers_sorted _
  unfold percentile percentileFromSorted
  simp only [List.length_append, List.length_cons, List.length_nil, length_sortNumbers,
    show xs.length ≠ 0 by omega, show xs.length + 1 ≠ 0 by omega, ite_false]
  rw [sortNumbers_append_max xs x hmax]
  obtain ⟨h0, hn⟩ := percentileRank_bounds xs.length p hlen
  obtain ⟨_, hn'⟩ := percentileRank_bounds (xs.length + 1) p (by omega)
  have hrank := percentileRank_le_succ xs.length p
  have hn : percentileRank xs.length p ≤ ((sortNumbers xs).length : Rat) - 1 := by
    rw [length_sortNumbers]; exact hn
  rw [← interpolateAt_append [x] h0 hn]
  have hn'' : percentileRank (xs.length + 1) p ≤ ((sortNumbers xs ++ [x]).length : Rat) - 1 := by
    simpa [length_sortNumbers] using hn'
  exact interpolateAt_mono hsorted h0 hrank hn''

end Guarantees

/-- The property the brief proposed, "adding a sample above the result can't
lower it", does not hold for linear-interpolation percentiles:
`percentile [0, 10] 25 = 2.5`, but adding `3 ≥ 2.5` gives `percentile [0, 3, 10] 25 = 1.5`.
`Guarantees.percentile_append_max_no_lower` is the version that holds. -/
theorem percentile_can_drop_when_adding_a_sample_above_it :
    ¬ ∀ (xs : List Rat) (x p : Rat), percentile xs p ≤ x → percentile xs p ≤ percentile (xs ++ [x]) p := by
  intro h
  have := h [0, 10] 3 25 (by decide +kernel)
  revert this
  decide +kernel

end Comet
