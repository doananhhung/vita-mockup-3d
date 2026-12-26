// What was approved stays as it was, whatever the scene calls its parts, and can be brought back.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { copyFileSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { approveScene, compareWithApproval, keepApprovedFiles, parseApprovalParts, restoreApproved } from "../dist/index.js";
import { ffmpeg, freshDir } from "./helpers.mjs";

const dir = freshDir("approved");
const file = (name) => path.join(dir, name).replaceAll("\\", "/");
const picture = (name, colour) => {
  ffmpeg(["-f", "lavfi", "-i", `color=c=${colour}:s=80x40`, "-frames:v", "1", file(name)]);
  return file(name);
};
const app = picture("app.png", "green");
const base = { schemaVersion: "2.0", deviceId: "iphone-18-pro-max", resolution: { width: 270, height: 480 }, fps: 10, background: { type: "solid", rgb: [20, 60, 40] } };
const shot = (id, extra = {}) => ({ id, durationSec: 1, motion: { preset: "gentle_float", yawStartDeg: 0, yawEndDeg: 0 }, screenSegment: { path: app }, ...extra });
const text = (id, extra = {}) => ({ id, kind: "headline", text: id, slot: "top_safe", startSec: 0, endSec: 2, ...extra });

/** Compares an edit of `scene` with its approval, in the short form [ok, changed parts, paths]. */
async function judge(scene, edit, allow = []) {
  const approval = JSON.parse(JSON.stringify(await approveScene(scene)));
  const next = structuredClone(scene);
  edit(next);
  const report = await compareWithApproval(approval, next, parseApprovalParts(allow));
  return [report.ok, report.changedParts, [...report.notAllowed, ...report.allowedChanges].map((change) => change.path)];
}

test("a shot may be called like a field without hiding its changes", async () => {
  for (const id of ["demo", "background", "action", "recordings", "moments", "a.b", "constructor"]) {
    const [ok, parts] = await judge({ ...base, shots: [shot(id)] }, (next) => { next.shots[0].motion.yawStartDeg = 60; }, ["background", "recording"]);
    assert.deepEqual([ok, parts], [false, ["camera"]], id);
  }
});

test("ids with dots do not stand for each other", async () => {
  const scene = { ...base, shots: [shot("a"), shot("a.motion"), shot("b")] };
  const [ok, parts, paths] = await judge(scene, (next) => { next.shots[1].motion.yawEndDeg = 30; });
  assert.deepEqual([ok, parts], [false, ["camera"]]);
  assert.ok(paths.every((where) => where.startsWith("shots.a.motion.")), paths.join());
});

test("texts that change places are seen, texts that never meet may change their order in the file", async () => {
  const stacked = { ...base, shots: [shot("one", { durationSec: 2 })], overlays: [text("red"), text("blue")] };
  const swap = (next) => next.overlays.reverse();
  const [ok, parts, paths] = await judge(stacked, swap, ["copy", "background"]);
  assert.deepEqual([ok, parts], [false, ["text_style"]]);
  assert.ok(paths.includes("overlays (order)"));
  assert.deepEqual((await judge(stacked, swap, ["text_style"]))[0], true);
  const apart = { ...stacked, overlays: [text("red", { endSec: 1 }), text("blue", { startSec: 1 })] };
  assert.deepEqual(await judge(apart, swap), [true, [], []]);
});

test("a neighbour that a longer text pushes away is reported", async () => {
  const scene = { ...base, shots: [shot("one", { durationSec: 2 })], overlays: [text("title"), text("below", { kind: "subheadline", text: "Nobody touched this" })] };
  const longer = (next) => { next.overlays[0].text = "A title that needs a second and even a third line now"; };
  const [ok, parts, paths] = await judge(scene, longer, ["copy@title"]);
  assert.deepEqual([ok, parts], [false, ["copy", "text_style"]]);
  assert.ok(paths.includes("overlays.below (place)"), paths.join());
  assert.equal((await judge(scene, longer, ["copy@title", "text_style@below"]))[0], true);
});

test("an allowance for one text or shot does not cover another", async () => {
  const scene = { ...base, shots: [shot("one"), shot("two")], overlays: [text("title", { endSec: 1 }), text("cta", { startSec: 1.1 })] };
  const both = (next) => { next.overlays[0].text = "New"; next.overlays[1].text = "Buy"; };
  assert.equal((await judge(scene, (next) => { next.overlays[1].text = "Buy"; }, ["copy@cta"]))[0], true);
  assert.equal((await judge(scene, both, ["copy@cta"]))[0], false);
  assert.equal((await judge(scene, (next) => { next.shots[1].background = { type: "solid", rgb: [90, 0, 0] }; }, ["background@two"]))[0], true);
  assert.equal((await judge(scene, (next) => { next.background = { type: "solid", rgb: [90, 0, 0] }; }, ["background@two"]))[0], false);
  await assert.rejects(judge(scene, () => {}, ["copy@ctaa"]), /cta/);
  assert.throws(() => parseApprovalParts(["copy@"]), /names no id/);
});

test("shots, phones and texts that are added, removed or moved are named as such", async () => {
  const scene = { ...base, shots: [shot("one"), shot("two"), shot("three")], overlays: [text("title", { endSec: 1 })] };
  const parts = async (edit) => { const [ok, changed] = await judge(scene, edit, ["copy", "camera", "background", "recording", "timing", "light", "device"]); return [ok, changed]; };
  assert.deepEqual(await parts((next) => next.shots.splice(1, 1)), [false, ["shots", "timing"]]);
  assert.deepEqual(await parts((next) => next.shots.push(shot("four"))), [false, ["shots", "timing"]]);
  assert.equal((await parts((next) => next.shots.reverse()))[1].includes("shots"), true);
  const pair = { ...base, shots: [{ id: "pair", durationSec: 1, devices: [{ id: "left", zIndex: 0 }, { id: "right", zIndex: 0 }] }] };
  assert.deepEqual((await judge(pair, (next) => next.shots[0].devices.reverse(), ["camera"])).slice(0, 2), [false, ["device"]]);
  assert.deepEqual((await judge(pair, (next) => next.shots[0].devices.pop(), ["camera"])).slice(0, 2), [false, ["device"]]);
});

test("asking for less is a change of its own", async () => {
  const moments = [{ id: "typing", kind: "action", startSec: 0, endSec: 0.5, rect: [0, 0, 40, 20] }, { id: "saved", kind: "result", startSec: 0.5, rect: [0, 0, 80, 40], minVisibleSec: 2 }];
  const scene = { ...base, purpose: "feature_demo", shots: [shot("one")], recordings: [{ path: app, moments }] };
  for (const [name, edit] of [
    ["less time", (next) => { next.recordings[0].moments[1].minVisibleSec = 1; }],
    ["no result", (next) => { next.recordings[0].moments.pop(); }],
    ["another purpose", (next) => { next.purpose = "mood"; }],
  ]) {
    const [ok, parts] = await judge(scene, edit, ["recording", "copy", "timing"]);
    assert.deepEqual([ok, parts], [false, ["requirements"]], name);
  }
  assert.deepEqual((await judge(scene, (next) => { next.recordings[0].moments[1].startSec = 0.7; }, ["recording"])).slice(0, 2), [true, ["recording"]]);
});

test("the content of a file counts, not its name", async () => {
  const card = picture("card.png", "red");
  copyFileSync(card, file("copy.png"));
  const scene = { ...base, shots: [shot("one")], overlays: [{ id: "card", kind: "logo", imagePath: card, startSec: 0, endSec: 1 }] };
  assert.deepEqual(await judge(scene, (next) => { next.overlays[0].imagePath = file("copy.png"); }), [true, [], []]);
  const approval = await approveScene(scene);
  picture("card.png", "blue");
  assert.deepEqual((await compareWithApproval(approval, scene)).changedParts, ["copy"]);
});

test("no value of a resolved scene can change unseen", async () => {
  const scene = {
    ...base, purpose: "brand", safeZone: "tiktok",
    shots: [shot("one", { lighting: { preset: "studio_bright" }, background: { type: "linear_gradient", topRgb: [1, 2, 3], bottomRgb: [4, 5, 6] } }), shot("two", { transitionIn: { type: "crossfade", durationSec: 0.3 } })],
    overlays: [text("title", { glow: { colorRgb: [255, 0, 0], radiusPx: 4 } }), { id: "cta", kind: "cta_pill", text: "Buy", slot: "bottom_safe", startSec: 0.5, endSec: 1.5 }],
    recordings: [{ path: app, moments: [{ id: "saved", kind: "result", startSec: 0, rect: [0, 0, 80, 40] }] }],
  };
  const approval = JSON.parse(JSON.stringify(await approveScene(scene)));
  const leaves = [];
  const walk = (value, at) => {
    if (value !== null && typeof value === "object") for (const key of Object.keys(value)) walk(value[key], [...at, key]);
    else leaves.push(at);
  };
  walk(approval.resolved, []);
  assert.ok(leaves.length > 100, String(leaves.length));
  const unseen = [];
  // The approved side is changed, which is the same difference and needs no valid scene.
  for (const at of leaves) {
    const other = structuredClone(approval);
    const owner = at.slice(0, -1).reduce((value, key) => value[key], other.resolved);
    const was = owner[at.at(-1)];
    owner[at.at(-1)] = typeof was === "number" ? was + 7 : typeof was === "boolean" ? !was : `${was}x`;
    const report = await compareWithApproval(other, scene);
    if (report.ok) unseen.push(at.join("."));
    if (report.changedParts.includes("other") && at[0] !== "schemaVersion") unseen.push(`${at.join(".")} has no part`);
  }
  assert.deepEqual(unseen, []);
});

test("a change made by another package is told from an edit, and an old approval says so", async () => {
  const scene = { ...base, shots: [shot("one")] };
  const approval = JSON.parse(JSON.stringify(await approveScene(scene)));
  assert.equal((await compareWithApproval(approval, scene)).sameBuild, true);
  const older = structuredClone(approval);
  older.build.fingerprint = "0".repeat(64);
  older.resolved.shots[0].devices[0].motion.yawEndDeg = 12;
  const edited = structuredClone(scene);
  edited.background.rgb = [1, 1, 1];
  const report = await compareWithApproval(older, edited);
  assert.equal(report.sameBuild, false);
  assert.deepEqual(report.notAllowed.filter((change) => change.cause === "package").map((change) => change.part), ["camera"]);
  assert.ok(report.notAllowed.some((change) => change.part === "background" && !change.cause));
  // As 2.3.1 wrote it.
  const { build, places, ...plain } = approval;
  assert.deepEqual([(await compareWithApproval(plain, scene)).ok, (await compareWithApproval(plain, scene)).sameBuild], [true, "unknown"]);
});

test("an approved version comes back with its files after they were replaced and lost", async () => {
  const [card, logo] = [picture("card2.png", "red"), picture("logo.png", "yellow")];
  const scene = { ...base, shots: [shot("one")], overlays: [card, logo].map((imagePath, i) => ({ id: `p${i}`, kind: "logo", imagePath, startSec: 0, endSec: 1 })) };
  const approval = await approveScene(scene);
  assert.equal((await keepApprovedFiles(approval, file("kept"))).files, 3);
  assert.deepEqual((await restoreApproved(approval)).replaced, []);
  picture("card2.png", "blue");
  rmSync(logo);
  await assert.rejects(restoreApproved(approval), /card2\.png.*logo\.png|logo\.png.*card2\.png/s);
  await assert.rejects(keepApprovedFiles(approval, file("kept2")), /not the file that was approved/);
  const restored = await restoreApproved(approval, file("kept"));
  assert.deepEqual(restored.replaced.map(({ path: where }) => path.basename(where)).sort(), ["card2.png", "logo.png"]);
  const hash = (name) => createHash("sha256").update(readFileSync(name)).digest("hex");
  assert.equal(hash(restored.scene.overlays[0].imagePath), approval.files[card]);
  assert.deepEqual((await compareWithApproval(approval, restored.scene)).ok, true);
  writeFileSync(restored.replaced[0].kept, "broken");
  await assert.rejects(restoreApproved(approval, file("kept")), /has no copy/);
});
