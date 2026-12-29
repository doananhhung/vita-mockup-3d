// Unknown keys and CLI options are errors that name the mistake and the closest valid spelling.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { getCompactSchemaReference, normalizeScene, SceneValidationError, sceneConfigSchema, sceneConfigV2Schema, validateScene, validateSceneAny } from "../dist/index.js";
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
      // The first page leaves decisions open as "<...>"; its test fills them in.
      if (!json.includes('"motion"') || json.includes('"<')) continue;
      validateSceneAny(JSON.parse(json));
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

test("the compact schema reference names only fields, values and ranges the schema accepts", () => {
  const keys = new Set();
  const values = new Set();
  const ranges = new Set();
  const walk = (schema, key) => {
    const { def } = schema;
    if (def.type === "object") {
      for (const [name, child] of Object.entries(schema.shape)) {
        keys.add(name);
        walk(child, name);
      }
    } else if (def.type === "enum") {
      for (const value of schema.options) values.add(value);
    } else if (def.type === "union") {
      for (const option of def.options) walk(option, key);
    } else if (def.type === "literal") {
      for (const value of def.values) values.add(value);
    } else if (def.type === "number") ranges.add(`${key} ${schema.minValue}..${schema.maxValue}`);
    else {
      const inner = def.innerType ?? def.element;
      if (inner) walk(inner, key);
    }
  };
  walk(sceneConfigV2Schema);
  const reference = getCompactSchemaReference("all");

  const quoted = [...reference.matchAll(/"([^"]*)"/g)].map((match) => match[1]);
  assert.deepEqual(quoted.filter((value) => !values.has(value) && value !== "iphone-18-pro-max"), []);
  for (const value of values) assert.ok(quoted.includes(value), `the reference lacks "${value}"`);

  // Outside quotes, comments in parentheses and headings, a lower-case word is a field name.
  const prose = new Set(("command lists all string the devices max override with per shot for shots without their own or bpm total " +
    "number boolean graphic has no phone preferred over as shares of screen computes readable close up times in seconds " +
    "recording and its pixels needs at root sizes scale short side timing default whole placement inline accent " +
    "highlight style animation every clip is heard a x y w h s ring card frame look words").split(" "));
  const bare = reference.replace(/^##.*$/gm, "").replace(/"[^"]*"|\([^()]*\)|`[^`]*`|\*[^*]*\*/g, " ");
  const words = bare.match(/\b[a-z][A-Za-z0-9]*\b/g);
  assert.deepEqual([...new Set(words.filter((word) => !keys.has(word) && !prose.has(word)))], []);
  for (const key of keys) assert.match(reference, new RegExp(`\\b${key}\\b`), `the reference lacks ${key}`);

  for (const [, key, min, max] of reference.matchAll(/(\w+)\??: (-?[\d.]+)\.\.(-?[\d.]+)/g)) {
    assert.ok(ranges.has(`${key} ${Number(min)}..${Number(max)}`), `${key} is not ${min}..${max}`);
  }
});

test("an oversized list is refused at once, with one short error", () => {
  const junk = Array(200_000).fill(0);
  const shot = { id: "a", durationSec: 1 };
  const scenes = {
    shots: { schemaVersion: "2.0", shots: junk },
    "shots[0].motion.keyframes": { schemaVersion: "2.0", shots: [{ ...shot, motion: { preset: "rise_in", keyframes: junk } }] },
    "shots[0].devices[0].motion.keyframes": { schemaVersion: "2.0", shots: [{ ...shot, devices: [{ id: "d", motion: { preset: "rise_in", keyframes: junk } }] }] },
    "motion.keyframes": { ...base(), motion: { keyframes: junk } },
  };
  for (const [where, scene] of Object.entries(scenes)) {
    assert.throws(() => validateSceneAny(scene), (err) => err instanceof Error && err.issues.length === 1 && err.message.includes(`${where}: `), where);
  }
});

test("a missing field is called required", () => {
  assert.throws(() => validateSceneAny({ schemaVersion: "2.0", shots: [{ id: "a" }] }), /shots\[0\]\.durationSec: Required$/);
});

test("a phone in devices takes what it does not set from its shot", () => {
  const viewport = { centerX: 0.5, centerY: 0.6, heightRatio: 0.6 };
  const focusRect = [0.1, 0.2, 0.5, 0.2];
  const shot = { id: "a", durationSec: 1, framing: "top_heavy", viewport, focusRect, motion: { preset: "diagonal_macro_glide" } };
  const phones = (...devices) => normalizeScene({ schemaVersion: "2.0", shots: [{ ...shot, devices }] }).shots[0].devices;

  const alone = normalizeScene({ schemaVersion: "2.0", shots: [shot] }).shots[0].devices[0];
  assert.deepEqual(phones({ id: "primary" })[0], alone);

  const [own] = phones({ id: "d", framing: "bottom_peek", motion: { preset: "orbit_showcase" } });
  assert.deepEqual([own.framing, own.viewport, own.motionPreset], ["bottom_peek", undefined, "orbit_showcase"]);

  // Two phones in the same place would stand inside each other, so only the motion is shared.
  for (const phone of phones({ id: "d" }, { id: "e" })) {
    assert.deepEqual([phone.framing, phone.viewport, phone.focusRect, phone.motionPreset], ["center", undefined, undefined, "diagonal_macro_glide"]);
  }
});

test("capitals with stacked marks get the most room between lines", () => {
  const lineHeight = (text, extra) =>
    normalizeScene({ schemaVersion: "2.0", shots: [{ id: "a", kind: "graphic", durationSec: 2 }], overlays: [{ id: "o", kind: "headline", text, ...extra }] }).overlays[0].lineHeight;
  for (const text of ["THẾ NÀO", "THẾ NÀO".normalize("NFD"), "BUỔI SÁNG", "CẬP NHẬT\nNGẮN GỌN ẮT"]) assert.equal(lineHeight(text), 1.28, text);
  assert.equal(lineHeight("thế nào", { uppercase: true }), 1.28);
  // A dot below or a horn takes no room above.
  for (const text of ["ĐẶT LỊCH HỌC", "CHỢ ĐỢI"]) assert.equal(lineHeight(text), 1.22, text);
  assert.ok(lineHeight("Thế nào") < 1.22);
  assert.equal(lineHeight("THẾ NÀO", { lineHeight: 1 }), 1);
});
