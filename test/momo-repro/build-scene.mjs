#!/usr/bin/env node
/**
 * Builds `test/out/momo-repro/scene.v3.json` (720x1280, 25fps, exact 30.00s = 750 output frames)
 * reproducing the full 7-act MoMo commercial structure purely by composing brand-agnostic
 * v3 primitives (graphic, footage, device, shape_portal, circle_iris_out, screenDimKeyframes,
 * screenBlurKeyframes, ui_popout, motion_asset padlock + shockwave, tap_ripple, line_stagger,
 * scale_implode, wordTimingsSec).
 */

import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  ACT3_POPOUT_UV,
  ACT4_ROW6_UV,
  ACT5_ROW1_UV,
  ACT5_ROW7_UV,
} from "./generate-ui-screens.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(__dirname, "..", "..");
export const OUT_DIR = path.join(REPO_ROOT, "test", "out", "momo-repro");
export const SCENE_PATH = path.join(OUT_DIR, "scene.v3.json");

const BRAND_PINK = [245, 56, 138];
const INK_DARK = [17, 20, 28];

export function createMomoReproScene(paths = {}) {
  const outDir = path.resolve(paths.outDir ?? OUT_DIR);
  const act2Clip = paths.act2Path ?? path.join(outDir, "act2-diffusion-sim.mp4");
  const act3Clip = paths.act3Path ?? path.join(outDir, "act3-security-hub.mp4");
  const act4Clip = paths.act4Path ?? path.join(outDir, "act4-data-center.mp4");
  const act5Clip = paths.act5Path ?? path.join(outDir, "act5-privacy-rights.mp4");
  const logoPng = paths.logoPath ?? path.join(outDir, "momo-logo.png");
  const refAudio = paths.audioPath ?? path.join(outDir, "ref-audio.m4a");

  // Exact frame math at 25fps (0.04s / frame) -> 750 output frames = 30.00s:
  //   Act 1 (graphic):  65f (2.60s), out 0..65   -> pure 0.00-2.08s, shape_portal 2.08-2.60s
  //   Act 2 (footage): 223f (8.92s), overlap 13f -> out 52..275 (2.08-11.00s, synced to REF!)
  //   Act 3 (device):  108f (4.32s), cut         -> out 275..383 (11.00-15.32s)
  //   Act 4 (device):   90f (3.60s), cut         -> out 383..473 (15.32-18.92s)
  //   Act 5 (device):  159f (6.36s), cut         -> out 473..632 (18.92-25.28s)
  //   Act 6 (graphic):  84f (3.36s), cut         -> out 632..716 (pure 25.28-28.28s, iris 28.28-28.64s)
  //   Act 7 (graphic):  43f (1.72s), overlap 9f  -> out 707..750 (28.28-30.00s)
  return {
    schemaVersion: "2.0",
    deviceId: "iphone-15-pro-max",
    materialMode: "realistic",
    resolution: { width: 720, height: 1280 },
    fps: 25,
    safeZone: "none",
    typographyPreset: "editorial_clean",
    lighting: {
      preset: "studio_bright",
      envIntensity: 1.05,
      exposure: 1.0,
    },
    shadow: { mode: "floating", opacity: 0.24 },
    background: { type: "solid", rgb: [255, 255, 255] },
    shots: [
      // ACT 1: 0.00-2.08s pure graphic + 0.52s shield shape_portal (2.08-2.60s) into Act 2
      {
        id: "act1",
        kind: "graphic",
        durationSec: 2.60,
        background: {
          type: "radial_gradient",
          innerRgb: [255, 252, 254],
          outerRgb: [255, 194, 222],
          centerX: 0.5,
          centerY: 0.5,
          radius: 0.88,
        },
      },
      // ACT 2: 2.08-11.00s Diffusion footage entered via pink shield shape_portal (2.08-2.60s)
      {
        id: "act2",
        kind: "footage",
        durationSec: 8.92,
        footage: {
          path: act2Clip,
          startSec: 0,
          playbackRate: 1.0,
          fit: "cover",
          keepAudio: false,
          holdEndFrame: true,
          dim: 0,
          vignette: 0,
        },
        transitionIn: {
          type: "shape_portal",
          durationSec: 0.52,
          shape: "shield",
          iconStyle: "sparkle_check",
          colorRgb: BRAND_PINK,
          accentRgb: [255, 210, 232],
          centerX: 0.5,
          centerY: 0.5,
        },
      },
      // ACT 3: 11.00-15.32s 3/4 angled Black Titanium phone + perspective_match popout + padlock
      {
        id: "act3",
        kind: "device",
        durationSec: 4.32,
        background: { type: "solid", rgb: [255, 255, 255] },
        lighting: { preset: "studio_bright", envIntensity: 1.05, exposure: 1.0 },
        shadow: { mode: "floating", opacity: 0.28 },
        screenSegment: {
          path: act3Clip,
          startSec: 0,
          playbackRate: 1.0,
          holdEndFrame: true,
          keepAudio: false,
        },
        motion: {
          preset: "keyframes",
          floatAmplitude: 0.0008,
          keyframes: [
            {
              timeSec: 0.0,
              easing: "ease_out_cubic",
              devicePosition: [-0.004, -0.064, 0],
              deviceRotationDeg: [-5, -23, 4.0],
              deviceScale: 1.0,
              cameraPosition: [0, 0.0, 0.268],
              cameraTarget: [0, -0.010, 0],
              cameraFovDeg: 36,
            },
            {
              timeSec: 4.32,
              easing: "ease_in_out_sine",
              devicePosition: [-0.002, -0.060, 0],
              deviceRotationDeg: [-3, -17, 2.8],
              deviceScale: 1.0,
              cameraPosition: [0, 0.0, 0.262],
              cameraTarget: [0, -0.010, 0],
              cameraFovDeg: 36,
            },
          ],
        },
        screenDimKeyframes: [
          { timeSec: 0.0, value: 0.0, easing: "linear" },
          { timeSec: 0.72, value: 0.0, easing: "linear" },
          { timeSec: 1.08, value: 0.50, easing: "ease_out_cubic" },
        ],
      },
      // ACT 4: 15.32-18.92s frontal phone + screenBlur/Dim + flatten_overflow popout + tap_ripple
      {
        id: "act4",
        kind: "device",
        durationSec: 3.60,
        background: { type: "solid", rgb: [255, 255, 255] },
        lighting: { preset: "studio_bright", envIntensity: 1.05, exposure: 1.0 },
        shadow: { mode: "floating", opacity: 0.24 },
        viewport: { centerX: 0.5, centerY: 0.725, heightRatio: 0.82 },
        screenSegment: {
          path: act4Clip,
          startSec: 0,
          playbackRate: 1.0,
          holdEndFrame: true,
          keepAudio: false,
        },
        motion: {
          preset: "gentle_float",
          yawStartDeg: 0,
          yawEndDeg: 0,
          pitchDeg: 0,
          rollDeg: 0,
          floatAmplitude: 0.001,
        },
        screenBlurKeyframes: [
          { timeSec: 0.0, value: 0.0, easing: "linear" },
          { timeSec: 0.55, value: 0.0, easing: "linear" },
          { timeSec: 1.05, value: 14.0, easing: "ease_out_cubic" },
        ],
        screenDimKeyframes: [
          { timeSec: 0.0, value: 0.0, easing: "linear" },
          { timeSec: 0.55, value: 0.0, easing: "linear" },
          { timeSec: 1.05, value: 0.42, easing: "ease_out_cubic" },
        ],
      },
      // ACT 5: 18.92-25.28s low-angle tilting up to frontal + 7 rights accordion/redact + 2 popouts
      {
        id: "act5",
        kind: "device",
        durationSec: 6.36,
        background: { type: "solid", rgb: [255, 255, 255] },
        lighting: { preset: "studio_bright", envIntensity: 1.05, exposure: 1.0 },
        shadow: { mode: "floating", opacity: 0.24 },
        screenSegment: {
          path: act5Clip,
          startSec: 0,
          playbackRate: 1.0,
          holdEndFrame: true,
          keepAudio: false,
        },
        motion: {
          preset: "keyframes",
          floatAmplitude: 0.0008,
          keyframes: [
            {
              timeSec: 0.0,
              easing: "ease_out_cubic",
              devicePosition: [0, -0.060, 0],
              deviceRotationDeg: [-50, 0, 0],
              deviceScale: 1.0,
              cameraPosition: [0, -0.012, 0.228],
              cameraTarget: [0, -0.018, 0],
              cameraFovDeg: 46,
            },
            {
              timeSec: 2.3,
              easing: "ease_in_out_cubic",
              devicePosition: [0, -0.054, 0],
              deviceRotationDeg: [-24, 0, 0],
              deviceScale: 1.0,
              cameraPosition: [0, -0.004, 0.272],
              cameraTarget: [0, -0.014, 0],
              cameraFovDeg: 40,
            },
            {
              timeSec: 3.2,
              easing: "ease_out_cubic",
              devicePosition: [0, -0.050, 0],
              deviceRotationDeg: [0, 0, 0],
              deviceScale: 1.0,
              cameraPosition: [0, 0.0, 0.304],
              cameraTarget: [0, -0.012, 0],
              cameraFovDeg: 35,
            },
            {
              timeSec: 6.36,
              easing: "linear",
              devicePosition: [0, -0.050, 0],
              deviceRotationDeg: [0, 0, 0],
              deviceScale: 1.0,
              cameraPosition: [0, 0.0, 0.304],
              cameraTarget: [0, -0.012, 0],
              cameraFovDeg: 35,
            },
          ],
        },
        screenDimKeyframes: [
          { timeSec: 0.0, value: 0.0, easing: "linear" },
          { timeSec: 2.95, value: 0.0, easing: "linear" },
          { timeSec: 3.35, value: 0.46, easing: "ease_out_cubic" },
        ],
      },
      // ACT 6: 25.28-28.28s pure graphic (white->light-gray) + 0.36s circle_iris_out into Act 7
      {
        id: "act6",
        kind: "graphic",
        durationSec: 3.36,
        background: {
          type: "linear_gradient",
          topRgb: [255, 255, 255],
          bottomRgb: [214, 214, 218],
        },
      },
      // ACT 7: 28.28-30.00s solid brand pink + stacked wordmark entered via circle_iris_out
      {
        id: "act7",
        kind: "graphic",
        durationSec: 1.72,
        background: { type: "solid", rgb: BRAND_PINK },
        transitionIn: {
          type: "circle_iris_out",
          durationSec: 0.36,
          centerX: 0.5,
          centerY: 0.5,
          colorRgb: [255, 132, 186],
        },
      },
    ],
    overlays: [
      // --- Act 1 ---
      {
        id: "act1-line1",
        kind: "headline",
        startSec: 0.0,
        endSec: 2.04,
        anchor: { xRatio: 0.5, yRatio: 0.36 },
        align: "center",
        fontFamily: "Segoe UI",
        text: "MoMo\nan toàn",
        colorRgb: BRAND_PINK,
        fontSizePx: 126,
        fontWeight: 700,
        lineHeight: 1.08,
        enterAnimation: "fade_up",
        enterDurationSec: 0.32,
        exitAnimation: "scale_implode",
        exitDurationSec: 0.36,
      },
      {
        id: "act1-line2",
        kind: "headline",
        startSec: 1.06,
        endSec: 2.04,
        anchor: { xRatio: 0.5, yRatio: 0.55 },
        align: "center",
        fontFamily: "Segoe UI",
        text: "để bạn\nan tâm",
        colorRgb: INK_DARK,
        fontSizePx: 126,
        fontWeight: 700,
        lineHeight: 1.08,
        enterAnimation: "fade_up",
        enterDurationSec: 0.32,
        exitAnimation: "scale_implode",
        exitDurationSec: 0.36,
      },
      // --- Act 3 ---
      {
        id: "act3-headline",
        kind: "headline",
        shotId: "act3",
        anchor: { xRatio: 0.5, yRatio: 0.145 },
        align: "left",
        maxWidthRatio: 0.88,
        fontFamily: "Segoe UI",
        text: "*Làm chủ* dữ liệu\nvà quyền riêng tư của mình",
        colorRgb: INK_DARK,
        accentRgb: BRAND_PINK,
        fontSizePx: 56,
        fontWeight: 700,
        lineHeight: 1.16,
        enterAnimation: "line_stagger",
        enterDurationSec: 0.48,
        exitAnimation: "none",
      },
      {
        id: "act3-popout",
        kind: "ui_popout",
        startSec: 11.78,
        endSec: 15.32,
        enterDurationSec: 0.36,
        exitDurationSec: 0.0,
        zIndex: 10,
        uiPopout: {
          sourceUvRect: ACT3_POPOUT_UV,
          mode: "perspective_match",
          popScale: 1.24,
          radiusPx: 22,
          borderRgb: [255, 255, 255],
          borderWidthPx: 3,
          borderOpacity: 0.95,
          glowRgb: [255, 255, 255],
          glowOpacity: 0.72,
          glowBlurPx: 42,
          elevationShadow: true,
        },
      },
      {
        id: "act3-padlock",
        kind: "motion_asset",
        startSec: 12.60,
        endSec: 15.32,
        screenUv: [
          ACT3_POPOUT_UV[0] + ACT3_POPOUT_UV[2] * 0.5,
          ACT3_POPOUT_UV[1] + ACT3_POPOUT_UV[3] * 0.34,
        ],
        enterDurationSec: 0.24,
        exitDurationSec: 0.0,
        zIndex: 20,
        motionAsset: {
          kind: "padlock",
          sizePx: 200,
          bodyColorRgb: [255, 255, 255],
          shackleColorRgb: [255, 255, 255],
          accentRgb: BRAND_PINK,
          bodyOpacity: 0.22,
          openAngleDeg: 28,
          openLiftRatio: 0.22,
          triggerProgress: 0.34,
          emitShockwave: true,
          shockwaveColorRgb: [255, 255, 255],
          shockwaveRadiusPx: 240,
          glowRgb: [255, 255, 255],
          glowOpacity: 0.48,
          glowBlurPx: 26,
        },
      },
      // --- Act 4 ---
      {
        id: "act4-headline",
        kind: "headline",
        shotId: "act4",
        anchor: { xRatio: 0.5, yRatio: 0.17 },
        align: "left",
        maxWidthRatio: 0.88,
        fontFamily: "Segoe UI",
        text: "*Dễ dàng rà lại và điều chỉnh*\ncác quyền với thông tin\ncá nhân của mình",
        colorRgb: INK_DARK,
        accentRgb: BRAND_PINK,
        fontSizePx: 55,
        fontWeight: 700,
        lineHeight: 1.15,
        enterAnimation: "line_stagger",
        enterDurationSec: 0.52,
        exitAnimation: "none",
      },
      {
        id: "act4-popout",
        kind: "ui_popout",
        startSec: 15.95,
        endSec: 18.92,
        enterDurationSec: 0.36,
        exitDurationSec: 0.0,
        zIndex: 10,
        uiPopout: {
          sourceUvRect: ACT4_ROW6_UV,
          mode: "flatten_overflow",
          widthRatio: 0.90,
          radiusPx: 26,
          borderRgb: [232, 236, 242],
          borderWidthPx: 2,
          borderOpacity: 0.95,
          elevationShadow: true,
        },
      },
      {
        id: "act4-tap",
        kind: "tap_ripple",
        startSec: 18.30,
        endSec: 18.92,
        screenUv: [0.5, ACT4_ROW6_UV[1] + ACT4_ROW6_UV[3] * 0.5],
        zIndex: 20,
        tapRipple: {
          radiusPx: 140,
          colorRgb: [255, 255, 255],
          ringCount: 2,
          lineWidthPx: 6,
          opacity: 0.92,
        },
      },
      // --- Act 5 ---
      {
        id: "act5-headline-a",
        kind: "headline",
        startSec: 18.92,
        endSec: 22.00,
        anchor: { xRatio: 0.5, yRatio: 0.15 },
        align: "left",
        maxWidthRatio: 0.88,
        fontFamily: "Segoe UI",
        text: "Tất cả gói gọn trong *7 quyền*\ndữ liệu cá nhân",
        colorRgb: INK_DARK,
        accentRgb: BRAND_PINK,
        fontSizePx: 56,
        fontWeight: 700,
        lineHeight: 1.16,
        enterAnimation: "line_stagger",
        enterDurationSec: 0.45,
        exitAnimation: "fade_up",
        exitDurationSec: 0.20,
      },
      {
        id: "act5-headline-b",
        kind: "headline",
        startSec: 22.05,
        endSec: 25.28,
        anchor: { xRatio: 0.5, yRatio: 0.15 },
        align: "left",
        maxWidthRatio: 0.88,
        fontFamily: "Segoe UI",
        text: "từ *rút lại sự đồng ý*,\nđến *yêu cầu bảo vệ*",
        colorRgb: INK_DARK,
        accentRgb: BRAND_PINK,
        fontSizePx: 56,
        fontWeight: 700,
        lineHeight: 1.16,
        enterAnimation: "line_stagger",
        enterDurationSec: 0.95,
        exitAnimation: "none",
      },
      {
        id: "act5-popout-1",
        kind: "ui_popout",
        startSec: 22.25,
        endSec: 25.28,
        enterDurationSec: 0.32,
        exitDurationSec: 0.0,
        zIndex: 10,
        uiPopout: {
          sourceUvRect: ACT5_ROW1_UV,
          mode: "flatten_overflow",
          widthRatio: 0.84,
          radiusPx: 20,
          borderRgb: [236, 238, 242],
          borderWidthPx: 2,
          borderOpacity: 0.95,
          elevationShadow: true,
        },
      },
      {
        id: "act5-popout-7",
        kind: "ui_popout",
        startSec: 23.45,
        endSec: 25.28,
        enterDurationSec: 0.32,
        exitDurationSec: 0.0,
        zIndex: 11,
        uiPopout: {
          sourceUvRect: ACT5_ROW7_UV,
          mode: "flatten_overflow",
          widthRatio: 0.84,
          radiusPx: 20,
          borderRgb: [236, 238, 242],
          borderWidthPx: 2,
          borderOpacity: 0.95,
          elevationShadow: true,
        },
      },
      // --- Act 6 ---
      {
        id: "act6-tagline",
        kind: "headline",
        shotId: "act6",
        anchor: { xRatio: 0.5, yRatio: 0.50 },
        align: "left",
        maxWidthRatio: 0.82,
        fontFamily: "Segoe UI",
        text: "MoMo *an toàn dữ liệu*, để\nbạn *an tâm* giao dịch.",
        colorRgb: INK_DARK,
        accentRgb: BRAND_PINK,
        fontSizePx: 64,
        fontWeight: 700,
        lineHeight: 1.24,
        enterAnimation: "word_stagger",
        exitAnimation: "none",
        wordTimingsSec: [0.12, 0.62, 0.78, 0.96, 1.14, 1.56, 1.72, 1.92, 2.08, 2.28, 2.44],
      },
      // --- Act 7 ---
      {
        id: "act7-logo",
        kind: "logo",
        startSec: 28.44,
        endSec: 30.00,
        slot: "center",
        imagePath: logoPng,
        maxWidthRatio: 0.33,
        maxHeightPx: 260,
        enterAnimation: "scale_pop",
        enterDurationSec: 0.28,
        exitAnimation: "none",
      },
    ],
    audio: {
      bgm: {
        path: refAudio,
        startSec: 0,
        volumeDb: 0,
        fadeInSec: 0,
        fadeOutSec: 0,
        loop: false,
      },
      normalizeLoudness: false,
    },
  };
}

export async function buildScene(options = {}) {
  const outDir = path.resolve(options.outDir ?? OUT_DIR);
  await mkdir(outDir, { recursive: true });
  const scene = createMomoReproScene({ ...options, outDir });
  const scenePath = path.join(outDir, "scene.v3.json");
  await writeFile(scenePath, JSON.stringify(scene, null, 2), "utf8");
  return { scenePath, scene };
}

const isMain =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isMain) {
  buildScene()
    .then(({ scenePath, scene }) => {
      console.log(
        JSON.stringify(
          { ok: true, scenePath, shots: scene.shots.length, overlays: scene.overlays.length },
          null,
          2,
        ),
      );
    })
    .catch((err) => {
      console.error(err instanceof Error ? err.message : String(err));
      process.exitCode = 1;
    });
}
