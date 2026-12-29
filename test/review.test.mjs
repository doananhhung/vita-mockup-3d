// What an author gets to see before a render: the exact length, the frames that matter, and what the shots share.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { critiqueScene, normalizeScene, probeSceneFrame, renderContactSheet, renderPreview, renderVideo, validateSceneAny } from "../dist/index.js";
import { findKeyMoments } from "../dist/director/key-moments.js";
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

test("small changes that were named come first, and what has no picture is listed", async () => {
  // Three large changes and two small switches in one shot.
  const busy = path.join(dir, "busy.mp4");
  const inside = (x, y, a, b, w, h) => x >= a && x < a + w && y >= b && y < b + h;
  const steps = [[45, [150, 300, 12, 12]], [65, [150, 340, 12, 12]], [10, [0, 40, 180, 60]], [25, [0, 110, 180, 60]], [85, [0, 180, 180, 60]]];
  makeClip(busy, { width: 180, height: 390, frames: 100, paint: (k, x, y) => (steps.some(([at, box]) => k >= at && inside(x, y, ...box)) ? [20, 150, 80] : ((x >> 3) + (y >> 3)) % 2 ? [225, 225, 225] : [240, 240, 240]) });
  const shots = [phone("s", { durationSec: 10, screenSegment: { path: busy } })];
  const sheet = async (extra) => {
    const { keyMoments, keyMomentsLeftOut: leftOut = [] } = await renderContactSheet({ scene: make(shots, extra), outputPath: path.join(dir, "busy.png"), cellWidth: 120, overwrite: true, keyMoments: true });
    return { shown: keyMoments.flatMap(({ why }) => why), leftOut };
  };
  const unnamed = await sheet({});
  assert.deepEqual(unnamed.leftOut.map(({ timeSec, shotId, why, declared }) => [Math.floor(timeSec), shotId, why, declared]), [[4, "s", ["app: change-3"], false], [6, "s", ["app: change-4"], false]]);
  const moments = [{ id: "a", kind: "result", startSec: 4.5, rect: [150, 300, 12, 12] }, { id: "b", kind: "result", startSec: 6.5, rect: [150, 340, 12, 12] }];
  const scene = { recordings: [{ path: busy, moments }] };
  const named = await sheet(scene);
  for (const why of ["result: a", "result: b", "app: change-3", "app: change-4"]) assert.ok(named.shown.includes(why), why);
  assert.deepEqual(named.leftOut, []);

  // What the command prints first says how to see the rest.
  const file = path.join(dir, "busy.json");
  writeFileSync(file, JSON.stringify(make(shots)));
  const cli = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../dist/cli.js");
  const out = execFileSync(process.execPath, [cli, "contact-sheet", "--scene", file, "--out", path.join(dir, "busy-cli.png"), "--key-moments", "--cell-width", "120", "--overwrite"], { encoding: "utf8" });
  const [first] = Object.keys(JSON.parse(out));
  assert.equal(first, "notOnSheet");
  assert.match(JSON.parse(out).notOnSheet.toSee, /probe --scene .* --time/);
});

test("more named moments than pictures: the sheet stays at 30 and names every one that is missing", () => {
  const timeline = normalizeScene(make([{ id: "long", kind: "graphic", durationSec: 40 }]));
  const sightings = Array.from({ length: 36 }, (_, i) => ({ recording: "r.mp4", momentId: `m${i}`, kind: "result", shownSec: 1, readableSec: 1, shots: [{ shotId: "long", deviceId: "primary", fromSec: i + 1, toSec: i + 2 }] }));
  const { moments, leftOut } = findKeyMoments(timeline, new Map(), sightings);
  assert.equal(moments.length, 30);
  assert.ok(moments.every(({ why }) => why[0].startsWith("result: ")));
  const missing = leftOut.filter(({ declared }) => declared).flatMap(({ why }) => why);
  assert.deepEqual(missing, ["m30", "m31", "m32", "m33", "m34", "m35"].map((id) => `result: ${id}`));
  assert.deepEqual(leftOut.filter(({ declared }) => !declared).flatMap(({ why }) => why), ["start", "end"]);
});

test("a still inside a transition says that it draws only one of two shots", async () => {
  const flat = (id, extra) => ({ id, kind: "graphic", durationSec: 1, ...extra });
  const scene = make([flat("a"), flat("b", { transitionIn: { type: "crossfade", durationSec: 0.4 } }), flat("c", { transitionIn: { type: "slide_up", durationSec: 0.4 } })]);
  const at = async (timeSec) => (await probeSceneFrame({ scene, outputPath: path.join(dir, "probe.png"), overwrite: true, timeSec })).warnings?.[0];
  assert.match(await at(0.8), /crossfade from "a" to "b", and only "b" is drawn.*--key-moments draws both/);
  assert.match(await at(1.4), /slide_up from "b" to "c".*look at a render/);
  assert.equal(await at(1.1), undefined);
  const { warnings } = await renderPreview({ scene, outputPath: path.join(dir, "preview.png"), overwrite: true, frameIndex: 24 });
  assert.match(warnings.at(-1), /only "b" is drawn/);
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
