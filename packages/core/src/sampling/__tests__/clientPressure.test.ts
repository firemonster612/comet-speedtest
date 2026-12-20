import { expect, it } from "vitest";

import { ClientPressure } from "../clientPressure";

function reports({ delay = 0, secondBytes = 4_000_000, interval = 25 } = {}) {
  const pressure = new ClientPressure(25);
  for (let time = 0; time <= 4000; time += interval) {
    const received = time + (time % 500 === 0 ? delay : 0);
    // Different worker time origins must not look like dispatch stalls.
    pressure.record({ workerId: "a", bytes: 4_000_000, at: time }, received);
    pressure.record({ workerId: "b", bytes: secondBytes, at: time + 200 }, received);
  }
  return pressure;
}

it("requires sustained reports and independent streams", () => {
  const pressure = new ClientPressure(25);
  for (let at = 0; at <= 3000; at += 25)
    pressure.record({ workerId: "a", at, bytes: 8_000_000 }, at);
  expect(pressure.limited("download", 2.5e9, 20, 22)).toBe(false);
  expect(reports().limited("upload", 950e6, 20, 23)).toBe(false);
});

it("distinguishes worker delivery stalls from a full network queue", () => {
  expect(reports().limited("download", 2.5e9, 20, 50)).toBe(false);
  expect(reports().limited("upload", 2.5e9, 20, 50)).toBe(false);
  const stalled = reports({ delay: 20 });
  expect(stalled.limited("download", 2.5e9, 20, 50)).toBe(true);
  expect(stalled.limited("upload", 2.5e9, 20, 50)).toBe(true);
  const uneven = reports({ delay: 20, secondBytes: 2_000_000 });
  expect(uneven.limited("download", 2e9, 20, 50)).toBe(false);
});

it("uses low queueing only with real latency readings and continuous uploads", () => {
  const steady = reports();
  expect(steady.limited("download", 2.5e9, 20, 22)).toBe(true);
  expect(steady.limited("upload", 2.5e9, 20, 22)).toBe(true);
  expect(steady.limited("download", 2.5e9, 0, 2)).toBe(false);
  expect(steady.limited("upload", 2.5e9, 20, null)).toBe(false);
  expect(reports({ interval: 50 }).limited("upload", 1.3e9, 20, 22)).toBe(false);
});

it("does not mistake intermittent upload backpressure for sustained load", () => {
  const pressure = new ClientPressure(25);
  for (let at = 0; at <= 4000; at += 25) {
    // A quarter-second pause each second affects few reports but much of the run.
    if (at % 1000 < 250) continue;
    const received = at % 1000 === 250 ? at + 20 : at;
    for (const workerId of ["a", "b"]) {
      pressure.record({ workerId, at, bytes: 4_000_000 }, received);
    }
  }
  expect(pressure.limited("upload", 1.8e9, 20, 21)).toBe(false);
});
