// Version 2.0 scenes must treat clips, sound, output files and colour as version 1.0 scenes do.
import assert from "node:assert/strict";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { compareVideos, probeSceneFrame, renderContactSheet, renderPreview, renderVideo, validateSceneAny as validateScene, renderBackgroundFrameRgb24 } from "../dist/index.js";
import { normalizeScene } from "../dist/scene/schema.js";
import { buildShotTransitionFilter } from "../dist/render/step3.js";
import { decodeFrames, ffmpeg, ffprobeJson, freshDir, frontalScene, makeClip, pixel } from "./helpers.mjs";

const dir = freshDir("shot-clips");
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

/** A grey clip of `videoSec` whose sound is a tone from `from` to `to`, stored for `audioSec`. */
function toneClip(name, { videoSec, audioSec, from, to }) {
  ffmpeg([
    "-f", "lavfi", "-i", `color=c=gray:s=120x260:r=10:d=${videoSec}`,
    "-f", "lavfi", "-i", `aevalsrc='0.6*sin(2*PI*440*t)*between(t,${from},${to})':s=48000:d=${audioSec}`,
    "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac", file(name),
  ]);
  return file(name);
}

/** When the output is loud, its peak, its length in seconds and its video frame count. */
function sound(name) {
  const output = file(`${name}.mp4`);
  const raw = ffmpeg(["-i", output, "-map", "0:a:0", "-ac", "1", "-ar", "48000", "-f", "s16le", "pipe:1"]);
  const samples = new Int16Array(raw.buffer, raw.byteOffset, raw.byteLength / 2);
  const loud = [];
  let peak = 0;
  samples.forEach((value, i) => {
    peak = Math.max(peak, Math.abs(value));
    if (Math.abs(value) < 3000) return;
    const at = i / 48000;
    if (!loud.length || at - loud.at(-1)[1] > 0.1) loud.push([at, at]);
    else loud.at(-1)[1] = at;
  });
  const video = ffprobeJson(output, ["-count_frames"]).streams.find((s) => s.codec_type === "video");
  return { loud, peak, seconds: samples.length / 48000, frames: Number(video.nb_read_frames) };
}

const near = (actual, expected, label) => {
  const message = `${label}: heard ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}`;
  assert.equal(actual.length, expected.length, message);
  actual.forEach((range, i) => range.forEach((at, j) => assert.ok(Math.abs(at - expected[i][j]) <= 0.08, message)));
};

test("clip sound follows its shot, speed and end, and never shortens the video", { timeout: 120000 }, async () => {
  // Short sound, on the path without a mixing step.
  const short = toneClip("short.mp4", { videoSec: 3, audioSec: 0.5, from: 0, to: 0.5 });
  await render("short-out", sceneV2([shot("only", { path: short }, { durationSec: 3 })]));
  const only = sound("short-out");
  assert.equal(only.frames, 30);
  assert.ok(Math.abs(only.seconds - 3) <= 0.08, `sound lasts ${only.seconds} s`);
  near(only.loud, [[0, 0.5]], "short");

  // Two devices share one clip; the second shot starts 0.5 s early through a crossfade and runs double speed.
  const tone = toneClip("tone.mp4", { videoSec: 3, audioSec: 3, from: 0.5, to: 1 });
  const layer = (id) => ({ id, motion: frontal(), screenSegment: { path: tone } });
  const scene = sceneV2(
    [
      { id: "both", durationSec: 2, devices: [layer("a"), layer("b")] },
      shot("fast", { path: tone, startSec: 0.5, playbackRate: 2 }, { durationSec: 2, transitionIn: { type: "crossfade", durationSec: 0.5 } }),
    ],
    // Looping music, all but silent: the render must still end.
    { audio: { bgm: { path: short, volumeDb: -60, loop: true } } },
  );
  for (const [name, runtime] of [["mixed", {}], ["uncached", { enableStep2Cache: false }]]) {
    await render(name, scene, { runtime });
    const mixed = sound(name);
    assert.equal(mixed.frames, 35, name);
    assert.ok(Math.abs(mixed.seconds - 3.5) <= 0.08, `${name} sound lasts ${mixed.seconds} s`);
    near(mixed.loud, [[0.5, 1], [1.5, 1.75]], name);
    assert.ok(mixed.peak < 22000, `${name} peaks at ${mixed.peak}: the shared clip is heard twice`);
  }
});

test("a version 2.0 scene replaces nothing unless asked, and never one of its inputs", { timeout: 120000 }, async () => {
  const clip = toneClip("kept.mp4", { videoSec: 1, audioSec: 1, from: 0, to: 1 });
  const scene = sceneV2([shot("only", { path: clip })]);
  const before = readFileSync(clip);
  const writers = {
    video: (outputPath, extra) => renderVideo({ scene, outputPath, cacheDir: file("cache"), ...extra }),
    preview: (outputPath, extra) => renderPreview({ scene, outputPath, ...extra }),
    sheet: (outputPath, extra) => renderContactSheet({ scene, outputPath, cols: 1, rows: 1, ...extra }),
    probe: (outputPath, extra) => probeSceneFrame({ scene, outputPath, ...extra }),
    compare: (outputPath, extra) => compareVideos({ leftPath: clip, rightPath: clip, outputPath, sampleCount: 1, ...extra }),
  };
  for (const [name, write] of Object.entries(writers)) {
    const outputPath = file(`theirs-${name}${name === "video" ? ".mp4" : ".png"}`);
    writeFileSync(outputPath, "not ours");
    await assert.rejects(write(outputPath, {}), /already exists/, name);
    assert.equal(readFileSync(outputPath, "utf8"), "not ours", name);
    await write(outputPath, { overwrite: true });
    assert.notEqual(readFileSync(outputPath, "utf8"), "not ours", name);
  }
  await assert.rejects(writers.video(clip, { overwrite: true }), /is also an input/);
  assert.ok(readFileSync(clip).equals(before));
  // Also an input: a clip written as "file:", and a callout's icon.
  const icon = file("icon.png");
  await writers.preview(icon, {});
  const iconBefore = readFileSync(icon);
  const withIcon = sceneV2([shot("only", { path: `file:${clip}` })], {
    overlays: [{ id: "note", kind: "callout", text: "x", callout: { iconPath: icon } }],
  });
  for (const target of [icon, clip]) {
    await assert.rejects(renderPreview({ scene: withIcon, outputPath: target, overwrite: true }), /is also an input/);
  }
  assert.ok(readFileSync(icon).equals(iconBefore));

  // The second render serves the cached video; a damaged entry is rendered again, not published.
  const cacheDir = file("damaged-cache");
  const first = await renderVideo({ scene, outputPath: file("first.mp4"), cacheDir });
  const step2 = readdirSync(cacheDir, { recursive: true }).find((entry) => String(entry).endsWith(`${first.step2CacheKey}.mp4`));
  writeFileSync(path.join(cacheDir, String(step2)), "cut off");
  const second = await renderVideo({ scene, outputPath: file("second.mp4"), cacheDir });
  assert.equal(second.step2CacheHit, false);
  assert.equal(sound("second").frames, 10);
  assert.deepEqual(readdirSync(dir).filter((entry) => entry.startsWith(".vita-")), []);
});

test("colours are tagged BT.709 and stay true under text, cached or not", { timeout: 120000 }, async () => {
  const BRAND = [24, 200, 110];
  const PANEL = [200, 40, 90];
  const clip = makeClip(file("brand.mp4"), { width: 120, height: 260, frames: 10, paint: () => BRAND });
  const scene = sceneV2([shot("only", { path: clip, fit: "cover", keepAudio: false })], {
    background: { type: "solid", rgb: BRAND },
    overlays: [{ id: "title", kind: "headline", slot: "bottom_safe", text: "Vita", enterAnimation: "none", exitAnimation: "none", backdrop: { colorRgb: PANEL, opacity: 1 } }],
  });
  const cacheDir = file("colour-cache");
  for (const [name, runtime] of [["colour-uncached", { enableStep2Cache: false }], ["colour-miss", {}], ["colour-hit", {}]]) {
    const outputPath = file(`${name}.mp4`);
    await renderVideo({ scene, outputPath, cacheDir, runtime });
    const [stream] = ffprobeJson(outputPath).streams;
    assert.deepEqual([stream.color_space, stream.color_range, stream.pix_fmt], ["bt709", "tv", "yuv420p"], name);
    const frame = ffmpeg(["-i", outputPath, "-vf", "select='eq(n,5)',scale=in_color_matrix=bt709:in_range=tv,format=rgb24",
      "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1"]);
    // Within 8: a small encoded patch wobbles a little, and a wrong matrix is off by 15 or more.
    const matches = (colour) => {
      let count = 0;
      for (let i = 0; i < frame.length; i += 3) if (colour.every((v, c) => Math.abs(frame[i + c] - v) <= 8)) count++;
      return count;
    };
    for (const [where, x, y] of [["background", 8, 320], ["screen", 180, 320]]) {
      const got = pixel(frame, 360, x, y);
      assert.ok(got.every((v, c) => Math.abs(v - BRAND[c]) <= 3), `${name} ${where} is ${got}`);
    }
    assert.ok(matches(PANEL) > 700, `${name}: ${matches(PANEL)} pixels of the text panel colour`);
  }
});

test("a typing mistake anywhere in a version 2.0 scene is an error naming the closest key", () => {
  const scene = (extra, shotExtra = {}, segment = {}) =>
    sceneV2([shot("only", { path: "a.mp4", ...segment }, shotExtra)], extra);
  const cases = [
    [scene({ safezone: "tiktok" }), /Unknown key "safezone"\. Did you mean "safeZone"\?/],
    [scene({}, { durationsec: 1 }), /shots\[0\]: Unknown key "durationsec"\. Did you mean "durationSec"\?/],
    [scene({}, {}, { keepaudio: false }), /shots\[0\]\.screenSegment: Unknown key "keepaudio"\. Did you mean "keepAudio"\?/],
    [scene({ overlays: [{ id: "t", kind: "headline", text: "x", fontsize: 9 }] }), /overlays\[0\]: Unknown key "fontsize"\./],
    [scene({ audio: { bgm: { path: "m.wav", volume: -6 } } }), /audio\.bgm: Unknown key "volume"\. Did you mean "volumeDb"\?/],
    [scene({ background: { type: "solid", rgb: [0, 0, 0], rbg: 1 } }), /background: Unknown key "rbg"\./],
    [scene({ fit: "cover" }), /Unknown key "fit" here\. It belongs at .*shots\[\]\.screenSegment\.fit/],
    [scene({}, { motion: { preset: "rise_in", keyframes: [{ timeSec: 0, cameraFov: 1 }] } }), /Did you mean "cameraFovDeg"\?/],
  ];
  for (const [input, message] of cases) assert.throws(() => validateScene(input), message);
});

test("a cut-off body frame in the cache is rendered again", { timeout: 120000 }, async () => {
  const cacheDir = file("cut-cache");
  const options = { scene: sceneV2([{ id: "only", durationSec: 1 }]), cacheDir, runtime: { enableStep2Cache: false } };
  const cached = () => readdirSync(cacheDir, { recursive: true }).map((entry) => path.join(cacheDir, String(entry)));
  await renderVideo({ ...options, outputPath: file("whole.mp4") });
  const [damaged] = cached().filter((entry) => entry.endsWith(".vp1c"));
  writeFileSync(damaged, readFileSync(damaged).subarray(0, 200));
  const again = await renderVideo({ ...options, outputPath: file("repaired.mp4") });
  assert.equal(again.pass1RenderedFrames, 1);
  assert.ok(readFileSync(damaged).length > 200);
  assert.deepEqual(cached().filter((entry) => entry.includes(".tmp-")), []);
});

test("a soft gradient is dithered instead of rounded into bands, and flat colours stay exact", () => {
  const solid = renderBackgroundFrameRgb24({ type: "solid", rgb: [12, 34, 56] }, 16, 16, [], 0);
  assert.ok(solid.every((value, i) => value === [12, 34, 56][i % 3]));
  const gradient = renderBackgroundFrameRgb24({ type: "linear_gradient", topRgb: [10, 10, 10], bottomRgb: [12, 12, 12] }, 64, 256, [], 0);
  for (let top = 0; top < 256; top += 8) {
    let sum = 0;
    for (let y = top; y < top + 8; y++) for (let x = 0; x < 64; x++) sum += gradient[(y * 64 + x) * 3];
    const wanted = 10 + (2 * (top + 3.5)) / 255;
    assert.ok(Math.abs(sum / 512 - wanted) < 0.05, `rows from ${top}: mean ${sum / 512}, wanted ${wanted}`);
  }
});

test("shots cross-fade when setpts drops the frame rate, as in FFmpeg 7.1", () => {
  const graphic = (id, extra) => ({ id, kind: "graphic", durationSec: 1, ...extra });
  const fade = { transitionIn: { type: "crossfade", durationSec: 0.3 } };
  const timeline = normalizeScene({ schemaVersion: "2.0", fps: 10, shots: [graphic("a"), graphic("b", fade), graphic("c"), graphic("d", fade)] });
  const { filterParts, videoOutLabel } = buildShotTransitionFilter(timeline, "[0:v]");
  const frames = (graph) =>
    ffmpeg(["-f", "lavfi", "-i", "testsrc2=s=64x64:r=10:d=4", "-filter_complex", graph, "-map", videoOutLabel, "-pix_fmt", "rgb24", "-f", "rawvideo", "pipe:1"]).length / (64 * 64 * 3);
  const graph = filterParts.join(";");
  assert.equal(frames(graph), timeline.outputTotalFrames);
  // Newer FFmpeg keeps the frame rate unless asked to drop it.
  if (ffmpeg(["-h", "filter=setpts"]).includes("strip_fps")) {
    assert.equal(frames(graph.replaceAll("setpts=PTS-STARTPTS", "setpts=PTS-STARTPTS:strip_fps=1")), timeline.outputTotalFrames);
  }
});
