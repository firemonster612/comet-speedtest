import Comet.Model.Windows
import Comet.Proofs.Rat

namespace Comet.Guarantees
open RatFacts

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

/-- Multiplying the rate by measured time recovers all measured bits. -/
def ConservesBits (f : List (SpeedSample Rat) → Rat) : Prop :=
  ∀ xs, 0 < totalMs (measured xs) →
    f xs * totalMs (measured xs) = totalBytes (measured xs) * 8000

theorem measured_bits : ConservesBits finalBitsPerSecond := by
  intro xs h
  simp only [finalBitsPerSecond, ofNat_eq, ite_eq_left h, bitsPerSecond]
  rw [Rat.div_mul_cancel (by grind)]
  grind

def SkipsWarmup (f : List (SpeedSample Rat) → Rat) : Prop :=
  ∀ xs b d, f (⟨b, d, true⟩ :: xs) = f xs

theorem skips_warmup : SkipsWarmup finalBitsPerSecond := by
  intro xs b d
  have skip : measured (⟨b, d, true⟩ :: xs) = measured xs := by simp [measured]
  unfold finalBitsPerSecond
  rw [skip]

end Comet.Guarantees
