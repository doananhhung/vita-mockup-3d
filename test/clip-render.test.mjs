// Pixel checks of the clip mapping on real renders: geometry, timing, and agreement between
// video, preview and contact sheet.
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { inspectMedia, renderContactSheet, renderPreview, renderVideo } from "../dist/index.js";
import { decodeFrames, ffmpeg, freshDir, frontalScene, makeClip, pixel } from "./helpers.mjs";

const dir = freshDir("clip-render");
const file = (name) => path.join(dir, name);
let renders = 0;

async function render(screenClip, extra = {}) {
  const outputPath = file(`out-${renders++}.mp4`);
  const result = await renderVideo({
    scene: frontalScene({ ...extra, screenClip: { keepAudio: false, ...screenClip } }),
    outputPath,
    cacheDir: file("cache"),
  });
  return { result, frames: decodeFrames(outputPath, 360, 640), codes: result.warningDetails.map((w) => w.code) };
}

const circle = (width, height) => (_k, x, y) =>
  Math.hypot(x - width / 2, y - height / 2) < 0.2 * Math.min(width, height) ? [0, 255, 0] : [32, 32, 32];

/** Bounding box of pixels matching `test`. */
function bbox(frame, test) {
  let x0 = 1e9, x1 = -1, y0 = 1e9, y1 = -1;
  for (let y = 0; y < 640; y++) {
    for (let x = 0; x < 360; x++) {
      if (!test(pixel(frame, 360, x, y))) continue;
      [x0, x1, y0, y1] = [Math.min(x0, x), Math.max(x1, x), Math.min(y0, y), Math.max(y1, y)];
    }
  }
  return { x0, x1, y0, y1, width: x1 - x0 + 1, height: y1 - y0 + 1 };
}
const green = ([r, g, b]) => g > 180 && r < 90 && b < 90;
const circleAspect = (frame) => bbox(frame, green).width / bbox(frame, green).height;
const near = (actual, expected, tolerance = 0.03) =>
  assert.ok(Math.abs(actual - expected) <= tolerance, `${actual.toFixed(3)} is not ${expected}`);

for (const [name, width, height] of [["square", 480, 480], ["wide", 640, 360], ["screen-shaped", 360, 778]]) {
  for (const fit of ["contain", "cover"]) {
    test(`${fit} does not stretch a ${name} clip`, async () => {
      const clip = makeClip(file(`${name}.mp4`), { width, height, frames: 3, paint: circle(width, height) });
      const { frames } = await render({ path: clip, fit }, { durationSec: 0.3 });
      near(circleAspect(frames[0]), 1);
    });
  }
}

test("contain pads with padRgb and warns; cover warns that it crops", async () => {
  const clip = makeClip(file("pad.mp4"), { width: 640, height: 360, frames: 3, paint: () => [0, 255, 0] });
  const contain = await render({ path: clip, padRgb: [255, 0, 0] }, { durationSec: 0.3 });
  assert.deepEqual(contain.codes, ["CLIP_PADDED"]);
  const [r, g, b] = pixel(contain.frames[0], 360, 180, 180);
  assert.ok(r > 200 && g < 60 && b < 60, `padding is ${[r, g, b]}`);
  assert.ok(green(pixel(contain.frames[0], 360, 180, 320)));
  const cover = await render({ path: clip, fit: "cover" }, { durationSec: 0.3 });
  assert.deepEqual(cover.codes, ["CLIP_CROPPED"]);
  assert.ok(green(pixel(cover.frames[0], 360, 180, 180)));
});

test("non-square pixels are shown at their display shape", async () => {
  const clip = makeClip(file("sar.mp4"), {
    width: 180, height: 778, frames: 3, args: ["-vf", "setsar=2/1"],
    paint: (_k, x, y) => (Math.hypot(2 * (x - 90), y - 389) < 100 ? [0, 255, 0] : [32, 32, 32]),
  });
  const { frames, codes } = await render({ path: clip }, { durationSec: 0.3 });
  near(circleAspect(frames[0]), 1);
  assert.deepEqual(codes, [], "180x778 at SAR 2 is screen-shaped: nothing to pad");
});

for (const rotation of [90, -90, 180]) {
  test(`rotation metadata of ${rotation} degrees is applied like a player would`, async () => {
    const sideways = rotation !== 180;
    const [width, height] = sideways ? [778, 360] : [360, 778];
    const upright = makeClip(file(`coded${rotation}.mp4`), {
      width, height, frames: 3,
      paint: (_k, x, y) => (x < width / 3 && y < height / 3 ? [0, 255, 0] : [32, 32, 32]),
    });
    const rotated = file(`rotated${rotation}.mp4`);
    ffmpeg(["-display_rotation", String(rotation), "-i", upright, "-c", "copy", rotated]);
    // FFmpeg's own auto-rotated decode says which corner the block must end up in.
    const reference = decodeFrames(rotated, 360, 778)[0];
    const corner = (frame, w, x0, y0, x1, y1) =>
      [green(pixel(frame, w, x0, y0)), green(pixel(frame, w, x1, y0)), green(pixel(frame, w, x0, y1)), green(pixel(frame, w, x1, y1))];
    const expected = corner(reference, 360, 10, 10, 349, 767);
    assert.equal(expected.filter(Boolean).length, 1);

    const { frames, codes } = await render({ path: rotated }, { durationSec: 0.3 });
    assert.deepEqual(codes, []);
    assert.deepEqual(corner(frames[0], 360, 110, 130, 250, 510), expected);
  });
}

/** Frame k of a counter clip is the flat gray 16 + 8k, so any screen pixel tells which frame is up. */
const counter = (k) => [16 + 8 * k, 16 + 8 * k, 16 + 8 * k];
const counterClip = (name, frames, args) =>
  makeClip(file(name), { width: 120, height: 260, frames, paint: counter, args });
// `+ 0` turns -0 into 0, for a decoder that rounds a level down.
const shown = (frame, x = 180, y = 320) => Math.round((pixel(frame, 360, x, y)[1] - 16) / 8) + 0;

test("sourceStartSec, sourceEndSec and playAtSec select exactly those frames", async () => {
  const clip = counterClip("range.mp4", 30);
  const { frames, codes } = await render({ path: clip, sourceStartSec: 1, sourceEndSec: 1.5, playAtSec: 0.3 });
  assert.deepEqual(frames.map((f) => shown(f)), [10, 10, 10, 10, 11, 12, 13, 14, 14, 14]);
  assert.ok(codes.includes("CLIP_HELD_LAST_FRAME"));
});

test("a long clip is truncated with a warning", async () => {
  const { frames, codes } = await render({ path: counterClip("long.mp4", 30) });
  assert.deepEqual(frames.map((f) => shown(f)), [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  assert.ok(codes.includes("CLIP_SOURCE_TRUNCATED"));
});

test('endBehavior "error" fails before anything is rendered or written', async () => {
  const clip = counterClip("short.mp4", 5);
  const outputPath = file("never.mp4");
  const cacheDir = file("never-cache");
  await assert.rejects(
    renderVideo({ scene: frontalScene({ screenClip: { path: clip, endBehavior: "error" } }), outputPath, cacheDir }),
    /endBehavior is "error".*5 of 10 output frames from 0\.500s/,
  );
  assert.equal(existsSync(outputPath), false);
  assert.equal(existsSync(cacheDir), false);
});

test("a variable frame rate recording shows the frame that was on screen", async () => {
  // Without an edit list: FFmpeg 7.1 writes one that hides the last frame of this clip.
  const times = "setpts='if(eq(N,0),0,if(eq(N,1),0.05,if(eq(N,2),1.2,1.25)))/TB'";
  const clip = counterClip("vfr.mp4", 4, [
    "-vf", `settb=1/1000,${times}`, "-fps_mode", "passthrough", "-enc_time_base", "1/1000", "-video_track_timescale", "1000", "-use_editlist", "0",
  ]);
  const { frames, codes } = await render({ path: clip }, { durationSec: 1.5 });
  assert.deepEqual(frames.map((f) => shown(f)), [0, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 2, 3, 3]);
  assert.ok(codes.includes("CLIP_VFR"));
});

test("the last frame is shown even when the file gives it almost no duration", async () => {
  const ended = file("tiny-last.mp4");
  ffmpeg(["-i", counterClip("tiny-last-source.mp4", 3), "-c", "copy", "-bsf:v", "setts=duration='if(eq(N,2),5,DURATION)'", "-video_track_timescale", "10240", ended]);
  const { frames } = await render({ path: ended }, { durationSec: 0.5 });
  assert.deepEqual(frames.map((f) => shown(f)), [0, 1, 2, 2, 2]);
});

test("frames cut off by an MP4 edit list are not counted", async () => {
  const full = counterClip("gop.mp4", 20, ["-g", "100"]);
  const trimmed = file("trimmed.mp4");
  // Stream copy keeps the earlier frames for decoding and hides them with an edit list.
  ffmpeg(["-ss", "0.5", "-i", full, "-c", "copy", trimmed]);
  // Past the end: counting the five hidden frames would make the clip seem long enough.
  const { frames, codes } = await render({ path: trimmed }, { durationSec: 2 });
  assert.deepEqual(frames.map((f) => shown(f)), Array.from({ length: 20 }, (_, i) => Math.min(5 + i, 19)));
  assert.ok(codes.includes("CLIP_HELD_LAST_FRAME"));
});

test("a still image fills the whole video without a hold warning", async () => {
  const image = file("still.png");
  ffmpeg(["-f", "lavfi", "-i", "color=c=0x606060:s=120x260", "-frames:v", "1", image]);
  const { frames, codes } = await render({ path: image });
  assert.equal(frames.length, 10);
  near(pixel(frames[9], 360, 180, 320)[1], 0x60, 3);
  assert.deepEqual(codes.filter((c) => c.startsWith("CLIP_HELD")), []);
});

test("video, preview and contact sheet show the same source frame at the same time", async () => {
  const clip = counterClip("sync.mp4", 30);
  const screenClip = { path: clip, keepAudio: false, sourceStartSec: 0.7, playAtSec: 0.4 };
  const scene = frontalScene({ durationSec: 2, screenClip });
  const video = await render(screenClip, { durationSec: 2 });
  const expected = video.frames.map((f) => shown(f));
  assert.deepEqual(expected.slice(0, 7), [7, 7, 7, 7, 7, 8, 9]);

  for (const frameIndex of [0, 3, 9, 19]) {
    const png = file(`preview-${frameIndex}.png`);
    const preview = await renderPreview({ scene, outputPath: png, frameIndex, transparent: false });
    assert.equal(shown(decodeFrames(png, 360, 640)[0]), expected[frameIndex], `preview frame ${frameIndex}`);
    // The preview adds SCREEN_SMALL for this small frame; the clip warnings are the same.
    assert.deepEqual(preview.warningDetails.map((w) => w.code).filter((c) => c.startsWith("CLIP_")), video.codes);
  }

  const sheetPath = file("sheet.png");
  const sheet = await renderContactSheet({ scene, outputPath: sheetPath, cols: 3, rows: 2, cellWidth: 360, gapPx: 0 });
  const image = decodeFrames(sheetPath, sheet.width, sheet.height)[0];
  sheet.sampledFrameIndices.forEach((frameIndex, i) => {
    const x = (i % 3) * sheet.cellWidth + sheet.cellWidth / 2;
    const y = Math.floor(i / 3) * sheet.cellHeight + sheet.cellHeight / 2;
    assert.equal(Math.round((pixel(image, sheet.width, x, y)[1] - 16) / 8), expected[frameIndex], `sheet cell ${i}`);
  });
});

test("a photo's EXIF rotation is applied before it is fitted", async () => {
  const plain = file("sideways.jpg");
  // Stored 520x240 with "rotate 90 degrees" in EXIF, as a phone camera writes a portrait photo.
  ffmpeg(["-f", "lavfi", "-i", "color=c=0x202020:s=520x240", "-vf", "drawbox=x=200:y=60:w=120:h=120:c=lime:t=fill",
    "-frames:v", "1", "-q:v", "2", plain]);
  const jpeg = readFileSync(plain);
  const tiff = Buffer.from([0x49, 0x49, 42, 0, 8, 0, 0, 0, 1, 0, 0x12, 0x01, 3, 0, 1, 0, 0, 0, 6, 0, 0, 0, 0, 0, 0, 0]);
  const body = Buffer.concat([Buffer.from("Exif\0\0"), tiff]);
  const app1 = Buffer.from([0xff, 0xe1, 0, body.length + 2]);
  const photo = file("portrait.jpg");
  writeFileSync(photo, Buffer.concat([jpeg.subarray(0, 2), app1, body, jpeg.subarray(2)]));

  const info = await inspectMedia(photo);
  assert.deepEqual([info.displayWidth, info.displayHeight], [240, 520]);
  const { frames } = await render({ path: photo });
  const square = bbox(frames[0], green);
  assert.ok(square.width > 40, `square is ${square.width} px wide`);
  near(square.width / square.height, 1, 0.05);
});

// More than 64 source frames switches to a range selection; each frame carries its own number.
test("a long range starting inside the clip shows the right frame at every output frame", async () => {
  const colour = (k) => [(k % 10) * 25, Math.floor(k / 10) * 25, 128];
  const clip = makeClip(file("numbered.mp4"), { width: 120, height: 260, frames: 100, paint: colour });
  const { frames } = await render({ path: clip, sourceStartSec: 1.5, fit: "cover" }, { durationSec: 7.5 });
  assert.equal(frames.length, 75);
  frames.forEach((frame, i) => {
    const got = pixel(frame, 360, 180, 320);
    got.forEach((value, c) =>
      assert.ok(Math.abs(value - colour(15 + i)[c]) <= 9, `output frame ${i}: ${got} is not ${colour(15 + i)}`),
    );
  });
});

// FFmpeg restarts its frame count when the picture size changes, so frames are picked by time.
test("frames stay in step when the picture size changes during a recording", async () => {
  const colour = (k) => [(k % 10) * 25, Math.floor(k / 10) * 25, 128];
  const part = (name, width, height, from) => {
    const source = makeClip(file(`${name}.mp4`), { width, height, frames: 50, paint: (k) => colour(from + k) });
    ffmpeg(["-i", source, "-c:v", "libvpx-vp9", "-lossless", "1", file(`${name}.webm`)]);
    return `file '${name}.webm'`;
  };
  writeFileSync(file("parts.txt"), [part("upright", 120, 260, 0), part("turned", 260, 120, 50)].join("\n"));
  const clip = file("resized.webm");
  ffmpeg(["-f", "concat", "-i", file("parts.txt"), "-c", "copy", clip]);

  // Few source frames are picked one by one, more than 64 as one range.
  for (const [sourceStartSec, durationSec] of [[3.5, 3], [1, 7.5]]) {
    const { frames } = await render({ path: clip, sourceStartSec, fit: "cover" }, { durationSec });
    assert.equal(frames.length, durationSec * 10);
    frames.forEach((frame, i) => {
      const wanted = colour(sourceStartSec * 10 + i);
      const got = pixel(frame, 360, 180, 320);
      got.forEach((value, c) => assert.ok(Math.abs(value - wanted[c]) <= 9, `output frame ${i}: ${got} is not ${wanted}`));
    });
  }
});
