import assert from "node:assert";
import {it} from "vitest";
import {chord, chordDirected} from "d3-chord";
import {assertInDelta} from "./asserts.js";

// Deliberately asymmetric: each node pair has distinct end weights, and no
// pair's combined weight coincides with any single end weight. Ordering by the
// two-end sum is therefore distinguishable from ordering by either single end.
const weightedMatrix = [
  [ 0, 28, 25,  7],
  [24,  0,  9, 12],
  [29, 17,  0, 23],
  [30, 22, 19,  0]
];

const tau = 2 * Math.PI;

// Relationships are identified by the original unordered node pair, exactly as
// business code would recognize them regardless of ribbon draw order.
function pairKey(c) {
  const i = c.source.index;
  const j = c.target.index;
  return i < j ? `${i}-${j}` : `${j}-${i}`;
}

// The public sortChords semantics: compare the combined weight of both ends.
function pairWeight(c) {
  return c.source.value + c.target.value;
}

// From http://mkweb.bcgsc.ca/circos/guide/tables/
const matrix = [
  [11975,  5871, 8916, 2868],
  [ 1951, 10048, 2060, 6171],
  [ 8010, 16145, 8090, 8045],
  [ 1013,   990,  940, 6907]
];

it("chord() has the expected defaults", () => {
  const c = chord();
  assert.strictEqual(c.padAngle(), 0);
  assert.strictEqual(c.sortGroups(), null);
  assert.strictEqual(c.sortSubgroups(), null);
  assert.strictEqual(c.sortChords(), null);
  const chords = c(matrix);
  assertInDelta(chords.groups, [
    {index: 0, startAngle: 0.0000000, endAngle: 1.8617078, value: 29630},
    {index: 1, startAngle: 1.8617078, endAngle: 3.1327961, value: 20230},
    {index: 2, startAngle: 3.1327961, endAngle: 5.6642915, value: 40290},
    {index: 3, startAngle: 5.6642915, endAngle: 6.2831853, value:  9850}
  ]);
  assertInDelta(chords, [
    {
      source: {index: 0, startAngle: 0.0000000, endAngle: 0.7524114, value: 11975},
      target: {index: 0, startAngle: 0.0000000, endAngle: 0.7524114, value: 11975}
    }, {
      source: {index: 0, startAngle: 0.7524114, endAngle: 1.1212972, value:  5871},
      target: {index: 1, startAngle: 1.8617078, endAngle: 1.9842927, value:  1951}
    }, {
      source: {index: 0, startAngle: 1.1212972, endAngle: 1.6815060, value:  8916},
      target: {index: 2, startAngle: 3.1327961, endAngle: 3.6360793, value:  8010}
    }, {
      source: {index: 0, startAngle: 1.6815060, endAngle: 1.8617078, value:  2868},
      target: {index: 3, startAngle: 5.6642915, endAngle: 5.7279402, value:  1013}
    }, {
      source: {index: 1, startAngle: 1.9842927, endAngle: 2.6156272, value: 10048},
      target: {index: 1, startAngle: 1.9842927, endAngle: 2.6156272, value: 10048}
    }, {
      source: {index: 2, startAngle: 3.6360793, endAngle: 4.6504996, value: 16145},
      target: {index: 1, startAngle: 2.6156272, endAngle: 2.7450608, value:  2060}
    }, {
      source: {index: 1, startAngle: 2.7450608, endAngle: 3.1327961, value:  6171},
      target: {index: 3, startAngle: 5.7279402, endAngle: 5.7901437, value:   990}
    }, {
      source: {index: 2, startAngle: 4.6504996, endAngle: 5.1588092, value:  8090},
      target: {index: 2, startAngle: 4.6504996, endAngle: 5.1588092, value:  8090}
    }, {
      source: {index: 2, startAngle: 5.1588092, endAngle: 5.6642915, value:  8045},
      target: {index: 3, startAngle: 5.7901437, endAngle: 5.8492056, value:   940}
    }, {
      source: {index: 3, startAngle: 5.8492056, endAngle: 6.2831853, value:  6907},
      target: {index: 3, startAngle: 5.8492056, endAngle: 6.2831853, value:  6907}
    }
  ]);
});

it("chord.padAngle(angle) sets the pad angle", () => {
  const c = chord().sortSubgroups(function(a, b) { return b - a; });
  assert.strictEqual(c.padAngle(0.05), c);
  assert.strictEqual(c.padAngle(), 0.05);
  const chords = c(matrix);
  assertInDelta(chords.groups, [
    {index: 0, startAngle: 0.0000000, endAngle: 1.80244780, value: 29630},
    {index: 1, startAngle: 1.8524478, endAngle: 3.08307619, value: 20230},
    {index: 2, startAngle: 3.1330761, endAngle: 5.58399155, value: 40290},
    {index: 3, startAngle: 5.6339915, endAngle: 6.23318530, value:  9850}
  ]);
  assertInDelta(chords, [
    {
      source: {index: 0, startAngle: 0.0000000, endAngle: 0.7284614, value: 11975},
      target: {index: 0, startAngle: 0.0000000, endAngle: 0.7284614, value: 11975}
    }, {
      source: {index: 0, startAngle: 1.2708382, endAngle: 1.6279820, value:  5871},
      target: {index: 1, startAngle: 2.9643932, endAngle: 3.0830761, value:  1951}
    }, {
      source: {index: 0, startAngle: 0.7284614, endAngle: 1.2708382, value:  8916},
      target: {index: 2, startAngle: 5.0967284, endAngle: 5.5839915, value:  8010}
    }, {
      source: {index: 0, startAngle: 1.6279820, endAngle: 1.8024478, value:  2868},
      target: {index: 3, startAngle: 6.0541571, endAngle: 6.1157798, value:  1013}
    }, {
      source: {index: 1, startAngle: 1.8524478, endAngle: 2.4636862, value: 10048},
      target: {index: 1, startAngle: 1.8524478, endAngle: 2.4636862, value: 10048}
    }, {
      source: {index: 2, startAngle: 3.1330761, endAngle: 4.1152064, value: 16145},
      target: {index: 1, startAngle: 2.8390796, endAngle: 2.9643932, value:  2060}
    }, {
      source: {index: 1, startAngle: 2.4636862, endAngle: 2.8390796, value:  6171},
      target: {index: 3, startAngle: 6.1157798, endAngle: 6.1760033, value:   990}
    }, {
      source: {index: 2, startAngle: 4.1152064, endAngle: 4.6073361, value:  8090},
      target: {index: 2, startAngle: 4.1152064, endAngle: 4.6073361, value:  8090}
    }, {
      source: {index: 2, startAngle: 4.6073361, endAngle: 5.0967284, value:  8045},
      target: {index: 3, startAngle: 6.1760033, endAngle: 6.2331853, value:   940}
    }, {
      source: {index: 3, startAngle: 5.6339915, endAngle: 6.0541571, value:  6907},
      target: {index: 3, startAngle: 5.6339915, endAngle: 6.0541571, value:  6907}
    }
  ]);
});

it("chord.sortChords(compare) orders the returned chords by the combined weight of both ends", () => {
  const seen = [];
  const compare = (a, b) => {
    seen.push(a, b);
    return b - a;
  };
  const c = chord().sortChords(compare);
  const chords = c(weightedMatrix);

  // Every relationship keeps its original node-pair identity, and the output
  // order follows the two-end sum — not either end alone.
  assert.deepStrictEqual(chords.map(pairKey), [
    "0-2", "0-1", "2-3", "0-3", "1-3", "1-2"
  ]);
  assert.deepStrictEqual(chords.map(pairWeight), [54, 52, 42, 37, 34, 26]);

  // Independently computed single-end orders, for contrast.
  const base = chord()(weightedMatrix);
  assert.deepStrictEqual(
    [...base].sort((a, b) => b.source.value - a.source.value).map(pairKey),
    ["0-3", "0-2", "0-1", "2-3", "1-3", "1-2"]
  );
  assert.deepStrictEqual(
    [...base].sort((a, b) => b.target.value - a.target.value).map(pairKey),
    ["0-2", "0-1", "2-3", "1-3", "1-2", "0-3"]
  );

  // The comparator receives the two-end sums, and never a single end weight:
  // no end value in this matrix coincides with any pair's combined weight.
  const weights = new Set(chords.map(pairWeight));
  const ends = new Set(chords.flatMap(c => [c.source.value, c.target.value]));
  assert.ok(seen.length > 0);
  assert.ok(seen.every(v => !ends.has(v)), "comparator must not receive a single-end weight");
  for (const w of weights) assert.ok(seen.includes(w), "comparator must see every pair weight");
  for (const v of seen) assert.ok(weights.has(v), "comparator received a non-pair weight");

  // The getter round-trips the user comparator, not the internal wrapper.
  assert.strictEqual(c.sortChords(), compare);
});

it("chord.sortChords(compare) does not change group spans or endpoint geometry", () => {
  const base = chord()(weightedMatrix);
  const asc = chord().sortChords((a, b) => a - b)(weightedMatrix);
  const desc = chord().sortChords((a, b) => b - a)(weightedMatrix);

  // Reversing the comparator reverses the draw order only.
  assert.deepStrictEqual(asc.map(pairKey), [
    "1-2", "1-3", "0-3", "2-3", "0-1", "0-2"
  ]);
  assert.deepStrictEqual(desc.map(pairKey), [
    "0-2", "0-1", "2-3", "0-3", "1-3", "1-2"
  ]);
  assert.deepStrictEqual(desc.map(pairKey), [...asc.map(pairKey)].reverse());

  // Group spans are identical regardless of the chord sorting configuration.
  assert.deepStrictEqual(desc.groups, base.groups);
  assert.deepStrictEqual(asc.groups, base.groups);

  // Group spans are still proportional to their total weight and tile [0, 2π).
  const total = weightedMatrix.reduce((sum, row) => sum + row.reduce((a, b) => a + b, 0), 0);
  const k = tau / total;
  let angle = 0;
  for (const group of desc.groups) {
    assertInDelta(group.startAngle, angle);
    angle = group.endAngle;
    assertInDelta(group.endAngle - group.startAngle, group.value * k);
  }
  assertInDelta(angle, tau);

  // Every relationship's two ends sit at exactly the same slot as before.
  // This fails if draw order is (mis)used to assign geometry: the sorted first
  // chord here does not start at zero, and its source slot is 105k wide.
  const endpoints = chords => new Map(chords.map(c => [pairKey(c), [c.source, c.target]]));
  assert.deepStrictEqual(endpoints(desc), endpoints(base));
  assert.deepStrictEqual(endpoints(asc), endpoints(base));

  const first = desc[0];
  assert.strictEqual(pairKey(first), "0-2");
  assertInDelta(first.source.startAngle, 105 * k);
  assertInDelta(first.source.endAngle, 134 * k);
  assertInDelta(first.target.startAngle, 28 * k);
  assertInDelta(first.target.endAngle, 53 * k);

  // Every endpoint remains attached to its own group and keeps its weight.
  const byIndex = new Map(desc.groups.map(g => [g.index, g]));
  for (const chord of desc) {
    for (const end of [chord.source, chord.target]) {
      const group = byIndex.get(end.index);
      assert.ok(end.startAngle >= group.startAngle - 1e-9);
      assert.ok(end.endAngle <= group.endAngle + 1e-9);
      assertInDelta(end.endAngle - end.startAngle, end.value * k);
    }
  }
});

it("chordDirected().sortChords(compare) preserves directed relationship identity and geometry", () => {
  const key = c => `${c.source.index}-${c.target.index}`;
  const base = chordDirected()(weightedMatrix);
  const desc = chordDirected().sortChords((a, b) => b - a)(weightedMatrix);

  // Directed relationships are identified by their ordered node pair.
  assert.deepStrictEqual(desc.map(key), [
    "3-0", "2-0", "0-1", "0-2", "1-0", "2-3",
    "3-1", "3-2", "2-1", "1-3", "1-2", "0-3"
  ]);
  assert.deepStrictEqual(desc.map(c => c.source.value + c.target.value), [
    60, 58, 56, 50, 48, 46, 44, 38, 34, 24, 18, 14
  ]);

  // Sorting the returned array leaves the circular layout untouched.
  assert.deepStrictEqual(desc.groups, base.groups);
  const endpoints = chords => new Map(chords.map(c => [key(c), [c.source, c.target]]));
  assert.deepStrictEqual(endpoints(desc), endpoints(base));

  // The first drawn ribbon is not the first laid-out one.
  const first = desc[0];
  assert.notStrictEqual(first.source.index, 0);
  assertInDelta(first.target.startAngle, 0);
});
