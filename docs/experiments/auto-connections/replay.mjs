import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

function rows(filename) {
  const [header, ...lines] = readFileSync(new URL(filename, import.meta.url), "utf8")
    .trimEnd()
    .split("\n");
  const names = header.split("\t");
  return lines.map((line) => {
    const values = line.split("\t");
    assert.equal(values.length, names.length);
    return Object.fromEntries(names.map((name, i) => [name, values[i]]));
  });
}

// V5 keeps v4's first gate and opens every remaining origin in one step.
// The probe inputs already exclude the first RTT and any partial receipt.
function qualifies({ tick, rtt, ms, bytes }) {
  return (
    Number(tick) >= 1000 &&
    Number(tick) < 3000 &&
    Number(ms) >= Math.max(500, 2 * rtt) &&
    (8 * bytes) / (1000 * ms) >= Math.max(16, 0.2 * rtt)
  );
}

const probes = Object.groupBy(rows("probes.tsv"), (r) =>
  [r.cell, r.phase, r.rep].join(" "),
);
assert.equal(Object.keys(probes).length, 36);
const fixed = rows("fixed.tsv");
assert.equal(fixed.length, 72);
for (const cell of new Set(fixed.map((r) => r.cell))) {
  for (const phase of ["download", "upload"]) {
    for (const mode of ["8", "16", "32", "v5-16", "v5-32"]) {
      const trials = ["1", "2", "3"].map((rep) => {
        const eligible = probes[[cell, phase, rep].join(" ")].find(qualifies);
        const workers = mode.startsWith("v5-")
          ? eligible
            ? mode.slice(3)
            : "8"
          : mode;
        const row = fixed.find(
          (r) => r.cell === cell && r.rep === rep && r.workers === workers,
        );
        assert.ok(row);
        return row;
      });
      const pass = trials.every((r) => Math.abs(r[phase] / r.link - 1) <= 0.05);
      const mbps = trials.reduce((sum, r) => sum + Number(r[phase]), 0) / 3;
      console.log(
        cell,
        phase,
        mode,
        trials.map((r) => r.workers).join(","),
        mbps.toFixed(2),
        pass ? "pass" : "miss",
      );
    }
  }
}

// V4 and v5 have identical trajectories until the first expansion. When v4
// never expanded, its actual rate applies. Otherwise use the paired fixed
// observation as a proxy for 32, which omits the cost of delayed starts.
function source(row, mode) {
  if (mode === "v5") return row.workers === "8" ? "auto" : "fixed";
  return mode;
}

const matrix = rows("matrix.tsv");
const all = Object.groupBy(matrix, (r) => [r.cell, r.phase].join(" "));
const groups = Object.fromEntries(
  Object.entries(all).filter(([, group]) => group.length === 3),
);
assert.equal(Object.keys(all).length, 72);
assert.equal(Object.keys(groups).length, 52);
for (const group of Object.values(groups)) {
  assert.deepEqual(
    group.map((r) => r.rep),
    ["1", "2", "3"],
  );
}
for (const reference of ["Link", "P8"]) {
  function passes(group, mode) {
    return group.every((row) => {
      const prefix = source(row, mode);
      return Math.abs(row[prefix + "Mbps"] / row[prefix + reference] - 1) <= 0.05;
    });
  }
  for (const mode of ["fixed", "auto", "v5"]) {
    const gained = [];
    const lost = [];
    let count = 0;
    for (const [name, group] of Object.entries(groups)) {
      const pass = passes(group, mode);
      if (pass) count++;
      if (pass !== passes(group, "fixed")) (pass ? gained : lost).push(name);
    }
    console.log(reference, mode, count, { gained, lost });
  }
}
