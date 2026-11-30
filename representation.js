import { types } from "node:util";

const wordWidth = 7;
const wordBase = 10 ** wordWidth;
const maxWords = Math.ceil(10000 / wordWidth) + 1;
const tag = "[object Decimal]";
const data = (object, key) => Object.getOwnPropertyDescriptor(object, key)?.value;

export function endOfSignificantDigits(text) {
  let end = text.length;
  while (end > 0 && text.charCodeAt(end - 1) === 48) end--;
  return end;
}

export function components(text) {
  const negative = text.startsWith("-");
  const unsigned = negative ? text.slice(1) : text;
  const marker = unsigned.indexOf("e");
  if (marker !== -1) {
    return { negative, digits: unsigned.slice(0, marker).replace(".", ""), exponent: Number(unsigned.slice(marker + 1)) };
  }
  const point = unsigned.indexOf(".");
  const coefficient = unsigned.replace(".", "");
  const first = coefficient.search(/[1-9]/);
  if (first === -1) return { negative, digits: "0", exponent: 0 };
  const exponent = (point === -1 ? unsigned.length : point) - first - 1;
  return { negative, digits: coefficient.slice(first, endOfSignificantDigits(coefficient)), exponent };
}

export function coefficientWords(text) {
  if (text === "NaN" || text === "Infinity" || text === "-Infinity") return null;
  const { digits, exponent } = components(text);
  const firstWidth = (exponent % wordWidth + wordWidth) % wordWidth + 1;
  const words = [Number(digits.slice(0, firstWidth).padEnd(firstWidth, "0"))];
  for (let start = firstWidth; start < digits.length; start += wordWidth) {
    words.push(Number(digits.slice(start, start + wordWidth).padEnd(wordWidth, "0")));
  }
  return Object.freeze(words);
}

export function foreignDecimalText(value) {
  if (typeof value !== "object" || value === null || types.isProxy(value)) return undefined;
  const prototype = Object.getPrototypeOf(value);
  if (!prototype || types.isProxy(prototype) || data(prototype, "toStringTag") !== tag) return undefined;
  const constructor = data(value, "constructor");
  if (typeof constructor !== "function" || types.isProxy(constructor) || data(constructor, "prototype") !== prototype) {
    return undefined;
  }
  const sign = data(value, "s");
  const exponent = data(value, "e");
  const words = data(value, "d");
  if (words === null && Number.isNaN(exponent)) {
    if (sign === 1) return "Infinity";
    if (sign === -1) return "-Infinity";
    if (Number.isNaN(sign)) return "NaN";
    return undefined;
  }
  if (!(sign === 1 || sign === -1) || !Number.isSafeInteger(exponent) ||
      types.isProxy(words) || !Array.isArray(words) || words.length === 0 || words.length > maxWords) {
    return undefined;
  }
  let digits = "";
  for (let index = 0; index < words.length; index++) {
    const word = data(words, index);
    if (!Number.isInteger(word) || word < 0 || word >= wordBase) return undefined;
    digits += index === 0 ? String(word) : String(word).padStart(wordWidth, "0");
  }
  const prefix = sign < 0 ? "-" : "";
  if (digits === "0" && exponent === 0) return prefix + "0";
  if (digits[0] === "0") return undefined;
  digits = digits.slice(0, endOfSignificantDigits(digits));
  return prefix + digits[0] + "." + digits.slice(1) + "e" + exponent;
}

export function formatSignificant(text, digits, scientific) {
  const { negative, digits: coefficient, exponent } = components(text);
  const mantissa = coefficient.padEnd(digits ?? coefficient.length, "0");
  const sign = negative && coefficient !== "0" ? "-" : "";
  if (scientific) {
    const fraction = mantissa.length > 1 ? "." + mantissa.slice(1) : "";
    return sign + mantissa[0] + fraction + "e" + (exponent >= 0 ? "+" : "") + exponent;
  }
  const point = exponent + 1;
  if (point <= 0) return sign + "0." + "0".repeat(-point) + mantissa;
  if (point >= mantissa.length) return sign + mantissa.padEnd(point, "0");
  return sign + mantissa.slice(0, point) + "." + mantissa.slice(point);
}
