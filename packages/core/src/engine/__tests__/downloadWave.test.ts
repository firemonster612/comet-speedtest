import { expect, it } from "vitest";

import { DownloadWave } from "../downloadWave";

// 30 sockets planned at 600 ms RTT, 5 started, 1.2 s bins.
function wave(bytesPerTenthSecond: (tenth: number) => number) {
  const w = new DownloadWave(30, 5, 1200, 600);
  for (let tenth = 0; tenth < 12; tenth++)
    w.record(tenth * 100, bytesPerTenthSecond(tenth));
  return w;
}

it("waits for the end of the first bin", () => {
  expect(wave(() => 3125).more(1100)).toBe(0);
});

it("starts no more sockets on a full 0.25 Mbit/s line", () => {
  const w = wave(() => 3125);
  expect(w.more(1200)).toBe(0);
  expect(w.more(2400)).toBe(0);
});

it("starts the rest while the transfer is still in slow start", () => {
  // Doubling each round trip: the second half carries most of the bin.
  expect(wave((tenth) => 1000 * 2 ** Math.floor(tenth / 6)).more(1200)).toBe(25);
  expect(wave((tenth) => 1000 * 4 ** (tenth / 6)).more(1200)).toBe(25);
});

it("starts enough to cover the bandwidth-delay product of a full line", () => {
  // 20 Mbit/s for 600 ms is 1.5 MB: 125 sockets of 12 kB, capped at the plan.
  expect(wave(() => 250_000).more(1200)).toBe(25);
  // 2 Mbit/s: 150 kB, 13 sockets.
  expect(wave(() => 25_000).more(1200)).toBe(8);
});
