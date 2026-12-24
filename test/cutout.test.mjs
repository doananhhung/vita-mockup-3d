import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { cutOut } from "../dist/index.js";
import { ffmpeg, freshDir, makeClip } from "./helpers.mjs";

const dir = freshDir("cutout");
// Red for 5 frames, then blue. A green block at x 40..79, y 20..59.
const clip = makeClip(path.join(dir, "clip.mp4"), {
  width: 120, height: 80, frames: 10,
  paint: (k, x, y) => (x >= 40 && x < 80 && y >= 20 && y < 60 ? [30, 160, 40] : k < 5 ? [200, 30, 30] : [30, 40, 200]),
});
const near = (actual, wanted) => assert.ok(wanted.every((v, i) => Math.abs(v - actual[i]) < 12), `${actual} is not ${wanted}`);

test("cuts the asked part at the asked time, with round transparent corners", async () => {
  const outputPath = path.join(dir, "card.png");
  const result = await cutOut({ clipPath: clip, outputPath, rect: [30, 10, 60, 60], timeSec: 0.7, radiusPx: 12 });
  assert.deepEqual([result.width, result.height], [60, 60]);
  const rgba = ffmpeg(["-i", outputPath, "-f", "rawvideo", "-pix_fmt", "rgba", "pipe:1"]);
  const at = (x, y) => [...rgba.subarray((y * 60 + x) * 4, (y * 60 + x) * 4 + 4)];
  near(at(30, 30), [30, 160, 40, 255]);
  near(at(4, 30), [30, 40, 200, 255]);
  for (const [x, y] of [[0, 0], [59, 0], [0, 59], [59, 59]]) assert.equal(at(x, y)[3], 0);
});

test("refuses a part or a time outside the recording, and an existing file", async () => {
  const rect = [0, 0, 60, 60];
  await assert.rejects(cutOut({ clipPath: clip, outputPath: path.join(dir, "a.png"), rect: [100, 0, 60, 60] }), /inside the 120x80 recording/);
  await assert.rejects(cutOut({ clipPath: clip, outputPath: path.join(dir, "a.png"), rect, timeSec: 5 }), /not in the recording/);
  await assert.rejects(cutOut({ clipPath: clip, outputPath: path.join(dir, "card.png"), rect }), /exist/);
});
