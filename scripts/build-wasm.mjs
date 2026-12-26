// Builds the Wasm module. The folders of this computer are replaced in the file, so that the same source and
// tools give the same bytes everywhere, and no package tells where it was built.
import { execFileSync } from "node:child_process";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const run = (command, args, options = {}) => execFileSync(command, args, { cwd: root, stdio: "inherit", ...options });
const cargoHome = path.resolve(process.env.CARGO_HOME ?? path.join(homedir(), ".cargo"));
const rustupHome = path.resolve(process.env.RUSTUP_HOME ?? path.join(homedir(), ".rustup"));
// This variable replaces the flags of .cargo/config.toml, so SIMD is named again.
const flags = ["-Ctarget-feature=+simd128", ...[[cargoHome, "/cargo"], [rustupHome, "/rustup"], [root, "/src"]].map(([from, to]) => `--remap-path-prefix=${from}=${to}`)];
run("cargo", ["build", "--release", "--locked", "--target", "wasm32-unknown-unknown", "-p", "vita_mockup_wasm"], { env: { ...process.env, CARGO_ENCODED_RUSTFLAGS: flags.join("\x1f") } });
const target = path.resolve(root, process.env.CARGO_TARGET_DIR ?? "target");
run("wasm-bindgen", ["--target", "nodejs", "--out-dir", "pkg", path.join(target, "wasm32-unknown-unknown", "release", "vita_mockup_wasm.wasm")]);
run(process.execPath, ["scripts/write-pkg-manifest.mjs"]);
