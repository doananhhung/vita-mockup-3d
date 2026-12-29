// What an author gets to see before a render: the exact length, the frames that matter, and what the shots share.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { critiqueScene, normalizeScene, renderContactSheet, renderVideo, validateSceneAny } from "../dist/index.js";
import { freshDir, makeClip } from "./helpers.mjs";

const size = { width: 270, height: 480 };
const dir = freshDir("review");
const clip = path.join(dir, "app.mp4");
// A box switches from grey to green after a second.
makeClip(clip, { width: 180, height: 390, frames: 40, paint: (k, x, y) => (y > 200 && y < 240 && x > 30 && x < 150 ? (k >= 10 ? [30, 160, 80] : [150, 150, 150]) : ((x >> 3) + (y >> 3)) % 2 ? [225, 225, 225] : [240, 240, 240]) });
const phone = (id, extra = {}) => ({ id, durationSec: 1.5, viewport: { centerX: 0.5, centerY: 0.6, heightRatio: 0.7 }, motion: { preset: "hero_three_quarter" }, screenSegment: { path: clip }, ...extra });
const make = (shots, extra = {}) => ({ schemaVersion: "2.0", purpose: "device", resolution: size, background: { type: "solid", rgb: [190, 215, 225] }, shots, ...extra });
const codes = (report) => report.issues.map(({ code }) => code);

test("a length that was asked for is held to the frame, before anything is drawn", async () => {
  const fade = { type: "crossfade", durationSec: 0.4 };
  const shots = [{ id: "a", kind: "graphic", durationSec: 1 }, { id: "b", kind: "graphic", durationSec: 1, transitionIn: fade }];
  const report = await critiqueScene({ scene: make(shots, { targetDurationSec: 2 }) });
  assert.deepEqual(report.timing, { fps: 30, outputFrames: 48, outputDurationSec: 1.6, transitionOverlapFrames: 12, targetFrames: 60, differenceFrames: -12 });
  assert.equal(report.ok, false);
  const issue = report.issues.find(({ code }) => code === "DURATION_MISMATCH");
  assert.match(issue.suggestedFix, /Add 12 frames \(0\.4 s\)/);
  assert.match(issue.message, /overlap 12 frames/);

  const outputPath = path.join(dir, "long.mp4");
  await assert.rejects(renderVideo({ scene: make(shots, { targetDurationSec: 2 }), outputPath }), /DURATION_MISMATCH/);
  assert.equal(existsSync(outputPath), false);

  // One frame too many is wrong as well: 1.033 s are 31 frames.
  const oneMore = await critiqueScene({ scene: make([{ ...shots[0], durationSec: 1.033 }], { targetDurationSec: 1 }) });
  assert.match(oneMore.issues.find(({ code }) => code === "DURATION_MISMATCH").suggestedFix, /Take 1 frame \(/);
  const fixed = make([shots[0], { ...shots[1], durationSec: 1.4 }], { targetDurationSec: 2 });
  assert.ok(!codes(await critiqueScene({ scene: fixed })).includes("DURATION_MISMATCH"));
  const { timing, outputTotalFrames } = await renderVideo({ scene: fixed, outputPath, cacheDir: path.join(dir, "cache") });
  assert.equal(timing.differenceFrames, 0);
  assert.equal(outputTotalFrames, 60);
  assert.equal(normalizeScene(make(shots)).targetDurationSec, undefined);
});

test("key moments show both sides of each change, the middle of a fade, and what is on screen", async () => {
  const scene = make([
    phone("one", { emphasis: [{ id: "old", type: "ring", region: [0.15, 0.5, 0.7, 0.13], startSec: 0.2 }] }),
    phone("two", { viewport: { centerX: 0.3, centerY: 0.6, heightRatio: 0.9 }, screenSegment: { path: clip, startSec: 1.5 }, transitionIn: { type: "crossfade", durationSec: 0.4 } }),
    { id: "end", kind: "graphic", durationSec: 0.8 },
  ], { overlays: [{ id: "t", kind: "headline", slot: "top_safe", startSec: 0.7, endSec: 1.5, text: "New *title*" }] });
  const options = { scene, cellWidth: 120, overwrite: true };
  const sheet = await renderContactSheet({ ...options, outputPath: path.join(dir, "key.png"), keyMoments: true });
  const { keyMoments: moments } = sheet;
  assert.deepEqual(moments.map(({ frame }) => frame), sheet.sampledFrameIndices);
  assert.deepEqual([...moments].sort((a, b) => a.frame - b.frame), moments);
  assert.equal(moments[0].frame, 0);
  assert.equal(moments.at(-1).frame, 45 + 45 - 12 + 24 - 1);
  const at = (why) => moments.find((moment) => moment.why.includes(why)) ?? assert.fail(why);
  // The mismatch a person has to see: a new title while the ring is still on the old thing.
  assert.deepEqual([at("text t in").texts, at("text t in").effects], [["New *title*"], ["old"]]);
  assert.ok(moments.some(({ why }) => why.some((text) => text.startsWith("app: change-"))));
  assert.equal(at("before two").frame, 32);
  assert.equal(at("crossfade to two").frame, 39);
  assert.equal(at("two starts").frame, 45);
  assert.equal(at("before end").frame + 1, at("end starts").frame);
});

test("a contact sheet draws both shots of a crossfade", async () => {
  const { readImageRgba } = await import("../dist/render/overlay.js");
  const flat = (id, rgb, extra) => ({ id, kind: "graphic", durationSec: 1, background: { type: "solid", rgb }, ...extra });
  const scene = make([flat("a", [200, 0, 0]), flat("b", [0, 0, 200], { transitionIn: { type: "crossfade", durationSec: 0.99 } })]);
  const outputPath = path.join(dir, "fade.png");
  await renderContactSheet({ scene, outputPath, cols: 1, rows: 1, cellWidth: 120, gapPx: 0, overwrite: true });
  const { data } = await readImageRgba(outputPath);
  assert.ok(Math.abs(data[0] - 100) < 15 && Math.abs(data[2] - 100) < 15, `${data.slice(0, 3)}`);
});

test("turning the phone does not hide that every shot has the same layout, and it stays a note", async () => {
  const turned = (yaw) => ({ preset: "gentle_float", yawStartDeg: yaw, yawEndDeg: yaw });
  const same = await critiqueScene({ scene: make([phone("a", { motion: turned(-24) }), phone("b", { motion: turned(22) }), { id: "word", kind: "graphic", durationSec: 0.5 }, phone("c", { motion: turned(-22) })]) });
  assert.ok(!codes(same).includes("SAME_FRAMING"));
  assert.deepEqual(same.notes.map(({ code, shotIds }) => [code, shotIds]), [["SAME_LAYOUT", ["a", "b", "c"]]]);
  assert.match(same.notes[0].message, /only its angle changes/);
  assert.equal(same.warningCount + same.errorCount, same.issues.length);
  const varied = await critiqueScene({ scene: make([phone("a"), phone("b", { viewport: { centerX: 0.3, centerY: 0.7, heightRatio: 1.2 } }), phone("c")]) });
  assert.equal(varied.notes, undefined);
});

test("a fade between two places of the phone and an effect that is gone at once are named", async () => {
  const fade = { type: "crossfade", durationSec: 0.4 };
  const still = { preset: "gentle_float", yawStartDeg: 0, yawEndDeg: 0, floatAmplitude: 0 };
  const moved = make([phone("a", { motion: still }), phone("b", { motion: still, transitionIn: fade, viewport: { centerX: 0.25, centerY: 0.6, heightRatio: 1 } })]);
  assert.ok(codes(await critiqueScene({ scene: moved })).includes("PHONES_OVERLAP_IN_FADE"));
  const kept = make([phone("a", { motion: still }), phone("b", { motion: still, transitionIn: fade })]);
  assert.ok(!codes(await critiqueScene({ scene: kept })).includes("PHONES_OVERLAP_IN_FADE"));

  const ring = (extra) => ({ id: "r", type: "ring", region: [0.15, 0.5, 0.7, 0.13], startSec: 0.2, ...extra });
  const effects = async (emphasis) => codes(await critiqueScene({ scene: make([phone("a", { motion: still, emphasis })]) })).filter((code) => code === "EFFECT_TOO_SHORT").length;
  assert.equal(await effects([ring({ endSec: 0.6 })]), 1);
  assert.equal(await effects([ring({ endSec: 1.4 })]), 0);
  // One that takes over at the end of the shot belongs to the first.
  assert.equal(await effects([ring({}), ring({ id: "hold", startSec: 1.2, easeSec: 0 })]), 0);
});

test("messages name the field that has to change", async () => {
  const button = { id: "go", kind: "cta_pill", slot: "center", text: "Go", colorRgb: [250, 210, 60], accentRgb: [250, 210, 60] };
  const { issues } = await critiqueScene({ scene: make([{ id: "end", kind: "graphic", durationSec: 1 }], { overlays: [button] }) });
  const contrast = issues.find(({ code }) => code === "LOW_TEXT_CONTRAST");
  assert.match(contrast.message, /its own button \(accentRgb\)/);
  assert.match(contrast.suggestedFix, /accentRgb fills the button/);
  assert.throws(() => validateSceneAny(make([{ id: "end", kind: "graphic", durationSec: 1 }], { overlays: [{ id: "t", kind: "headline", text: "x", style: { colorRgb: [0, 0, 0] } }] })), /Unknown key "style"\. There is no such group: write its fields directly here/);
});
