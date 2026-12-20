import Comet.Proofs.Windows

namespace Comet.Guarantees

theorem throughput_sign.catches_duration_off_by_one :
    ¬ ThroughputSign (fun b d => b * 8000 / (d - 1)) := by
  intro h
  have := (h 1 (1 / 2) (by decide +kernel) (by decide +kernel)).1
  revert this; decide +kernel

/-- Averaging two bin rates would give equal weight to unequal durations. -/
theorem measured_bits.catches_unweighted_average :
    ¬ ConservesBits (fun xs =>
      let bins := measured xs
      (bins.map fun s => bitsPerSecond s.bytes s.durationMs).sum / (bins.length : Rat)) := by
  intro h
  have := h [⟨1, 1, false⟩, ⟨1, 3, false⟩] (by decide +kernel)
  revert this; decide +kernel

theorem skips_warmup.catches_all_samples :
    ¬ SkipsWarmup (fun xs => bitsPerSecond (totalBytes xs) (totalMs xs)) := by
  intro h
  have := h [⟨1, 1, false⟩] 100 1
  revert this; decide +kernel

theorem arrival_bits.catches_initial_burst :
    ¬ ArrivalBits (fun _ b t u => some (bitsPerSecond b (u-t))) := by
  intro h
  obtain ⟨rate, eq, bits⟩ := h 1 2 0 1 (by decide +kernel)
  cases eq
  revert bits
  decide +kernel

end Comet.Guarantees
