import assert from "node:assert/strict";
import { readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { listDevices, normalizeScene, renderPreview, renderVideo } from "../dist/index.js";
import { decodeFrames, freshDir, makeClip, pixel } from "./helpers.mjs";

const dir = freshDir("foldable");
const W = 360;
const H = 240;
const RED = [200, 30, 30];
const GREEN = [30, 160, 40];
const BLUE = [30, 40, 200];

// The inner clip is red on the left half and green on the right half. The outer clip is blue.
const inner = makeClip(path.join(dir, "inner.mp4"), { width: 284, height: 200, frames: 20, paint: (k, x) => (x < 142 ? RED : GREEN) });
const outer = makeClip(path.join(dir, "outer.mp4"), { width: 134, height: 200, frames: 20, paint: () => BLUE });

const pose = { devicePosition: [0, 0, 0], deviceRotationDeg: [0, 0, 0], cameraPosition: [0, 0, 0.3], cameraTarget: [0, 0, 0] };
const scene = (device, shot = {}) => ({
  schemaVersion: "2.0",
  resolution: { width: W, height: H },
  fps: 10,
  glassReflectionIntensity: 0,
  shadow: { mode: "none" },
  background: { type: "solid", rgb: [255, 255, 255] },
  shots: [{
    id: "fold", durationSec: 1,
    devices: [{
      id: "duo", deviceId: "iphone-duo",
      motion: { preset: "keyframes", floatAmplitude: 0, keyframes: [{ timeSec: 0, ...pose }, { timeSec: 1, ...pose }] },
      screenSegment: { path: inner, fit: "cover" },
      ...device,
    }],
    ...shot,
  }],
});
const near = (actual, wanted, where) => assert.ok(actual.every((v, i) => Math.abs(v - wanted[i]) < 25), `${where}: ${actual} is not ${wanted}`);

test("a phone opens in a video, and each display plays its own clip", async () => {
  const file = path.join(dir, "open.mp4");
  await renderVideo({
    scene: scene({ coverScreenSegment: { path: outer, fit: "cover" }, foldKeyframes: [{ timeSec: 0.1, value: 1 }, { timeSec: 0.8, value: 0, easing: "linear" }] }),
    outputPath: file,
    cacheDir: path.join(dir, "cache"),
  });
  const frames = decodeFrames(file, W, H);
  near(pixel(frames[0], W, W / 2, H / 2), BLUE, "shut");
  near(pixel(frames[9], W, W / 2 - 70, H / 2), RED, "open, left");
  near(pixel(frames[9], W, W / 2 + 70, H / 2), GREEN, "open, right");
  const isDark = ([r, g, b]) => r + g + b < 90;
  const bend = Array.from({ length: 61 }, (_, i) => pixel(frames[9], W, W / 2 - 30 + i, H / 2));
  assert.equal(bend.filter(isDark).length, 0, "no dark line in the middle of the open display");
});

test("the outer display shows the inner recording when it has none of its own", async () => {
  const outputPath = path.join(dir, "shut.png");
  await renderPreview({ scene: scene({ foldKeyframes: [{ timeSec: 0, value: 1 }] }), outputPath, frameIndex: 0, transparent: false });
  const [frame] = decodeFrames(outputPath, W, H);
  near(pixel(frame, W, W / 2 - 30, H / 2), RED, "left of the middle");
  near(pixel(frame, W, W / 2 + 30, H / 2), GREEN, "right of the middle");
});

test("fold settings on the shot reach its device, and other phones refuse them", async () => {
  const { devices, ...shot } = scene({}).shots[0];
  const timeline = normalizeScene({ ...scene({}), deviceId: "iphone-duo", shots: [{ ...shot, foldKeyframes: [{ timeSec: 1, value: 0 }, { timeSec: 0, value: 1 }] }] });
  assert.deepEqual(timeline.shots[0].devices[0].foldKeyframes.map((k) => k.value), [1, 0]);
  await assert.rejects(
    renderPreview({ scene: scene({ deviceId: "iphone-18-pro-max", foldKeyframes: [{ timeSec: 0, value: 1 }] }), outputPath: path.join(dir, "no.png") }),
    /does not fold/,
  );
});

test("the hinge parts in the metadata are in the model", async () => {
  for (const { deviceId, fold } of (await listDevices()).filter((device) => device.fold)) {
    const glb = readFileSync(new URL(`../assets/models/${deviceId}.glb`, import.meta.url));
    const gltf = JSON.parse(glb.subarray(20, 20 + glb.readUInt32LE(12)));
    const names = new Set(gltf.nodes.map((node) => node.name));
    for (const name of [fold.screenNode, ...fold.panelNodes, fold.hingeNode, fold.coverNode]) assert.ok(names.has(name), `${deviceId}: ${name}`);
  }
  rmSync(path.join(dir, "cache"), { recursive: true, force: true });
});
