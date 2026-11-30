import assert from "node:assert/strict";
import test from "node:test";
import Decimal from "rs-decimal";
import Reference from "decimal.js";

test("wide sums carry and borrow across multiple blocks without losing fractional digits", () => {
  const D = Decimal.clone({ precision: 80 });
  const whole = "9".repeat(48);
  const fraction = "9".repeat(24);
  const next = "1" + "0".repeat(48);
  const amount = whole + "." + fraction;
  const carried = new D(amount).plus("0.000000000000000000000001");
  const borrowed = new D(next).plus("-1e-24");
  assert.equal(carried.toFixed(24), next + "." + "0".repeat(24));
  assert.equal(carried.toString(), "1e+48");
  assert.equal(borrowed.toFixed(24), amount);
  assert.equal(new D("-" + next).plus("1e-24").toFixed(24), "-" + amount);
  assert.equal(borrowed.e, 47);
});

test("wide addition and fixed formatting keep their two independent rounding steps", () => {
  const amount = "1.00000000000000000049";
  const sum = new Decimal(amount).plus("0");
  assert.equal(sum.toString(), "1.0000000000000000005");
  assert.equal(sum.toFixed(18), "1.000000000000000001");
  assert.equal(sum.toFixed(18, Decimal.ROUND_DOWN), "1.000000000000000000");
});

test("wide addition agrees on ties, sticky digits, signed zero, and fixed rounding", () => {
  const base = "91237845241327901124.000000000000000000";
  const pairs = [
    [base + "45", "1e-20"], [base + "44", "2e-20"],
    ["-" + base + "45", "-1e-20"], ["-" + base + "44", "-2e-20"],
    [base + "5", "-" + base + "5"], ["-" + base + "5", base + "5"],
    ["91237845241327901124.999999999999999999", "4.9e-19"],
    ["-0.000000000000000000000000000000049", "1e-36"],
  ];
  for (let rounding = 0; rounding <= 8; rounding++) {
    const D = Decimal.clone({ precision: 39, rounding });
    const R = Reference.clone({ precision: 39, rounding });
    for (const [left, right] of pairs) {
      const actual = new D(left).plus(right);
      const expected = new R(left).plus(right);
      assert.deepEqual([actual.valueOf(), actual.toFixed(18), actual.toFixed(24, 8 - rounding)],
        [expected.valueOf(), expected.toFixed(18), expected.toFixed(24, 8 - rounding)],
        `${left} + ${right} rounding=${rounding}`);
    }
  }
});

test("stored wide sums survive subsequent calls and use current display thresholds", () => {
  const D = Decimal.clone({ precision: 80 });
  const left = "87654321098765432109876543210.123456789012345678";
  const right = "12345678901234567890123456789.876543210987654322";
  const total = new D(left).plus(new D(right));
  assert.equal(new D(right).plus("1.23").toFixed(18), "12345678901234567890123456791.106543210987654322");
  assert.equal(total.toString(), "1e+29");
  D.set({ toExpPos: 35, precision: 5 });
  assert.equal(total.toString(), "1" + "0".repeat(29));
  assert.equal(total.toFixed(18), "1" + "0".repeat(29) + "." + "0".repeat(18));
  assert.equal(new D(total).plus("1").toFixed(18), total.toFixed(18));
});

test("wide addition preserves synchronous syntax and range errors at the native limit", () => {
  const D = Decimal.clone({ precision: 10_000 });
  const left = new D("9".repeat(10_000));
  assert.equal(left.plus("1").toString(), "1e+10000");
  assert.throws(() => left.plus("-123456789012345678901234\0"), { name: "Error" });
  assert.throws(() => left.plus("+123456789012345678901234e+9999"), RangeError);
  assert.throws(() => left.plus("9".repeat(10_001)), RangeError);
});

test("wide normalization preserves interior zeros when trimming fractional padding", () => {
  const D = Decimal.clone({ precision: 10_000 });
  const middle = "0".repeat(9_990);
  const integer = new D("1" + middle + "1").plus("0");
  const fraction = new D("0.1" + middle + "10").plus("0");
  assert.equal(integer.toString(), "1." + middle + "1e+9991");
  assert.equal(fraction.toString(), "0.1" + middle + "1");
  assert.equal(integer.d.at(-1), 1);
  assert.equal(fraction.toFixed(), fraction.valueOf());
});

test("fixed formatting with an omitted place count still rejects invalid subclass rounding", () => {
  class InvalidRounding extends Decimal {
    static get rounding() { return 9; }
  }
  assert.throws(() => new InvalidRounding("123").toFixed(), RangeError);
});
