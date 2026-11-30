import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import Reference from "decimal.js";

const moduleUrl = process.env.RS_DECIMAL_BENCH_MODULE
  ? pathToFileURL(resolve(process.env.RS_DECIMAL_BENCH_MODULE)) : new URL("../index.js", import.meta.url);
const { default: Decimal } = await import(moduleUrl.href);
const slowPaths = process.argv.includes("--slow-paths");
const profile = slowPaths || process.argv.includes("--profile");
const native = profile ? createRequire(moduleUrl)("./rs-decimal.node") : undefined;

const prior = Array.from({ length: 256 }, (_, index) => "0." + (295600 + 953 * index));
const distinct = Array.from({ length: 65_536 }, (_, index) =>
  "0." + String(100_000_000_000 + ((index * 294_001_673) % 900_000_000_000)).padStart(12, "0"));
const wide = Array.from({ length: 256 }, (_, index) => "0.31273951490518395112833563" + String(index).padStart(3, "0"));
const longFraction = (index) => String(100_000_000_000 + (index * 294_001_673_921) % 900_000_000_000)
  + "8395112833563892417995742319578098415238754169" + String(index).padStart(3, "0");
const longSmall = Array.from({ length: 256 }, (_, index) => "0." + longFraction(index));
const longReduced = Array.from({ length: 256 }, (_, index) => String(513 + index * 13) + "." + longFraction(index));
const compactReduced = Array.from({ length: 256 }, (_, index) => String(513 + index * 13) + "." + String(index + 12345));
const cases = [
  ["repeated-256", prior, 32_768],
  ["distinct-65536", distinct, 65_536],
  ["wide-256", wide, 8_192],
  ["long-fraction-256", longSmall, 8_192],
  ["long-reduced-256", longReduced, 8_192],
  ["compact-reduced-256", compactReduced, 8_192],
];

function measure(inputs, count, run, expected) {
  let result;
  for (let index = 0; index < Math.min(count, 4096); index++) run(inputs[index & (inputs.length - 1)]);
  const samples = [];
  for (let repeat = 0; repeat < 5; repeat++) {
    const start = performance.now();
    for (let index = 0; index < count; index++) result = run(inputs[index & (inputs.length - 1)]);
    samples.push((performance.now() - start) * 1_000 / count);
    assert.equal(result, expected);
  }
  return samples.sort((a, b) => a - b)[2];
}

function latency(inputs, expected, run) {
  for (const input of inputs) run(input);
  const repeats = 8;
  const samples = [];
  for (let pass = 0; pass < 5; pass++) {
    for (let i = 0; i < inputs.length; i++) {
      let result;
      const start = performance.now();
      for (let repeat = 0; repeat < repeats; repeat++) result = run(inputs[i]);
      samples.push((performance.now() - start) * 1_000 / repeats);
      assert.equal(result, expected[i], inputs[i]);
    }
  }
  samples.sort((a, b) => a - b);
  return Object.fromEntries([50, 95, 99].map((p) => ["p" + p, samples[Math.ceil(samples.length * p / 100) - 1]]));
}

if (slowPaths) {
  const count = 128;
  const WorkingReference = Reference.clone({ precision: 120 });
  const pi = new WorkingReference(0).acos().times(2);
  const inputs = (generate) => Array.from({ length: count }, (_, i) => generate(i + 1));
  const cases = [
    ["near-sine-zero", "sin", 20, inputs((i) => pi.times(i + 40).plus(`1.${990 + i}e-18`).toFixed(65))],
    ["large-angle", "sin", 20, inputs((i) => `${13 * i + 41}.187263512930382735e+8`)],
    ["very-large-angle", "sin", 20, inputs((i) => `${13 * i + 41}.187263512930382735e+${[60, 240, 850][i % 3]}`)],
    ["precision-64", "sin", 64, inputs((i) => `${i + 1}.${longFraction(i)}`)],
    ["precision-64", "sqrt", 64, inputs((i) => `${i + 1}.${longFraction(i)}`)],
  ];
  for (const [kind, method, precision, inputs] of cases) {
    const D = Decimal.clone({ precision });
    const R = Reference.clone({ precision });
    const prepared = inputs.map((input) => new D(input));
    const expected = inputs.map((input) => new R(input)[method]().toString());
    const indices = inputs.map((_, i) => i);
    const result = {
      kind, method, precision, distinctInputs: inputs.length,
      endToEnd: latency(indices, expected, (i) => new D(inputs[i])[method]().toString()),
      preconstructed: latency(indices, expected, (i) => prepared[i][method]().toString()),
      nodeApi: latency(indices, expected, (i) => native.extended(method, inputs[i], undefined, precision, 4)),
      canonicalize: latency(inputs, prepared.map((value) => value.valueOf()), native.canonicalize),
    };
    console.log(JSON.stringify(result));
  }
}

for (const [kind, inputs, count] of slowPaths ? [] : cases) {
  for (const operation of ["sqrt", "sin"]) {
    const run = (Constructor, text) => new Constructor(text)[operation]().toString();
    for (const input of inputs) assert.equal(run(Decimal, input), run(Reference, input), input);
    const expected = run(Reference, inputs[(count - 1) & (inputs.length - 1)]);
    const result = {
      kind, operation, iterations: count,
      rs: measure(inputs, count, (text) => run(Decimal, text), expected),
      reference: measure(inputs, count, (text) => run(Reference, text), expected),
    };
    if (profile) result.nodeApi = measure(inputs, count, (text) => native.extended(operation, text, undefined, 20, 4), expected);
    console.log(JSON.stringify(result));
  }
}
