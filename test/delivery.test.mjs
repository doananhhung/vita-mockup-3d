import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { copyFileSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { freshDir, ffmpeg } from "./helpers.mjs";
import {
  deliverSequence,
  renderSequence,
  verifyDelivery,
  inspectOutput,
  openSequence,
  previewSequence,
  reviewVideo,
} from "../dist/index.js";
import { execFileSync } from "node:child_process";
const root = freshDir("delivery"),
  f = (n) => join(root, n),
  cacheDir = f("cache");
ffmpeg([
  "-f",
  "lavfi",
  "-i",
  "testsrc2=size=192x320:r=24:d=3",
  "-f",
  "lavfi",
  "-i",
  "sine=frequency=330:duration=3",
  "-pix_fmt",
  "yuv420p",
  "-c:v",
  "libx264",
  "-c:a",
  "aac",
  f("source.mp4"),
]);
const clip = { kind: "footage", id: "clip", durationSec: 1, footage: { path: "source.mp4", matrix: "bt709", startSec: 0.5 } };
const title = (text) => ({
  kind: "graphic",
  id: "title",
  durationSec: 2,
  background: { type: "solid", rgb: [3, 7, 12] },
  overlays: [{ id: "action", kind: "headline", colorRgb: [255, 255, 255], slot: "center", fontSizePx: 24, text }],
});
const scene = {
  schemaVersion: "sequence/v1",
  resolution: { width: 192, height: 320 },
  fps: 24,
  shots: [clip, title("First")],
};
const edited = { ...scene, shots: [clip, title("Next")] };
const raw = (file) =>
  execFileSync(
    "ffmpeg",
    ["-v", "error", "-i", file, "-frames:v", "1", "-pix_fmt", "rgb24", "-f", "rawvideo", "-"],
    { maxBuffer: 8000000 },
  );
test("delivery binds scene, asset, build and output across a portable move", async () => {
  const one = await deliverSequence({ root, cacheDir, scene, directory: f("one"), quality: {}, bundle: true });
  assert.notEqual(one.status, "FAIL");
  const video = one.outputPath,
    parent = video + ".manifest.json";
  const project = await openSequence(f("one/project"));
  assert.equal((await verifyDelivery(project, video)).status, "PASS");
  const layoutChange = {
    ...scene,
    shots: [clip, { ...title("Next"), background: { type: "solid", rgb: [80, 30, 10] } }],
  };
  await assert.rejects(
    renderSequence({
      root,
      scene: layoutChange,
      parent,
      allowedShots: ["title"],
      copyOnly: true,
      outputPath: f("not-copy.mp4"),
    }),
    /NOT_COPY_ONLY/,
  );
  const two = await deliverSequence({
    copyOnly: true,
    root,
    cacheDir,
    scene: edited,
    directory: f("two"),
    parent,
    allowedShots: ["title"],
  });
  assert.deepEqual(two.changed, ["title"]);
  assert.deepEqual(
    two.cuts.map((c) => c.hit),
    [true, false],
  );
  for (const [input, target, expected] of [
    [scene, video, "PASS"],
    [scene, two.outputPath, "FAIL"],
    [edited, video, "FAIL"],
    [edited, two.outputPath, "PASS"],
  ]) {
    assert.equal((await verifyDelivery(input, target, { root })).status, expected);
  }
  const bad = await verifyDelivery(edited, two.outputPath, { root, parent, allowedShots: ["clip"] });
  assert.equal(bad.status, "FAIL");
  assert.ok(bad.issues.some((i) => i.code === "UNEXPECTED_EDIT"));
  await assert.rejects(
    renderSequence({ root, scene: edited, parent, allowedShots: ["clip"], outputPath: f("denied.mp4") }),
    /UNEXPECTED_EDIT/,
  );
  assert.ok(!existsSync(f("denied.mp4")));
  copyFileSync(video, f("renamed.mp4"));
  assert.equal((await verifyDelivery(scene, f("renamed.mp4"), { root })).status, "UNVERIFIED");
  assert.equal((await verifyDelivery(scene, f("renamed.mp4"), { root, receipt: parent })).status, "PASS");
  assert.ok(
    (await verifyDelivery(scene, two.outputPath, { root, receipt: parent })).issues.some(
      (i) => i.code === "WRONG_OUTPUT",
    ),
  );
  const rec = JSON.parse(readFileSync(parent));
  rec.build.fingerprint = "0".repeat(64);
  writeFileSync(f("other.json"), JSON.stringify(rec));
  assert.equal((await verifyDelivery(scene, video, { root, receipt: f("other.json") })).status, "FAIL");
  const moved = {
    ...scene,
    shots: [{ ...clip, footage: { ...clip.footage, path: "other.mp4" } }, title("First")],
  };
  copyFileSync(f("source.mp4"), f("other.mp4"));
  assert.equal((await verifyDelivery(moved, video, { root })).status, "PASS");
  copyFileSync(video, f("other.mp4"));
  assert.ok((await verifyDelivery(moved, video, { root })).issues.some((i) => i.code === "WRONG_SOURCE"));
  assert.equal((await inspectOutput(scene, video)).issues.length, 0);
  assert.ok(
    (await inspectOutput(scene, video, { motionRequired: ["title"] })).issues.some(
      (i) => i.code === "STILL" && i.level === "error",
    ),
  );
});
test("direct mixed preview tracks actual decoded frames including popout and trim", async () => {
  const s = {
    ...scene,
    shots: [
      {
        kind: "device",
        id: "phone",
        durationSec: 1,
        screenSegment: { path: "source.mp4", matrix: "bt709", startSec: 0.5 },
        motion: { preset: "tilt_settle" },
        popout: { rect: [0.25, 0.3, 0.4, 0.2], startSec: 0.1, endSec: 0.9, scale: 1.6 },
      },
      clip,
      title("Final"),
    ],
  };
  const frames = [12, 24, 42, 70];
  await previewSequence(s, f("direct.png"), frames, root);
  const result = await renderSequence({ scene: s, root, cacheDir, outputPath: f("test.mp4") });
  await reviewVideo(s, result.outputPath, f("review.png"), frames);
  const a = raw(f("direct.png")),
    b = raw(f("review.png"));
  assert.equal(a.length, b.length);
  for (let col = 0; col < 4; col++) {
    let sum = 0;
    for (let y = 0; y < 480; y++)
      for (let x = 0; x < 360 * 3; x++) {
        const i = (y * 1440 + col * 360) * 3 + x;
        sum += Math.abs(a[i] - b[i]);
      }
    assert.ok(sum / (360 * 480 * 3) < 9, "preview mismatch " + col + " " + sum / (360 * 480 * 3));
  }
  await assert.rejects(previewSequence(s, f("err.png"), [96], root), /valid/);
});
test("explicit audio target only, no fixed loudness for silent briefs", async () => {
  const s = { ...scene, shots: [{ ...clip, footage: { ...clip.footage, keepAudio: true } }] };
  const r = await renderSequence({ scene: s, root, cacheDir, outputPath: f("audio.mp4") });
  const a = await inspectOutput(s, r.outputPath, { loudness: { minLUFS: -60, maxLUFS: 0, maxPeakDbTP: 0 } });
  assert.ok(Number.isFinite(a.audio.lufs));
  assert.equal(a.issues.length, 0);
  const b = await inspectOutput(s, r.outputPath, { loudness: { minLUFS: -1, maxLUFS: 0, maxPeakDbTP: 0 } });
  assert.equal(b.issues[0].code, "LOUDNESS");
});

test("copied master keeps brief warnings without report, brief or duplicate findings", async () => {
  const brief = { minShotSec: 1.5 };
  const r = await deliverSequence({ root, scene, directory: f("short"), brief });
  assert.equal(r.status, "WARN");
  const video = f("portable.mp4");
  copyFileSync(r.outputPath, video);
  const manifest = video + ".manifest.json";
  copyFileSync(r.outputPath + ".manifest.json", manifest);
  for (const policy of [undefined, brief]) {
    const checked = await verifyDelivery(scene, video, { root, brief: policy });
    assert.equal(checked.status, "WARN");
    assert.deepEqual(checked.issues, r.issues);
  }
  const legacy = JSON.parse(readFileSync(manifest));
  delete legacy.findings;
  writeFileSync(manifest, JSON.stringify(legacy));
  const unknown = await verifyDelivery(scene, video, { root });
  assert.equal(unknown.status, "WARN");
  assert.ok(unknown.issues.some(i => i.code === "NO_FINDINGS"));
});
test("a failed motion check survives a later ordinary audit", async () => {
  const r = await deliverSequence({ root, scene, directory: f("still"), quality: { motionRequired: ["title"] } });
  assert.equal(r.status, "FAIL");
  const checked = await verifyDelivery(scene, r.outputPath, { root });
  assert.equal(checked.status, "FAIL");
  assert.ok(checked.issues.some(i => i.code === "STILL" && i.shot === "title"));
});

test("changing the accents or case of a single-line CTA keeps the adjacent headline fixed", async () => {
  const card = (text) => ({
    ...scene,
    resolution: { width: 720, height: 1280 },
    shots: [{
      ...title("Review your choices"),
      overlays: [
        { ...title("Review your choices").overlays[0], fontSizePx: 52, offsetYPx: -100 },
        { id: "cta", kind: "cta_pill", text, slot: "center", fontSizePx: 40, offsetYPx: 120 },
      ],
    }],
  });
  const samples = [];
  for (const text of ["Đăng ký tư vấn", "Khám phá VF 3", "THỬ NGAY", "Go"]) {
    const file = f("button-" + samples.length + ".png");
    await previewSequence(card(text), file, [30], root);
    samples.push(raw(file));
  }
  const split = 720 * 640 * 3;
  const upper = samples[0].subarray(0, split);
  assert.ok(upper.some((v) => v > 180), "headline is visible");
  for (const image of samples.slice(1)) {
    assert.ok(upper.equals(image.subarray(0, split)), "headline pixels moved");
    assert.ok(!samples[0].subarray(split).equals(image.subarray(split)), "button did not change");
  }
});
