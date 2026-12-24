// The frame list must number frames exactly as the screen decoder does, for any file FFmpeg reads.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { renderVideo } from "../dist/index.js";
import { openSourceFrameReader, probeClip, resolveMediaSource } from "../dist/media/ffmpeg.js";
import { ffmpeg, freshDir, frontalScene } from "./helpers.mjs";

const dir = freshDir("probe");
const file = (name) => path.join(dir, name);
const probe = async (name) => probeClip(await resolveMediaSource(file(name)));
const decodedFrames = (name) =>
  ffmpeg(["-i", file(name), "-map", "0:v:0", "-vf", "scale=8:8,format=gray", "-fps_mode", "passthrough", "-f", "rawvideo", "pipe:1"]).length / 64;
const testsrc = (size, rate, seconds) => ["-f", "lavfi", "-i", `testsrc2=s=${size}:r=${rate}:d=${seconds}`];

async function assertListsEveryDecodedFrame(name) {
  const { timeline } = await probe(name);
  assert.equal(timeline.frameTimesSec.length, decodedFrames(name), name);
  timeline.frameTimesSec.forEach((time, i, all) => assert.ok(i === 0 || time >= all[i - 1], `${name} times ascend`));
  return timeline;
}

/** The reader picks frames by the listed times; here they must be the frames a plain decode gives. */
async function assertReaderGivesTheSameFrames(name) {
  const { framePts } = await probe(name);
  assert.ok(framePts, `${name}: stamps ascend`);
  const decoded = ffmpeg(["-i", file(name), "-map", "0:v:0", "-fps_mode", "passthrough", "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1"]);
  const size = 160 * 320 * 3;
  const reader = openSourceFrameReader((await resolveMediaSource(file(name))).input, [2, 3, framePts.length - 1], [], 160, 320, framePts);
  try {
    for (const i of [2, 3, framePts.length - 1]) {
      assert.ok((await reader.frame(i)).equals(decoded.subarray(i * size, (i + 1) * size)), `${name}: frame ${i}`);
    }
  } finally {
    await reader.close();
  }
}

async function render(name, screenClip = {}) {
  return renderVideo({
    scene: frontalScene({ resolution: { width: 180, height: 320 }, screenClip: { path: file(name), ...screenClip } }),
    outputPath: file(`${name}-out.mp4`),
    cacheDir: file("cache"),
  });
}

test("alt-ref packets in two-pass VP8 are not counted as frames", async () => {
  const pass = (n, output) => ffmpeg([
    ...testsrc("160x320", 30, 2), "-c:v", "libvpx", "-b:v", "200k", "-auto-alt-ref", "1", "-lag-in-frames", "25",
    "-pass", n, "-passlogfile", file("vp8"), ...output,
  ]);
  pass("1", ["-f", "null", "-"]);
  pass("2", [file("altref.webm")]);
  const timeline = await assertListsEveryDecodedFrame("altref.webm");
  assert.equal(timeline.frameTimesSec.length, 60);
  await render("altref.webm");
});

test("an MPEG-TS that starts between keyframes lists only the frames that decode", async () => {
  ffmpeg([...testsrc("160x320", 25, 3), "-c:v", "libx264", "-preset", "ultrafast", "-g", "25", file("whole.ts")]);
  const bytes = readFileSync(file("whole.ts"));
  writeFileSync(file("cut.ts"), bytes.subarray(Math.floor((bytes.length * 0.4) / 188) * 188));
  const timeline = await assertListsEveryDecodedFrame("cut.ts");
  assert.ok(timeline.frameTimesSec.length < 75);
  await render("cut.ts");
});

test("files without packet timestamps are read: raw H.264, AVI and MPEG-PS with B-frames", async () => {
  const x264 = [...testsrc("160x320", 10, 1), "-c:v", "libx264", "-bf", "2", "-pix_fmt", "yuv420p"];
  ffmpeg([...x264, "-f", "h264", file("raw.h264")]);
  ffmpeg([...x264, file("b.avi")]);
  ffmpeg([...testsrc("160x320", 25, 1), "-c:v", "mpeg2video", "-bf", "2", file("b.mpg")]);
  for (const name of ["raw.h264", "b.avi", "b.mpg"]) {
    await assertListsEveryDecodedFrame(name);
    await render(name);
    await assertReaderGivesTheSameFrames(name);
  }
});

test("one-frame clips and a constant 1 fps recording raise no hold or VFR warning", async () => {
  ffmpeg([...testsrc("160x320", 10, 0.1), "-frames:v", "1", file("one.gif")]);
  ffmpeg([...testsrc("160x320", 10, 0.1), "-frames:v", "1", "-c:v", "libx264", "-pix_fmt", "yuv420p", file("one.mp4")]);
  ffmpeg([...testsrc("160x320", 1, 3), "-c:v", "libx264", "-pix_fmt", "yuv420p", file("slow.mkv")]);
  for (const name of ["one.gif", "one.mp4", "slow.mkv"]) {
    const { warningDetails } = await render(name, { endBehavior: "error" });
    const timing = warningDetails.map((w) => w.code).filter((code) => code === "CLIP_VFR" || code === "CLIP_HELD_LAST_FRAME");
    assert.deepEqual(timing, [], name);
  }
});
