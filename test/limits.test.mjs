// A stalled input or a stuck FFmpeg must end in an error, and a slow but working one must not.
import assert from "node:assert/strict";
import { randomFillSync } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { createServer } from "node:http";
import path from "node:path";
import { after, test } from "node:test";
import {
  encodeRgbaToPng,
  inspectMedia,
  openScreenDecodePipe,
  openVideoEncodePipe,
  probeClip,
  remuxStep2Video,
  resolveMediaSource,
  timeLimits,
} from "../dist/media/ffmpeg.js";
import { normalizeScene } from "../dist/scene/schema.js";
import { runStep3FromStep2File } from "../dist/render/step3.js";
import { ffmpeg, ffmpegChildren, freshDir } from "./helpers.mjs";

const dir = freshDir("limits");
const file = (name) => path.join(dir, name);
ffmpeg(["-f", "lavfi", "-i", "testsrc2=s=160x320:r=25:d=8", "-c:v", "libx264", "-preset", "ultrafast", file("clip.ts")]);
const clip = readFileSync(file("clip.ts"));

/** Serves the clip whole `complete` times, then only its first half and keeps the connection open. */
const servers = [];
async function stallingServer(complete, { body = clip, sent = body.length >> 1 } = {}) {
  let requests = 0;
  const server = createServer((_request, response) => {
    response.writeHead(200, { "content-type": "video/mp2t" });
    if (++requests <= complete) response.end(body);
    else if (sent) response.write(body.subarray(0, sent));
  });
  servers.push(server);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${server.address().port}/clip.ts`;
}
after(() => {
  for (const server of servers) {
    server.closeAllConnections();
    server.close();
  }
});

const defaults = { ...timeLimits };
const withLimits = async (limits, work) => {
  Object.assign(timeLimits, limits);
  try {
    return await work();
  } finally {
    Object.assign(timeLimits, defaults);
  }
};

test("ffprobe that gets no answer is stopped", { timeout: 30000 }, async () => {
  const url = await stallingServer(0, { sent: 0 });
  await withLimits({ probeMs: 1000 }, () => assert.rejects(inspectMedia(url), /ffprobe gave no answer within 1 s/));
});

test("listing frames from an input that stops delivering is stopped", { timeout: 30000 }, async () => {
  const source = await resolveMediaSource(await stallingServer(1));
  await withLimits({ stallMs: 1500 }, () => assert.rejects(probeClip(source), /cannot be decoded[\s\S]*no progress/));
  assert.deepEqual(ffmpegChildren(), []);
});

test("a screen decoder that stops delivering is stopped", { timeout: 30000 }, async () => {
  const pipe = openScreenDecodePipe(await stallingServer(0), [], 160, 320);
  await withLimits({ stallMs: 1500 }, () =>
    assert.rejects(async () => {
      while (await pipe.nextFrame());
    }, /FFmpeg decode failed \(no progress for 1\.5 s/),
  );
  await pipe.close();
  assert.deepEqual(ffmpegChildren(), []);
});

test("a stuck PNG encoder is stopped", { timeout: 30000 }, async () => {
  // No FFmpeg finishes within 1 ms, which stands in for one that never does.
  await withLimits({ stallMs: 1 }, () =>
    assert.rejects(encodeRgbaToPng(new Uint8Array(16 * 16 * 4), 16, 16, file("x.png")), /PNG encode failed \(no progress/),
  );
  assert.deepEqual(ffmpegChildren(), []);
});

test("a frame the encoder does not take in time is reported", { timeout: 30000 }, async () => {
  const encoder = openVideoEncodePipe({
    outputPath: file("write.mp4"), width: 1920, height: 1080, fps: 10, crf: 20, preset: "veryfast", stallMs: 1,
  });
  await assert.rejects(encoder.writeFrame(new Uint8Array(1920 * 1080 * 3)), /no progress for 0\.001 s/);
  assert.deepEqual(ffmpegChildren(), []);
});

test("a slow encode that keeps working outlasts the limit", { timeout: 120000 }, async () => {
  // x264 can be silent for over 5 s here, while the whole flush takes 12 s or more.
  const [width, height, stallMs] = [960, 540, 9000];
  const encoder = openVideoEncodePipe({
    outputPath: file("slow.mp4"), width, height, fps: 30, crf: 18, preset: "veryslow", stallMs,
  });
  // Noise is the slowest thing to encode; most of it is still in the look-ahead queue after the last write.
  const frame = new Uint8Array(width * height * 3);
  for (let i = 0; i < 60; i++) await encoder.writeFrame(randomFillSync(frame));
  const flushStart = performance.now();
  await encoder.finish();
  const flushMs = performance.now() - flushStart;
  assert.ok(flushMs > stallMs, `the flush took ${flushMs} ms, which does not test the ${stallMs} ms limit`);
  assert.ok(statSync(file("slow.mp4")).size > 100000);
});

test("an audio scan from an input that stops delivering is stopped", { timeout: 30000 }, async () => {
  ffmpeg(["-f", "lavfi", "-i", "testsrc2=s=160x320:r=25:d=8", "-f", "lavfi", "-i", "sine=d=8", "-c:v", "libvpx",
    "-c:a", "libopus", "-live", "1", file("live.webm")]);
  // The probe and the frame list get the whole file; the scan for the end of the sound does not.
  const source = await resolveMediaSource(await stallingServer(2, { body: readFileSync(file("live.webm")) }));
  await withLimits({ stallMs: 1500 }, () => assert.rejects(probeClip(source), /cannot be read \(ffprobe no progress/));
});

test("a remux or Step 3 pass whose input stops delivering is stopped", { timeout: 60000 }, async () => {
  const outputPath = file("stalled.mp4");
  await withLimits({ stallMs: 1500 }, async () => {
    await assert.rejects(
      remuxStep2Video({ step2VideoPath: await stallingServer(0), outputPath }),
      /FFmpeg remux failed \(no progress for 1\.5 s/,
    );
    // With an edge scrim, Step 3 re-encodes and is fed the drawn layer through a pipe.
    const timeline = normalizeScene({
      schemaVersion: "2.0",
      resolution: { width: 160, height: 320 },
      fps: 25,
      shots: [{ id: "only", durationSec: 8 }],
      edgeScrims: [{ position: "bottom" }],
    });
    await assert.rejects(
      runStep3FromStep2File({
        step2VideoPath: await stallingServer(0),
        outputPath,
        timeline,
        runtime: { videoCrf: 18, videoPreset: "ultrafast" },
      }),
      /FFmpeg Step 3 failed \(no progress for 1\.5 s/,
    );
  });
  assert.deepEqual(ffmpegChildren(), []);
});
