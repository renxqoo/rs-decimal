import assert from "node:assert/strict";
import test from "node:test";
import Decimal, { calculateChargeAtoms } from "rs-decimal";
const atomScale = 10n ** 18n;

test("billing keeps the extra atom that default precision loses near one unit", () => {
  const amount = "1.00000000000000000000001";
  assert.equal(new Decimal(amount).mul("1").toFixed(18, Decimal.ROUND_CEIL), "1.000000000000000000");
  assert.equal(calculateChargeAtoms([{ factors: [amount, 1n] }]), "1000000000000000001");
});

test("billing rounds once after summing recurring fractions of an atom", () => {
  const first = { factors: ["1e-18"], divisor: 3n };
  const second = { factors: ["2e-18"], divisor: "3" };
  assert.equal(calculateChargeAtoms([first]), "1");
  assert.equal(calculateChargeAtoms([second]), "1");
  assert.equal(calculateChargeAtoms([first, second]), "1");
  assert.equal(calculateChargeAtoms([second, first]), "1");
  assert.equal(calculateChargeAtoms([
    { factors: ["1e-18"], divisor: 2n },
    first,
    { factors: ["1e-18"], divisor: 6n },
  ]), "1");
});

test("billing multiplies quantities, prices and discounts before dividing the price unit", () => {
  assert.equal(calculateChargeAtoms([{ factors: [1n, "0.01", "0.1"], divisor: 1_000_000n }]), "1000000000");
  assert.equal(calculateChargeAtoms([{ factors: [1n, "1e-12", "0.1"], divisor: 1_000_000n }]), "1");
  assert.equal(calculateChargeAtoms([{ factors: ["0.125", "0.2"], divisor: "2.5e-1" }]), "100000000000000000");
});

test("billing totals 10,000 dimensions against an independent integer oracle", () => {
  const numerators = Array.from({ length: 10_000 }, (_, index) => BigInt(1 + index * 97 % 1100));
  const terms = numerators.map(value => ({ factors: [value, "1e-18"], divisor: 1_000n }));
  const expected = (numerators.reduce((sum, value) => sum + value, 0n) + 999n) / 1_000n;
  assert.equal(calculateChargeAtoms(terms), expected.toString());
});

test("billing handles zero and the ledger's 38-digit limit after final rounding", () => {
  const limit = "9".repeat(38);
  const largest = "9".repeat(20) + "." + "9".repeat(18);
  assert.equal(calculateChargeAtoms([]), "0");
  assert.equal(calculateChargeAtoms([{ factors: ["-0", "1e9999"], divisor: "0.01" }]), "0");
  assert.equal(calculateChargeAtoms([{ factors: ["1e1000", "1e-1000"] }]), atomScale.toString());
  assert.equal(calculateChargeAtoms([{ factors: [largest] }]), limit);
  assert.throws(() => calculateChargeAtoms([{ factors: [largest] }, { factors: ["1e-30"] }]), RangeError);
});

test("billing bounds exact working integers after combining the scales within a term", () => {
  const tiny = Array(31).fill("1e-10000");
  assert.equal(calculateChargeAtoms([{ factors: [...tiny, "1e-5652"] }]), "1");
  assert.throws(() => calculateChargeAtoms([{ factors: [...tiny, "1e-5653"] }]), {
    name: "RangeError", message: /exact arithmetic size/,
  });
  const huge = Array(31).fill("1e10000");
  assert.equal(calculateChargeAtoms([{ factors: [...tiny, "1e-5653", ...huge, "1e5653"] }]), atomScale.toString());
});

test("billing rejects malformed terms and amounts and validates even zero charges", () => {
  assert.throws(() => calculateChargeAtoms(null), TypeError);
  assert.throws(() => calculateChargeAtoms(Array(1)), TypeError);
  assert.throws(() => calculateChargeAtoms([{ factors: [] }]), TypeError);
  for (const invalid of [0.1, new Decimal("1"), null, "NaN", "Infinity", "1/3", "1\n"]) {
    assert.throws(() => calculateChargeAtoms([{ factors: ["0", invalid] }]), TypeError);
  }
  assert.throws(() => calculateChargeAtoms([{ factors: Array(1) }]), TypeError);
  for (const divisor of ["0", "-0", "-1"]) {
    assert.throws(() => calculateChargeAtoms([{ factors: [0n], divisor }]), RangeError);
  }
  assert.throws(() => calculateChargeAtoms([{ factors: [0n, "-1"] }]), RangeError);
});

test("billing ignores global Decimal precision and rounding changes", () => {
  const { precision, rounding } = Decimal;
  try {
    Decimal.set({ precision: 1, rounding: Decimal.ROUND_DOWN });
    assert.equal(calculateChargeAtoms([{ factors: ["1.00000000000000000000001"] }]), "1000000000000000001");
  } finally {
    Decimal.set({ precision, rounding });
  }
});
