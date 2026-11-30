import { createRequire } from "node:module";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import Decimal from "../index.js";
import ReferenceDecimal from "decimal.js";

const cases = [
  {
    operation: "addition",
    name: "single addition",
    iterations: 100_000,
    inputs: ["0.1", "0.2"],
    vary: (index) => [String(index + 13) + ".1", String(index + 4) + ".2"],
    run: (D, [a, b]) => new D(a).plus(b).toString(),
    pack: ([a, b]) => a + "\n+" + b,
    native: ({ calculatePair, ArithmeticOperation }, [a, b]) => calculatePair(a, b, ArithmeticOperation.Plus, 20, 4),
  },
  {
    operation: "chain",
    name: "chained arithmetic",
    iterations: 50_000,
    inputs: ["1097.5278", "12.3457", "3.09", "7"],
    vary: (index) => [String(index + 1097) + ".5278", "12.3457", "3.09", String(7 + index % 13)],
    run: (D, [a, b, c, d]) => new D(a).plus(b).times(c).div(d).toString(),
    pack: ([a, b, c, d]) => a + "\n+" + b + "\n*" + c + "\n/" + d,
    native: ({ calculatePair, ArithmeticOperation }, [a, b, c, d]) => {
      const subtotal = calculatePair(a, b, ArithmeticOperation.Plus, 20, 4);
      const product = calculatePair(subtotal, c, ArithmeticOperation.Times, 20, 4);
      return calculatePair(product, d, ArithmeticOperation.Div, 20, 4);
    },
  },
  {
    operation: "sum",
    name: "128-value sum",
    iterations: 5_000,
    inputs: Array.from({ length: 128 }, (_, index) => String(index + 1) + ".12345"),
    vary: (caseIndex) => Array.from({ length: 128 }, (_, index) =>
      String(index + caseIndex + 1) + ".12345"),
    run: (D, inputs) => D.sum(...inputs).toString(),
    pack: (inputs) => inputs.join("\n"),
    native: ({ sumStrings }, packed) => sumStrings(packed, 20, 4),
  },
];

function medianTime(run, iterations, expected) {
  for (let i = 0; i < Math.min(iterations, 10_000); i++) {
    run();
  }
  const samples = [];
  for (let sample = 0; sample < 5; sample++) {
    let value;
    const start = performance.now();
    for (let i = 0; i < iterations; i++) {
      value = run();
    }
    samples.push((performance.now() - start) * 1000 / iterations);
    if (expected !== undefined && value !== expected) {
      throw new Error("Benchmark operands produced different results");
    }
  }
  return samples.sort((a, b) => a - b)[2].toFixed(3);
}

function rustTimings(operation, count, inputs, expected) {
  const cargo = process.env.CARGO ?? Bun.which("cargo") ??
    join(homedir(), ".cargo", "bin", process.platform === "win32" ? "cargo.exe" : "cargo");
  const result = Bun.spawnSync(
    [
      cargo, "run", "--locked", "--quiet", "--release", "--target", "host-tuple",
      "-p", "rs-decimal-core", "--example", "bench_breakdown", "--",
      operation, String(count), ...inputs,
    ],
    {
      cwd: fileURLToPath(new URL("../", import.meta.url)),
      stdout: "pipe",
      stderr: "inherit",
    },
  );
  if (!result.success) {
    throw new Error("Standalone Rust benchmark failed for " + operation);
  }
  const [timings, value] = result.stdout.toString().trimEnd().split("\n");
  if (value !== expected) {
    throw new Error("Standalone Rust benchmark produced a different result for " + operation);
  }
  return timings.split("\t").map((time) => Number(time).toFixed(3));
}

function breakdown(benchmark, expected) {
  const bindings = createRequire(import.meta.url)("../rs-decimal.node");
  const { operation, iterations, inputs, native, pack } = benchmark;
  const rust = rustTimings(operation, iterations, inputs, expected);
  console.log("  path              parse       compute     format      total      µs/op");
  console.log("  standalone Rust    " + rust.join("       "));
  const canonicalize = medianTime(() => inputs.map(bindings.canonicalize), iterations);
  const operand = operation === "sum" ? pack(inputs) : inputs;
  const stateless = medianTime(() => native(bindings, operand), iterations, expected);
  console.log("  Node-API canonicalize: " + canonicalize + " µs/op");
  console.log("  Node-API parse, calculate and format: " + stateless + " µs/op");
  if (operation === "chain") {
    const program = pack(inputs);
    const fused = medianTime(() => bindings.formatChain(program, 20, 4), iterations, expected);
    console.log("  Node-API fused chain with prepacked inputs: " + fused + " µs/op");
  }
}

const useVaryingInputs = process.argv.includes("--varying");
const showBreakdown = process.argv.includes("--breakdown");

function varyingTime(D, run, inputs, iterations) {
  let index = 0;
  return medianTime(() => run(D, inputs[index++ & 255]), iterations);
}

for (const benchmark of cases) {
  const { name, iterations, run, inputs, vary } = benchmark;
  const expected = run(ReferenceDecimal, inputs);
  let rust;
  let reference;
  if (useVaryingInputs) {
    const variants = Array.from({ length: 256 }, (_, index) => vary(index));
    for (const variant of variants) {
      if (run(Decimal, variant) !== run(ReferenceDecimal, variant)) {
        throw new Error("Varying benchmark operands produced different results");
      }
    }
    rust = varyingTime(Decimal, run, variants, iterations);
    reference = varyingTime(ReferenceDecimal, run, variants, iterations);
  } else {
    rust = medianTime(() => run(Decimal, inputs), iterations, expected);
    reference = medianTime(() => run(ReferenceDecimal, inputs), iterations, expected);
  }
  console.log(name + " | rs-decimal " + rust + " µs/op | decimal.js " + reference + " µs/op");
  if (showBreakdown) breakdown(benchmark, expected);
}
