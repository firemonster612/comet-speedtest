import { expect, it } from "vitest";

import { normalizeConfig } from "../../config";
import { ConfirmedUploads } from "../confirmedUploads";
import { MeasurementRun } from "../measurementRun";
import { samplingForPath } from "../steadyState";
import { lineChange } from "../variation";
import { ArrivalRate } from "../windows";

const { sampling } = normalizeConfig({
  targets: { download: "/d", upload: "/u" },
}).test;

// Slow start fills the line within the first second of warmup.
const ramp = [20, 60, 100, 100, 100, 100];

function measure(bytes: number[], warmup = ramp) {
  let now = 0;
  const run = new MeasurementRun("download", sampling, true, () => now);
  for (const count of [...warmup, ...bytes]) {
    now += 500;
    // Counts in kilobytes: 100 per 500 ms bin is 1.6 Mbit/s.
    run.record({ workerId: "w", bytes: count * 1000, at: now });
    run.sample();
    if (run.stopReason) break;
  }
  return { reason: run.stopReason, ...run.finish().throughput };
}

it("stops at 4.5 s after three stable estimates, excluding the ramp in warmup", () => {
  expect(measure([100, 100, 100, 500])).toMatchObject({
    reason: "stable",
    durationMs: 4500,
    bitsPerSecond: 1_600_000,
  });
});

it("keeps measuring a ramp until the cumulative estimates agree", () => {
  expect(measure([96, 98, 100, 100, 100, 100, 100, 100, 100, 100])).toMatchObject({
    reason: "stable",
    durationMs: 6000,
    bitsPerSecond: 1_584_000,
  });
});

it("latches a significant drop through a flat tail and reports the full interval", () => {
  expect(measure([120, 110, 100, 110, 110, 110, 110, 110, 110, 110])).toMatchObject({
    reason: "trend",
    durationMs: 8000,
    bitsPerSecond: 1_760_000,
  });
});

it("caps unstable rates without a significant decline", () => {
  expect(measure([10, 100, 10, 100, 10, 100, 10, 100, 10, 100, 10])).toMatchObject({
    reason: "cap",
    durationMs: 8000,
    bitsPerSecond: 880_000,
  });
});

it("keeps measuring when cumulative estimates hide swinging bins", () => {
  expect(measure([304, 221, 253, 265, 300, 225, 300, 225, 300, 225])).toMatchObject({
    reason: "cap",
    durationMs: 8000,
  });
});

it("still accepts small variation around a steady rate", () => {
  expect(measure([104, 96, 100, 100])).toMatchObject({
    reason: "stable",
    durationMs: 5000,
  });
});

it.each([
  // Too soon to say: the sliver after slow start holds one burst.
  [4, 60],
  [800, 100],
])(
  "leaves slow start out of a rate whose byte limit lands %i ms after it",
  (after, mbps) => {
    let now = 0;
    const run = new MeasurementRun("download", sampling, true, () => now);
    // 20 Mbit/s for the first 500 ms, then 100, reported every 25 ms.
    const end = 1000 + after;
    while (now < end) {
      now += 25;
      run.record({ workerId: "w", bytes: now <= 500 ? 62_500 : 312_500, at: now });
      if (now % 500 === 0) run.sample(now);
    }
    run.sample(end, undefined, true);
    expect(run.finish().throughput.bitsPerSecond / 1e6).toBeCloseTo(mbps, -1);
  },
);

it("does not stop on a flat step after warmup ran at another level", () => {
  // A satellite line: 150 through warmup, then 100 for longer than the window.
  const steps = [20, 150, 150, 150, 150, 150];
  expect(
    measure([100, 100, 100, 100, 100, 100, 100, 100, 100, 100], steps),
  ).toMatchObject({
    reason: "cap",
    durationMs: 8000,
  });
});

// Feeds 500 ms bins (tens of kilobytes each, 100 is 16 Mbit/s) without stopping
// and asks, at the end, whether the phase would run past its normal end.
function extendsAt(bins: number[]) {
  let now = 0;
  const run = new MeasurementRun("download", sampling, true, () => now);
  for (const count of bins) {
    now += 500;
    run.record({ workerId: "w", bytes: count * 10_000, at: now });
    run.sample(now, undefined, false, false);
  }
  return run.extend(now);
}

it("extends a phase whose line rose since warmup", () => {
  expect(
    extendsAt([20, 100, 100, 100, 100, 100, 150, 150, 150, 150, 150, 150, 150]),
  ).toBe(true);
});

it("extends a phase whose measured mean is still moving", () => {
  expect(extendsAt([20, 100, 100, 100, 100, 100, 150, 150, 150, 70, 70, 70, 70])).toBe(
    true,
  );
});

it("leaves a steady line and a fast cycle at their normal end", () => {
  expect(
    extendsAt([20, 100, 100, 100, 100, 100, 100, 101, 99, 100, 100, 100, 100]),
  ).toBe(false);
  expect(extendsAt([20, 100, 120, 80, 120, 80, 120, 80, 120, 80, 120, 80, 120])).toBe(
    false,
  );
});

it("leaves a decline that began in warmup to settle on its own", () => {
  expect(
    extendsAt([200, 190, 180, 170, 160, 150, 140, 130, 120, 112, 106, 102, 100]),
  ).toBe(false);
});

it("waits out a dropout at the phase's end instead of reporting the first bytes after it", () => {
  const { seconds: ran, mbps } = runLine([
    20,
    ...Array.from({ length: 12 }, (_, i) => (i % 2 ? 90 : 110)),
    ...seconds(0, 1.5),
    8,
    ...seconds(100, 12),
  ]);
  expect(ran).toBeGreaterThan(8);
  // The bytes after the silence alone read 1.3 Mbit/s.
  expect(mbps).toBeGreaterThan(8);
});

it("doesn't call three unlucky bins of a steady line falling", () => {
  expect(measure([106, 101, 98, 106, 99, 103, 98, 106, 101, 100]).reason).not.toBe(
    "trend",
  );
});

it("reports a fall it doesn't run past at no more than the latest level", () => {
  // A satellite line steps from 210 to 172 inside the measured bins: the fall
  // reads as one that settles on its own, so the phase ends on time.
  let now = 0;
  const run = new MeasurementRun("download", sampling, true, () => now);
  for (const count of [20, 210, 210, 210, 210, 210, 211, 188, 172, 172, 172, 172]) {
    now += 500;
    run.record({ workerId: "w", bytes: count * 10_000, at: now });
    run.sample(now, undefined, false, false);
  }
  expect(run.extend(now)).toBe(false);
  expect(run.declined).toBe(true);
  expect(run.finish().throughput.bitsPerSecond).toBe(27_520_000);
});

// Feeds server-sized bins (100 is 16 Mbit/s) through the phase loop's order: run
// on at the 8 s cap, stop once settled.
function runLine(
  bins: number[],
  line: Partial<MeasurementRun["line"]> = {},
  phase: "download" | "upload" = "download",
  workerStart = -Infinity,
) {
  let now = 0;
  const run = new MeasurementRun(phase, sampling, true, () => now);
  run.workerStart = workerStart;
  run.line = { ...run.line, ...line };
  for (const count of bins) {
    now += 500;
    run.record({ workerId: "w", bytes: count * 10_000, at: now });
    const ended = run.extendedAt === null && now >= 8000 && !run.extend(now);
    run.sample(now, undefined, false, ended || run.settled);
    if (run.stopReason) break;
  }
  const { throughput, changing } = run.finish();
  return { changing, seconds: now / 1000, mbps: throughput.bitsPerSecond / 1e6 };
}
const seconds = (level: number, count: number) => Array<number>(2 * count).fill(level);

it("runs on after a step down with a full queue and averages every bin after the ramp", () => {
  // 250/120/180 Mbit/s satellite steps, scaled down, entered 2 s before the fall.
  const bins = [20, ...seconds(250, 2), ...seconds(120, 5), ...seconds(180, 5)];
  const { changing, seconds: ran, mbps } = runLine(bins, { queueMs: 55 });
  expect(changing).toBe(true);
  expect(ran).toBeGreaterThan(8);
  // The latest level alone read 19.2 Mbit/s.
  expect(mbps).toBeGreaterThan(21);
});

it("counts a fall from slow start as a change: slow start never outruns the line", () => {
  const bins = [144, 88, ...seconds(57, 14)];
  expect(runLine(bins, { queueMs: 49 }).changing).toBe(true);
  expect(runLine(bins, { queueMs: 1 }).changing).toBe(false);
});

it("reports the rate a shaper settles at once its burst ends, though its queue fills", () => {
  // Recorded on a 50 Mbit/s line that lets 25 MB through at 150 Mbit/s first.
  const bins = [887, 878, 922, 885, 417, 308, ...seconds(297, 20)];
  const { changing, seconds: ran, mbps } = runLine(bins, { queueMs: 33 });
  expect(changing).toBe(true);
  expect(ran).toBeGreaterThan(8);
  expect(mbps).toBeCloseTo(47.5, 1);
});

it("reports the settled rate though the shaper's burst outlasted warmup", () => {
  const bins = [20, ...seconds(250, 3.5), ...seconds(100, 20)];
  expect(runLine(bins, { queueMs: 55 }).mbps).toBeCloseTo(16, 1);
  // After a download that changed, the fall may be a step: the mean covers it.
  expect(runLine(bins, { queueMs: 55, told: true }).mbps).toBeGreaterThan(18);
});

it.each([
  ["upload", [100, 80], null],
  ["upload", [100, 70], "falls"],
  ["download", [100, 130], "changes"],
  // Both steps seen: none is likely still ahead.
  ["download", [100, 130, 100], "swings"],
] as const)(
  "on a full queue, %s levels of %j Mbit/s give %s",
  (phase, levels, change) => {
    const bins = levels.flatMap((level) => seconds(level, 3));
    const samples = bins.map((mbps, i) => ({
      phase,
      startedAtMs: i * 500,
      endedAtMs: (i + 1) * 500,
      durationMs: 500,
      bytes: mbps * 62_500,
      bitsPerSecond: mbps * 1e6,
      warmup: false,
      workerBreakdown: [],
    }));
    const line = { shows: true, told: false, queueMs: 60 };
    expect(lineChange(phase, [], samples, line)).toBe(change);
  },
);

it("stops as soon as the mean holds once a line both rose and fell", () => {
  const bins = [20, ...seconds(100, 2.5), ...seconds(118, 2), ...seconds(100, 14)];
  expect(runLine(bins)).toMatchObject({ changing: true, seconds: 10.5 });
});

it.each([
  ["runs on while the browser hears more but receipts are slow", 100, false],
  ["ends once the browser hears nothing either", 0, true],
])("%s", (_, count, settled) => {
  let now = 0;
  const run = new MeasurementRun("download", sampling, true, () => now);
  for (const mbps of [...seconds(5, 3), ...seconds(20, 8)]) {
    const startedAtMs = now;
    now += 500;
    const late = now > 8000;
    run.record({ workerId: "w", bytes: (late ? count : 100) * 1000, at: now });
    if (now === 8000) expect(run.extend(now)).toBe(true);
    run.sample(now, (warmup) =>
      late
        ? null
        : {
            phase: "download",
            startedAtMs,
            endedAtMs: now,
            durationMs: 500,
            bytes: mbps * 62_500,
            bitsPerSecond: mbps * 1e6,
            warmup,
            workerBreakdown: [],
          },
    );
  }
  expect(run.settled).toBe(settled);
});

it("keeps the rate of a noisy line that dies in its phase's last bin", () => {
  const noisy = Array.from({ length: 14 }, (_, i) => (i % 2 ? 108 : 92));
  const { seconds: ran, mbps } = runLine([20, ...noisy, 0], { queueMs: 60 });
  expect(ran).toBe(8);
  expect(Math.abs(mbps - 16)).toBeLessThan(0.5);
});

it("doesn't take a pause of 10 ms before a short cap for silence", () => {
  let now = 0;
  const run = new MeasurementRun("download", sampling, true, () => now);
  // 16 Mbit/s: the last arrival closes the only full bin.
  while (now < 500) {
    now += 10;
    run.record({ workerId: "w", bytes: 20_000, at: now });
  }
  run.sample(now);
  now = 510;
  run.sample(now, undefined, false, true);
  expect(run.finish().throughput.bitsPerSecond).toBeCloseTo(16e6, -6);
});

it("doesn't take a pause for a steady line's end", () => {
  // Steady until 4 s, a pause of one bin, then four times as fast.
  const bins = [...seconds(100, 4), 0, ...seconds(400, 14)];
  let now = 0;
  const run = new MeasurementRun(
    "download",
    { ...sampling, warmupMs: 1000 },
    true,
    () => now,
  );
  for (const count of bins.slice(0, 9)) {
    now += 500;
    run.record({ workerId: "w", bytes: count * 10_000, at: now });
    run.sample(now);
  }
  expect(run.stopReason).toBe(null);
});

it("leaves the silence before a stray packet out of a fast upload's receipts", () => {
  let now = 0;
  let total = 0;
  const run = new MeasurementRun("upload", sampling, true, () => now);
  // 6 Mbit/s with 10% noise until 4.5 s, then 1,440 bytes at 7.5 s.
  for (const at of [500, 1000, 1500, 2000, 2500, 3000, 3500, 4000, 4500, 7500]) {
    const startedAtMs = now;
    now = at;
    const bytes = at === 7500 ? 1440 : at % 1000 ? 412_500 : 337_500;
    const durationMs = at - startedAtMs;
    total += bytes;
    run.serverRate.record(at, total, at >= 3000);
    run.sample(at, (warmup) => ({
      phase: "upload",
      startedAtMs,
      endedAtMs: at,
      durationMs,
      bytes,
      bitsPerSecond: (bytes * 8000) / durationMs,
      warmup,
      workerBreakdown: [],
    }));
  }
  expect(run.finish().throughput.bitsPerSecond).toBeGreaterThan(5.4e6);
});

it("has no rate for a line that dies in its first bin after warmup, but for a stray packet", () => {
  let now = 0;
  const run = new MeasurementRun("download", sampling, true, () => now);
  while (now < 8000) {
    now += 100;
    const bytes = now <= 3400 ? 200_000 : now === 7500 ? 1440 : 0;
    if (bytes) run.record({ workerId: "w", bytes, at: now });
    if (now % 500 === 0) run.sample(now, undefined, false, now === 8000);
  }
  expect(run.finish().stalled).toBe(true);
});

it("times a line that dies by its arrivals, not by the bins they fall in", () => {
  let now = 0;
  const run = new MeasurementRun("upload", sampling, true, () => now);
  // 12 Mbit/s in a burst every 600 ms.
  while (now < 8000) {
    now += 100;
    if (now % 600 === 0 && now < 5000)
      run.record({ workerId: "w", bytes: 9e5, at: now });
    if (now % 500 === 0) run.sample(now, undefined, false, now === 8000);
  }
  expect(run.finish().throughput.bitsPerSecond).toBeCloseTo(12e6, -5);
});

it("keeps the one burst that carried nearly all of a download", () => {
  let now = 0;
  const short = { ...sampling, warmupMs: 500 };
  const run = new MeasurementRun("download", short, true, () => now);
  while (now < 8000) {
    now += 500;
    const bytes = now === 500 ? 4 : now === 2000 ? 5e6 : 0;
    if (bytes) run.record({ workerId: "w", bytes, at: now });
    run.sample(now, undefined, false, now === 8000);
  }
  // 5 MB in the 1.5 s from the first arrival after warmup to the last.
  expect(run.finish().throughput.bitsPerSecond).toBeCloseTo(26.67e6, -5);
});

it("keeps the rate of a line that dies in its first bin after warmup", () => {
  let now = 0;
  const run = new MeasurementRun("download", sampling, true, () => now);
  run.line = { ...run.line, queueMs: 60 };
  while (!run.stopReason) {
    now += 100;
    // 32 Mbit/s, then 16.
    const bytes = now <= 1000 ? 400_000 : now <= 3400 ? 200_000 : 0;
    if (bytes) run.record({ workerId: "w", bytes, at: now });
    if (now % 500) continue;
    const ended = run.extendedAt === null && now >= 8000 && !run.extend(now);
    run.sample(now, undefined, false, ended || run.settled);
  }
  const { throughput, stalled } = run.finish();
  expect(stalled).toBe(false);
  expect(throughput.bitsPerSecond).toBeCloseTo(16e6, -5);
});

it("runs past a gradual fall that fills a queue, to the rate it settles at", () => {
  const slope = Array.from({ length: 12 }, (_, i) => 240 - 10 * i);
  const bins = [20, ...seconds(250, 1.5), ...slope, ...seconds(125, 14)];
  expect(runLine(bins, { queueMs: 55 }).mbps).toBeCloseTo(20, 1);
});

it("doesn't take a worker that joins late for a rise", () => {
  const bins = [20, ...seconds(50, 2), ...seconds(100, 14)];
  expect(runLine(bins, {}, "download", 2500).changing).toBe(false);
});

it("keeps a policer's burst out of the rate: its fall fills no queue", () => {
  const bins = [150, ...seconds(290, 2), ...seconds(96, 12)];
  // The most that recorded policed or lossy lines added.
  expect(runLine(bins, { queueMs: 23 })).toEqual({
    changing: false,
    seconds: 8,
    mbps: 15.36,
  });
});

it.each([
  [110, false],
  [120, true],
])("takes a rise to %i% for a change of the line: %s", (to, changes) => {
  const bins = [20, ...seconds(100, 3), ...seconds(to, 16)];
  expect(runLine(bins).changing).toBe(changes);
});

it("takes a late delivery for what it is, not a rise", () => {
  // Recorded at 8 Mbit/s: a quarter of one 500 ms bin arrived in the next.
  const bins = [51, 50, 50, 37, 63, 50, 50, 50, 50, 50, 50];
  expect(runLine(bins, { queueMs: 118 }).changing).toBe(false);
});

// Server bins of `ms` each on a path, starting `lateMs` after the first byte.
function serverBins(
  phase: "download" | "upload",
  idleRttMs: number,
  rates: number[],
  ms: number,
  lateMs = 0,
  minMeasuredMs = sampling.minMeasuredMs,
) {
  let now = 0;
  const path = samplingForPath({ ...sampling, minMeasuredMs }, idleRttMs);
  const run = new MeasurementRun(phase, path, true, () => now);
  run.line = { ...run.line, idleRttMs };
  now = lateMs;
  for (const mbps of rates) {
    const startedAtMs = now;
    now += ms;
    run.sample(now, () => ({
      phase,
      startedAtMs,
      endedAtMs: now,
      durationMs: ms,
      bytes: mbps * 125 * ms,
      bitsPerSecond: mbps * 1e6,
      warmup: now <= 3100,
      workerBreakdown: [],
    }));
  }
  return run.finish().changing;
}

it("measures slow start in time when receipts merge a long path's bins", () => {
  // 150 ms idle: 302 ms bins, but receipts arrive in 700 ms steps.
  expect(serverBins("download", 151, [4, 4, 4, 10, 10, 10, 10, 10], 700)).toBe(true);
});

it("keeps a fast download whose byte limit lands just after warmup", () => {
  // The last receipt, taken 100 ms after warmup, still ends inside it.
  let now = 0;
  const run = new MeasurementRun("download", sampling, true, () => now);
  for (const at of [500, 1000, 1500, 2000, 2500, 3000, 3100]) {
    const startedAtMs = Math.max(0, now - 200);
    const endedAtMs = at - 200;
    const durationMs = endedAtMs - startedAtMs;
    now = at;
    const bin = { startedAtMs, endedAtMs, durationMs, bytes: 1e5 * durationMs };
    run.sample(
      at,
      (warmup) => ({
        ...bin,
        phase: "download",
        bitsPerSecond: 8e8,
        warmup,
        workerBreakdown: [],
      }),
      at === 3100,
    );
  }
  const { stopReason, stalled, throughput } = run.finish();
  expect({ stopReason, stalled }).toEqual({ stopReason: "dataLimit", stalled: false });
  expect(throughput.bitsPerSecond).toBeCloseTo(8e8, -3);
});

it("sees a rise that a longer minimum measuring time covers", () => {
  const rises = [8, 8, 8, 8, 8, 8, ...seconds(16, 5)];
  expect(serverBins("download", 20, rises, 500, 0, 4000)).toBe(true);
});

it("gives slow start ten round trips", () => {
  const climb = [5, 15, 30, 45, 60, 60, 60, 60, 60, 60];
  expect(serverBins("download", 200, climb, 500)).toBe(false);
});

it("doesn't take a slow upload's lumps for a change", () => {
  const lumps = [2, 2, 2, 2, 2, 2, 3, 3, 3, 3, 3, 3];
  expect(serverBins("upload", 20, lumps, 500)).toBe(false);
});

it("starts slow start at an upload's first receipt, not its first byte", () => {
  // Recorded on a steady 400/40 line at 95 ms.
  const climb = [8, 28, 36, 38, 38, 38, 38, 38, 38, 38];
  expect(serverBins("upload", 95, climb, 500, 900)).toBe(false);
});

it("keeps socket buffers filling out of a browser-counted upload on a changing line", () => {
  const bins = [...seconds(300, 2), ...seconds(100, 14)];
  const { mbps, seconds: ran } = runLine(bins, { told: true }, "upload");
  expect(mbps).toBeCloseTo(16, 1);
  expect(ran).toBe(11.5);
});

it("runs a flat phase on when the other direction showed a change", () => {
  const flat = [20, ...seconds(100, 14)];
  expect(runLine(flat).seconds).toBe(4.5);
  expect(runLine(flat, { told: true })).toMatchObject({
    changing: true,
    seconds: 11.5,
  });
});

it("counts a failed worker's answers over the whole time, not up to its last one", () => {
  const uploads = new ConfirmedUploads(new ArrivalRate(), 500);
  for (const id of ["a", "b", "never"]) uploads.sent(id);
  // Two workers share 1 Mbit/s until one fails at 2 s; the other gets it all.
  uploads.answered("a", 2000, 125_000);
  uploads.answered("b", 2000, 125_000);
  expect(uploads.answeredRate(0)).toBeNull();
  uploads.failed("a");
  uploads.failed("never");
  uploads.answered("b", 8000, 750_000);
  expect(uploads.answeredRate(0)).toBe(1_000_000);
});
