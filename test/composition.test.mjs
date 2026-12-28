import test from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { readFileSync } from "node:fs";
import { freshDir, ffmpeg } from "./helpers.mjs";
import {
  auditSequence,
  sequenceSchema,
  previewSequence,
  deliverSequence,
  openSequence,
  validateSequence,
  verifyDelivery,
} from "../dist/index.js";

const root = freshDir("composition"),
  f = (name) => join(root, name),
  cacheDir = f("cache");
ffmpeg([
  "-f",
  "lavfi",
  "-i",
  "testsrc2=size=192x320:r=24:d=2",
  "-pix_fmt",
  "yuv420p",
  "-c:v",
  "libx264",
  f("clip.mp4"),
]);
const band = { edge: "top", size: 0.2, text: "Ghi chú", font: 18, bg: "#101838", fg: "#ffffff" };
const clip = { path: "clip.mp4", matrix: "bt709" };
const cut = { kind: "footage", id: "one", durationSec: 0.5, footage: clip, band };
const scene = {
  schemaVersion: "sequence/v1",
  fps: 24,
  resolution: { width: 192, height: 320 },
  shots: [
    { ...cut, holdSec: 1 },
    { ...cut, id: "two", footage: { ...clip, startSec: 1 } },
  ],
};
const change = () => structuredClone(scene);
const send = (scene, name, extra = {}) =>
  deliverSequence({ scene, root, cacheDir, directory: f(name), bundle: true, ...extra });

test("middle hold shares timebase with previews, bundle, scoped edits and audit", async () => {
  const a = await send(scene, "a");
  assert.equal(a.frames, 48);
  assert.deepEqual(
    a.cuts.map((c) => c.frames),
    [36, 12],
  );
  const parent = f("a/video.mp4.manifest.json");
  const restored = await openSequence(f("a/project"));
  assert.equal((await verifyDelivery(restored, a.outputPath)).status, "PASS");
  for (const frame of [11, 35, 36]) await previewSequence(scene, f(frame + ".png"), [frame], root);
  assert.deepEqual(readFileSync(f("11.png")), readFileSync(f("35.png")));
  assert.notDeepEqual(readFileSync(f("35.png")), readFileSync(f("36.png")));
  const edited = change();
  edited.shots[0].band = { ...band, text: "Ghi nhanh" };
  const lock = { parent, allowedShots: ["one"], copyOnly: true };
  const b = await send(edited, "b", lock);
  assert.deepEqual(b.changed, ["one"]);
  assert.ok(b.cuts.every((c) => c.hit));
  const clean = await send(edited, "clean", { cutCacheBytes: 0 });
  assert.deepEqual(readFileSync(b.outputPath), readFileSync(clean.outputPath));
  edited.shots[0].band.edge = "bottom";
  await assert.rejects(send(edited, "bad", lock), /NOT_COPY_ONLY/);
  edited.shots[0].band.text = "W".repeat(60);
  await assert.rejects(send(edited, "overflow"), /shorten/);
});
test("bands combine only across uninterrupted matching cuts", async () => {
  const s = change();
  s.shots[0].holdSec = undefined;
  for (const c of s.shots) c.band = { ...band, text: "A B C" };
  const reading = async () => (await validateSequence(s, root)).issues.filter((i) => i.code === "READING_TIME").length;
  assert.equal(await reading(), 0);
  s.shots[1].band.edge = "bottom";
  assert.equal(await reading(), 2);
  for (const n of [-1, 0.01, 31]) {
    s.shots[0].holdSec = n;
    assert.equal(sequenceSchema.safeParse(s).success, false);
  }
  s.shots[0].holdSec = 1;
  s.shots[1].footage.keepAudio = true;
  assert.throws(() => auditSequence(s), /silent/);
});
test("device band, touch anchors and camera review", async () => {
  const popout = {
    rect: [0.2, 0.25, 0.5, 0.2],
    destination: [0.5, 0.55],
    startSec: 0,
    endSec: 1,
    shadow: "layered",
    tap: { timeSec: 0.3, point: [0.4, 0.35], anchor: "card" },
  };
  const phone = {
    id: "phone",
    kind: "device",
    durationSec: 1,
    screenSegment: clip,
    popout,
    band,
    motion: { preset: "tilt_settle" },
  };
  const s = { ...scene, shots: [phone, { ...phone, id: "next", motion: { preset: "closeup_hold" } }] };
  assert.ok(auditSequence(s).issues.some((i) => i.code === "CAMERA_JUMP"));
  await previewSequence(s, f("card.png"), [9], root);
  popout.tap.anchor = "screen";
  await previewSequence(s, f("screen.png"), [9], root);
  assert.notDeepEqual(readFileSync(f("card.png")), readFileSync(f("screen.png")));
  popout.tap.point = [0, 0];
  assert.throws(() => auditSequence(s), /Tap/);
});
test("cold device pipeline verifies held frames and preserves copy edits", async () => {
  const phone = { id: "d", kind: "device", durationSec: 0.5, screenSegment: clip, band, holdSec: 0.5 };
  const s = { ...scene, shots: [phone, cut] };
  const a = await send(s, "device");
  assert.equal(a.frames, 36);
  assert.equal(a.cuts[0].hit, false);
  const b = await send({ ...s, shots: [{ ...phone, band: { ...band, text: "Đổi chữ" } }, cut] }, "device2", {
    parent: f("device/video.mp4.manifest.json"),
    allowedShots: ["d"],
    copyOnly: true,
  });
  assert.deepEqual(b.changed, ["d"]);
  assert.ok(b.cuts.every((c) => c.hit));
});
