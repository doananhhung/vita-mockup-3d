// What lies under rings, cards and buttons: cut letters and controls, a page that is replaced, a button on the display.
import assert from "node:assert/strict";
import path from "node:path";
import { before, test } from "node:test";
import { critiqueScene, normalizeScene } from "../dist/index.js";
import { resolveRuntimeConfig } from "../dist/config.js";
import { checkEmphasis } from "../dist/render/card-check.js";
import { ffmpeg, freshDir, makeClip } from "./helpers.mjs";

const dir = freshDir("effect-content");
const file = (name) => path.join(dir, name);
const [W, H] = [270, 584];
const noise = (n) => { const v = Math.sin(n * 127.1) * 43758.5453; return v - Math.floor(v); };

/** Letters 12 pixels high: strokes with gaps, in a line from (x0, y0). */
const line = (x, y, x0, y0, count, seed = 0) => {
  const [i, col, row] = [Math.floor((x - x0) / 10), (x - x0) % 10, y - y0];
  if (x < x0 || i >= count || row < 0 || row >= 12 || col >= 7) return false;
  const open = noise(i + seed) > 0.5;
  return col < 2 || row < 2 || (open ? row >= 10 : row === 5 || row === 6) || (!open && col >= 5);
};
const box = (x, y, l, t, r, b) => x >= l && x < r && y >= t && y < b;

/** A page: a photo, a line of text, a row of two buttons, another line, all on one tall panel. */
function page(x, y) {
  if (box(x, y, 0, 40, W, 160)) { const v = 60 + 150 * noise(Math.floor(x / 3) + 91 * Math.floor(y / 3)); return [v, v, v]; }
  if (line(x, y, 30, 190, 12)) return [20, 20, 20];
  for (const l of [30, 145]) if (box(x, y, l, 230, l + 95, 270)) return line(x, y, l + 20, 244, 5, l) ? [255, 255, 255] : [30, 110, 220];
  if (line(x, y, 30, 300, 15, 5) || line(x, y, 30, 340, 9, 9)) return [20, 20, 20];
  return box(x, y, 12, 170, W - 12, 540) ? [245, 245, 245] : [205, 210, 220];
}
/** Something quite different in the same place. */
const otherPage = (x, y) => (box(x, y, 0, 180, W, 420) && line(x, (y - 180) % 30 + 0, 14, 8, 24, Math.floor(y / 30)) ? [250, 250, 250] : [40, 40, 70]);
const TICK = [215 / W, 296 / H, 26 / W, 20 / H];

before(() => {
  const clip = (name, paint) => makeClip(file(name), { width: W, height: H, frames: 20, paint });
  clip("still.mp4", (_, x, y) => page(x, y));
  clip("leaves.mp4", (k, x, y) => (k < 12 ? page(x, y) : otherPage(x, y)));
  clip("comes.mp4", (k, x, y) => (k < 8 ? otherPage(x, y) : page(x, y)));
  clip("tick.mp4", (k, x, y) => (box(x, y, 218, 298, 236, 314) ? (k < 10 && box(x, y, 220, 300, 234, 312) ? [245, 245, 245] : [10, 140, 90]) : page(x, y)));
  ffmpeg(["-i", file("still.mp4"), "-frames:v", "1", file("still.png")]);
});

const pose = { deviceRotationDeg: [0, 0, 0], cameraPosition: [0, 0, 0.36], cameraTarget: [0, 0, 0] };
const scene = (clip, emphasis, extra = {}) => ({
  schemaVersion: "2.0", purpose: "device", resolution: { width: 360, height: 640 }, fps: 10, shadow: { mode: "none" }, background: { type: "solid", rgb: [40, 40, 90] },
  shots: [{
    id: "a", durationSec: 2, screenSegment: { path: file(clip) }, emphasis,
    motion: { preset: "keyframes", floatAmplitude: 0, keyframes: [{ timeSec: 0, ...pose }, { timeSec: 2, ...pose }] },
  }],
  ...extra,
});
const px = (l, t, r, b) => [l / W, t / H, (r - l) / W, (b - t) / H];
const card = (region, extra = {}) => ({ id: "k", type: "card", region, width: 0.9, easeSec: 0.1, startSec: 0.2, endSec: 1.8, allowDuplicate: true, ...extra });
const ring = (region, extra = {}) => ({ id: "r", type: "ring", region, easeSec: 0.2, startSec: 0.2, endSec: 1.8, ...extra });
const found = async (input, code) => (await checkEmphasis(normalizeScene(input), resolveRuntimeConfig())).filter((issue) => issue.code === code);
const cuts = (region, clip = "still.mp4", extra) => found(scene(clip, [card(region, extra)]), "EMPHASIS_CUTS_UI");
const changed = (clip, item) => found(scene(clip, [item]), "EMPHASIS_UI_CHANGED");
const suggested = (issue) => JSON.parse(/region (\[.*?\])/.exec(issue.suggestedFix)[1]);

test("a card that cuts letters or a button is reported with a region that cuts nothing", async () => {
  for (const [region, side] of [
    [px(16, 196, 254, 285), "top"], [px(16, 180, 254, 306), "bottom"], [px(16, 180, 254, 238), "bottom"], [px(16, 222, 190, 280), "right"],
  ]) {
    const [issue] = await cuts(region);
    assert.ok(issue, `${side} of ${region}`);
    assert.equal(issue.severity, "warning");
    assert.match(issue.message, new RegExp(`the ${side} edge goes through`));
    assert.deepEqual(await cuts(suggested(issue)), [], issue.suggestedFix);
  }
  const [both] = await cuts(px(16, 196, 254, 306));
  assert.match(both.message, /the top and bottom edges go through/);
  assert.equal((await cuts(px(16, 196, 254, 285), "still.png")).length, 1, "a screenshot is looked at too");
});

test("a card may end between lines, crop a panel or a photo, and reach the border of the recording", async () => {
  for (const region of [px(16, 180, 254, 285), px(16, 222, 254, 325), px(20, 80, 250, 176), px(0, 176, W, 285), px(16, 282, 254, 420)]) {
    assert.deepEqual(await cuts(region), [], String(region));
  }
});

test("an effect that stays after its page is replaced, or starts before it, is reported with the time that fits", async () => {
  const button = px(30, 230, 125, 270);
  const [late] = await changed("leaves.mp4", ring(button));
  assert.match(late.message, /is replaced at 1\.2 s of the shot, but it stays 0\.6 s longer/);
  assert.match(late.suggestedFix, /Set endSec 1\.2,/);
  assert.equal(late.severity, "warning");
  assert.deepEqual(await changed("leaves.mp4", ring(button, { endSec: 1.2 })), []);
  const [early] = await changed("comes.mp4", ring(button));
  assert.match(early.suggestedFix, /Set startSec 0\.8,/);
  assert.deepEqual(await changed("comes.mp4", ring(button, { startSec: 0.8 })), []);
  assert.equal((await changed("leaves.mp4", card(px(16, 222, 254, 280)))).length, 1, "a card shows the new page as well");
});

test("a control that changes on its own is what an effect waits for", async () => {
  assert.deepEqual(await changed("tick.mp4", ring(TICK)), []);
  assert.deepEqual(await changed("still.mp4", ring(TICK)), []);
});

test("a button of the ad on the display is reported, also when allowScreenOverlap accepts the overlap", async () => {
  const buttons = async (extra, shots) => {
    const input = scene("still.mp4", undefined, { overlays: [{ id: "go", kind: "cta_pill", text: "Go", fontSizePx: 60, colorRgb: [255, 255, 255], accentRgb: [120, 20, 20], ...extra }] });
    const report = await critiqueScene({ scene: { ...input, ...shots } });
    return report.issues.filter(({ code }) => code === "BUTTON_ON_APP" || code === "TEXT_OVERLAPS_SCREEN").map(({ code, severity }) => `${severity} ${code}`);
  };
  const middle = { anchor: { xRatio: 0.5, yRatio: 0.5 } };
  assert.deepEqual(await buttons({ ...middle, allowScreenOverlap: true }), ["warning BUTTON_ON_APP"]);
  assert.deepEqual(await buttons({ ...middle, allowScreenOverlap: true, startSec: 0.9, endSec: 1.3 }), ["warning BUTTON_ON_APP"], "also when it is short");
  assert.deepEqual(await buttons(middle), ["error TEXT_OVERLAPS_SCREEN"], "one message is enough");
  assert.deepEqual(await buttons({ ...middle, kind: "headline", allowScreenOverlap: true }), [], "only buttons");
  assert.deepEqual(await buttons({ ...middle, allowScreenOverlap: true }, { shots: [{ id: "end", kind: "graphic", durationSec: 1 }] }), []);
  const small = { ...scene("still.mp4").shots[0], viewport: { centerY: 0.4, heightRatio: 0.6 }, motion: { preset: "gentle_float" } };
  assert.deepEqual(await buttons({ anchor: { xRatio: 0.5, yRatio: 0.9 }, allowScreenOverlap: true }, { shots: [small] }), []);
});
