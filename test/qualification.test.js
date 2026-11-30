import assert from "node:assert/strict";
import test from "node:test";
import { inspect } from "node:util";
import { execFileSync } from "node:child_process";
import Reference from "decimal.js";
import Decimal from "rs-decimal";

for (const [name, constructor, config, input, increment] of [
  ["Wasm", Decimal, {}, "0.1", "0.1"],
  ["deferred", Decimal.clone(), {}, "0.1", "0.1"],
  ["per-step rounding", Decimal.clone({ precision: 3 }), { precision: 3 }, "1", "0.004"],
  ["wide native", Decimal.clone({ precision: 80 }), { precision: 80 }, "9007199254740993123456789.01234567890123456789", "1e-20"],
]) test(name + " completes 100,000 additions with no intermediate terminal reads", () => {
  const length = 100_000;
  const R = Reference.clone(config);
  let actual = new constructor(input);
  let reference = new R(input);
  const collect = globalThis.Bun ? () => Bun.gc(true) : globalThis.gc;
  const samples = [];
  for (let index = 0; index < length; index++) {
    actual = actual.plus(increment);
    reference = reference.plus(increment);
    if (collect && (index + 1) % 20_000 === 0) {
      collect();
      samples.push(process.memoryUsage().heapUsed);
    }
  }
  if (samples.length) assert.ok(Math.max(...samples) - Math.min(...samples) < 2 * 1024 * 1024, JSON.stringify(samples));
  assert.equal(actual.toString(), reference.toString());
  assert.equal(actual.s, reference.s);
  assert.equal(actual.e, reference.e);
  assert.equal(actual.cmp(reference.toString()), 0);
  assert.equal(actual.cmp(reference.minus("1").toString()), 1);
});

test("installed decimal.js and the Rust class construct from each other's values", () => {
  const D = Decimal.clone({ precision: 32 });
  const values = [
    new D("1").div("7"), new Decimal("0.125"), new D("-0"), new D("Infinity"),
    new D("NaN"), new D("1e-18"), new D("-9007199254740993.123456789012345678"),
  ];
  for (const actual of values) {
    const reference = new Reference(actual);
    assert.ok(Reference.isDecimal(actual));
    assert.ok(Decimal.isDecimal(reference));
    assert.equal(actual.valueOf(), reference.valueOf());
    assert.deepEqual(actual.d, reference.d);
    assert.equal(new Decimal(reference).valueOf(), actual.valueOf());
    assert.equal(new D(actual).valueOf(), actual.valueOf());
    assert.equal(JSON.stringify(actual), JSON.stringify(reference));
    assert.equal(Object.prototype.toString.call(actual), Object.prototype.toString.call(reference));
  }
  assert.ok(values[0] instanceof D);
  assert.ok(values[0] instanceof Decimal);
  assert.deepEqual(Object.keys(values[0]), []);
  assert.deepEqual(Object.keys(new Reference(values[0])), ["constructor", "s", "e", "d"]);
  assert.throws(() => { values[0].d = []; }, TypeError);
  const digits = values[0].d;
  assert.throws(() => { digits[0] = 0; }, TypeError);
  assert.notEqual(values[0].toString(), "0");
});

test("aggregates accept compact, wide, lazy and installed decimal.js values together", () => {
  const D = Decimal.clone({ precision: 25 });
  const R = Reference.clone({ precision: 25 });
  const values = [new Decimal("3.2"), new D("9007199254740993.125"), new D("36").div("7"), new R("4.001")];
  const reference = values.map(value => new R(value));
  for (const method of ["max", "min", "sum", "hypot"]) {
    for (const inputs of [values, ["-0", "0"], ["NaN", "1"], ["1", "NaN"], ["NaN", "Infinity"]]) {
      const expected = inputs === values ? reference : inputs;
      assert.equal(D[method](...inputs).valueOf(), R[method](...expected).valueOf(), method);
    }
  }
  assert.equal(D.hypot("Infinity", null).valueOf(), R.hypot("Infinity", null).valueOf());
  assert.throws(() => D.hypot(null, "Infinity"), { name: "Error" });
});

test("debug inspection renders only public numeric text", () => {
  const D = Decimal.clone();
  for (const [value, text] of [[new D("12").div("7"), "1.7142857142857142857"], [new D("NaN"), "NaN"], [new D("-Infinity"), "-Infinity"]]) {
    assert.equal(inspect(value), text);
    if (globalThis.Bun) assert.equal(Bun.inspect(value), text);
  }
  const url = JSON.stringify(new URL("../index.js", import.meta.url).href);
  const consoleOutput = execFileSync(process.execPath, ["--eval", `import(${url}).then(({ default: Decimal }) => {
    const D = Decimal.clone();
    console.log(new D("12").div("7"), new D("NaN"), new D("-Infinity"));
  });`], { encoding: "utf8" });
  assert.equal(consoleOutput, "1.7142857142857142857 NaN -Infinity\n");
});

test("malformed inputs are rejected synchronously without coercion or state changes", () => {
  const D = Decimal.clone();
  const pending = new D("1").div("3");
  let getterCalls = 0;
  const mutate = () => { getterCalls++; D.set({ precision: 1 }); throw new Error("coercion"); };
  const hostile = { get toString() { return mutate(); }, get valueOf() { return mutate(); }, get toStringTag() { return mutate(); } };
  const polluted = Object.assign(Object.create({ toStringTag: "[object Decimal]", s: 1, e: 0, d: [3] }), {});
  const malformed = [
    "123\u0000456", "\0", "1.23\0abc", undefined, null, Symbol("state"),
    "\ud800", "\udfff", " ".repeat(10_000) + "1", "1" + " ".repeat(10_000), hostile, polluted,
  ];
  for (const input of malformed) {
    assert.throws(() => new D(input));
    assert.throws(() => { pending.plus(input); });
    assert.throws(() => { pending.pow(input); });
  }
  for (const input of malformed.slice(0, 10)) {
    const errorKind = (Constructor) => {
      try { new Constructor(input); } catch (error) { return error.constructor; }
    };
    assert.equal(errorKind(D), errorKind(Reference));
  }
  assert.equal(D.isDecimal(hostile), false);
  assert.equal(D.isDecimal(polluted), false);
  const revoked = Proxy.revocable([], {});
  const foreign = new Reference("1");
  foreign.d = revoked.proxy;
  revoked.revoke();
  assert.equal(D.isDecimal(foreign), false);
  assert.throws(() => new D(foreign), { name: "Error" });
  assert.equal(getterCalls, 0);
  assert.equal(D.precision, 20);
  assert.equal(pending.toString(), "0.33333333333333333333");
  assert.equal(new D(9007199254740993n).valueOf(), "9007199254740993");
});

test("huge exponents and display requests fail within the workspace budget", () => {
  const inputs = [
    () => new Decimal("1e999999999"),
    () => new Decimal("1e-999999999"),
    () => new Decimal("2").pow("999999999"),
    () => new Decimal("242580000").sinh(),
    () => new Decimal("1").toFixed(999999999),
  ];
  for (const execute of inputs) {
    assert.throws(execute, RangeError);
    const started = performance.now();
    assert.throws(execute, RangeError);
    assert.ok(performance.now() - started < 10);
  }
  assert.equal(new Reference("1e999999999").e, 999999999);
  assert.equal(new Reference("2").pow("999999999").e, 301029995);
});

test("bounded powers and exact fractional powers and logs return synchronously", () => {
  const cases = [
    ["16", "pow", "0.25", "2"],
    ["2", "log", "16", "0.25"],
    ["9.99e-400", "pow", "25.05", null],
    ["0.9999999999999999999999999999", "pow", "-Infinity", "NaN"],
  ];
  for (const rounding of [Decimal.ROUND_CEIL, Decimal.ROUND_FLOOR, Decimal.ROUND_HALF_UP]) {
    const D = Decimal.clone({ rounding });
    const R = Reference.clone({ rounding });
    for (const [input, method, operand, exact] of cases) {
      const reference = new R(input)[method](operand).toString();
      assert.equal(new D(input)[method](operand).toString(), exact ?? reference);
    }
  }
});

test("directed rounding sees a tiny term on the correct side of its anchor", () => {
  const methods = ["exp", "cos", "cosh", "sin", "tan", "asin", "atan", "sinh", "tanh", "asinh", "atanh"];
  for (const rounding of [Decimal.ROUND_CEIL, Decimal.ROUND_FLOOR, Decimal.ROUND_HALF_UP]) {
    const D = Decimal.clone({ rounding });
    const R = Reference.clone({ rounding });
    for (const input of ["1e-400", "-1e-400"]) {
      for (const method of methods) {
        assert.equal(new D(input)[method]().valueOf(), new R(input)[method]().valueOf(), input + " " + method);
      }
    }
  }
});

test("inverse sine accepts tiny operands whose square is below the supported exponent range", () => {
  for (const rounding of [Decimal.ROUND_HALF_UP, Decimal.ROUND_CEIL, Decimal.ROUND_FLOOR]) {
    const D = Decimal.clone({ rounding });
    const R = Reference.clone({ rounding });
    for (const input of ["1e-6000", "-1e-6000", "9e-10000"]) {
      assert.equal(new D(input).asin().valueOf(), new R(input).asin().valueOf());
    }
  }
});

test("hyperbolic tangent stays finite when sinh and cosh exceed the exponent limit", () => {
  for (const rounding of [Decimal.ROUND_HALF_UP, Decimal.ROUND_CEIL, Decimal.ROUND_FLOOR]) {
    const D = Decimal.clone({ rounding });
    assert.equal(new D("24000").tanh().valueOf(), "1");
    assert.equal(new D("-24000").tanh().valueOf(), "-1");
    assert.throws(() => new D("24001").tanh(), RangeError);
  }
});

test("rounded inputs near trigonometric endpoints follow installed decimal.js", () => {
  const cases = [
    ["0.99999999999999868223412295295601374665", "asin", { precision: 38, rounding: 4 }],
    ["1.5707963267948966192", "tan", { precision: 20, rounding: 3 }],
    ["49.9", "tanh", { precision: 3, rounding: 3 }],
    ["-6.8678308360248557902e-20", "asin", { precision: 20, rounding: 0 }],
  ];
  for (const [input, method, options] of cases) {
    const D = Decimal.clone(options);
    const R = Reference.clone({ ...options });
    assert.equal(new D(input)[method]().valueOf(), new R(input)[method]().valueOf(), method);
  }
});

test("compact and native arithmetic and formatting do not traverse the coefficient getter", (t) => {
  const read = t.mock.getter(Decimal.prototype, "d", () => { throw new Error("coefficient read"); });
  const Lazy = Decimal.clone();
  assert.equal(new Decimal("0.1").plus("0.2").toJSON(), "0.3");
  assert.equal(new Lazy("1").div("3").valueOf(), "0.33333333333333333333");
  assert.equal(new Lazy("9007199254740993.001").plus("0.009").toString(), "9007199254740993.01");
  assert.equal(read.mock.callCount(), 0);
});
