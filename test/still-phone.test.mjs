// A phone that stands still is drawn once and its frames are repeated, and the video is the same as without that.
import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { renderVideo } from "../dist/index.js";
import { ffmpeg, freshDir } from "./helpers.mjs";

const dir = freshDir("still-phone");
const file = (name) => path.join(dir, name);
/** The colour changes at 1 s and at 2 s. */
const clip = file("app.mp4");
ffmpeg(["-f", "lavfi", "-i", "color=c=0xC02020:s=270x584:r=10:d=3", "-vf", "drawbox=color=0x20C020:t=fill:enable='gte(t,0.99)',drawbox=color=0x2020C0:t=fill:enable='gte(t,1.99)'", "-pix_fmt", "yuv420p", clip]);
const framesOf = (video) => {
  const raw = ffmpeg(["-i", video, "-f", "framemd5", "-"]);
  return String(raw).split("\n").filter((line) => line && !line.startsWith("#")).map((line) => line.split(",").at(-1).trim());
};
const still = { preset: "keyframes", floatAmplitude: 0, keyframes: [{ timeSec: 0, deviceRotationDeg: [0, 12, 0] }, { timeSec: 3, deviceRotationDeg: [0, 12, 0] }] };
const scene = (shot) => ({
  schemaVersion: "2.0", deviceId: "iphone-18-pro-max", resolution: { width: 180, height: 320 }, fps: 10, background: { type: "solid", rgb: [30, 40, 60] },
  shots: [{ id: "one", durationSec: 3, motion: still, screenSegment: { path: clip }, ...shot }],
});
let n = 0;
async function render(shot, workerCount) {
  const outputPath = file(`v${++n}.mp4`);
  // Without loss, so that equal frames stay equal.
  const result = await renderVideo({ scene: scene(shot), outputPath, cacheDir: file(`cache${n}`), runtime: { workerCount, videoCrf: 0, step2CacheCrf: 0, enableStep2Cache: false } });
  return { rendered: result.pass1RenderedFrames, frames: framesOf(outputPath) };
}

const cases = {
  "one phone": [{}, 1],
  "a phone over a drifting light": [{ backgroundOrbs: [{ centerX: 0.3, centerY: 0.2, radius: 0.4, colorRgb: [200, 80, 40], opacity: 0.8, driftX: 0.2, driftY: 0.1 }] }, 1],
  "a phone that fades in": [{ devices: [{ id: "a", motion: still, screenSegment: { path: clip }, opacityKeyframes: [{ timeSec: 0, value: 0 }, { timeSec: 1, value: 1 }] }] }, 1],
};
for (const [name, [shot, poses]] of Object.entries(cases)) {
  test(`${name}: drawn once, and every worker count gives the same video`, async () => {
    const { devices, ...rest } = shot;
    const full = devices ? { ...rest, devices, screenSegment: undefined, motion: undefined } : rest;
    const [alone, pooled] = [await render(full, 1), await render(full, 4)];
    assert.deepEqual([alone.rendered, pooled.rendered], [poses, poses]);
    assert.equal(alone.frames.length, 30);
    assert.deepEqual(pooled.frames, alone.frames);
    // The app goes on although the phone does not move.
    assert.equal(new Set([alone.frames[9], alone.frames[19], alone.frames[29]]).size, 3);
    const moves = new Set(alone.frames).size;
    if (name.includes("drifting")) assert.ok(moves > 20, `${moves} different frames`);
    if (name.includes("fades")) assert.ok(moves >= 10 && moves <= 14, `${moves} different frames`);
    if (name === "one phone") assert.equal(moves, 3);
  });
}

test("a phone that stops, moves and comes back is drawn once for each pose", async () => {
  const motion = { preset: "keyframes", floatAmplitude: 0, keyframes: [[0, 0], [1, 0], [1.5, 20], [2, 0], [3, 0]].map(([timeSec, yaw]) => ({ timeSec, deviceRotationDeg: [0, yaw, 0], easing: "linear" })) };
  const { rendered, frames } = await render({ motion }, 2);
  assert.ok(rendered <= 10, String(rendered));
  assert.notEqual(frames[15], frames[5]);
});
