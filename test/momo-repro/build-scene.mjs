#!/usr/bin/env node
/**
 * Builds `test/out/momo-repro/scene.v3.json` (720x1280, 25fps, exact 30.00s = 750 output frames)
 * reproducing the full 7-act MoMo commercial structure purely by composing brand-agnostic
 * v3 primitives (graphic, footage, device, clean_cutout shape_portal, zero-halo circle_iris_out,
 * perceptual sRGB screenScrimKeyframes, screenBlurKeyframes, ui_popout, shackle-only slide_down
 * motion_asset padlock + glassWash + shockwave, tap_ripple, line_stagger, scale_implode,
 * smooth wordTimingsSec, anchorOriginX/Y, clipToShotTransition).
 */

import { existsSync } from "node:fs";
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

// Measured directly from REF keyframes (Act 1 text [233,58,147], Act 7 solid bg [232,58,147]).
const BRAND_PINK = [232, 58, 147];
const BRAND_PINK_DEEP = [194, 28, 114];
const INK_DARK = [12, 14, 20];

// Measured studio vertical backdrop gradient across Acts 3, 4, 5, 6 (top 255 -> bottom 216).
const STUDIO_BACKDROP = {
  type: "linear_gradient",
  topRgb: [255, 255, 255],
  bottomRgb: [216, 216, 216],
};

function resolveFontOpt(fontPath, family) {
  if (fontPath && existsSync(fontPath)) {
    return { fontFamily: family, fontPath };
  }
  return { fontFamily: "Segoe UI" };
}

export function createMomoReproScene(paths = {}) {
  const outDir = path.resolve(paths.outDir ?? OUT_DIR);
  const fontsDir = path.join(outDir, "fonts");
  const fontPaths = paths.fontPaths ?? {};

  const act2Clip = paths.act2Path ?? path.join(outDir, "act2-diffusion-sim.mp4");
  const act3Clip = paths.act3Path ?? path.join(outDir, "act3-security-hub.mp4");
  const act4Clip = paths.act4Path ?? path.join(outDir, "act4-data-center.mp4");
  const act5Clip = paths.act5Path ?? path.join(outDir, "act5-privacy-rights.mp4");
  const logoPng = paths.logoPath ?? path.join(outDir, "momo-logo.png");
  const refAudio = paths.audioPath ?? path.join(outDir, "ref-audio.m4a");
  const studioBackdropJpg = paths.studioBackdropPath ?? path.join(outDir, "studio-backdrop.jpg");

  const studioBg = existsSync(studioBackdropJpg)
    ? { type: "image", path: studioBackdropJpg, blur: 0, dim: 0, vignette: 0 }
    : STUDIO_BACKDROP;

  const boldFontPath = fontPaths.beVietnamBold ?? path.join(fontsDir, "BeVietnamPro-Bold.ttf");
  const extraBoldFontPath =
    fontPaths.beVietnamExtraBold ?? path.join(fontsDir, "BeVietnamPro-ExtraBold.ttf");
  const nunitoFontPath = fontPaths.nunitoRounded ?? path.join(fontsDir, "Nunito-Variable.ttf");

  const headlineFont = resolveFontOpt(boldFontPath, "Be Vietnam Pro");
  const displayFont = existsSync(nunitoFontPath)
    ? resolveFontOpt(nunitoFontPath, "Nunito")
    : resolveFontOpt(extraBoldFontPath, "Be Vietnam Pro");

  // Exact frame math at 25fps (0.04s / frame) -> 750 output frames = 30.00s:
  //   Act 1 (graphic):  65f (2.60s), out 0..65   -> pure 0.00-1.76s, shape_portal 1.76-2.60s
  //   Act 2 (footage): 231f (9.24s), overlap 21f -> out 44..275 (1.76-11.00s, synced to REF!)
  //   Act 3 (device):  108f (4.32s), cut         -> out 275..383 (11.00-15.32s)
  //   Act 4 (device):   90f (3.60s), cut         -> out 383..473 (15.32-18.92s)
  //   Act 5 (device):  159f (6.36s), cut         -> out 473..632 (18.92-25.28s)
  //   Act 6 (graphic):  83f (3.32s), cut         -> out 632..715 (pure 25.28-28.28s, iris 28.28-28.60s)
  //   Act 7 (graphic):  43f (1.72s), overlap 8f  -> out 707..750 (28.28-30.00s)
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
    shadow: { mode: "floating", opacity: 0.22 },
    glassReflectionIntensity: 0.02,
    background: studioBg,
    shots: [
      // ACT 1: 0.00-1.76s pure graphic + 0.84s clean_cutout shield shape_portal (1.76-2.60s) into Act 2
      {
        id: "act1",
        kind: "graphic",
        durationSec: 2.60,
        background: {
          type: "radial_gradient",
          innerRgb: [253, 251, 252],
          outerRgb: [247, 191, 218],
          centerX: 0.5,
          centerY: 0.5,
          radius: 0.45,
        },
      },
      // ACT 2: 1.76-11.00s Diffusion footage entered via clean_cutout pink shield shape_portal
      {
        id: "act2",
        kind: "footage",
        durationSec: 9.24,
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
          durationSec: 0.84,
          shape: "shield",
          portalStyle: "clean_cutout",
          iconStyle: "sparkle_check",
          colorRgb: BRAND_PINK,
          accentRgb: BRAND_PINK_DEEP,
          centerX: 0.5,
          centerY: 0.5,
        },
      },
      // ACT 3: 11.00-15.32s 3/4 angled Black Titanium phone + perceptual scrim + perspective_match popout + slide_down padlock
      {
        id: "act3",
        kind: "device",
        durationSec: 4.32,
        background: studioBg,
        lighting: { preset: "studio_bright", envIntensity: 1.05, exposure: 1.0 },
        shadow: { mode: "floating", opacity: 0.22 },
        glassReflectionIntensity: 0.018,
        screenSegment: {
          path: act3Clip,
          startSec: 0,
          playbackRate: 1.0,
          holdEndFrame: true,
          keepAudio: false,
        },
        motion: {
          preset: "keyframes",
          floatAmplitude: 0.0004,
          keyframes: [
            {
              timeSec: 0.0,
              easing: "ease_out_cubic",
              devicePosition: [-0.003, -0.066, 0],
              deviceRotationDeg: [-5, -26, 3.0],
              deviceScale: 1.0,
              cameraPosition: [0, -0.032, 0.194],
              cameraTarget: [0, -0.020, 0],
              cameraFovDeg: 45,
            },
            {
              timeSec: 4.32,
              easing: "ease_in_out_sine",
              devicePosition: [-0.003, -0.0655, 0],
              deviceRotationDeg: [-5, -25.5, 3.0],
              deviceScale: 1.0,
              cameraPosition: [0, -0.032, 0.194],
              cameraTarget: [0, -0.020, 0],
              cameraFovDeg: 45,
            },
          ],
        },
        screenScrimRgb: [0, 0, 0],
        screenScrimKeyframes: [
          { timeSec: 0.0, value: 0.0, easing: "linear" },
          { timeSec: 0.80, value: 0.0, easing: "linear" },
          { timeSec: 1.20, value: 0.58, easing: "ease_out_cubic" },
        ],
      },
      // ACT 4: 15.32-18.92s frontal phone + screenBlur + perceptual screenScrim + flatten_overflow popout + tap_ripple
      {
        id: "act4",
        kind: "device",
        durationSec: 3.60,
        background: studioBg,
        lighting: { preset: "studio_bright", envIntensity: 1.05, exposure: 1.0 },
        shadow: { mode: "floating", opacity: 0.20 },
        glassReflectionIntensity: 0.018,
        viewport: { centerX: 0.5, centerY: 0.711, heightRatio: 0.818 },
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
          floatAmplitude: 0.0005,
        },
        screenBlurKeyframes: [
          { timeSec: 0.0, value: 0.0, easing: "linear" },
          { timeSec: 0.76, value: 0.0, easing: "linear" },
          { timeSec: 1.16, value: 14.0, easing: "ease_out_cubic" },
        ],
        screenScrimRgb: [0, 0, 0],
        screenScrimKeyframes: [
          { timeSec: 0.0, value: 0.0, easing: "linear" },
          { timeSec: 0.76, value: 0.0, easing: "linear" },
          { timeSec: 1.16, value: 0.58, easing: "ease_out_cubic" },
        ],
      },
      // ACT 5: 18.92-25.28s low-angle tilting up to frontal + 7 rights accordion/redact + perceptual scrim + 2 popouts
      {
        id: "act5",
        kind: "device",
        durationSec: 6.36,
        background: studioBg,
        lighting: { preset: "studio_bright", envIntensity: 1.05, exposure: 1.0 },
        shadow: { mode: "floating", opacity: 0.20 },
        glassReflectionIntensity: 0.018,
        screenSegment: {
          path: act5Clip,
          startSec: 0,
          playbackRate: 1.0,
          holdEndFrame: true,
          keepAudio: false,
        },
        motion: {
          preset: "keyframes",
          floatAmplitude: 0.0004,
          keyframes: [
            {
              timeSec: 0.0,
              easing: "ease_out_cubic",
              devicePosition: [0, -0.071, 0],
              deviceRotationDeg: [-49, 0, 0],
              deviceScale: 1.0,
              cameraPosition: [0, 0.020, 0.075],
              cameraTarget: [0, -0.015, 0],
              cameraFovDeg: 66,
            },
            {
              timeSec: 0.32,
              easing: "ease_out_cubic",
              devicePosition: [0, -0.070, 0],
              deviceRotationDeg: [-48, 0, 0],
              deviceScale: 1.0,
              cameraPosition: [0, 0.020, 0.076],
              cameraTarget: [0, -0.015, 0],
              cameraFovDeg: 66,
            },
            {
              timeSec: 1.58,
              easing: "ease_in_out_cubic",
              devicePosition: [0, -0.047, 0],
              deviceRotationDeg: [-44, 0, 0],
              deviceScale: 1.0,
              cameraPosition: [0, 0.016, 0.115],
              cameraTarget: [0, -0.014, 0],
              cameraFovDeg: 64,
            },
            {
              timeSec: 3.30,
              easing: "ease_out_cubic",
              devicePosition: [0, -0.044, 0],
              deviceRotationDeg: [-1.5, 0, 0],
              deviceScale: 1.0,
              cameraPosition: [0, 0.0, 0.285],
              cameraTarget: [0, -0.008, 0],
              cameraFovDeg: 36,
            },
            {
              timeSec: 6.36,
              easing: "linear",
              devicePosition: [0, -0.044, 0],
              deviceRotationDeg: [-1.5, 0, 0],
              deviceScale: 1.0,
              cameraPosition: [0, 0.0, 0.285],
              cameraTarget: [0, -0.008, 0],
              cameraFovDeg: 36,
            },
          ],
        },
        screenScrimRgb: [0, 0, 0],
        screenScrimKeyframes: [
          { timeSec: 0.0, value: 0.0, easing: "linear" },
          { timeSec: 3.32, value: 0.0, easing: "linear" },
          { timeSec: 3.72, value: 0.58, easing: "ease_out_cubic" },
        ],
      },
      // ACT 6: 25.28-28.28s pure graphic (studio white->gray) + 0.32s zero-halo circle_iris_out (28.28-28.60s)
      {
        id: "act6",
        kind: "graphic",
        durationSec: 3.32,
        background: studioBg,
      },
      // ACT 7: 28.28-30.00s solid brand pink + stacked wordmark natively revealed inside circle_iris_out
      {
        id: "act7",
        kind: "graphic",
        durationSec: 1.72,
        background: { type: "solid", rgb: BRAND_PINK },
        transitionIn: {
          type: "circle_iris_out",
          durationSec: 0.32,
          centerX: 0.504,
          centerY: 0.498,
          ringWidthPx: 0,
        },
      },
    ],
    overlays: [
      // --- Act 1 (clipped cleanly to Act 1 before shape_portal) ---
      {
        id: "act1-line1",
        kind: "headline",
        shotId: "act1",
        clipToShotTransition: true,
        startSec: 0.0,
        endSec: 1.76,
        anchor: { xRatio: 0.492, yRatio: 0.368 },
        anchorOriginX: "center",
        anchorOriginY: "center",
        align: "center",
        ...displayFont,
        text: "MoMo\nan toàn",
        colorRgb: BRAND_PINK,
        fontSizePx: 147,
        fontWeight: 800,
        lineHeight: 1.09,
        enterAnimation: "fade_up",
        enterDurationSec: 0.24,
        exitAnimation: "scale_implode",
        exitDurationSec: 0.28,
      },
      {
        id: "act1-line2",
        kind: "headline",
        shotId: "act1",
        clipToShotTransition: true,
        startSec: 1.08,
        endSec: 1.76,
        anchor: { xRatio: 0.492, yRatio: 0.533 },
        anchorOriginX: "center",
        anchorOriginY: "center",
        align: "center",
        ...displayFont,
        text: "để bạn\nan tâm",
        colorRgb: INK_DARK,
        fontSizePx: 147,
        fontWeight: 800,
        lineHeight: 1.09,
        enterAnimation: "fade_up",
        enterDurationSec: 0.12,
        exitAnimation: "scale_implode",
        exitDurationSec: 0.28,
      },
      // --- Act 3 ---
      {
        id: "act3-headline",
        kind: "headline",
        shotId: "act3",
        anchor: { xRatio: 0.056, yRatio: 0.158 },
        anchorOriginX: "left",
        anchorOriginY: "top",
        align: "left",
        maxWidthRatio: 0.90,
        ...headlineFont,
        text: "*Làm chủ* dữ liệu\nvà quyền riêng tư của mình",
        colorRgb: INK_DARK,
        accentRgb: BRAND_PINK,
        fontSizePx: 67,
        fontWeight: 700,
        lineHeight: 1.19,
        letterSpacingEm: -0.015,
        enterAnimation: "line_stagger",
        enterDurationSec: 0.44,
        exitAnimation: "none",
      },
      {
        id: "act3-popout",
        kind: "ui_popout",
        startSec: 11.80,
        endSec: 15.32,
        enterDurationSec: 0.36,
        exitDurationSec: 0.0,
        zIndex: 10,
        uiPopout: {
          sourceUvRect: ACT3_POPOUT_UV,
          mode: "perspective_match",
          popScale: 1.16,
          radiusPx: 22,
          borderRgb: [255, 255, 255],
          borderWidthPx: 3,
          borderOpacity: 0.96,
          glowRgb: [255, 255, 255],
          glowOpacity: 0.82,
          glowBlurPx: 44,
          elevationShadow: true,
        },
      },
      {
        id: "act3-padlock",
        kind: "motion_asset",
        startSec: 12.20,
        endSec: 15.32,
        screenUv: [
          ACT3_POPOUT_UV[0] + ACT3_POPOUT_UV[2] * 0.5,
          ACT3_POPOUT_UV[1] + ACT3_POPOUT_UV[3] * 0.5,
        ],
        enterDurationSec: 0.0,
        exitDurationSec: 0.0,
        zIndex: 20,
        motionAsset: {
          kind: "padlock",
          sizePx: 256,
          rotationDeg: -4.5,
          bodyColorRgb: [255, 255, 255],
          shackleColorRgb: [255, 255, 255],
          accentRgb: [255, 255, 255],
          bodyOpacity: 0,
          showKeyhole: false,
          shackleMotion: "slide_down",
          shackleWidthRatio: 0.62,
          glassWashOpacity: 0.22,
          openLiftRatio: 0.22,
          triggerProgress: 0.36,
          emitShockwave: true,
          shockwaveColorRgb: [255, 255, 255],
          shockwaveRadiusPx: 255,
          glowRgb: [255, 255, 255],
          glowOpacity: 0.72,
          glowBlurPx: 24,
        },
      },
      // --- Act 4 ---
      {
        id: "act4-headline",
        kind: "headline",
        shotId: "act4",
        anchor: { xRatio: 0.056, yRatio: 0.155 },
        anchorOriginX: "left",
        anchorOriginY: "top",
        align: "left",
        maxWidthRatio: 0.90,
        ...headlineFont,
        text: "*Dễ dàng rà lại và điều chỉnh*\ncác quyền với thông tin\ncá nhân của mình",
        colorRgb: INK_DARK,
        accentRgb: BRAND_PINK,
        fontSizePx: 67,
        fontWeight: 700,
        lineHeight: 1.19,
        letterSpacingEm: -0.015,
        enterAnimation: "line_stagger",
        enterDurationSec: 0.48,
        exitAnimation: "none",
      },
      {
        id: "act4-popout",
        kind: "ui_popout",
        startSec: 16.12,
        endSec: 18.92,
        enterDurationSec: 0.36,
        exitDurationSec: 0.0,
        zIndex: 10,
        uiPopout: {
          sourceUvRect: ACT4_ROW6_UV,
          mode: "flatten_overflow",
          widthRatio: 0.876,
          radiusPx: 22,
          borderRgb: [242, 244, 248],
          borderWidthPx: 2,
          borderOpacity: 0.95,
          glowRgb: [255, 255, 255],
          glowOpacity: 0.55,
          glowBlurPx: 28,
          elevationShadow: true,
        },
      },
      {
        id: "act4-tap",
        kind: "tap_ripple",
        startSec: 18.32,
        endSec: 18.90,
        screenUv: [0.5, ACT4_ROW6_UV[1] + ACT4_ROW6_UV[3] * 0.5],
        zIndex: 20,
        tapRipple: {
          radiusPx: 240,
          colorRgb: [255, 255, 255],
          ringCount: 2,
          lineWidthPx: 14,
          opacity: 0.88,
        },
      },
      // --- Act 5 ---
      {
        id: "act5-headline-a",
        kind: "headline",
        startSec: 18.92,
        endSec: 22.04,
        anchor: { xRatio: 0.056, yRatio: 0.158 },
        anchorOriginX: "left",
        anchorOriginY: "top",
        align: "left",
        maxWidthRatio: 0.90,
        ...headlineFont,
        text: "Tất cả gói gọn trong *7 quyền*\n*dữ liệu cá nhân*",
        colorRgb: INK_DARK,
        accentRgb: BRAND_PINK,
        fontSizePx: 67,
        fontWeight: 700,
        lineHeight: 1.19,
        letterSpacingEm: -0.015,
        enterAnimation: "line_stagger",
        enterDurationSec: 0.42,
        exitAnimation: "fade_up",
        exitDurationSec: 0.18,
      },
      {
        id: "act5-headline-b",
        kind: "headline",
        startSec: 22.08,
        endSec: 25.28,
        anchor: { xRatio: 0.056, yRatio: 0.158 },
        anchorOriginX: "left",
        anchorOriginY: "top",
        align: "left",
        maxWidthRatio: 0.90,
        ...headlineFont,
        text: "từ *rút lại sự đồng ý,*\nđến *yêu cầu bảo vệ*",
        colorRgb: INK_DARK,
        accentRgb: BRAND_PINK,
        fontSizePx: 67,
        fontWeight: 700,
        lineHeight: 1.19,
        letterSpacingEm: -0.015,
        enterAnimation: "line_stagger",
        enterDurationSec: 0.80,
        exitAnimation: "none",
      },
      {
        id: "act5-popout-1",
        kind: "ui_popout",
        startSec: 22.28,
        endSec: 25.28,
        enterDurationSec: 0.28,
        exitDurationSec: 0.0,
        zIndex: 10,
        uiPopout: {
          sourceUvRect: ACT5_ROW1_UV,
          mode: "flatten_overflow",
          widthRatio: 0.836,
          radiusPx: 20,
          borderRgb: [242, 244, 248],
          borderWidthPx: 2,
          borderOpacity: 0.95,
          glowRgb: [255, 255, 255],
          glowOpacity: 0.50,
          glowBlurPx: 24,
          elevationShadow: true,
        },
      },
      {
        id: "act5-popout-7",
        kind: "ui_popout",
        startSec: 23.82,
        endSec: 25.28,
        enterDurationSec: 0.28,
        exitDurationSec: 0.0,
        zIndex: 11,
        uiPopout: {
          sourceUvRect: ACT5_ROW7_UV,
          mode: "flatten_overflow",
          widthRatio: 0.836,
          liftYPx: -44,
          radiusPx: 20,
          borderRgb: [242, 244, 248],
          borderWidthPx: 2,
          borderOpacity: 0.95,
          glowRgb: [255, 255, 255],
          glowOpacity: 0.50,
          glowBlurPx: 24,
          elevationShadow: true,
        },
      },
      // --- Act 6 (clipped to Act 6, cleared cleanly right before circle_iris_out at 28.28s) ---
      {
        id: "act6-tagline",
        kind: "headline",
        shotId: "act6",
        clipToShotTransition: true,
        startSec: 25.28,
        endSec: 28.28,
        anchor: { xRatio: 0.122, yRatio: 0.462 },
        anchorOriginX: "left",
        anchorOriginY: "top",
        align: "left",
        maxWidthRatio: 0.84,
        ...headlineFont,
        text: "MoMo *an toàn dữ liệu,* để\nbạn *an tâm giao dịch.*",
        colorRgb: INK_DARK,
        accentRgb: BRAND_PINK,
        fontSizePx: 67,
        fontWeight: 700,
        lineHeight: 1.24,
        letterSpacingEm: -0.015,
        enterAnimation: "word_stagger",
        wordRevealDurationSec: 0.18,
        exitAnimation: "none",
        wordTimingsSec: [0.12, 0.28, 0.44, 0.60, 0.76, 1.64, 1.80, 1.96, 2.08, 2.20, 2.36],
      },
      // --- Act 7 (pre-baked into Act 7 so circle_iris_out natively masks & reveals white wordmark!) ---
      {
        id: "act7-logo",
        kind: "logo",
        shotId: "act7",
        clipToShotTransition: true,
        startSec: 28.28,
        endSec: 30.00,
        anchor: { xRatio: 0.5, yRatio: 0.486 },
        anchorOriginX: "center",
        anchorOriginY: "center",
        imagePath: logoPng,
        maxWidthRatio: 0.25,
        maxHeightPx: 196,
        enterAnimation: "none",
        enterDurationSec: 0.0,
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
