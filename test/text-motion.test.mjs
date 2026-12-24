import assert from "node:assert/strict";
import { test } from "node:test";
import { createOverlaySession, critiqueScene, normalizeScene } from "../dist/index.js";

const scene = (overlays, shots = [{ id: "a", kind: "graphic", durationSec: 1 }, { id: "end", kind: "graphic", durationSec: 2 }]) =>
  normalizeScene({ schemaVersion: "2.0", resolution: { width: 1080, height: 600 }, shots, overlays });
const open = (timeline) => createOverlaySession({ width: 1080, height: 600, overlays: timeline.overlays, layoutSafeZone: "none" });
const changedPixels = (a, b) => {
  let n = 0;
  for (let i = 3; i < a.length; i += 4) if (Math.abs(a[i] - b[i]) > 16) n += 1;
  return n;
};

test("text that stays until the video ends does not fade out, unless the scene asks for it", async () => {
  const timeline = scene([
    { id: "mid", kind: "headline", shotId: "a", text: "Giữa video" },
    { id: "last", kind: "headline", shotId: "end", text: "Tải ngay" },
    { id: "asked", kind: "headline", shotId: "end", text: "Tải ngay", exitAnimation: "blur_in" },
  ]);
  assert.deepEqual(timeline.overlays.map((o) => o.exitAnimation), ["fade_up", "none", "blur_in"]);
  const session = await open({ overlays: [timeline.overlays[1]] });
  const hold = Buffer.from(session.renderFrameRgba(2));
  assert.equal(changedPixels(hold, Buffer.from(session.renderFrameRgba(2.96))), 0);
});

test("words and letters do not jump when their entrance ends", async () => {
  for (const enterAnimation of ["char_blur_in", "word_stagger"]) {
    for (const text of ["GIẤC NGỦ\n*TỐT HƠN.*", "AVATAR To Ta\nSống tốt hơn."]) {
      const session = await open(scene([{ id: "t", kind: "headline", shotId: "end", text, fontFamily: "Be Vietnam Pro", fontSizePx: 120, letterSpacingEm: -0.04, enterAnimation, enterDurationSec: 0.9 }]));
      const jump = changedPixels(Buffer.from(session.renderFrameRgba(1.899)), Buffer.from(session.renderFrameRgba(1.901)));
      assert.ok(jump < 150, `${enterAnimation} "${text}": ${jump} pixels change`);
    }
  }
});

test("lines of Vietnamese capitals get room for their marks", () => {
  const [flag, typed, lower, latin] = scene([
    { id: "1", kind: "headline", text: "Giấc ngủ\ntrong tầm tay", uppercase: true },
    { id: "2", kind: "headline", text: "MỘT CON SỐ\n*CẢ ĐÊM NGỦ*" },
    { id: "3", kind: "headline", text: "Một con số" },
    { id: "4", kind: "headline", text: "SLEEP WELL" },
  ]).overlays.map((o) => o.lineHeight);
  assert.ok(flag >= 1.22 && typed >= 1.22, `${flag} ${typed}`);
  assert.equal(lower, latin);
});

test("a phone turned a whole round is judged by the side it shows", async () => {
  const at = async (yaw) => {
    const pose = { deviceRotationDeg: [0, yaw, 0], cameraPosition: [0, 0, 0.4], cameraTarget: [0, 0, 0] };
    const { issues } = await critiqueScene({ scene: {
      schemaVersion: "2.0", resolution: { width: 540, height: 960 }, background: { type: "solid", rgb: [250, 250, 250] },
      screenClip: { path: "clip.mp4" },
      shots: [{ id: "s", durationSec: 1, motion: { preset: "keyframes", keyframes: [{ timeSec: 0, ...pose }, { timeSec: 1, ...pose }] } }],
    } });
    return issues.some((issue) => issue.code === "STEEP_VIEWING_ANGLE");
  };
  assert.deepEqual([await at(344), await at(-370), await at(50), await at(310)], [false, false, true, true]);
});
