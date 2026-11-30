import { copyFile, mkdtemp, rename, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const target = join(root, "target");
const library = {
  darwin: "librs_decimal_napi.dylib",
  linux: "librs_decimal_napi.so",
  win32: "rs_decimal_napi.dll",
}[process.platform];

if (!library) {
  throw new Error("Unsupported platform: " + process.platform);
}

const cargo = process.env.CARGO ?? Bun.which("cargo") ??
  join(homedir(), ".cargo", "bin", process.platform === "win32" ? "cargo.exe" : "cargo");
const build = Bun.spawnSync(
  [
    cargo, "build", "--locked", "--release", "-p", "rs-decimal-napi",
    "--target", "host-tuple", "--target-dir", target, "--message-format=json-render-diagnostics",
  ],
  { cwd: root, stdout: "pipe", stderr: "inherit" },
);
if (!build.success) {
  process.exit(build.exitCode ?? 1);
}

const messages = build.stdout.toString().split("\n").filter((line) => line.startsWith("{"));
const artifact = messages.map((line) => JSON.parse(line)).find(
  (message) => message.reason === "compiler-artifact" &&
    message.target.name === "rs_decimal_napi" && message.target.kind.includes("cdylib"),
);
const nativeLibrary = artifact?.filenames.find((file) => basename(file) === library);
if (!nativeLibrary) {
  throw new Error("Cargo did not emit " + library);
}

const wasmBuild = Bun.spawnSync(
  [
    cargo, "build", "--locked", "--release", "-p", "rs-decimal-compact",
    "--target", "wasm32-unknown-unknown", "--target-dir", target,
  ],
  { cwd: root, stdout: "inherit", stderr: "inherit" },
);
if (!wasmBuild.success) {
  process.exit(wasmBuild.exitCode ?? 1);
}

const temporary = await mkdtemp(join(target, "addon-"));
try {
  const addon = join(temporary, "rs-decimal.node");
  const wasm = join(temporary, "rs-decimal.wasm");
  await copyFile(nativeLibrary, addon);
  await copyFile(
    join(target, "wasm32-unknown-unknown", "release", "rs_decimal_compact.wasm"),
    wasm,
  );
  await rename(wasm, join(root, "rs-decimal.wasm"));
  await rename(addon, join(root, "rs-decimal.node"));
} finally {
  await rm(temporary, { recursive: true, force: true });
}
