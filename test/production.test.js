import assert from "node:assert/strict";
import test from "node:test";
import Decimal from "../index.js";
import Reference from "decimal.js";

test("pending arithmetic keeps its precision and formatting reads the latest thresholds", () => {
  const original = {
    precision: Decimal.precision, rounding: Decimal.rounding,
    toExpNeg: Decimal.toExpNeg, toExpPos: Decimal.toExpPos, modulo: Decimal.modulo,
  };
  try {
    assert.equal(Decimal.set({ precision: 20, rounding: Decimal.ROUND_HALF_UP }), Decimal);
    const R = Reference.clone({ precision: 20, rounding: Reference.ROUND_HALF_UP });
    const oldDivision = new Decimal(1).div(3);
    const referenceDivision = new R(1).div(3);
    const oldTiny = new Decimal("0.001").div("7");
    const refTiny = new R("0.001").div("7");
    const oldLarge = new Decimal("123").plus("1");
    const refLarge = new R("123").plus("1");
    const oldZero = new Decimal("-0");
    const refZero = new R("-0");
    const options = { precision: 5, rounding: Decimal.ROUND_DOWN, toExpNeg: -2, toExpPos: 2 };
    Decimal.set(options);
    R.set(options);
    assert.equal(oldDivision.toString(), "0.33333333333333333333");
    for (const [actual, reference] of [[oldDivision, referenceDivision], [oldTiny, refTiny], [oldLarge, refLarge], [oldZero, refZero]]) {
      for (const method of ["toString", "toJSON", "valueOf"]) assert.equal(actual[method](), reference[method]());
    }
    assert.equal(new Decimal("0.001").div("7").toString(), "1.4285e-4");
    assert.equal(new Decimal("123").plus("1").toString(), "1.24e+2");
    assert.equal(new Decimal("2").div("3").toString(), "0.66666");
    assert.equal(oldDivision.plus("0.0000001").toString(), "0.33333");
    assert.throws(() => Decimal.set({ precision: 50, toExpPos: -1 }), RangeError);
    assert.equal(Decimal.precision, 5);
  } finally {
    Decimal.set(original);
  }
});

test("clones preserve old values and perform mixed operations using the receiver's current settings", () => {
  const A = Decimal.clone({ precision: 3, rounding: Decimal.ROUND_UP, toExpNeg: -2 });
  const B = A.clone();
  const base = new A("1").div("600");
  const other = new B("1").div("7");
  B.set({ precision: 8, rounding: Decimal.ROUND_DOWN, toExpNeg: -30, toExpPos: 1 });
  A.set({ precision: 2, rounding: Decimal.ROUND_HALF_UP, toExpNeg: -30 });
  assert.equal(base.toString(), "0.00167");
  assert.equal(other.toString(), "0.143");
  assert.equal(base.plus(other).toString(), "0.14");
  assert.equal(other.plus(base).toString(), "0.14467");
  assert.equal(Decimal.precision, 20);
  assert.equal(new B("1e-18").toString(), "0.000000000000000001");
  assert.equal(new B("1e21").toString(), "1e+21");
});

test("undefined options inherit defaults and omitted digit counts follow decimal.js rounding", () => {
  const options = { precision: 2, rounding: Decimal.ROUND_DOWN };
  const D = Decimal.clone(options);
  assert.equal(D.clone({ precision: undefined }).precision, 2);
  D.set({ precision: undefined, rounding: undefined });
  const x = new D("1.21");
  const reference = new (Reference.clone(options))("1.21");
  assert.equal(x.toSignificantDigits(undefined, Decimal.ROUND_UP).toString(),
    reference.toSignificantDigits(undefined, Reference.ROUND_UP).toString());
  assert.equal(x.toDecimalPlaces(undefined, null).toString(), reference.toDecimalPlaces(undefined, null).toString());
  assert.equal(x.toFixed(undefined, null), reference.toFixed(undefined, null));
});

function makeDiamond(D, input, increment) {
  const base = new D(input).mul("1.05");
  const branches = [
    base.plus(increment), base.minus(increment), base.mul("-2"), base.div("7"), base.mul("0"),
  ];
  return [base, ...branches, branches[0].minus(branches[1])];
}

for (const [kind, input, increment, difference] of [
  ["short", "0.123456789012345", "0.000001", "0.000002"],
  ["18-place", "0.123456789012345678", "0.000000000000000001", "2e-18"],
]) test(kind + " five-way fan-out and diamond reuse survive interleaved terminal reads", () => {
  const actual = makeDiamond(Decimal.clone({ precision: 25 }), input, increment);
  const expected = makeDiamond(Reference.clone({ precision: 25 }), input, increment);
  const terminals = [
    x => x.toString(), x => x.toJSON(), x => x.toFixed(18),
    x => x.toSignificantDigits(12).toString(), (x, y) => x.cmp(y),
    (x, y) => x.eq(y), x => x.isZero(), x => x.isNegative(),
    x => x.toNumber(), x => JSON.stringify(x),
  ];
  for (let turn = 0; turn < 10; turn++) {
    for (let offset = 0; offset < actual.length; offset++) {
      const index = (offset + turn) % actual.length;
      const peer = (index + 1) % actual.length;
      for (let method = 0; method < terminals.length; method++) {
        const invoke = terminals[(method + turn) % terminals.length];
        assert.equal(invoke(actual[index], actual[peer]), invoke(expected[index], expected[peer]));
      }
    }
  }
  assert.equal(actual.at(-1).toString(), difference);
});

test("special values, signed zero, and all modulo modes agree with decimal.js", () => {
  const literals = ["0", "-0", "2.5", "-2.5", "5", "-5", "NaN", "Infinity", "-Infinity"];
  for (const rounding of [Decimal.ROUND_HALF_UP, Decimal.ROUND_FLOOR]) {
    for (let modulo = 0; modulo <= 9; modulo++) {
      const options = { precision: 3, rounding, modulo };
      const D = Decimal.clone(options);
      const R = Reference.clone(options);
      for (const input of literals) {
        const actual = new D(input);
        const expected = new R(input);
        assert.deepEqual([actual.s, actual.e, actual.toFixed(2), actual.toNumber()], [expected.s, expected.e, expected.toFixed(2), expected.toNumber()]);
        for (const operand of literals) {
          for (const method of ["plus", "minus", "mul", "div", "mod"]) {
            assert.equal(actual[method](operand).toJSON(), expected[method](operand).toJSON(), JSON.stringify({ input, operand, method, options }));
          }
          assert.equal(actual.cmp(operand), expected.cmp(operand));
          assert.equal(actual.eq(operand), expected.eq(operand));
          assert.equal(D.sum(input, operand).toJSON(), R.sum(input, operand).toJSON());
        }
      }
    }
  }
});

const atomScale = 10n ** 18n;
const money = Decimal.clone({ precision: 64, toExpNeg: -30 });
const microRequests = [
  ["0.01", "1000000", "0.1", "0.000000001000000000"],
  ["0.01", "100000000", "0.1", "0.000000000010000000"],
  ["0.000000000001", "1000000", "0.1", "0.000000000000000001"],
];

test("positive charges below one atom survive final CEIL and UP at 18 places", () => {
  for (const [unitPrice, unitSize, discount, expected] of microRequests) {
    for (const rounding of [Decimal.ROUND_CEIL, Decimal.ROUND_UP]) {
      assert.equal(new money("1").mul(unitPrice).div(unitSize).mul(discount).toFixed(18, rounding), expected);
    }
  }
});

test("rounding 10,000 split debits up never undercharges the merged exact amount", () => {
  const fractions = Array.from({ length: 10_000 }, (_, index) => BigInt(1 + (index * 97) % 1100));
  const rawCharges = fractions.map(numerator => new money(numerator).div("1e21"));
  const perRequest = rawCharges.map(value => value.toDecimalPlaces(18, Decimal.ROUND_CEIL));
  const merged = money.sum(...rawCharges).toFixed(18, Decimal.ROUND_CEIL);
  const split = money.sum(...perRequest).toFixed(18);
  const rawTotal = fractions.reduce((sum, n) => sum + n, 0n);
  const atoms = text => BigInt(text.replace(".", ""));
  assert.equal(atoms(merged), (rawTotal + 999n) / 1000n);
  assert.equal(atoms(split), fractions.reduce((sum, n) => sum + (n + 999n) / 1000n, 0n));
  assert.ok(atoms(split) >= atoms(merged));
  assert.ok(atoms(split) - atoms(merged) <= BigInt(fractions.length - 1));
  assert.equal(atoms(money.sum("1", split).toFixed(18)), atomScale + atoms(split));
});

test("an amount just above one dollar keeps the extra atom with adequate working precision", () => {
  const input = "1.00000000000000000000001";
  assert.equal(new money(input).mul("1").toFixed(18, Decimal.ROUND_CEIL), "1.000000000000000001");
  assert.equal(new Decimal(input).mul("1").toFixed(18, Decimal.ROUND_CEIL), "1.000000000000000000");
});
