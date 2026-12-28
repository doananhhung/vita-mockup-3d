// Runs before `npm pack`: refuses a package without its code, which npm would build without a word.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const at = (file) => path.join(root, file);
const files = (folder, ending) => (existsSync(at(folder)) ? readdirSync(at(folder), { recursive: true }).map((name) => String(name).replaceAll("\\", "/")).filter((name) => name.endsWith(ending)) : []);

const problems = ["dist/index.js", "dist/index.d.ts", "dist/cli.js", "pkg/package.json", "pkg/vita_mockup_wasm.js", "pkg/vita_mockup_wasm_bg.wasm"].filter((file) => !existsSync(at(file)) || statSync(at(file)).size === 0).map((file) => `${file} is missing or empty`);
const built = new Set(files("dist", ".js").map((name) => name.replace(/\.js$/, "")));
const sources = files("src", ".ts").filter((name) => !name.endsWith(".d.ts")).map((name) => name.replace(/\.ts$/, ""));
const unbuilt = sources.filter((name) => !built.has(name));
if (built.size > 0) for (const name of unbuilt) problems.push(`src/${name}.ts has not been built`);
// Left over from a file that is gone.
for (const name of built) if (!sources.includes(name)) problems.push(`dist/${name}.js has no source`);
for (const file of files("src/showcase", ".mjs")) {
  if (!existsSync(at("dist/showcase/" + file))) problems.push("Missing showcase module " + file);
}
const { version } = JSON.parse(readFileSync(at("package.json"), "utf8"));
if (JSON.parse(readFileSync(at("package-lock.json"), "utf8")).version !== version) problems.push("package-lock.json has another version than package.json");
if (problems.length > 0) {
  console.error(`This package is not complete. Run "npm run build" first.\n- ${problems.join("\n- ")}`);
  process.exit(1);
}
