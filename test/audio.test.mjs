// Clip audio follows the video's source range and offset, and never changes the video's length.
import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { renderVideo } from "../dist/index.js";
import { ffmpeg, ffprobeJson, freshDir, frontalScene } from "./helpers.mjs";

const dir = freshDir("audio");
const file = (name) => path.join(dir, name);
const RATE = 48000;

/** A clip whose audio is silent except for a tone between `from` and `to` seconds. */
function clipWithTone(name, { videoSec = 3, audioSec = 3, from, to, audioDelaySec = 0, channels = 1 }) {
  const tone = `0.6*sin(2*PI*440*t)*between(t,${from},${to})`;
  const expr = channels === 2 ? `${tone}|${tone}` : tone;
  ffmpeg([
    "-f", "lavfi", "-i", `color=c=gray:s=120x260:r=10:d=${videoSec}`,
    "-itsoffset", String(audioDelaySec),
    "-f", "lavfi", "-i", `aevalsrc='${expr}':s=${RATE}:d=${audioSec}`,
    "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac", file(name),
  ]);
  return file(name);
}

async function render(name, screenClip, durationSec) {
  const outputPath = file(`${name}-out.mp4`);
  await renderVideo({
    scene: frontalScene({ durationSec, resolution: { width: 180, height: 320 }, screenClip }),
    outputPath,
    cacheDir: file("cache"),
  });
  const probe = ffprobeJson(outputPath, ["-count_frames"]);
  const video = probe.streams.find((s) => s.codec_type === "video");
  const audio = probe.streams.find((s) => s.codec_type === "audio");
  if (!audio) return { frames: Number(video.nb_read_frames), audio };
  const raw = ffmpeg(["-i", outputPath, "-map", "0:a:0", "-ac", "1", "-ar", String(RATE), "-f", "s16le", "pipe:1"]);
  const samples = new Int16Array(raw.buffer, raw.byteOffset, raw.byteLength / 2);
  let first = -1;
  let last = -1;
  samples.forEach((value, i) => {
    if (Math.abs(value) > 3000) [first, last] = [first < 0 ? i : first, i];
  });
  return {
    frames: Number(video.nb_read_frames),
    audio,
    seconds: samples.length / RATE,
    toneFrom: first < 0 ? null : first / RATE,
    toneTo: last < 0 ? null : last / RATE,
  };
}

const near = (actual, expected, label) =>
  assert.ok(actual !== null && Math.abs(actual - expected) < 0.03, `${label}: ${actual} s, expected ${expected} s`);
/** AAC works in 1024-sample blocks, so the decoded track may end up to one block late. */
const fullLength = (result, seconds) =>
  assert.ok(result.seconds >= seconds - 0.001 && result.seconds < seconds + 0.03, `audio is ${result.seconds} s, video ${seconds} s`);

test("audio shorter than the video is padded; the video keeps every frame", { timeout: 60000 }, async () => {
  const clip = clipWithTone("short-audio.mp4", { audioSec: 1, from: 0.2, to: 0.6 });
  const result = await render("short-audio", { path: clip }, 3);
  assert.equal(result.frames, 30);
  fullLength(result, 3);
  near(result.toneFrom, 0.2, "tone start");
  near(result.toneTo, 0.6, "tone end");
});

test("a clip shorter than the video keeps the video's full length", { timeout: 60000 }, async () => {
  const clip = clipWithTone("short-clip.mp4", { videoSec: 1, audioSec: 1, from: 0.2, to: 0.6 });
  const result = await render("short-clip", { path: clip }, 3);
  assert.equal(result.frames, 30);
  fullLength(result, 3);
});

test("audio follows sourceStartSec and playAtSec, and stops at sourceEndSec", { timeout: 60000 }, async () => {
  const clip = clipWithTone("range.mp4", { from: 1, to: 2 });
  const result = await render("range", { path: clip, sourceStartSec: 0.5, sourceEndSec: 1.4, playAtSec: 0.3 }, 3);
  fullLength(result, 3);
  near(result.toneFrom, 0.8, "tone start"); // 0.3 + (1.0 - 0.5)
  near(result.toneTo, 1.2, "tone end"); // 0.3 + (1.4 - 0.5)
});

// This clip (mono, tone then silence) also made FFmpeg 9.1 loop forever at 192 kb/s.
test("audio that starts later than the video stays in sync", { timeout: 60000 }, async () => {
  const clip = clipWithTone("late.mp4", { audioSec: 2, audioDelaySec: 0.5, from: 0.3, to: 0.5 });
  const result = await render("late", { path: clip, sourceStartSec: 0.2 }, 2);
  near(result.toneFrom, 0.6, "tone start"); // 0.5 + 0.3 - 0.2
  near(result.toneTo, 0.8, "tone end");
});

test("a range after the audio has ended gives a silent track of full length", { timeout: 60000 }, async () => {
  const clip = clipWithTone("ended.mp4", { audioSec: 1, from: 0, to: 1 });
  const result = await render("ended", { path: clip, sourceStartSec: 2 }, 1);
  assert.equal(result.frames, 10);
  fullLength(result, 1);
  assert.equal(result.toneFrom, null);
});

test("stereo stays stereo, mono stays mono, keepAudio false drops the track", { timeout: 60000 }, async () => {
  const stereo = clipWithTone("stereo.mp4", { from: 0, to: 1, channels: 2 });
  assert.equal((await render("stereo", { path: stereo }, 1)).audio.channels, 2);
  const mono = clipWithTone("mono.mp4", { from: 0, to: 1 });
  assert.equal((await render("mono", { path: mono }, 1)).audio.channels, 1);
  assert.equal((await render("muted", { path: mono, keepAudio: false }, 1)).audio, undefined);
});
