import { describe, expect, it } from "vitest";

import { latency, liveSpeedParts, speed, speedParts, speedValue } from "./format";

describe("throughput formatting", () => {
  it("shows the live reading to four significant digits", () => {
    expect(liveSpeedParts(94_273_000)).toEqual({ value: "94.27", unit: "Mbps" });
    expect(liveSpeedParts(742_180_000)).toEqual({ value: "742.2", unit: "Mbps" });
    expect(liveSpeedParts(12_634_000_000)).toEqual({ value: "12.63", unit: "Gbps" });
    expect(liveSpeedParts(null)).toBe(null);
  });

  it("renders megabit speeds to three significant digits below gigabit scale", () => {
    expect(speed(742_400_000)).toBe("742 Mbps");
    expect(speedValue(38_100_000)).toBe("38.1");
    expect(speedParts(999_400_000)).toEqual({ value: "999", unit: "Mbps" });
  });

  it("accounts for carries before choosing precision and units", () => {
    expect(speed(9_999_000)).toBe("10.0 Mbps");
    expect(speed(99_990_000)).toBe("100 Mbps");
    expect(speed(999_500_000)).toBe("1.00 Gbps");
    expect(speed(9_999_000_000)).toBe("10.0 Gbps");
    expect(latency(9.999)).toBe("10.0 ms");
    expect(latency(0.1249)).toBe("0.12 ms");
  });

  it("promotes gigabit-scale speeds to three-significant-digit Gbps", () => {
    expect(speed(1_637_000_000)).toBe("1.64 Gbps");
    expect(speedParts(3_200_000_000)).toEqual({ value: "3.20", unit: "Gbps" });
  });

  it("always shows three significant digits, padding with trailing zeros", () => {
    expect(speedValue(368_000_000)).toBe("368");
    expect(speedValue(36_000_000)).toBe("36.0");
    expect(speedValue(8_000_000)).toBe("8.00");
    expect(latency(85)).toBe("85.0 ms");
    expect(latency(6)).toBe("6.00 ms");
    expect(latency(109)).toBe("109 ms");
  });
});
