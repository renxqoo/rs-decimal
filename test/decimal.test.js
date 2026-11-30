import assert from "node:assert/strict";
import { test } from "node:test";
import { createRequire } from "node:module";
import Decimal from "rs-decimal";

test("the public API adds decimal fractions exactly through the Rust module", () => {
  assert.equal(new Decimal("0.1").plus("0.2").toString(), "0.3");
});

test("decimal strings and bigint values round-trip beyond the JavaScript safe-integer range", () => {
  const integer = "9007199254740993";
  const amount = "9007199254740993.123456789012345678";
  assert.equal(new Decimal(amount).toString(), amount);
  assert.equal(new Decimal(9007199254740993n).toString(), integer);
});

test("arithmetic returns a new decimal and uses the receiver's precision", () => {
  const ShortDecimal = Decimal.clone({ precision: 3 });
  const original = new ShortDecimal("12.3456789");
  const result = original.minus("0.0006789").times("2");
  assert.ok(result instanceof ShortDecimal);
  assert.equal(result.toString(), "24.6");
  assert.equal(original.toString(), "12.3456789");
  assert.equal(new Decimal(original).minus("0.0006789").toString(), "12.345");
});

test("comparison uses the full value across constructors", () => {
  const ShortDecimal = Decimal.clone({ precision: 1 });
  const quantity = new ShortDecimal("9007199254740993.01");
  assert.equal(quantity.comparedTo("9007199254740993"), 1);
  assert.equal(quantity.comparedTo("9007199254740993.0100"), 0);
  assert.equal(quantity.comparedTo("9007199254740993.02"), -1);
});

test("division rounds once using the quotient and the remaining digits", () => {
  const ShortDecimal = Decimal.clone({ precision: 3 });
  assert.equal(new ShortDecimal("124499").div("100000").toString(), "1.24");
  assert.equal(new ShortDecimal("124501").div("100000").toString(), "1.25");
  assert.equal(new ShortDecimal("9999").div("10").toString(), "1000");
  assert.equal(new Decimal("1").div("3").toString(), "0.33333333333333333333");
});

for (const [name, rounding, positive, negative] of [
  ["away from zero", Decimal.ROUND_UP, "0.13", "-0.13"],
  ["toward zero", Decimal.ROUND_DOWN, "0.12", "-0.12"],
  ["toward positive infinity", Decimal.ROUND_CEIL, "0.13", "-0.12"],
  ["toward negative infinity", Decimal.ROUND_FLOOR, "0.12", "-0.13"],
  ["half up", Decimal.ROUND_HALF_UP, "0.13", "-0.13"],
  ["half down", Decimal.ROUND_HALF_DOWN, "0.12", "-0.12"],
  ["half even", Decimal.ROUND_HALF_EVEN, "0.12", "-0.12"],
  ["half ceil", Decimal.ROUND_HALF_CEIL, "0.13", "-0.12"],
  ["half floor", Decimal.ROUND_HALF_FLOOR, "0.12", "-0.13"],
]) {
  test("rounds an exact signed midpoint " + name, () => {
    const D = Decimal.clone({ precision: 2, rounding });
    assert.equal(new D("1").div("8").toString(), positive);
    assert.equal(new D("-1").div("8").toString(), negative);
    assert.equal(new D("0.125").toFixed(2), positive);
    assert.equal(new D("-0.125").toDecimalPlaces(2).toString(), negative);
  });
}

test("sum rounds only the final total, including after cancellation", () => {
  const D = Decimal.clone({ precision: 3 });
  assert.equal(D.sum("1", "0.004", "0.004").toString(), "1.01");
  assert.equal(D.sum("1e10000", "-1e10000", "0.0004").toString(), "0.0004");
  assert.equal(D.sum("9e10000", "9e10000", "-9e10000").toString(), "9e+10000");
});

test("directed sum preserves the sign of tiny terms until the final rounding", () => {
  const terms = ["-1e-12", "-1e48", "0.005"];
  const Up = Decimal.clone({ rounding: Decimal.ROUND_UP });
  const Down = Decimal.clone({ rounding: Decimal.ROUND_DOWN });
  assert.equal(Up.sum(...terms).toString(), "-1e+48");
  assert.equal(Down.sum(...terms).toString(), "-9.9999999999999999999e+47");
});

test("formatting separates fixed decimal places from significant digits", () => {
  const D = Decimal.clone({ precision: 2, rounding: Decimal.ROUND_HALF_EVEN });
  const amount = new D("-1.005");
  assert.equal(amount.toFixed(2), "-1.00");
  assert.equal(amount.toFixed(2, Decimal.ROUND_HALF_UP), "-1.01");
  assert.equal(new D("0.125").toFixed(5), "0.12500");
  assert.equal(new D("+.125e+3").toFixed(), "125");
  assert.equal(new D("1e-6").toString(), "0.000001");
  assert.equal(new D("1e-7").toString(), "1e-7");
  assert.equal(new D("1e21").toString(), "1e+21");
  assert.equal(JSON.stringify({ amount }), '{"amount":"-1.005"}');
});

test("negative zero has the upstream sign in JSON and Number conversion", () => {
  assert.equal(new Decimal("-0.00").toJSON(), "-0");
  assert.equal(new Decimal("-0.001").toFixed(2), "-0.00");
  assert.equal(new Decimal("0").div("-2").toNumber(), -0);
  assert.equal(new Decimal("0").div("-2").toString(), "0");
});

test("compact cancellation followed by multiplication preserves the negative zero", () => {
  const value = new Decimal("-92.9493").minus("-92.9493").mul("-92.9493");
  assert.equal(value.toJSON(), "-0");
  assert.equal(value.s, -1);
  assert.equal(value.isZero(), true);
});

for (const value of [9007199254740992, 0.1, null, {}, "1e", "1_000", " 1", "0x10"]) {
  test("rejects a value outside the supported decimal input contract (" + JSON.stringify(value) + ")", () => {
    assert.throws(() => new Decimal(value), { name: typeof value === "number" ? "TypeError" : "Error" });
  });
}

test("rejects a binary floating-point operand in arithmetic and summation", () => {
  assert.throws(() => new Decimal("0.1").plus(0.2), TypeError);
  assert.throws(() => Decimal.sum("0.1", 0.2), TypeError);
});

test("rejects unwrapped native objects at the public constructor and arithmetic boundary", () => {
  const { ArithmeticOperation, NativeDecimal } = createRequire(import.meta.url)("../rs-decimal.node");
  const raw = new NativeDecimal("1");
  assert.throws(() => new Decimal(raw), { name: "Error" });
  assert.throws(() => new Decimal(Object.create(NativeDecimal.prototype)), { name: "Error" });
  assert.throws(() => new Decimal("0.1").plus(raw), { name: "Error" });
  assert.throws(() => raw.calculate({}, ArithmeticOperation.Plus, 20, 4));
});

test("validates the precision and rounding settings before creating a constructor", () => {
  assert.throws(() => Decimal.clone({ precision: 0 }), RangeError);
  assert.throws(() => Decimal.clone({ precision: 10001 }), RangeError);
  assert.throws(() => Decimal.clone({ precision: 2.5 }), RangeError);
  assert.throws(() => Decimal.clone({ rounding: 9 }), RangeError);
  assert.throws(() => Decimal.clone({ rounding: null }), RangeError);
});

test("zero divisors produce signed infinity or NaN and an empty sum is rejected", () => {
  assert.equal(new Decimal("0").div("0").toString(), "NaN");
  assert.equal(new Decimal("1").div("-0").toString(), "-Infinity");
  assert.throws(() => Decimal.sum(), RangeError);
});

test("enforces the exponent, input, and fixed output limits", () => {
  assert.equal(new Decimal("-1e10000").toFixed(10000).length, 20003);
  assert.equal(new Decimal("1e-10000").toString(), "1e-10000");
  assert.throws(() => new Decimal("1e10001"), RangeError);
  assert.throws(() => new Decimal("10e10000"), RangeError);
  assert.throws(() => new Decimal("1".repeat(10001)), RangeError);
  assert.throws(() => new Decimal("1e-10000").div("2"), RangeError);
  assert.throws(() => new Decimal("9.99e10000").toDecimalPlaces(10001), RangeError);
  assert.throws(() => new Decimal("1").toFixed(0.5), { name: "Error" });
});

test("a maximum-width fraction remains usable after crossing the native string boundary", () => {
  const D = Decimal.clone({ precision: 10000 });
  for (let zeros = 0; zeros <= 5; zeros++) {
    const digits = "1".repeat(10000 - zeros);
    const input = digits + "e-10000";
    const display = "0." + "0".repeat(zeros) + digits;
    const value = new D(input);
    assert.equal(value.toString(), display, "exponent " + (-zeros - 1));
    assert.equal(value.toJSON(), display);
    assert.equal(value.plus("0").toString(), display);
    assert.equal(value.cmp(new D(input)), 0);
    assert.throws(() => new D(display), RangeError);
  }
});

test("batch sums preserve mixed Decimal, bigint, and string operands", () => {
  const D = Decimal.clone({ precision: 3 });
  const small = new Decimal("0.004");
  assert.equal(D.sum(small, 1n, "0.004").toString(), "1.01");
  assert.equal(D.sum(small, small, new Decimal("1")).toString(), "1.01");
  assert.equal(small.plus(1n).toString(), "1.004");
});

for (const invalid of ["2\n3", "2\n", "\n2", "2\u0000", ""]) {
  test("batch sums reject invalid text without splitting it into valid decimals (" + JSON.stringify(invalid) + ")", () => {
    assert.throws(() => Decimal.sum("1", invalid), { name: "Error" });
  });
}

test("batch sums handle valid inputs larger than the packed data limit", () => {
  const padded = "0".repeat(9999) + "1";
  assert.equal(Decimal.sum(...Array(7).fill(padded)).toString(), "7");
});

test("text arithmetic and comparison preserve decimal parser errors", () => {
  const valid = new Decimal("1");
  assert.throws(() => valid.plus("1e"), { name: "Error" });
  assert.throws(() => valid.comparedTo("1e10001"), RangeError);
});

test("batch sums report the first invalid operand in input order", () => {
  assert.throws(() => Decimal.sum("1e10001", 0.5), RangeError);
  assert.throws(() => Decimal.sum(0.5, "1e10001"), TypeError);
});

test("a short arithmetic chain rounds each operation and formats through the fused binding", (t) => {
  const bindings = createRequire(import.meta.url)("../rs-decimal.node");
  const calculate = t.mock.method(bindings, "calculatePair");
  const format = t.mock.method(bindings, "formatChain");
  try {
    const D = Decimal.clone({ precision: 3 });
    const chain = new D("1").plus("0.004").plus("0.004").times("2").div("4");
    assert.ok(chain instanceof D);
    assert.equal(chain.toString(), "0.5");
    assert.equal(calculate.mock.callCount(), 0);
    assert.equal(format.mock.callCount(), 1);
  } finally {
    calculate.mock.restore();
    format.mock.restore();
  }
});

test("branching and reading a deferred operand leaves independent decimal values", () => {
  const start = new Decimal("0.1").plus("0.2");
  const product = start.times("2");
  const difference = start.minus("0.4");
  assert.equal(start.toString(), "0.3");
  assert.equal(start.plus("0.4").toString(), "0.7");
  assert.equal(JSON.stringify(product), '"0.6"');
  assert.equal(difference.toString(), "-0.1");
  assert.equal(new Decimal("1").plus(difference).toFixed(2), "0.90");
});

test("an intermediate result keeps the settings from the operation that produced it", () => {
  const D = Decimal.clone({ precision: 3 });
  const value = new D("9.8765").plus("0.0001");
  Object.defineProperty(D, "precision", { value: 6 });
  assert.equal(value.plus("0.0001").toString(), "9.8801");
  assert.equal(value.toString(), "9.88");
});

test("invalid operands cause synchronous errors even when a chain result is discarded", () => {
  const value = new Decimal("0.1").plus("0.2");
  assert.equal(value.div("0").toString(), "Infinity");
  assert.throws(() => value.plus("2\n"), { name: "Error" });
  assert.throws(() => value.times("1e10001"), RangeError);
  assert.throws(() => new Decimal("9e10000").times("2"), RangeError);
  assert.throws(() => new Decimal("1e-10000").div("2"), RangeError);
  assert.equal(value.toString(), "0.3");
});

test("chains that cross the fused range keep the same result and error semantics", () => {
  const D = Decimal.clone({ precision: 38 });
  let total = new D("999999999999999999");
  for (let index = 0; index < 12; index++) {
    total = total.plus("1");
  }
  assert.equal(total.toFixed(), "1000000000000000011");
  assert.equal(total.plus("1e-20").toString(), "1000000000000000011");
  assert.equal(total.div("-0").toString(), "-Infinity");
});

test("a user subclass still receives each new result synchronously", () => {
  const observed = [];
  class TaggedDecimal extends Decimal {
    constructor(input) {
      super(input);
      observed.push(typeof input);
    }
  }
  const value = new TaggedDecimal("0.1").plus("0.2").times("3");
  assert.deepEqual(observed, ["string", "object", "object"]);
  assert.ok(value instanceof TaggedDecimal);
  assert.equal(value.toString(), "0.9");
});

test("compact literals retain formatting at the scientific notation boundary", () => {
  assert.equal(new Decimal("-.0000001").toString(), "-1e-7");
  assert.equal(new Decimal("+.000001").toString(), "0.000001");
  assert.equal(new Decimal("00012.34000").toString(), "12.34");
  assert.equal(new Decimal("-0.").toString(), "0");
  assert.equal(new Decimal("99999999999999").toString(), "99999999999999");
});

test("compact division carries a rounded tail and preserves its sign", () => {
  assert.equal(new Decimal("12345715803703").div("1000003").toString(), "12345678.7666667");
  assert.equal(new Decimal("-12345715803703").div("1000003").toString(), "-12345678.7666667");
  assert.equal(new Decimal("-3429.509115").div("7").toString(), "-489.92987357142857143");
  assert.equal(new Decimal("0.000001").div("2").toString(), "5e-7");
});

test("operations beyond the compact coefficient or scale use the full decimal range", () => {
  assert.equal(new Decimal("99999999999999").plus("1").toString(), "100000000000000");
  assert.equal(new Decimal("0.0000000000001").times("0.0000000000001").toString(), "1e-26");
  assert.equal(new Decimal("99999999999999").times("99999999999999").toString(), "9.9999999999998e+27");
  assert.equal(new Decimal("0.4").div("0.00").toString(), "Infinity");
  assert.throws(() => new Decimal("0.4").plus("1.0x"), { name: "Error" });
});

test("the full core can compare, sum, and format compact arithmetic results", () => {
  const value = new Decimal("0.01").plus("0.02");
  assert.equal(new Decimal(value).comparedTo("0.03"), 0);
  assert.equal(Decimal.sum(value, new Decimal("-0.01"), "0.005").toFixed(3), "0.025");
  assert.equal(value.toDecimalPlaces(1).toString(), "0");
  assert.equal(value.toFixed(4), "0.0300");
});

test("short terminating divisions preserve sign, scale, and canonical output", () => {
  assert.equal(new Decimal("12.5").div("10").toString(), "1.25");
  assert.equal(new Decimal("-29").div("16").toString(), "-1.8125");
  assert.equal(new Decimal("225").div("12").toString(), "18.75");
  assert.equal(new Decimal("208").div("16").toString(), "13");
  assert.equal(new Decimal("12").div("0.002").toString(), "6000");
  assert.equal(new Decimal("0.00000012").div("2").toString(), "6e-8");
  assert.equal(new Decimal("0.000012").div("160").toString(), "7.5e-8");
});

test("a recurring quotient following an exact quotient retains 20 significant digits", () => {
  const value = new Decimal("124").div("8");
  assert.equal(new Decimal("12").div("7").toString(), "1.7142857142857142857");
  assert.equal(value.div("9").toString(), "1.7222222222222222222");
  assert.equal(value.toString(), "15.5");
  assert.equal(value.div("00").toString(), "Infinity");
  assert.throws(() => value.plus("0x"), { name: "Error" });
});

test("compact sums preserve a shared scale across changes in integer width", (t) => {
  const bindings = createRequire(import.meta.url)("../rs-decimal.node");
  const sum = t.mock.method(bindings, "sumStrings");
  try {
    assert.equal(Decimal.sum("1.1250", "99.9999", "100.0001", "9.1250").toString(), "210.25");
    assert.equal(Decimal.sum("00001.01", "9.00", "123456.78", "10.90").toFixed(3), "123477.690");
    assert.equal(Decimal.sum("0.0000001", "0.0000002").toString(), "3e-7");
    assert.equal(sum.mock.callCount(), 0);
    assert.equal(Decimal.sum("0.01", "0.002").toString(), "0.012");
    assert.equal(sum.mock.callCount(), 1);
  } finally {
    sum.mock.restore();
  }
});

test("compact sums validate the current payload after reusing the input buffer", () => {
  assert.equal(Decimal.sum(...Array(128).fill("999.00")).toString(), "127872");
  assert.equal(Decimal.sum("1.2", "3.4").toString(), "4.6");
  assert.throws(() => Decimal.sum("1.25\n3.75", "5.00"), { name: "Error" });
  assert.throws(() => Decimal.sum("1.25", "5.00\n"), { name: "Error" });
  assert.throws(() => Decimal.sum("1.25", "2.\u01315"), { name: "Error" });
  assert.throws(() => Decimal.sum("1.25", "3..5", "10.00"), { name: "Error" });
});

test("mixed scales, long coefficients and cancellation retain complete sum precision", () => {
  assert.equal(Decimal.sum("1.2300", "-2.0", "3.00001", "1e1").toString(), "12.23001");
  assert.equal(Decimal.sum("9007199254740993.001", "0.009", "-9007199254740993").toString(), "0.01");
});

test("a configured output precision rounds the exact packed total once", () => {
  const original = Object.getOwnPropertyDescriptor(Decimal, "precision");
  Object.defineProperty(Decimal, "precision", { value: 3, configurable: true });
  try {
    assert.equal(Decimal.sum("1.000", "0.004", "0.004").toString(), "1.01");
  } finally {
    Object.defineProperty(Decimal, "precision", original);
  }
});
