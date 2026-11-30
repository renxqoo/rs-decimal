import assert from "node:assert/strict";
import { test } from "node:test";
import Decimal from "rs-decimal";
import ReferenceDecimal from "decimal.js";

let seed = 20261130;
function randomInt(max) {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  return (seed >>> 8) % max;
}

function makeOperand() {
  const sign = randomInt(2) === 0 ? "-" : "";
  let digits = String(1 + randomInt(9));
  const length = 1 + randomInt(70);
  for (let index = 1; index < length; index++) {
    digits += String(randomInt(10));
  }
  const exponent = randomInt(101) - 50;
  return sign + digits + "e" + exponent;
}

const ExactSumReference = ReferenceDecimal.clone({ precision: 256 });
const pairs = Array.from({ length: 96 }, () => [makeOperand(), makeOperand()]);

for (const rounding of [0, 1, 2, 3, 4, 5, 6, 7, 8]) {
  test("agrees with decimal.js in rounding mode " + rounding, () => {
    for (const precision of [1, 3, 20, 70]) {
      const D = Decimal.clone({ precision, rounding });
      const Reference = ReferenceDecimal.clone({ precision, rounding });
      for (const [index, [left, right]] of pairs.entries()) {
        const actual = new D(left);
        const expected = new Reference(left);
        const description = "precision=" + precision + " left=" + left + " right=" + right;
        assert.equal(actual.toString(), expected.toString(), description);
        for (const method of ["plus", "minus", "times", "div"]) {
          assert.equal(actual[method](right).toString(), expected[method](right).toString(), method + " " + description);
        }
        assert.equal(actual.comparedTo(right), expected.comparedTo(right), description);
        const places = index % 11;
        assert.equal(actual.toFixed(places), expected.toFixed(places), "toFixed(" + places + ") " + description);
        assert.equal(actual.toDecimalPlaces(places).toString(), expected.toDecimalPlaces(places).toString(), description);
        assert.equal(D.sum(left, right, "0.0049").toString(), ExactSumReference.sum(left, right, "0.0049").toSD(precision, rounding).toString(), "sum " + description);
      }
    }
  });
}

const shortOperands = [
  "0", "-0.000001", "0.004", "-0.125", "0.5", "1", "-1.25", "2.5",
  "-7", "13.2", "123456789012345678", "-99999999999999999",
];
const shortChains = Array.from({ length: 48 }, () => {
  const next = () => shortOperands[randomInt(shortOperands.length)];
  return [next(), next(), next(), next(), shortOperands[1 + randomInt(shortOperands.length - 1)]];
});

for (const rounding of [0, 1, 2, 3, 4, 5, 6, 7, 8]) {
  test("fused short chains match decimal.js in rounding mode " + rounding, () => {
    for (const precision of [1, 3, 20, 38]) {
      const D = Decimal.clone({ precision, rounding });
      const Reference = ReferenceDecimal.clone({ precision, rounding });
      for (const [a, b, c, d, e] of shortChains) {
        const actual = new D(a).plus(b).minus(c).times(d).div(e).toString();
        const expected = new Reference(a).plus(b).minus(c).times(d).div(e).toString();
        assert.equal(actual, expected, [precision, a, b, c, d, e].join(" "));
      }
    }
  });
}

test("the default compact path matches decimal.js across signed operands and scales", () => {
  for (let index = 0; index < 1000; index++) {
    const a = (index % 2 === 0 ? "-" : "") + (1 + randomInt(10_000)) + "." + randomInt(10_000);
    const b = (index % 3 === 0 ? "-" : "") + (1 + randomInt(1_000)) + "." + randomInt(100);
    const c = (index % 5 === 0 ? "-" : "") + (1 + randomInt(999)) + "." + randomInt(100);
    const d = (index % 7 === 0 ? "-" : "") + (1 + randomInt(999));
    const actual = new Decimal(a);
    const reference = new ReferenceDecimal(a);
    const inputs = [a, b, c, d].join(" ");
    for (const method of ["plus", "minus", "times", "div"]) {
      assert.equal(actual[method](b).toString(), reference[method](b).toString(), method + " " + inputs);
    }
    assert.equal(actual.plus(b).times(c).div(d).toString(), reference.plus(b).times(c).div(d).toString(), inputs);
  }
});
