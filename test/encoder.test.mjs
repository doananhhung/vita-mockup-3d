// An FFmpeg failure must reject the render with FFmpeg's message: no host crash, hang or leftover process.
import assert from "node:assert/strict";
import { test } from "node:test";
import path from "node:path";
import { openVideoEncodePipe } from "../dist/media/ffmpeg.js";
import { ffmpegChildren, freshDir, frontalScene, makeClip, renderInChild } from "./helpers.mjs";

const dir = freshDir("encoder");
const cacheDir = path.join(dir, "cache");
const clip = makeClip(path.join(dir, "clip.mp4"), { width: 120, height: 260, frames: 30, paint: () => [90, 90, 90] });
const out = (name) => path.join(dir, name);
/** A turning phone, so the composite loop reads a new Pass 1 frame each time. */
const turning = (extra = {}) => ({
  ...frontalScene({ durationSec: 2, resolution: { width: 540, height: 960 }, ...extra }),
  motion: { archetype: "turntable_360" },
});
const options = (name, scene, extra = {}) => ({ scene, outputPath: out(name), cacheDir, runtime: { workerCount: 1 }, ...extra });

function assertCleanFailure(report, pattern) {
  assert.equal(report.ok, false, "render should reject");
  assert.match(report.message, pattern);
  assert.ok(report.msAfterFailure < 5000, `rejected after ${report.msAfterFailure} ms`);
  assert.deepEqual(report.ffmpegChildren, [], "no FFmpeg process may remain");
}

test("an encoder that cannot start rejects with FFmpeg's own message", async () => {
  const report = await renderInChild(dir, {
    options: options("preset.mp4", frontalScene(), { runtime: { workerCount: 1, videoPreset: "nope" } }),
  });
  assertCleanFailure(report, /FFmpeg encode failed[\s\S]*preset/i);
});

test("an encoder that dies mid-render rejects instead of hanging on drain", async () => {
  const report = await renderInChild(dir, { killAtRead: 5, options: options("killed.mp4", turning()) });
  assertCleanFailure(report, /FFmpeg encode failed/);
});

test("a failure in the composite loop stops the encoder and decoder", async () => {
  const report = await renderInChild(dir, {
    failAtRead: 5,
    options: options("injected.mp4", turning({ screenClip: { path: clip, keepAudio: false } })),
  });
  assertCleanFailure(report, /injected failure/);
});

test("a missing ffmpeg binary rejects instead of crashing", async () => {
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (key.toUpperCase() === "PATH") delete env[key];
  const report = await renderInChild(dir, { options: options("noffmpeg.mp4", frontalScene()) }, { ...env, PATH: dir });
  assert.equal(report.ok, false);
  assert.match(report.message, /FFmpeg encode failed \(spawn ffmpeg ENOENT\)/);
});

test("a failing still-image encode rejects with FFmpeg's message", async () => {
  const report = await renderInChild(dir, {
    kind: "preview",
    options: { scene: frontalScene(), outputPath: out("still.nope") },
  });
  assert.equal(report.ok, false);
  assert.match(report.message, /FFmpeg PNG encode failed/);
  assert.deepEqual(report.ffmpegChildren, []);
});

test("an encoder that stops making progress is killed and reported", async () => {
  // No FFmpeg can start and finish within 1 ms, which stands in for one that never finishes.
  const encoder = openVideoEncodePipe({
    outputPath: out("stalled.mp4"), width: 64, height: 64, fps: 10, crf: 20, preset: "veryfast", stallMs: 1,
  });
  await assert.rejects(async () => {
    await encoder.writeFrame(new Uint8Array(64 * 64 * 3));
    await encoder.finish();
  }, /FFmpeg encode failed \(no progress for 0\.001 s/);
  assert.deepEqual(ffmpegChildren(), []);
});

test("odd video dimensions fail before rendering, naming the field", async () => {
  const report = await renderInChild(dir, {
    options: options("odd.mp4", frontalScene({ resolution: { width: 181, height: 320 } })),
  });
  assertCleanFailure(report, /resolution\.width \(181\) must be even/);
});
