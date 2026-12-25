// The computed camera of an `action` shot, checked on the rendered picture.
import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { critiqueScene, renderPreview, renderVideo } from "../dist/index.js";
import { applyActions } from "../dist/render/renderer.js";
import { normalizeScene } from "../dist/scene/schema.js";
import { ffmpeg, freshDir } from "./helpers.mjs";

const dir = freshDir("action-render");
const file = (name) => path.join(dir, name);

// A still recording, so only the camera can change the picture. The action is the magenta box.
const RECORDING = { width: 390, height: 844 };
const RECT = [60, 420, 270, 100];
const recording = file("recording.mp4");
ffmpeg(["-f", "lavfi", "-i", `color=c=white:s=${RECORDING.width}x${RECORDING.height}:r=10:d=4`,
  "-vf", `drawbox=x=${RECT[0]}:y=${RECT[1]}:w=${RECT[2]}:h=${RECT[3]}:color=0xFF00FF:t=fill`,
  "-pix_fmt", "yuv420p", recording]);

const scene = (deviceId, width, height) => ({
  schemaVersion: "2.0",
  deviceId,
  resolution: { width, height },
  fps: 10,
  glassReflectionIntensity: 0,
  shadow: { mode: "none" },
  background: { type: "solid", rgb: [20, 60, 40] },
  shots: [{
    id: "act", durationSec: 4, motion: { preset: "focus_zoom" }, screenSegment: { path: recording },
    action: { startSec: 2, endSec: 3, rect: RECT, tilt: "none" },
  }],
});

/** The bounding box of the magenta pixels of every frame of a picture or video. */
function boxes(input, width, height) {
  const raw = ffmpeg(["-i", input, "-vf", "scale=in_color_matrix=bt709,format=rgb24", "-f", "rawvideo",
    "-pix_fmt", "rgb24", "pipe:1"]);
  const found = [];
  for (let start = 0; start < raw.length; start += width * height * 3) {
    let [left, top, right, bottom] = [width, height, 0, 0];
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const i = start + (y * width + x) * 3;
        if (raw[i] > 170 && raw[i + 1] < 90 && raw[i + 2] > 170) {
          left = Math.min(left, x);
          top = Math.min(top, y);
          right = Math.max(right, x + 1);
          bottom = Math.max(bottom, y + 1);
        }
      }
    }
    found.push([left, top, right, bottom]);
  }
  return found;
}

/** Where the solver puts the action in its close view, from the keyframes it returns. */
async function predicted(input) {
  const { timeline } = await applyActions(normalizeScene(input));
  const [device] = timeline.shots[0].devices;
  const close = device.motion.keyframes.at(-1);
  const meta = (await import(`../assets/models/${device.deviceId}.meta.json`, { with: { type: "json" } })).default;
  const [screen] = meta.screens;
  const [cx, cy, surfaceZ] = screen.centreMeters;
  const { width, height } = timeline.resolution;
  const focal = height / (2 * Math.tan((close.cameraFovDeg * Math.PI) / 360));
  const perMetre = focal / (close.cameraPosition[2] - surfaceZ);
  const metres = Math.min(screen.widthMeters / RECORDING.width, screen.heightMeters / RECORDING.height);
  const [x, y, w, h] = RECT;
  const px = (recordingX) => width / 2 +
    (close.devicePosition[0] + cx + (recordingX - RECORDING.width / 2) * metres - close.cameraPosition[0]) * perMetre;
  const py = (recordingY) => height / 2 -
    (close.devicePosition[1] + cy - (recordingY - RECORDING.height / 2) * metres - close.cameraPosition[1]) * perMetre;
  return [px(x), py(y), px(x + w), py(y + h)];
}

for (const deviceId of ["iphone-18-pro-max", "galaxy-s26-ultra"]) {
  for (const [width, height] of [[360, 640], [640, 360]]) {
    test(`the rendered action is where the solver says: ${deviceId} ${width}x${height}`, { timeout: 120000 }, async () => {
      const input = scene(deviceId, width, height);
      const outputPath = file(`${deviceId}-${width}.png`);
      await renderPreview({ scene: input, outputPath, frameIndex: 25, transparent: false });
      const [seen] = boxes(outputPath, width, height);
      const expected = await predicted(input);
      const limits = [width, height, width, height].map((side) => side * 0.02);
      seen.forEach((value, i) => assert.ok(Math.abs(value - expected[i]) <= limits[i],
        `rendered ${seen} but predicted ${expected.map(Math.round)}`));
    });
  }
}

for (const tilt of ["left", "right"]) {
  test(`a close-up leaning ${tilt} still shows the action where the solver says`, { timeout: 120000 }, async () => {
    const input = scene("iphone-18-pro-max", 360, 640);
    input.shots[0].action.tilt = tilt;
    const { timeline } = await applyActions(normalizeScene(input));
    const [{ actionTarget: target, motion }] = timeline.shots[0].devices;
    assert.ok(Math.abs(motion.keyframes.at(-1).deviceRotationDeg[1]) > 4);
    const outputPath = file(`tilt-${tilt}.png`);
    await renderPreview({ scene: input, outputPath, frameIndex: 25, transparent: false });
    const [seen] = boxes(outputPath, 360, 640);
    const expected = [target.x, target.y, target.x + target.width, target.y + target.height];
    seen.forEach((value, i) => assert.ok(Math.abs(value - expected[i]) <= [360, 640][i % 2] * 0.02,
      `rendered ${seen} but predicted ${expected.map(Math.round)}`));
  });
}

test("a close-up keeps its action clear of a title placed by anchor", { timeout: 120000 }, async () => {
  for (const yRatio of [0.2, 0.75]) {
    const input = { ...scene("iphone-18-pro-max", 1080, 1920), overlays: [{
      id: "title", kind: "headline", shotId: "act", text: "Two lines\nof text", fontSizePx: 92,
      anchor: { xRatio: 0.5, yRatio }, backdrop: { colorRgb: [0, 0, 0], opacity: 0.9, paddingPx: 36 },
    }] };
    input.shots[0].action.rect = yRatio < 0.5 ? [30, 60, 330, 200] : [30, 560, 330, 240];
    const { issues } = await critiqueScene({ scene: input });
    assert.deepEqual(issues.filter((issue) => issue.code === "TEXT_OVERLAPS_FOCUS_RECT"), [], `title at ${yRatio}`);
  }
});

test("an action works on a still image, and on the scene's own screenClip", { timeout: 120000 }, async () => {
  const picture = file("still.jpg");
  ffmpeg(["-i", recording, "-frames:v", "1", picture]);
  const base = scene("iphone-18-pro-max", 360, 640);
  const [{ screenSegment, ...shot }] = base.shots;
  for (const [name, input] of [
    ["still", { ...base, shots: [{ ...shot, screenSegment: { path: picture } }] }],
    ["root", { ...base, screenClip: screenSegment, shots: [shot] }],
  ]) {
    const outputPath = file(`${name}.png`);
    await renderPreview({ scene: input, outputPath, frameIndex: 25, transparent: false });
    const [[left, , right]] = boxes(outputPath, 360, 640);
    assert.ok(right - left > 250, `${name}: the action is only ${right - left} px wide`);
  }
});

test("the camera is still from 0.25 s before the action to its end", { timeout: 120000 }, async () => {
  const outputPath = file("held.mp4");
  await renderVideo({ scene: scene("iphone-18-pro-max", 360, 640), outputPath, cacheDir: file("cache") });
  const frames = boxes(outputPath, 360, 640);
  // The action runs from 2 s to 3 s; at 10 frames a second the camera has arrived by frame 17.
  const held = frames.slice(17, 31);
  for (const box of held) {
    box.forEach((value, i) => assert.ok(Math.abs(value - held[0][i]) <= 1, `${box} moved from ${held[0]}`));
  }
  assert.ok(held[0][2] - held[0][0] > (frames[0][2] - frames[0][0]) * 1.2, "the camera never came closer");
});
