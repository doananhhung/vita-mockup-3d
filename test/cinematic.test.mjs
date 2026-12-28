// Cards, taps, video backgrounds, motion blur, depth of field, phone walls and the dive into a display.
import assert from "node:assert/strict";
import path from "node:path";
import { before, test } from "node:test";
import { normalizeScene, renderPreview, renderVideo } from "../dist/index.js";
import { createExposure, motionSamples, squareToQuad } from "../dist/render/effects.js";
import { decodeFrames, freshDir, makeClip, pixel } from "./helpers.mjs";

const dir = freshDir("cinematic");
const cacheDir = path.join(dir, "cache");
const W = 180;
const H = 320;
const app = path.join(dir, "app.mp4");
const film = path.join(dir, "film.mp4");
const RED = [220, 30, 30];
const BLUE = [30, 30, 220];

before(() => {
  // Red with a blue block in the middle, like a button.
  makeClip(app, { width: 132, height: 286, frames: 10, paint: (_, x, y) => (x >= 33 && x < 99 && y >= 114 && y < 172 ? BLUE : RED) });
  // Each picture has its own grey.
  makeClip(film, { width: 90, height: 160, frames: 5, paint: (k) => [40 + k * 40, 40 + k * 40, 40 + k * 40] });
});

const segment = (extra = {}) => ({ path: app, fit: "cover", keepAudio: false, ...extra });
const still = { deviceRotationDeg: [0, 0, 0], cameraPosition: [0, 0, 0.36], cameraTarget: [0, 0, 0] };
const phone = (extra = {}) => ({
  id: "a", durationSec: 1, screenSegment: segment(),
  motion: { preset: "keyframes", floatAmplitude: 0, keyframes: [{ timeSec: 0, ...still }, { timeSec: 1, ...still }] },
  ...extra,
});
const scene = (shots, extra = {}) => ({
  schemaVersion: "2.0", purpose: "device", resolution: { width: W, height: H }, fps: 10, shadow: { mode: "none" }, glassReflectionIntensity: 0,
  background: { type: "solid", rgb: [10, 200, 10] }, shots, ...extra,
});
async function frames(name, input) {
  const outputPath = path.join(dir, `${name}.mp4`);
  await renderVideo({ scene: input, outputPath, cacheDir, overwrite: true, runtime: { videoCrf: 1, step2CacheCrf: 1 } });
  return decodeFrames(outputPath, W, H);
}
const near = (actual, expected, tolerance = 14) => actual.every((v, i) => Math.abs(v - expected[i]) <= tolerance);
const card = { rect: [0.25, 0.4, 0.5, 0.2], startSec: 0.2, endSec: 0.9, toX: 0.5, toY: 0.1, widthRatio: 0.5, easeSec: 0.2, bob: 0, shadow: 0 };

test("a card starts on the display, floats at its place and goes back", async () => {
  const shown = await frames("card", scene([phone({ uiCards: [card] })]));
  assert.ok(!near(pixel(shown[0], W, W / 2, 32), BLUE), "not out before its time");
  assert.ok(near(pixel(shown[5], W, W / 2, 32), BLUE), `at its place, got ${pixel(shown[5], W, W / 2, 32)}`);
  assert.ok(near(pixel(shown[5], W, W / 2, H / 2), BLUE), "the display goes on below it");
  assert.ok(!near(pixel(shown[9], W, W / 2, 32), BLUE), "gone again");
});

test("a card looks the same in a still", async () => {
  const outputPath = path.join(dir, "card.png");
  await renderPreview({ scene: scene([phone({ uiCards: [card] })]), outputPath, frameIndex: 5, transparent: false, overwrite: true });
  assert.ok(near(pixel(decodeFrames(outputPath, W, H)[0], W, W / 2, 32), BLUE));
});

test("a card that cannot leave the display says why", async () => {
  await assert.rejects(frames("card-hidden", scene([phone({ uiCards: [card], motion: { preset: "keyframes", floatAmplitude: 0, keyframes: [0, 1].map((timeSec) => ({ timeSec, ...still, deviceRotationDeg: [0, 180, 0] })) } })])), /uiCards\[0\] of shot "a": the display faces away/);
  const cut = scene([phone({ screenSegment: segment({ fit: "cover" }), uiCards: [card] })]);
  delete cut.shots[0].screenSegment;
  await assert.rejects(frames("card-empty", cut), /needs a phone that plays a recording/);
});

test("a tap lies on its spot of the recording", async () => {
  const shown = await frames("tap", scene([phone({ touches: [{ timeSec: 0.5, x: 0.5, y: 0.5, size: 0.12, approachSec: 0.3 }] })]));
  assert.ok(near(pixel(shown[1], W, W / 2, H / 2), BLUE));
  const [r, g, b] = pixel(shown[5], W, W / 2, H / 2);
  assert.ok(r > 200 && g > 200 && b > 200, `white fingertip, got ${[r, g, b]}`);
});

test("a tap in a graphic shot is placed in the frame", async () => {
  const shown = await frames("tap-card", scene([{ id: "g", kind: "graphic", durationSec: 1, touches: [{ timeSec: 0.5, x: 0.25, y: 0.75 }] }]));
  assert.ok(pixel(shown[5], W, W / 4, H * 0.75).every((v) => v > 180));
});

test("a video background plays, repeats or holds", async () => {
  const levels = async (name, extra) => (await frames(name, scene([{ id: "g", kind: "graphic", durationSec: 0.8, background: { type: "video", path: film, ...extra } }]))).map((f) => pixel(f, W, 90, 160)[0]);
  const expect = (actual, wanted) => assert.ok(actual.every((v, i) => Math.abs(v - wanted[i]) < 8), `${actual} is not ${wanted}`);
  expect(await levels("film-loop", {}), [40, 80, 120, 160, 200, 40, 80, 120]);
  expect(await levels("film-hold", { loop: false }), [40, 80, 120, 160, 200, 200, 200, 200]);
  expect(await levels("film-start", { startSec: 0.2 }), [120, 160, 200, 120, 160, 200, 120, 160]);
  await assert.rejects(levels("film-late", { startSec: 9 }), /startSec 9 is after its end/);
});

test("a phone stands in front of a video background", async () => {
  const shown = await frames("film-phone", scene([phone({ background: { type: "video", path: film } })]));
  assert.ok(near(pixel(shown[3], W, W / 2, H / 2), BLUE));
  assert.ok(near(pixel(shown[3], W, 3, 3), [160, 160, 160], 8));
});

test("motion blur smears a fast phone and leaves a still one alone", async () => {
  const moving = (extra) => phone({ ...extra, motion: { preset: "keyframes", floatAmplitude: 0, keyframes: [{ timeSec: 0, ...still, devicePosition: [-0.08, 0, 0], easing: "linear" }, { timeSec: 1, ...still, devicePosition: [0.08, 0, 0], easing: "linear" }] } });
  /** Pixels of the middle row that are neither one thing nor the other. */
  const soft = (frame) => Array.from({ length: W - 1 }, (_, x) => Math.abs(pixel(frame, W, x, 60)[1] - pixel(frame, W, x + 1, 60)[1])).filter((step) => step > 60).length;
  const sharp = await frames("sharp", scene([moving({})]));
  const blurred = await frames("blurred", scene([moving({ motionBlur: { shutterDeg: 360, maxSamples: 15 } })]));
  assert.ok(soft(blurred[5]) < soft(sharp[5]), `${soft(blurred[5])} hard edges, ${soft(sharp[5])} without blur`);
  // The same layers, so that only the shutter differs.
  const rest = await frames("rest", scene([phone({ depthOfField: { blurPx: 0 } })]));
  const restBlurred = await frames("rest-blurred", scene([phone({ motionBlur: {} })]));
  assert.ok(rest[5].equals(restBlurred[5]), "a still phone does not change");
});

test("depth of field softens what is nearer than the focus", async () => {
  const tilted = (extra) => phone({ ...extra, motion: { preset: "keyframes", floatAmplitude: 0, keyframes: [0, 1].map((timeSec) => ({ timeSec, ...still, deviceRotationDeg: [-55, 0, 0], cameraPosition: [0, 0, 0.25] })) } });
  const contrast = (frame, from, to) => {
    let most = 0;
    for (let y = from; y < to; y++) for (let x = 1; x < W; x++) most = Math.max(most, Math.abs(pixel(frame, W, x, y)[1] - pixel(frame, W, x - 1, y)[1]));
    return most;
  };
  const sharp = await frames("dof-off", scene([tilted({})]));
  const soft = await frames("dof-on", scene([tilted({ depthOfField: { focusY: 0.5, blurPx: 40, range: 0.15 } })]));
  const rows = [...Array(H).keys()].filter((y) => contrast(sharp[5], y, y + 1) > 60);
  const bottom = rows.at(-1);
  // The camera looks at the middle of the phone.
  const middle = H / 2;
  assert.ok(contrast(soft[5], middle - 2, middle + 2) > 0.7 * contrast(sharp[5], middle - 2, middle + 2), "the focus stays sharp");
  assert.ok(contrast(soft[5], bottom - 14, bottom - 6) < 0.7 * contrast(sharp[5], bottom - 14, bottom - 6), "the near end is soft");
});

test("the end of dive_in is the recording as a full picture", async () => {
  const shown = await frames("dive", scene([
    phone({ motion: { preset: "dive_in" } }),
    { id: "full", kind: "graphic", durationSec: 0.3, background: { type: "video", path: app } },
  ]));
  const [last, first] = [shown[9], shown[10]];
  let differ = 0;
  // The camera opening of the phone is in the top part.
  for (let y = 60; y < H; y++) for (let x = 0; x < W; x++) if (!near(pixel(last, W, x, y), pixel(first, W, x, y), 40)) differ += 1;
  assert.ok(differ / (W * (H - 60)) < 0.03, `${differ} pixels jump`);
});

test("a grid is a wall of phones that the camera flies into", async () => {
  const grid = { columns: 3, rows: 2, clips: [segment(), segment({ startSec: 0.3 })] };
  const { devices } = normalizeScene(scene([{ id: "wall", durationSec: 1, grid }])).shots[0];
  assert.deepEqual(devices.map((d) => d.id), ["r0c0", "r0c1", "r0c2", "r1c0", "r1c1", "r1c2"]);
  assert.deepEqual(devices.map((d) => d.screenSegment.startSec), [0, 0.3, 0, 0.3, 0, 0.3]);
  const cameras = new Set(devices.map((d) => JSON.stringify(d.motion.keyframes.map((k) => [k.cameraPosition, k.cameraTarget]))));
  assert.equal(cameras.size, 1, "one camera for all");
  const shown = await frames("wall", scene([{ id: "wall", durationSec: 0.4, grid, motionBlur: { maxSamples: 3 } }]));
  assert.equal(shown.length, 4);
});

test("new transitions keep the length and change the picture", async () => {
  for (const type of ["whip", "flash", "circle_open"]) {
    const shown = await frames(`cut-${type}`, scene([
      { id: "a", kind: "graphic", durationSec: 1, background: { type: "solid", rgb: [200, 0, 0] } },
      { id: "b", kind: "graphic", durationSec: 1, background: { type: "solid", rgb: [0, 0, 200] }, transitionIn: { type, durationSec: 0.4 } },
    ]));
    assert.equal(shown.length, 16, type);
    assert.ok(near(pixel(shown[2], W, 90, 160), [200, 0, 0]) && near(pixel(shown[14], W, 90, 160), [0, 0, 200]), type);
  }
});

test("mistakes are refused with their place", () => {
  const refuse = (shot, pattern) => assert.throws(() => normalizeScene(scene([shot])), pattern);
  refuse({ id: "g", kind: "graphic", durationSec: 1, uiCards: [card] }, /uiCards needs a phone/);
  refuse(phone({ uiCards: [{ ...card, rect: [0.8, 0, 0.5, 0.1] }] }), /rect must lie inside the recording/);
  refuse(phone({ touches: [{ timeSec: 3, x: 0, y: 0 }] }), /after the end of shot "a"/);
  refuse(phone({ touches: [{ timeSec: 0, x: 0, y: 0, deviceId: "b" }] }), /has no device "b"; it has primary/);
  refuse({ id: "w", durationSec: 1, grid: { columns: 5, rows: 3, clips: [segment()] } }, /up to 12 phones/);
  refuse({ id: "w", durationSec: 1, viewport: {}, grid: { columns: 2, rows: 1, clips: [segment()] } }, /cannot be combined with viewport/);
  refuse({ id: "w", durationSec: 1, touches: [{ timeSec: 0, x: 0, y: 0 }], grid: { columns: 2, rows: 1, clips: [segment()] } }, /Say which phone it belongs to: r0c0, r0c1/);
});

test("the parts of the maths", () => {
  const m = squareToQuad([[10, 10], [50, 20], [45, 70], [5, 60]]);
  const at = (x, y) => [0, 3].map((row) => (m[row] * x + m[row + 1] * y + m[row + 2]) / (m[6] * x + m[7] * y + m[8]));
  assert.ok(at(1, 1).every((v, i) => Math.abs(v - [45, 70][i]) < 1e-9));
  const options = { shutterDeg: 180, maxSamples: 9 };
  assert.equal(motionSamples([[0, 0]], [[1, 0]], options), 1);
  assert.equal(motionSamples([[0, 0]], [[500, 0]], options), 9);
  assert.equal(motionSamples([[0, 0]], [[12, 0]], options) % 2, 1);
  const exposure = createExposure(2, 1);
  exposure.add(Uint8Array.from([200, 0, 0, 255, 0, 0, 0, 0]), { x: 0, y: 0, w: 1, h: 1 });
  exposure.add(Uint8Array.from([0, 0, 0, 0, 200, 0, 0, 255]), { x: 1, y: 0, w: 1, h: 1 });
  assert.deepEqual([...exposure.finish().rgba], [200, 0, 0, 128, 200, 0, 0, 128]);
});
