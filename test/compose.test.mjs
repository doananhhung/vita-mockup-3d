// The stateful compositor uploads only changed rows and repeats finished frames. Its video must show
// what a preview, which composites each frame from scratch, shows.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { Pass1Cache, renderPreview, renderVideo } from "../dist/index.js";
import { decodeFrames, ffmpeg, freshDir, renderInChild } from "./helpers.mjs";

const dir = freshDir("compose");
const file = (name) => path.join(dir, name);
const [WIDTH, HEIGHT, FRAMES] = [360, 640, 12];

/** Bands that appear at frames 4 and 5, while the phone faces away, and one row at frame 9. */
function bandClip() {
  const [width, height] = [360, 782];
  const raw = Buffer.alloc(width * height * 3 * FRAMES, 48);
  for (let k = 0; k < FRAMES; k++) {
    const band = (from, to, level) => raw.fill(level, (k * height + from) * width * 3, (k * height + to) * width * 3);
    if (k >= 4) band(100, 220, 220);
    if (k >= 5) band(500, 600, 160);
    if (k >= 9) band(300, 301, 250);
  }
  ffmpeg(["-f", "rawvideo", "-pix_fmt", "rgb24", "-s", `${width}x${height}`, "-r", String(FRAMES), "-i", "pipe:0",
    "-c:v", "ffv1", file("bands.mkv")], raw);
  return file("bands.mkv");
}

/** The largest mean difference of any 8x8 block, so a small stale area is not averaged away. */
function worstBlock(a, b) {
  let worst = 0;
  for (let y = 0; y < HEIGHT; y += 8) {
    for (let x = 0; x < WIDTH; x += 8) {
      let sum = 0;
      for (let row = y; row < y + 8; row++) {
        const from = (row * WIDTH + x) * 3;
        for (let o = from; o < from + 24; o++) sum += Math.abs(a[o] - b[o]);
      }
      worst = Math.max(worst, sum / 192);
    }
  }
  return worst;
}

test("turning away and back shows what changed meanwhile, on a phone that moves and rests", { timeout: 120000 }, async () => {
  const yaw = [0, 0, 0, 180, 180, 180, 180, 0, 0, 0, 0, 0];
  const scene = {
    deviceId: "iphone-15-pro-max",
    fps: FRAMES,
    durationSec: 1,
    resolution: { width: WIDTH, height: HEIGHT },
    screenClip: { path: bandClip() },
    motion: {
      archetype: "keyframes",
      floatAmplitude: 0,
      keyframes: yaw.map((y, i) => ({ timeSec: i / FRAMES, deviceRotationDeg: [0, y, 0] })),
    },
  };
  const result = await renderVideo({
    scene,
    outputPath: file("away.mp4"),
    cacheDir: file("cache"),
    runtime: { workerCount: 1, videoCrf: 1 },
  });
  // The hidden frames must really be hidden, or this would test nothing.
  assert.ok(result.pass2ReusedFrames > 0, "no finished frame was repeated");
  assert.equal(result.screenRowsUploaded, 1294, "rows uploaded");

  const video = decodeFrames(file("away.mp4"), WIDTH, HEIGHT);
  for (const i of [0, 4, 7, 9, 11]) {
    await renderPreview({ scene, frameIndex: i, transparent: false, outputPath: file(`${i}.png`), cacheDir: file("cache") });
    const difference = worstBlock(decodeFrames(file(`${i}.png`), WIDTH, HEIGHT)[0], video[i]);
    assert.ok(difference < 6, `frame ${i} differs from its preview by ${difference.toFixed(1)}`);
  }
});

const turning = {
  fps: 12,
  durationSec: 1,
  resolution: { width: WIDTH, height: HEIGHT },
  motion: { archetype: "turntable_360" },
};

for (const [name, job, message] of [
  ["a compositor that fails", { shortBody: true }, /body_rgba length/],
  ["a compositor that cannot be created", { runtime: { anisoMaxTaps: "many" } }, /Pass 2 params/],
]) {
  test(`${name} reports its own error and leaves no FFmpeg or output`, { timeout: 60000 }, async () => {
    const outputPath = file(`${name}.mp4`);
    const options = { scene: turning, outputPath, cacheDir: file(`cache ${name}`), runtime: { workerCount: 1, ...job.runtime } };
    const report = await renderInChild(dir, { shortBody: job.shortBody, options });
    assert.match(report.message ?? "render succeeded", message);
    assert.deepEqual(report.ffmpegChildren, []);
    assert.ok(!existsSync(outputPath));
  });
}

test("poses repaired again and again are counted as renders and never as negative cache hits", { timeout: 60000 }, async () => {
  // Every entry looks present and then cannot be read, as after an eviction.
  class Evicted extends Pass1Cache {
    async probe() {
      return "disk";
    }
    async get() {
      return null;
    }
  }
  const yaw = [0, 0, 30, 30, 0, 0, 30, 30];
  const result = await renderVideo({
    scene: {
      fps: yaw.length,
      durationSec: 1,
      resolution: { width: 180, height: 320 },
      motion: {
        archetype: "keyframes",
        floatAmplitude: 0,
        keyframes: yaw.map((y, i) => ({ timeSec: i / yaw.length, deviceRotationDeg: [0, y, 0] })),
      },
    },
    outputPath: file("evicted.mp4"),
    cache: new Evicted(file("cache evicted"), 1 << 26, 1 << 26),
    runtime: { workerCount: 1 },
  });
  assert.equal(result.pass1ReusedFrames, 6, "two distinct poses");
  assert.equal(result.pass1RenderedFrames, 4, "one render per change of pose");
  assert.deepEqual([result.pass1CacheHitsDisk, result.pass1CacheHitsRam], [0, 0]);
});
