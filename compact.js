import { Buffer } from "node:buffer";
import { readFileSync } from "node:fs";

const code = readFileSync(new URL("./rs-decimal.wasm", import.meta.url));
const exports = new WebAssembly.Instance(new WebAssembly.Module(code)).exports;
const divisionOutput = new Float64Array(exports.memory.buffer, exports.compact_division_output(), 3);
const coefficientLimit = 100_000_000_000_000;
const tailBase = 100_000;
const divide = exports.compact_divide;
const sqrt = exports.compact_sqrt;
const sin = exports.compact_sin;
const fractionSqrt = exports.fraction_sqrt;
const fractionSin = exports.fraction_sin;
const wideFraction = /^-?0\.[1-9][0-9]{14,29}(?![\s\S])/;
const trailingZeroes = /0+$/;
const sum = exports.compact_sum;
const sumInput = Buffer.from(
  exports.memory.buffer,
  exports.compact_sum_input(),
  exports.compact_sum_capacity(),
);

export const compactPlus = exports.compact_plus;
export const compactMinus = exports.compact_minus;
export const compactTimes = exports.compact_times;

export function parseCompact(input) {
  if (typeof input !== "string" || input.length > 15) return NaN;
  const length = input.length;
  const sign = input.charCodeAt(0);
  if (length <= 2 && sign >= 48 && sign <= 57) {
    if (length === 1) return (sign - 48) * 16;
    const digit = input.charCodeAt(1) - 48;
    if (digit >= 0 && digit <= 9) return ((sign - 48) * 10 + digit) * 16;
  }
  const start = Number(sign === 43 || sign === 45);
  let coefficient = 0;
  let point = -1;
  for (let i = start; i < length; i++) {
    const digit = input.charCodeAt(i) - 48;
    if (digit >= 0 && digit <= 9) {
      coefficient = coefficient * 10 + digit;
    } else if (digit === -2 && point < 0) {
      point = i;
    } else {
      return NaN;
    }
  }
  if (length === start + Number(point >= 0) || coefficient >= coefficientLimit) return NaN;
  if (sign === 45 && coefficient === 0) return NaN;
  const scale = point < 0 ? 0 : length - point - 1;
  return (sign === 45 ? -coefficient : coefficient) * 16 + scale;
}

function formatDigits(digits, scale) {
  const point = digits.length - scale;
  let end = digits.length;
  while (end > 1 && digits.charCodeAt(end - 1) === 48) end--;
  if (point <= -6 || point > 21) {
    const mantissa = end === 1 ? digits[0] : digits[0] + "." + digits.slice(1, end);
    const exponent = point - 1;
    return mantissa + "e" + (exponent > 0 ? "+" : "") + exponent;
  }
  if (scale <= 0) return digits + "0".repeat(-scale);
  if (point === 0) return "0." + digits.slice(0, end);
  if (point < 0) return "0." + "0".repeat(-point) + digits.slice(0, end);
  if (point >= end) return digits.slice(0, point);
  return digits.slice(0, point) + "." + digits.slice(point, end);
}

export function formatCompact(value) {
  const coefficient = Math.floor(value / 16);
  const scale = value - coefficient * 16;
  if (coefficient === 0 || scale === 0) return String(coefficient);
  if (scale === 1 && coefficient >= -2_147_483_648 && coefficient <= 2_147_483_647) {
    const absolute = Math.abs(coefficient);
    const whole = (absolute / 10) | 0;
    const fraction = absolute - whole * 10;
    const prefix = coefficient < 0 ? "-" + whole : String(whole);
    return fraction === 0 ? prefix : prefix + "." + fraction;
  }
  const text = formatDigits(String(Math.abs(coefficient)), scale);
  return coefficient < 0 ? "-" + text : text;
}

export function compactDivide(left, right) {
  if (!divide(left, right)) return undefined;
  return formatOutput();
}

export function compactSqrt(value) {
  const accepted = typeof value === "number" ? sqrt(value) : unaryFraction(value, fractionSqrt);
  return accepted ? formatOutput() : undefined;
}

export function compactSin(value) {
  const accepted = typeof value === "number" ? sin(value) : unaryFraction(value, fractionSin);
  return accepted ? formatOutput() : undefined;
}

export function normalizeWideFraction(value) {
  if (typeof value !== "string" || value.length < 17 || value.length > 33 || !wideFraction.test(value)) return undefined;
  return value.charCodeAt(value.length - 1) === 48 ? value.replace(trailingZeroes, "") : value;
}

function unaryFraction(value, operation) {
  if (typeof value !== "string" || value.length < 18 || value.length > 33) return false;
  const negative = value.charCodeAt(0) === 45;
  const start = negative ? 3 : 2;
  if (value.charCodeAt(start - 2) !== 48 || value.charCodeAt(start - 1) !== 46) return false;
  const split = start + 15;
  const digits = value.length - split;
  if (digits < 1 || digits > 15) return false;
  const head = Number(value.slice(start, split));
  const tail = Number(value.slice(split));
  if (!Number.isSafeInteger(head) || !Number.isSafeInteger(tail)) return false;
  return operation(negative ? -head : head, tail, digits);
}

function formatOutput() {
  const rawHead = divisionOutput[0];
  const tail = divisionOutput[1];
  const scale = divisionOutput[2];
  const head = String(Math.abs(rawHead));
  let text;
  if (tail === 0) {
    text = formatDigits(head, scale - 5);
  } else {
    const fraction = tail >= 10000 ? String(tail) : String(tailBase + tail).slice(1);
    if (scale >= 6 && scale <= 20 && (tail | 0) % 10 !== 0) {
      const point = 20 - scale;
      text = point === 0 ? "0." + head + fraction : head.slice(0, point) + "." + head.slice(point) + fraction;
    } else {
      text = formatDigits(head + fraction, scale);
    }
  }
  return rawHead < 0 ? "-" + text : text;
}


export function compactSum(values) {
  const count = values.length;
  if (count === 0) return NaN;
  for (let index = 0; index < count; index++) {
    if (typeof values[index] !== "string") return NaN;
  }
  const text = values.join("\n");
  if (text.length * 3 >= sumInput.length) return NaN;
  return sum(sumInput.write(text), count);
}
