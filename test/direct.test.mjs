// From a brief to an ad, and from a faulty scene to one without faults. The clip is made of boxes.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { adBriefSchema, approveScene, confirmRecordings, critiqueScene, directAd, draftBrief, getCompactSchemaReference, improveScene, normalizeScene } from "../dist/index.js";
import { ffmpeg, freshDir } from "./helpers.mjs";

const dir = freshDir("direct");
const clip = path.join(dir, "app.mp4");
/** A field is filled from 1 to 1.5 s, and at 3 s a page with the result covers the screen. */
const at = (from, box) => `drawbox=${box}:t=fill:enable='gte(t,${from - 0.01})'`;
ffmpeg(["-f", "lavfi", "-i", "color=c=0x181820:s=270x584:r=20:d=5", "-vf", [
  "drawbox=x=20:y=30:w=120:h=20:color=0xE0E0E0:t=fill", ...[0, 1, 2, 3, 4].map((i) => at(1 + i * 0.1, `x=${40 + i * 24}:y=200:w=16:h=${16 + i * 4}:color=0xFFB020`)),
  at(3, "x=0:y=0:w=270:h=584:color=0x203040"), at(3, "x=20:y=60:w=230:h=160:color=0x30D080"), at(3, "x=36:y=80:w=120:h=20:color=0xFFFFFF"),
].join(","), "-pix_fmt", "yuv420p", clip]);
const TYPE = { id: "type", kind: "action", startSec: 1, endSec: 1.5, rect: [36, 196, 124, 40] };
const DONE = { id: "done", kind: "result", startSec: 3.1, rect: [20, 60, 230, 160] };
const copy = { hook: ["Now"], promise: "Write it *once*", moments: { type: "Fill it in", done: "It is *there*" }, name: "Boxes", cta: "Try it" };
const brief = { purpose: "feature_demo", recording: { path: clip, moments: [TYPE, DONE] }, copy };
const quick = (extra) => directAd({ brief: { ...brief, ...extra }, search: false });
const ids = ({ scene }) => scene.shots.map(({ id }) => id);

test("an ad made from a brief passes every check once its moments are confirmed", async () => {
  const { ok, scene, decisions, missing, cutsSec, durationSec } = await directAd({ brief });
  assert.deepEqual([ok, missing], [true, []]);
  assert.deepEqual(ids({ scene }), ["word-1", "reveal", "step-type", "result-done", "endcard"]);
  assert.equal(cutsSec.length, 4);
  assert.ok(durationSec < 16, String(durationSec));
  assert.ok(decisions.every(({ why, tried }) => why && tried.length > 0));
  const { issues } = await critiqueScene({ scene: await confirmRecordings(scene) });
  assert.deepEqual(issues.filter(({ severity, code }) => severity === "error" || code === "REPEATED_PART" || code === "LATE_PHONE"), []);
});

test("the shots follow from the brief: moments, words and purpose decide which there are", async () => {
  assert.deepEqual(ids(await quick({ copy: { ...copy, hook: [], problem: "Lost it?", strengths: ["Fast"], overview: "All of it", facts: ["Free"] } })),
    ["problem", "reveal", "step-type", "result-done", "facts", "strength-1", "overview", "endcard"]);
  assert.deepEqual(ids(await quick({ pace: "calm" })), ["reveal", "step-type", "result-done", "endcard"]);
  assert.deepEqual(ids(await quick({ purpose: "device", recording: { path: clip }, copy: { ...copy, hook: [], moments: {} } })), ["reveal", "detail", "whole", "endcard"]);
  const again = await quick({});
  assert.deepEqual(again.scene, (await quick({})).scene, "the same brief gives the same scene");
  assert.notDeepEqual(again.scene.shots, (await quick({ variant: 1 })).scene.shots);
});

test("the creator decides: a chosen take, a shot left out, a length", async () => {
  const { decisions } = await quick({});
  const [other] = decisions.find(({ shotId }) => shotId === "result-done").alternatives;
  const chosen = await quick({ choices: { "result-done": other }, without: ["word-1"] });
  assert.equal(chosen.decisions.find(({ shotId }) => shotId === "result-done").choice, other);
  assert.equal(ids(chosen)[0], "reveal");
  await assert.rejects(quick({ choices: { "result-done": "fly away" } }), /fly away/);
  await assert.rejects(quick({ without: ["reveel"] }), /reveal/);
  const short = await quick({ copy: { ...copy, problem: "Lost?", overview: "All of it", strengths: ["Fast"] }, maxDurationSec: 13 });
  assert.ok(short.durationSec <= 13 && ids(short).includes("result-done") && !ids(short).includes("overview"), JSON.stringify(ids(short)));
  assert.match(short.notes.join(), /"overview"/);
});

test("a small result is filmed close, a large one as a whole", async () => {
  const choice = async (rect) => (await quick({ recording: { path: clip, moments: [TYPE, { ...DONE, rect }] } })).decisions.find(({ shotId }) => shotId === "result-done").choice;
  assert.match(await choice([20, 60, 230, 110]), /^close-up/);
  assert.doesNotMatch(await choice([20, 60, 230, 260]), /^close-up/);
});

test("what only a person can know is asked for and not made up", async () => {
  const { ok, missing, scene } = await quick({ recording: { path: clip, moments: [TYPE] }, copy: { moments: {} } });
  assert.equal(ok, false);
  for (const field of [/copy.promise/, /copy.moments.type/, /copy.name/, /copy.cta/, /a result/]) assert.match(missing.join("\n"), field);
  assert.ok((await critiqueScene({ scene })).issues.some(({ code }) => code === "PLACEHOLDER_TEXT"));
  const draft = await draftBrief(clip);
  assert.ok(draft.recording.moments.length >= 2 && draft.recording.moments.every(({ check }) => check));
  await assert.rejects(confirmRecordings((await directAd({ brief: draft, search: false })).scene), /still have to be settled/);
});

test("each part of the recording plays once, and long waits are cut out", async () => {
  const { scene } = await quick({});
  const parts = normalizeScene(scene).shots.flatMap(({ frameCount, devices: [device] }) => {
    const segment = device?.screenSegment;
    return segment && (segment.endSec ?? 5) - segment.startSec > 0.1 ? [[segment.startSec, Math.min(segment.endSec ?? 5, segment.startSec + frameCount / 30 - (segment.playAtSec ?? 0))]] : [];
  });
  for (let i = 1; i < parts.length; i++) assert.ok(parts[i][0] >= parts[i - 1][1] - 0.02, JSON.stringify(parts));
});

test("improve repairs places and lengths, logs each round and leaves words and moments alone", async () => {
  const { scene: good } = await quick({ copy: { ...copy, hook: [] } });
  const scene = await confirmRecordings(good);
  const bad = structuredClone(scene);
  Object.assign(bad.overlays.find(({ id }) => id === "result-done-title"), { anchor: { xRatio: 0.5, yRatio: 0.55 } });
  assert.equal((await critiqueScene({ scene: bad })).ok, false);
  const seen = [];
  const { ok, scene: next, rounds } = await improveScene({ scene: bad, onRound: ({ round }) => void seen.push(round) });
  assert.equal(ok, true);
  assert.ok(rounds[0].changes.some(({ target, kept }) => target === "text result-done-title" && kept), JSON.stringify(rounds));
  assert.deepEqual(seen, rounds.filter(({ changes }) => changes.length).map(({ round }) => round).slice(0, seen.length));
  assert.deepEqual([next.recordings, next.purpose, next.overlays.map(({ text }) => text)], [bad.recordings, bad.purpose, bad.overlays.map(({ text }) => text)]);
  // With an approval, nothing that is not allowed changes, also when that leaves an error.
  const approval = await approveScene(bad);
  const locked = await improveScene({ scene: bad, approval, allow: ["background"], maxRounds: 1 });
  assert.equal(locked.ok, false);
  assert.deepEqual(locked.scene, bad);
  assert.match(JSON.stringify(locked.rounds), /does not let/);
});

test("a missing result is left for a decision, never dropped", async () => {
  const { scene } = await quick({ copy: { ...copy, hook: [] } });
  const without = await confirmRecordings({
    ...scene, overlays: scene.overlays.filter(({ shotId }) => shotId !== "step-type"),
    shots: scene.shots.filter(({ id }) => id !== "step-type").map((shot) => ({ ...shot, screenSegment: { path: clip, startSec: 0, endSec: 1.6 } })),
  });
  const { ok, open, scene: next } = await improveScene({ scene: without, maxRounds: 2 });
  assert.equal(ok, false);
  assert.ok(open.some(({ code, momentId }) => code === "MOMENT_NOT_SHOWN" && momentId === "done"));
  assert.deepEqual(next.recordings, without.recordings);
});

test("schema brief names every field, and its example is a valid brief", () => {
  const reference = getCompactSchemaReference("brief");
  for (const key of [...Object.keys(adBriefSchema.shape), ...Object.keys(adBriefSchema.shape.recording.shape), ...Object.keys(adBriefSchema.shape.copy.parse({}))]) assert.match(reference, new RegExp(`\\b${key}\\b`), key);
  assert.equal(adBriefSchema.safeParse(JSON.parse(reference.match(/Example: (.*)$/m)[1])).success, true);
  for (const key of ["problem", "promise", "factsTitle", "overview", "name", "cta"]) assert.match(reference, new RegExp(`${key}\\?`));
});

test("a tall ad keeps clear of the buttons of TikTok unless the brief says otherwise", async () => {
  assert.equal((await quick({})).scene.safeZone, "tiktok");
  assert.equal((await quick({ safeZone: "shorts" })).scene.safeZone, "shorts");
  assert.equal((await quick({ aspect: "4:5" })).scene.safeZone, "none");
});

test("the commands go from a recording to a scene", () => {
  const cli = (...args) => JSON.parse(execFileSync(process.execPath, [fileURLToPath(new URL("../dist/cli.js", import.meta.url)), ...args], { encoding: "utf8", cwd: dir }));
  assert.ok(cli("direct", "--draft", clip, "--save", "draft.json").changes >= 2);
  writeFileSync(path.join(dir, "brief.json"), JSON.stringify(brief));
  const made = cli("direct", "brief.json", "--save", "scene.json", "--no-search");
  assert.deepEqual([made.missing, made.decisions.length], [[], 5]);
  cli("moments", "scene.json", "--confirm", "--save", "confirmed.json");
  const log = cli("improve", "confirmed.json", "--save", "better.json", "--log", "log.json", "--rounds", "1", "--overwrite");
  assert.deepEqual(JSON.parse(readFileSync(path.join(dir, "log.json"), "utf8")).rounds, log.rounds);
});
