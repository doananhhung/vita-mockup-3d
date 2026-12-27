import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { readdirSync, writeFileSync, renameSync, existsSync, readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { freshDir, ffmpeg, decodeFrames, ffprobeJson } from "./helpers.mjs";
import {
  renderSequence,
  sequenceSchema,
  saveSequence,
  openSequence,
  auditRender,
  auditSequence,
  validateSequence,
} from "../dist/index.js";

const dir = freshDir("sequence");
const file = (name) => join(dir, name);
function fixture(name, src, rate = 24) {
  ffmpeg([
    "-f",
    "lavfi",
    "-i",
    src + ":r=" + rate + ":d=2",
    "-f",
    "lavfi",
    "-i",
    "sine=frequency=440:duration=2",
    "-pix_fmt",
    "yuv420p",
    "-c:v",
    "libx264",
    "-c:a",
    "aac",
    file(name),
  ]);
}
fixture("a.mp4", "testsrc2=size=180x360");
fixture("b.mp4", "color=red:size=320x180", 30);
const first = {
  kind: "footage",
  id: "a",
  durationSec: 1,
  footage: { path: "a.mp4", keepAudio: true, playbackRate: 1.25 },
};
const second = {
  kind: "footage",
  id: "b",
  durationSec: 1,
  footage: { path: "b.mp4", fit: "cover", matrix: "bt601" },
};
const scene = {
  schemaVersion: "sequence/v1",
  fps: 24,
  resolution: { width: 192, height: 320 },
  shots: [first, second],
};
const opts = (s, name) => ({ scene: s, root: dir, cacheDir: file("cache"), outputPath: file(name + ".mp4") });
const frames = (name) => decodeFrames(file(name + ".mp4"), 192, 320);
test("sequence: rejects ambiguous edits, overflow and dropped fields", () => {
  for (const shots of [
    [first, first],
    [{ ...first, durationSec: 0.01 }],
    [{ ...first, transitionIn: {} }],
    [{ ...first, footage: { ...first.footage, endSec: 0.5 } }],
    [],
    [{ ...first, footage: { ...first.footage, fit: "stretch" } }],
  ])
    assert.equal(sequenceSchema.safeParse({ ...scene, shots }).success, false);
  assert.equal(
    auditSequence(scene, { audio: false, requiredCopy: ["demo"], requiredIds: ["missing"] }).issues.length,
    3,
  );
});
test("sequence: two clips, two ratios, two rates, swaps and audio-only edits", async () => {
  const a = await renderSequence(opts(scene, "first"));
  assert.deepEqual(
    a.cuts.map((c) => c.hit),
    [false, false],
  );
  const mute = { ...first, footage: { ...first.footage, keepAudio: false } };
  const b = await renderSequence(opts({ ...scene, shots: [mute, second] }, "silent"));
  assert.deepEqual(
    b.cuts.map((c) => c.hit),
    [true, true],
  );
  const src = frames("first");
  assert.ok(frames("silent").every((v, i) => v.equals(src[i])));
  assert.equal(ffprobeJson(file("silent.mp4"), ["-show_streams"]).streams.length, 1);
  assert.ok((await auditRender(scene, file("silent.mp4"))).issues.some((x) => x.code === "AUDIO_TIMING"));
  const c = await renderSequence(opts({ ...scene, shots: [second, mute] }, "swap"));
  assert.equal(
    c.cuts.every((c) => c.hit),
    true,
  );
  assert.ok(frames("swap").every((v, i) => v.equals(src[(i + 24) % 48])));
  await assert.rejects(renderSequence(opts(scene, "first")), /exists/);
  const broken = file("cache/cuts-v1/" + readdirSync(file("cache/cuts-v1")).find((f) => f.endsWith(".mp4")));
  writeFileSync(broken, "broken");
  const d = await renderSequence(opts(scene, "repaired"));
  assert.equal(d.cuts.filter((c) => !c.hit).length, 1);
  assert.ok(frames("repaired").every((v, i) => v.equals(src[i])));
  fixture("b.mp4", "color=green:size=320x180");
  const e = await renderSequence(opts(scene, "newcontent"));
  assert.deepEqual(
    e.cuts.map((c) => c.hit),
    [true, false],
  );
  assert.ok(frames("newcontent").every((v, i) => v.equals(src[i]) === i < 24));
});
test("sequence: portable, no hidden dependency on cwd, rejects altered sources", async () => {
  await saveSequence(scene, file("saved"), dir);
  renameSync(file("saved"), file("moved"));
  const opened = await openSequence(file("moved"));
  const result = await renderSequence({ ...opts(opened, "reopen"), cacheDir: file("newcache") });
  assert.equal(result.audit.frames, 48);
  const old = frames("newcontent");
  assert.ok(frames("reopen").every((v, i) => v.equals(old[i])));
  writeFileSync(opened.shots[0].footage.path, "changed");
  await assert.rejects(openSequence(file("moved")), /changed/);
});
test("sequence: cancellation, missing inputs and source overrun do not leave outputs", async () => {
  await assert.rejects(renderSequence({ ...opts(scene, "cancel"), signal: AbortSignal.abort() }), /abort/i);
  await assert.rejects(validateSequence({ ...scene, shots: [{ ...first, durationSec: 4 }] }, dir), /short/);
  await assert.rejects(
    validateSequence({ ...scene, shots: [{ ...first, footage: { path: "missing.mp4" } }] }, dir),
    /ENOENT/,
  );
  await assert.rejects(
    renderSequence({ ...opts(scene, "cancel"), brief: { requiredIds: ["other"] } }),
    /MISSING_CUT/,
  );
  assert.equal(existsSync(file("cancel.mp4")), false);
});
test("sequence: separate concurrent outputs and cache disabled", async () => {
  const plan = { ...scene, shots: [{ ...second, durationSec: 0.5 }] };
  const res = await Promise.all(
    ["x", "y"].map((name) => renderSequence({ ...opts(plan, name), cutCacheBytes: 0 })),
  );
  for (const r of res) assert.equal(r.cacheBytes, 0);
  assert.ok(readFileSync(file("x.mp4")).length > 0);
});
test("sequence: moving projected panel and independent graphic title", async () => {
  const phone = {
    id: "phone",
    kind: "device",
    durationSec: 1,
    motion: { preset: "tilt_settle" },
    screenSegment: { path: "a.mp4" },
  };
  const title = {
    id: "title",
    kind: "graphic",
    durationSec: 1,
    overlays: [{ id: "text", kind: "headline", text: "Try it", fontSizePx: 20 }],
  };
  const popout = { rect: [0.2, 0.28, 0.5, 0.2], startSec: 0.1, endSec: 0.8, scale: 1.5 };
  const main = { ...scene, shots: [phone, second, title] };
  const pop = { ...main, shots: [{ ...phone, popout }, second, title] };
  await validateSequence(pop, dir);
  await renderSequence(opts(main, "main"));
  const r = await renderSequence({ ...opts(pop, "pop"), workers: 2, brief: { requiredCopy: ["Try it"] } });
  assert.deepEqual(
    r.cuts.map((c) => c.hit),
    [false, true, true],
  );
  const before = frames("main"),
    after = frames("pop");
  assert.ok(after[12].some((v, i) => Math.abs(v - before[12][i]) > 40));
  assert.ok(after.slice(24).every((v, i) => v.equals(before[i + 24])));
  await assert.rejects(
    renderSequence(
      opts({ ...pop, shots: [{ ...phone, popout: { ...popout, rect: [0, 0, 0.0001, 0.0001] } }] }, "invisible"),
    ),
    /no visible popout/,
  );
  assert.equal(existsSync(file("invisible.mp4")), false);
});
test("sequence CLI: handles a single arbitrary clip and review frame", () => {
  writeFileSync(file("single.json"), JSON.stringify({ ...scene, shots: [second] }));
  const cli = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
  const call = spawnSync(
    process.execPath,
    [cli, "sequence", "preview", "single.json", "frame.png", "--frame", "5", "--cache", "cli-cache"],
    { cwd: dir, encoding: "utf8" },
  );
  assert.equal(call.status, 0, call.stderr);
  assert.equal(existsSync(file("frame.png")), true);
});

test("brief frame limits, silent holds and source counts", () => {
  const r = auditSequence(scene, { exactFrames: 48, maxFrames: 48, suppliedClips: 3 });
  assert.equal(r.clipsUsed, 2);
  assert.deepEqual(
    r.issues.map((i) => i.code),
    ["CLIP_COUNT"],
  );
  assert.ok(auditSequence(scene, { maxFrames: 47 }).issues.some((i) => i.code === "FRAME_BUDGET"));
  assert.ok(auditSequence(scene, { exactFrames: 49 }).issues.some((i) => i.code === "FRAME_BUDGET"));
});
test("per-shot model, fit and matrix survive cache reuse", async () => {
  const shots = ["galaxy-s26-ultra", "iphone-duo"].map((deviceId) => ({
    id: deviceId,
    deviceId,
    kind: "device",
    durationSec: 0.5,
    screenSegment: { path: "a.mp4", fit: "safe", matrix: "bt709" },
  }));
  const config = { ...scene, shots };
  const result = await renderSequence(opts(config, "models"));
  assert.equal(result.audit.frames, 24);
  const changed = await renderSequence(
    opts(
      { ...scene, shots: shots.map((c) => ({ ...c, screenSegment: { ...c.screenSegment, matrix: "bt601" } })) },
      "matrix",
    ),
  );
  assert.ok(changed.cuts.every((c) => !c.hit));
  const matrixFrames = frames("matrix");
  assert.ok(frames("models").some((frame, i) => !frame.equals(matrixFrames[i])));
  const reordered = await renderSequence(opts({ ...scene, shots: [...shots].reverse() }, "flipped"));
  assert.ok(reordered.cuts.every((c) => c.hit));
});
