// Differential test (a test, not a proof): runs the Lean Float model
// (`lake exe comet-model`) and the real TypeScript on the same seeded inputs and
// fails on any bit-level mismatch. It is the link between the proved Lean model
// and the shipped code. Run through run.mjs, or:
//   node --experimental-transform-types --no-warnings formal/lean/differential.mjs [--seed N] [--cases N]
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { registerHooks } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

const here = dirname(fileURLToPath(import.meta.url));
const coreSrc = join(here, "../../packages/core/src");
const modelExe = join(here, ".lake/build/bin/comet-model");

// The core sources use extensionless relative imports; resolve them to .ts.
registerHooks({
  resolve(specifier, context, next) {
    if (specifier.startsWith(".") && !/\.[cm]?[jt]s$/.test(specifier)) {
      for (const suffix of [".ts", "/index.ts"]) {
        const url = new URL(specifier + suffix, context.parentURL);
        if (existsSync(fileURLToPath(url))) return next(url.href, context);
      }
    }
    return next(specifier, context);
  },
});
const load = (path) => import(pathToFileURL(join(coreSrc, path)).href);
const { percentile, percentileFromSorted } = await load("sampling/percentile.ts");
const { assessRates } = await load("sampling/steadyState.ts");
const { bitsPerSecond } = await load("sampling/sampleCollector.ts");
const { ArrivalRate, finalBitsPerSecond } = await load("sampling/windows.ts");
const { aggregateLatency } = await load("latency/latencyProbe.ts");
const { gradeBufferbloat } = await load("results/bufferbloat.ts");

const { values: args } = parseArgs({
  // A fixed default seed keeps `pnpm check` reproducible; pass --seed to explore.
  options: {
    seed: { type: "string", default: "1" },
    cases: { type: "string", default: "400" },
  },
});
const seed = Number(args.seed);
const casesPerKind = Number(args.cases);

// mulberry32
let state = seed >>> 0;
function random() {
  state = (state + 0x6d2b79f5) >>> 0;
  let t = state;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
const int = (lo, hi) => lo + Math.floor(random() * (hi - lo + 1));
const pick = (items) => items[int(0, items.length - 1)];
const chance = (p) => random() < p;

const SPECIAL = [
  0,
  -0,
  1,
  -1,
  0.1,
  0.5,
  2 ** 53,
  5e-324,
  1e-300,
  1e308,
  Infinity,
  -Infinity,
  NaN,
];
const PERCENTS = [
  -10,
  -0,
  0,
  0.5,
  25,
  50,
  75,
  90,
  95,
  99,
  100,
  150,
  Infinity,
  -Infinity,
  NaN,
];

function number({ nan = true, special = 0.1 } = {}) {
  if (chance(special)) {
    const v = pick(SPECIAL);
    return Number.isNaN(v) && !nan ? 0 : v;
  }
  return pick([
    () => int(-5, 20),
    () => random() * 1000,
    () => (random() - 0.3) * 1e9,
    () => int(0, 3) * 0.25,
  ])();
}
const percent = () => (chance(0.5) ? pick(PERCENTS) : random() * 100);

/** A rate series shaped like real phases: ramps, idle starts, bursts, oscillation. */
function rateSeries(n) {
  const plateau = pick([1e5, 2.5e6, 4e7, 9.4e8]);
  const shape = pick([
    "flat",
    "ramp",
    "idleStart",
    "sparse",
    "oscillate",
    "burst",
    "fade",
    "random",
  ]);
  return Array.from({ length: n }, (_, i) => {
    const noise = 1 + (random() - 0.5) * pick([0.02, 0.2, 0.6]);
    switch (shape) {
      case "ramp":
        return plateau * Math.min(1, 2 ** (i - 4)) * noise;
      case "idleStart":
        return i < int(1, 4) ? 0 : plateau * noise;
      case "sparse":
        return chance(0.4) ? 0 : plateau * noise;
      case "oscillate":
        return plateau * (i % 2 === 0 ? 1.6 : 0.4) * noise;
      case "burst":
        return plateau * (i < 3 ? 4 : 1) * noise;
      case "fade":
        return i === Math.floor(n / 2) ? plateau * 0.01 : plateau * noise;
      case "random":
        return chance(0.1) ? number() : plateau * random();
      default:
        return plateau * noise;
    }
  });
}

// ---- encoding shared with Main.lean -------------------------------------
const view = new DataView(new ArrayBuffer(8));
function hex(x) {
  view.setFloat64(0, x);
  return view.getBigUint64(0).toString(16).padStart(16, "0");
}
const opt = (x) => (x === null ? "-" : hex(x));
/** NaN payloads differ across runtimes; every NaN counts as the same value. */
const canonical = (line) =>
  line.replace(/\b[0-9a-f]{16}\b/g, (token) => {
    view.setBigUint64(0, BigInt(`0x${token}`));
    return Number.isNaN(view.getFloat64(0)) ? "nan" : token;
  });

// ---- case generators: each returns [request, expected TS output] ---------
const kinds = {
  percentile() {
    const n = chance(0.1) ? int(65, 200) : int(0, 64);
    // Above 64 values the TS uses the engine sort, which is unspecified with NaN.
    const xs = Array.from({ length: n }, () => number({ nan: n <= 64 }));
    const p = percent();
    return [`P ${n} ${xs.map(hex).join(" ")} ${hex(p)}`, hex(percentile(xs, p))];
  },
  percentileFromSorted() {
    const xs = Array.from({ length: int(0, 30) }, () => number());
    if (chance(0.8)) xs.sort((a, b) => a - b);
    const p = percent();
    return [
      `F ${xs.length} ${xs.map(hex).join(" ")} ${hex(p)}`,
      hex(percentileFromSorted(xs, p)),
    ];
  },
  aggregateLatency() {
    const samples = Array.from({ length: int(0, 40) }, () => ({
      phase: "idle",
      startedAtMs: 0,
      endedAtMs: 0,
      ok: chance(0.85),
      latencyMs: chance(0.9) ? random() * 300 : number(),
    }));
    const r = aggregateLatency(samples);
    const request = `L ${samples.length} ${samples.map((s) => `${s.ok ? 1 : 0} ${hex(s.latencyMs)}`).join(" ")}`;
    const fields = [
      r.meanMs,
      r.medianMs,
      r.iqmMs,
      r.minMs,
      r.maxMs,
      r.p95Ms,
      r.jitterMs,
    ];
    return [request, fields.map(opt).join(" ")];
  },
  gradeBufferbloat() {
    const median = () =>
      chance(0.2)
        ? null
        : pick([
            () => random() * 400,
            () => pick([0, 30, 60, 100, 200, -5, NaN, Infinity]),
          ])();
    const idle = median();
    const down = median();
    const up = median();
    const asResult = (medianMs) => (medianMs === null ? null : { medianMs });
    const r = gradeBufferbloat({
      idle: asResult(idle),
      underDownloadLoad: asResult(down),
      underUploadLoad: asResult(up),
    });
    const direction = (d) =>
      d === null
        ? ["-", "-", "-"]
        : [hex(d.loadedLatencyMs), hex(d.addedLatencyMs), d.grade];
    const out = [
      opt(r.idleLatencyMs),
      opt(r.loadedLatencyMs),
      opt(r.addedLatencyMs),
      r.grade ?? "-",
    ];
    return [
      `B ${opt(idle)} ${opt(down)} ${opt(up)}`,
      [...out, ...direction(r.download), ...direction(r.upload)].join(" "),
    ];
  },
  arrivalRate() {
    const firstAt = random() * 5000;
    const lastAt = firstAt + pick([0, random() * 8000]);
    const firstBytes = int(0, 10000000);
    const lastBytes = firstBytes + int(0, 1000000000);
    const rate = new ArrivalRate();
    rate.record(firstAt, firstBytes);
    rate.record(lastAt, lastBytes);
    return [
      `A ${[firstBytes, lastBytes, firstAt, lastAt].map(hex).join(" ")}`,
      opt(rate.bitsPerSecond),
    ];
  },
  // The plain rate reads only the first reading, measured or not, and the last.
  plainRate() {
    const firstAt = random() * 5000;
    const lastAt = firstAt + pick([0, random() * 8000]);
    const firstBytes = int(0, 10000000);
    const lastBytes = firstBytes + int(0, 1000000000);
    const rate = new ArrivalRate(pick([0, 500, 1500]));
    const between = Array.from({ length: lastAt > firstAt ? int(0, 4) : 0 }, () => [
      firstAt + random() * (lastAt - firstAt),
      int(firstBytes, lastBytes),
    ]).toSorted(([a], [b]) => a - b);
    // Lead-in readings before the window come first; the rest are measured.
    const leadIn = int(0, between.length + 1);
    rate.record(firstAt, firstBytes, leadIn === 0);
    let bytes = firstBytes;
    for (const [i, [at, total]] of between.entries()) {
      bytes = Math.max(bytes, total);
      rate.record(at, bytes, i + 1 >= leadIn);
    }
    rate.record(lastAt, lastBytes);
    return [
      `A ${[firstBytes, lastBytes, firstAt, lastAt].map(hex).join(" ")}`,
      opt(rate.plainBitsPerSecond),
    ];
  },
  assessRates() {
    const warmup = int(0, 6);
    const config = {
      minMeasuredMs: pick([500, 1500, 3000]),
      tolerance: pick([0.007, 0.02, 0]),
      stableBins: int(3, 5),
    };
    const samples = rateSeries(int(0, 30)).map((bps, i) => {
      const durationMs = pick([500, 500, random() * 600 + 1]);
      const bytes = Math.max(0, Math.round((bps * durationMs) / 8000));
      return {
        durationMs,
        bytes,
        warmup: i < warmup,
        bitsPerSecond: bitsPerSecond(bytes, durationMs),
      };
    });
    const data = samples.map((s) =>
      [hex(s.bytes), hex(s.durationMs), Number(s.warmup)].join(" "),
    );
    return [
      [
        "S",
        hex(config.minMeasuredMs),
        hex(config.tolerance),
        config.stableBins,
        samples.length,
        ...data,
      ].join(" "),
      [hex(finalBitsPerSecond(samples)), assessRates(samples, config) ?? "-"].join(" "),
    ];
  },
};

// ---- run ------------------------------------------------------------------
if (!existsSync(modelExe)) {
  console.error(
    `differential: ${modelExe} is missing; run \`lake build\` in formal/lean first.`,
  );
  process.exit(1);
}
const cases = Object.entries(kinds).flatMap(([kind, generate]) =>
  Array.from({ length: casesPerKind }, () => [kind, ...generate()]),
);
const run = spawnSync(modelExe, {
  input: cases.map(([, request]) => request).join("\n") + "\n",
  maxBuffer: 1 << 30,
});
if (run.status !== 0) {
  console.error(`differential: comet-model exited with ${run.status}\n${run.stderr}`);
  process.exit(1);
}
const outputs = run.stdout.toString().split("\n");
const mismatches = cases.filter(
  ([, , expected], i) => canonical(outputs[i] ?? "") !== canonical(expected),
);
for (const [kind, request, expected] of mismatches.slice(0, 5)) {
  console.error(
    `MISMATCH ${kind}\n  request: ${request}\n  ts:      ${expected}\n  lean:    ${outputs[cases.findIndex((c) => c[1] === request)]}`,
  );
}
const perKind = Object.keys(kinds)
  .map((kind) => `${kind} ${casesPerKind}`)
  .join(", ");
console.log(
  `differential test (seed ${seed}): ${cases.length - mismatches.length}/${cases.length} cases match [${perKind}]`,
);
process.exit(mismatches.length === 0 ? 0 : 1);
