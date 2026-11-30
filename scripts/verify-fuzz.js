import assert from "node:assert/strict";
import Decimal from "../index.js";
import Reference from "decimal.js";

const count = Number(process.argv[2] ?? 1_000_000);
const seed = Number(process.argv[3] ?? 20261130);
assert.ok(Number.isSafeInteger(count) && count > 0);
assert.ok(Number.isInteger(seed) && seed > 0 && seed <= 0xffffffff);
let state = seed;
function pick(limit) {
  state ^= state << 13;
  state ^= state >>> 17;
  state ^= state << 5;
  return (state >>> 0) % limit;
}

const boundaries = [99_999_999_999_999n, 999_999_999_999_999_999n, 9_223_372_036_854_775_807n, (1n << 127n) - 1n];
const configure = Array.from({ length: 90 }, (_, index) => {
  const options = { precision: [1, 5, 18, 19, 20, 38, 60][index % 7], rounding: index % 9, modulo: Math.floor(index / 9) };
  return [Decimal.clone(options), Reference.clone(options), options];
});
const operations = ["plus", "minus", "mul", "div", "mod", "toDecimalPlaces"];
const families = ["compact", "compact-overflow", "eighteen-digits", "i64", "i128", "tiny-product", "zero-and-specials", "notation"];
const totals = Object.fromEntries(families.map((name) => [name, 0]));
const start = performance.now();

function near(boundary) {
  const value = boundary + BigInt(pick(41) - 20);
  return String(pick(2) === 0 ? value : -value);
}

function compare(actual, expected, inputs) {
  const left = actual.toString();
  const right = expected.toString();
  if (left !== right || actual.toJSON() !== expected.toJSON() ||
      !Object.is(actual.s, expected.s) || !Object.is(actual.e, expected.e)) {
    assert.deepEqual(
      [left, actual.toJSON(), actual.s, actual.e],
      [right, expected.toJSON(), expected.s, expected.e],
      JSON.stringify(inputs),
    );
  }
}

for (let index = 0; index < count; index++) {
  const family = index % families.length;
  totals[families[family]]++;
  const [D, R, options] = family < 2 || family === 7 ? [Decimal, Reference, "default"] : configure[pick(configure.length)];
  const small = String(1 + pick(300)) + "." + String(pick(10_000)).padStart(4, "0");
  const signed = (pick(2) === 0 ? "-" : "") + small;
  const adjacent = family >= 1 && family <= 4 ? near(boundaries[family - 1]) : signed;
  let input = family === 0 ? signed : adjacent;
  const steps = [["plus", small], ["minus", signed], ["mul", signed], ["div", small], ["mod", signed], ["toDecimalPlaces", pick(41), pick(9)]];
  if (family === 1) {
    steps[0] = [input.startsWith("-") ? "minus" : "plus", "21"];
  } else if (family === 5) {
    input = (pick(2) === 0 ? "-" : "") + "1e-18";
    steps[0] = ["mul", "1e-18"];
    steps[1] = ["div", small];
    steps[2] = ["plus", "1e-36"];
    steps[3] = ["minus", "0.000000000000000000000000000000000001"];
  } else if (family === 6) {
    const exceptional = ["-0", "0", "-.000", "+0e-18", "NaN", "-NaN", "Infinity", "-Infinity", small];
    input = exceptional[pick(exceptional.length)];
    for (let offset = 0; offset < 5; offset++) steps[offset][1] = exceptional[pick(exceptional.length)];
  } else if (family === 7) {
    input = (pick(2) === 0 ? "-" : "+") + "000" + small + "000e" + (pick(161) - 80);
    steps[1][1] = "00000.0" + String(1 + pick(1000)) + "000";
  }
  if (family !== 1 && family !== 5) {
    for (let offset = steps.length - 1; offset > 0; offset--) {
      const other = pick(offset + 1);
      [steps[offset], steps[other]] = [steps[other], steps[offset]];
    }
  }
  const length = 1 + pick(steps.length);
  let actual = new D(input);
  let expected = new R(input);
  for (let offset = 0; offset < length; offset++) {
    const [method, first, second] = steps[offset];
    actual = actual[method](first, second);
    expected = expected[method](first, second);
  }
  compare(actual, expected, { seed, index, family: families[family], options, input, steps: steps.slice(0, length) });
}

console.log(JSON.stringify({
  seed, chains: count, totals, operations, seconds: (performance.now() - start) / 1000,
}));
