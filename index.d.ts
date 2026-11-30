export interface DecimalRepresentation {
  readonly s: number;
  readonly e: number;
  readonly d: readonly number[] | null;
}

export type DecimalInput = string | bigint | number | DecimalRepresentation;
export type ChargeFactor = string | bigint;

export interface ChargeTerm {
  readonly factors: readonly ChargeFactor[];
  readonly divisor?: ChargeFactor;
}

export declare function calculateChargeAtoms(terms: readonly ChargeTerm[]): string;

export type Rounding = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8;
export interface DecimalOptions {
  precision?: number;
  rounding?: Rounding;
  toExpNeg?: number;
  toExpPos?: number;
  modulo?: Rounding | 9;
}

export declare class Decimal {
  static readonly ROUND_UP: 0;
  static readonly ROUND_DOWN: 1;
  static readonly ROUND_CEIL: 2;
  static readonly ROUND_FLOOR: 3;
  static readonly ROUND_HALF_UP: 4;
  static readonly ROUND_HALF_DOWN: 5;
  static readonly ROUND_HALF_EVEN: 6;
  static readonly ROUND_HALF_CEIL: 7;
  static readonly ROUND_HALF_FLOOR: 8;
  static readonly EUCLID: 9;
  static readonly precision: number;
  static readonly rounding: Rounding;
  static readonly toExpNeg: number;
  static readonly toExpPos: number;
  static readonly modulo: Rounding | 9;
  static readonly minE: number;
  static readonly maxE: number;
  readonly s: number;
  readonly e: number;
  readonly d: readonly number[] | null;

  constructor(input: DecimalInput);
  static clone(options?: DecimalOptions): typeof Decimal;
  static set(options: DecimalOptions): typeof Decimal;
  static isDecimal(value: unknown): value is DecimalRepresentation;
  static sum(...inputs: [DecimalInput, ...DecimalInput[]]): Decimal;
  static min(...inputs: [DecimalInput, ...DecimalInput[]]): Decimal;
  static max(...inputs: [DecimalInput, ...DecimalInput[]]): Decimal;
  static hypot(...inputs: DecimalInput[]): Decimal;
  plus(input: DecimalInput): Decimal;
  minus(input: DecimalInput): Decimal;
  times(input: DecimalInput): Decimal;
  mul(input: DecimalInput): Decimal;
  div(input: DecimalInput): Decimal;
  divToInt(input: DecimalInput): Decimal;
  mod(input: DecimalInput): Decimal;
  pow(input: DecimalInput): Decimal;
  sqrt(): Decimal;
  exp(): Decimal;
  ln(): Decimal;
  log(base?: DecimalInput | null): Decimal;
  sin(): Decimal;
  cos(): Decimal;
  tan(): Decimal;
  asin(): Decimal;
  acos(): Decimal;
  atan(): Decimal;
  sinh(): Decimal;
  cosh(): Decimal;
  tanh(): Decimal;
  asinh(): Decimal;
  acosh(): Decimal;
  atanh(): Decimal;
  abs(): Decimal;
  neg(): Decimal;
  ceil(): Decimal;
  floor(): Decimal;
  round(): Decimal;
  trunc(): Decimal;
  clampedTo(min: DecimalInput, max: DecimalInput): Decimal;
  comparedTo(input: DecimalInput): number;
  cmp(input: DecimalInput): number;
  eq(input: DecimalInput): boolean;
  isZero(): boolean;
  isNegative(): boolean;
  toDecimalPlaces(places?: number, rounding?: Rounding): Decimal;
  toSignificantDigits(digits?: number, rounding?: Rounding): Decimal;
  toNearest(increment?: DecimalInput | null, rounding?: Rounding): Decimal;
  toExponential(places?: number, rounding?: Rounding): string;
  toPrecision(digits?: number, rounding?: Rounding): string;
  toFixed(places?: number, rounding?: Rounding): string;
  toNumber(): number;
  toString(): string;
  toJSON(): string;
  valueOf(): string;
}

export default Decimal;
