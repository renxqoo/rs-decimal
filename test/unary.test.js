import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import Decimal from "rs-decimal";
import Reference from "decimal.js";

function fraction(coefficient, places) {
  return "0." + coefficient.toString().padStart(places, "0");
}

test("wide inputs on either side of a square-root midpoint round to the adjacent results", () => {
  const midpoint = 550_000_000_000_000_000_005n;
  const floor = midpoint * midpoint / 10n ** 12n;
  assert.equal(new Decimal(fraction(floor, 30)).sqrt().toString(), "0.55");
  assert.equal(new Decimal(fraction(floor + 1n, 30)).sqrt().toString(), "0.55000000000000000001");
});

test("native square roots compare exact ties and sticky fractions using the requested rounding mode", () => {
  const cases = [
    ["1.10249999999999999999999999999", "1.0", "1.0"],
    ["1.1025", "1.1", "1.0"],
    ["1.10250000000000000000000000001", "1.1", "1.1"],
    ["1.3225", "1.2", "1.2"],
  ];
  const HalfUp = Decimal.clone({ precision: 2, rounding: Decimal.ROUND_HALF_UP });
  const HalfEven = Decimal.clone({ precision: 2, rounding: Decimal.ROUND_HALF_EVEN });
  for (const [input, halfUp, halfEven] of cases) {
    assert.equal(new HalfUp(input).sqrt().toFixed(1), halfUp);
    assert.equal(new HalfEven(input).sqrt().toFixed(1), halfEven);
  }
});

test("arithmetic and formatting agree across compact, wide, reduced angles and special values", () => {
  const inputs = [
    "0", "-0", "0.01", "0.0099999999999", "0.100000000000000000000000000001",
    "-0.100000000000000000000000000001", "0.31273951490518395112833563000",
    "1", "-1", "1.5707963267949", "-1.5707963267949", "3.1415926535898",
    "7.8539816339744", "-42.001", "127.999999999", "129", "99999999999999",
    "1e-400", "-1e-400", "Infinity", "-Infinity", "NaN",
  ];
  for (const options of [{}, { precision: 20, toExpNeg: -3 }, { precision: 40, rounding: Decimal.ROUND_DOWN }]) {
    const Actual = Decimal.clone(options);
    const Expected = Reference.clone({ ...options });
    for (const text of inputs) for (const method of ["sqrt", "sin"]) {
      const left = new Actual(text)[method]();
      const right = new Expected(text)[method]();
      assert.deepEqual(
        [left.toString(), left.valueOf(), left.s, left.e],
        [right.toString(), right.valueOf(), right.s, right.e],
        method + "(" + text + ")",
      );
    }
  }
});

test("uncertain compact rounding uses the native result without changing the neighbouring operations", (t) => {
  const addon = createRequire(import.meta.url)("../rs-decimal.node");
  const call = t.mock.method(addon, "extended");
  const checks = [
    ["0.295600", "sqrt"],
    ["0.492410568384", "sqrt"],
    ["0.531138", "sin"],
    ["0.212896642432", "sin"],
  ];
  for (const [text, method] of checks) {
    assert.equal(new Decimal(text)[method]().toString(), new Reference(text)[method]().toString());
  }
  assert.deepEqual(call.mock.calls.map(({ arguments: [method, text] }) => [text, method]), [checks[1], checks[3]]);
  assert.equal(new Decimal("1097.5278").div("7").toString(), new Reference("1097.5278").div("7").toString());
});
