// The built Wasm glue must load under the root `"type": "module"` package.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";

const require = createRequire(import.meta.url);

test("pkg/ loads as CommonJS and exposes the renderer bindings", () => {
  assert.equal(require("../pkg/package.json").type, "commonjs");
  const bindings = require("../pkg/vita_mockup_wasm.js");
  assert.equal(typeof bindings.MockupSession, "function");
  assert.equal(typeof bindings.composite_pass2_frame, "function");
});
