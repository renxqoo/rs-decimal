import assert from "node:assert/strict";
import Decimal from "../index.js";
import Reference from "decimal.js";

const iterations = Number(process.argv[2] ?? 50_000_000);
const interval = Number(process.argv[3] ?? 1_000_000);
const warmup = Number(process.argv[4] ?? 5_000_000);
const sampleLimit = 5 * 1024 * 1024;
const scenario = process.argv[5] ?? "mixed";

if (!Number.isSafeInteger(iterations) || !Number.isSafeInteger(interval) ||
    !Number.isSafeInteger(warmup) || interval < 1 || warmup < 0 || iterations <= warmup ||
    iterations % interval !== 0 || warmup % interval !== 0 || interval % 8 !== 0 ||
    !["mixed", "fast", "wide", "exception", "discarded"].includes(scenario)) {
  throw new RangeError("Use divisible iteration and warm-up counts with an interval divisible by eight");
}

const collect = globalThis.Bun ? () => Bun.gc(true) : globalThis.gc;
if (!collect) throw new Error("Run with Bun, or with Node --expose-gc");

const wide = Decimal.clone({ precision: 80 });
const refWide = Reference.clone({ precision: 80 });
const deferred = Decimal.clone({ precision: 20 });
const fastOperands = Array.from({ length: 256 }, (_, index) => String(index + 17) + ".5278");
const wideOperands = fastOperands.map((value) => "90071992547409939007199254740993" + value);
const fastExpected = fastOperands.map((value) => new Reference(value).plus("12.3457").times("3.09").div("7").toString());
const wideExpected = wideOperands.map((value) => new refWide(value).plus("0.000000000000000001").div("3").toString());

let retained;
const counts = { fast: 0, wide: 0, zeroDivisor: 0, invalid: 0, discarded: 0 };
const scenarios = { fast: 0, wide: 1, exception: 2, discarded: 3 };
function exercise(index) {
  const variant = (index >>> 3) & 255;
  switch (scenarios[scenario] ?? (index & 3)) {
    case 0: {
      const result = new Decimal(fastOperands[variant]).plus("12.3457").times("3.09").div("7").toString();
      if (result !== fastExpected[variant]) throw new Error("Incorrect fast result at " + index);
      counts.fast++;
      break;
    }
    case 1: {
      const result = new wide(wideOperands[variant]).plus("0.000000000000000001").div("3").toString();
      if (result !== wideExpected[variant]) throw new Error("Incorrect wide result at " + index);
      counts.wide++;
      break;
    }
    case 2: {
      const prefix = new deferred(fastOperands[variant]).plus("0.0001");
      if ((index & 4) === 0) {
        if (prefix.div("-0").toString() !== "-Infinity" || new Decimal("0").div("0").toString() !== "NaN") {
          throw new Error("Incorrect division by zero at " + index);
        }
        counts.zeroDivisor++;
      } else {
        let failure;
        try {
          prefix.plus("1..2");
        } catch (error) {
          failure = error;
        }
        if (failure?.constructor !== Error) throw new Error("Incorrect synchronous rejection at " + index);
        counts.invalid++;
      }
      break;
    }
    case 3:
      retained = new deferred(fastOperands[variant]).plus("0.0001").times("1.05").minus("0.0001");
      counts.discarded++;
      break;
  }
}

const start = performance.now();
const warmed = [];
console.log(JSON.stringify({ type: "start", scenario, iterations, interval, warmup, sampleLimit, bun: process.versions.bun, node: process.versions.node }));
for (let end = interval; end <= iterations; end += interval) {
  for (let index = end - interval; index < end; index++) exercise(index);
  if (scenario === "mixed" || scenario === "discarded") assert.ok(retained instanceof deferred);
  retained = undefined;
  collect();
  await new Promise(setImmediate);
  collect();
  const { rss, heapUsed, external } = process.memoryUsage();
  if (end >= warmup) warmed.push(rss);
  console.log(JSON.stringify({
    type: "sample", iterations: end, rss, heapUsed, external,
    seconds: (performance.now() - start) / 1_000,
  }));
}
const minimum = Math.min(...warmed);
const maximum = Math.max(...warmed);
const span = maximum - minimum;
console.log(JSON.stringify({
  type: "complete", iterations, counts, minimum, maximum, span, sampleLimit,
  passed: span <= sampleLimit, seconds: (performance.now() - start) / 1_000,
}));
assert.ok(span <= sampleLimit, `Warmed RSS span ${span} exceeded ${sampleLimit} bytes`);
