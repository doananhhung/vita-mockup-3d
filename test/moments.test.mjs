// What a scene says a recording shows must be in the video, also after the recording is replaced.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import {
  analyzeRecording, cutOut, approveScene, checkMoments, compareWithApproval, confirmRecordings, critiqueScene, diffScenes, renderVideo, reviewMoments,
  swapRecording,
} from "../dist/index.js";
import { applyActions } from "../dist/render/renderer.js";
import { normalizeScene } from "../dist/scene/schema.js";
import { ffmpeg, freshDir } from "./helpers.mjs";

const dir = freshDir("moments");
const file = (name) => path.join(dir, name);
const [W, H] = [270, 584];

/**
 * An app made of boxes: the shape typed from `typedAt` on grows for 0.5 s, and at `savedAt` another page
 * shows the result. `at` moves the field, `size` scales the recording.
 */
function app(name, { typedAt = 1, savedAt = 2.5, durationSec = 4, at = [40, 200], result = true, blip, size = 1 } = {}) {
  const box = (x, y, w, h, colour, from, to = 99) => `drawbox=x=${x}:y=${y}:w=${w}:h=${h}:color=${colour}:t=fill:enable='between(t,${from - 0.01},${to - 0.011})'`;
  const [x, y] = at;
  const field = Array.from({ length: 5 }, (_, i) => [box(x + i * 30, y, 20, 14 + i * 6, "0xFFB020", typedAt + i * 0.1, savedAt), box(x + i * 30 + 4, y + 50 - i * 5, 12, 6, "0x40C0FF", typedAt + i * 0.1, savedAt)]).flat();
  const saved = result ? [box(0, 0, W, H, "0x203040", savedAt), box(20, 60, 230, 80, "0x30D080", savedAt), box(30, 75, 90, 14, "0xFFFFFF", savedAt), box(30, 105, 160, 8, "0x103020", savedAt)] : [];
  const filters = [box(20, 30, 120, 20, "0xE0E0E0", 0, savedAt), ...field, ...saved, ...(blip ? [box(200, 10, 40, 20, "0xFF3050", blip, blip + 0.2)] : [])];
  ffmpeg(["-f", "lavfi", "-i", `color=c=0x181820:s=${W}x${H}:r=20:d=${durationSec}`, "-vf", [...filters, `scale=${W * size}:${H * size}`].join(","),
    "-crf", "16", "-pix_fmt", "yuv420p", file(name)]);
  return file(name);
}

const original = app("original.mp4");
const TYPING = { id: "typing", kind: "action", startSec: 1, endSec: 1.5, rect: [36, 196, 150, 62] };
const SAVED = { id: "saved", kind: "result", startSec: 2.6, rect: [20, 60, 230, 80] };
const base = {
  schemaVersion: "2.0", deviceId: "iphone-18-pro-max", resolution: { width: 270, height: 480 }, fps: 10,
  background: { type: "solid", rgb: [20, 60, 40] },
};
const whole = (durationSec, extra = {}) => ({ id: "whole", durationSec, motion: { preset: "tilt_settle" }, screenSegment: { path: original }, ...extra });
const zoom = (durationSec) => ({ id: "zoom", durationSec, motion: { preset: "focus_zoom" }, screenSegment: { path: original }, action: { startSec: TYPING.startSec, endSec: TYPING.endSec, rect: TYPING.rect, tilt: "none" } });
const withMoments = (shots, moments = [TYPING, SAVED], extra = {}) => ({ ...base, shots, recordings: [{ path: original, moments }], ...extra });
/** For scenes about one moment only: a video of this kind owes no result. */
const NO_PROMISE = { purpose: "brand" };
const codes = (issues) => issues.map((issue) => issue.code);
const check = async (scene) => checkMoments((await applyActions(normalizeScene(scene))).timeline);

test("a moment counts when it is long enough in the picture", async () => {
  const scene = await confirmRecordings(withMoments([whole(4)]));
  const { issues, sightings } = await check(scene);
  assert.deepEqual(issues, []);
  const saved = sightings.find((sighting) => sighting.momentId === "saved");
  assert.ok(Math.abs(saved.shownSec - 1.4) < 0.11, JSON.stringify(saved));
  assert.equal(saved.shots[0].shotId, "whole");
});

test("a video that ends before the result is refused, a held last picture counts", async () => {
  const short = await confirmRecordings(withMoments([whole(2.4)]));
  const { issues } = await check(short);
  assert.deepEqual(codes(issues), ["MOMENT_NOT_SHOWN"]);
  assert.equal(issues[0].momentId, "saved");
  // 2.6 to 3.1 s is half of what is needed.
  assert.deepEqual(codes((await check(await confirmRecordings(withMoments([whole(3.1)])))).issues), ["MOMENT_NOT_SHOWN"]);
  // The recording ends 0.2 s after the result, and its last picture stays.
  const cut = app("cut.mp4", { durationSec: 2.8 });
  const held = await confirmRecordings({ ...base, shots: [whole(4, { screenSegment: { path: cut } })], recordings: [{ path: cut, moments: [TYPING, SAVED] }] });
  assert.deepEqual((await check(held)).issues, []);
});

test("a page that opens in two shots is reported, a settled picture or a shot from behind is not", async () => {
  const play = (id, startSec, durationSec, extra = {}) => ({ id, durationSec, motion: { preset: "tilt_settle" }, screenSegment: { path: original, startSec }, ...extra });
  const repeated = async (...shots) => (await critiqueScene({ scene: { ...base, shots } })).issues.filter(({ code }) => code === "REPEATED_PART");
  const [issue, ...more] = await repeated(play("first", 0, 3), play("second", 2.3, 1));
  assert.deepEqual([issue.shotId, issue.severity, more.length], ["second", "warning", 0]);
  assert.match(issue.measuredValue, /plays in first, second$/);
  assert.deepEqual(await repeated(play("first", 0, 3), play("second", 2.7, 1)), []);
  assert.deepEqual(await repeated(play("first", 0, 2), play("second", 2, 1)), []);
  // Only a cursor blinks.
  const cursor = file("cursor.mp4");
  ffmpeg(["-f", "lavfi", "-i", `color=c=0x181820:s=${W}x${H}:r=20:d=4`, "-vf", "drawbox=x=40:y=200:w=4:h=16:color=white:t=fill:enable='lt(mod(t,0.8),0.4)'", "-crf", "16", "-pix_fmt", "yuv420p", cursor]);
  const blink = (id) => play(id, 0, 2, { screenSegment: { path: cursor } });
  assert.deepEqual(await repeated(blink("first"), blink("second")), []);
  const back = { deviceRotationDeg: [0, 180, 0], cameraPosition: [0, 0, 0.4], cameraTarget: [0, 0, 0] };
  const behind = { motion: { preset: "keyframes", keyframes: [{ timeSec: 0, ...back }, { timeSec: 1, ...back }] } };
  assert.deepEqual(await repeated(play("behind", 2.3, 1, behind), play("front", 2.3, 1)), []);
});

/** The phone from behind, close to the camera. */
const FROM_BEHIND = { deviceRotationDeg: [6, 168, 5], cameraPosition: [0.004, 0.04, 0.24], cameraTarget: [0.004, 0.04, 0] };
const FROM_AFAR = { deviceRotationDeg: [2, 0, 0], cameraPosition: [0, 0.036, 0.4], cameraTarget: [0, 0.036, 0] };
const moving = (...frames) => ({ preset: "keyframes", keyframes: frames.map(([timeSec, view]) => ({ timeSec, ...view })) });

test("an action that plays while the phone shows its back is not seen", async () => {
  for (const deviceId of ["galaxy-s26-ultra", "iphone-18-pro-max"]) {
    const turned = { id: "turned", durationSec: 2, motion: moving([0, FROM_BEHIND], [2, FROM_BEHIND]), screenSegment: { path: original } };
    const { issues, sightings } = await check(await confirmRecordings({ ...withMoments([turned], [TYPING], NO_PROMISE), deviceId }));
    assert.equal(sightings[0].readableSec, 0, deviceId);
    assert.deepEqual(codes(issues), ["MOMENT_HIDDEN"], deviceId);
  }
});

test("an action has to be seen once, and may wait for the turn of the phone", async () => {
  const turning = { id: "turning", durationSec: 3, motion: moving([0, FROM_BEHIND], [0.8, FROM_BEHIND], [1.4, FROM_AFAR], [3, FROM_AFAR]) };
  const away = { id: "away", durationSec: 1.5, motion: moving([0, FROM_BEHIND], [1.5, FROM_BEHIND]), screenSegment: { path: original } };
  const result = async (screenSegment) => {
    const { issues, sightings } = await check(await confirmRecordings({ ...withMoments([away, { ...turning, screenSegment: { path: original, ...screenSegment } }], [TYPING], NO_PROMISE), deviceId: "iphone-18-pro-max" }));
    return { found: codes(issues), fix: issues[0]?.suggestedFix, readableSec: sightings[0].readableSec };
  };
  const early = await result({ startSec: TYPING.startSec });
  assert.deepEqual(early.found, ["MOMENT_HIDDEN"]);
  assert.match(early.fix, /in shot "turning" hold the recording until the turn is over \(playAtSec\)/);
  const waiting = await result({ startSec: TYPING.startSec, playAtSec: 1.4 });
  assert.deepEqual(waiting.found, []);
  assert.ok(waiting.readableSec >= 0.6 * (TYPING.endSec - TYPING.startSec), String(waiting.readableSec));
});

const still = (yaw, distance = 0.45) => moving(...[0, 2].map((timeSec) => [timeSec, { deviceRotationDeg: [0, yaw, 0], cameraPosition: [0, 0, distance], cameraTarget: [0, 0, 0] }]));

test("each display of a foldable phone counts when it faces the camera", async () => {
  const wide = { deviceId: "iphone-duo", resolution: { width: 640, height: 360 } };
  // Open, the outer display is on the back; shut, it is on the front.
  for (const [value, yaw, seen] of [[1, 0, true], [0, 0, true], [1, 180, false], [0, 180, true]]) {
    const shot = { id: "fold", durationSec: 2, screenSegment: { path: original }, coverScreenSegment: { path: original }, foldKeyframes: [{ timeSec: 0, value }], motion: still(yaw, 0.3) };
    const { issues } = await check(await confirmRecordings(withMoments([shot], [TYPING], { ...wide, ...NO_PROMISE })));
    assert.deepEqual(codes(issues), seen ? [] : ["MOMENT_HIDDEN"], `fold ${value}, turned ${yaw}`);
  }
});

test("a scene cannot ask for less than a second of a result, and is told how to show it longer", async () => {
  const withResult = (result) => withMoments([whole(4)], [{ ...SAVED, ...result }]);
  assert.throws(() => normalizeScene(withResult({ minVisibleSec: 0.2 })), /at least 1 s.*leave minVisibleSec out.*leave out its endSec/s);
  // The recording ends at 4 s. An endSec just before that leaves out the last frame, which is held.
  const cut = await check(await confirmRecordings(withMoments([whole(5)], [{ ...SAVED, startSec: 3.7, endSec: 3.9 }])));
  assert.deepEqual(codes(cut.issues), ["MOMENT_NOT_SHOWN"]);
  assert.match(cut.issues[0].suggestedFix, /leave out endSec/);
  assert.deepEqual((await check(await confirmRecordings(withMoments([whole(5)], [{ ...SAVED, startSec: 3.7 }])))).issues, []);
  // Or the shot stops there and holds the picture.
  const holding = whole(5, { screenSegment: { path: original, endSec: 3.8 } });
  assert.deepEqual((await check(await confirmRecordings(withMoments([holding], [{ ...SAVED, startSec: 3.7, endSec: 3.9 }])))).issues, []);
  const longer = await check(await confirmRecordings(withResult({ minVisibleSec: 3 })));
  assert.deepEqual(codes(longer.issues), ["MOMENT_NOT_SHOWN"]);
});

test("a tap of one frame that no shot plays is reported", async () => {
  const tap = { ...TYPING, id: "tap", startSec: 2, endSec: 2.1 };
  const { issues } = await check(await confirmRecordings(withMoments([whole(1)], [tap], NO_PROMISE)));
  assert.deepEqual(codes(issues), ["MOMENT_NOT_SHOWN"]);
});

test("a phone in front hides a moment with its back, and a foldable phone only where its body is", async () => {
  const onLeft = { centerX: 0.25, centerY: 0.5, heightRatio: 0.7 };
  const beside = { centerX: 0.72, centerY: 0.5, heightRatio: 0.45 };
  const pair = async (front) => {
    const devices = [{ id: "behind", zIndex: 0, viewport: onLeft, motion: still(0), screenSegment: { path: original } }, { id: "front", zIndex: 1, ...front }];
    const scene = withMoments([{ id: "pair", durationSec: 2, devices }], [TYPING], { ...NO_PROMISE, resolution: { width: 640, height: 360 } });
    return codes((await check(await confirmRecordings(scene))).issues);
  };
  for (const value of [0, 0.5, 1]) {
    const foldable = { deviceId: "iphone-duo", foldKeyframes: [{ timeSec: 0, value }], motion: still(0) };
    assert.deepEqual(await pair({ ...foldable, viewport: beside }), [], `beside, fold ${value}`);
    assert.deepEqual(await pair({ ...foldable, viewport: onLeft }), ["MOMENT_HIDDEN"], `in front, fold ${value}`);
  }
  assert.deepEqual(await pair({ viewport: beside, motion: still(180) }), []);
  assert.deepEqual(await pair({ viewport: onLeft, motion: still(180) }), ["MOMENT_HIDDEN"]);
});

test("a text that a moving phone passes under is reported with the time to start it", async () => {
  const text = { id: "words", kind: "headline", shotId: "move", text: "Ghi ngay\nmọi ý tưởng", fontSizePx: 104, anchor: { xRatio: 0.5, yRatio: 0.198 } };
  const crossing = async (frames, overlay = {}) => (await critiqueScene({ scene: {
    ...base, deviceId: "galaxy-s26-ultra", resolution: { width: 1080, height: 1920 },
    shots: [{ id: "move", durationSec: 2, motion: moving(...frames), screenSegment: { path: original } }], overlays: [{ ...text, ...overlay }],
  } })).issues.filter(({ code }) => code === "TEXT_CROSSES_PHONE");
  const leaving = [[0, FROM_BEHIND], [0.6, FROM_BEHIND], [1, FROM_AFAR], [2, FROM_AFAR]];
  const [issue, ...more] = await crossing(leaving);
  assert.deepEqual([issue?.overlayId, issue?.severity, issue?.timeSec, more.length], ["words", "warning", 0, 0]);
  const startSec = Number(issue.suggestedFix.match(/^Start the text at (\S+) s/)[1]);
  assert.ok(startSec > 0.6 && startSec <= 1.1, issue.suggestedFix);
  assert.deepEqual(await crossing(leaving, { startSec, endSec: 2 }), []);
  assert.deepEqual(await crossing(leaving, { backdrop: { colorRgb: [255, 255, 255], opacity: 1 } }), []);
  // Placed on the phone or beside it for good: nothing passes under it.
  assert.deepEqual(await crossing([[0, FROM_BEHIND], [2, FROM_BEHIND]]), []);
  assert.deepEqual(await crossing([[0, FROM_AFAR], [2, FROM_AFAR]]), []);
  assert.match((await crossing([[0, FROM_AFAR], [1, FROM_AFAR], [1.4, FROM_BEHIND], [2, FROM_BEHIND]]))[0].suggestedFix, /^End the text at 1\.\d+ s/);
});

test("a result outside the close-up is found although it plays", async () => {
  const { issues } = await check(await confirmRecordings(withMoments([zoom(4)])));
  assert.deepEqual(codes(issues), ["MOMENT_HIDDEN"]);
  assert.equal(issues[0].shotId, "zoom");
  // Another shot that does show it is enough.
  assert.deepEqual((await check(await confirmRecordings(withMoments([zoom(3), whole(2, { screenSegment: { path: original, startSec: 2.2 } })])))).issues, []);
});

test("a final video needs confirmed recordings with the same content, a draft does not", async () => {
  const copy = file("copy.mp4");
  copyFileSync(original, copy);
  const scene = { ...base, shots: [whole(4, { screenSegment: { path: copy } })], recordings: [{ path: copy, moments: [TYPING, SAVED] }] };
  assert.deepEqual(codes((await check(scene)).issues), ["RECORDING_NOT_CONFIRMED"]);
  const confirmed = await confirmRecordings(scene);
  assert.equal(scene.recordings[0].sha256, undefined, "the given scene stays as it is");
  assert.deepEqual((await check(confirmed)).issues, []);
  copyFileSync(app("late.mp4", { typedAt: 2, savedAt: 3.5, durationSec: 5 }), copy);
  assert.deepEqual(codes((await check(confirmed)).issues), ["RECORDING_CHANGED"]);
  const critique = await critiqueScene({ scene: confirmed });
  assert.equal(critique.ok, false);
  const small = { ...confirmed, resolution: { width: 136, height: 240 } };
  await assert.rejects(renderVideo({ scene: small, outputPath: file("final.mp4") }), /RECORDING_CHANGED/);
  assert.equal(existsSync(file("final.mp4")), false);
  const draft = await renderVideo({ scene: small, outputPath: file("draft.mp4"), draft: true });
  assert.ok(draft.warnings.some((warning) => warning.includes("copy.mp4")), draft.warnings.join("\n"));
});

test("template text is not published", async () => {
  const text = (value) => ({ ...base, resolution: { width: 136, height: 240 }, shots: [whole(1)], overlays: [{ id: "title", kind: "headline", text: value, startSec: 0, endSec: 1 }] });
  assert.deepEqual(codes((await check(text("[Your headline]"))).issues), ["PLACEHOLDER_TEXT"]);
  await assert.rejects(renderVideo({ scene: text("[Your headline]"), outputPath: file("text.mp4") }), /PLACEHOLDER_TEXT/);
  assert.deepEqual((await check(text("Now [beta]"))).issues, []);
});

test("every change of a recording is listed with its time and place", async () => {
  const sheet = file("events.png");
  const { events, durationSec, palette } = await analyzeRecording({ videoPath: original, outputPath: sheet });
  assert.ok(Math.abs(durationSec - 4) < 0.06);
  assert.deepEqual(events.map((event) => event.kind), ["local", "screen"]);
  const [typing, saved] = events;
  assert.ok(Math.abs(typing.startSec - 1) < 0.06 && Math.abs(typing.endSec - 1.4) < 0.06, JSON.stringify(typing));
  const [x, y, w, h] = typing.rect;
  assert.ok(Math.abs(x - 40) < 6 && Math.abs(y - 200) < 6 && Math.abs(x + w - 180) < 6 && Math.abs(y + h - 256) < 8, JSON.stringify(typing.rect));
  assert.ok(Math.abs(saved.startSec - 2.5) < 0.06 && Math.abs(saved.stillSec - 1.5) < 0.11, JSON.stringify(saved));
  assert.equal(palette.mood, "dark");
  assert.ok(existsSync(sheet));
});

const scene = await confirmRecordings(withMoments([zoom(2.5), whole(2.5, { screenSegment: { path: original, startSec: 1.8 } })]));

test("a later action takes its shots along and leaves the camera alone", async () => {
  const late = app("later.mp4", { typedAt: 2, savedAt: 3.5, durationSec: 5 });
  const before = JSON.stringify(scene);
  const approval = await approveScene(scene);
  const { scene: next, matches, openPoints } = await swapRecording({ scene, fromPath: original, toPath: late });
  assert.equal(JSON.stringify(scene), before);
  assert.deepEqual(openPoints, []);
  for (const match of matches) assert.ok(match.result === "same_place" && Math.abs(match.shiftSec - 1) < 0.06, JSON.stringify(match));
  assert.ok(Math.abs(next.shots[0].screenSegment.startSec - 1) < 0.06);
  assert.ok(Math.abs(next.shots[0].action.startSec - 2) < 0.06);
  assert.deepEqual(codes((await check(next)).issues), ["RECORDING_NOT_CONFIRMED"]);
  assert.deepEqual((await check(await confirmRecordings(next))).issues, []);
  assert.deepEqual((await compareWithApproval(approval, next, ["recording"])).notAllowed, []);
});

test("a result the new recording lacks is reported and not passed over", async () => {
  const without = app("without.mp4", { typedAt: 2, durationSec: 3, savedAt: 9, result: false });
  const { scene: next, matches, openPoints } = await swapRecording({ scene, fromPath: original, toPath: without });
  assert.equal(matches.find((match) => match.momentId === "saved").result, "missing");
  assert.equal(openPoints.length > 0, true);
  await assert.rejects(confirmRecordings(next), /"saved": Not found/);
  assert.ok(codes((await check(next)).issues).includes("MOMENT_UNRESOLVED"));
  // Taking the note out without a look does not help either: the result is not there.
  const waved = structuredClone(next);
  delete waved.recordings[0].moments[1].check;
  assert.ok(codes((await check(await confirmRecordings(waved))).issues).includes("MOMENT_NOT_SHOWN"));
});

test("of two buttons that light up together, the one of the moment is found", async () => {
  const two = (name, y) => {
    const lit = (x, top, w, h) => `drawbox=x=${x}:y=${top}:w=${w}:h=${h}:color=0xFF7A2F:t=fill:enable='gte(t,0.99)'`;
    const mark = (x, top) => `drawbox=x=${x}:y=${top}:w=26:h=6:color=0xFFFFFF:t=fill`;
    ffmpeg(["-f", "lavfi", "-i", `color=c=0x181820:s=${W}x${H}:r=20:d=2`, "-vf", [lit(100, y, 70, 44), lit(20, 520, 230, 44), mark(110, y + 10), mark(122, y + 26)].join(","), "-pix_fmt", "yuv420p", file(name)]);
    return file(name);
  };
  const [old, next] = [two("two.mp4", 200), two("two-lower.mp4", 260)];
  const moments = [{ id: "pick", kind: "action", startSec: 0.8, endSec: 1.1, rect: [98, 198, 74, 48] }];
  const { matches } = await swapRecording({ scene: { ...base, shots: [whole(2, { screenSegment: { path: old } })], recordings: [{ path: old, moments }] }, fromPath: old, toPath: next });
  assert.equal(matches[0].result, "moved");
  assert.ok(Math.abs(matches[0].rect[0] - 98) <= 2 && Math.abs(matches[0].rect[1] - 258) <= 2, JSON.stringify(matches[0]));
});

test("a result is shown long enough only without a break, and an action not too fast", async () => {
  const [SEEN, GAP] = [{ ...SAVED, startSec: 2.6 }, { id: "gap", kind: "graphic", durationSec: 0.5 }];
  const part = (id, durationSec, extra = {}) => whole(durationSec, { id, screenSegment: { path: original, startSec: 2.7 }, ...extra });
  const issuesOf = async (shots, extra) => codes((await check(await confirmRecordings(withMoments(shots, [SEEN], extra)))).issues);
  assert.deepEqual(await issuesOf([part("a", 0.7), GAP, part("b", 0.7)]), ["MOMENT_NOT_SHOWN"]);
  assert.deepEqual(await issuesOf([part("a", 0.7), part("b", 0.7)]), []);
  // The frames of a crossfade show both shots at once and count for neither.
  assert.deepEqual(await issuesOf([part("a", 0.7), part("b", 0.7, { transitionIn: { type: "crossfade", durationSec: 0.3 } })]), ["MOMENT_NOT_SHOWN"]);
  const fast = whole(1, { screenSegment: { path: original, startSec: 0, playbackRate: 4 } });
  const long = { ...TYPING, startSec: 1, endSec: 2.2 };
  const { issues } = await check(await confirmRecordings(withMoments([fast], [long], NO_PROMISE)));
  assert.match(issues[0].message, /too fast to follow/);
});

test("a result that is there but too small to make out does not count", async () => {
  const far = whole(3, { screenSegment: { path: original, startSec: 2 }, viewport: { centerX: 0.5, centerY: 0.5, heightRatio: 0.25 } });
  const { issues } = await check(await confirmRecordings(withMoments([far], [SAVED])));
  assert.deepEqual(codes(issues), ["MOMENT_HIDDEN"]);
  assert.match(issues[0].measuredValue + issues[0].message, /too small/);
});

test("a moment that names a place where nothing happens is doubted", async () => {
  const doubts = async (moments) => (await critiqueScene({ scene: await confirmRecordings(withMoments([whole(4)], moments, NO_PROMISE)) })).issues.filter(({ code }) => code === "MOMENT_LOOKS_WRONG").map(({ momentId, severity }) => `${momentId} ${severity}`);
  assert.deepEqual(await doubts([TYPING, SAVED]), []);
  assert.deepEqual(await doubts([{ ...TYPING, startSec: 0.2, endSec: 0.6 }, SAVED]), ["typing warning"]);
  assert.deepEqual(await doubts([TYPING, { ...SAVED, startSec: 1.6 }]), ["saved warning"]);
});

test("a field at another place is found there", async () => {
  const moved = app("moved.mp4", { at: [70, 330] });
  const { scene: next, matches } = await swapRecording({ scene, fromPath: original, toPath: moved });
  const typing = matches.find((match) => match.momentId === "typing");
  assert.equal(typing.result, "moved");
  assert.ok(Math.abs(typing.shiftSec) < 0.11, JSON.stringify(typing));
  assert.ok(Math.abs(typing.rect[0] - 66) <= 4 && Math.abs(typing.rect[1] - 326) <= 4, JSON.stringify(typing.rect));
  assert.deepEqual(next.shots[0].action.rect, typing.rect);
});

test("a notification and another size change nothing, another export neither", async () => {
  for (const [name, options] of [["blip.mp4", { blip: 0.6 }], ["large.mp4", { size: 2 }]]) {
    const { scene: next, matches } = await swapRecording({ scene, fromPath: original, toPath: app(name, options) });
    for (const match of matches) assert.ok(match.result === "same_place" && Math.abs(match.shiftSec) < 0.06, `${name} ${JSON.stringify(match)}`);
    if (options.size) assert.deepEqual(next.shots[0].action.rect, TYPING.rect.map((n) => n * 2));
  }
  const again = file("again.mp4");
  ffmpeg(["-i", original, "-crf", "30", "-r", "30", again]);
  const { matches } = await swapRecording({ scene, fromPath: original, toPath: again });
  for (const match of matches) assert.ok(match.result === "same_place" && Math.abs(match.shiftSec) < 0.06, JSON.stringify(match));
});

test("a notification over the field itself does not count as the action coming later", async () => {
  // It covers the typed text for 0.2 s after the typing is done.
  const covered = file("covered.mp4");
  ffmpeg(["-i", original, "-vf", "drawbox=x=30:y=190:w=200:h=80:color=0xFF3050:t=fill:enable='between(t,1.89,2.05)'", "-crf", "16", "-pix_fmt", "yuv420p", covered]);
  const { matches } = await swapRecording({ scene, fromPath: original, toPath: covered });
  for (const match of matches) assert.ok(match.result === "same_place" && Math.abs(match.shiftSec) < 0.06 && !match.appearances, JSON.stringify(match));
});

test("a screen that comes back is told from its first showing", async () => {
  // The list is there at first, a detail from 1 s, and the list again from 2 s: the result is the second list.
  const pages = (name, detailAt, listAt, durationSec, again) => {
    const list = (from, to) => ["drawbox=x=20:y=60:w=230:h=80:color=0x30D080", "drawbox=x=30:y=75:w=90:h=14:color=0xFFFFFF"].map((box) => `${box}:t=fill:enable='between(t,${from - 0.01},${to - 0.011})'`);
    ffmpeg(["-f", "lavfi", "-i", `color=c=0x181820:s=${W}x${H}:r=20:d=${durationSec}`, "-vf", [...list(0, detailAt), ...list(listAt, again ?? 99)].join(","), "-crf", "16", "-pix_fmt", "yuv420p", file(name)]);
    return file(name);
  };
  const first = pages("pages.mp4", 1, 2, 4);
  const back = { id: "back", kind: "result", startSec: 2.1, rect: [20, 60, 230, 80] };
  const input = { ...base, shots: [whole(4, { screenSegment: { path: first } })], recordings: [{ path: first, moments: [back] }] };
  const same = await swapRecording({ scene: input, fromPath: first, toPath: pages("pages-same.mp4", 1, 2, 4) });
  assert.deepEqual([same.matches[0].result, same.openPoints], ["same_place", []]);
  assert.ok(Math.abs(same.matches[0].shiftSec) < 0.06, JSON.stringify(same.matches));
  const later = await swapRecording({ scene: input, fromPath: first, toPath: pages("pages-later.mp4", 1.5, 3, 5) });
  assert.ok(Math.abs(later.matches[0].shiftSec - 1) < 0.06, JSON.stringify(later.matches));
  // Without the first list nothing tells which of the two it was.
  const { matches, openPoints } = await swapRecording({ scene: input, fromPath: first, toPath: pages("pages-once.mp4", 0, 2, 4) });
  assert.deepEqual(matches[0].appearances, { before: 2, after: 1 });
  assert.match(openPoints.join(), /1 times in the new recording/);
});

test("a close-up moves with its action and keeps its own frame", async () => {
  const moved = app("moved-again.mp4", { at: [70, 330] });
  const input = structuredClone(scene);
  input.shots[0].action.rect = [40, 200, 120, 50];
  const [x, y, w, h] = (await swapRecording({ scene: input, fromPath: original, toPath: moved })).scene.shots[0].action.rect;
  assert.deepEqual([w, h], [120, 50]);
  assert.ok(Math.abs(x - 70) <= 4 && Math.abs(y - 330) <= 4, JSON.stringify([x, y]));
});

test("a card cut from the old recording is not left in the video", async () => {
  const [card, logo] = [file("thẻ.png"), file("logo.png")];
  await cutOut({ clipPath: original, rect: [20, 60, 230, 80], timeSec: 2.7, radiusPx: 8, outputPath: card });
  ffmpeg(["-f", "lavfi", "-i", "color=c=red:s=40x40", "-frames:v", "1", logo]);
  const image = (id, imagePath) => ({ id, kind: "logo", imagePath, startSec: 0, endSec: 1 });
  const { openPoints, imagesToCheck } = await swapRecording({ scene: { ...scene, overlays: [image("card", card), image("logo", logo)] }, fromPath: original, toPath: file("later.mp4") });
  assert.equal(openPoints.length, 1);
  assert.match(openPoints[0], /"card" shows a piece of the old recording.*--time 3\.7 --rect 20,60,230,80 --radius 8/);
  assert.deepEqual(imagesToCheck, [logo]);
});

test("swapping needs moments and the recording they were read from", async () => {
  await assert.rejects(swapRecording({ scene: { ...base, shots: [whole(2)] }, fromPath: original, toPath: original }), /lists no moments/);
  const wrong = structuredClone(scene);
  wrong.recordings[0].sha256 = "0".repeat(64);
  await assert.rejects(swapRecording({ scene: wrong, fromPath: original, toPath: original }), /has been replaced/);
});

test("an approval lets through only the parts that were named", async () => {
  const approval = JSON.parse(JSON.stringify(await approveScene({ ...scene, overlays: [{ id: "t", kind: "headline", text: "One", startSec: 0, endSec: 2 }] })));
  const change = (edit) => { const next = structuredClone(approval.scene); edit(next); return next; };
  const parts = async (edit, allow = []) => { const report = await compareWithApproval(approval, change(edit), allow); return [report.ok, report.changedParts]; };
  assert.deepEqual(await parts(() => {}), [true, []]);
  const blue = (next) => { next.background.rgb = [10, 20, 90]; };
  assert.deepEqual(await parts(blue), [false, ["background"]]);
  assert.deepEqual(await parts(blue, ["background"]), [true, ["background"]]);
  assert.deepEqual(await parts((next) => { next.overlays[0].text = "Two"; blue(next); }, ["background"]), [false, ["copy", "background"]]);
  assert.deepEqual(await parts((next) => { next.shots[1].motion.preset = "hero_outro"; }), [false, ["camera"]]);
  assert.deepEqual(await parts((next) => { next.deviceId = "galaxy-s26-ultra"; }).then(([ok, changed]) => [ok, changed.includes("device")]), [false, true]);
  assert.deepEqual(await parts((next) => { next.overlays[0].endSec = 1.5; }), [false, ["timing"]]);
});

test("an approval notices another file under the same name", async () => {
  const picture = file("card.png");
  const paint = (colour) => ffmpeg(["-f", "lavfi", "-i", `color=c=${colour}:s=80x40`, "-frames:v", "1", picture]);
  paint("red");
  const input = { ...base, shots: [whole(1)], overlays: [{ id: "card", kind: "logo", imagePath: picture, startSec: 0, endSec: 1 }] };
  const approval = await approveScene(input);
  paint("blue");
  const report = await compareWithApproval(approval, input);
  assert.deepEqual([report.ok, report.changedParts], [false, ["copy"]]);
});

test("another recording under a computed camera means a new first step", () => {
  const next = structuredClone(scene);
  next.shots[0].screenSegment.path = file("later.mp4");
  assert.equal(diffScenes(scene, next).minInvalidation, "step1");
});

test("the commands lead from a new recording to a final video", () => {
  const cli = (args) => {
    try {
      return { code: 0, out: JSON.parse(execFileSync(process.execPath, ["dist/cli.js", ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] })) };
    } catch (err) {
      return { code: err.status, out: err.stdout ? JSON.parse(err.stdout) : null, err: err.stderr };
    }
  };
  const [v1, v2, v3, approved] = ["v1.json", "v2.json", "v3.json", "approved.json"].map(file);
  writeFileSync(v1, JSON.stringify({ ...scene, resolution: { width: 136, height: 240 } }));
  assert.equal(cli(["approve", v1, "--save", approved]).code, 0);
  const swapped = cli(["swap-recording", v1, "--from", original, "--to", file("later.mp4"), "--save", v2, "--out", file("swap.png")]);
  assert.equal(swapped.code, 0, JSON.stringify(swapped));
  assert.ok(existsSync(file("swap.png")));
  assert.equal(cli(["render", "--scene", v2, "--out", file("v2.mp4")]).out.blockedByCritique, true);
  assert.equal(cli(["moments", v2, "--confirm", "--save", v3]).code, 0);
  assert.equal(cli(["diff-scene", approved, v3]).code, 1);
  assert.equal(cli(["render", "--scene", v3, "--out", file("v3.mp4"), "--approved", approved]).out.blockedByApproval, true);
  const done = cli(["render", "--scene", v3, "--out", file("v3.mp4"), "--approved", approved, "--allow", "recording"]);
  assert.equal(done.code, 0, JSON.stringify(done));
  assert.equal(done.out.moments.length, 2);
  assert.match(cli(["diff-scene", v1, v3, "--allow", "colour"]).err, /part/);
  assert.equal(readFileSync(v1, "utf8").includes("later.mp4"), false);
});

test("the sheet shows every moment", async () => {
  const report = await reviewMoments({ scene, outputPath: file("sheet.png") });
  assert.deepEqual(report.issues, []);
  assert.ok(existsSync(file("sheet.png")));
});

test("a caption on what the app shows is reported with a free place for it", async () => {
  // Bars like lines of text in the upper half of the recording; the lower half is empty.
  const busy = file("busy.mp4");
  const lines = Array.from({ length: 26 }, (_, i) => `drawbox=x=20:y=${20 + i * 11}:w=230:h=5:color=0xE8E8E8:t=fill`).join(",");
  ffmpeg(["-f", "lavfi", "-i", `color=c=0x181820:s=${W}x${H}:r=10:d=2`, "-vf", lines, "-pix_fmt", "yuv420p", busy]);
  const pose = { deviceRotationDeg: [0, 0, 0], cameraPosition: [0, 0, 0.2], cameraTarget: [0, 0, 0] };
  const input = (offsetYPx) => ({
    ...base, resolution: { width: 540, height: 960 },
    shots: [{ id: "close", durationSec: 2, screenSegment: { path: busy }, motion: { preset: "keyframes", floatAmplitude: 0, keyframes: [{ timeSec: 0, ...pose }, { timeSec: 2, ...pose }] } }],
    overlays: [{ id: "caption", kind: "headline", text: "Caption", slot: "top_safe", startSec: 0, endSec: 2, offsetYPx, allowScreenOverlap: true, backdrop: { colorRgb: [0, 0, 0], opacity: 0.6 } }],
  });
  const found = async (offsetYPx) => (await critiqueScene({ scene: input(offsetYPx) })).issues.find((issue) => issue.code === "TEXT_COVERS_APP");
  const issue = await found(0);
  assert.equal(issue?.severity, "warning");
  assert.equal(await found(Number(issue.suggestedFix.match(/offsetYPx to (-?\d+)/)[1])), undefined);
});

test("a shot that holds the last picture keeps holding it in another recording", async () => {
  const held = await confirmRecordings(withMoments([whole(4), whole(1, { id: "end", screenSegment: { path: original, startSec: 3.95 } })]));
  const { scene: next, openPoints } = await swapRecording({ scene: held, fromPath: original, toPath: app("longer.mp4", { typedAt: 2, savedAt: 3.5, durationSec: 5 }) });
  assert.deepEqual(openPoints, []);
  assert.ok(Math.abs(next.shots[1].screenSegment.startSec - 4.95) < 0.01, JSON.stringify(next.shots[1].screenSegment));
});

test("a caption with a backdrop may wait for the close-up, and none may leave the frame", async () => {
  const input = (extra) => ({ ...scene, resolution: { width: 540, height: 960 }, overlays: [{ id: "caption", kind: "headline", text: "Caption", shotId: "zoom", anchor: { xRatio: 0.5, yRatio: 0.75 }, ...extra }] });
  const found = async (extra) => codes((await critiqueScene({ scene: input(extra) })).issues.filter((issue) => issue.overlayId === "caption"));
  const backdrop = { colorRgb: [0, 0, 0], opacity: 0.6 };
  assert.ok(!(await found({ backdrop })).includes("TEXT_OVERLAPS_SCREEN"));
  assert.ok((await found({})).includes("TEXT_OVERLAPS_SCREEN"));
  assert.ok(!(await found({ backdrop })).includes("TEXT_LEAVES_FRAME"));
  assert.ok((await found({ backdrop, anchor: { xRatio: 0.95, yRatio: 0.75 } })).includes("TEXT_LEAVES_FRAME"));
});
