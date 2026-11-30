import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const revision = "1a6e845004b29a3b7dcef78fe92b8d786634f4e2";
const directory = mkdtempSync(join(tmpdir(), "rs-decimal-upstream-"));

function run(command, args) {
  const result = spawnSync(command, args, { cwd: directory, encoding: "utf8" });
  process.stdout.write(result.stdout ?? "");
  process.stderr.write(result.stderr ?? "");
  if (result.error) throw result.error;
  assert.equal(result.status, 0, `${command} ${args.join(" ")} failed`);
  return result.stdout;
}

try {
  run("git", ["init", "--quiet"]);
  run("git", ["fetch", "--quiet", "--depth=1", "https://github.com/MikeMcl/decimal.js.git", revision]);
  run("git", ["checkout", "--quiet", "--detach", revision]);

  const report = run(process.execPath, ["test/test.js"]);
  const counts = /^ In total, (\d+) of ([1-9]\d*) tests passed in /m.exec(report);
  assert.ok(counts, "The upstream runner did not report a completed suite");
  assert.equal(counts[1], counts[2], "The upstream suite reported failed assertions");

  run(process.execPath, ["--eval", `
    require('./test/setup');
    globalThis.total = 0;
    const assertEqual = T.assertEqual;
    T.assertEqual = (expected, actual) => {
      total++;
      assertEqual(expected, actual);
    };
    require('./test/modules/powSqrt');
    require('node:assert/strict').deepEqual(T.result.slice(0, 2), [10000, 10000]);
  `]);
} finally {
  rmSync(directory, { recursive: true, force: true });
}
