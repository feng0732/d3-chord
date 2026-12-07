import assert from "node:assert";
import {it} from "vitest";
import {ribbon} from "d3-chord";
import {assertInDelta} from "./asserts.js";

// The ribbon subtracts pi/2 from the accessor angles because d3-path measures
// polar angles from the +x axis while chord layout angles start at 12 o'clock.
const HALF_PI = Math.PI / 2;
const COORD_DELTA = 1e-10;

// Parse the compact M/A/Q/Z path string emitted by ribbon() into ordered
// command objects. The writer concatenates commands without spaces, and the
// only letters that appear are the command letters and exponent markers.
function parsePathCommands(d) {
  const tokenRe = /([MAQZ])|(-?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?)/g;
  const tokens = [];
  let match;
  while ((match = tokenRe.exec(d)) !== null) {
    tokens.push(match[1]
      ? {type: "command", value: match[1]}
      : {type: "number", value: Number(match[2])});
  }

  const commands = [];
  let i = 0;
  while (i < tokens.length) {
    const token = tokens[i++];
    assert.strictEqual(token.type, "command", "path data must be tokenized as commands");
    const cmd = token.value;

    if (cmd === "Z") {
      commands.push({cmd});
      continue;
    }

    const arity = cmd === "M" ? 2 : cmd === "Q" ? 4 : 7;
    const numbers = [];
    for (let j = 0; j < arity; j++) {
      const next = tokens[i++];
      assert.ok(next && next.type === "number", `command ${cmd} must be followed by ${arity} numbers`);
      numbers.push(next.value);
    }

    if (cmd === "M") {
      commands.push({cmd, x: numbers[0], y: numbers[1]});
    } else if (cmd === "Q") {
      commands.push({cmd, cx: numbers[0], cy: numbers[1], x: numbers[2], y: numbers[3]});
    } else {
      commands.push({
        cmd,
        rx: numbers[0],
        ry: numbers[1],
        rotation: numbers[2],
        largeArc: numbers[3],
        sweep: numbers[4],
        x: numbers[5],
        y: numbers[6]
      });
    }
  }
  return commands;
}

// Project a chord-layout angle (0 = top) with the same pi/2 conversion and
// optional extra angle shift that the tested accessors apply.
function polarAt(radius, chordAngle, angleShift = 0) {
  const angle = chordAngle + angleShift - HALF_PI;
  return [radius * Math.cos(angle), radius * Math.sin(angle)];
}

function assertPoint(actualX, actualY, expected) {
  assertInDelta(actualX, expected[0], COORD_DELTA);
  assertInDelta(actualY, expected[1], COORD_DELTA);
}

// Wrap an accessor so every invocation records the receiver (caller context)
// and the exact forwarded arguments while still running the real logic.
function recordCall(log, name, fn) {
  return function() {
    log.push({name, thisValue: this, args: Array.prototype.slice.call(arguments)});
    return fn.apply(this, arguments);
  };
}

function callsNamed(log, name) {
  return log.filter((entry) => entry.name === name);
}

// The public forwarding contract: an accessor must run with the ribbon call's
// receiver, receive `firstArg` as its first parameter and every trailing extra
// argument untouched (identity preserved).
function assertCallContract(call, firstArg, receiver, extraArgs) {
  assert.strictEqual(call.thisValue, receiver, "accessor must keep the caller this context");
  assert.strictEqual(call.args.length, extraArgs.length + 1, "all call arguments must be forwarded");
  assert.strictEqual(call.args[0], firstArg, "first argument must be the expected datum");
  extraArgs.forEach((extra, index) => {
    assert.strictEqual(call.args[index + 1], extra, `extra argument #${index + 1} must be forwarded unchanged`);
  });
}

// Exact serialization of the contract fixture below. Wrong endpoint routing,
// dropped extra arguments or a lost receiver all change this string.
const GOLDEN_FORWARDING_PATH = "M20.57386844732709,-56.362362770842736A60,60,0,0,1,54.76583641563127,-24.50924645304943Q0,0,74.53843896520354,38.730106075643874A84,84,0,0,1,15.995502378326304,82.46298505187013Q0,0,20.57386844732709,-56.362362770842736Z";
const GOLDEN_EQUAL_ANGLE_PATH = "M50.81782260555318,-74.28020534187105A90,90,0,0,1,88.69047569896141,-15.297042861021685Q0,0,50.81782260555318,-74.28020534187105Z";
const GOLDEN_SHARED_RADIUS_PATH = "M3.9733866159012248,-19.60133155682483A20,20,0,0,1,15.666538192549668,-12.432199365413288Q0,0,48.50978422917541,35.310067035320756A60,60,0,0,1,2.494839745997426,59.94810901639677Q0,0,3.9733866159012248,-19.60133155682483Z";

it("source and target extractors receive the whole relationship, the caller this and every extra argument", () => {
  const receiver = {view: "relationship-view"};
  const options = {mode: "directed"};
  const token = "request-007";
  const relation = {
    id: "relation-007",
    source: {id: "alpha", radius: 10, startAngle: 0.2, endAngle: 0.8},
    target: {id: "beta", radius: 20, startAngle: 1.2, endAngle: 1.9}
  };
  const log = [];

  const r = ribbon()
    .source(recordCall(log, "source", (d) => d.source))
    .target(recordCall(log, "target", (d) => d.target));

  const d = r.call(receiver, relation, options, token);

  assert.strictEqual(typeof d, "string");
  assert.ok(d.indexOf("M") === 0 && d.charAt(d.length - 1) === "Z");

  const sourceCalls = callsNamed(log, "source");
  const targetCalls = callsNamed(log, "target");
  assert.strictEqual(sourceCalls.length, 1);
  assert.strictEqual(targetCalls.length, 1);
  assertCallContract(sourceCalls[0], relation, receiver, [options, token]);
  assertCallContract(targetCalls[0], relation, receiver, [options, token]);

  // The two extractors resolve to two distinct business objects.
  assert.notStrictEqual(relation.source, relation.target);
});

it("endpoint geometry accessors evaluate the extracted end datum with preserved this and extras, and the path mirrors the forwarded values", () => {
  // One relationship band whose two ends belong to different business objects.
  // Radius and angle values are derived from the endpoint datum PLUS the
  // invocation receiver and the extra positional arguments, so a forwarding
  // mistake changes the rendered coordinates instead of staying invisible.
  const receiver = {unit: 2};
  const options = {radiusK: 3, angleShift: 0.05};
  const gain = 2;
  const relation = {
    id: "relation-42",
    engineering: {id: "dept-engineering", radius: 5, startAngle: 0.30, endAngle: 1.10},
    sales: {id: "dept-sales", radius: 7, startAngle: 2.00, endAngle: 2.90}
  };
  const sourceRadiusValue = relation.engineering.radius * receiver.unit * options.radiusK * gain; // 60
  const targetRadiusValue = relation.sales.radius * receiver.unit * options.radiusK * gain;     // 84
  assert.strictEqual(sourceRadiusValue, 60);
  assert.strictEqual(targetRadiusValue, 84);

  const log = [];
  const r = ribbon()
    .source(recordCall(log, "source", (d) => d.engineering))
    .target(recordCall(log, "target", (d) => d.sales))
    .padAngle(recordCall(log, "padAngle", () => 0))
    .sourceRadius(recordCall(log, "sourceRadius", function(end, o, g) {
      return end.radius * this.unit * o.radiusK * g;
    }))
    .targetRadius(recordCall(log, "targetRadius", function(end, o, g) {
      return end.radius * this.unit * o.radiusK * g;
    }))
    .startAngle(recordCall(log, "startAngle", function(end, o) {
      return end.startAngle + o.angleShift;
    }))
    .endAngle(recordCall(log, "endAngle", function(end, o) {
      return end.endAngle + o.angleShift;
    }));

  const d = r.call(receiver, relation, options, gain);

  // Exact public callback order for one ribbon invocation.
  assert.deepStrictEqual(log.map((entry) => entry.name), [
    "source", "target", "padAngle",
    "sourceRadius", "startAngle", "endAngle",
    "targetRadius", "startAngle", "endAngle"
  ]);

  // Whole-relationship extractors keep the original call arguments.
  assertCallContract(callsNamed(log, "source")[0], relation, receiver, [options, gain]);
  assertCallContract(callsNamed(log, "target")[0], relation, receiver, [options, gain]);
  assertCallContract(callsNamed(log, "padAngle")[0], relation, receiver, [options, gain]);

  // Source-side geometry is evaluated against the extracted source object...
  assertCallContract(callsNamed(log, "sourceRadius")[0], relation.engineering, receiver, [options, gain]);
  assertCallContract(callsNamed(log, "startAngle")[0], relation.engineering, receiver, [options, gain]);
  assertCallContract(callsNamed(log, "endAngle")[0], relation.engineering, receiver, [options, gain]);
  // ...and target-side geometry against the distinct target object.
  assertCallContract(callsNamed(log, "targetRadius")[0], relation.sales, receiver, [options, gain]);
  assertCallContract(callsNamed(log, "startAngle")[1], relation.sales, receiver, [options, gain]);
  assertCallContract(callsNamed(log, "endAngle")[1], relation.sales, receiver, [options, gain]);

  // The rendered band must carry exactly the geometry the callbacks produced.
  const commands = parsePathCommands(d);
  assert.deepStrictEqual(commands.map((c) => c.cmd), ["M", "A", "Q", "A", "Q", "Z"]);
  const [move, sourceArc, joinToTarget, targetArc, closeToSource, close] = commands;

  assertPoint(move.x, move.y, polarAt(sourceRadiusValue, relation.engineering.startAngle, options.angleShift));
  assert.strictEqual(sourceArc.rx, sourceRadiusValue);
  assert.strictEqual(sourceArc.ry, sourceRadiusValue);
  assert.strictEqual(sourceArc.rotation, 0);
  assert.strictEqual(sourceArc.largeArc, 0);
  assert.strictEqual(sourceArc.sweep, 1);
  assertPoint(sourceArc.x, sourceArc.y, polarAt(sourceRadiusValue, relation.engineering.endAngle, options.angleShift));

  assert.strictEqual(joinToTarget.cx, 0);
  assert.strictEqual(joinToTarget.cy, 0);
  assertPoint(joinToTarget.x, joinToTarget.y, polarAt(targetRadiusValue, relation.sales.startAngle, options.angleShift));

  assert.strictEqual(targetArc.rx, targetRadiusValue);
  assert.strictEqual(targetArc.ry, targetRadiusValue);
  assert.strictEqual(targetArc.largeArc, 0);
  assert.strictEqual(targetArc.sweep, 1);
  assertPoint(targetArc.x, targetArc.y, polarAt(targetRadiusValue, relation.sales.endAngle, options.angleShift));

  assert.strictEqual(closeToSource.cx, 0);
  assert.strictEqual(closeToSource.cy, 0);
  assertPoint(closeToSource.x, closeToSource.y, polarAt(sourceRadiusValue, relation.engineering.startAngle, options.angleShift));
  assert.strictEqual(close.cmd, "Z");

  // Pin the complete serialization so any mis-forwarded argument is a path diff.
  assert.strictEqual(d, GOLDEN_FORWARDING_PATH);
});

it("keeps distinct endpoint identities and radii when both ends report the same angle interval", () => {
  // Trap fixture: the two business objects share the exact angular interval but
  // have different ids and very different radii. Equal angles must not make
  // the test assume the ends are the same object or the same radius.
  const receiver = {unit: 10};
  const options = {factor: 1};
  const trace = "trace-equal-angle";
  const relation = {
    id: "relation-equal-angle",
    link: {
      from: {id: "warehouse-east", radius: 9, startAngle: 0.6, endAngle: 1.4},
      to: {id: "warehouse-west", radius: 23, startAngle: 0.6, endAngle: 1.4}
    }
  };
  const log = [];

  const r = ribbon()
    .source(recordCall(log, "source", (d) => d.link.from))
    .target(recordCall(log, "target", (d) => d.link.to))
    .sourceRadius(recordCall(log, "sourceRadius", function(end, o) {
      return end.radius * this.unit * o.factor;
    }))
    .targetRadius(recordCall(log, "targetRadius", function(end, o) {
      return end.radius * this.unit * o.factor;
    }))
    .startAngle(recordCall(log, "startAngle", (end) => end.startAngle))
    .endAngle(recordCall(log, "endAngle", (end) => end.endAngle));

  const d = r.call(receiver, relation, options, trace);

  const from = relation.link.from;
  const to = relation.link.to;
  const sourceRadiusValue = from.radius * receiver.unit * options.factor; // 90
  const targetRadiusValue = to.radius * receiver.unit * options.factor;     // 230
  assert.notStrictEqual(from, to);
  assert.notStrictEqual(from.id, to.id);
  assert.notStrictEqual(sourceRadiusValue, targetRadiusValue);

  // Despite identical angle intervals, every callback still receives its own
  // endpoint object plus the unchanged receiver and extra arguments.
  assertCallContract(callsNamed(log, "source")[0], relation, receiver, [options, trace]);
  assertCallContract(callsNamed(log, "target")[0], relation, receiver, [options, trace]);
  assertCallContract(callsNamed(log, "sourceRadius")[0], from, receiver, [options, trace]);
  assertCallContract(callsNamed(log, "targetRadius")[0], to, receiver, [options, trace]);
  assertCallContract(callsNamed(log, "startAngle")[0], from, receiver, [options, trace]);
  assertCallContract(callsNamed(log, "endAngle")[0], from, receiver, [options, trace]);
  assertCallContract(callsNamed(log, "startAngle")[1], to, receiver, [options, trace]);
  assertCallContract(callsNamed(log, "endAngle")[1], to, receiver, [options, trace]);

  // Coincident intervals hit the ribbon's same-angle short-circuit, so the
  // emitted path contains only the source arc at the source radius. The target
  // radius/identity are pinned by the callback contract above rather than by
  // the shared angles; the path must not silently carry the target radius.
  const commands = parsePathCommands(d);
  assert.deepStrictEqual(commands.map((c) => c.cmd), ["M", "A", "Q", "Z"]);
  const [move, arc, quad, close] = commands;

  assert.strictEqual(arc.rx, sourceRadiusValue);
  assert.strictEqual(arc.ry, sourceRadiusValue);
  assertPoint(move.x, move.y, polarAt(sourceRadiusValue, from.startAngle));
  assertPoint(arc.x, arc.y, polarAt(sourceRadiusValue, from.endAngle));
  assert.strictEqual(quad.cx, 0);
  assert.strictEqual(quad.cy, 0);
  assertPoint(quad.x, quad.y, polarAt(sourceRadiusValue, from.startAngle));
  assert.strictEqual(close.cmd, "Z");
  assert.ok(!commands.some((c) => c.cmd === "A" && (c.rx === targetRadiusValue || c.ry === targetRadiusValue)));

  assert.strictEqual(d, GOLDEN_EQUAL_ANGLE_PATH);
});

it("ribbon.radius(accessor) fans the shared radius callback out to both endpoint evaluations with context and extras", () => {
  const receiver = {multiplier: 2};
  const extra = 1;
  const relation = {
    id: "relation-shared-radius",
    a: {id: "end-a", r: 10, startAngle: 0.2, endAngle: 0.9},
    b: {id: "end-b", r: 30, startAngle: 2.2, endAngle: 3.1}
  };
  const log = [];
  const sharedRadius = recordCall(log, "radius", function(end, k) {
    return end.r * this.multiplier * k;
  });

  const r = ribbon()
    .source((d) => d.a)
    .target((d) => d.b)
    .radius(sharedRadius)
    .startAngle((d) => d.startAngle)
    .endAngle((d) => d.endAngle);

  // ribbon.radius replaces both per-end radius accessors with the same callback.
  assert.strictEqual(r.sourceRadius(), sharedRadius);
  assert.strictEqual(r.targetRadius(), sharedRadius);

  const d = r.call(receiver, relation, extra);

  const radiusCalls = callsNamed(log, "radius");
  assert.strictEqual(radiusCalls.length, 2);
  assertCallContract(radiusCalls[0], relation.a, receiver, [extra]);
  assertCallContract(radiusCalls[1], relation.b, receiver, [extra]);

  const commands = parsePathCommands(d);
  assert.deepStrictEqual(commands.map((c) => c.cmd), ["M", "A", "Q", "A", "Q", "Z"]);
  assert.strictEqual(commands[1].rx, 20); // end-a: 10 * this.multiplier(2) * extra(1)
  assert.strictEqual(commands[3].rx, 60); // end-b: 30 * 2 * 1
  assertPoint(commands[1].x, commands[1].y, polarAt(20, relation.a.endAngle));
  assertPoint(commands[3].x, commands[3].y, polarAt(60, relation.b.endAngle));

  assert.strictEqual(d, GOLDEN_SHARED_RADIUS_PATH);
});
