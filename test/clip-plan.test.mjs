// Exact boundaries of the two pure mappings: output frame -> source frame, and source -> screen.
import assert from "node:assert/strict";
import { test } from "node:test";
import { fitClip, mapOutputFrame, resolveClipRange, screenTextureSize, sourceIndexAt } from "../dist/index.js";
import { isVariableFrameRate, planClip, screenFilters } from "../dist/media/clip.js";

const timeline = (times, endSec, still = false) => ({ frameTimesSec: times, endSec, still });
const cfr = (fps, count) => timeline(Array.from({ length: count }, (_, i) => i / fps), count / fps);
const map = (source, options, fps, total) => {
  const range = resolveClipRange(options, source, total / fps);
  return Array.from({ length: total }, (_, i) => mapOutputFrame(i, fps, source, range));
};
const indices = (frames) => frames.map((f) => f.sourceIndex);
const holds = (frames) => frames.map((f) => f.hold?.[0] ?? ".").join("");

test("an equal-length clip maps one to one and holds nothing", () => {
  const frames = map(cfr(10, 10), {}, 10, 10);
  assert.deepEqual(indices(frames), [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  assert.equal(holds(frames), "..........");
});

test("the first output frame past the end of the clip is held", () => {
  const frames = map(cfr(10, 10), {}, 10, 13);
  assert.deepEqual(indices(frames).slice(9), [9, 9, 9, 9]);
  assert.equal(holds(frames), "..........aaa");
});

test("sourceStartSec and sourceEndSec select a range with an exclusive end", () => {
  const frames = map(cfr(10, 30), { sourceStartSec: 1, sourceEndSec: 1.5 }, 10, 7);
  assert.deepEqual(indices(frames), [10, 11, 12, 13, 14, 14, 14]);
  assert.equal(holds(frames), ".....aa");
});

test("a start between two frames shows the frame already on screen", () => {
  assert.equal(map(cfr(10, 30), { sourceStartSec: 1.05 }, 10, 3)[0].sourceIndex, 10);
});

test("playAtSec between output frames holds the first frame until it is reached", () => {
  const frames = map(cfr(10, 30), { sourceStartSec: 1, playAtSec: 0.25 }, 10, 6);
  assert.deepEqual(indices(frames), [10, 10, 10, 10, 11, 12]);
  assert.equal(holds(frames), "bbb...");
});

test("a range within one source frame shows only that frame", () => {
  const frames = map(cfr(10, 30), { sourceStartSec: 0.52, sourceEndSec: 0.56 }, 30, 4);
  assert.deepEqual(indices(frames), [5, 5, 5, 5]);
});

test("a non-integer source frame rate drops and repeats at the right output frames", () => {
  const ntsc = timeline(Array.from({ length: 60 }, (_, i) => (i * 1001) / 30000), (60 * 1001) / 30000);
  const frames = map(ntsc, {}, 30, 60);
  // Source frame i starts at i * 33.37 ms. The 1 ms tolerance keeps them in step for the first 30
  // output frames; after that the output shows the frame actually on screen, one behind.
  indices(frames).forEach((index, i) => {
    if (i < 30) assert.equal(index, i);
    if (i > 31) assert.equal(index, i - 1);
  });
});

test("60 fps source into 30 fps output takes every other frame", () => {
  assert.deepEqual(indices(map(cfr(60, 12), {}, 30, 6)), [0, 2, 4, 6, 8, 10]);
});

test("millisecond-rounded timestamps do not stutter", () => {
  const webm = timeline([0, 0.033, 0.067, 0.1, 0.133, 0.167], 0.2);
  assert.deepEqual(indices(map(webm, {}, 30, 6)), [0, 1, 2, 3, 4, 5]);
});

test("a variable frame rate recording shows what was on screen at each time", () => {
  const vfr = timeline([0, 0.05, 1.2, 1.25], 2);
  const frames = map(vfr, {}, 10, 20);
  assert.deepEqual(indices(frames), [0, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 2, 3, 3, 3, 3, 3, 3, 3]);
  assert.equal(holds(frames), "....................", "the last frame lasts until endSec");
  assert.equal(isVariableFrameRate(vfr.frameTimesSec), true);
  assert.equal(isVariableFrameRate([0, 0.033, 0.067, 0.1]), false);
});

test("sourceIndexAt clamps to the first and last frame", () => {
  assert.equal(sourceIndexAt([0, 1, 2], -5), 0);
  assert.equal(sourceIndexAt([0, 1, 2], 1), 1);
  assert.equal(sourceIndexAt([0, 1, 2], 99), 2);
});

test("impossible ranges name the field, the value and the fix", () => {
  const source = cfr(10, 30);
  assert.throws(() => resolveClipRange({ sourceStartSec: 3 }, source, 1), /screenClip\.sourceStartSec \(3\).*below 3\.000/);
  assert.throws(() => resolveClipRange({ sourceEndSec: 4 }, source, 1), /screenClip\.sourceEndSec \(4\).*at most 3\.000/);
  assert.throws(() => resolveClipRange({ sourceStartSec: 2, sourceEndSec: 1 }, source, 1), /greater than sourceStartSec \(2\)/);
  assert.throws(() => resolveClipRange({ playAtSec: 1 }, source, 1), /screenClip\.playAtSec \(1\).*below 1\.000/);
  assert.throws(() => resolveClipRange({ playAtSec: 0.5 }, timeline([0], 0, true), 1), /still image/);
});

const screen = 0.5;
const texture = { width: 100, height: 200 };

test("contain keeps the whole clip, centred, and pads the rest", () => {
  const wide = fitClip({ width: 200, height: 100 }, screen, texture, "contain");
  assert.deepEqual(wide.screenRect, { x: 0, y: 75, width: 100, height: 50 });
  assert.deepEqual(wide.visibleSource, { x: 0, y: 0, width: 200, height: 100 });
  const tall = fitClip({ width: 100, height: 400 }, screen, texture, "contain");
  assert.deepEqual(tall.screenRect, { x: 25, y: 0, width: 50, height: 200 });
});

test("cover fills the screen and crops the source centrally", () => {
  const wide = fitClip({ width: 200, height: 100 }, screen, texture, "cover");
  assert.deepEqual(wide.screenRect, { x: 0, y: 0, width: 100, height: 200 });
  assert.deepEqual(wide.visibleSource, { x: 75, y: 0, width: 50, height: 100 });
  const tall = fitClip({ width: 100, height: 400 }, screen, texture, "cover");
  assert.deepEqual(tall.visibleSource, { x: 0, y: 100, width: 100, height: 200 });
});

test("a clip with the screen's aspect needs no crop or pad filter", () => {
  const same = fitClip({ width: 500, height: 1000 }, screen, texture, "contain");
  assert.deepEqual(screenFilters(same, [0, 0, 0]).filter((f) => /^(crop|pad)/.test(f)), []);
  assert.equal(screenTextureSize(0.462759, 720, 1170).width, 720);
  assert.equal(screenTextureSize(0.462759, 720, 100).width, 360);
});

test("plan warnings carry stable codes, and endBehavior error throws instead of holding", () => {
  const source = cfr(10, 30);
  const params = (options, total, fit = "contain") => ({
    options: { endBehavior: "hold", ...options },
    timeline: source,
    fit: fitClip({ width: 200, height: 100 }, screen, texture, fit),
    outputFps: 10,
    totalFrames: total,
  });
  const codes = (p) => planClip(p).warnings.map((w) => w.code);
  assert.deepEqual(codes(params({}, 30)), ["CLIP_PADDED"]);
  assert.deepEqual(codes(params({}, 30, "cover")), ["CLIP_CROPPED"]);
  assert.deepEqual(codes(params({}, 10)), ["CLIP_PADDED", "CLIP_SOURCE_TRUNCATED"]);
  assert.deepEqual(codes(params({}, 31)), ["CLIP_PADDED", "CLIP_HELD_LAST_FRAME"]);
  assert.throws(() => planClip(params({ endBehavior: "error" }, 31)), /endBehavior is "error".*1 of 31 output frames from 3\.000s/);
});

test("sound past the last frame extends the range, not the picture", () => {
  const source = { ...cfr(10, 20), mediaEndSec: 4 };
  const range = resolveClipRange({}, source, 4);
  assert.equal(range.sourceEndSec, 4);
  assert.deepEqual(mapOutputFrame(30, 10, source, range), { sourceIndex: 19, sourceTimeSec: 2, hold: "after" });
  assert.equal(resolveClipRange({ keepAudio: false }, source, 4).sourceEndSec, 2);
  assert.equal(resolveClipRange({ keepAudio: false, sourceEndSec: 4 }, source, 4).sourceEndSec, 4);
  assert.throws(() => resolveClipRange({ sourceEndSec: 4.1 }, source, 4), /past the end/);
});

test("a few milliseconds past the last frame are ignored by default", () => {
  const source = { ...cfr(10, 20), mediaEndSec: 2.05 };
  assert.equal(resolveClipRange({}, source, 2).sourceEndSec, 2);
  assert.equal(resolveClipRange({ sourceEndSec: 2.05 }, source, 2).sourceEndSec, 2.05);
});

test("bars of up to 2 px per side are cropped instead of padded and not reported", () => {
  const texture = { width: 360, height: 778 };
  const aspect = 360 / 778;
  // A recording 3 px short of the screen's shape in total.
  const hairline = fitClip({ width: 360, height: 775 }, aspect, texture, "contain");
  assert.deepEqual(hairline.screenRect, { x: 0, y: 0, ...texture });
  assert.ok(hairline.visibleSource.width < 360 && hairline.visibleSource.x > 0);
  const planned = planClip({ options: { endBehavior: "hold" }, timeline: cfr(10, 10), fit: hairline, outputFps: 10, totalFrames: 10 });
  assert.deepEqual(planned.warnings, []);
  const bars = fitClip({ width: 360, height: 760 }, aspect, texture, "contain");
  assert.equal(bars.screenRect.height, 760);
});
