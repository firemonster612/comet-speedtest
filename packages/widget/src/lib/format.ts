/** Shared display formatting for throughput and latency. */

function mbps(bitsPerSecond: number | null): number | null {
  return bitsPerSecond === null ? null : bitsPerSecond / 1_000_000;
}

export interface SpeedParts {
  value: string;
  unit: "Mbps" | "Gbps";
}

function decimalPlaces(value: number): number {
  const abs = Math.abs(value);
  return abs < 10 ? 2 : abs < 100 ? 1 : 0;
}

/**
 * Always three significant digits, padded with trailing zeros: `368`, `36.0`,
 * `8.00`, `1.60`. The decimal places shrink as the integer part grows, so the
 * displayed precision stays consistent across the whole range (values with 3+
 * integer digits are shown whole). Never uses exponential notation.
 */
function threeDigits(value: number): string {
  if (!Number.isFinite(value)) {
    return value.toFixed(0);
  }
  // Choose the precision after rounding. For example, 9.999 becomes 10.0.
  const rounded = Number(value.toFixed(decimalPlaces(value)));
  return rounded.toFixed(decimalPlaces(rounded));
}

/** Mbps under 1000, Gbps at gigabit scale, each to three significant digits. */
export function speedParts(bitsPerSecond: number | null): SpeedParts | null {
  const value = mbps(bitsPerSecond);
  if (value === null) {
    return null;
  }
  const megabits = threeDigits(value);
  if (Number(megabits) >= 1000) {
    return { value: threeDigits(value / 1000), unit: "Gbps" };
  }
  return { value: megabits, unit: "Mbps" };
}

/**
 * The live meter's reading: four significant digits ("742.2 Mbps", "12.63 Gbps")
 * so the last digit keeps moving while the speed settles. Results use
 * {@link speedParts}.
 */
export function liveSpeedParts(bitsPerSecond: number | null): SpeedParts | null {
  const value = mbps(bitsPerSecond);
  if (value === null) {
    return null;
  }
  const unit = value >= 1000 ? "Gbps" : "Mbps";
  const scaled = unit === "Gbps" ? value / 1000 : value;
  return { value: scaled.toFixed(scaled >= 100 ? 1 : 2), unit };
}

/** "742 Mbps" / "1.64 Gbps". */
export function speed(bitsPerSecond: number | null): string {
  const parts = speedParts(bitsPerSecond);
  if (parts === null) {
    return "-- Mbps";
  }
  return `${parts.value} ${parts.unit}`;
}

/** Just the number, for places that render the unit separately (the dial). */
export function speedValue(bitsPerSecond: number | null): string {
  const parts = speedParts(bitsPerSecond);
  if (parts === null) {
    return "--";
  }
  return parts.value;
}

/** "0%" / "<0.1%" / "1.2%". */
export function share(value: number | null): string {
  if (value === null) return "-- %";
  if (value === 0) return "0%";
  return value < 0.001 ? "<0.1%" : `${(value * 100).toFixed(1)}%`;
}

export function latency(value: number | null): string {
  return value === null ? "-- ms" : `${threeDigits(value)} ms`;
}

const NICE_STEPS = [
  10, 25, 50, 100, 150, 250, 500, 750, 1000, 2500, 5000, 7500, 10_000,
];

/**
 * Rounds a peak Mbps up to a friendly dial/axis ceiling so the gauge arc and
 * the graph share one stable scale that only ever grows during a run.
 */
export function niceCeil(peakMbps: number): number {
  const target = Math.max(peakMbps * 1.05, 1);
  for (const step of NICE_STEPS) {
    if (target <= step) {
      return step;
    }
  }
  return Math.ceil(target / 10_000) * 10_000;
}
