import assert from "node:assert/strict";
import { test } from "node:test";
import { normalizeScene } from "../dist/index.js";
import { computeDeviceFramePose } from "../dist/render/renderer.js";

const MOVES = ["hero_three_quarter", "low_angle_pitch_reveal", "diagonal_macro_glide"];
const FPS = 30;
const scene = (motion, extra = {}) => ({
  schemaVersion: "2.0", resolution: { width: 1080, height: 1920 }, fps: FPS,
  shots: [{ id: "s", durationSec: 2, devices: [{ id: "p", deviceId: "iphone-18-pro-max", motion, ...extra }] }],
});
const poses = (input) => {
  const { shots: [shot], fps } = normalizeScene(input);
  return Array.from({ length: shot.frameCount }, (_, i) => computeDeviceFramePose(shot.devices[0], shot.frameCount, i, fps, 9 / 16));
};

const minus = (a, b) => a.map((v, i) => v - b[i]);
const dot = (a, b) => a.reduce((sum, v, i) => sum + v * b[i], 0);
const cross = ([a, b, c], [d, e, f]) => [b * f - c * e, c * d - a * f, a * e - b * d];
const unit = (a) => a.map((v) => v / Math.hypot(...a));
/** The centre of the phone in shares of a 9:16 picture, and the height of an upright one there. */
function inPicture({ devicePosition, cameraPosition, cameraTarget, cameraFovDeg }) {
  const forward = unit(minus(cameraTarget, cameraPosition));
  const right = unit(cross(forward, [0, 1, 0]));
  const up = cross(right, forward);
  const ray = minus(devicePosition, cameraPosition);
  const half = dot(ray, forward) * Math.tan((cameraFovDeg * Math.PI) / 360);
  return { x: 0.5 + dot(ray, right) / half / (9 / 16) / 2, y: 0.5 - dot(ray, up) / half / 2, height: 0.1599 / half / 2 };
}

for (const preset of MOVES) {
  test(`${preset} moves in every frame, and a negative roll mirrors it`, () => {
    const right = poses(scene({ preset }));
    const left = poses(scene({ preset, rollDeg: -1 }));
    for (let i = 1; i < right.length; i++) assert.notDeepEqual(right[i], right[i - 1], `frame ${i}`);
    for (const [i, pose] of right.entries()) {
      const [pitch, yaw, roll] = pose.deviceRotationDeg;
      left[i].deviceRotationDeg.forEach((angle, axis) => assert.ok(Math.abs(angle - [pitch, -yaw, -roll][axis]) < 1e-9));
      assert.ok(Math.abs(left[i].cameraPosition[0] + pose.cameraPosition[0]) < 1e-9);
    }
  });

  test(`${preset} ends where the viewport puts the phone`, () => {
    const viewport = { centerX: 0.4, centerY: 0.6, heightRatio: 0.5 };
    const { x, y, height } = inPicture(poses(scene({ preset }, { viewport })).at(-1));
    assert.ok(Math.abs(x - viewport.centerX) < 0.02, `centre x ${x}`);
    assert.ok(Math.abs(y - viewport.centerY) < 0.02, `centre y ${y}`);
    assert.ok(Math.abs(height - viewport.heightRatio) < 0.05, `height ${height}`);
  });
}

test("smooth_spline passes through its keyframes without stopping, also at uneven times", () => {
  const stops = [[0, 0], [0.4, 10], [1.4, 40], [2, 46]];
  const yaw = (easing) =>
    poses(scene({ preset: "keyframes", floatAmplitude: 0, keyframes: stops.map(([timeSec, y]) => ({ timeSec, deviceRotationDeg: [0, y, 0], easing })) }))
      .map((pose) => pose.deviceRotationDeg[1]);
  const smooth = yaw("smooth_spline");
  const steps = smooth.slice(1).map((y, i) => y - smooth[i]);
  for (const [time, wanted] of stops.slice(0, 3)) assert.ok(Math.abs(smooth[time * FPS] - wanted) < 1e-9, `at ${time} s`);
  for (const time of [0.4, 1.4]) {
    const [before, after] = [steps[time * FPS - 1], steps[time * FPS]];
    assert.ok(before > 0.4 && after > 0.4, `keeps moving at ${time} s`);
    assert.ok(Math.abs(after - before) < 0.2, `no jump in speed at ${time} s: ${before} to ${after}`);
  }
  const stopping = yaw("ease_in_out_sine");
  assert.ok(stopping[13] - stopping[12] < 0.1, "other easings do stop there");
});
