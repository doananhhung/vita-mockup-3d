// wasm-bindgen's `nodejs` target emits CommonJS, but the root package.json says `"type": "module"`.
// This manifest makes Node load `pkg/*.js` as CommonJS. Run after every wasm-bindgen step.
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

writeFileSync(
  fileURLToPath(new URL("../pkg/package.json", import.meta.url)),
  `${JSON.stringify({ type: "commonjs" })}\n`,
);
