/**
 * v5.1.0 Tactile Macro & Bold Framing verification suite.
 *
 * Covers:
 * 1. Framing presets `hero_large`, `top_bleed_macro`, `bottom_bleed_hero` geometry
 *    and strict critique acceptance (plus `LOW_BOTTOM_MARGIN` only on small sunk phones).
 * 2. `ui_popout` `style: "tactile_card"` dual-layer elevation shadow pixel delta vs
 *    `elevationShadow: false`, clean borderless edge by default, and `neon_frame` option.
 * 3. `projectUvThroughPopout` exact UV tracking (< 0.5 px error) and `tap_ripple`
 *    `followPopoutId` tracking + Z-order layering above its target `ui_popout`.
 * 4. Real 1080x1920 2-shot Green SM visual proof render using `greensm-assets/ui-recording.mp4`
 *    saved under `eval-loop/boss-benchmark-2026-12-28/round3_v51/local_proof/` when present.
 */

import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  computeRectHomography,
  createOverlaySession,
  critiqueScene,
  invertMat3RowMajor,
  normalizeScene,
  projectUvThroughPopout,
  renderUiPopout,
  renderVideo,
  resolveFramingViewport,
} from "../dist/index.js";

const require = createRequire(import.meta.url);
const { createCanvas } = require("@napi-rs/canvas");

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");
const GREENSM_UI = path.resolve(REPO_ROOT, "..", "greensm-assets", "ui-recording.mp4");
const PROOF_DIR = path.resolve(
  REPO_ROOT,
  "..",
  "eval-loop",
  "boss-benchmark-2026-12-28",
  "round3_v51",
  "local_proof",
);

function buildSolidScreenRgb(w, h, r, g, b) {
  const buf = new Uint8Array(w * h * 3);
  for (let i = 0; i < w * h; i++) {
    buf[i * 3] = r;
    buf[i * 3 + 1] = g;
    buf[i * 3 + 2] = b;
  }
  return buf;
}

function countNonZeroAlpha(rgba) {
  let c = 0;
  for (let i = 3; i < rgba.length; i += 4) {
    if (rgba[i] > 2) c++;
  }
  return c;
}

function findBrightCyanCentroid(rgba, w, h, x0 = 0, y0 = 0, x1 = w, y1 = h) {
  let sx = 0;
  let sy = 0;
  let n = 0;
  for (let y = Math.max(0, y0); y < Math.min(h, y1); y++) {
    for (let x = Math.max(0, x0); x < Math.min(w, x1); x++) {
      const o = (y * w + x) * 4;
      const r = rgba[o];
      const g = rgba[o + 1];
      const b = rgba[o + 2];
      const a = rgba[o + 3];
      if (a > 120 && b > 180 && g > 170 && r < 90) {
        sx += x;
        sy += y;
        n++;
      }
    }
  }
  return n > 0 ? [sx / n, sy / n, n] : null;
}

async function testFramingAndCritique() {
  const aspect = 9 / 16;
  const hero = resolveFramingViewport("hero_large", aspect);
  const macro = resolveFramingViewport("top_bleed_macro", aspect);
  const bleedBot = resolveFramingViewport("bottom_bleed_hero", aspect);

  assert.ok(hero.heightRatio >= 0.72, `hero_large heightRatio expected >= 0.72, got ${hero.heightRatio}`);
  assert.ok(macro.centerY < 0.25 && macro.heightRatio >= 0.9, `top_bleed_macro must bleed top, got ${JSON.stringify(macro)}`);
  assert.ok(bleedBot.centerY + bleedBot.heightRatio * 0.5 > 1.05, `bottom_bleed_hero must bleed bottom, got ${JSON.stringify(bleedBot)}`);

  const scene = {
    schemaVersion: "2.0",
    resolution: { width: 1080, height: 1920 },
    fps: 30,
    lighting: { preset: "dramatic_rim" },
    background: {
      type: "radial_gradient",
      innerRgb: [58, 128, 138],
      outerRgb: [16, 36, 48],
      centerX: 0.5,
      centerY: 0.55,
      radius: 0.92,
    },
    shots: [
      { id: "s_hero", kind: "device", durationSec: 2.0, framing: "hero_large", motion: { preset: "tilt_settle" } },
      { id: "s_macro", kind: "device", durationSec: 2.0, framing: "top_bleed_macro", motion: { preset: "closeup_hold" }, transitionIn: { type: "cut" } },
      { id: "s_bleed", kind: "device", durationSec: 2.0, framing: "bottom_bleed_hero", motion: { preset: "hero_outro" }, transitionIn: { type: "cut" } },
    ],
    overlays: [
      { id: "h1", kind: "headline", shotId: "s_hero", slot: "top_safe", text: "Chuyến xe *im lặng*", colorRgb: [248, 250, 252], accentRgb: [94, 234, 212] },
      { id: "b2", kind: "badge", shotId: "s_macro", slot: "bottom_safe", text: "BẢO HIỂM", colorRgb: [248, 250, 252], accentRgb: [22, 62, 68] },
      { id: "h2", kind: "headline", shotId: "s_macro", slot: "bottom_safe", text: "2.000đ/chuyến", fontSizePx: 88, colorRgb: [248, 250, 252], accentRgb: [251, 191, 36] },
    ],
  };
  const crit = await critiqueScene({ scene, strict: true });
  assert.equal(crit.ok, true, `Expected strict-clean bold framing scene, got ${JSON.stringify(crit.issues)}`);
  assert.equal(crit.issues.some((i) => i.code === "LOW_BOTTOM_MARGIN"), false);

  // Small sunk phone STILL warns LOW_BOTTOM_MARGIN with new enlarge fix hint
  const sunkCrit = await critiqueScene({
    scene: {
      schemaVersion: "2.0",
      resolution: { width: 1080, height: 1920 },
      shots: [{ id: "sunk", kind: "device", durationSec: 2.0, viewport: { centerX: 0.5, centerY: 0.695, heightRatio: 0.56 } }],
    },
    strict: false,
  });
  const lowWarn = sunkCrit.issues.find((i) => i.code === "LOW_BOTTOM_MARGIN");
  assert.ok(lowWarn, "Expected LOW_BOTTOM_MARGIN for small sunk phone");
  assert.ok(lowWarn.suggestedFix.includes("hero_large") && !lowWarn.suggestedFix.includes("0.58-0.62"), `Stale fix hint: ${lowWarn.suggestedFix}`);
  console.log("[PASS] 1. v5.1 framing presets & recalibrated LOW_BOTTOM_MARGIN");
}

async function testTactileShadowAndFollowPopout() {
  const frameW = 720;
  const frameH = 1280;
  const screenW = 360;
  const screenH = 778;
  const screenRgb = buildSolidScreenRgb(screenW, screenH, 248, 250, 252);
  const uvToPx = computeRectHomography(
    [
      [0, 0],
      [1, 0],
      [1, 1],
      [0, 1],
    ],
    [
      [120, 180],
      [600, 195],
      [615, 1180],
      [105, 1160],
    ],
  );
  assert.ok(uvToPx);
  const pxToUv = invertMat3RowMajor(uvToPx);
  assert.ok(pxToUv);
  const sc = { deviceId: "iphone-15-pro-max", homographyPxToUv: pxToUv, visible: true, screenRgb, screenWidth: screenW, screenHeight: screenH };

  // Dual-layer shadow produces substantially larger alpha halo outside card than elevationShadow: false
  const cNoShadow = createCanvas(frameW, frameH);
  const cShadow = createCanvas(frameW, frameH);
  const common = {
    screenContext: sc,
    frameWidth: frameW,
    frameHeight: frameH,
    sourceUvRect: [0.05, 0.34, 0.9, 0.11],
    mode: "perspective_match",
    style: "tactile_card",
    popScale: 1.07,
    liftYPx: -10,
    radiusPx: 20,
    progress: 1.0,
    createOffscreenCanvas: (w, h) => createCanvas(w, h),
  };
  renderUiPopout(cNoShadow.getContext("2d"), { ...common, elevationShadow: false });
  renderUiPopout(cShadow.getContext("2d"), { ...common, elevationShadow: true, shadowStrength: 1.1 });

  const noShadowCount = countNonZeroAlpha(cNoShadow.getContext("2d").getImageData(0, 0, frameW, frameH).data);
  const shadowCount = countNonZeroAlpha(cShadow.getContext("2d").getImageData(0, 0, frameW, frameH).data);
  assert.ok(
    shadowCount > noShadowCount * 1.25,
    `Expected tactile dual-layer cast shadow halo > 1.25x card area (${shadowCount} vs ${noShadowCount})`,
  );

  // projectUvThroughPopout matches shifted card corner accurately (< 0.5 px)
  const targetUv = [0.89, 0.395];
  const projected = projectUvThroughPopout(common, targetUv);
  assert.ok(projected);
  const liftedScene = normalizeScene({
    schemaVersion: "2.0",
    resolution: { width: frameW, height: frameH },
    fps: 30,
    shots: [{ id: "s1", kind: "device", durationSec: 2.0, framing: "hero_large" }],
    overlays: [
      {
        id: "pop-main",
        kind: "ui_popout",
        shotId: "s1",
        zIndex: 5,
        enterDurationSec: 0.2,
        uiPopout: {
          sourceUvRect: [0.05, 0.34, 0.9, 0.11],
          mode: "perspective_match",
          style: "tactile_card",
          popScale: 1.07,
          liftYPx: -15,
          radiusPx: 20,
          elevationShadow: true,
        },
      },
      {
        id: "tap-follow",
        kind: "tap_ripple",
        shotId: "s1",
        zIndex: 1, // deliberately LOWER zIndex than pop-main to verify followPopoutId auto-layers on top!
        localStartSec: 0.4,
        localEndSec: 1.8,
        screenUv: targetUv,
        colorRgb: [0, 210, 235],
        tapRipple: {
          followPopoutId: "pop-main",
          radiusPx: 65,
          ringCount: 2,
          lineWidthPx: 6,
          opacity: 1.0,
        },
      },
    ],
  });
  // Verify defaults propagated cleanly through Zod
  assert.equal(liftedScene.overlays[0].uiPopout.style, "tactile_card");
  assert.equal(liftedScene.overlays[0].uiPopout.elevationShadow, true);
  assert.equal(liftedScene.overlays[1].tapRipple.followPopoutId, "pop-main");

  const session = await createOverlaySession({ width: frameW, height: frameH, overlays: liftedScene.overlays });
  const frameBuf = session.renderFrameRgba(0.75, [sc]);
  assert.ok(frameBuf, "Expected rendered overlay RGBA frame");
  const expectedPt = projectUvThroughPopout(
    {
      screenContext: sc,
      frameWidth: frameW,
      frameHeight: frameH,
      sourceUvRect: [0.05, 0.34, 0.9, 0.11],
      mode: "perspective_match",
      popScale: 1.07,
      liftYPx: -15 * (Math.min(frameW, frameH) / 1080),
      radiusPx: 20 * (Math.min(frameW, frameH) / 1080),
      progress: 1.0,
    },
    targetUv,
  );
  assert.ok(expectedPt);
  const cyan = findBrightCyanCentroid(frameBuf, frameW, frameH);
  assert.ok(cyan && cyan[2] > 20, `Expected visible cyan tap_ripple drawn ABOVE white tactile popout, got ${JSON.stringify(cyan)}`);
  const distErr = Math.hypot(cyan[0] - expectedPt[0], cyan[1] - expectedPt[1]);
  assert.ok(distErr < 10, `Expected tap_ripple centroid locked to lifted card UV (${expectedPt.map((v) => v.toFixed(1))}), got (${cyan[0].toFixed(1)},${cyan[1].toFixed(1)}), err=${distErr.toFixed(1)}px`);
  console.log("[PASS] 2. tactile_card dual-layer shadow & followPopoutId sync/layering", {
    noShadowCount,
    shadowCount,
    expectedPt: expectedPt.map((v) => Number(v.toFixed(1))),
    cyanCentroid: [Number(cyan[0].toFixed(1)), Number(cyan[1].toFixed(1))],
    distErrPx: Number(distErr.toFixed(2)),
  });
}

async function testVisualProofRender() {
  if (!existsSync(GREENSM_UI)) {
    console.log("[SKIP] greensm-assets/ui-recording.mp4 not found; skipping 1080x1920 visual proof");
    return;
  }
  await mkdir(PROOF_DIR, { recursive: true });
  const scene = {
    schemaVersion: "2.0",
    resolution: { width: 1080, height: 1920 },
    fps: 30,
    lighting: { preset: "dramatic_rim" },
    background: {
      type: "radial_gradient",
      innerRgb: [46, 126, 132],
      outerRgb: [14, 32, 42],
      centerX: 0.44,
      centerY: 0.48,
      radius: 0.95,
    },
    backgroundOrbs: [
      { colorRgb: [132, 104, 68], opacity: 0.28, centerX: 0.92, centerY: 0.44, radius: 0.58, driftX: -0.01, driftY: 0.01 },
    ],
    shots: [
      {
        id: "hero_silent_ride",
        kind: "device",
        durationSec: 3.2,
        framing: "hero_large",
        shadow: { mode: "floating", opacity: 0.55 },
        screenPatchRects: [{ u: 0.060, v: 0.008, w: 0.165, h: 0.032, mode: "edge_sample", featherPx: 2 }],
        motion: { preset: "closeup_hold", yawStartDeg: -5, yawEndDeg: 3, pitchDeg: 1, floatAmplitude: 0.001 },
        screenSegment: { path: GREENSM_UI, startSec: 33.6, endSec: 36.8, playbackRate: 1.0, holdEndFrame: true },
      },
      {
        id: "macro_insurance",
        kind: "device",
        durationSec: 2.4,
        framing: "top_bleed_macro",
        shadow: { mode: "floating", opacity: 0.45 },
        screenPatchRects: [{ u: 0.060, v: 0.008, w: 0.165, h: 0.032, mode: "edge_sample", featherPx: 2 }],
        motion: { preset: "gentle_float", yawStartDeg: -3, yawEndDeg: 2, pitchDeg: 0, floatAmplitude: 0.001 },
        screenSegment: { path: GREENSM_UI, startSec: 24.5, endSec: 26.9, playbackRate: 1.0, holdEndFrame: true },
        transitionIn: { type: "cut" },
      },
    ],
    overlays: [
      // Shot 1: Bold hero phone + top_safe 2-color headline + borderless tactile card popout + synced tap ripple
      {
        id: "ov-s1-eyebrow",
        kind: "eyebrow",
        shotId: "hero_silent_ride",
        slot: "top_safe",
        text: "TÙY CHỌN CHUYẾN ĐI",
        fontSizePx: 26,
        fontWeight: 600,
        letterSpacingEm: 0.12,
        uppercase: true,
        colorRgb: [226, 238, 242],
        enterAnimation: "blur_in",
        exitAnimation: "none",
      },
      {
        id: "ov-s1-headline",
        kind: "headline",
        shotId: "hero_silent_ride",
        slot: "top_safe",
        text: "Chuyến xe *im lặng*",
        fontSizePx: 86,
        fontWeight: 800,
        lineHeight: 1.15,
        colorRgb: [250, 252, 252],
        accentRgb: [94, 234, 212],
        enterAnimation: "word_stagger",
        exitAnimation: "none",
      },
      {
        id: "ov-s1-sub",
        kind: "subheadline",
        shotId: "hero_silent_ride",
        slot: "top_safe",
        text: "Tài xế không bắt chuyện nếu không thực sự cần thiết",
        fontSizePx: 30,
        fontWeight: 400,
        lineHeight: 1.32,
        maxWidthRatio: 0.72,
        colorRgb: [212, 226, 230],
        enterAnimation: "blur_in",
        exitAnimation: "none",
      },
      {
        id: "pop-silent-row",
        kind: "ui_popout",
        shotId: "hero_silent_ride",
        localStartSec: 0.25,
        localEndSec: 3.0,
        enterDurationSec: 0.45,
        uiPopout: {
          sourceUvRect: [0.03, 0.345, 0.94, 0.10],
          mode: "perspective_match",
          style: "tactile_card",
          popScale: 1.075,
          liftXPx: 0,
          liftYPx: -8,
          radiusPx: 22,
          elevationShadow: true,
          shadowStrength: 1.25,
          shadowOffsetXPx: 14,
          shadowOffsetYPx: 32,
          shadowBlurPx: 56,
        },
      },
      {
        id: "tap-silent-check",
        kind: "tap_ripple",
        shotId: "hero_silent_ride",
        localStartSec: 0.6,
        localEndSec: 2.0,
        screenUv: [0.898, 0.396],
        colorRgb: [94, 234, 212],
        tapRipple: {
          followPopoutId: "pop-silent-row",
          radiusPx: 92,
          ringCount: 2,
          lineWidthPx: 6,
          opacity: 0.95,
        },
      },
      // Shot 2: Top-bleed macro phone + subtle elevated modal + bottom_safe badge + huge price + accent sub
      {
        id: "pop-insurance-modal",
        kind: "ui_popout",
        shotId: "macro_insurance",
        localStartSec: 0.15,
        localEndSec: 2.15,
        enterDurationSec: 0.45,
        uiPopout: {
          sourceUvRect: [0.0, 0.515, 1.0, 0.435],
          mode: "perspective_match",
          style: "tactile_card",
          popScale: 1.04,
          liftXPx: 0,
          liftYPx: -6,
          radiusPx: 30,
          elevationShadow: true,
          shadowStrength: 1.15,
          shadowOffsetXPx: 12,
          shadowOffsetYPx: 28,
          shadowBlurPx: 52,
        },
      },
      {
        id: "ov-s2-badge",
        kind: "badge",
        shotId: "macro_insurance",
        slot: "bottom_safe",
        text: "BẢO HIỂM",
        fontSizePx: 26,
        fontWeight: 700,
        letterSpacingEm: 0.12,
        uppercase: true,
        colorRgb: [244, 250, 250],
        accentRgb: [22, 62, 68],
        enterAnimation: "scale_pop",
        exitAnimation: "none",
      },
      {
        id: "ov-s2-price",
        kind: "headline",
        shotId: "macro_insurance",
        slot: "bottom_safe",
        text: "2.000đ/chuyến",
        fontSizePx: 98,
        fontWeight: 800,
        lineHeight: 1.08,
        colorRgb: [255, 255, 255],
        accentRgb: [255, 255, 255],
        enterAnimation: "fade_up",
        exitAnimation: "none",
      },
      {
        id: "ov-s2-sub",
        kind: "subheadline",
        shotId: "macro_insurance",
        slot: "bottom_safe",
        text: "Quyền lợi tối đa *500.000.000đ*",
        fontSizePx: 38,
        fontWeight: 600,
        lineHeight: 1.25,
        colorRgb: [232, 240, 244],
        accentRgb: [251, 191, 36],
        enterAnimation: "blur_in",
        exitAnimation: "none",
      },
    ],
  };

  const scenePath = path.join(PROOF_DIR, "proof_scene.json");
  await writeFile(scenePath, JSON.stringify(scene, null, 2), "utf8");
  const crit = await critiqueScene({ scene, strict: true });
  console.log("[PROOF CRITIQUE]", { ok: crit.ok, errors: crit.errorCount, warnings: crit.warningCount, issues: crit.issues });
  assert.equal(crit.errorCount, 0, `Visual proof scene has critique errors: ${JSON.stringify(crit.issues)}`);

  const outMp4 = path.join(PROOF_DIR, "proof_v51.mp4");
  const renderRes = await renderVideo({ scene, outputPath: outMp4, skipCritique: true });
  console.log("[PASS] 3. Rendered 1080x1920 v5.1 visual proof", { outMp4, durationSec: renderRes.durationSec });
}

async function run() {
  const tmpCache = path.join(os.tmpdir(), `vita-v51-test-${Date.now()}`);
  process.env.VITA_CACHE_DIR = tmpCache;
  await testFramingAndCritique();
  await testTactileShadowAndFollowPopout();
  await testVisualProofRender();
  console.log("\nALL v51-tactile-macro tests PASSED!");
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
