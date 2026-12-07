import assert from "node:assert";
import {describe, it} from "vitest";
import {path as d3Path} from "d3-path";
import {chord, ribbon, ribbonArrow} from "d3-chord";

/*
 * Regression tests for the shared ribbon path generator used by both the
 * relationship-graph export (SVG path strings) and the Canvas preview
 * (persistent output context).
 *
 * The ribbon keeps one closure slot for the configured output context and,
 * historically, reused that same slot for the per-call temporary d3-path
 * buffer. That conflation makes three distinct defects observable:
 *
 *   1. geometry errors      - the commands for a relationship do not match
 *                              its own angles/radii;
 *   2. attribution errors   - commands of one relationship (or of a nested
 *                              thumbnail call) land in another call's target;
 *   3. residual state       - a failed or nested call leaves a half-built
 *                              temporary path installed as the active context,
 *                              so later calls return the wrong convention or
 *                              append to a stale buffer.
 *
 * Expected geometry below comes from two independent oracles:
 *   - a hand-written canvas-call model of the ribbon algorithm
 *     (expectedCanvasCommands), checked with explicit coordinate invariants;
 *   - a fresh, single-use ribbon instance producing an isolated reference
 *     path (the cross-call state bugs cannot occur in a one-shot call).
 * Buggy concatenated output is never treated as the expected value.
 */

const HALF_PI = Math.PI / 2;
const EPS = 1e-7;

// ---------------------------------------------------------------------------
// Hand-picked relationships. Every endpoint uses a unique radius and angle
// range, so any command stream can be attributed to exactly one relationship
// by its coordinates. Angles are stored the way chord()/ribbon consume them
// (the ribbon subtracts pi/2 internally).
// ---------------------------------------------------------------------------

function rel(id, spec) {
  return {
    id,
    source: {radius: spec.sr, startAngle: spec.s0, endAngle: spec.s1},
    target: {radius: spec.tr, startAngle: spec.t0, endAngle: spec.t1}
  };
}

const alpha = rel("alpha", {sr: 100, s0: 0.20, s1: 0.50, tr: 200, t0: 1.00, t1: 1.40});
const beta = rel("beta", {sr: 150, s0: 2.00, s1: 2.30, tr: 80, t0: 3.00, t1: 3.50});
const gamma = rel("gamma", {sr: 60, s0: 4.00, s1: 4.25, tr: 120, t0: 5.00, t1: 5.30});
const thumb = rel("thumb", {sr: 40, s0: 0.10, s1: 0.30, tr: 60, t0: 0.90, t1: 1.10});
const thumb2 = rel("thumb2", {sr: 30, s0: 2.60, s1: 2.75, tr: 50, t0: 3.60, t1: 3.80});
const boom = rel("boom", {sr: 77, s0: 1.20, s1: 1.45, tr: 91, t0: 2.10, t1: 2.40});
const canvasBoom = rel("canvas-boom", {sr: 88, s0: 0.60, s1: 0.80, tr: 130, t0: 2.80, t1: 3.10});

// ---------------------------------------------------------------------------
// Recording output context: a minimal CanvasPathMethods double that records
// the exact instruction tuples the ribbon sends to an external context.
// ---------------------------------------------------------------------------

class RecordingContext {
  constructor(name = "canvas", options = {}) {
    this.name = name;
    this.calls = [];
    this.fail = options.fail || null;
  }

  _record(call) {
    const index = this.calls.length;
    this.calls.push(call);
    if (this.fail) this.fail(call, index);
  }

  moveTo(x, y) { this._record(["M", x, y]); }
  arc(x, y, r, a0, a1) { this._record(["A", x, y, r, a0, a1]); }
  quadraticCurveTo(cx, cy, x, y) { this._record(["Q", cx, cy, x, y]); }
  lineTo(x, y) { this._record(["L", x, y]); }
  closePath() { this._record(["Z"]); }
}

// ---------------------------------------------------------------------------
// Path-string parsing and comparison helpers.
// ---------------------------------------------------------------------------

const TOKEN_RE = /([MALQZ])|(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)/g;
const COMMAND_ARGC = {M: 2, L: 2, Q: 4, A: 7, Z: 0};

function parsePath(data) {
  const tokens = [];
  let match;
  TOKEN_RE.lastIndex = 0;
  while ((match = TOKEN_RE.exec(data)) !== null) {
    tokens.push(match[1] ? match[1] : Number(match[2]));
  }
  const commands = [];
  let i = 0;
  while (i < tokens.length) {
    const op = tokens[i++];
    const argc = COMMAND_ARGC[op];
    assert.ok(argc !== undefined, `unknown path command ${op}`);
    commands.push([op, ...tokens.slice(i, i + argc)]);
    i += argc;
  }
  return commands;
}

function assertNumberClose(actual, expected, label = "", delta = EPS) {
  assert.ok(
    Number.isFinite(actual) && Math.abs(actual - expected) <= delta,
    `${label}: expected number ${actual} to be within ${delta} of ${expected}`
  );
}

function assertCommandsClose(actual, expected, label = "commands") {
  assert.strictEqual(
    actual.length,
    expected.length,
    `${label}: expected ${expected.length} commands but target received ${actual.length}\n` +
      `actual:   ${JSON.stringify(actual)}\nexpected: ${JSON.stringify(expected)}`
  );
  for (let i = 0; i < actual.length; i++) {
    const a = actual[i];
    const e = expected[i];
    assert.strictEqual(a[0], e[0], `${label}: command op at index ${i} differs`);
    assert.strictEqual(a.length, e.length, `${label}: argument count at command ${i} differs`);
    for (let j = 1; j < a.length; j++) {
      assertNumberClose(a[j], e[j], `command ${i} arg ${j}`, EPS);
    }
  }
}

function commandPoints(commands) {
  const points = [];
  for (const c of commands) {
    switch (c[0]) {
      case "M":
      case "L":
        points.push([c[1], c[2]]);
        break;
      case "Q":
        points.push([c[1], c[2]]); // control
        points.push([c[3], c[4]]); // end
        break;
      case "A":
        // SVG arc tuple: [A, rx, ry, rotation, large, sweep, x, y]
        if (c.length === 8) points.push([c[6], c[7]]);
        // Canvas-call tuple: [A, x, y, r, a0, a1] has no endpoint pair.
        break;
      default:
        break;
    }
  }
  return points;
}

function assertPathContainsPoint(commands, x, y, label) {
  const found = commandPoints(commands).some(([px, py]) =>
    Math.abs(px - x) <= EPS && Math.abs(py - y) <= EPS);
  assert.ok(found, `${label}: expected path to contain point (${x}, ${y})`);
}

function assertPathExcludesPoint(commands, x, y, label) {
  const found = commandPoints(commands).some(([px, py]) =>
    Math.abs(px - x) <= EPS && Math.abs(py - y) <= EPS);
  assert.ok(!found, `${label}: path must not contain foreign point (${x}, ${y})`);
}

function point(radius, rawAngle) {
  const a = rawAngle - HALF_PI;
  return [radius * Math.cos(a), radius * Math.sin(a)];
}

// ---------------------------------------------------------------------------
// Independent geometry oracle: the exact instruction sequence the ribbon
// algorithm is specified to send to a Canvas-style context for one datum.
// ---------------------------------------------------------------------------

function expectedCanvasCommands(d, options = {}) {
  const fixedRadius = options.radius == null ? null : options.radius;
  const arrowHeadRadius = options.arrowHeadRadius == null ? null : options.arrowHeadRadius;
  const s = d.source;
  const t = d.target;
  const sr = fixedRadius == null ? +s.radius : fixedRadius;
  const tr = fixedRadius == null ? +t.radius : fixedRadius;
  const sa0 = s.startAngle - HALF_PI;
  const sa1 = s.endAngle - HALF_PI;
  const ta0 = t.startAngle - HALF_PI;
  const ta1 = t.endAngle - HALF_PI;

  const commands = [
    ["M", sr * Math.cos(sa0), sr * Math.sin(sa0)],
    ["A", 0, 0, sr, sa0, sa1]
  ];

  if (sa0 !== ta0 || sa1 !== ta1) {
    if (arrowHeadRadius != null) {
      const hr = arrowHeadRadius;
      const tr2 = tr - hr;
      const ta2 = (ta0 + ta1) / 2;
      commands.push(["Q", 0, 0, tr2 * Math.cos(ta0), tr2 * Math.sin(ta0)]);
      commands.push(["L", tr * Math.cos(ta2), tr * Math.sin(ta2)]);
      commands.push(["L", tr2 * Math.cos(ta1), tr2 * Math.sin(ta1)]);
    } else {
      commands.push(["Q", 0, 0, tr * Math.cos(ta0), tr * Math.sin(ta0)]);
      commands.push(["A", 0, 0, tr, ta0, ta1]);
    }
  }

  commands.push(["Q", 0, 0, sr * Math.cos(sa0), sr * Math.sin(sa0)]);
  commands.push(["Z"]);
  return commands;
}

// Independent coordinate/shape invariants for a parsed SVG path string.
// These fail on geometry mistakes even when attribution is correct.
function assertGeometryInvariants(parsed, d, options = {}) {
  const fixedRadius = options.radius == null ? null : options.radius;
  const arrowHeadRadius = options.arrowHeadRadius == null ? null : options.arrowHeadRadius;
  const sr = fixedRadius == null ? +d.source.radius : fixedRadius;
  const tr = fixedRadius == null ? +d.target.radius : fixedRadius;
  const sa0 = d.source.startAngle - HALF_PI;
  const sa1 = d.source.endAngle - HALF_PI;
  const ta0 = d.target.startAngle - HALF_PI;
  const ta1 = d.target.endAngle - HALF_PI;
  const sameEndpoints = sa0 === ta0 && sa1 === ta1;

  const expectedLetters = arrowHeadRadius != null
    ? "MAQLLQZ"
    : sameEndpoints ? "MAQZ" : "MAQAQZ";
  const actualLetters = parsed.map(c => c[0]).join("");
  assert.strictEqual(
    actualLetters, expectedLetters,
    `geometry shape for ${d.id}: expected ${expectedLetters}, got ${actualLetters}`
  );

  // M moves to the source start on the source circle.
  assertCommandsClose([parsed[0]], [["M", sr * Math.cos(sa0), sr * Math.sin(sa0)]], `${d.id} M`);

  // First A is the source arc: radii == source radius, end == source end.
  const sourceArc = parsed[1];
  assert.strictEqual(sourceArc[0], "A");
  assertNumberClose(sourceArc[1], sr, `${d.id} source arc rx`);
  assertNumberClose(sourceArc[2], sr, `${d.id} source arc ry`);
  assertNumberClose(sourceArc[6], sr * Math.cos(sa1), `${d.id} source arc end x`);
  assertNumberClose(sourceArc[7], sr * Math.sin(sa1), `${d.id} source arc end y`);

  if (arrowHeadRadius != null) {
    const hr = arrowHeadRadius;
    const tr2 = tr - hr;
    const ta2 = (ta0 + ta1) / 2;
    // Q to the inner target start, L to the outer arrow tip, L to inner end.
    assertCommandsClose([parsed[2]], [["Q", 0, 0, tr2 * Math.cos(ta0), tr2 * Math.sin(ta0)]], `${d.id} arrow Q0`);
    assertCommandsClose([parsed[3]], [["L", tr * Math.cos(ta2), tr * Math.sin(ta2)]], `${d.id} arrow tip`);
    assertCommandsClose([parsed[4]], [["L", tr2 * Math.cos(ta1), tr2 * Math.sin(ta1)]], `${d.id} arrow L2`);
    // Final Q returns to the source start; Z closes.
    assertCommandsClose([parsed[5]], [["Q", 0, 0, sr * Math.cos(sa0), sr * Math.sin(sa0)]], `${d.id} closing Q`);
    assert.strictEqual(parsed[6][0], "Z");
  } else if (!sameEndpoints) {
    assertCommandsClose([parsed[2]], [["Q", 0, 0, tr * Math.cos(ta0), tr * Math.sin(ta0)]], `${d.id} target Q`);
    const targetArc = parsed[3];
    assert.strictEqual(targetArc[0], "A");
    assertNumberClose(targetArc[1], tr, `${d.id} target arc rx`);
    assertNumberClose(targetArc[2], tr, `${d.id} target arc ry`);
    assertNumberClose(targetArc[6], tr * Math.cos(ta1), `${d.id} target arc end x`);
    assertNumberClose(targetArc[7], tr * Math.sin(ta1), `${d.id} target arc end y`);
    assertCommandsClose([parsed[4]], [["Q", 0, 0, sr * Math.cos(sa0), sr * Math.sin(sa0)]], `${d.id} closing Q`);
    assert.strictEqual(parsed[5][0], "Z");
  } else {
    assertCommandsClose([parsed[2]], [["Q", 0, 0, sr * Math.cos(sa0), sr * Math.sin(sa0)]], `${d.id} closing Q`);
    assert.strictEqual(parsed[3][0], "Z");
  }
}

// ---------------------------------------------------------------------------
// Reference generators: a fresh ribbon per reference call. A one-shot call has
// no cross-call state, so its output is the correct geometry oracle.
// ---------------------------------------------------------------------------

function makeRibbon(options = {}) {
  const r = options.arrow ? ribbonArrow() : ribbon();
  if (options.radius != null) r.radius(options.radius);
  if (options.headRadius) r.headRadius(options.headRadius);
  if (options.context) r.context(options.context);
  return r;
}

function referenceString(d, options = {}) {
  return makeRibbon(options)(d);
}

function assertStringIsForRelationship(actual, d, options = {}) {
  assert.strictEqual(typeof actual, "string",
    `${d.id}: expected an SVG path string, got ${typeof actual} (${JSON.stringify(actual)})`);
  const parsed = parsePath(actual);
  // Whole-stream identity against the isolated reference catches any extra or
  // missing commands (attribution contamination) and any geometry drift.
  const reference = parsePath(referenceString(d, options));
  assertCommandsClose(parsed, reference, `${d.id} path attribution`);
  // Independent coordinate/shape oracle, not a copy of implementation output.
  assertGeometryInvariants(parsed, d, options);
  // Every distinctive marker of this relationship must be present...
  const [mx, my] = point(options.radius == null ? +d.source.radius : options.radius, d.source.startAngle);
  assertPathContainsPoint(parsed, mx, my, `${d.id} own source-start marker`);
  return parsed;
}

function assertGroupIsForRelationship(ctx, startIndex, d, options = {}) {
  const group = ctx.calls.slice(startIndex);
  assertCommandsClose(group, expectedCanvasCommands(d, options),
    `${ctx.name}: group for ${d.id} attribution/geometry`);
  return group;
}

// Marker coordinates unique to each relationship (source start point).
function markerOf(d, radiusOverride = null) {
  return point(radiusOverride == null ? +d.source.radius : radiusOverride, d.source.startAngle);
}

// ===========================================================================
// 1. The two public output conventions
// ===========================================================================

describe("ribbon output conventions", () => {
  it("returns a complete SVG path string in string mode and keeps the context getter null", () => {
    const r = ribbon();
    assert.strictEqual(r.context(), null);

    const out = r(alpha);
    assert.strictEqual(typeof out, "string");
    assert.ok(out.length > 0);

    const parsed = assertStringIsForRelationship(out, alpha);
    assert.deepStrictEqual(parsed.map(c => c[0]), ["M", "A", "Q", "A", "Q", "Z"]);

    // Repeated calls on the same generator stay deterministic and independent.
    assert.strictEqual(r(alpha), out);
    assertStringIsForRelationship(r(beta), beta);
    assertStringIsForRelationship(r(alpha), alpha);
  });

  it("draws into an installed context, returns undefined, and restores string mode via context(null)", () => {
    const ctx = new RecordingContext("preview-canvas");
    const r = ribbon();

    assert.strictEqual(r.context(), null);
    assert.strictEqual(r.context(ctx), r); // setter is chainable
    assert.strictEqual(r.context(), ctx);  // getter returns the installed target

    const ret = r(alpha);
    assert.strictEqual(ret, undefined); // context convention: no return value
    assertCommandsClose(ctx.calls, expectedCanvasCommands(alpha), "canvas alpha");

    // Switching back to the string convention must not leave canvas wiring.
    assert.strictEqual(r.context(null), r);
    assert.strictEqual(r.context(), null);

    const stringOut = r(beta);
    assert.strictEqual(typeof stringOut, "string");
    assertStringIsForRelationship(stringOut, beta);
    // The canvas received exactly the earlier alpha group, nothing from beta.
    assertCommandsClose(ctx.calls, expectedCanvasCommands(alpha), "canvas untouched by string call");
  });

  it("accepts a d3-path instance as a persistent context and serializes it externally", () => {
    const externalPath = d3Path();
    const r = ribbon().context(externalPath);

    const ret = r(alpha);
    assert.strictEqual(ret, undefined);

    const serialized = externalPath.toString();
    const parsedExternal = parsePath(serialized);
    assertGeometryInvariants(parsedExternal, alpha);
    assertCommandsClose(parsedExternal, parsePath(referenceString(alpha)), "external d3-path context");
  });

  it("ribbonArrow() uses the arrowhead command shape in both conventions", () => {
    const headRadius = d => (d.id === alpha.id ? 12 : 10);

    const stringOut = ribbonArrow().headRadius(headRadius)(alpha);
    assertStringIsForRelationship(stringOut, alpha, {arrow: true, arrowHeadRadius: 12, headRadius});

    const ctx = new RecordingContext("arrow-canvas");
    const r = ribbonArrow().headRadius(headRadius).context(ctx);
    assert.strictEqual(r(beta), undefined);
    assertCommandsClose(ctx.calls, expectedCanvasCommands(beta, {arrowHeadRadius: 10}), "arrow beta canvas");
  });
});

// ===========================================================================
// 2. Sequential relationships on one shared generator
// ===========================================================================

describe("sequential relationships share one generator", () => {
  it("string mode keeps every relationship's path independent and correctly attributed", () => {
    const r = ribbon();
    const results = new Map();

    for (const d of [alpha, beta, gamma]) {
      results.set(d.id, r(d));
    }

    for (const d of [alpha, beta, gamma]) {
      const parsed = assertStringIsForRelationship(results.get(d.id), d);
      // No other relationship's unique marker may appear in this path.
      for (const other of [alpha, beta, gamma]) {
        if (other.id === d.id) continue;
        const [x, y] = markerOf(other);
        assertPathExcludesPoint(parsed, x, y, `${d.id} must not contain ${other.id} marker`);
      }
    }

    // Order independence: a later alpha call is identical to the first one.
    assert.strictEqual(r(alpha), results.get("alpha"));
  });

  it("context mode appends one contiguous, complete group per relationship to the shared canvas", () => {
    const ctx = new RecordingContext("shared-canvas");
    const r = ribbon().context(ctx);

    const lengths = new Map();
    for (const d of [alpha, beta, gamma]) {
      const before = ctx.calls.length;
      const ret = r(d);
      assert.strictEqual(ret, undefined);
      const group = assertGroupIsForRelationship(ctx, before, d);
      lengths.set(d.id, group.length);
    }

    assert.strictEqual(ctx.calls.length,
      expectedCanvasCommands(alpha).length +
      expectedCanvasCommands(beta).length +
      expectedCanvasCommands(gamma).length);

    // Split the flat log back into call groups and re-attribute each slice.
    let offset = 0;
    for (const d of [alpha, beta, gamma]) {
      const group = ctx.calls.slice(offset, offset + lengths.get(d.id));
      assertCommandsClose(group, expectedCanvasCommands(d), `re-split ${d.id}`);
      offset += lengths.get(d.id);
    }
  });

  it("interleaving export strings and canvas draws never mixes temporary paths with the persistent context", () => {
    const canvas1 = new RecordingContext("canvas-1");
    const canvas2 = new RecordingContext("canvas-2");
    const r = ribbon();

    // Preview phase on canvas 1.
    r.context(canvas1);
    assert.strictEqual(r(alpha), undefined);
    assertCommandsClose(canvas1.calls, expectedCanvasCommands(alpha), "canvas1 alpha");

    // Export phase: temporary string buffers must not touch canvas1.
    r.context(null);
    const betaString = r(beta);
    const gammaString = r(gamma);
    assertStringIsForRelationship(betaString, beta);
    assertStringIsForRelationship(gammaString, gamma);
    assertCommandsClose(canvas1.calls, expectedCanvasCommands(alpha), "canvas1 unchanged during export");

    // Preview phase on a second persistent canvas.
    r.context(canvas2);
    assert.strictEqual(r(thumb), undefined);
    assertCommandsClose(canvas2.calls, expectedCanvasCommands(thumb), "canvas2 thumb");
    assertCommandsClose(canvas1.calls, expectedCanvasCommands(alpha), "canvas1 still only alpha");

    // Back to export: strings remain independent and canvas2 is untouched.
    r.context(null);
    const alphaAgain = r(alpha);
    assertStringIsForRelationship(alphaAgain, alpha);
    assert.strictEqual(alphaAgain, r(alpha));
    assertCommandsClose(canvas2.calls, expectedCanvasCommands(thumb), "canvas2 unchanged after export");
  });
});

// ===========================================================================
// 3. Nested drawing (thumbnail generation from inside a drawing callback)
// ===========================================================================

describe("nested drawing", () => {
  it("nested thumbnail calls from a mid-draw callback return their own strings and never join the outer path", () => {
    // ribbonArrow invokes the headRadius callback AFTER the outer call has
    // acquired its drawing buffer, which is the reentrancy window.
    const r = ribbonArrow();
    const thumbnails = [];
    // Pure radius mapping shared with the isolated reference oracles.
    const headRadiusFor = d =>
      d.id === alpha.id ? 12
      : d.id === thumb.id ? 8
      : d.id === thumb2.id ? 6
      : 10;

    r.headRadius(d => {
      if (d.id === alpha.id) {
        // The outer relationship's drawing callback generates thumbnails via
        // the same shared generator.
        thumbnails.push({id: thumb.id, value: r(thumb)});
        thumbnails.push({id: thumb2.id, value: r(thumb2)});
      }
      return headRadiusFor(d);
    });

    const outer = r(alpha);

    // Each nested call follows the string convention and owns its geometry.
    assert.strictEqual(thumbnails.length, 2);
    const thumbResult = thumbnails.find(t => t.id === thumb.id).value;
    const thumb2Result = thumbnails.find(t => t.id === thumb2.id).value;
    assertStringIsForRelationship(thumbResult, thumb,
      {arrow: true, arrowHeadRadius: 8, headRadius: headRadiusFor});
    assertStringIsForRelationship(thumb2Result, thumb2,
      {arrow: true, arrowHeadRadius: 6, headRadius: headRadiusFor});

    // The outer path contains only alpha's complete arrow geometry...
    const outerParsed = assertStringIsForRelationship(outer, alpha,
      {arrow: true, arrowHeadRadius: 12, headRadius: headRadiusFor});

    // ...and none of the nested thumbnails' distinctive coordinates.
    for (const nested of [thumb, thumb2]) {
      const [nx, ny] = markerOf(nested);
      assertPathExcludesPoint(outerParsed, nx, ny, `outer alpha must not contain nested ${nested.id}`);
    }
    const [ax, ay] = markerOf(alpha);
    assertPathExcludesPoint(parsePath(thumbResult), ax, ay, "nested thumb must not contain alpha marker");
    assertPathExcludesPoint(parsePath(thumb2Result), ax, ay, "nested thumb2 must not contain alpha marker");

    // The shared generator's public context slot was never hijacked.
    assert.strictEqual(r.context(), null);

    // A further top-level call after the nested burst is still independent.
    assertStringIsForRelationship(r(beta), beta,
      {arrow: true, arrowHeadRadius: 10, headRadius: headRadiusFor});
  });

  it("a nested string thumbnail inside a canvas callback can select string mode and restore the canvas", () => {
    const canvas = new RecordingContext("preview-canvas");
    const r = ribbon();
    let thumbnail;

    r.source(d => {
      if (d.id === alpha.id) {
        // The preview draw is in flight on the persistent canvas; the callback
        // needs an SVG thumbnail, so it selects the string target for the
        // nested call and restores the persistent context afterwards.
        const previous = r.context();
        assert.strictEqual(previous, canvas);
        r.context(null);
        thumbnail = r(thumb);
        r.context(previous);
      }
      return d.source;
    });

    r.context(canvas);
    const outerReturn = r(alpha);

    // Outer call stays in the context convention with all of alpha's commands
    // on the canvas; the nested thumbnail is a standalone string.
    assert.strictEqual(outerReturn, undefined);
    assertGroupIsForRelationship(canvas, 0, alpha);
    assert.strictEqual(canvas.calls.length, expectedCanvasCommands(alpha).length);

    assert.strictEqual(typeof thumbnail, "string");
    assertStringIsForRelationship(thumbnail, thumb);

    // The restored configuration governs calls started after the callback.
    assert.strictEqual(r.context(), canvas);
    const beforeBeta = canvas.calls.length;
    assert.strictEqual(r(beta), undefined);
    assertGroupIsForRelationship(canvas, beforeBeta, beta);
  });

  it("changing the output context inside a callback only redirects calls started afterwards", () => {
    const canvasA = new RecordingContext("target-A");
    const canvasB = new RecordingContext("target-B");
    const r = ribbon();

    // While the alpha call is in flight (started against canvasA), its source
    // callback reconfigures the shared generator to canvasB.
    r.source(d => {
      if (d.id === alpha.id) r.context(canvasB);
      return d.source;
    });

    r.context(canvasA);
    const alphaReturn = r(alpha);

    // The in-flight call keeps the target selected at its start...
    assert.strictEqual(alphaReturn, undefined);
    assertGroupIsForRelationship(canvasA, 0, alpha);
    assert.strictEqual(canvasB.calls.length, 0, "callback reconfiguration must not divert the in-flight alpha");

    // ...and the new configuration applies to subsequently started calls.
    const betaReturn = r(beta);
    assert.strictEqual(betaReturn, undefined);
    assertGroupIsForRelationship(canvasB, 0, beta);
    assert.strictEqual(canvasA.calls.length, expectedCanvasCommands(alpha).length);
  });

  it("switching from canvas to string mode inside a callback does not convert the in-flight canvas call", () => {
    const canvas = new RecordingContext("canvas");
    const r = ribbon();

    r.source(d => {
      if (d.id === alpha.id) r.context(null); // reconfigure, do not restore
      return d.source;
    });

    r.context(canvas);
    const alphaReturn = r(alpha);

    // The call started with the canvas selected must still draw there and
    // keep the context-mode return convention.
    assert.strictEqual(alphaReturn, undefined);
    assertGroupIsForRelationship(canvas, 0, alpha);

    // The callback's configuration change persists for later calls: string
    // convention is now selected and the canvas receives no more commands.
    assert.strictEqual(r.context(), null);
    const betaString = r(beta);
    assert.strictEqual(typeof betaString, "string");
    assertStringIsForRelationship(betaString, beta);
    assert.strictEqual(canvas.calls.length, expectedCanvasCommands(alpha).length);
  });
});

// ===========================================================================
// 4. Failure recovery of the output context
// ===========================================================================

describe("failure recovery", () => {
  it("a throwing drawing callback in string mode leaves no stale temporary context and later paths are independent", () => {
    const r = ribbonArrow();
    r.headRadius(d => {
      if (d.id === boom.id) throw new Error("simulated drawing callback failure");
      return d.id === alpha.id ? 12 : 10;
    });

    // The failure happens after the per-call buffer exists (headRadius is
    // invoked mid-draw), so a non-recovering implementation would leave the
    // half-built buffer installed as the active context.
    assert.throws(() => r(boom), /simulated drawing callback failure/);

    // Public context state must be back to the configured string convention.
    assert.strictEqual(r.context(), null, "failed call must not leave a temporary path as context");

    // Subsequent calls still return complete independent strings...
    const alphaPath = r(alpha);
    assertStringIsForRelationship(alphaPath, alpha,
      {arrow: true, arrowHeadRadius: 12, headRadius: () => 12});

    const betaPath = r(beta);
    assertStringIsForRelationship(betaPath, beta, {arrow: true, arrowHeadRadius: 10});

    // ...and recovery is stable across repeated calls.
    assert.strictEqual(r(alpha), alphaPath);
    assertStringIsForRelationship(r(gamma), gamma, {arrow: true, arrowHeadRadius: 10});

    // The failed relationship's distinctive geometry must not be残留 in any
    // recovered path (residual-state / attribution guard).
    for (const path of [alphaPath, betaPath]) {
      const parsed = parsePath(path);
      const [bx, by] = markerOf(boom);
      assertPathExcludesPoint(parsed, bx, by, "recovered path must not contain the failed relationship");
    }
  });

  it("a failure inside a nested thumbnail call is isolated from the outer path and from later calls", () => {
    const r = ribbonArrow();
    let nestedError = null;

    r.headRadius(d => {
      if (d.id === alpha.id) {
        try {
          r(boom); // nested thumbnail whose own drawing callback fails
        } catch (error) {
          nestedError = error;
        }
        return 12;
      }
      if (d.id === boom.id) throw new Error("nested thumbnail failure");
      return 10;
    });

    const outer = r(alpha);

    // The nested failure was observed by the outer callback...
    assert.ok(nestedError instanceof Error);
    assert.match(nestedError.message, /nested thumbnail failure/);

    // ...the outer call still produced exactly its own complete path...
    const outerParsed = assertStringIsForRelationship(outer, alpha,
      {arrow: true, arrowHeadRadius: 12, headRadius: () => 12});
    const [bx, by] = markerOf(boom);
    assertPathExcludesPoint(outerParsed, bx, by, "outer path must not absorb the failed nested call");

    // ...and the generator has no residual context state.
    assert.strictEqual(r.context(), null);
    assertStringIsForRelationship(r(beta), beta, {arrow: true, arrowHeadRadius: 10});
  });

  it("an uncaught nested failure unwinds the call but the generator still generates independent paths", () => {
    const r = ribbonArrow();
    r.headRadius(d => {
      if (d.id === alpha.id) {
        r(boom); // no catch: the nested failure propagates through the outer call
      }
      if (d.id === boom.id) throw new Error("uncaught nested failure");
      return 10;
    });

    assert.throws(() => r(alpha), /uncaught nested failure/);
    assert.strictEqual(r.context(), null, "unwound call must not leave a buffer installed");

    // Calls that do not trigger the failing nesting still produce complete,
    // independent paths after the unwind.
    const recovered = r(beta);
    assert.strictEqual(typeof recovered, "string");
    assertStringIsForRelationship(recovered, beta, {arrow: true, arrowHeadRadius: 10});
    assertStringIsForRelationship(r(gamma), gamma, {arrow: true, arrowHeadRadius: 10});
  });

  it("commands already sent to a failing external canvas are kept; the next target receives a complete path", () => {
    // Fail while emitting the final closing quadratic of the boom group
    // (call index 4 of a plain six-command group: M,A,Q,A,Q,Z).
    const flakyCanvas = new RecordingContext("flaky-canvas", {
      fail(call, index) {
        if (index === 4 && call[0] === "Q") {
          throw new Error("external canvas write failed");
        }
      }
    });
    const r = ribbon().context(flakyCanvas);

    assert.throws(() => r(canvasBoom), /external canvas write failed/);

    // Instructions already accepted by the external canvas are not rolled back
    // (that is neither required nor possible for a real canvas)...
    const expectedBoom = expectedCanvasCommands(canvasBoom);
    assert.strictEqual(flakyCanvas.calls.length, 5);
    assertCommandsClose(flakyCanvas.calls, expectedBoom.slice(0, 5), "accepted prefix of failed canvas call");

    // ...but recovery selects a fresh persistent target and emits a complete
    // independent group there.
    const goodCanvas = new RecordingContext("good-canvas");
    r.context(goodCanvas);
    assert.strictEqual(r(alpha), undefined);
    assertGroupIsForRelationship(goodCanvas, 0, alpha);

    // String convention still works after the canvas failure.
    r.context(null);
    const betaString = r(beta);
    assertStringIsForRelationship(betaString, beta);
    assert.strictEqual(goodCanvas.calls.length, expectedCanvasCommands(alpha).length);
  });
});

// ===========================================================================
// 5. End-to-end with the chord layout: export all relationships as strings and
//    then preview the same laid-out relationships on one shared canvas.
// ===========================================================================

describe("chord layout integration", () => {
  const matrix = [
    [11975,  5871, 8916, 2868],
    [ 1951, 10048, 2060, 6171],
    [ 8010, 16145, 8090, 8045],
    [ 1013,   990,  940, 6907]
  ];
  const RADIUS = 260;

  it("attributes every laid-out chord correctly in both export and canvas modes on one generator", () => {
    const chords = chord()(matrix);
    assert.strictEqual(chords.length, 10);

    const r = ribbon().radius(RADIUS);

    // Export convention: one complete path string per chord.
    const exported = chords.map(c => r(c));
    exported.forEach((path, i) => {
      assert.strictEqual(typeof path, "string", `chord ${i} export is a string`);
      const parsed = parsePath(path);
      const reference = parsePath(referenceString(chords[i], {radius: RADIUS}));
      assertCommandsClose(parsed, reference, `chord ${i} export matches isolated reference`);
      assertGeometryInvariants(parsed, chords[i], {radius: RADIUS});
    });

    // Canvas convention on the same generator instance.
    const canvas = new RecordingContext("chord-canvas");
    r.context(canvas);

    chords.forEach((c, i) => {
      const before = canvas.calls.length;
      const ret = r(c);
      assert.strictEqual(ret, undefined, `chord ${i} canvas call returns undefined`);
      const group = canvas.calls.slice(before);
      assertCommandsClose(group, expectedCanvasCommands(c, {radius: RADIUS}), `chord ${i} canvas group`);
    });

    assert.strictEqual(
      canvas.calls.length,
      chords.reduce((n, c) => n + expectedCanvasCommands(c, {radius: RADIUS}).length, 0)
    );
  });
});
