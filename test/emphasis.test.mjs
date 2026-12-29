// Rings and cards that stay on the recording: where they are, what is refused, and what an edit draws again.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { before, test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  analyzeRecording, approveScene, compareWithApproval, critiqueScene, diffScenes, draftFromRecording, normalizeScene, previewSequence,
  reformatScene, renderPreview, renderVideo, swapRecording, validateSceneAny, validateSequence,
} from "../dist/index.js";
import { checkEmphasis } from "../dist/render/card-check.js";
import { resolveRuntimeConfig } from "../dist/config.js";
import { splitAtCuts } from "../dist/render/parts.js";
import { decodeFrames, ffmpeg, freshDir, makeClip } from "./helpers.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const dir = freshDir("emphasis");
const file = (name) => path.join(dir, name);
const [W, H] = [180, 390];
const app = file("app.mp4"), scroll = file("scroll.mp4"), small = { width: 360, height: 640 };

/** A green control on a grey page. */
const CONTROL = [0.55, 0.5, 0.25, 0.06];
const inside = (x, y, [rx, ry, rw, rh]) => x >= rx * W && x < (rx + rw) * W && y >= ry * H && y < (ry + rh) * H;
/** Repeatable noise, so that every row of the scrolling page looks different. */
const noise = (n) => { const v = Math.sin(n * 127.1) * 43758.5453; return v - Math.floor(v); };

before(() => {
  makeClip(app, { width: W, height: H, frames: 30, paint: (_, x, y) => (inside(x, y, CONTROL) ? [0, 200, 60] : [150, 150, 150]) });
  // Moves up by 6 pixels a frame.
  makeClip(scroll, { width: W, height: H, frames: 30, paint: (k, x, y) => {
    const row = y + 6 * k;
    const v = noise(Math.floor(x / 9) + 57 * Math.floor(row / 5)) > 0.55 ? 30 : 225;
    return [v, v, v];
  } });
});

const pose = (yaw, extra = {}) => ({ deviceRotationDeg: [0, yaw, 0], cameraPosition: [0, 0, 0.36], cameraTarget: [0, 0, 0], ...extra });
const still = (yaw = 0, extra) => ({ preset: "keyframes", floatAmplitude: 0, keyframes: [{ timeSec: 0, ...pose(yaw, extra) }, { timeSec: 1, ...pose(yaw, extra) }] });
const base = { schemaVersion: "2.0", purpose: "device", resolution: small, fps: 10, shadow: { mode: "none" }, glassReflectionIntensity: 0, background: { type: "solid", rgb: [40, 40, 90] } };
const shot = (emphasis, extra = {}) => ({ id: "a", durationSec: 1, motion: still(), screenSegment: { path: app }, emphasis, ...extra });
const ring = (extra = {}) => ({ id: "r", type: "ring", region: CONTROL, colorRgb: [255, 0, 255], motion: "fade", easeSec: 0, glow: 0, ...extra });
const card = (extra = {}) => ({ id: "k", type: "card", region: [0.1, 0.45, 0.8, 0.15], width: 0.7, easeSec: 0.1, ...extra });
const issuesOf = (scene) => checkEmphasis(normalizeScene(scene), resolveRuntimeConfig());

async function picture(scene, frameIndex = 5) {
  const out = file("still.png");
  await renderPreview({ scene, outputPath: out, frameIndex, transparent: false, overwrite: true });
  return decodeFrames(out, scene.resolution.width, scene.resolution.height)[0];
}
/** Middle and size of the pixels that pass. */
function find(rgb, width, wanted) {
  let [l, t, r, b, n] = [1e9, 1e9, -1, -1, 0];
  for (let i = 0; i < rgb.length; i += 3) {
    if (!wanted(rgb[i], rgb[i + 1], rgb[i + 2])) continue;
    const x = (i / 3) % width, y = Math.floor(i / 3 / width);
    [l, t, r, b, n] = [Math.min(l, x), Math.min(t, y), Math.max(r, x), Math.max(b, y), n + 1];
  }
  return { x: (l + r) / 2, y: (t + b) / 2, w: r - l + 1, h: b - t + 1, n };
}
const magenta = (r, g, b) => r > 190 && b > 190 && g < 90;
const green = (r, g, b) => g > 130 && r < 90 && b < 120;

test("a ring surrounds the control when the phone turns, comes closer or stands in another frame", async () => {
  for (const [name, motion, resolution] of [
    ["frontal", still(), small], ["turned", still(28), small], ["close", still(-12, { cameraPosition: [0, 0, 0.24] }), small],
    ["wide", still(15), { width: 640, height: 360 }], ["square", still(-20), { width: 480, height: 480 }],
  ]) {
    const rgb = await picture({ ...base, resolution, shots: [shot([ring()], { motion })] });
    const [mark, control] = [find(rgb, resolution.width, magenta), find(rgb, resolution.width, green)];
    assert.ok(mark.n > 40, `${name}: no ring`);
    assert.ok(Math.abs(mark.x - control.x) <= 2 && Math.abs(mark.y - control.y) <= 2, `${name}: ring at ${mark.x},${mark.y}, control at ${control.x},${control.y}`);
    assert.ok(mark.w > control.w && mark.h > control.h, `${name}: the ring covers the control`);
  }
});

test("a ring on one of two phones marks only that phone", async () => {
  const devices = [
    { id: "left", viewport: { centerX: 0.27, heightRatio: 0.5 }, screenSegment: { path: app } },
    { id: "right", viewport: { centerX: 0.73, heightRatio: 0.5 }, screenSegment: { path: app } },
  ];
  const scene = (device) => ({ ...base, shots: [{ id: "a", durationSec: 1, motion: { ...still(), keyframes: undefined, preset: "closeup_hold" }, devices, emphasis: [ring({ device })] }] });
  assert.ok(find(await picture(scene("left")), 360, magenta).x < 180);
  assert.ok(find(await picture(scene("right")), 360, magenta).x > 180);
  assert.throws(() => validateSceneAny(scene(undefined)), /Name the phone: left, right/);
  assert.throws(() => validateSceneAny(scene("middle")), /Unknown phone "middle".*left, right/);
});

test("mistakes in an emphasis are named with their place", () => {
  const bad = (items, extra) => () => validateSceneAny({ ...base, shots: [shot(items, extra)] });
  assert.throws(bad([ring(), ring()]), /shots\[0\]\.emphasis\[1\]\.id: Duplicate emphasis id "r"/);
  assert.throws(bad([ring({ startSec: 2 })]), /startSec \(2\) must be before the end/);
  assert.throws(bad([ring({ endSec: 3 })]), /after the end of the shot/);
  assert.throws(bad([ring({ region: [0.8, 0.5, 0.4, 0.1] })]), /inside the recording/);
  assert.throws(bad([ring({ colour: [1, 2, 3] })]), /Unknown key "colour"/);
  assert.throws(bad([ring({ follow: { atSec: 1 }, track: [{ atSec: 0, region: CONTROL }] })]), /follow or track/);
  assert.throws(() => validateSceneAny({ ...base, shots: [{ id: "g", kind: "graphic", durationSec: 1, emphasis: [ring()] }] }), /has no phone/);
});

test("highlights of renderVideo name the same card, and an unknown shot is refused", async () => {
  const plain = { ...base, shots: [shot(undefined)] };
  delete plain.shots[0].emphasis;
  const live = { device: "primary", width: 0.7, safe: [0.04, 0.04, 0.92, 0.92], effect: { rect: [0.1, 0.45, 0.8, 0.15], startSec: 0, endSec: 1, easeSec: 0.1, scale: 1, lift: 0, shadow: "layered" } };
  const runtime = { enableStep2Cache: false, workerCount: 1, videoCrf: 0 };
  await renderVideo({ scene: plain, highlights: { a: live }, outputPath: file("old.mp4"), cacheDir: file("cache-old"), runtime });
  await renderVideo({ scene: { ...base, shots: [shot([card()])] }, outputPath: file("new.mp4"), cacheDir: file("cache-old"), runtime });
  assert.deepEqual(decodeFrames(file("new.mp4"), 360, 640), decodeFrames(file("old.mp4"), 360, 640));
  const args = { outputPath: file("no.mp4"), cacheDir: file("cache-old") };
  await assert.rejects(renderVideo({ scene: plain, highlights: { b: live }, ...args }), /there is no shot "b"\. Shots: a/);
  await assert.rejects(renderVideo({ scene: { ...base, shots: [shot([card()])] }, highlights: { a: live }, ...args }), /use one of them/);
  await assert.rejects(renderVideo({ scene: { durationSec: 1, motion: {} }, highlights: { a: live }, ...args }), /schemaVersion "2\.0"/);
});

test("a card fades with its phone", async () => {
  const withOpacity = (value) => ({ ...base, shots: [shot([card()], { opacityKeyframes: [{ timeSec: 0, value }] })] });
  const [full, faint, none] = [await picture(withOpacity(1)), await picture(withOpacity(0.2)), await picture({ ...base, shots: [{ id: "g", kind: "graphic", durationSec: 1 }] })];
  const strength = (rgb) => rgb.reduce((sum, v, i) => sum + Math.abs(v - none[i]), 0);
  const share = strength(faint) / strength(full);
  assert.ok(share > 0.15 && share < 0.25, `share ${share}`);
});

test("a preview shows what the video shows, with and without workers", async () => {
  const scene = { ...base, backgroundOrbs: [{ colorRgb: [200, 80, 40], centerX: 0.2, centerY: 0.3 }], shots: [shot([ring({ motion: "pulse", glow: 0.5 }), card({ region: [0.1, 0.2, 0.8, 0.12] })], { durationSec: 3, motion: { ...still(), keyframes: [{ timeSec: 0, ...pose(-20) }, { timeSec: 3, ...pose(20) }] } })] };
  const render = async (name, workerCount, input = scene) => {
    await renderVideo({ scene: input, outputPath: file(name), cacheDir: file("cache-same"), runtime: { workerCount, enableStep2Cache: false, videoCrf: 0 } });
    return decodeFrames(file(name), 360, 640);
  };
  const one = await render("one.mp4", 1), two = await render("two.mp4", 2);
  assert.deepEqual(two, one);
  // The same scene without effects shows how much the colours change in the video itself, which differs between machines.
  const plain = { ...scene, shots: scene.shots.map(({ emphasis: _, ...rest }) => rest) };
  await render("plain.mp4", 1, plain);
  const compare = async (input, name, flags) => {
    const preview = await picture(input, 17);
    const frame = ffmpeg(["-i", file(name), "-vf", `select='eq(n,17)',scale=in_color_matrix=bt709:in_range=tv${flags},format=rgb24`, "-frames:v", "1", "-f", "rawvideo", "pipe:1"]);
    const channels = [0, 1, 2].map((c) => { let sum = 0; for (let i = c; i < frame.length; i += 3) sum += frame[i] - preview[i]; return (sum * 3 / frame.length).toFixed(2); });
    return { mean: preview.reduce((sum, v, i) => sum + Math.abs(v - frame[i]), 0) / preview.length, channels: channels.join() };
  };
  const exact = ":flags=accurate_rnd+full_chroma_int";
  const report = { effects: await compare(scene, "one.mp4", exact), plain: await compare(plain, "plain.mp4", exact), effectsFast: await compare(scene, "one.mp4", ""), plainFast: await compare(plain, "plain.mp4", "") };
  assert.ok(report.effects.mean < 1.5, JSON.stringify(report));
});

test("following keeps to the target while the page scrolls, by a larger patch", async () => {
  // At 1 s the page has moved by 60 of 390 pixels, so the target is 60 pixels higher than at 0 s.
  const target = [0.7, 0.6, 0.1, 0.03], row = [0.1, 0.58, 0.8, 0.09];
  const scene = (extra) => ({ ...base, shots: [shot([ring({ region: target, ...extra })], { durationSec: 1.6, screenSegment: { path: scroll } })] });
  const followed = scene({ follow: { atSec: 0, region: row } });
  assert.deepEqual(await issuesOf(followed), []);
  const tops = [];
  for (const frame of [0, 5, 10]) tops.push(find(await picture(followed, frame), 360, magenta).y);
  const fixed = await Promise.all([0, 60 / 390].map(async (up) => {
    const out = file(`fixed-${up}.png`);
    await renderPreview({ scene: scene({ region: [target[0], target[1] - up, target[2], target[3]] }), outputPath: out, frameIndex: 0, transparent: false });
    return find(decodeFrames(out, 360, 640)[0], 360, magenta).y;
  }));
  assert.ok(Math.abs(tops[0] - fixed[0]) <= 1.5 && Math.abs(tops[2] - fixed[1]) <= 1.5 && tops[1] < tops[0] && tops[1] > tops[2], JSON.stringify({ tops, fixed }));
  await assert.rejects(issuesOf(scene({ region: [0.7, 0.6, 0.05, 0.03], follow: { atSec: 0 } })), /follow\.region/);
});

test("a target that leaves the picture stops the render, unless the gap is accepted", async () => {
  const scene = (extra) => ({ ...base, shots: [shot([ring({ region: [0.1, 0.2, 0.8, 0.1], follow: { atSec: 0 }, ...extra })], { durationSec: 2.5, screenSegment: { path: scroll } })] });
  const [lost] = await issuesOf(scene());
  assert.equal(lost.code, "EMPHASIS_LOST");
  assert.equal(lost.severity, "error");
  assert.ok(lost.shotSec > 0.8 && lost.shotSec < 1.8, String(lost.shotSec));
  await assert.rejects(renderVideo({ scene: scene(), outputPath: file("lost.mp4"), cacheDir: file("cache-lost") }), /EMPHASIS_LOST.*whenHidden/s);
  assert.equal((await issuesOf(scene({ whenHidden: "hide" })))[0].severity, "warning");
});

test("the check names every wrong shot at once, with a change that works", async () => {
  const wide = card({ id: "wide", region: [0, 0.9, 1, 0.1], width: 0.2 });
  const scene = { ...base, shots: [shot([ring()], { id: "good" }), shot([wide], { id: "two" }), shot([ring({ region: [0.4, 0.02, 0.2, 0.03] })], { id: "three", motion: still(0, { cameraPosition: [0, -0.2, 0.2], cameraTarget: [0, -0.2, 0] }) })] };
  const issues = (await issuesOf(scene)).filter((issue) => issue.severity === "error");
  assert.deepEqual(issues.map(({ shotId, code }) => [shotId, code]), [["two", "EMPHASIS_NOT_VISIBLE"], ["three", "EMPHASIS_NOT_VISIBLE"]]);
  assert.ok(issues.every(({ timeSec, shotSec }) => timeSec >= shotSec));
  const [, fix] = /region (\[[^\]]+\])/.exec(issues[0].suggestedFix) ?? [];
  const [, width] = /width ([\d.]+)/.exec(issues[0].suggestedFix) ?? [];
  assert.ok(fix || width, issues[0].suggestedFix);
  const fixed = { ...wide, ...(fix ? { region: JSON.parse(fix) } : {}), ...(width ? { width: Number(width) } : {}) };
  assert.deepEqual((await issuesOf({ ...base, shots: [shot([fixed])] })).filter((issue) => issue.severity === "error"), []);
  const report = await critiqueScene({ scene });
  assert.equal(report.ok, false);
  assert.ok(report.issues.some((issue) => issue.code === "EMPHASIS_NOT_VISIBLE" && issue.emphasisId === "wide"));
});

test("a card next to its own source is reported, and can be meant", async () => {
  const low = { region: [0.1, 0.8, 0.8, 0.1], area: [0.05, 0.1, 0.9, 0.3] };
  const codes = async (extra) => (await issuesOf({ ...base, shots: [shot([card(extra)])] })).map(({ code }) => code);
  assert.deepEqual(await codes(low), ["EMPHASIS_REPEATS_UI"]);
  assert.deepEqual(await codes({ ...low, allowDuplicate: true }), []);
  assert.deepEqual(await codes({ region: low.region }), []);
});

test("text on a ring and a card over a ring are reported", async () => {
  const text = { id: "t", kind: "headline", anchor: { xRatio: 0.6, yRatio: 0.53 }, text: "Over the control" };
  assert.deepEqual((await issuesOf({ ...base, shots: [shot([ring()])], overlays: [text] })).map(({ code }) => code), ["EMPHASIS_UNDER_TEXT"]);
  assert.deepEqual((await issuesOf({ ...base, shots: [shot([ring(), card()])] })).map(({ code, emphasisId }) => [code, emphasisId]), [["EMPHASIS_COVERED", "r"]]);
});

const three = () => ({
  ...base,
  shots: [shot([ring()], { id: "one" }), shot([ring({ shape: "ellipse" })], { id: "two" }), shot(undefined, { id: "three" }), shot([card()], { id: "four", transitionIn: { type: "slide_up", durationSec: 0.3 } })].map((s) => (s.emphasis ? s : (({ emphasis: _, ...rest }) => rest)(s))),
  overlays: [{ id: "t1", kind: "headline", slot: "top_safe", shotId: "one", text: "One" }, { id: "t2", kind: "headline", slot: "top_safe", shotId: "two", text: "Two" }],
});

test("an edit draws only its shot, and leaves the frames of other stretches exactly as they were", async () => {
  const cacheDir = file("cache-edit");
  const render = async (scene, name) => ({ result: await renderVideo({ scene, outputPath: file(name), cacheDir, overwrite: true }), frames: decodeFrames(file(name), 360, 640) });
  const first = await render(three(), "v1.mp4");
  assert.deepEqual(first.result.shotsRendered, ["one", "two", "three", "four"]);
  assert.equal(first.frames.length, 37);
  assert.deepEqual(splitAtCuts(normalizeScene(three())).map(({ shots, firstFrame }) => [shots, firstFrame]), [[[0], 0], [[1], 10], [[2, 3], 20]]);

  const recoloured = three();
  recoloured.shots[1].emphasis[0].colorRgb = [0, 255, 255];
  const second = await render(recoloured, "v2.mp4");
  assert.deepEqual(second.result.shotsRendered, ["two"]);
  assert.equal(second.result.pass1RenderedFrames, 0);
  assert.deepEqual(second.result.partsReused, { reused: 2, total: 3 });
  const changed = (a, b) => a.flatMap((frame, i) => (frame.equals(b[i]) ? [] : [i]));
  const frames = changed(first.frames, second.frames);
  assert.ok(frames.length > 0 && frames.every((i) => i >= 10 && i < 20), frames.join());

  const reworded = three();
  reworded.overlays[0].text = "First";
  const third = await render(reworded, "v3.mp4");
  assert.equal(third.result.step2CacheHit, true);
  assert.deepEqual(third.result.shotsRendered, []);
  const texts = changed(first.frames, third.frames);
  assert.ok(texts.length > 0 && texts.every((i) => i < 10), texts.join());

  // Damaged files in the cache are drawn again, not published.
  for (const name of readdirSync(path.join(cacheDir, "step2"))) writeFileSync(path.join(cacheDir, "step2", name), "cut off");
  const again = await render(three(), "v4.mp4");
  assert.deepEqual(changed(first.frames, again.frames), []);
});

test("a slide between shots is a slide with and without the cache", async () => {
  const scene = { ...base, shots: [{ id: "a", kind: "graphic", durationSec: 1, background: { type: "solid", rgb: [200, 0, 0] } }, { id: "b", kind: "graphic", durationSec: 1, background: { type: "solid", rgb: [0, 0, 200] }, transitionIn: { type: "slide_up", durationSec: 0.6 } }] };
  const frames = [];
  for (const enableStep2Cache of [true, false]) {
    const out = file(`slide-${enableStep2Cache}.mp4`);
    await renderVideo({ scene, outputPath: out, cacheDir: file("cache-slide"), runtime: { enableStep2Cache } });
    frames.push(decodeFrames(out, 360, 640));
  }
  assert.equal(frames[0].length, frames[1].length);
  const middle = frames[1][7];
  assert.ok(middle[0] > 150 && middle[middle.length - 1] > 150, "one half red, the other blue");
});

test("approvals, comparisons and other shapes know an emphasis", async () => {
  const scene = { ...base, shots: [shot([ring(), card({ region: [0.1, 0.2, 0.8, 0.12] })])] };
  const approval = await approveScene(scene);
  const next = structuredClone(scene);
  next.shots[0].emphasis[0].colorRgb = [0, 0, 255];
  const parts = async (changed, allow = []) => { const { ok, changedParts } = await compareWithApproval(approval, changed, allow); return { ok, changedParts }; };
  assert.deepEqual(await parts(next, ["emphasis@r"]), { ok: true, changedParts: ["emphasis"] });
  assert.deepEqual(await parts(next, ["copy"]), { ok: false, changedParts: ["emphasis"] });
  next.shots[0].emphasis[0] = ring({ region: [0.2, 0.3, 0.1, 0.1] });
  assert.deepEqual((await parts(next)).changedParts, ["recording"]);
  assert.equal(diffScenes(scene, next).minInvalidation, "step2");
  const wide = await reformatScene({ scene, resolution: { width: 640, height: 360 } });
  assert.ok(wide.scene.shots[0].emphasis[1].width < 0.5);
  assert.deepEqual(wide.scene.shots[0].emphasis[0].region, CONTROL);
});

/** Two switches far apart that turn on together, then thirteen larger changes in between pauses. */
const switches = (late) => (k, x, y) => {
  const on = k >= 5 + late;
  if (on && (inside(x, y, [0.1, 0.1, 0.08, 0.03]) || inside(x, y, [0.8, 0.85, 0.08, 0.03]))) return [0, 200, 60];
  const step = Math.floor((k - 15 - late) / 6);
  if (step >= 0 && step < 13 && inside(x, y, [0.1, 0.2 + step * 0.045, 0.7, 0.035])) return [30, 30, 30];
  return [220, 220, 220];
};

test("changes keep their names however many are listed, and separate places are told apart", async () => {
  const clip = file("switches.mp4");
  makeClip(clip, { width: W, height: H, frames: 92, paint: switches(0) });
  const all = await analyzeRecording({ videoPath: clip });
  assert.equal(all.events.length, 14);
  const [first] = all.events;
  assert.equal(first.id, "change-1");
  assert.equal(first.regions.length, 2);
  assert.ok(first.regions.every(({ rect: [, , w, h] }) => w < 0.2 * W && h < 0.1 * H));
  const few = await analyzeRecording({ videoPath: clip, maxEvents: 3 });
  for (const event of few.events) assert.deepEqual(event, all.events.find(({ id }) => id === event.id));
  assert.equal(few.omitted.length, 11);
  assert.ok(few.omitted.some(({ id }) => id === "change-1"));
  assert.deepEqual((await analyzeRecording({ videoPath: clip, eventIds: ["change-1"] })).events, [first]);
  await assert.rejects(analyzeRecording({ videoPath: clip, eventIds: ["change-99"] }), /change-1 to change-14/);
  const { brief, notInBrief } = await draftFromRecording(clip);
  assert.equal(brief.recording.moments.length, 12);
  const named = [...brief.recording.moments, ...notInBrief].map(({ id }) => id).sort();
  assert.deepEqual(named, all.events.map(({ id }) => id).sort());
});

test("another recording moves the times of an emphasis, and says that it should be looked at", async () => {
  const [from, to] = [file("switches.mp4"), file("switches-late.mp4")];
  makeClip(from, { width: W, height: H, frames: 40, paint: switches(0) });
  makeClip(to, { width: W, height: H, frames: 46, paint: switches(6) });
  const region = [0.08, 0.09, 0.12, 0.05];
  const scene = {
    ...base, purpose: "feature_demo", recordings: [{ path: from, moments: [{ id: "on", kind: "result", startSec: 0.5, endSec: 1.4, rect: [10, 30, 40, 30] }] }],
    shots: [shot([ring({ region, track: [{ atSec: 0.5, region }, { atSec: 1, region }] })], { screenSegment: { path: from, startSec: 0.3 } })],
  };
  const { scene: next, openPoints } = await swapRecording({ scene, fromPath: from, toPath: to });
  assert.deepEqual(next.shots[0].emphasis[0].track.map(({ atSec }) => atSec), [1.1, 1.6]);
  assert.ok(openPoints.some((point) => point.includes('ring "r"')));
});

test("a band with the full layout has no edge in the background; without it the old picture is kept and reported", async () => {
  const make = (band) => ({
    schemaVersion: "sequence/v1", fps: 10, resolution: small, background: { type: "linear_gradient", topRgb: [20, 60, 80], bottomRgb: [60, 160, 180] },
    shots: [{ id: "s", kind: "device", durationSec: 0.5, screenSegment: { path: app }, band: { edge: "top", size: 0.2, text: "Hi", font: 40, fg: "#ffffff", ...band } }],
  });
  const step = async (band, name) => {
    await previewSequence(make(band), file(name), [2]);
    const rgb = decodeFrames(file(name), 360, 640)[0];
    // Down the left side, where there is only background.
    return Math.max(...Array.from({ length: 639 }, (_, y) => Math.abs(rgb[(y * 360 + 40) * 3 + 1] - rgb[((y + 1) * 360 + 40) * 3 + 1])));
  };
  assert.ok((await step({ layout: "full" }, "full.png")) <= 3);
  assert.ok((await step({ bg: "#000000" }, "shrunk.png")) > 20);
  const codes = async (band) => (await validateSequence(make(band))).issues.map(({ code }) => code);
  assert.ok((await codes({ bg: "#000000" })).includes("BAND_EDGE"));
  assert.ok(!(await codes({ layout: "full" })).includes("BAND_EDGE"));
  await assert.rejects(validateSequence(make({})), /band\.bg is needed/);
});

test("the first page of the guide fits one read and its example runs", () => {
  const guide = readFileSync(path.join(root, "AGENT_GUIDE.md"), "utf8").replaceAll("\r\n", "\n");
  const first = guide.slice(0, guide.indexOf("## Install"));
  assert.ok(first.length < 3900, `the first page has ${first.length} characters`);
  for (const word of ["analyze-app", "--out moments.png", '"schemaVersion": "2.0"', '`emphasis`', "validate scene.json", "--key-moments", "Explore", "Choose", "Picture", "render --scene", "guide scene", "guide emphasis", "guide editing", "guide troubleshooting"]) assert.ok(first.includes(word), word);
  for (const name of ["creative-direction", "scene", "emphasis", "editing", "troubleshooting"]) {
    const text = readFileSync(path.join(root, "assets/guides", `${name}.md`), "utf8");
    assert.ok(text.length < 3900, `${name}: ${text.length} characters do not fit one read`);
  }
  const example = JSON.parse(/```json\n([\s\S]*?)```/.exec(guide)[1]);
  assert.throws(() => validateSceneAny(example), /viewport|background|motion/, "nobody can render the example without deciding the layout");
  const { targetDurationSec: _asked, ...scene } = example;
  Object.assign(scene, { background: { type: "solid", rgb: [30, 60, 80] }, targetDurationSec: 3 });
  Object.assign(scene.shots[0], { viewport: { centerX: 0.4, centerY: 0.62, heightRatio: 0.7 }, motion: { preset: "hero_three_quarter" } });
  Object.assign(scene.overlays[0], { anchor: { xRatio: 0.5, yRatio: 0.12 }, text: "Saved" });
  const cwd = freshDir("emphasis-guide");
  execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "color=c=0xdddddd:s=1080x2340:r=30:d=4,drawbox=x=60:y=900:w=960:h=240:color=0x208050:t=fill:enable='gte(t,1.8)'", "-pix_fmt", "yuv420p", "-c:v", "libx264", "-preset", "ultrafast", path.join(cwd, "app.mp4")]);
  writeFileSync(path.join(cwd, "scene.json"), JSON.stringify({ ...scene, resolution: small }));
  const cli = (...args) => JSON.parse(execFileSync(process.execPath, [path.join(root, "dist/cli.js"), ...args], { cwd, encoding: "utf8", stdio: "pipe" }));
  assert.equal(cli("validate", "scene.json").ok, true);
  cli("moments", "scene.json", "--confirm", "--save", "scene.v1.json");
  const { acceptance, shotsRendered } = cli("render", "--scene", "scene.v1.json", "--out", "final.mp4");
  assert.equal(acceptance.status, "verified");
  assert.deepEqual(shotsRendered, ["a"]);
});
