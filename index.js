import { createRequire } from "node:module";
import {
  compactDivide, compactMinus, compactPlus, compactSin, compactSqrt, compactSum, compactTimes, formatCompact,
  normalizeWideDecimal, parseCompact, widePlus,
} from "./compact.js";
import { coefficientWords, components, endOfSignificantDigits, foreignDecimalText, formatSignificant } from "./representation.js";

const bindings = createRequire(import.meta.url)("./rs-decimal.node");
const { ArithmeticOperation, MAX_CHAIN_LITERAL_LENGTH, MAX_CHAIN_STEPS } = bindings;
const settings = Symbol("decimal settings");
const internalResult = Symbol("decimal result");
const subclassResults = new WeakMap();
const deferredConstructors = new WeakSet();
const maxChainPrecision = 38;
const shortDecimal = /^(?:0|-?(?:[1-9]\d*(?:\.\d*[1-9])?|0\.0{0,5}[1-9](?:\d*[1-9])?))$(?![\s\S])/;
const operators = {
  [ArithmeticOperation.Plus]: "+",
  [ArithmeticOperation.Minus]: "-",
  [ArithmeticOperation.Times]: "*",
  [ArithmeticOperation.Div]: "/",
};
const maxDigits = 10000;
const maxPackedLength = 64 * 1024;
const exponentLimit = 9e15;
const defaultNotation = Object.freeze({ toExpNeg: -7, toExpPos: 21 });
const fixedNotation = Object.freeze({ toExpNeg: -Infinity, toExpPos: Infinity });

function integerInRange(value, min, max, label) {
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new RangeError(label + " must be an integer between " + min + " and " + max);
  }
  return value;
}

function decimalArgument(value, min, max, label) {
  if (Number.isInteger(value) && value > max && max === maxDigits) {
    throw new RangeError(label + " exceeds the supported limit");
  }
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error("[DecimalError] Invalid argument for " + label);
  }
  return value;
}

function isShortDecimal(value) {
  return typeof value === "string" && value.length <= MAX_CHAIN_LITERAL_LENGTH && shortDecimal.test(value);
}

function canDefer(Constructor) {
  return Constructor === Decimal || deferredConstructors.has(Constructor);
}

function configure(current, options) {
  if (options === null || typeof options !== "object") {
    throw new TypeError("Decimal options must be an object");
  }
  const {
    precision = current.precision, rounding = current.rounding, toExpNeg = current.toExpNeg,
    toExpPos = current.toExpPos, modulo = current.modulo,
  } = options;
  return Object.freeze({
    precision: integerInRange(precision, 1, maxDigits, "Precision"),
    rounding: integerInRange(rounding, 0, 8, "Rounding"),
    toExpNeg: integerInRange(toExpNeg, -exponentLimit, 0, "Negative notation threshold"),
    toExpPos: integerInRange(toExpPos, 0, exponentLimit, "Positive notation threshold"),
    modulo: integerInRange(modulo, 0, 9, "Modulo"),
  });
}

function specialValue(value) {
  switch (value) {
    case "NaN": case "+NaN": case "-NaN": return "NaN";
    case "Infinity": case "+Infinity": return "Infinity";
    case "-Infinity": return "-Infinity";
  }
}

function notation(text, { toExpNeg, toExpPos }) {
  const negative = text.startsWith("-");
  const unsigned = negative ? text.slice(1) : text;
  const marker = unsigned.indexOf("e");
  let digits;
  let exponent;
  if (marker >= 0) {
    digits = unsigned.slice(0, marker).replace(".", "");
    exponent = Number(unsigned.slice(marker + 1));
    if (exponent <= toExpNeg || exponent >= toExpPos) return text;
  } else {
    const point = unsigned.indexOf(".");
    const unscaled = unsigned.replace(".", "");
    const first = unscaled.search(/[1-9]/);
    exponent = first < 0 ? 0 : (point < 0 ? unsigned.length : point) - first - 1;
    if (exponent > toExpNeg && exponent < toExpPos) return text;
    digits = first < 0 ? "0" : unscaled.slice(first, endOfSignificantDigits(unscaled));
  }
  const sign = negative ? "-" : "";
  if (exponent <= toExpNeg || exponent >= toExpPos) {
    const mantissa = digits.length === 1 ? digits : digits[0] + "." + digits.slice(1);
    return sign + mantissa + "e" + (exponent >= 0 ? "+" : "") + exponent;
  }
  const point = exponent + 1;
  if (point <= 0) return sign + "0." + "0".repeat(-point) + digits;
  if (point >= digits.length) return sign + digits + "0".repeat(point - digits.length);
  return sign + digits.slice(0, point) + "." + digits.slice(point);
}

function fixedFromCanonical(text, places, rounding) {
  if (text === "-0") text = "0";
  const marker = text.indexOf("e");
  if (marker !== -1) {
    const exponent = Number(text.slice(marker + 1));
    if (places !== undefined && (exponent < -places - 1 || exponent >= 10_000)) return undefined;
    text = notation(text, fixedNotation);
  }
  if (places === undefined) return text;
  const point = text.indexOf(".");
  if (point === -1) return places === 0 ? text : text + "." + "0".repeat(places);
  const fraction = text.length - point - 1;
  if (places >= fraction) return text + "0".repeat(places - fraction);

  const cut = point + places + 1;
  const negative = text.charCodeAt(0) === 45;
  const end = places === 0 ? point : cut;
  const next = text.charCodeAt(cut);
  const increment = rounding === 0 || rounding === 2 && !negative || rounding === 3 && negative ||
    rounding >= 4 && (next > 53 || next === 53 && (cut + 1 < text.length || rounding === 4 ||
      rounding === 6 && (text.charCodeAt(end - 1) & 1) === 1 || rounding === 7 && !negative ||
      rounding === 8 && negative));
  if (!increment) return text.slice(0, end);

  const start = Number(negative);
  let position = end - 1;
  while (position >= start && (position === point || text.charCodeAt(position) === 57)) position--;
  if (position > point) {
    return text.slice(0, position) + String.fromCharCode(text.charCodeAt(position) + 1) + "0".repeat(end - position - 1);
  }
  const head = position >= start ? text.slice(0, position) + String.fromCharCode(text.charCodeAt(position) + 1)
    : (negative ? "-1" : "1");
  const whole = head + "0".repeat(point - position - 1);
  return places === 0 ? whole : whole + "." + "0".repeat(places);
}

export class Decimal {
  static [settings] = Object.freeze({ precision: 20, rounding: 4, toExpNeg: -7, toExpPos: 21, modulo: 1 });

  #value;

  constructor(input, value = undefined) {
    if (input === internalResult) {
      this.#value = value;
      return;
    }
    if (new.target === Decimal && typeof input === "string") {
      const packed = parseCompact(input);
      if (packed === packed) {
        this.#value = packed;
        return;
      }
    }
    if (subclassResults.has(input)) {
      this.#value = subclassResults.get(input);
      return;
    }
    const deferred = canDefer(new.target);
    if (Decimal.#isLocalDecimal(input)) {
      this.#value = deferred ? input.#value : input.#canonical();
      return;
    }
    const operand = Decimal.#operand(input);
    const special = specialValue(operand);
    if (special !== undefined) {
      this.#value = special;
      return;
    }
    if (new.target === Decimal && typeof input === "bigint") {
      const value = parseCompact(operand);
      if (value === value) {
        this.#value = value;
        return;
      }
    }
    const literal = deferred
      ? (isShortDecimal(operand) ? operand : normalizeWideDecimal(operand))
      : undefined;
    this.#value = literal ?? bindings.canonicalize(operand);
  }

  static #wrap(Constructor, result) {
    if (Constructor === Decimal) {
      return Decimal.#fromDefault(result);
    }
    if (deferredConstructors.has(Constructor)) return new Constructor(internalResult, result);
    const token = {};
    subclassResults.set(token, result);
    try {
      return new Constructor(token);
    } finally {
      subclassResults.delete(token);
    }
  }

  static #fromDefault(result) {
    return new Decimal(internalResult, result);
  }

  static #isLocalDecimal(value) {
    return typeof value === "object" && value !== null && #value in value;
  }

  static #operand(input) {
    if (typeof input === "string") {
      return input;
    }
    if (Decimal.#isLocalDecimal(input)) {
      const value = input.#value;
      return Array.isArray(value) ? input.#canonical() : value;
    }
    if (typeof input === "bigint") {
      return String(input);
    }
    if (typeof input === "number") {
      if (Object.is(input, -0)) return "-0";
      if (!Number.isFinite(input) || Number.isSafeInteger(input)) return String(input);
    }
    const foreign = foreignDecimalText(input);
    if (foreign !== undefined) return foreign;
    if (typeof input === "number" || typeof input === "symbol") {
      throw new TypeError("Decimal expects a decimal string, safe integer, bigint, or Decimal");
    }
    throw new Error("[DecimalError] Invalid argument");
  }

  static #wire(input) {
    const operand = Decimal.#operand(input);
    return typeof operand === "number" ? formatCompact(operand) : operand;
  }

  static get precision() {
    return this[settings].precision;
  }

  static get rounding() {
    return this[settings].rounding;
  }

  static get toExpNeg() { return this[settings].toExpNeg; }
  static get toExpPos() { return this[settings].toExpPos; }
  static get modulo() { return this[settings].modulo; }
  static get minE() { return -10000; }
  static get maxE() { return 10000; }

  static isDecimal(value) { return Decimal.#isLocalDecimal(value) || foreignDecimalText(value) !== undefined; }

  static #extremum(Constructor, values, order) {
    let selected = new Constructor(values[0]);
    for (let index = 1; index < values.length; index++) {
      const next = new Constructor(values[index]);
      if (Number.isNaN(next.s)) return next;
      const comparison = selected.cmp(next);
      if (comparison === order || comparison === 0 && selected.s === order) selected = next;
    }
    return selected;
  }

  static max(...values) { return Decimal.#extremum(this, values, -1); }

  static min(...values) { return Decimal.#extremum(this, values, 1); }

  static hypot(...values) {
    const operands = [];
    for (const value of values) {
      const operand = Decimal.#wire(value);
      const special = specialValue(operand);
      if (special === "Infinity" || special === "-Infinity") return Decimal.#wrap(this, "Infinity");
      operands.push(special ?? bindings.canonicalize(operand));
    }
    return Decimal.#wrap(this, bindings.hypot(operands, this.precision, this.rounding));
  }

  static set(options) {
    this[settings] = configure(this[settings], options);
    return this;
  }

  static clone(options = {}) {
    const config = configure(this[settings], options);
    class ConfiguredDecimal extends this {
      static [settings] = config;
    }
    if (canDefer(this)) {
      deferredConstructors.add(ConfiguredDecimal);
    }
    return ConfiguredDecimal;
  }

  static sum(...values) {
    if (this === Decimal) {
      const packed = compactSum(values);
      if (packed === packed) {
        const { precision, rounding } = this;
        return Decimal.#fromDefault(precision === 20 && rounding === 4
          ? packed : bindings.sumStrings(formatCompact(packed), precision, rounding));
      }
    }

    const texts = [];
    let packedLength = 0;
    for (const value of values) {
      const text = typeof value === "bigint" ? String(value) : value;
      if (typeof text !== "string" || specialValue(text) || text.includes("\n")) {
        break;
      }
      packedLength += text.length + 1;
      if (packedLength > maxPackedLength) {
        break;
      }
      texts.push(text);
    }
    if (texts.length > 0 && texts.length === values.length) {
      return Decimal.#wrap(this, bindings.sumStrings(texts.join("\n"), this.precision, this.rounding));
    }
    const finite = [];
    let special;
    for (const value of values) {
      const operand = Decimal.#operand(value);
      const token = specialValue(operand);
      if (token) {
        special = special && special !== token ? "NaN" : token;
        if (special === "NaN") break;
      } else {
        finite.push(typeof operand === "number" ? formatCompact(operand) : bindings.canonicalize(operand));
      }
    }
    const result = special ?? bindings.sumTextValues(finite, this.precision, this.rounding);
    return Decimal.#wrap(this, result);
  }

  #calculate(operation, input) {
    const Constructor = this.constructor;
    const other = typeof input === "string" ? input : Decimal.#operand(input);
    const { precision, rounding } = Constructor;
    const left = this.#value;
    if (Constructor === Decimal && typeof left === "number" && precision === 20 && rounding === 4) {
      const operand = typeof other === "number" ? other : parseCompact(other);
      if (operand === operand) {
        let result;
        switch (operation) {
          case ArithmeticOperation.Plus: result = compactPlus(left, operand); break;
          case ArithmeticOperation.Minus: result = compactMinus(left, operand); break;
          case ArithmeticOperation.Times: result = compactTimes(left, operand); break;
          case ArithmeticOperation.Div: result = compactDivide(left, operand); break;
        }
        if (result !== undefined && result === result) {
          if (operation === ArithmeticOperation.Times && result >= 0 && result < 16 && (left < 0) !== (operand < 0)) {
            return Decimal.#fromDefault("-0");
          }
          return Decimal.#fromDefault(result);
        }
      }
    }
    return this.#calculateNative(Constructor, operation, left, other, precision, rounding);
  }

  #calculateNative(Constructor, operation, left, other, precision, rounding) {
    if (typeof left === "number") left = formatCompact(left);
    if (typeof other === "number") other = formatCompact(other);
    const leftSpecial = specialValue(left);
    const rightSpecial = specialValue(other);
    if (leftSpecial || rightSpecial) {
      return Decimal.#wrap(Constructor, this.#calculateSpecial(operation, leftSpecial, rightSpecial, other));
    }
    if (operation === ArithmeticOperation.Plus && typeof left === "string" && typeof other === "string" &&
        (left.length > MAX_CHAIN_LITERAL_LENGTH || other.length > MAX_CHAIN_LITERAL_LENGTH) && canDefer(Constructor) &&
        Number.isInteger(precision) && precision >= 1 && precision <= maxDigits &&
        Number.isInteger(rounding) && rounding >= 0 && rounding <= 8) {
      const result = widePlus(left, other, precision, rounding);
      if (result !== undefined) return Decimal.#wrap(Constructor, result);
    }
    if (
      canDefer(Constructor) && isShortDecimal(other) &&
      (operation !== ArithmeticOperation.Div || other !== "0") &&
      Number.isInteger(precision) && precision >= 1 && precision <= maxChainPrecision &&
      Number.isInteger(rounding) && rounding >= 0 && rounding <= 8
    ) {
      if (typeof left === "string" && left.length <= MAX_CHAIN_LITERAL_LENGTH && !left.includes("e")) {
        return Decimal.#wrap(Constructor, [left + "\n" + operators[operation] + other, 1, precision, rounding]);
      }
      if (Array.isArray(left) && left[1] < MAX_CHAIN_STEPS && left[2] === precision && left[3] === rounding) {
        const program = left[0] + "\n" + operators[operation] + other;
        return Decimal.#wrap(Constructor, [program, left[1] + 1, precision, rounding]);
      }
    }
    const result = bindings.calculatePair(this.#canonical(), other, operation, precision, rounding);
    return Decimal.#wrap(Constructor, result);
  }

  #calculateSpecial(operation, leftSpecial, rightSpecial, other) {
    const left = leftSpecial ?? this.#canonical();
    const right = rightSpecial ?? bindings.canonicalize(other);
    if (leftSpecial === "NaN" || rightSpecial === "NaN") return "NaN";
    const leftZero = left === "0" || left === "-0";
    const rightZero = right === "0" || right === "-0";
    const sameSign = left.startsWith("-") === right.startsWith("-");
    const infinity = sameSign ? "Infinity" : "-Infinity";
    switch (operation) {
      case ArithmeticOperation.Plus:
        return leftSpecial && rightSpecial && !sameSign ? "NaN" : leftSpecial ?? rightSpecial;
      case ArithmeticOperation.Minus:
        if (leftSpecial) return rightSpecial && sameSign ? "NaN" : leftSpecial;
        return right.startsWith("-") ? "Infinity" : "-Infinity";
      case ArithmeticOperation.Times:
        return leftZero || rightZero ? "NaN" : infinity;
      case ArithmeticOperation.Div:
        if (leftSpecial && rightSpecial) return "NaN";
        return rightSpecial ? (sameSign ? "0" : "-0") : infinity;
    }
  }

  plus(input) {
    return this.#calculate(ArithmeticOperation.Plus, input);
  }

  minus(input) {
    return this.#calculate(ArithmeticOperation.Minus, input);
  }

  times(input) {
    return this.#calculate(ArithmeticOperation.Times, input);
  }

  mul(input) { return this.times(input); }

  div(input) {
    return this.#calculate(ArithmeticOperation.Div, input);
  }

  #extended(method, operand, rounding = this.constructor.rounding) {
    const Constructor = this.constructor;
    return Decimal.#wrap(Constructor, bindings.extended(method, this.#canonical(), operand, Constructor.precision, rounding));
  }

  divToInt(input) { return this.#extended("divToInt", Decimal.#wire(input)); }

  pow(input) { return this.#extended("pow", Decimal.#wire(input)); }

  #compactUnary(operation) {
    const Constructor = this.constructor;
    if (Constructor.precision !== 20 || Constructor.rounding !== 4) return undefined;
    const value = this.#value;
    const packed = typeof value === "number" ? value : parseCompact(value);
    const result = operation(packed === packed ? packed : value);
    return result === undefined ? undefined : Decimal.#wrap(Constructor, result);
  }

  sqrt() { return this.#compactUnary(compactSqrt) ?? this.#extended("sqrt"); }
  exp() { return this.#extended("exp"); }
  ln() { return this.#extended("ln"); }
  log(base) { return this.#extended("log", base == null ? undefined : Decimal.#wire(base)); }
  sin() { return this.#compactUnary(compactSin) ?? this.#extended("sin"); }
  cos() { return this.#extended("cos"); }
  tan() { return this.#extended("tan"); }
  asin() { return this.#extended("asin"); }
  acos() { return this.#extended("acos"); }
  atan() { return this.#extended("atan"); }
  sinh() { return this.#extended("sinh"); }
  cosh() { return this.#extended("cosh"); }
  tanh() { return this.#extended("tanh"); }
  asinh() { return this.#extended("asinh"); }
  acosh() { return this.#extended("acosh"); }
  atanh() { return this.#extended("atanh"); }

  abs() { return this.#extended("abs"); }
  neg() { return this.#extended("neg"); }
  ceil() { return this.#extended("ceil"); }
  floor() { return this.#extended("floor"); }
  round() { return this.#extended("round"); }
  trunc() { return this.#extended("trunc"); }

  clampedTo(min, max) {
    const Constructor = this.constructor;
    const lower = new Constructor(min);
    const upper = new Constructor(max);
    if (Number.isNaN(lower.s) || Number.isNaN(upper.s)) return Decimal.#wrap(Constructor, "NaN");
    if (lower.cmp(upper) > 0) throw new Error("[DecimalError] Invalid argument: " + upper.toString());
    return this.cmp(lower) < 0 ? lower : this.cmp(upper) > 0 ? upper : new Constructor(this);
  }

  toNearest(increment, rounding = this.constructor.rounding) {
    if (increment == null) return this.#extended("toNearest", "1");
    const operand = Decimal.#wire(increment);
    return this.#extended("toNearest", operand, decimalArgument(rounding, 0, 8, "Rounding"));
  }

  comparedTo(input) {
    const operand = Decimal.#operand(input);
    const other = typeof operand === "number" ? formatCompact(operand) : operand;
    const leftSpecial = specialValue(this.#value);
    const rightSpecial = specialValue(other);
    if (leftSpecial || rightSpecial) {
      if (!rightSpecial) bindings.canonicalize(other);
      if (leftSpecial === "NaN" || rightSpecial === "NaN") return NaN;
      if (leftSpecial && rightSpecial) return (leftSpecial === "Infinity") - (rightSpecial === "Infinity");
      return leftSpecial ? this.s : rightSpecial === "Infinity" ? -1 : 1;
    }
    return bindings.comparePair(this.#canonical(), other);
  }

  cmp(input) { return this.comparedTo(input); }

  eq(input) { return this.comparedTo(input) === 0; }

  mod(input) {
    const Constructor = this.constructor;
    const { precision, rounding, modulo } = Constructor;
    const operand = Decimal.#operand(input);
    const other = typeof operand === "number" ? formatCompact(operand) : operand;
    const special = specialValue(other);
    if (specialValue(this.#value)) {
      if (!special) bindings.canonicalize(other);
      return Decimal.#wrap(Constructor, "NaN");
    }
    if (special === "NaN") {
      return Decimal.#wrap(Constructor, "NaN");
    }
    const left = this.#canonical();
    const result = special ? bindings.roundDigits(left, precision, rounding)
      : bindings.moduloPair(left, other, precision, rounding, modulo);
    return Decimal.#wrap(Constructor, result);
  }

  toDecimalPlaces(places, rounding = this.constructor.rounding) {
    const text = this.#canonical();
    if (places === undefined) return Decimal.#wrap(this.constructor, text);
    const checkedPlaces = decimalArgument(places, 0, maxDigits, "Decimal places");
    const checkedRounding = decimalArgument(rounding, 0, 8, "Rounding");
    const result = specialValue(text) ?? bindings.roundPlaces(text, checkedPlaces, checkedRounding);
    return Decimal.#wrap(this.constructor, result);
  }

  toSignificantDigits(digits, rounding = this.constructor.rounding) {
    const Constructor = this.constructor;
    const checkedDigits = digits === undefined ? Constructor.precision : decimalArgument(digits, 1, maxDigits, "Significant digits");
    const checkedRounding = digits === undefined ? Constructor.rounding : decimalArgument(rounding, 0, 8, "Rounding");
    const text = this.#canonical();
    return Decimal.#wrap(Constructor, specialValue(text) ?? bindings.roundDigits(text, checkedDigits, checkedRounding));
  }

  get s() {
    const value = this.#value;
    if (typeof value === "number") return value < 0 ? -1 : 1;
    const text = this.#canonical();
    return text === "NaN" ? NaN : text.startsWith("-") ? -1 : 1;
  }

  get e() {
    const text = this.#canonical();
    if (specialValue(text)) return NaN;
    const marker = text.indexOf("e");
    if (marker !== -1) return Number(text.slice(marker + 1));
    const start = text.startsWith("-") ? 1 : 0;
    if (text[start] === "0") return text.length === start + 1 ? 0 : -1 - text.slice(start + 2).search(/[1-9]/);
    const point = text.indexOf(".");
    return (point === -1 ? text.length : point) - start - 1;
  }

  isNegative() { return this.s < 0; }

  isZero() {
    const value = this.#value;
    if (typeof value === "number") return value >= 0 && value < 16;
    const text = this.#canonical();
    return text === "0" || text === "-0";
  }

  toNumber() {
    return Number(this.#canonical());
  }

  toFixed(places, rounding = this.constructor.rounding) {
    const checkedPlaces = places === undefined
      ? undefined
      : decimalArgument(places, 0, maxDigits, "Decimal places");
    const checkedRounding = places === undefined ? this.constructor.rounding : decimalArgument(rounding, 0, 8, "Rounding");
    const text = this.#canonical();
    const special = specialValue(text);
    if (special) return special;
    const fixed = places !== undefined || Number.isInteger(checkedRounding) && checkedRounding >= 0 && checkedRounding <= 8
      ? fixedFromCanonical(text, checkedPlaces, checkedRounding) : undefined;
    return fixed ?? bindings.formatFixed(text, checkedPlaces, checkedRounding);
  }

  toExponential(places, rounding = this.constructor.rounding) {
    let text = this.#canonical();
    const digits = places === undefined ? undefined : decimalArgument(places, 0, maxDigits, "Decimal places") + 1;
    if (digits !== undefined) {
      decimalArgument(rounding, 0, 8, "Rounding");
      if (!specialValue(text) && digits <= maxDigits) text = bindings.roundDigits(text, digits, rounding);
    }
    return specialValue(text) ?? formatSignificant(text, digits, true);
  }

  toPrecision(digits, rounding = this.constructor.rounding) {
    if (digits === undefined) return this.toString();
    decimalArgument(digits, 1, maxDigits, "Significant digits");
    decimalArgument(rounding, 0, 8, "Rounding");
    const text = this.#canonical();
    const special = specialValue(text);
    if (special) return special;
    const result = bindings.roundDigits(text, digits, rounding);
    const { exponent } = components(result);
    return formatSignificant(result, digits, digits <= exponent || exponent <= this.constructor.toExpNeg);
  }

  #canonical() {
    const value = this.#value;
    if (typeof value === "string") return value;
    const text = typeof value === "number" ? formatCompact(value)
      : bindings.formatChain(value[0], value[2], value[3]);
    this.#value = text;
    return text;
  }

  #formatted(signed) {
    const text = this.#canonical();
    const output = !signed && text === "-0" ? "0" : text;
    const config = this.constructor[settings] ?? defaultNotation;
    const longWhole = text.length > 21 && Math.min(text.length, text.indexOf(".") >>> 0) >
      (text.charCodeAt(0) === 45 ? 22 : 21);
    return (config.toExpNeg !== -7 || config.toExpPos !== 21 || longWhole || text.length >= maxDigits - 1)
      && !specialValue(text) ? notation(output, config) : output;
  }

  toString() { return this.#formatted(false); }

  toJSON() { return this.#formatted(true); }

  valueOf() { return this.#formatted(true); }

  get [Symbol.toStringTag]() { return "Decimal"; }

  get toStringTag() { return "[object Decimal]"; }

  get d() { return coefficientWords(this.#canonical()); }

  [Symbol.for("nodejs.util.inspect.custom")]() { return this.toString(); }
}

Object.defineProperties(Decimal, {
  ROUND_UP: { value: 0 },
  ROUND_DOWN: { value: 1 },
  ROUND_CEIL: { value: 2 },
  ROUND_FLOOR: { value: 3 },
  ROUND_HALF_UP: { value: 4 },
  ROUND_HALF_DOWN: { value: 5 },
  ROUND_HALF_EVEN: { value: 6 },
  ROUND_HALF_CEIL: { value: 7 },
  ROUND_HALF_FLOOR: { value: 8 },
  EUCLID: { value: 9 },
});

function chargeOperand(value) {
  if (typeof value === "string") return value;
  if (typeof value === "bigint") return String(value);
  throw new TypeError("Charge operands must be decimal strings or bigint values");
}

export function calculateChargeAtoms(terms) {
  if (!Array.isArray(terms)) throw new TypeError("Expected an array of charge terms");
  const inputs = Array.from(terms, (term) => {
    if (term === null || typeof term !== "object") throw new TypeError("Expected a charge term");
    const { factors, divisor } = term;
    if (!Array.isArray(factors)) throw new TypeError("Charge factors must be an array");
    return {
      factors: Array.from(factors, chargeOperand),
      divisor: divisor === undefined ? undefined : chargeOperand(divisor),
    };
  });
  return bindings.calculateChargeAtoms(inputs);
}

export default Decimal;
