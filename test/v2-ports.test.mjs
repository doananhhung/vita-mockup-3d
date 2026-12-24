// Version 2.0 scenes must treat clips, sound, output files and colour as version 1.0 scenes do.
import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { renderVideo } from "../dist/index.js";
import { decodeFrames, ffprobeJson, freshDir, frontalScene, makeClip, pixel } from "./helpers.mjs";

const dir = freshDir("v2-ports");
const file = (name) => path.join(dir, name);

/** One motionless frontal phone, as a shot motion. */
const frontal = () => ({ preset: "keyframes", floatAmplitude: 0, keyframes: frontalScene().motion.keyframes });

const shot = (id, screenSegment, extra = {}) => ({ id, durationSec: 1, motion: frontal(), screenSegment, ...extra });

const sceneV2 = (shots, extra = {}) => ({
  schemaVersion: "2.0",
  resolution: { width: 360, height: 640 },
  fps: 10,
  shadow: { mode: "none" },
  glassReflectionIntensity: 0,
  background: { type: "solid", rgb: [40, 40, 200] },
  shots,
  ...extra,
});

async function render(name, scene, options = {}) {
  const outputPath = file(`${name}.mp4`);
  const result = await renderVideo({ scene, outputPath, cacheDir: file("cache"), ...options });
  return { result, frames: decodeFrames(outputPath, scene.resolution.width, scene.resolution.height) };
}

/** Width, height and centre of the pure green disc. */
function disc(frame, width = 360) {
  let [minX, minY, maxX, maxY] = [Infinity, Infinity, -1, -1];
  for (let i = 0; i < frame.length; i += 3) {
    if (frame[i] > 60 || frame[i + 1] < 200 || frame[i + 2] > 60) continue;
    const [x, y] = [(i / 3) % width, Math.floor(i / 3 / width)];
    [minX, minY, maxX, maxY] = [Math.min(minX, x), Math.min(minY, y), Math.max(maxX, x), Math.max(maxY, y)];
  }
  assert.ok(maxX >= 0, "no disc in the frame");
  return { width: maxX - minX + 1, height: maxY - minY + 1, x: (minX + maxX) >> 1, y: (minY + maxY) >> 1 };
}

/** Frame `k` of the counter clip has this colour around a green disc. */
const colour = (k) => [(k % 10) * 25, Math.floor(k / 10) * 40 + 80, 250];
const counter = makeClip(file("counter.mp4"), {
  width: 240, height: 240, frames: 40,
  paint: (k, x, y) => (Math.hypot(x - 120, y - 120) < 40 ? [0, 255, 0] : colour(k)),
});

/** The number of the clip frame on the screen, read below the disc. */
function shown(frame) {
  const { x, y, height } = disc(frame);
  const got = pixel(frame, 360, x, y + Math.round(0.75 * height));
  const k = Array.from({ length: 40 }, (_, i) => i).find((i) => colour(i).every((v, c) => Math.abs(v - got[c]) <= 9));
  assert.ok(k !== undefined, `no clip frame has the colour ${got}`);
  return k;
}

test("a clip in a version 2.0 scene keeps its proportions, source times and speed", { timeout: 120000 }, async () => {
  const { frames } = await render(
    "clip",
    sceneV2([
      shot("plain", { path: counter }),
      shot("fast", { path: counter, startSec: 1, playbackRate: 2 }),
    ]),
  );
  assert.equal(frames.length, 20);
  assert.deepEqual(frames.slice(0, 10).map(shown), [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  assert.deepEqual(frames.slice(10).map(shown), [10, 12, 14, 16, 18, 20, 22, 24, 26, 28]);
  const { width, height } = disc(frames[0]);
  assert.ok(Math.abs(width - height) <= 2, `the disc is ${width}x${height} px`);

  // Draft mode renders a version 1.0 scene with this renderer too; its clip options must survive.
  const outputPath = file("draft.mp4");
  await renderVideo({
    scene: frontalScene({ screenClip: { path: counter, sourceStartSec: 2, keepAudio: false } }),
    outputPath,
    cacheDir: file("cache"),
    draft: true,
  });
  const size = ffprobeJson(outputPath).streams[0];
  const first = decodeFrames(outputPath, size.width, size.height)[0];
  const at = disc(first, size.width);
  const got = pixel(first, size.width, at.x, at.y + Math.round(0.75 * at.height));
  assert.ok(colour(20).every((v, c) => Math.abs(v - got[c]) <= 9), `draft shows ${got}, not clip frame 20`);
});
