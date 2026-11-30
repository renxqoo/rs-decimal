import assert from "node:assert/strict";
import { once } from "node:events";
import { isMainThread, parentPort, Worker, workerData } from "node:worker_threads";
import Decimal from "../index.js";
import Reference from "decimal.js";

function runWorker({ index, iterations, signal }) {
  const config = { precision: 20 + index, rounding: index % 9, toExpNeg: -30 + index };
  const short = Decimal.clone(config);
  const refShort = Reference.clone(config);
  const wide = Decimal.clone({ ...config, precision: 64 });
  const refWide = Reference.clone({ ...config, precision: 64 });
  const wideStart = "900719925474099390071992547409930." + index + "12345678901234567";
  const cases = Array.from({ length: 256 }, (_, offset) => {
    const raw = String(1000 + index * 300 + offset) + ".1296";
    const added = String(1 + index) + ".0045";
    const batch = Array.from({ length: 128 }, (_, element) => String(index * 512 + offset + element) + ".0137");
    const unary = "0." + (100_001 + index * 37_009 + offset * 997);
    return {
      raw, added, batch, unary, compact: new Reference(raw).plus(added).mul("3").div("7").toString(),
      short: new refShort(raw).plus(added).mul("1.025").div("17").toString(),
      wide: new refWide(wideStart).plus(raw).div("11").toFixed(18),
      sum: Reference.sum(...batch).toString(),
      root: new Reference(unary).sqrt().toString(),
      sine: new Reference("-" + unary).sin().toString(),
    };
  });
  const pending = new short("1").div("7");
  const pendingExpected = new refShort("1").div("7").toString();
  short.set({ precision: 40 + index, toExpNeg: -60 });
  assert.equal(pending.toString(), pendingExpected);
  short.set(config);
  parentPort.postMessage({ ready: index });
  const gate = new Int32Array(signal);
  assert.notEqual(Atomics.wait(gate, 0, 0, 120_000), "timed-out");
  const start = Date.now();
  const trig = new short("0." + (23 + index));
  assert.equal(trig.atan().toString(), new refShort(trig.toString()).atan().toString());
  for (let iteration = 0; iteration < iterations; iteration++) {
    const values = cases[iteration & 255];
    const label = "worker=" + index + " iteration=" + iteration;
    assert.equal(new Decimal(values.raw).plus(values.added).mul("3").div("7").toString(), values.compact, label);
    assert.equal(new short(values.raw).plus(values.added).mul("1.025").div("17").toString(), values.short, label);
    assert.equal(new wide(wideStart).plus(values.raw).div("11").toFixed(18), values.wide, label);
    assert.equal(Decimal.sum(...values.batch).toString(), values.sum, label);
    if ((iteration & 511) === 0) {
      const root = new Decimal(values.unary).sqrt();
      const sine = new Decimal("-" + values.unary).sin();
      assert.equal(root.toString(), values.root, label);
      assert.equal(sine.toString(), values.sine, label);
    }
    let failure;
    try { new short(values.raw).plus(values.added).times("1.025").plus("1\0" + index); }
    catch (error) { failure = error; }
    assert.equal(failure?.constructor, Error, label);
  }
  parentPort.postMessage({ index, iterations, start, end: Date.now() });
}

if (!isMainThread) {
  runWorker(workerData);
} else {
  const count = Number(process.argv[2] ?? 8);
  const iterations = Number(process.argv[3] ?? 100_000);
  assert.ok(Number.isInteger(count) && count >= 4 && count <= 8);
  assert.ok(Number.isSafeInteger(iterations) && iterations > 0);
  const signal = new SharedArrayBuffer(4);
  const gate = new Int32Array(signal);
  const ready = [];
  const results = [];
  const workers = Array.from({ length: count }, (_, index) => {
    const worker = new Worker(new URL(import.meta.url), { workerData: { index, iterations, signal } });
    worker.on("message", (message) => {
      if ("ready" in message) {
        ready.push(message.ready);
        if (ready.length === count) {
          Atomics.store(gate, 0, 1);
          Atomics.notify(gate, 0);
        }
      } else {
        results.push(message);
      }
    });
    return worker;
  });
  try {
    const exits = await Promise.all(workers.map((worker) => once(worker, "exit")));
    assert.deepEqual(exits, Array.from({ length: count }, () => [0]));
    assert.equal(new Set(ready).size, count);
    assert.equal(new Set(results.map(({ index }) => index)).size, count);
    assert.ok(results.every((result) => result.iterations === iterations));
    const overlapMs = Math.min(...results.map(({ end }) => end)) - Math.max(...results.map(({ start }) => start));
    assert.ok(overlapMs > 0, "All worker loads must overlap");
    console.log(JSON.stringify({
      workers: count, iterations: count * iterations,
      checks: count * (5 * iterations + 2 * Math.ceil(iterations / 512) + 1),
      overlapMs, bun: process.versions.bun, node: process.versions.node,
    }));
  } finally {
    await Promise.all(workers.map((worker) => worker.terminate()));
  }
}
