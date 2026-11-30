# rs-decimal

A decimal arithmetic library for Bun and Node.js. It loads a Rust Node-API addon for full-range arithmetic and a Rust WebAssembly module for fixed-point arithmetic and wide addition.

## Build and use

Install Rust and Bun, add the WebAssembly target with `rustup target add wasm32-unknown-unknown`, and run `bun install --frozen-lockfile` and `bun run build` in this directory. The build uses Cargo from `PATH`, a `CARGO` override, or the default rustup directory. It produces the `rs-decimal.node` and `rs-decimal.wasm` files that the package loads.

```js
import Decimal from "rs-decimal";

new Decimal("0.1").plus("0.2").toString();
new Decimal("9007199254740993.123456789012345678").toString();

const ShortDecimal = Decimal.clone({ precision: 3, rounding: Decimal.ROUND_HALF_UP });
new ShortDecimal("124499").div("100000").toString();
ShortDecimal.sum("1", "0.004", "0.004").toString();
```

These expressions return `"0.3"`, `"9007199254740993.123456789012345678"`, `"1.24"` and `"1.01"` respectively.

## Exact billing in atoms

```js
import { calculateChargeAtoms } from "rs-decimal";

calculateChargeAtoms([
  { factors: [1n, "0.01", "0.1"], divisor: 1_000_000n },
  { factors: ["1e-19"] },
]);
```

The example returns `"1000000001"`. Each term is the product of one or more factors divided by an optional divisor, which defaults to one. Pass finite decimal strings or `bigint` values. Factors must be nonnegative and divisors must be positive. The Rust core sums the exact fractions in currency units, multiplies the total by `10^18`, and rounds up once. The result is a base-10 integer string for `NUMERIC(38,0)`. An empty bill returns `"0"`. A rounded total of `10^38` atoms or more throws `RangeError`. Billing uses its own exact arithmetic and reads no Decimal settings.

Individual operands use the decimal input bounds below. Exact working integers are limited to 1,048,576 bits. Exceeding this limit throws `RangeError`.

## Numeric contract

- Construction accepts decimal and scientific strings, safe integer `number`, `bigint`, and Decimal values. Named special values and signed zero are supported. Fractional or unsafe finite `number` inputs throw `TypeError` and can be passed as strings. Invalid decimal syntax, including embedded NUL bytes, throws `Error` synchronously.
- `plus`, `minus`, `times`/`mul`, `div`, and `mod` round to the receiver's significant-digit precision. Precision defaults to 20 with `ROUND_HALF_UP`. The nine rounding modes and ten modulo modes follow the decimal.js ordering. `sum` rounds the final total once and requires at least one operand.
- `Decimal.set` updates the constructor's settings. `clone` creates a constructor with independent settings. Each arithmetic step applies the precision and rounding configured at the time of the call. `toString`, `toJSON`, and `valueOf` read the constructor's current `toExpNeg` and `toExpPos` at formatting time. The defaults are −7 and 21.
- `comparedTo`/`cmp` and `eq` compare stored values. `toDecimalPlaces` and `toFixed` round to the requested fractional digits, and `toSignificantDigits` rounds to the requested significant digits. `toFixed` uses plain notation and pads trailing zeros. `s` and `e` expose sign and exponent. `isZero`, `isNegative`, and `toNumber` retain the corresponding decimal.js signed-zero behavior.
- Division by zero yields signed infinity or `NaN`. `toString` suppresses the minus sign on zero. `toJSON`, `valueOf`, and `toNumber` retain it.
- The Rust core provides integer division, powers, square root, logarithms, exponentials, circular and hyperbolic functions, integer rounding, and rounding to a multiple. It uses exact integers and decimals where possible and the pure Rust `astro-float-num` library for high-precision approximations. `decimal.js` is installed as a development-only reference.
- Inputs support up to 10,016 bytes and 10,000 mantissa digits. The fixed `minE` and `maxE` bound both input and adjusted output exponents to −10,000 through 10,000. Precision is 1 to 10,000, and explicit fractional digits are 0 to 10,000. A resource limit throws `RangeError`. Circular trig limits argument reduction by the sum of precision and the nonnegative adjusted exponent. Finite inputs to `exp`, `sinh`, `cosh`, and `tanh` have an absolute input limit of 24,000. These limits are narrower than the installed reference's defaults.

## Interoperability and reflection

`Decimal.isDecimal` recognizes local clones and valid interoperable decimal.js coefficient records. Either constructor can copy the other's value, including signed zero and nonfinite values. Local instances and clones use normal JavaScript class inheritance. `Object.prototype.toString.call(value)` returns `"[object Decimal]"`, and inspection prints the numeric text.

`.s` and `.e` are read-only getters. `.d` returns a fresh frozen coefficient array in base 10,000,000 or `null` for nonfinite values. These inherited getters are non-enumerable. A coefficient array is computed on access and does not participate in arithmetic or formatting.

## Verification

- `cargo test --locked -p rs-decimal-core` exercises the standalone Rust API.
- `bun run test` and `node --expose-gc --test test/*.test.js` exercise the built package, including 100,000-operation chains without terminal reads. The differential tests use installed decimal.js 10.6.0. Sum comparisons calculate the reference total at higher precision before rounding.
- `bun run test:upstream` fetches the pinned decimal.js 10.6.0 release and runs its original Node.js suite and standalone `powSqrt` module against the original JavaScript implementation. It fails if the runner stops early or reports a failed assertion. The separate Python Hypothesis experiments are outside the upstream release test command.
- GitHub Actions runs the upstream suite, the Rust workspace tests, and the rs-decimal public API tests under Bun, Node 22, and Node 24. The rs-decimal tests and mixed-chain fuzzer compare supported cases with decimal.js. The original upstream cases use features and limits outside rs-decimal's numeric contract, including fractional Number inputs and exponent bounds up to ±9×10¹⁵.
- `bun scripts/verify-fuzz.js` checks one million reproducible boundary chains against decimal.js. Optional arguments set the chain count and seed.
- `bun scripts/verify-extended-fuzz.js` checks one million mixed chains, including extended methods, result metadata, and exception classes and timing. Optional arguments set the chain count and seed.
- `bun scripts/verify-workers.js` verifies independent configurations and Wasm and native results in eight concurrent workers. The same script runs under Node.js.
- `bun scripts/verify-soak.js` runs 50 million mixed iterations and fails when the post-warm-up RSS span exceeds 5 MiB. Optional arguments set the iteration count, sample interval, warm-up iterations and workload. Use `node --expose-gc` to run it under Node.js.
- `bun scripts/verify-postgres.js <postgresql-url>` checks exact JSON and PostgreSQL round trips using a temporary table with `NUMERIC(38,18)` and `NUMERIC(38,0)` columns. The billing tests cover positive sub-atoms and split-versus-merged debits using an independent integer oracle. A 20-digit intermediate rounding can lose a positive sub-atom on larger amounts before the final CEIL.
- `bun run bench` compares the public Bun API and decimal.js for single calls, chained calls, and bulk sums. `bun run bench --varying` repeats the comparison across 256 verified operand sets per case.
- `bun run bench --breakdown` also times parsing, computation with pre-parsed operands, and formatting with a precomputed result in the standalone release Rust core. Node-API measurements cover input canonicalization and the current string-in, string-out arithmetic and sum bindings. The end-to-end rows exercise the public APIs, including the packed sum path. Each time is the median of five warmed runs per case.
- `bun scripts/bench-unary.js --profile` checks and times construction, square root or sine, and formatting against the installed decimal.js. It uses the original 256 inputs, a 65,536-input set with no repetition within a measured round, wider fractions, roughly 60-place decimals, and angles from 513 to 3,829 radians. The profile also times direct Node-API calls. Set `RS_DECIMAL_BENCH_MODULE` to the `index.js` of a preserved build to measure a baseline.
- `bun scripts/bench-unary.js --slow-paths` measures P50, P95, and P99 for angles close to multiples of π, large scientific-notation angles, and 64-digit precision. It checks every operand against decimal.js. The output shows microseconds per call, using samples of eight calls per input for each of five passes. It measures the complete call, a call with an existing Decimal, direct Node-API arithmetic, and native canonicalization.
- `bun scripts/bench-wide-add.js --profile` measures wide `plus` calls followed by `toFixed` or `toString` across 256 changing operand pairs and verifies the outputs against decimal.js. It reports median microseconds for the complete call and for preconstructed operands. `--extreme` selects 4,096- and 8,192-digit integer parts with 18 fractional places. Set `RS_DECIMAL_BENCH_MODULE` to a preserved build's `index.js` to repeat either benchmark on a baseline.

## Small fixed-point arithmetic

The default Decimal settings of 20 significant digits with half-up rounding use a Rust WebAssembly path for supported operands. Operands hold up to 14 coefficient digits and 15 fractional places. Addition, subtraction and multiplication stay in this representation when the result fits exactly. Division returns a short terminating quotient directly when integer remainder checks prove it exact. Other compact quotients use two integer chunks and round the 20-digit result once. Bulk sums of short unsigned decimals with a shared fractional width are copied to Wasm as UTF-8, validated and added as exact integers. The full core handles other bulk sums and any required rounding of the final total.

Wide `plus` can align up to 10,000 decimal digits and add or subtract them in 16-digit blocks in Rust/Wasm. It applies the receiver's significant-digit rounding before returning the result. The full core handles inputs outside the compact and wide limits. `toFixed` formats validated decimal text directly when possible, preserving its own rounding and zero padding. `toFixed(18)` controls the displayed fractional places. To retain 18 fractional digits on a sum with 20 integer digits, use a constructor with at least 38 significant digits of precision, and allow an extra digit if the sum can carry. The default precision remains 20.

Square root and sine use the same Wasm result format for the default 20-digit, half-up configuration. The square-root fast path uses a SIMD estimate with a double-double correction. The sine path uses double-double arithmetic for the largest terms of its Taylor polynomial and quadrant reduction for angles up to approximately 4,096 radians. It falls back for reduced results below 0.01 in magnitude. Both can estimate from the first 30 significant digits of plain decimals up to 87 characters and adjusted exponents from −6 to 20. An approximation within 0.00001 of a final rounding boundary, or 0.00002 for a reduced sine, takes the full Rust path with the complete input. The native square-root fallback uses an integer root and the exact remainder to round the result.

For sine at up to 96 significant digits, the Rust core can reduce the full operand with guard digits from a verified π/2 constant and compute the reduced sine or cosine with binary fixed-point arithmetic. It rounds two bounds that account for argument reduction, truncation, and the omitted Taylor terms. If both bounds round to the same value, the core returns it. Otherwise it retries with more guard digits, then uses its general arbitrary-precision path if necessary.

## Short arithmetic chains

A default Decimal or a Decimal created by `clone` can combine a short chain of operations on canonical plain decimals. Reading an eligible chain with `toString` or `toJSON` sends it to Rust and formats the result in one Node-API call. Rust applies the configured precision and rounding after each operation. Arbitrary subclasses and operations that need full validation use eager evaluation.

Batching is limited to eight operations, plain decimal operands of at most 18 characters, and precision at most 38. A nonzero divisor is required. Within those limits, the absolute adjusted exponent starts below 18 and grows by at most 40 per step. Addition and subtraction can cancel down to the finer of the two operand scales, which increases the bound by at most the precision. Multiplication, division, and rounding have smaller bounds. This keeps every intermediate within the library's ±10,000 exponent range. Invalid input, zero divisors, and possible range errors are evaluated at the original call. Full-range calls return canonical text and release Rust operands and results before returning across Node-API.
