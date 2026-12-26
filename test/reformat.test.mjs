// The same ad in another frame shape: only where things stand and how big they are may change.
import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { approveScene, ASPECT_RESOLUTIONS, compareWithApproval, critiqueScene, normalizeScene, reformatScene } from "../dist/index.js";
import { ffmpeg, freshDir } from "./helpers.mjs";

const clip = path.join(freshDir("reformat"), "app.mp4");
ffmpeg(["-f", "lavfi", "-i", "color=c=0xF2F4F8:s=270x584:r=20:d=4", "-vf", "drawbox=x=20:y=60:w=230:h=80:color=0x3366CC:t=fill:enable='gte(t,0.99)'", "-pix_fmt", "yuv420p", clip]);

const text = (id, shotId, words, xRatio, yRatio, extra = {}) => ({ id, kind: "headline", shotId, text: words, anchor: { xRatio, yRatio }, fontSizePx: 26, colorRgb: [255, 255, 255], ...extra });
const scene = {
  schemaVersion: "2.0", purpose: "device", resolution: { width: 270, height: 480 }, fps: 10,
  background: { type: "solid", rgb: [16, 34, 40] },
  shots: [
    { id: "phone", durationSec: 1.6, motion: { preset: "tilt_settle" }, screenSegment: { path: clip }, viewport: { centerX: 0.5, centerY: 0.62, heightRatio: 0.66 } },
    { id: "words", kind: "graphic", durationSec: 1.6 },
  ],
  overlays: [text("title", "phone", "See it *now*", 0.5, 0.12), text("end", "words", "Try it today", 0.5, 0.5)],
};

for (const aspect of ["16:9", "1:1"]) {
  test(`a tall ad in ${aspect} keeps its copy, order and times, and fits the frame`, async () => {
    const full = ASPECT_RESOLUTIONS[aspect];
    const resolution = { width: full.width / 4, height: full.height / 4 };
    const before = JSON.stringify(scene);
    const { ok, scene: next, unexpected, shots, issues } = await reformatScene({ scene, resolution });
    assert.equal(JSON.stringify(scene), before, "the given scene must not change");
    assert.deepEqual([ok, unexpected, shots.map(({ shotId }) => shotId)], [true, [], ["phone", "words"]], JSON.stringify(issues));
    assert.deepEqual(normalizeScene(next).resolution, resolution);
    assert.deepEqual(next.overlays.map((overlay) => overlay.text), scene.overlays.map((overlay) => overlay.text));
    assert.deepEqual((await critiqueScene({ scene: next })).issues.filter(({ severity }) => severity === "error"), []);
    // An approval lets it through only when the format may change.
    const approval = await approveScene(scene);
    assert.equal((await compareWithApproval(approval, next, ["camera", "text_style"])).ok, false);
    assert.equal((await compareWithApproval(approval, next, ["format", "camera", "text_style"])).ok, true);
  });
}
