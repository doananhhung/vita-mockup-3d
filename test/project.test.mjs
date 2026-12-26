import test from "node:test";
import assert from "node:assert/strict";
import { writeFileSync, readFileSync } from "node:fs";
import { project, validateProjectScene } from "../dist/index.js";
import { freshDir } from "./helpers.mjs";
import { parseCommand } from "../dist/project/schema.js";
import { edit } from "../dist/project/plan.js";
const scene = {
  schemaVersion: "2.0",
  fps: 30,
  resolution: { width: 270, height: 480 },
  shots: [
    { id: "one", durationSec: 1 },
    { id: "two", durationSec: 1 },
  ],
  overlays: [{ id: "cta", text: "Try it", kind: "headline", slot: "top_safe", startSec: 0, endSec: 2 }],
};
const rules = {
  output: { kind: "mp4", width: 270, height: 480, fps: 30, timing: { exactFrames: 60 }, audio: "silent" },
  cta: { overlayId: "cta", text: "Try it" },
};
const request = { action: "concept", version: "a", idea: "demo", plan: { mode: "scene", scene }, rules };
const command = (request, requestId = "r") => ({ api: "project/v1", project: "test", requestId, request });
const child = {
  action: "derive",
  kind: "revision",
  version: "b",
  parent: "a",
  allow: ["copy@cta"],
  changes: [{ op: "copy", overlayId: "cta", text: "Next" }],
  rules: { ...rules, cta: { overlayId: "cta", text: "Next" } },
};

test("wire rejects ambiguous durations, unknown fields, empty changes and invalid ids", () => {
  for (const q of [
    { ...request, version: "../x" },
    { ...request, typo: true },
    { ...child, changes: [] },
    { ...child, allow: ["everything"] },
    { ...request, rules: { output: { ...rules.output, timing: { exactFrames: 60, maxFrames: 61 } } } },
  ])
    assert.throws(() => parseCommand(command(q)));
});
test("duration includes overlap and uses frame windows", () => {
  const s = structuredClone(scene);
  s.shots[1].transitionIn = { type: "crossfade", durationSec: 0.2 };
  s.overlays[0].endSec = 1.8;
  const r = { ...rules, windows: [{ shotId: "two", start: 24, endExclusive: 54 }] };
  assert.deepEqual(
    validateProjectScene(s, r).map((x) => x.actual),
    [54],
  );
  assert.deepEqual(validateProjectScene(s, { ...r, output: { ...r.output, timing: { maxFrames: 54 } } }), []);
});
test("duration, format and copy mismatches are reported together", () => {
  const r = structuredClone(rules);
  r.output.width = 300;
  r.output.timing.exactFrames = 59;
  r.cta.text = "Bad";
  assert.deepEqual(
    validateProjectScene(scene, r).map((x) => x.code),
    ["FORMAT_CONFLICT", "DURATION_CONFLICT", "CTA_CHANGED"],
  );
});
test("label cannot predate the source or overstate the visible interval", () => {
  const s = structuredClone(scene);
  s.shots[0].screenSegment = { path: "a.mp4", startSec: 0, endSec: 1 };
  s.recordings = [{ path: "a.mp4", moments: [{ id: "m", kind: "result", startSec: 0.5, endSec: 1 }] }];
  s.overlays[0].endSec = 1;
  const r = { ...rules, moments: [{ shotId: "one", momentId: "m", labelId: "cta", minVisibleFrames: 15 }] };
  assert.equal(validateProjectScene(s, r)[0].code, "TIMING_CONFLICT");
  s.overlays[0].startSec = 0.5;
  assert.deepEqual(validateProjectScene(s, r), []);
  r.moments[0].minVisibleFrames = 16;
  assert.equal(validateProjectScene(s, r)[0].code, "TIMING_CONFLICT");
});
test("copy cannot delete constraints or change unrelated rules", () => {
  assert.throws(() => edit(scene, rules, { ...child, rules: { output: rules.output } }), /CHANGE_DENIED/);
  assert.throws(() => edit(scene, rules, { ...child, changes: [...child.changes, ...child.changes] }), /DUPLICATE/);
});
test("immutable parent, replay, narrow changes, approval and restore", async () => {
  const root = freshDir("project-main");
  const run = (q, i) => project.execute(command(q, i), { root });
  const a = await run(request, "a");
  assert.equal(a.status, "ok", JSON.stringify(a));
  assert.deepEqual((await run(request, "a")).result, a.result);
  assert.equal((await run(child, "a")).problems[0].code, "CONFLICT");
  assert.equal((await run(request, "b")).problems[0].code, "DUPLICATE");
  const approval = await run({ action: "approve", version: "a", sceneHash: a.result.sceneHash }, "ap");
  assert.equal(approval.status, "ok", JSON.stringify(approval));
  const b = await run(child, "c");
  assert.equal(b.status, "ok", JSON.stringify(b));
  assert.equal(JSON.parse(readFileSync(root + "/" + a.result.scenePath)).scene.overlays[0].text, "Try it");
  const altered = structuredClone(scene);
  altered.shots[0].motion = { preset: "gentle_float", yawStartDeg: 30 };
  const invalid = await run({ ...child, version: "x", rules, changes: [{ op: "scene", value: altered }] }, "d");
  assert.equal(invalid.problems[0].code, "CHANGE_DENIED", JSON.stringify(invalid));
  const pack = await run({ action: "bundle", directory: "bundle", version: "b" }, "e");
  assert.equal(pack.status, "ok");
  const restored = await project.execute(
    { ...command({ action: "restore", directory: "bundle" }), project: "copy" },
    { root },
  );
  assert.equal(restored.result.sceneHash, b.result.sceneHash);
});
test("missing, escaped, and changed assets cannot reach renderer", async () => {
  const root = freshDir("project-media");
  const s = structuredClone(scene);
  const run = (p, i) => {
    s.shots[0].screenSegment = { path: p };
    return project.execute(command({ ...request, plan: { mode: "scene", scene: s } }, i), { root });
  };
  assert.equal((await run("../a.mp4", "a")).status, "blocked");
  assert.equal((await run("a.mp4", "b")).status, "needs_input");
  writeFileSync(root + "/a.mp4", "initial");
  assert.equal((await run("a.mp4", "c")).status, "ok");
  writeFileSync(root + "/a.mp4", "changed");
  const r = await project.execute(command({ action: "render", version: "a", quality: "draft", outputPath: "x.mp4" }), {
    root,
  });
  assert.equal(r.problems[0].code, "ASSET_CHANGED");
});
