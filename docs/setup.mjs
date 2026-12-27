/** Run with Node from a trusted handoff. Never install into the sandbox parent. */
import { createHash } from "node:crypto";
import { readFileSync, realpathSync, mkdtempSync, writeFileSync, lstatSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";

const root = realpathSync(dirname(fileURLToPath(import.meta.url)));
const manifest = JSON.parse(readFileSync(join(root, "manifest.json"), "utf8"));
for (const [name, digest] of Object.entries(manifest.sha256)) {
  if (!/^(scene\.json|renderer\.tgz|assets\/[a-f0-9]{64}\.[a-z0-9]+)$/i.test(name)) throw Error("Unexpected file: " + name);
  const file = join(root, name);
  if (!lstatSync(file).isFile() || realpathSync(file) !== file ||
      createHash("sha256").update(readFileSync(file)).digest("hex") !== digest) throw Error("File mismatch: " + name);
}
if (!manifest.sha256["renderer.tgz"]) throw Error("Missing tarball digest");
const cwd = mkdtempSync(join(root, ".runtime-"));
writeFileSync(join(cwd, "package.json"), JSON.stringify({ name: "device-render-job", private: true }), {flag:"wx"});
const npm = (args) => {
  const cmd = ["--prefix", cwd, "--workspaces=false", ...args];
  console.log("npm", ...cmd);
  const options = { cwd, encoding: "utf8", stdio: ["ignore","pipe","inherit"] };
  if (process.platform === "win32") {
    const cli = process.env.npm_execpath || join(dirname(process.execPath), "node_modules/npm/bin/npm-cli.js");
    return execFileSync(process.execPath, [cli, ...cmd], options);
  }
  return execFileSync("npm", cmd, options);
};
if (realpathSync(npm(["prefix"]).trim()) !== cwd) throw Error("Unexpected npm prefix");
console.log(npm(["install", "--ignore-scripts", "--no-audit", "--no-fund", "../renderer.tgz", "@napi-rs/canvas@1.0.13"]));
const pkg = resolve(cwd,"node_modules/vita-mockup-3d");
const installed = JSON.parse(readFileSync(join(pkg,"package.json"),"utf8"));
if (installed.name !== "vita-mockup-3d" || installed.version !== manifest.build.version) throw Error("Unexpected package");
console.log("Run from project folder. CLI:", join(pkg,"dist/cli.js"));
