// A source is its content: a file replaced under its old name, size and date is another file.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, statSync, utimesSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { hashRecording, renderVideo } from "../dist/index.js";
import { decodeFrames, freshDir, makeClip } from "./helpers.mjs";

const self = fileURLToPath(import.meta.url);
const [W, H] = [180, 320];
const pose = { deviceRotationDeg: [0, 0, 0], cameraPosition: [0, 0, 0.36], cameraTarget: [0, 0, 0] };
const sceneOf = (clip, extra = {}) => ({
  schemaVersion: "2.0", purpose: "device", resolution: { width: W, height: H }, fps: 10, shadow: { mode: "none" },
  shots: [{ id: "a", durationSec: 0.5, background: { type: "solid", rgb: [20, 20, 20] }, motion: { preset: "keyframes", floatAmplitude: 0, keyframes: [{ timeSec: 0, ...pose }, { timeSec: 0.5, ...pose }] }, screenSegment: { path: clip }, ...extra }],
});

/** Clips with the given pictures, made equally long with an empty box at the end. */
function equalClips(dir, paints) {
  const files = paints.map((paint, i) => {
    makeClip(path.join(dir, `${i}.mp4`), { width: W, height: 390, frames: 20, paint });
    return readFileSync(path.join(dir, `${i}.mp4`));
  });
  const size = Math.max(...files.map((file) => file.length)) + 16;
  return files.map((file) => {
    const box = Buffer.alloc(size - file.length);
    box.writeUInt32BE(box.length, 0);
    box.write("free", 4);
    return Buffer.concat([file, box]);
  });
}
const put = (file, bytes) => {
  writeFileSync(file, bytes);
  utimesSync(file, 1_700_000_000, 1_700_000_000);
};
const count = (frame, match) => {
  let n = 0;
  for (let i = 0; i < frame.length; i += 3) if (match(frame[i], frame[i + 1], frame[i + 2])) n++;
  return n;
};
const isRed = (r, _g, b) => r > b + 80;
const isBlue = (r, _g, b) => b > r + 80;

// Run by the test below as a second program.
if (process.argv[2] === "render") {
  const [clip, out, cacheDir] = process.argv.slice(3);
  await renderVideo({ scene: sceneOf(clip), outputPath: out, cacheDir });
  process.exit();
}

test("another program with the same cache sees a clip replaced under its old name, size and date", () => {
  const dir = freshDir("identity-two");
  const [red, blue] = equalClips(dir, [[200, 40, 40], [40, 60, 200]].map((c) => (_k, x, y) => (((x >> 4) + (y >> 4)) % 2 ? c : [240, 240, 240])));
  const clip = path.join(dir, "app.mp4");
  const run = (bytes, name) => {
    put(clip, bytes);
    const out = path.join(dir, name);
    execFileSync(process.execPath, [self, "render", clip, out, path.join(dir, "cache")], { stdio: "pipe" });
    return decodeFrames(out, W, H)[2];
  };
  const first = run(red, "red.mp4");
  assert.equal(statSync(clip).size, blue.length);
  const second = run(blue, "blue.mp4");
  assert.ok(count(first, isRed) > 500 && count(first, isBlue) === 0);
  assert.ok(count(second, isBlue) > 500 && count(second, isRed) === 0, "the old recording is not reused");
});

test("one program follows, draws and caches the new content of a replaced clip", async () => {
  const dir = freshDir("identity-one");
  // A block with a pattern that can be followed. It lies lower in the second clip.
  const block = (top) => (_k, x, y) => (y >= top && y < top + 60 && x > 20 && x < 160 ? ((x * 7 + (y - top) * 13) % 29 < 14 ? [30, 30, 30] : [200, 200, 200]) : [240, 240, 240]);
  const clips = equalClips(dir, [block(100), block(220)]);
  const clip = path.join(dir, "app.mp4");
  const video = async (bytes, region, name, runtime = {}) => {
    put(clip, bytes);
    const emphasis = [{ id: "r", type: "ring", region, colorRgb: [255, 0, 0], widthPx: 20, easeSec: 0, motion: "fade", follow: { atSec: 0.1 } }];
    const out = path.join(dir, name);
    await renderVideo({ scene: sceneOf(clip, { emphasis }), outputPath: out, cacheDir: path.join(dir, "cache"), runtime });
    const frame = decodeFrames(out, W, H)[2];
    const rows = [];
    for (let i = 0; i < frame.length; i += 3) if (frame[i] > 180 && frame[i + 1] < 90 && frame[i + 2] < 90) rows.push(Math.floor(i / 3 / W));
    return (Math.min(...rows) + Math.max(...rows)) / 2;
  };
  const region = [0.1, 100 / 390, 0.8, 60 / 390];
  const before = await video(clips[0], region, "a.mp4");
  assert.notEqual(await hashRecording(clip), undefined);
  await video(clips[1], [0.1, 220 / 390, 0.8, 60 / 390], "b.mp4");
  const again = await video(clips[0], region, "c.mp4");
  assert.ok(Math.abs(before - again) < 1.5);
  put(clip, clips[1]);
  const moved = await video(clips[1], [0.1, 220 / 390, 0.8, 60 / 390], "d.mp4", { enableStep2Cache: false });
  assert.ok(moved > before + 30, `the ring stayed at ${before}, now ${moved}`);
});

test("a background picture is told apart by its content", async () => {
  const dir = freshDir("identity-picture");
  const picture = path.join(dir, "bg.png");
  const paint = (hex) => {
    execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", `color=c=${hex}:s=${W}x${H}`, "-frames:v", "1", picture]);
    // Bytes after the end of a PNG are ignored.
    const file = readFileSync(picture);
    put(picture, Buffer.concat([file, Buffer.alloc(4096 - file.length)]));
  };
  const render = async (name) => {
    const out = path.join(dir, name);
    await renderVideo({ scene: { ...sceneOf("unused"), shots: [{ id: "g", kind: "graphic", durationSec: 0.3, background: { type: "image", path: picture } }] }, outputPath: out, cacheDir: path.join(dir, "cache") });
    return decodeFrames(out, W, H)[1];
  };
  paint("0xc02020");
  const red = await render("red.mp4");
  paint("0x2020c0");
  const blue = await render("blue.mp4");
  assert.ok(count(red, isRed) > 50_000 && count(blue, isBlue) > 50_000);
});
