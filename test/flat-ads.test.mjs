import assert from "node:assert/strict";
import { test } from "node:test";
import { createOverlaySession, critiqueScene, normalizeScene } from "../dist/index.js";

const base = { schemaVersion: "2.0", resolution: { width: 270, height: 480 }, fps: 30, background: { type: "solid", rgb: [200, 215, 225] } };
const held = (deviceRotationDeg, cameraPosition = [0, 0, 0.4]) => {
  const pose = { deviceRotationDeg, cameraPosition, cameraTarget: [0, 0, 0] };
  return { preset: "keyframes", keyframes: [{ timeSec: 0, ...pose }, { timeSec: 1, ...pose }] };
};
const flatCamera = async (motions) => {
  const shots = motions.map((motion, i) => ({ id: `s${i}`, durationSec: 1, motion }));
  const { issues } = await critiqueScene({ scene: { ...base, shots } });
  return issues.filter((issue) => issue.code === "FLAT_CAMERA");
};
const UPRIGHT = held([0, 0, 0]);

test("an ad of upright phones is reported, one with a mix of angles is not", async () => {
  const [issue, ...more] = await flatCamera([UPRIGHT, UPRIGHT, held([0, 30, 0])]);
  assert.equal(more.length, 0);
  assert.equal(issue.severity, "warning");
  assert.match(issue.measuredValue, /^2 of 3 .*\(s0, s1\)$/);
  assert.equal((await flatCamera([UPRIGHT, UPRIGHT, held([0, 30, 0]), held([0, 0, 20])])).length, 0);
  assert.equal((await flatCamera([UPRIGHT, UPRIGHT])).length, 0, "too short to need a mix");
});

test("an angle counts whether the phone or the camera makes it", async () => {
  const a = 0.4 * Math.sin(Math.PI / 6);
  const b = 0.4 * Math.cos(Math.PI / 6);
  const around = held([0, 0, 0], [a, 0, b]);
  assert.equal((await flatCamera([around, around, UPRIGHT])).length, 0);
  const followed = held([0, 30, 0], [a, 0, b]);
  assert.equal((await flatCamera([followed, followed, UPRIGHT])).length, 1, "a camera that follows the turn sees the phone from the front");
  const presets = ["low_angle_pitch_reveal", "diagonal_macro_glide", "hero_three_quarter"].map((preset) => ({ preset }));
  assert.equal((await flatCamera([...presets, UPRIGHT, UPRIGHT, UPRIGHT])).length, 0, "the presets that the warning recommends clear it");
});

test("an opening of text only is reported when no phone comes within two seconds", async () => {
  const late = async (seconds, rest = [{ id: "phone", durationSec: 1, motion: UPRIGHT }]) => {
    const shots = [...seconds.map((durationSec, i) => ({ id: `t${i}`, kind: "graphic", durationSec })), ...rest];
    return (await critiqueScene({ scene: { ...base, shots } })).issues.filter((issue) => issue.code === "LATE_PHONE");
  };
  const [issue] = await late([1.5, 1.5]);
  assert.deepEqual([issue.severity, issue.shotId, issue.measuredValue], ["warning", "phone", "first phone at 3.0 s"]);
  assert.deepEqual(await late([1, 1]), []);
  assert.deepEqual(await late([3], []), [], "an ad without any phone is a choice");
});

test("a caption card is never shown without its first word", async () => {
  for (const enterAnimation of ["word_stagger", "char_blur_in"]) {
    const { overlays } = normalizeScene({
      ...base, shots: [{ id: "s", kind: "graphic", durationSec: 2 }],
      overlays: [{ id: "c", kind: "headline", slot: "center", text: "Xem từng khoản", enterAnimation, enterDurationSec: 0.5, exitAnimation: "none", backdrop: { colorRgb: [0, 0, 0], opacity: 1 } }],
    });
    const session = await createOverlaySession({ width: 270, height: 480, overlays, layoutSafeZone: "none" });
    const cardAlpha = (timeSec) => (session.renderFrameRgba(timeSec) ?? []).reduce((most, value, i) => (i % 4 === 3 && value > most ? value : most), 0);
    assert.ok(cardAlpha(0) < 40, `${enterAnimation}: ${cardAlpha(0)}`);
    assert.equal(cardAlpha(1), 255);
  }
});

test("three shots in a row that end on the same picture of a phone are named, other framings are not", async () => {
  const upright = { preset: "gentle_float", yawStartDeg: 0, yawEndDeg: 0, pitchDeg: 0 };
  const same = async (shots) => {
    const { issues } = await critiqueScene({ scene: { schemaVersion: "2.0", purpose: "mood", deviceId: "iphone-18-pro-max", resolution: { width: 540, height: 960 }, fps: 10, shots: shots.map((shot, i) => ({ id: `s${i}`, durationSec: 1, ...shot })) } });
    return issues.filter(({ code }) => code === "SAME_FRAMING").map(({ measuredValue }) => measuredValue.match(/\((.*)\)/)[1]);
  };
  const [a, turned, word] = [{ motion: upright }, { motion: { ...upright, yawStartDeg: 25, yawEndDeg: 25 } }, { kind: "graphic" }];
  assert.deepEqual(await same([a, a, a, a]), ["s0, s1, s2, s3"]);
  assert.deepEqual(await same([a, a, turned, a, a]), []);
  assert.deepEqual(await same([a, a, word, a, a]), []);
  assert.deepEqual(await same([a, a, { ...a, framing: "top_heavy" }]), []);
});
