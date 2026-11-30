import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import Reference from "decimal.js";

const moduleUrl = process.env.RS_DECIMAL_BENCH_MODULE
  ? pathToFileURL(resolve(process.env.RS_DECIMAL_BENCH_MODULE)) : new URL("../index.js", import.meta.url);
const { default: Decimal } = await import(moduleUrl.href);
const { ArithmeticOperation, calculatePair, canonicalize, formatFixed } = createRequire(moduleUrl)("./rs-decimal.node");
const sampleCount = 256;

function inputs(integerPlaces, fractionPlaces) {
  return Array.from({ length: sampleCount }, (_, i) => {
    const noise = (i * 351_813 + 104_729).toString().padStart(8, "0");
    const another = (i * 662_831 + 193_939).toString().padStart(9, "0");
    const left = "91237845241327901124".repeat(Math.ceil(integerPlaces / 20)).slice(0, integerPlaces);
    const right = "32841702593267984452".repeat(Math.ceil(integerPlaces / 20)).slice(0, integerPlaces);
    const fraction = "48130992817465026321".repeat(Math.ceil(fractionPlaces / 20) + 1);
    return [left.slice(0, -4) + noise.slice(-4) + "." + (noise + fraction).slice(0, fractionPlaces),
      (i % 2 === 0 ? "" : "-") + right.slice(0, -4) + another.slice(-4) + "." +
        (another + fraction).slice(0, fractionPlaces)];
  });
}

function medianTime(run, expected, count) {
  for (let i = 0; i < sampleCount * 2; i++) run(i & (sampleCount - 1));
  const samples = [];
  for (let repeat = 0; repeat < 7; repeat++) {
    let output;
    const start = performance.now();
    for (let i = 0; i < count; i++) output = run(i & (sampleCount - 1));
    samples.push((performance.now() - start) * 1_000 / count);
    assert.equal(output, expected[sampleCount - 1]);
  }
  return samples.sort((a, b) => a - b)[3];
}

const ordinary = [
  [20, 18, 18], [20, 24, 18], [20, 24, 24], [24, 36, 24], [24, 36, undefined],
  [240, 240, 240], [1024, 256, 256],
];
const extreme = [[4096, 18, 18], [8192, 18, 18]];
for (const [integerPlaces, fractionPlaces, places] of process.argv.includes("--extreme") ? extreme : ordinary) {
  const precision = integerPlaces + fractionPlaces + 1;
  const D = Decimal.clone({ precision });
  const R = Reference.clone({ precision });
  const rows = inputs(integerPlaces, fractionPlaces);
  const format = places === undefined ? (value) => value.toString() : (value) => value.toFixed(places);
  const references = rows.map(([a, b]) => new R(a).plus(b));
  const expected = references.map(format);
  const prepared = rows.map(([a, b]) => [new D(a), new D(b)]);
  const sums = prepared.map(([a, b]) => a.plus(b));
  const wires = references.map((value) => value.valueOf());
  const constructed = rows.map(([a]) => new R(a).valueOf());
  const complete = (i) => format(new D(rows[i][0]).plus(rows[i][1]));
  const reused = (i) => format(prepared[i][0].plus(prepared[i][1]));
  const reference = (i) => format(new R(rows[i][0]).plus(rows[i][1]));
  for (let i = 0; i < rows.length; i++) {
    assert.equal(complete(i), expected[i], `${i} raw`);
    assert.equal(reused(i), expected[i], `${i} preconstructed`);
  }
  assert.equal(new Set(expected).size, sampleCount);
  const count = integerPlaces >= 4096 ? 1_024 : integerPlaces >= 240 ? 4_096 : 32_768;
  const result = {
    integerPlaces, fractionPlaces, precision, output: places === undefined ? "toString" : `toFixed(${places})`,
    endToEnd: medianTime(complete, expected, count),
    preconstructed: medianTime(reused, expected, count),
    reference: medianTime(reference, expected, count),
  };
  if (process.argv.includes("--profile")) {
    result.construct = medianTime((i) => new D(rows[i][0]).valueOf(), constructed, count);
    result.nodeApiConstruct = medianTime((i) => canonicalize(rows[i][0]), constructed, count);
    result.format = medianTime((i) => format(sums[i]), expected, count);
    if (places !== undefined) {
      result.nodeApiFormat = medianTime((i) => formatFixed(wires[i], places, 4), expected, count);
    }
    result.nodeApiAdd = medianTime((i) => calculatePair(...rows[i], ArithmeticOperation.Plus, precision, 4), wires, count);
  }
  console.log(JSON.stringify(result));
}
