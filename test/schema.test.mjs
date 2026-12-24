// Unknown keys and CLI options are errors that name the mistake and the closest valid spelling.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { SceneValidationError, sceneConfigSchema, validateScene } from "../dist/index.js";
import { freshDir } from "./helpers.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const base = () => ({ durationSec: 1, motion: { archetype: "keyframes" } });
const keyframes = (extra) => ({ durationSec: 1, motion: { keyframes: [{ timeSec: 0 }, { timeSec: 1, ...extra }] } });

const typos = [
  ["scene", "durationSecs", "durationSec", { ...base(), durationSecs: 2 }],
  ["scene", "screenclip", "screenClip", { ...base(), screenclip: { path: "a.mp4" } }],
  ["resolution", "widht", "width", { ...base(), resolution: { width: 100, height: 100, widht: 1 } }],
  ["motion", "keyframe", "keyframes", { durationSec: 1, motion: { keyframe: [] } }],
  ["motion.keyframes[1]", "cameraFov", "cameraFovDeg", keyframes({ cameraFov: 50 })],
  ["lighting", "exposur", "exposure", { ...base(), lighting: { exposur: 2 } }],
  ["shadow", "opactiy", "opacity", { ...base(), shadow: { opactiy: 0 } }],
  ["background", "rgbs", "rgb", { ...base(), background: { type: "solid", rgb: [0, 0, 0], rgbs: 1 } }],
  ["screenClip", "keepaudio", "keepAudio", { ...base(), screenClip: { path: "a.mp4", keepaudio: false } }],
];

for (const [where, wrong, right, scene] of typos) {
  test(`rejects "${wrong}" in ${where} and suggests "${right}"`, () => {
    const expected = `${where}: Unknown key "${wrong}". Did you mean "${right}"?`;
    assert.throws(() => validateScene(scene), (err) => err instanceof SceneValidationError && err.message.includes(expected));
    assert.equal(sceneConfigSchema.safeParse(scene).success, false);
  });
}

test("a key with no close match lists the valid keys", () => {
  assert.throws(() => validateScene({ ...base(), shadow: { banana: 1 } }), /shadow: Unknown key "banana"\. Valid keys: mode, opacity, offsetY\./);
});

test("range errors say what was given", () => {
  assert.throws(() => validateScene({ ...base(), fps: 90 }), /fps: .*60 \(got 90\)/);
});

test("the documented example scenes are still valid", () => {
  let checked = 0;
  for (const doc of ["README.md", "AGENT_GUIDE.md"]) {
    for (const [, json] of readFileSync(path.join(root, doc), "utf8").matchAll(/```json\r?\n([\s\S]*?)```/g)) {
      if (!json.includes('"motion"')) continue;
      validateScene(JSON.parse(json));
      checked++;
    }
  }
  assert.ok(checked >= 1);
});

const cli = (...args) => {
  try {
    return { code: 0, out: execFileSync(process.execPath, [path.join(root, "dist/cli.js"), ...args], { encoding: "utf8", stdio: "pipe" }) };
  } catch (err) {
    return { code: err.status, out: err.stderr };
  }
};

test("CLI validate fails on an unknown key, naming it", () => {
  const file = path.join(freshDir("schema"), "scene.json");
  writeFileSync(file, JSON.stringify({ ...base(), screenClip: { path: "a.mp4", keepaudio: false } }));
  const { code, out } = cli("validate", file);
  assert.equal(code, 1);
  assert.match(out, /screenClip: Unknown key "keepaudio"\. Did you mean "keepAudio"\?/);
});

test("CLI rejects unknown, incomplete and non-numeric options", () => {
  const cases = [
    [["render", "--scene", "s.json", "--ouput", "o.mp4"], /Unknown option "--ouput"\. Did you mean "--out"\?/],
    [["render", "--scene"], /--scene needs a value/],
    [["preview", "--scene", "s.json", "--out", "o.png", "--progress", "half"], /--progress must be a number, got "half"/],
    [["devices", "extra"], /Unexpected argument "extra"/],
  ];
  for (const [args, message] of cases) {
    const { code, out } = cli(...args);
    assert.equal(code, 1, args.join(" "));
    assert.match(out, message);
  }
});

test("a key written at the wrong level is told where it belongs", () => {
  assert.throws(() => validateScene({ ...base(), fit: "cover" }), /Unknown key "fit" here\. It belongs at screenClip\.fit\./);
  assert.throws(() => validateScene({ ...base(), motion: { archetype: "keyframes", deviceScale: 2 } }), /motion: Unknown key "deviceScale" here\. It belongs at motion\.keyframes\[\]\.deviceScale\./);
});

test("a short unknown key is not turned into an unrelated one", () => {
  assert.throws(() => validateScene({ ...base(), foo: 1 }), /Unknown key "foo"\. Valid keys:/);
});

test("CLI: help for a command, a bare --transparent, and no repeated options", () => {
  for (const flag of ["--help", "-h"]) {
    const { code, out } = cli("render", flag);
    assert.equal(code, 0);
    assert.match(out, /Usage: vita-mockup-3d render --scene/);
  }
  // Accepted forms get as far as reading the scene file.
  for (const extra of [["--transparent"], ["--transparent", "--overwrite"], ["--transparent", "TRUE"]]) {
    assert.match(cli("preview", "--scene", "none.json", "--out", "o.png", ...extra).out, /none\.json/, extra.join(" "));
  }
  assert.match(cli("render", "--out", "a.mp4", "--out", "b.mp4").out, /--out is given twice/);
});
