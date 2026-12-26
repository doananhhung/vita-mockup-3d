import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { test } from "node:test";
import { computeDeviceStep1CacheKey, normalizeScene } from "../dist/index.js";
import { buildDevicePass1SetupJson, foldRigJson } from "../dist/render/renderer.js";

const { MockupSession } = createRequire(import.meta.url)("../pkg/vita_mockup_wasm.js");
const asset = (p) => readFileSync(new URL("../assets/" + p, import.meta.url));
const runtime = { msaaSamples: 1, tileSize: 32 };
const ids = ["iphone-18-pro-max", "galaxy-s26-ultra", "iphone-duo"];
function sample(deviceId, effects = {}, lighting = {}) {
  const timeline = normalizeScene({
    schemaVersion: "2.0", resolution: { width: 224, height: 256 },
    deviceId, lighting: { effects }, shots: [{ id: "demo", durationSec: 1, lighting }],
  });
  const shot = timeline.shots[0], device = shot.devices[0];
  const setup = JSON.parse(buildDevicePass1SetupJson(timeline, device, runtime));
  const key = computeDeviceStep1CacheKey({ timeline, device, shot, runtime, modelBytesHash: "model", hdrBytesHash: "hdr", deviceHeightMeters: 0.16 });
  return { key, setup, device };
}

test("studio M defaults, overrides, validation and cache identity", () => {
  const base = sample(ids[0]);
  assert.equal(base.device.lighting.envPreset, "studio_m");
  for (const key of ["finish", "glass", "lens", "softShadow"]) {
    assert.equal(base.setup[key], true);
    assert.notEqual(base.key, sample(ids[0], { [key]: false }).key);
  }
  const { setup, device } = sample(ids[0], { lens: false, glass: false }, { preset: "studio_dark", effects: { glass: true } });
  assert.equal(device.lighting.envPreset, "studio");
  assert.equal(setup.lens, false);
  assert.equal(setup.glass, true);
  assert.throws(() => sample(ids[0], { glass: "false" }));
  assert.throws(() => sample(ids[0], { glsas: false }));
});

for (const id of ids) test("independent studio controls, no stale scene state: " + id, () => {
  const meta = JSON.parse(asset("models/" + id + ".meta.json"));
  const session = new MockupSession(asset("models/" + id + ".glb"), asset("env/studio_m.hdr"), foldRigJson(meta));
  const { setup } = sample(id);
  assert.equal(setup.deviceId, id);
  const frame = (yaw, change = {}, fold = 0) => {
    const pose = { devicePosition: [0,0,0], deviceRotationDeg: [3,yaw,-4], deviceScale: 1,
      cameraPosition: [0,0.03,0.4], cameraTarget: [0,0,0], cameraFovDeg: 34, fold };
    const handle = session.render_pass1_frame(JSON.stringify({ ...setup, ...change }), JSON.stringify(pose));
    try {
      return { body: handle.body_rgba(), mask: handle.screen_alpha(), glass: handle.glass_spec(), meta: JSON.parse(handle.meta_json) };
    } finally { handle.free(); }
  };
  try {
    const rear = frame(180);
    assert.ok(!Buffer.from(rear.body).equals(frame(180, { finish: false }).body), "housing");
    assert.ok(!Buffer.from(rear.body).equals(frame(180, { lens: false }).body), "optics");
    const front = frame(-21), plain = frame(-21, { glass: false });
    assert.deepEqual(front.mask, plain.mask);
    assert.deepEqual(front.body, plain.body);
    assert.ok(front.mask.some(Boolean));
    assert.ok(!Buffer.from(front.glass).equals(plain.glass), "glass");
    assert.notDeepEqual(front, frame(-21, { softShadow: false }));
    assert.deepEqual(frame(-21, { shadowMode: "none" }), frame(-21, { shadowMode: "none", softShadow: false }));
    assert.deepEqual(frame(-21), front);
    if (meta.fold) {
      for (const fold of [0.5, 1]) {
        const folded = frame(-10, {}, fold);
        assert.ok(folded.mask.some(Boolean));
        assert.deepEqual(folded.mask, frame(-10, { glass: false }, fold).mask);
      }
    }
  } finally { session.free(); }
});
