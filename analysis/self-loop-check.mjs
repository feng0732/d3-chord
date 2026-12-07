// Self-loop contract probe for chord-self-loop.md
// Run: node analysis/self-loop-check.js
// Imports the layout directly (chord.js only depends on math.js).
import assert from "node:assert/strict";
import chordFactory, {chordDirected} from "../src/chord.js";
import ribbon from "../src/ribbon.js";

const chord = chordFactory; // default export = chord() with directed=false, transpose=false

const TAU = Math.PI * 2;
const f = (x) => (x === undefined || Number.isNaN(x) ? "NaN" : Number(x).toFixed(12));

const rowSums = (m) => m.map((row) => row.reduce((a, b) => a + b, 0));
const total = (m) => m.reduce((a, row) => a + row.reduce((x, y) => x + y, 0), 0);

// Expected unordered-pair key set under the default (undirected) chord():
// one chord per unordered {i,j} (i<=j) with at least one nonzero direction.
function expectedKeys(m) {
  const n = m.length;
  const keys = [];
  for (let i = 0; i < n; ++i) {
    for (let j = i; j < n; ++j) {
      if (m[i][j] !== 0 || m[j][i] !== 0) keys.push(`${i}-${j}`);
    }
  }
  return keys.sort();
}

const keyOf = (c) => {
  const a = c.source.index;
  const b = c.target.index;
  return `${Math.min(a, b)}-${Math.max(a, b)}`;
};
const actualKeys = (cs) => cs.map(keyOf).sort();

// Sum of unique endpoint wedge widths that live inside each group.
function wedgeLedger(cs, n) {
  const widths = new Array(n).fill(0);
  for (const c of cs) {
    const seen = new Set();
    for (const ep of [c.source, c.target]) {
      if (seen.has(ep)) continue; // self-loop aliases source === target
      seen.add(ep);
      widths[ep.index] += ep.endAngle - ep.startAngle;
    }
  }
  return widths;
}

// Surface G: group totals + angular spans. Diagonal counted exactly once in
// the row sum, scale K = (tau - padAngle*n) / sum(matrix).
function checkGroupLedger(m, groups, padAngle = 0) {
  const n = m.length;
  const T = total(m);
  const K = T === 0 ? NaN : (TAU - padAngle * n) / T;
  const rs = rowSums(m);
  const lines = [];
  let ok = true;
  for (let i = 0; i < n; ++i) {
    const g = groups[i];
    const span = g.endAngle - g.startAngle;
    const valueOk = g.value === rs[i];
    const spanOk = Number.isFinite(K) ? Math.abs(span - K * rs[i]) < 1e-10 : true;
    if (!valueOk || !spanOk) ok = false;
    lines.push(
      `  G${i}: value=${f(g.value)} rowSum=${f(rs[i])} ${valueOk ? "OK" : "FAIL"} | ` +
      `span=${f(span)} expected=${f(Number.isFinite(K) ? K * rs[i] : span)} ${spanOk ? "OK" : "FAIL"}`
    );
  }
  const padSum = groups.reduce((a, g) => a + (g.endAngle - g.startAngle), 0);
  const padOk = Math.abs(padSum - (TAU - padAngle * n)) < 1e-10;
  if (!padOk) ok = false;
  lines.push(`  sum(spans)=${f(padSum)} expected=${f(TAU - padAngle * n)} ${padOk ? "OK" : "FAIL"}`);
  return {ok, lines, K};
}

// Surface C: chord key set + self-loop aliasing/width + endpoint values.
function checkChordLedger(m, cs, K) {
  const exp = expectedKeys(m);
  const act = actualKeys(cs);
  const lines = [];
  let ok = JSON.stringify(exp) === JSON.stringify(act);
  lines.push(`  keys actual=[${act.join(", ")}] expected=[${exp.join(", ")}] ${ok ? "OK" : "FAIL"}`);
  lines.push(`  chord count=${cs.length} (expected ${exp.length})`);
  for (let i = 0; i < m.length; ++i) {
    if (m[i][i] === 0) continue;
    const c = cs.find((c) => keyOf(c) === `${i}-${i}`);
    if (!c) {
      ok = false;
      lines.push(`  self ${i}-${i}: MISSING from chord set FAIL`);
      continue;
    }
    const alias = c.source === c.target;
    const width = c.source.endAngle - c.source.startAngle;
    const selfOk = alias && c.source.index === i && c.source.value === m[i][i] &&
      Math.abs(width - K * m[i][i]) < 1e-10;
    if (!selfOk) ok = false;
    lines.push(
      `  self ${i}-${i}: source===target=${alias} ep=[${f(c.source.startAngle)}, ${f(c.source.endAngle)}] ` +
      `width=${f(width)} expected=${f(K * m[i][i])} v=${f(c.source.value)} ${selfOk ? "OK" : "FAIL"}`
    );
  }
  return {ok, lines};
}

// Cross-surface invariant: chord wedges partition every group span.
function checkConsistency(m, cs, groups) {
  const wl = wedgeLedger(cs, m.length);
  const lines = [];
  let ok = true;
  for (let i = 0; i < m.length; ++i) {
    const span = groups[i].endAngle - groups[i].startAngle;
    const good = Math.abs(wl[i] - span) < 1e-10;
    if (!good) ok = false;
    lines.push(`  G${i}: chord-wedge sum=${f(wl[i])} vs group span=${f(span)} ${good ? "OK" : "FAIL"}`);
  }
  return {ok, lines};
}

function dumpChords(label, out) {
  console.log(`\n[${label}] chords (output order):`);
  for (const c of out) {
    const s = c.source, t = c.target;
    console.log(
      `  key=${keyOf(c)} alias=${c.source === c.target}\n` +
      `    source: i=${s.index} v=${f(s.value)} ang=[${f(s.startAngle)}, ${f(s.endAngle)}] width=${f(s.endAngle - s.startAngle)}\n` +
      `    target: i=${t.index} v=${f(t.value)} ang=[${f(t.startAngle)}, ${f(t.endAngle)}] width=${f(t.endAngle - t.startAngle)}`
    );
  }
  console.log(`  groups:`);
  for (const g of out.groups) {
    console.log(`    G${g.index}: v=${f(g.value)} ang=[${f(g.startAngle)}, ${f(g.endAngle)}] span=${f(g.endAngle - g.startAngle)}`);
  }
}

function verifyReference(name, m, out) {
  const g = checkGroupLedger(m, out.groups);
  const c = checkChordLedger(m, out, g.K);
  const x = checkConsistency(m, out, out.groups);
  console.log(`  -- group ledger --\n${g.lines.join("\n")}`);
  console.log(`  -- chord ledger --\n${c.lines.join("\n")}`);
  console.log(`  -- wedge/span consistency --\n${x.lines.join("\n")}`);
  assert.ok(g.ok && c.ok && x.ok, `${name}: all contract surfaces must hold for the reference implementation`);
  return {g, c, x};
}

// ---------------------------------------------------------------------------
// Probe 1: minimal discriminating matrix M* = [[2,1],[0,2]]
// ingredients: two diagonal self-loops (2 each) + asymmetric pair with a
// zero reverse direction (M01=1, M10=0).
// ---------------------------------------------------------------------------
const M_STAR = [[2, 1], [0, 2]];
console.log("=== Probe 1: M* = [[2,1],[0,2]] with default chord() ===");
const outStar = chord()(M_STAR);
dumpChords("M* default", outStar);
verifyReference("M*", M_STAR, outStar);

// ---------------------------------------------------------------------------
// Probe 2: orientation-reversed asymmetry M1 = [[2,0],[1,2]]
// nonzero cross direction is M[1][0] (high index -> low index), so the
// value-based source/target swap moves the nonzero endpoint to source.
// ---------------------------------------------------------------------------
const M_REV = [[2, 0], [1, 2]];
console.log("\n=== Probe 2: M1 = [[2,0],[1,2]] (reverse asymmetry) ===");
const outRev = chord()(M_REV);
dumpChords("M1 default", outRev);
verifyReference("M1", M_REV, outRev);
const crossRev = outRev.find((c) => keyOf(c) === "0-1");
assert.equal(crossRev.source.value, 1, "after swap source must carry the nonzero M[1][0]=1 endpoint");
assert.equal(crossRev.target.value, 0, "target must be the zero-width M[0][1]=0 endpoint");
assert.equal(crossRev.source.index, 1);
assert.equal(crossRev.target.index, 0);

// ---------------------------------------------------------------------------
// Probe 3: zero diagonals, active symmetric pair MZ = [[0,1],[1,0]]
// ---------------------------------------------------------------------------
console.log("\n=== Probe 3: MZ = [[0,1],[1,0]] (zero self-loops) ===");
const MZ = [[0, 1], [1, 0]];
const outZ = chord()(MZ);
dumpChords("MZ default", outZ);
verifyReference("MZ", MZ, outZ);
assert.equal(outZ.length, 1, "zero diagonals must not produce self chords");

// ---------------------------------------------------------------------------
// Probe 4: all-zero matrix edge case
// ---------------------------------------------------------------------------
console.log("\n=== Probe 4: M0 = [[0,0],[0,0]] (all zero) ===");
const outZero = chord()([[0, 0], [0, 0]]);
console.log(`  chord count=${outZero.length}; groups=${JSON.stringify(outZero.groups.map((g) => ({...g})))}`);
console.log(`  any NaN group angles: ${outZero.groups.some((g) => Number.isNaN(g.startAngle) || Number.isNaN(g.endAngle))}`);

// ---------------------------------------------------------------------------
// Probe 5: directed mode self-loop counts the diagonal twice
// ---------------------------------------------------------------------------
console.log("\n=== Probe 5: chordDirected() on M* ===");
const outDir = chordDirected()(M_STAR);
dumpChords("M* directed", outDir);
for (const c of outDir) {
  if (keyOf(c) === "0-0") {
    assert.notEqual(c.source, c.target, "directed self-loop has two distinct endpoint objects");
    assert.equal(c.source.value, 2);
    assert.equal(c.target.value, 2);
  }
}

// ---------------------------------------------------------------------------
// Probe 6: ribbon path shapes — self-loop is a closed sector with one outer
// arc and no cross-group connector; cross chord has two arcs + connectors.
// ---------------------------------------------------------------------------
console.log("\n=== Probe 6: ribbon() path strings (radius=100, padAngle=0) ===");
const r = ribbon().radius(100);
for (const c of outStar) {
  console.log(`  key=${keyOf(c)} d=${r(c)}`);
}

// ---------------------------------------------------------------------------
// Discriminator: two plausible mutant implementations, each breaking exactly
// one contract surface while passing the other.
// ---------------------------------------------------------------------------
console.log("\n=== Discriminator on M* ===");
const {K} = checkGroupLedger(M_STAR, outStar.groups);
const rs = rowSums(M_STAR);

// Mutant A: group accounting correct (row sums incl. diagonal), but chord
// enumeration skips i===j (self-loops dropped from the chord set).
const mutantA = outStar.filter((c) => c.source !== c.target);
const aG = checkGroupLedger(M_STAR, outStar.groups);
const aC = checkChordLedger(M_STAR, mutantA, K);
console.log(`Mutant A (drop self chords):`);
console.log(`  group ledger  -> ${aG.ok ? "PASS" : "FAIL"} (groups untouched: totals + spans correct)`);
console.log(`  chord ledger  -> ${aC.ok ? "PASS" : "FAIL"}; keys=[${actualKeys(mutantA).join(", ")}] vs expected=[0-0, 0-1, 1-1]`);
assert.ok(aG.ok && !aC.ok);

// Mutant B: chord set/endpoints exactly the reference (C correct), but group
// spans are computed from off-diagonal row sums only (diagonal excluded).
const groupsBad = outStar.groups.map((g) => {
  const off = rs[g.index] - M_STAR[g.index][g.index];
  return {index: g.index, value: off, startAngle: g.startAngle, endAngle: g.startAngle + K * off};
});
const bC = checkChordLedger(M_STAR, outStar, K);
const bG = checkGroupLedger(M_STAR, groupsBad);
const bX = checkConsistency(M_STAR, outStar, groupsBad);
const wlB = wedgeLedger(outStar, 2);
console.log(`Mutant B (group span excludes diagonal):`);
console.log(`  chord ledger  -> ${bC.ok ? "PASS" : "FAIL"} (chord set/attribution/angles unchanged)`);
console.log(`  group ledger  -> ${bG.ok ? "PASS" : "FAIL"}; bad spans=[${f(groupsBad[0].endAngle - groupsBad[0].startAngle)}, ${f(groupsBad[1].endAngle - groupsBad[1].startAngle)}] vs correct=[${f(K * rs[0])}, ${f(K * rs[1])}]`);
console.log(`  consistency   -> ${bX.ok ? "PASS" : "FAIL"}; chord wedges=[${f(wlB[0])}, ${f(wlB[1])}] vs declared spans=[${f(groupsBad[0].endAngle - groupsBad[0].startAngle)}, ${f(groupsBad[1].endAngle - groupsBad[1].startAngle)}]`);
assert.ok(bC.ok && !bG.ok && !bX.ok);

console.log("\nALL ASSERTIONS PASSED");
