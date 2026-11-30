import assert from "node:assert/strict";
import Reference from "decimal.js";
import Decimal from "../index.js";

const count = Number(process.argv[2] ?? 1_000_000);
const seed = Number(process.argv[3] ?? 20261130);
const trace = process.argv[4] === "trace";
assert.ok(Number.isSafeInteger(count) && count > 0 && Number.isInteger(seed) && seed > 0 && seed <= 0xffffffff);
let state = seed;
function pick(limit) {
  state ^= state << 13;
  state ^= state >>> 17;
  state ^= state << 5;
  return (state >>> 0) % limit;
}

const exact = [
  "plus", "minus", "mul", "div", "divToInt", "mod", "abs", "neg", "ceil", "floor", "round", "trunc",
  "clampedTo", "toSignificantDigits", "toDecimalPlaces", "toNearest", "toExponential", "toPrecision", "toFixed",
];
const transcend = [
  "pow", "sqrt", "exp", "ln", "log", "sin", "cos", "tan", "asin", "acos", "atan",
  "sinh", "cosh", "tanh", "asinh", "acosh", "atanh",
];
const limitedExponent = ["abs", "neg", "clampedTo", "toSignificantDigits", "toExponential", "toPrecision", "sqrt", "ln", "log"];
const boundedTranscend = ["ln", "log", "sqrt", "atan", "acosh"];
const boundedOperations = [...exact, ...boundedTranscend];
const operations = [...exact, ...transcend];
const argumentMethods = ["plus", "minus", "mul", "div", "divToInt", "mod", "pow", "log", "clampedTo",
  "toNearest", "toDecimalPlaces", "toExponential", "toFixed", "toSignificantDigits", "toPrecision"];
const checks = Object.fromEntries(operations.map(name => [name, 0]));
const moduloChecks = Array(10).fill(0);
const bound = [
  99_999_999_999_999n, ...[17n, 18n, 19n, 20n, 21n].map(digits => 10n ** digits - 1n),
  (1n << 63n) - 1n, (1n << 127n) - 1n,
];
const configs = Array.from({ length: 810 }, (_, i) => {
  const options = { precision: [3, 5, 17, 18, 19, 20, 21, 38, 64][i % 9], rounding: Math.floor(i / 9) % 9, modulo: Math.floor(i / 81) };
  return { actual: Decimal.clone(options), reference: Reference.clone({ ...options }), options };
});
const defaultConfig = { actual: Decimal, reference: Reference, options: { precision: 20, rounding: 4, modulo: 1 } };
const edgeValues = ["0", "-0", "NaN", "Infinity", "-Infinity", "1", "-1", "0.5", "-0.5", "2", "-2"];
const invalidValues = ["1.2.3", "12\0", "1e", undefined, null, Symbol("decimal")];
const outcomes = { checks: 0, invocationThrows: 0, readThrows: 0, differences: 0 };
const samples = [];
const start = performance.now();

function signedNear(value) {
  const nearby = value + BigInt(pick(41) - 20);
  return String(pick(2) ? nearby : -nearby);
}

function argumentsFor(method, family) {
  const small = (pick(2) ? "" : "-") + (1 + pick(50)) + "." + String(pick(1000)).padStart(3, "0");
  const operand = family === 1 ? edgeValues[pick(edgeValues.length)] : small;
  const rm = pick(9);
  switch (method) {
    case "plus": case "minus": case "mul": case "div": case "divToInt": case "mod":
      return [operand];
    case "pow":
      return [family === 1 ? operand : ["3", "-2", "0.5", "1.2", "2.75"][pick(5)]];
    case "log":
      return [[undefined, "2", "10", "0.5", "1.1", family === 1 ? operand : "4"][pick(6)]];
    case "clampedTo":
      return family === 2 && pick(2) ? ["2", "1"] : ["-20", "20"];
    case "toNearest":
      return [operand, rm];
    case "toDecimalPlaces": case "toExponential": case "toFixed":
      return [pick(23), rm];
    case "toSignificantDigits": case "toPrecision":
      return [1 + pick(23), rm];
    default:
      return [];
  }
}

function exceptionalArguments(method, args) {
  if (args.length === 0 || method === "clampedTo") return args;
  if (/^to(?:DecimalPlaces|Exponential|Fixed|SignificantDigits|Precision)$/.test(method)) {
    return [[-1, 1.5, "2", null, NaN][pick(5)], args[1]];
  }
  const invalid = invalidValues[pick(invalidValues.length)];
  return invalid === null && (method === "log" || method === "toNearest") ? ["1e", args[1]] : [invalid, args[1]];
}

function outcome(value, method, args) {
  let result;
  try { result = value[method](...args); }
  catch (error) { return { stage: "call", items: [error.constructor.name] }; }
  if (typeof result === "string") return { stage: "return", items: [result] };
  try { return { stage: "return", items: [result.toString(), result.valueOf(), result.s, result.e], result }; }
  catch (error) { return { stage: "read", items: [error.constructor.name] }; }
}

for (let i = 0; i < count; i++) {
  if (i > 0 && i % 100_000 === 0) console.error("checked chains " + i + " / " + count);
  const family = i % 16;
  const config = family >= 12 ? defaultConfig : configs[pick(configs.length)];
  let text;
  let pool;
  if (family === 0) {
    text = (pick(3) ? "" : "-") + pick(3) + "." + String(pick(100000)).padStart(5, "0");
    pool = transcend;
  } else if (family === 1) {
    text = edgeValues[pick(edgeValues.length)];
    pool = operations;
  } else if (family === 2) {
    text = "0.5";
    pool = argumentMethods;
  } else if (family === 3) {
    const negative = pick(3) ? "" : "-";
    const tiny = pick(2) !== 0;
    text = negative + "1e" + (tiny ? "-" : "+") + (9990 + pick(11));
    pool = tiny && !text.endsWith("10000") && pick(8) === 0 ? ["exp", "cos", "cosh", "sin", "tan", "sinh", "tanh"] : limitedExponent;
  } else {
    text = family >= 12 ? (pick(2) ? "" : "-") + pick(200) + "." + pick(10000) : signedNear(bound[pick(bound.length)]);
    if (family % 3 === 1 && !text.includes(".")) text += ".0000";
    pool = exact;
  }
  let actual = new config.actual(text);
  let reference = new config.reference(text);
  const length = family === 3 ? 1 : 1 + pick(5);
  const operationsSoFar = [];
  for (let step = 0; step < length; step++) {
    const large = Number.isFinite(reference.e) && reference.e > 2;
    const eligible = large && family === 0 ? boundedTranscend
      : large && family === 1 ? boundedOperations : pool;
    const method = eligible[pick(eligible.length)];
    let args = argumentsFor(method, family);
    if (family === 2) args = exceptionalArguments(method, args);
    checks[method]++;
    if (method === "mod") moduloChecks[config.options.modulo]++;
    if (trace) console.error(JSON.stringify({ i, options: config.options, text, operationsSoFar, current: reference.valueOf(), method, args }));
    const left = outcome(actual, method, args);
    const right = outcome(reference, method, args);
    outcomes.checks++;
    if (left.stage === "call") outcomes.invocationThrows++;
    if (left.stage === "read") outcomes.readThrows++;
    operationsSoFar.push([method, args]);
    const matches = left.stage === right.stage && left.items.length === right.items.length &&
      left.items.every((value, index) => Object.is(value, right.items[index]));
    if (!matches) {
      outcomes.differences++;
      if (samples.length < 30) samples.push({ i, text, options: config.options, operationsSoFar, left: [left.stage, left.items], right: [right.stage, right.items] });
      break;
    }
    if (left.result === undefined || right.result === undefined) break;
    actual = left.result;
    reference = right.result;
  }
}

if (samples.length) console.log(JSON.stringify(samples));
console.log(JSON.stringify({ seed, chains: count, ...outcomes, methods: checks, moduloChecks, seconds: (performance.now() - start) / 1000 }));
assert.equal(outcomes.differences, 0);
