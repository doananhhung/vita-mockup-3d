// Text is judged against what is really behind it: the phone's picture, not the background around it.
import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { critiqueScene } from "../dist/index.js";
import { ffmpeg, freshDir } from "./helpers.mjs";

const dir = freshDir("text-contrast");
const clip = path.join(dir, "dark-app.mp4");
ffmpeg(["-f", "lavfi", "-i", "color=c=0x101418:s=360x780:r=10:d=2", "-pix_fmt", "yuv420p", clip]);

const caption = (colorRgb, extra = {}) => ({
  id: "caption", kind: "subheadline", slot: "center", text: "Ghi chú của bạn", colorRgb, allowScreenOverlap: true, ...extra,
});
async function contrast(overlay, screenSegment = { path: clip }) {
  const { ok, issues } = await critiqueScene({
    scene: {
      schemaVersion: "2.0", purpose: "brand",
      resolution: { width: 540, height: 960 },
      fps: 10,
      background: { type: "solid", rgb: [246, 248, 251] },
      shots: [{ id: "s", durationSec: 2, screenSegment }],
      overlays: [overlay],
    },
  });
  return { ok, found: issues.filter((i) => i.code === "LOW_TEXT_CONTRAST").map((i) => i.severity) };
}

const white = [255, 255, 255];
const dark = [16, 20, 28];

test("over a dark app on a light background, white text passes and dark text is an error", async () => {
  assert.deepEqual(await contrast(caption(white)), { ok: true, found: [] });
  assert.deepEqual(await contrast(caption(dark)), { ok: false, found: ["error"] });
});

test("dark text shown only briefly, between the usual checkpoints, is still found", async () => {
  assert.deepEqual((await contrast(caption(dark, { startSec: 0.7, endSec: 1.2 }))).found, ["error"]);
});

test("text next to the phone is still compared with the background", async () => {
  const beside = { slot: undefined, anchor: { xRatio: 0.5, yRatio: 0.05 }, fontSizePx: 30 };
  assert.deepEqual((await contrast(caption(dark, beside))).found, []);
  assert.deepEqual((await contrast(caption(white, beside))).found, ["error"]);
});

test("when the picture behind is not known, a warning never blocks, and only certain errors do", async () => {
  const missing = { path: path.join(dir, "missing.mp4") };
  assert.deepEqual(await contrast(caption(dark), missing), { ok: true, found: ["warning"] });
  assert.deepEqual(await contrast(caption(white, { opacity: 0.1 }), missing), { ok: false, found: ["error"] });
  assert.deepEqual(await contrast(caption(dark, { backdrop: { colorRgb: white, opacity: 0.95 } }), missing), { ok: true, found: [] });
});
