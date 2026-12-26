import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { createRequire } from "node:module";
import {
  applyAmbientOrbsRgb24,
  applyOpticalBlurRgba,
  blendRgbaWithOpacityOverRgb24,
  blendRgbaWithOpacityOverRgba,
  computeDeviceFramePose,
  critiqueScene,
  evaluateOverlayKeyframes2D,
  evaluateScalarKeyframes,
  inspectMedia,
  measureOverlayRectsAtTime,
  normalizeScene,
  renderBackgroundFrameRgb24,
  renderContactSheet,
  renderPreview,
  renderVideo,
  resolveViewportTransform,
  sampleBackgroundLuminanceAndRgb,
  validateSceneAny,
} from "../dist/index.js";

const OUT_DIR = path.resolve("test/out/v2-stage22");
const CACHE_DIR = path.join(OUT_DIR, "cache");
const require = createRequire(import.meta.url);
const { createCanvas } = require("@napi-rs/canvas");

async function generateColorClip(outPath, bgHex, accentHex, label) {
  const width = 360;
  const height = 780;
  const fps = 30;
  const frames = 45;
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext("2d");
  const proc = spawn(
    "ffmpeg",
    ["-y", "-v", "error", "-f", "rawvideo", "-pix_fmt", "rgba", "-s", `${width}x${height}`, "-r", String(fps), "-i", "pipe:0", "-c:v", "libx264", "-preset", "ultrafast", "-crf", "20", "-pix_fmt", "yuv420p", outPath],
    { stdio: ["pipe", "ignore", "pipe"] },
  );
  const done = new Promise((resolve, reject) => proc.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`clip encode ${code}`)))));
  for (let frameIdx = 0; frameIdx < frames; frameIdx++) {
    ctx.fillStyle = bgHex;
    ctx.fillRect(0, 0, width, height);
    ctx.fillStyle = accentHex;
    ctx.fillRect(28, 120, width - 56, 170);
    ctx.fillStyle = "#FFFFFF";
    ctx.font = "700 32px Arial, sans-serif";
    ctx.textAlign = "center";
    ctx.fillText(label, width / 2, 215);
    const barW = Math.round(((frameIdx + 1) / frames) * (width - 80));
    ctx.fillStyle = accentHex;
    ctx.fillRect(40, 360, barW, 28);
    const pixels = ctx.getImageData(0, 0, width, height).data;
    if (!proc.stdin.write(Buffer.from(pixels.buffer, pixels.byteOffset, pixels.byteLength))) {
      await new Promise((resolve) => proc.stdin.once("drain", resolve));
    }
  }
  proc.stdin.end();
  await done;
}

function renderIconPng(size = 128) {
  const canvas = createCanvas(size, size);
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#16A34A";
  ctx.beginPath();
  ctx.roundRect(0, 0, size, size, Math.round(size * 0.24));
  ctx.fill();
  ctx.fillStyle = "#FFFFFF";
  ctx.font = `700 ${Math.round(size * 0.54)}px Arial, sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText("F", size / 2, size / 2 + 2);
  return canvas.toBuffer("image/png");
}

function testViewportAndScalarMath() {
  const vpVert = resolveViewportTransform({
    viewport: { centerX: 0.5, centerY: 0.55, heightRatio: 0.72 },
    deviceHeightMeters: 0.1599,
    cameraFovDeg: 34,
    aspectRatio: 9 / 16,
  });
  assert.ok(vpVert.cameraDistance > 0.32 && vpVert.cameraDistance < 0.42);
  assert.equal(vpVert.deviceOffset[0], 0);
  assert.ok(vpVert.deviceOffset[1] < 0);
  assert.throws(() => resolveViewportTransform({ viewport: { centerX: 0.5, centerY: 0.5, heightRatio: 0 }, deviceHeightMeters: 0.16, cameraFovDeg: 34, aspectRatio: 0.56 }), /heightRatio/);
  assert.throws(() => resolveViewportTransform({ viewport: { centerX: 0.5, centerY: 0.5, heightRatio: 0.7 }, deviceHeightMeters: -1, cameraFovDeg: 34, aspectRatio: 0.56 }), /deviceHeightMeters/);
  assert.throws(() => resolveViewportTransform({ viewport: { centerX: Number.NaN, centerY: 0.5, heightRatio: 0.7 }, deviceHeightMeters: 0.16, cameraFovDeg: 34, aspectRatio: 0.56 }), /Invalid viewport center/);
  assert.throws(() => resolveViewportTransform({ viewport: { centerX: 0.5, centerY: Number.POSITIVE_INFINITY, heightRatio: 0.7 }, deviceHeightMeters: 0.16, cameraFovDeg: 34, aspectRatio: 0.56 }), /Invalid viewport center/);

  const blurTrack = [
    { timeSec: 0, value: 14, easing: "linear" },
    { timeSec: 0.5, value: 0, easing: "ease_out_cubic" },
    { timeSec: 1.0, value: 12, easing: "linear" },
  ];
  assert.equal(evaluateScalarKeyframes([], 0.5, 7), 7);
  assert.equal(evaluateScalarKeyframes(blurTrack, 0, 0), 14);
  assert.ok(evaluateScalarKeyframes(blurTrack, 0.25, 0) < 7);
  assert.equal(evaluateScalarKeyframes(blurTrack, 0.5, 0), 0);
  assert.equal(evaluateScalarKeyframes(blurTrack, 0.75, 0), 6);
  assert.throws(() => evaluateScalarKeyframes(blurTrack, Number.NaN, 0), /Invalid localSec/);
  assert.throws(() => evaluateScalarKeyframes(blurTrack, 0.5, Number.NaN), /Invalid defaultValue/);
}

function testBlurOrbAndKeyframeGuards() {
  const width = 24;
  const height = 24;
  const rgba = new Uint8Array(width * height * 4);
  for (let y = 8; y < 16; y++) {
    for (let x = 8; x < 16; x++) {
      const idx = (y * width + x) * 4;
      rgba[idx] = 250;
      rgba[idx + 1] = 250;
      rgba[idx + 2] = 250;
      rgba[idx + 3] = 255;
    }
  }
  const optical = applyOpticalBlurRgba(rgba, width, height, 3);
  const edgeIdx = (12 * width + 7) * 4;
  assert.ok(optical[edgeIdx + 3] > 0 && optical[edgeIdx + 3] < 255);
  assert.ok(optical[edgeIdx] >= 245);
  assert.throws(() => applyOpticalBlurRgba(rgba, width, height, Number.NaN), /Invalid blur radiusPx/);
  assert.throws(() => applyOpticalBlurRgba(new Uint8Array(8), width, height, 2), /Blur buffer size mismatch/);

  const rgb = renderBackgroundFrameRgb24(
    { type: "solid", rgb: [245, 247, 250] },
    32,
    32,
    [{ colorRgb: [22, 163, 74], opacity: 0.4, centerX: 0.25, centerY: 0.25, radius: 0.5, driftX: 0, driftY: 0 }],
    0,
  );
  const orbPx = (8 * 32 + 8) * 3;
  assert.ok(rgb[orbPx + 1] > rgb[orbPx]);
  assert.throws(() => applyAmbientOrbsRgb24(new Uint8Array(10), 32, 32, [], 0), /Orb buffer size mismatch/);
  assert.throws(() => blendRgbaWithOpacityOverRgb24(rgb, new Uint8Array(32 * 32 * 4), 1.5), /Invalid layerOpacity/);
  assert.throws(() => blendRgbaWithOpacityOverRgba(new Uint8Array(16), new Uint8Array(12), 0.5), /Blend RGBA size mismatch/);
  assert.throws(() => blendRgbaWithOpacityOverRgba(new Uint8Array(5), new Uint8Array(5), 0.5), /Blend RGBA size mismatch/);
}

function testOverlay2DAndOrbSampling() {
  const kf2d = evaluateOverlayKeyframes2D(
    [
      { timeSec: 0, easing: "linear", scale: 0.5, rotationDeg: -12, blurPx: 12 },
      { timeSec: 0.5, easing: "linear", scale: 1.0, rotationDeg: 0, blurPx: 0 },
      { timeSec: 1.0, easing: "linear", blurPx: 8 },
    ],
    0.75,
  );
  assert.equal(kf2d.scale, 1.0);
  assert.equal(kf2d.rotationDeg, 0);
  assert.equal(kf2d.blurPx, 4);
  const backFadeOut = evaluateOverlayKeyframes2D(
    [
      { timeSec: 0, easing: "linear", opacity: 1, scale: 1 },
      { timeSec: 1, easing: "ease_out_back", opacity: 0, scale: 0.1 },
    ],
    0.75,
  );
  assert.ok(backFadeOut.opacity >= 0 && backFadeOut.opacity <= 1);
  assert.ok(backFadeOut.scale >= 0.001);
  assert.throws(() => evaluateOverlayKeyframes2D([], Number.NaN), /Invalid elapsedSec/);

  const orb = { colorRgb: [22, 163, 74], opacity: 0.5, centerX: 0.2, centerY: 0.5, radius: 0.4, driftX: 0, driftY: 0 };
  const orbSampleSq = sampleBackgroundLuminanceAndRgb({ type: "solid", rgb: [245, 247, 250] }, 0.7, 0.5, [orb], 1.0);
  const orbSampleVert = sampleBackgroundLuminanceAndRgb({ type: "solid", rgb: [245, 247, 250] }, 0.7, 0.5, [orb], 9 / 16);
  assert.equal(orbSampleSq.rgb[0], 245);
  assert.ok(orbSampleVert.rgb[1] > orbSampleVert.rgb[0]);

  const driftOrb = { colorRgb: [0, 255, 0], opacity: 0.8, centerX: 0.5, centerY: 0.5, radius: 0.2, driftX: 0, driftY: 0.25 };
  const driftRgbT0 = renderBackgroundFrameRgb24({ type: "solid", rgb: [0, 0, 0] }, 20, 20, [driftOrb], 0);
  const driftSampleT0 = sampleBackgroundLuminanceAndRgb({ type: "solid", rgb: [0, 0, 0] }, 0.5, 0.5, [driftOrb], 1.0, 0);
  assert.ok(driftRgbT0[(10 * 20 + 10) * 3 + 1] > 180 && driftSampleT0.rgb[1] > 180, "driftY orb must start centered at t=0");
}

function testSchemaValidationAndLimits() {
  assert.throws(
    () => validateSceneAny({ schemaVersion: "2.0", shots: [{ id: "g1", kind: "graphic", durationSec: 1, devices: [{ id: "d1" }] }] }),
    /cannot declare devices/,
  );
  assert.throws(
    () => validateSceneAny({ schemaVersion: "2.0", shots: [{ id: "s1", durationSec: 1, devices: [{ id: "dup" }, { id: "dup" }] }] }),
    /Duplicate device id/,
  );
  assert.throws(
    () => validateSceneAny({ schemaVersion: "2.0", shots: [{ id: "g1", kind: "graphic", durationSec: 1 }], overlays: [{ id: "d1", kind: "donut_chart" }] }),
    /requires donut config/,
  );
  assert.throws(
    () => validateSceneAny({ schemaVersion: "2.0", shots: [{ id: "g1", kind: "graphic", durationSec: 1 }], overlays: [{ id: "d2", kind: "donut_chart", donut: { slices: [{ value: Number.POSITIVE_INFINITY, colorRgb: [255, 0, 0] }] } }] }),
  );
  const lightChain = normalizeScene({
    schemaVersion: "2.0",
    lighting: { preset: "studio_dark" },
    shots: [{ id: "s1", durationSec: 1, lighting: { preset: "studio_bright", exposure: 1.4 }, devices: [{ id: "d1", lighting: { envRotationDeg: 45 } }, { id: "d2" }] }],
  });
  assert.equal(lightChain.shots[0].devices[0].lighting.preset, "studio_bright");
  assert.equal(lightChain.shots[0].devices[0].lighting.exposure, 1.4);
  assert.equal(lightChain.shots[0].devices[0].lighting.envRotationDeg, 45);
  assert.throws(() =>
    validateSceneAny({
      schemaVersion: "2.0",
      shots: [{ id: "g1", kind: "graphic", durationSec: 1 }],
      overlays: [{ id: "o1", kind: "headline", text: "Hi", keyframes: [{ timeSec: 0, easing: "linear", opacity: 1 }] }],
    }),
  );
  const manyShots = Array.from({ length: 16 }, (_, idx) => ({ id: `s${idx}`, kind: "graphic", durationSec: 1 }));
  const manyOverlays = Array.from({ length: 32 }, (_, idx) => ({ id: `o${idx}`, kind: "headline", shotId: `s${idx % 16}`, text: "Ok" }));
  const normalized = normalizeScene({ schemaVersion: "2.0", shots: manyShots, overlays: manyOverlays });
  assert.equal(normalized.shots.length, 16);
  assert.equal(normalized.overlays.length, 32);

  // Verify v2.2 hero fontSizePx <= 420 and callout.minWidthRatio bounds
  const bigStat = validateSceneAny({
    schemaVersion: "2.0",
    shots: [{ id: "g1", kind: "graphic", durationSec: 1 }],
    overlays: [{ id: "c1", kind: "counter", shotId: "g1", fontSizePx: 340, counter: { from: 0, to: 6.5, decimals: 1 } }],
  });
  assert.equal(bigStat.overlays[0].fontSizePx, 340);
  assert.throws(() => validateSceneAny({ schemaVersion: "2.0", shots: [{ id: "g1", kind: "graphic", durationSec: 1 }], overlays: [{ id: "c2", kind: "counter", fontSizePx: 421, counter: { from: 0, to: 1 } }] }));
  assert.throws(() => validateSceneAny({ schemaVersion: "2.0", shots: [{ id: "g1", kind: "graphic", durationSec: 1 }], overlays: [{ id: "n1", kind: "callout", text: "Hi", callout: { minWidthRatio: 0.99 } }] }));
  assert.throws(() => validateSceneAny({ schemaVersion: "2.0", shots: [{ id: "g1", kind: "graphic", durationSec: 1 }], overlays: [{ id: "n2", kind: "callout", text: "Hi", callout: { minWidthRatio: 0.05 } }] }));
}

async function testCalloutMinWidthMeasurement() {
  const norm = normalizeScene({
    schemaVersion: "2.0",
    resolution: { width: 1080, height: 1920 },
    shots: [{ id: "g1", kind: "graphic", durationSec: 1 }],
    overlays: [
      { id: "narrow", kind: "callout", shotId: "g1", anchor: { xRatio: 0.5, yRatio: 0.3 }, maxWidthRatio: 0.92, text: "Hi", fontSizePx: 36, callout: { badgeText: "APP", metaRightText: "now" } },
      { id: "wide", kind: "callout", shotId: "g1", anchor: { xRatio: 0.5, yRatio: 0.6 }, maxWidthRatio: 0.92, text: "Hi", fontSizePx: 36, callout: { badgeText: "APP", metaRightText: "now", minWidthRatio: 0.88 } },
    ],
  });
  const placements = await measureOverlayRectsAtTime({ width: 1080, height: 1920, overlays: norm.overlays, timeSec: 0.5 });
  const narrowRect = placements.find((p) => p.overlay.id === "narrow")?.rect;
  const wideRect = placements.find((p) => p.overlay.id === "wide")?.rect;
  assert.ok(narrowRect && wideRect, "Both callout placements must be measured");
  assert.ok(narrowRect.width < 500, `Expected compact callout width < 500, got ${narrowRect.width}`);
  assert.ok(wideRect.width >= Math.round(1080 * 0.88) - 2, `Expected minWidthRatio callout >= 948px, got ${wideRect.width}`);
}

function testViewportPoseInvariants() {
  const vpNorm = normalizeScene({
    schemaVersion: "2.0",
    resolution: { width: 1080, height: 1920 },
    shots: [
      { id: "vp", durationSec: 1, viewport: { centerX: 0.5, centerY: 0.56, heightRatio: 0.7 } },
      {
        id: "vp-kf",
        durationSec: 1,
        viewport: { centerX: 0.5, centerY: 0.5, heightRatio: 0.8 },
        motion: {
          preset: "keyframes",
          keyframes: [
            { timeSec: 0, easing: "linear", devicePosition: [0, 0, 0], deviceRotationDeg: [0, 0, 0], deviceScale: 1, cameraPosition: [0, 0.035, 0.44], cameraTarget: [0, 0, 0], cameraFovDeg: 34 },
            { timeSec: 1, easing: "linear", devicePosition: [0, 0, 0], deviceRotationDeg: [0, 0, 0], deviceScale: 1, cameraPosition: [0, 0.035, 0.44], cameraTarget: [0, 0, 0], cameraFovDeg: 34 },
          ],
        },
      },
      { id: "vp-dock", durationSec: 1, viewport: { centerX: 0.75, centerY: 0.5, heightRatio: 0.6 }, motion: { preset: "side_dock" } },
    ],
  });
  const pose = computeDeviceFramePose(vpNorm.shots[0].devices[0], vpNorm.shots[0].frameCount, 15, 30, 9 / 16);
  assert.ok(pose.devicePosition[1] < 0);
  const expectedKfCamZ = resolveViewportTransform({ viewport: { centerX: 0.5, centerY: 0.5, heightRatio: 0.8 }, deviceHeightMeters: 0.1599, cameraFovDeg: 34, aspectRatio: 9 / 16 }).cameraDistance;
  const poseKf = computeDeviceFramePose(vpNorm.shots[1].devices[0], vpNorm.shots[1].frameCount, 15, 30, 9 / 16);
  assert.ok(Math.abs(poseKf.cameraPosition[2] - expectedKfCamZ) < 1e-4);
  const poseDock = computeDeviceFramePose(vpNorm.shots[2].devices[0], vpNorm.shots[2].frameCount, 29, 30, 9 / 16);
  assert.ok(poseDock.devicePosition[0] > 0);
}

function buildTrioDevices(lightClip, darkClip) {
  return [
    {
      id: "left-phone", zIndex: 0, viewport: { centerX: 0.24, centerY: 0.60, heightRatio: 0.60 },
      motion: { preset: "keyframes", keyframes: [{ timeSec: 0, easing: "ease_out_cubic", devicePosition: [0.06, 0, -0.02], deviceRotationDeg: [0, 0, 0], deviceScale: 0.92 }, { timeSec: 0.55, easing: "ease_out_back", devicePosition: [0, 0, -0.02], deviceRotationDeg: [2, 10, 7], deviceScale: 0.94 }] },
      screenSegment: { path: lightClip, startSec: 0.3, keepAudio: false },
    },
    {
      id: "right-phone", zIndex: 0, viewport: { centerX: 0.76, centerY: 0.60, heightRatio: 0.60 },
      motion: { preset: "keyframes", keyframes: [{ timeSec: 0, easing: "ease_out_cubic", devicePosition: [-0.06, 0, -0.02], deviceRotationDeg: [0, 0, 0], deviceScale: 0.92 }, { timeSec: 0.55, easing: "ease_out_back", devicePosition: [0, 0, -0.02], deviceRotationDeg: [2, -10, -7], deviceScale: 0.94 }] },
      screenSegment: { path: darkClip, startSec: 0, keepAudio: false },
    },
    {
      id: "center-phone", zIndex: 1, viewport: { centerX: 0.5, centerY: 0.57, heightRatio: 0.68 },
      motion: { preset: "rise_in", easing: "ease_out_back", yawStartDeg: -6, yawEndDeg: 4, pitchDeg: 2 },
      screenSegment: { path: lightClip, startSec: 0, keepAudio: false },
    },
  ];
}

function buildShowcaseShots(lightClip, darkClip) {
  return [
    { id: "hook_graphic", kind: "graphic", durationSec: 0.8 },
    {
      id: "dof_donut", kind: "device", durationSec: 1.25, viewport: { centerX: 0.5, centerY: 0.56, heightRatio: 0.72 },
      blurKeyframes: [{ timeSec: 0.0, value: 12, easing: "linear" }, { timeSec: 0.25, value: 0, easing: "ease_out_cubic" }, { timeSec: 0.45, value: 14, easing: "ease_out_cubic" }],
      motion: { preset: "tilt_settle", easing: "ease_out_back" },
      screenSegment: { path: lightClip, startSec: 0, keepAudio: false },
    },
    { id: "trio_fan", kind: "device", durationSec: 1.25, devices: buildTrioDevices(lightClip, darkClip) },
    { id: "stat_flip", kind: "graphic", durationSec: 0.9, background: { type: "radial_gradient", innerRgb: [38, 138, 255], outerRgb: [18, 108, 240], centerX: 0.5, centerY: 0.48, radius: 0.72 }, backgroundOrbs: [] },
  ];
}

function buildShowcaseOverlays(iconPath) {
  return [
    {
      id: "hook-icon", kind: "logo", shotId: "hook_graphic", anchor: { xRatio: 0.5, yRatio: 0.36 }, imagePath: iconPath, maxHeightPx: 140,
      glow: { colorRgb: [34, 197, 94], opacity: 0.42, radiusPx: 72 },
      keyframes: [{ timeSec: 0, easing: "linear", scale: 0.4, rotationDeg: -14, opacity: 0 }, { timeSec: 0.35, easing: "ease_out_back", scale: 1.0, rotationDeg: 0, opacity: 1 }],
      enterAnimation: "none", exitAnimation: "none",
    },
    {
      id: "hook-title", kind: "headline", shotId: "hook_graphic", anchor: { xRatio: 0.5, yRatio: 0.54 }, text: "Fuel *Tracker*",
      fontSizePx: 88, rotationDeg: -2.5, colorRgb: [15, 23, 42], accentRgb: [22, 163, 74], enterAnimation: "char_blur_in", exitAnimation: "none", enterDurationSec: 0.5,
    },
    {
      id: "donut-title", kind: "headline", shotId: "dof_donut", slot: "top_safe", text: "Every *dollar*",
      fontSizePx: 76, colorRgb: [15, 23, 42], accentRgb: [22, 163, 74], enterAnimation: "word_stagger", exitAnimation: "none",
    },
    {
      id: "donut-main", kind: "donut_chart", shotId: "dof_donut", anchor: { xRatio: 0.5, yRatio: 0.55 }, zIndex: 1, fontSizePx: 54, colorRgb: [15, 23, 42], elevationShadow: true,
      donut: {
        sizePx: 440, thicknessRatio: 0.25, startAngleDeg: -90, sweepDurationSec: 0.75, gapDeg: 2, centerFillRgb: [255, 255, 255],
        slices: [{ value: 53, colorRgb: [34, 197, 94] }, { value: 29, colorRgb: [192, 38, 211] }, { value: 18, colorRgb: [100, 116, 139] }],
        centerCounter: { from: 0, to: 2181.74, decimals: 2, prefix: "$", caption: "Total expenses", locale: "en-US", countDurationSec: 0.75, staggerSec: 0 },
      },
      enterAnimation: "spring_pop", exitAnimation: "none",
    },
    {
      id: "notif-pill", kind: "callout", shotId: "dof_donut", anchor: { xRatio: 0.5, yRatio: 0.30 }, zIndex: 2, maxWidthRatio: 0.92, text: "Oil Change due", fontSizePx: 26, colorRgb: [15, 23, 42], accentRgb: [22, 163, 74],
      callout: { badgeText: "FUEL TRACKER", metaRightText: "now", subtitle: "Toyota Corolla", iconPath, cardFillRgb: [255, 255, 255], cardOpacity: 0.98, radiusPx: 26, minWidthRatio: 0.88 },
      keyframes: [{ timeSec: 0.15, easing: "linear", opacity: 0, blurPx: 14, scale: 1.08 }, { timeSec: 0.45, easing: "ease_out_cubic", opacity: 1, blurPx: 0, scale: 1.0 }, { timeSec: 0.75, easing: "ease_in_out_sine", blurPx: 4 }, { timeSec: 1.0, easing: "ease_out_cubic", blurPx: 0 }],
      elevationShadow: true, enterAnimation: "none", exitAnimation: "none",
    },
    { id: "trio-title", kind: "headline", shotId: "trio_fan", slot: "top_safe", text: "Every car.\n*Every cost.*", fontSizePx: 72, colorRgb: [15, 23, 42], accentRgb: [22, 163, 74], enterAnimation: "blur_in", exitAnimation: "none" },
    { id: "stat-counter", kind: "counter", shotId: "stat_flip", slot: "center", fontSizePx: 320, colorRgb: [255, 255, 255], counter: { from: 0, to: 6.5, decimals: 1, unit: "L/100km", caption: "fuel efficiency", locale: "en-US", countDurationSec: 0.55, staggerSec: 0.12 }, enterAnimation: "spring_pop", exitAnimation: "none" },
  ];
}

function buildShowcaseScene(lightClip, darkClip, iconPath) {
  return {
    schemaVersion: "2.0", purpose: "device",
    resolution: { width: 360, height: 640 },
    fps: 24,
    safeZone: "none",
    lighting: { preset: "studio_bright" },
    typographyPreset: "minimal_keynote",
    background: { type: "solid", rgb: [245, 247, 250] },
    backgroundOrbs: [
      { colorRgb: [34, 197, 94], opacity: 0.16, centerX: 0.2, centerY: 0.2, radius: 0.48, driftX: 0, driftY: 0 },
      { colorRgb: [59, 130, 246], opacity: 0.14, centerX: 0.82, centerY: 0.78, radius: 0.52, driftX: 0, driftY: 0 },
    ],
    shots: buildShowcaseShots(lightClip, darkClip),
    overlays: buildShowcaseOverlays(iconPath),
  };
}

async function testMultiDeviceCritiqueAndFailFast() {
  const multiFocusCritique = await critiqueScene({
    scene: {
      schemaVersion: "2.0",
      resolution: { width: 360, height: 640 },
      shots: [{
        id: "m1",
        durationSec: 1,
        devices: [
          { id: "rear", zIndex: 0, viewport: { centerX: 0.2, centerY: 0.55, heightRatio: 0.5 }, motion: { preset: "gentle_float", yawStartDeg: 0, yawEndDeg: 0 } },
          { id: "hero", zIndex: 1, viewport: { centerX: 0.5, centerY: 0.5, heightRatio: 0.7 }, focusRect: [0.1, 0.35, 0.8, 0.3], motion: { preset: "gentle_float", yawStartDeg: 0, yawEndDeg: 0 } },
        ],
      }],
      overlays: [{ id: "cover-hero", kind: "headline", slot: "center", shotId: "m1", text: "Blocked", allowScreenOverlap: true, colorRgb: [255, 255, 255] }],
    },
    safeZone: "none",
  });
  assert.ok(multiFocusCritique.issues.some((issue) => issue.code === "TEXT_OVERLAPS_FOCUS_RECT"));

  await assert.rejects(
    () => renderPreview({
      scene: { schemaVersion: "2.0", resolution: { width: 240, height: 426 }, shots: [{ id: "bad-dev", durationSec: 1, devices: [{ id: "d1", deviceId: "nonexistent-phone-999" }] }] },
      outputPath: path.join(OUT_DIR, "should-not-exist.png"),
    }),
    /ENOENT/,
  );

  // Verify resolution-invariant DOF blur exemption (deviceBlurPx=10 exempt at 360x640 just like 1080x1920)
  const lowResDof = await critiqueScene({
    scene: {
      schemaVersion: "2.0",
      resolution: { width: 360, height: 640 },
      background: { type: "solid", rgb: [245, 247, 250] },
      shots: [{ id: "dof-low", durationSec: 1, deviceBlurPx: 10, motion: { preset: "gentle_float", yawStartDeg: 0, yawEndDeg: 0 } }],
      overlays: [{ id: "over-blur", kind: "headline", slot: "center", shotId: "dof-low", text: "DOF OK", colorRgb: [15, 23, 42] }],
    },
    safeZone: "none",
  });
  assert.equal(lowResDof.issues.some((issue) => issue.code === "TEXT_OVERLAPS_SCREEN"), false);
}

async function runEndToEndRenderChecks(scene, critique) {
  const previewPath = path.join(OUT_DIR, "stage22-preview-trio.png");
  const sheetPath = path.join(OUT_DIR, "stage22-contact-sheet.png");
  const mp4Path = path.join(OUT_DIR, "stage22-showcase.mp4");
  await renderPreview({ scene, outputPath: previewPath, frameIndex: 64, transparent: false });
  assert.ok((await stat(previewPath)).size > 5000);
  await renderContactSheet({ scene, outputPath: sheetPath, cols: 3, rows: 3, cellWidth: 240, safeZone: "none" });
  assert.ok((await stat(sheetPath)).size > 10000);
  const cold = await renderVideo({ scene, outputPath: mp4Path, cacheDir: CACHE_DIR });
  assert.equal(cold.step2CacheHit, false);
  assert.ok(cold.pass1RenderedFrames > 60);
  const mediaInfo = await inspectMedia(mp4Path);
  assert.equal(mediaInfo.width, 360);
  assert.equal(mediaInfo.height, 640);
  assert.equal(mediaInfo.pixelFormat, "yuv420p");
  const warm = await renderVideo({ scene, outputPath: mp4Path, cacheDir: CACHE_DIR, overwrite: true });
  assert.equal(warm.step2CacheHit, true);
  assert.equal(warm.pass1RenderedFrames, 0);
  console.log(JSON.stringify({ ok: true, stage: "v2.2", critiqueErrors: critique.errorCount, critiqueWarnings: critique.warningCount, coldPass1Frames: cold.pass1RenderedFrames, coldWallMs: Math.round(cold.totalWallMs), warmStep2Hit: warm.step2CacheHit, warmWallMs: Math.round(warm.totalWallMs), mp4Path, sheetPath, previewPath }, null, 2));
}

async function main() {
  await rm(OUT_DIR, { recursive: true, force: true });
  await mkdir(OUT_DIR, { recursive: true });
  testViewportAndScalarMath();
  testBlurOrbAndKeyframeGuards();
  testOverlay2DAndOrbSampling();
  testSchemaValidationAndLimits();
  await testCalloutMinWidthMeasurement();
  testViewportPoseInvariants();
  const lightClip = path.join(OUT_DIR, "ui-light.mp4");
  const darkClip = path.join(OUT_DIR, "ui-dark.mp4");
  const iconPath = path.join(OUT_DIR, "icon.png");
  await Promise.all([
    generateColorClip(lightClip, "#F8FAFC", "#1D84FF", "LIGHT UI"),
    generateColorClip(darkClip, "#0F172A", "#16A34A", "DARK UI"),
    writeFile(iconPath, renderIconPng(128)),
  ]);
  const scene = buildShowcaseScene(lightClip, darkClip, iconPath);
  const critique = await critiqueScene({ scene, safeZone: "none" });
  assert.equal(critique.ok, true, `Stage 2.2 critique failed: ${JSON.stringify(critique.issues)}`);
  assert.equal(critique.errorCount, 0);
  await testMultiDeviceCritiqueAndFailFast();
  await runEndToEndRenderChecks(scene, critique);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
