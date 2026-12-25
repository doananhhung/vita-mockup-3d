// Clip audio follows the video's source range and offset, and never changes the video's length.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { buildAudioFilterGraph, renderVideo } from "../dist/index.js";
import { ffmpeg, ffprobeJson, freshDir, frontalScene } from "./helpers.mjs";

const dir = freshDir("audio");
const file = (name) => path.join(dir, name);
const RATE = 48000;

/** A clip whose audio is silent except for a tone between `from` and `to` seconds. */
function clipWithTone(name, { videoSec = 3, audioSec = 3, from, to, audioDelaySec = 0, videoDelaySec = 0, channels = 1 }) {
  const tone = `0.6*sin(2*PI*440*t)*between(t,${from},${to})`;
  const expr = channels === 2 ? `${tone}|${tone}` : tone;
  ffmpeg([
    "-itsoffset", String(videoDelaySec),
    "-f", "lavfi", "-i", `color=c=gray:s=120x260:r=10:d=${videoSec}`,
    "-itsoffset", String(audioDelaySec),
    "-f", "lavfi", "-i", `aevalsrc='${expr}':s=${RATE}:d=${audioSec}`,
    "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac", file(name),
  ]);
  return file(name);
}

async function render(name, screenClip, durationSec) {
  const outputPath = file(`${name}-out.mp4`);
  const result = await renderVideo({
    scene: frontalScene({ durationSec, resolution: { width: 180, height: 320 }, screenClip }),
    outputPath,
    cacheDir: file("cache"),
  });
  result.codes = result.warningDetails.map((w) => w.code);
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
    codes: result.codes,
    startTime: Number(probe.format.start_time),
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

// Some screen recorders write a frame only when the screen changes, while speech goes on.
for (const ext of ["mp4", "mkv"]) {
  test(`sound after the last video frame is kept (${ext})`, { timeout: 60000 }, async () => {
    const clip = clipWithTone(`talk.${ext}`, { videoSec: 2, audioSec: 4, from: 2.5, to: 3.5 });
    for (const screenClip of [{ path: clip }, { path: clip, sourceEndSec: 4 }]) {
      const result = await render(`talk-${ext}`, screenClip, 4);
      near(result.toneFrom, 2.5, "tone start");
      near(result.toneTo, 3.5, "tone end");
      assert.ok(result.codes.includes("CLIP_HELD_LAST_FRAME"));
      assert.ok(!result.codes.includes("CLIP_SOURCE_TRUNCATED"), result.codes.join());
      rmSync(file(`talk-${ext}-out.mp4`));
    }
  });
}

test("sound a few milliseconds longer than the picture is not called truncated", { timeout: 60000 }, async () => {
  const clip = clipWithTone("overhang.mp4", { videoSec: 2, audioSec: 2.05, from: 0.2, to: 0.4 });
  const { codes } = await render("overhang", { path: clip }, 2);
  assert.deepEqual(codes.filter((code) => code !== "CLIP_PADDED" && code !== "SCREEN_SMALL"), []);
});

// Cases where the input's clock does not start at zero: a late video stream, and MPEG-TS.
test("sound stays in sync when the video stream starts late", { timeout: 60000 }, async () => {
  const clip = clipWithTone("late-video.mp4", { videoSec: 2, audioSec: 3, videoDelaySec: 0.5, from: 1, to: 1.2 });
  const result = await render("late-video", { path: clip }, 2);
  near(result.toneFrom, 0.5, "tone start");
  near(result.toneTo, 0.7, "tone end");
  assert.equal(result.frames, 20);
  assert.equal(result.startTime, 0);
});

for (const [label, delay] of [["audio", { audioDelaySec: 0.5 }], ["video", { videoDelaySec: 0.5 }]]) {
  test(`sound stays in sync in MPEG-TS with late ${label}`, { timeout: 60000 }, async () => {
    const clip = clipWithTone(`late-${label}.ts`, { videoSec: 2, audioSec: 2, from: 0.5, to: 0.7, ...delay });
    const result = await render(`ts-${label}`, { path: clip }, 2);
    // The tone's time on the file's clock, measured from the first video frame.
    const expected = label === "audio" ? 1.0 : 0.0;
    near(result.toneFrom, expected, "tone start");
    near(result.toneTo, expected + 0.2, "tone end");
    assert.equal(result.startTime, 0);
  });
}

// Browser recorders write WebM as it comes, with no duration for the file or its streams.
test("sound after the last video frame is kept when the file stores no duration", { timeout: 60000 }, async () => {
  const source = clipWithTone("live-source.mkv", { videoSec: 2, audioSec: 4, from: 2.5, to: 3.5 });
  const live = file("live.webm");
  writeFileSync(live, ffmpeg(["-i", source, "-c:v", "libvpx", "-c:a", "libopus", "-f", "webm", "pipe:1"]));
  // The stream's: some FFmpeg versions still work one out for the file.
  assert.equal(ffprobeJson(live).streams.find((s) => s.codec_type === "audio").duration, undefined);
  const result = await render("live", { path: live }, 4);
  near(result.toneFrom, 2.5, "tone start");
  near(result.toneTo, 3.5, "tone end");
  assert.ok(result.codes.includes("CLIP_HELD_LAST_FRAME"));
  assert.ok(!result.codes.includes("CLIP_SOURCE_TRUNCATED"), result.codes.join());
});

// Matroska reports where a stream ends, not how long it is, so its start must not be added again.
test("a recording whose streams start late is not taken to be longer than it is", { timeout: 60000 }, async () => {
  const source = clipWithTone("offset-source.mp4", { videoSec: 2, audioSec: 2, from: 0.5, to: 0.8 });
  const late = file("offset.mkv");
  ffmpeg(["-i", source, "-c", "copy", "-output_ts_offset", "0.5", late]);
  const result = await render("offset", { path: late }, 2);
  near(result.toneFrom, 0.5, "tone start");
  near(result.toneTo, 0.8, "tone end");
  assert.ok(!result.codes.includes("CLIP_SOURCE_TRUNCATED"), result.codes.join());
});

test("the finished file keeps its peaks under -1 dBTP", async () => {
  // Beats of a 12 kHz tone sampled beside its peaks: the samples reach 0.7, the sound itself 1.0.
  const beat = file("beat.wav");
  const tone = "sin(2*PI*12000*t+PI/4)*pow(sin(PI*4*t),2)";
  ffmpeg(["-f", "lavfi", "-i", `aevalsrc='${tone}|${tone}':s=${RATE}:d=6`, beat]);
  const loudClip = file("loud.mp4");
  ffmpeg(["-f", "lavfi", "-i", "color=c=gray:s=120x260:r=10:d=6", "-i", beat, "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "256k", loudClip]);
  const phone = (id) => ({ id, screenSegment: { path: loudClip, startSec: 0, keepAudio: true } });
  for (const [name, content] of [
    ["music, normalized", { shots: [{ id: "a", kind: "graphic", durationSec: 6 }], audio: { bgm: { path: beat, volumeDb: 0 }, normalizeLoudness: true } }],
    ["music", { shots: [{ id: "a", kind: "graphic", durationSec: 6 }], audio: { bgm: { path: beat, volumeDb: 0 }, normalizeLoudness: false } }],
    ["the sound of two clips only", { shots: [{ id: "a", durationSec: 6, devices: [phone("left"), phone("right")] }] }],
  ]) {
    const outputPath = file(`peak-${name.length}.mp4`);
    await renderVideo({
      scene: {
        schemaVersion: "2.0", resolution: { width: 180, height: 320 }, fps: 10,
        ...content,
      },
      outputPath, cacheDir: file("cache"),
    });
    const samples = ffmpeg(["-i", outputPath, "-map", "0:a:0", "-ar", String(RATE * 4), "-f", "f32le", "pipe:1"]);
    const levels = new Float32Array(samples.buffer.slice(samples.byteOffset, samples.byteOffset + samples.byteLength));
    const peakDb = 20 * Math.log10(levels.reduce((max, v) => Math.max(max, Math.abs(v)), 0));
    assert.ok(peakDb < -1 && peakDb > -20, `${name}: ${peakDb.toFixed(2)} dBTP`);
  }
});

test("quiet music is raised to the loudness of other ads, effects alone and silence are left as they are", async () => {
  const sound = (name, source) => {
    ffmpeg(["-f", "lavfi", "-i", source, "-t", "6", file(name)]);
    return file(name);
  };
  const quiet = sound("quiet.wav", `sine=f=440:r=${RATE},volume=-20dB`);
  const click = sound("click.wav", `sine=f=900:r=${RATE}:d=0.1,volume=-12dB`);
  const silence = sound("silence.wav", `anullsrc=r=${RATE}:cl=stereo`);
  const loudness = async (name, audio) => {
    const outputPath = file(`${name}.mp4`);
    await renderVideo({
      scene: { schemaVersion: "2.0", resolution: { width: 180, height: 320 }, fps: 10, shots: [{ id: "a", kind: "graphic", durationSec: 6 }], audio },
      outputPath, cacheDir: file("cache"),
    });
    const { stderr } = spawnSync("ffmpeg", ["-nostats", "-i", outputPath, "-af", "ebur128", "-f", "null", "-"], { encoding: "utf8" });
    return Number(stderr.split("Summary:")[1].match(/I: +(\S+) LUFS/)[1]);
  };
  const raised = await loudness("quiet-music", { bgm: { path: quiet } });
  assert.ok(Math.abs(raised + 14) < 1.5, `${raised} LUFS`);
  assert.ok(await loudness("kept-music", { bgm: { path: quiet }, normalizeLoudness: false }) < -30);
  assert.ok(await loudness("click-only", { sfx: [{ path: click, startSec: 2 }] }) < -25);
  assert.ok(await loudness("silent-music", { bgm: { path: silence } }) <= -70);
  const filters = (audioConfig) => buildAudioFilterGraph({ outputDurationSec: 6, baseInputIndex: 0, audioConfig }).filterParts.join();
  const track = { startSec: 0, volumeDb: 0, fadeInSec: 0, fadeOutSec: 0 };
  assert.match(filters({ voiceover: { path: quiet, ...track } }), /loudnorm/);
  assert.doesNotMatch(filters({ sfx: [{ path: click, ...track }] }), /loudnorm/);
});
