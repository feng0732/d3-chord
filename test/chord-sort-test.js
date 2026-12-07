import assert from "node:assert";
import {it} from "vitest";
import {chord, chordDirected} from "d3-chord";
import {assertInDelta} from "./asserts.js";

const tau = 2 * Math.PI;

// From http://mkweb.bcgsc.ca/circos/guide/tables/
const matrix = [
  [11975,  5871, 8916, 2868],
  [ 1951, 10048, 2060, 6171],
  [ 8010, 16145, 8090, 8045],
  [ 1013,   990,  940, 6907]
];

// A directed matrix has a zero diagonal: a node has no relation to itself.
const directedMatrix = [
  [   0, 5871, 8916, 2868],
  [1951,    0, 2060, 6171],
  [8010, 16145,    0, 8045],
  [1013,   990,  940,    0]
];

const ascending = (a, b) => a - b;
const descending = (a, b) => b - a;

// An independent implementation of the published layout semantics:
//   - groups occupy the circle in matrix order unless sortGroups says otherwise;
//   - within a group, the constituent bands occupy the group in matrix order
//     unless sortSubgroups says otherwise;
//   - a group's angular width is its total value; a band's width is its weight,
//     both scaled by the same factor;
//   - every group and chord endpoint carries the matrix index of its node,
//     regardless of where that node is laid out on the circle;
//   - for directed chords, a subgroup is an outgoing relation when j > i and an
//     incoming relation when j < i, and the sort value of an incoming relation
//     is negative.
// The result is indexed by node index, like chord.groups.
function referenceLayout(matrix, {directed = false, padAngle = 0, sortGroups = null, sortSubgroups = null} = {}) {
  const n = matrix.length;
  // Group totals: outgoing only for undirected chords, outgoing + incoming for
  // directed chords, matching the documented group value.
  const sums = matrix.map((row, i) => row.reduce((sum, value, j) => sum + value + (directed ? matrix[j][i] : 0), 0));

  // The bands of each group, in default matrix order. For undirected chords a
  // zero matrix entry still counts when the reverse relation is non-zero; for
  // directed chords each non-zero direction is a distinct band.
  const bands = matrix.map((row, i) => {
    const list = [];
    for (let j = 0; j < n; ++j) {
      if (directed) {
        if (matrix[i][j] !== 0) list.push({value: matrix[i][j], key: matrix[i][j], target: j});
        if (matrix[j][i] !== 0) list.push({value: matrix[j][i], key: -matrix[j][i], target: j});
      } else if (matrix[i][j] !== 0 || matrix[j][i] !== 0) {
        list.push({value: matrix[i][j], key: matrix[i][j], target: j});
      }
    }
    return list;
  });

  const k = (tau - padAngle * n) / sums.reduce((a, b) => a + b, 0);
  const order = matrix.map((_, i) => i);
  if (sortGroups) order.sort((a, b) => sortGroups(sums[a], sums[b]));

  const groups = new Array(n);
  const placed = new Array(n);
  let x = 0;
  for (const i of order) {
    const startAngle = x;
    const list = bands[i];
    if (sortSubgroups) list.sort((a, b) => sortSubgroups(a.key, b.key));
    placed[i] = [];
    for (const band of list) {
      placed[i].push({index: i, target: band.target, value: band.value, startAngle: x, endAngle: x += band.value * k});
    }
    groups[i] = {index: i, startAngle, endAngle: x, value: sums[i]};
    x += padAngle;
  }
  return {groups, bands: placed};
}

// Collect the chord endpoints belonging to each node, positioned in layout
// order. A self-chord has one band but shares a single endpoint object.
function actualBands(chords) {
  const bands = chords.groups.map(() => []);
  for (const d of chords) {
    if (d.source === d.target) bands[d.source.index].push(d.source);
    else {
      bands[d.source.index].push(d.source);
      bands[d.target.index].push(d.target);
    }
  }
  for (const list of bands) list.sort((a, b) => a.startAngle - b.startAngle);
  return bands;
}

// Assert the angular allocation agrees with the reference: each band sits at
// the exact position the two comparators dictate, carries its own weight, and
// is attached to the node (matrix index) it belongs to.
function assertLayout(chords, expected) {
  assertInDelta(chords.groups, expected.groups);
  const bands = actualBands(chords);
  for (let i = 0; i < expected.bands.length; ++i) {
    const actual = bands[i];
    const want = expected.bands[i];
    assert.strictEqual(actual.length, want.length, `group ${i} should have ${want.length} bands`);
    for (let p = 0; p < want.length; ++p) {
      assert.strictEqual(actual[p].index, want[p].index, `group ${i} band ${p} index`);
      assert.strictEqual(actual[p].value, want[p].value, `group ${i} band ${p} weight`);
      assertInDelta(actual[p].startAngle, want[p].startAngle, 1e-6);
      assertInDelta(actual[p].endAngle, want[p].endAngle, 1e-6);
    }
  }
}

// Assert that the bands of every group tile its angular interval end to end,
// in order, without gaps or overflow. A sort that moves group intervals but
// leaves the endpoints behind violates this: a band will not start where the
// previous one ended, or the last band will not reach the group's endAngle.
function assertBandsTileGroups(chords) {
  const bands = actualBands(chords);
  for (const group of chords.groups) {
    const list = bands[group.index];
    const width = group.endAngle - group.startAngle;
    const k = width / group.value; // consistent angular scale for this layout
    let x = group.startAngle;
    for (const band of list) {
      assertInDelta(band.startAngle, x, 1e-6);
      assertInDelta(band.endAngle - band.startAngle, band.value * k, 1e-6);
      x = band.endAngle;
    }
    assertInDelta(x, group.endAngle, 1e-6);
  }
}

// Assert that every chord still expresses the pair of matrix weights named by
// its own node indices: source.value must be matrix[source.index][target.index]
// and target.value must be matrix[target.index][source.index]. Also assert that
// the chords cover every non-empty relation exactly once, keyed by node index
// rather than by sorted array position.
function assertRelations(chords, matrix, directed = false) {
  const n = matrix.length;
  const expected = new Set();
  for (let i = 0; i < n; ++i) {
    for (let j = directed ? 0 : i; j < n; ++j) {
      if (directed) {
        if (i !== j && matrix[i][j] !== 0) expected.add(`${i},${j}`);
      } else if (matrix[i][j] !== 0 || matrix[j][i] !== 0) {
        expected.add(`${i},${j}`);
      }
    }
  }
  const actual = new Set();
  for (const d of chords) {
    const s = d.source, t = d.target;
    assert(Number.isInteger(s.index) && s.index >= 0 && s.index < n, `source index ${s.index} is not a node index`);
    assert(Number.isInteger(t.index) && t.index >= 0 && t.index < n, `target index ${t.index} is not a node index`);
    assert.strictEqual(s.value, matrix[s.index][t.index], `source weight should be matrix[${s.index}][${t.index}]`);
    // A directed chord describes one flow, so both endpoints carry the same
    // weight; an undirected chord pairs matrix[i][j] with matrix[j][i].
    assert.strictEqual(t.value, directed ? matrix[s.index][t.index] : matrix[t.index][s.index],
        `target weight should be ${directed ? `matrix[${s.index}][${t.index}]` : `matrix[${t.index}][${s.index}]`}`);
    // Undirected chords are canonicalized so the source is the larger-weight
    // endpoint; directed chords preserve direction.
    const key = directed ? `${s.index},${t.index}` : `${Math.min(s.index, t.index)},${Math.max(s.index, t.index)}`;
    actual.add(key);
  }
  assert.strictEqual(chords.length, expected.size, "number of chords should equal number of relations");
  assert.deepStrictEqual([...actual].sort(), [...expected].sort(), "chords should cover exactly the non-empty relations");
}

function sumRows(matrix) {
  return matrix.map(row => row.reduce((a, b) => a + b, 0));
}

it("chord.sortGroups(compare) reorders groups without reordering subgroups", () => {
  const chords = chord().sortGroups(descending)(matrix);
  assertLayout(chords, referenceLayout(matrix, {sortGroups: descending}));
  assertBandsTileGroups(chords);
  // Groups keep their matrix indices; only their angular positions move.
  assert.deepStrictEqual(chords.groups.map(g => g.index), [0, 1, 2, 3]);
  assertInDelta(chords.groups[2].startAngle, 0); // largest group is laid out first
  assertInDelta(chords.groups[0].startAngle, 40290 * tau / 100000); // but node 0 is not at angle 0
  // Sorting groups must not disturb the default within-group order.
  assert.deepStrictEqual(actualBands(chords)[0].map(b => b.value), [11975, 5871, 8916, 2868]);
});

it("chord.sortSubgroups(compare) reorders subgroups without moving groups", () => {
  const chords = chord().sortSubgroups(ascending)(matrix);
  assertLayout(chords, referenceLayout(matrix, {sortSubgroups: ascending}));
  assertBandsTileGroups(chords);
  // Group order is the default matrix order; only band positions move.
  assertInDelta(chords.groups[0].startAngle, 0);
  assertInDelta(chords.groups[1].startAngle, 29630 * tau / 100000);
  assert.deepStrictEqual(actualBands(chords)[0].map(b => b.value), [2868, 5871, 8916, 11975]);
});

it("chord.sortGroups(compare).sortSubgroups(compare) applies both orders independently", () => {
  const sortGroups = descending, sortSubgroups = ascending;
  const chords = chord().sortGroups(sortGroups).sortSubgroups(sortSubgroups)(matrix);
  assertLayout(chords, referenceLayout(matrix, {sortGroups, sortSubgroups}));
  assertBandsTileGroups(chords);
  assertRelations(chords, matrix);
});

it("chord.sortGroups(compare).sortSubgroups(compare) applies both orders independently (reversed)", () => {
  const sortGroups = ascending, sortSubgroups = descending;
  const chords = chord().sortGroups(sortGroups).sortSubgroups(sortSubgroups)(matrix);
  assertLayout(chords, referenceLayout(matrix, {sortGroups, sortSubgroups}));
  assertBandsTileGroups(chords);
  assertRelations(chords, matrix);
});

it("chord.sortGroups(compare).sortSubgroups(compare) keeps pads between groups", () => {
  const sortGroups = descending, sortSubgroups = descending;
  const chords = chord().padAngle(0.05).sortGroups(sortGroups).sortSubgroups(sortSubgroups)(matrix);
  assertLayout(chords, referenceLayout(matrix, {padAngle: 0.05, sortGroups, sortSubgroups}));
  assertBandsTileGroups(chords);
  assertRelations(chords, matrix);
});

it("chordDirected().sortGroups(compare).sortSubgroups(compare) sorts signed subgroups", () => {
  const sortGroups = descending, sortSubgroups = descending;
  const chords = chordDirected().sortGroups(sortGroups).sortSubgroups(sortSubgroups)(directedMatrix);
  assertLayout(chords, referenceLayout(directedMatrix, {directed: true, sortGroups, sortSubgroups}));
  assertBandsTileGroups(chords);
  assertRelations(chords, directedMatrix, true);
});

it("chord sorting keeps matrix indices rather than sorted array positions", () => {
  const chords = chord().sortGroups(descending).sortSubgroups(descending)(matrix);
  // groups is indexed by node, not by laid-out position.
  assert.deepStrictEqual(chords.groups.map(g => g.index), [0, 1, 2, 3]);
  const sums = sumRows(matrix);
  for (let i = 0; i < matrix.length; ++i) {
    assert.strictEqual(chords.groups[i].value, sums[i], `group ${i} value`);
  }
  assertInDelta(chords.groups[2].startAngle, 0); // node 2 is first on the circle
  assertInDelta(chords.groups[0].startAngle, sums[2] * tau / 100000); // node 0 is second
  // The source and target of each chord name matrix indices, not layout slots.
  for (const d of chords) {
    assert.strictEqual(d.source.value, matrix[d.source.index][d.target.index]);
    assert.strictEqual(d.target.value, matrix[d.target.index][d.source.index]);
  }
});

it("chord.sortGroups and chord.sortSubgroups receive disjoint input domains", () => {
  const groupCalls = [], subgroupCalls = [];
  const sums = sumRows(matrix);
  const entries = new Set(matrix.flat());
  const c = chord()
      .sortGroups((a, b) => (groupCalls.push(a, b), descending(a, b)))
      .sortSubgroups((a, b) => (subgroupCalls.push(a, b), ascending(a, b)));
  c(matrix);
  assert(groupCalls.length > 0, "sortGroups should be invoked");
  assert(subgroupCalls.length > 0, "sortSubgroups should be invoked");
  // The group comparator sees group totals (row sums), never matrix entries.
  for (const value of groupCalls) {
    assert(sums.includes(value), `${value} should be a group total`);
    assert(!entries.has(value), `${value} must not be a matrix entry`);
  }
  // The subgroup comparator sees matrix entries, never group totals.
  for (const value of subgroupCalls) {
    assert(entries.has(value), `${value} should be a matrix entry`);
    assert(!sums.includes(value), `${value} must not be a group total`);
  }
});

it("chordDirected().sortSubgroups(compare) receives signed subgroup values", () => {
  const groupCalls = [], subgroupCalls = [];
  const sums = directedMatrix.map((row, i) => row.reduce((sum, value, j) => sum + value + directedMatrix[j][i], 0));
  const entries = new Set(directedMatrix.flat().filter(value => value !== 0));
  const c = chordDirected()
      .sortGroups((a, b) => (groupCalls.push(a, b), descending(a, b)))
      .sortSubgroups((a, b) => (subgroupCalls.push(a, b), descending(a, b)));
  c(directedMatrix);
  assert(groupCalls.length > 0, "sortGroups should be invoked");
  assert(subgroupCalls.length > 0, "sortSubgroups should be invoked");
  for (const value of groupCalls) {
    assert(sums.includes(value), `${value} should be a group total (outgoing plus incoming)`);
    assert(!entries.has(value), `${value} must not be a matrix entry`);
  }
  // Directed subgroup values are signed: outgoing positive, incoming negative.
  for (const value of subgroupCalls) {
    assert(entries.has(Math.abs(value)), `${value} should be +/- a matrix entry`);
  }
  assert(subgroupCalls.some(value => value > 0), "outgoing subgroups should be positive");
  assert(subgroupCalls.some(value => value < 0), "incoming subgroups should be negative");
});
