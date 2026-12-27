/**
 * Flagship Green SM 6-Act Commercial Scene Builder (`1080x1920 @ 30fps`, exact `30.00s` = `900` frames).
 *
 * Strictly zero MoMo primitives:
 * - Zero `shape_portal` transitions
 * - Zero `padlock` motion assets
 * - Zero MoMo pink/gray backdrops or static 3/4 + white-glow `ui_popout` cards
 *
 * All UV coordinates are measured directly from `probe --image --uv-grid` overlays on `ui-recording.mp4`
 * (`720x1556`):
 * - Top-left iOS red recording pill (`x=[48..153], y=[18..61]` -> `uv=[0.0667, 0.0116, 0.1472, 0.0283]`):
 *   erased cleanly via `screenPatchRects: [{ u: 0.058, v: 0.009, w: 0.168, h: 0.034, mode: "edge_sample", featherPx: 2 }]`.
 * - Act 2 `Tuỳ chọn` control: `[0.855, 0.872]`
 * - Act 3 Green SM Care modal & `500.000.000đ` card `focusRect`: `[0.08, 0.53, 0.84, 0.40]`
 * - Act 4 Checkbox centers across `act4-modes-stitched.mp4`:
 *   1. `Chuyến xe im lặng` (`16.65–18.80s`): `[0.897, 0.547]`
 *   2. `Chuyến xe an toàn` (`18.90–20.75s`): `[0.897, 0.562]`
 *   3. `Đi cùng trẻ em` (`20.85–23.45s`): `[0.897, 0.730]`
 * - Act 5 `Chuyến này giảm ~6,59kg CO₂` marquee turquoise highlight (`giảm ~6,59kg`):
 *   `sourceUvRect: [0.695, 0.456, 0.250, 0.040]` (center `[0.820, 0.476]`)
 */

import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { DEFAULT_DEVICE_ID, normalizeScene, validateSceneAny } from "../../dist/index.js";

export const GREENSM_TURQUOISE_RGB = [39, 196, 203];
export const GREENSM_YELLOW_RGB = [255, 196, 0];
export const GREENSM_RIBBON_GOLD_RGB = [255, 212, 38];
export const GREENSM_DARK_INK_RGB = [6, 28, 38];
export const GREENSM_DEEP_NAVY_RGB = [4, 24, 34];

/**
 * Exact measured status-bar patch rect erasing the top-left red iOS screen-recording pill
 * (`x=[48..153], y=[18..61]` in `720x1556`) by sampling clean surrounding status-bar pixels.
 */
export const IOS_RECORDING_PILL_PATCH = {
  u: 0.058,
  v: 0.009,
  w: 0.168,
  h: 0.034,
  mode: "edge_sample",
  featherPx: 2,
};

/**
 * Builds and validates the exact 900-frame (`30.00s @ 30fps`) Green SM commercial scene config.
 */
export function buildGreenSmPromoScene({
  diffusionHookPath,
  act2OptionsPath,
  act3CarePath,
  act4ModesStitchedPath,
  act5GreenCo2Path,
  logoHdPath,
  voiceoverPath,
  bgmPath,
  displayFont,
  bodyFont,
  deviceId = DEFAULT_DEVICE_ID,
}) {
  assert.ok(diffusionHookPath, "diffusionHookPath is required");
  assert.ok(act2OptionsPath, "act2OptionsPath is required");
  assert.ok(act3CarePath, "act3CarePath is required");
  assert.ok(act4ModesStitchedPath, "act4ModesStitchedPath is required");
  assert.ok(act5GreenCo2Path, "act5GreenCo2Path is required");
  assert.ok(logoHdPath, "logoHdPath is required");
  assert.ok(voiceoverPath, "voiceoverPath is required");
  assert.ok(bgmPath, "bgmPath is required");

  const displayFontProps = displayFont
    ? { fontFamily: displayFont.family, fontPath: displayFont.path }
    : {};
  const bodyFontProps = bodyFont
    ? { fontFamily: bodyFont.family, fontPath: bodyFont.path }
    : displayFontProps;

  const scene = {
    schemaVersion: "2.0",
    deviceId,
    materialMode: "realistic",
    resolution: { width: 1080, height: 1920 },
    fps: 30,
    safeZone: "none",
    typographyPreset: "bold_campaign",
    lighting: { preset: "studio_bright" },
    shadow: { mode: "floating", opacity: 0.44 },
    background: {
      type: "radial_gradient",
      innerRgb: [244, 253, 253],
      outerRgb: [210, 240, 243],
      centerX: 0.5,
      centerY: 0.58,
      radius: 0.88,
    },
    edgeScrims: [
      {
        position: "top",
        colorRgb: [6, 34, 44],
        opacity: 0.14,
        heightRatio: 0.22,
      },
    ],
    shots: [
      // Act 1 (0.00s - 6.30s = 189f): Veo 3.1 turquoise VinFast taxi lifestyle hook
      {
        id: "act1_hook",
        kind: "footage",
        durationSec: 6.3,
        footage: {
          path: diffusionHookPath,
          startSec: 0,
          fit: "cover",
          keepAudio: false,
          holdEndFrame: true,
          dim: 0.1,
          vignette: 0.22,
        },
      },

      // Act 2 (out 6.00s - 11.90s, 5.90s = 177f, 0.30s [9f] whip_pan left): Map + Tuỳ chọn tap
      {
        id: "act2_options",
        kind: "device",
        durationSec: 5.9,
        viewport: { centerX: 0.5, centerY: 0.59, heightRatio: 0.61 },
        lighting: { preset: "studio_bright" },
        shadow: { mode: "floating", opacity: 0.42 },
        background: {
          type: "radial_gradient",
          innerRgb: [244, 253, 253],
          outerRgb: [210, 240, 243],
          centerX: 0.5,
          centerY: 0.59,
          radius: 0.88,
        },
        backgroundOrbs: [
          {
            colorRgb: GREENSM_TURQUOISE_RGB,
            opacity: 0.15,
            centerX: 0.15,
            centerY: 0.18,
            radius: 0.42,
            driftX: 0.016,
            driftY: 0.012,
          },
          {
            colorRgb: GREENSM_YELLOW_RGB,
            opacity: 0.11,
            centerX: 0.86,
            centerY: 0.82,
            radius: 0.4,
            driftX: -0.014,
            driftY: 0.012,
          },
        ],
        motion: {
          preset: "whip_orbit_reveal",
          floatAmplitude: 0.0015,
          cameraFovDeg: 27,
        },
        screenSegment: {
          path: act2OptionsPath,
          startSec: 0,
          keepAudio: false,
          holdEndFrame: true,
        },
        screenPatchRects: [IOS_RECORDING_PILL_PATCH],
        transitionIn: {
          type: "whip_pan",
          durationSec: 0.3,
          direction: "left",
        },
      },

      // Act 3 (out 11.60s - 16.70s, 5.10s = 153f, 0.30s [9f] light_sweep): Green SM Care 500 triệu modal
      {
        id: "act3_care",
        kind: "device",
        durationSec: 5.1,
        viewport: { centerX: 0.5, centerY: 0.64, heightRatio: 0.68 },
        focusRect: [0.1, 0.54, 0.8, 0.38],
        lighting: { preset: "dramatic_rim" },
        shadow: { mode: "floating", opacity: 0.56 },
        background: {
          type: "radial_gradient",
          innerRgb: [16, 62, 78],
          outerRgb: [4, 24, 34],
          centerX: 0.5,
          centerY: 0.62,
          radius: 0.88,
        },
        backgroundOrbs: [
          {
            colorRgb: GREENSM_TURQUOISE_RGB,
            opacity: 0.15,
            centerX: 0.5,
            centerY: 0.64,
            radius: 0.5,
            driftX: 0.01,
            driftY: 0.008,
          },
          {
            colorRgb: GREENSM_YELLOW_RGB,
            opacity: 0.08,
            centerX: 0.82,
            centerY: 0.18,
            radius: 0.38,
            driftX: -0.01,
            driftY: 0.008,
          },
        ],
        motion: {
          preset: "dolly_hotspot_zoom",
          floatAmplitude: 0.0012,
          cameraDistance: 0.43,
          cameraFovDeg: 34,
        },
        screenSegment: {
          path: act3CarePath,
          startSec: 0,
          keepAudio: false,
          holdEndFrame: true,
        },
        screenPatchRects: [IOS_RECORDING_PILL_PATCH],
        transitionIn: {
          type: "light_sweep",
          durationSec: 0.3,
          angleDeg: 18,
          lightColorRgb: [192, 248, 252],
          accentRgb: [255, 255, 255],
          intensity: 0.9,
        },
      },

      // Act 4 (out 16.40s - 23.70s, 7.30s = 219f, 0.30s [9f] split_curtain_h): 3 Personalized Ride Modes
      // Clean text-free device shot (NO top headline) so flat_lay_glide + 3 timed callout_pointer cards shine
      {
        id: "act4_modes",
        kind: "device",
        durationSec: 7.3,
        viewport: { centerX: 0.46, centerY: 0.59, heightRatio: 0.61 },
        lighting: { preset: "soft_editorial" },
        shadow: { mode: "floating", opacity: 0.38 },
        background: {
          type: "linear_gradient",
          topRgb: [240, 250, 252],
          bottomRgb: [216, 238, 242],
        },
        backgroundOrbs: [
          {
            colorRgb: GREENSM_TURQUOISE_RGB,
            opacity: 0.12,
            centerX: 0.84,
            centerY: 0.18,
            radius: 0.44,
            driftX: -0.012,
            driftY: 0.01,
          },
        ],
        motion: {
          preset: "flat_lay_glide",
          floatAmplitude: 0.0012,
          cameraDistance: 0.4,
          cameraFovDeg: 34,
        },
        screenSegment: {
          path: act4ModesStitchedPath,
          startSec: 0,
          keepAudio: false,
          holdEndFrame: true,
        },
        screenPatchRects: [IOS_RECORDING_PILL_PATCH],
        transitionIn: {
          type: "split_curtain_h",
          durationSec: 0.3,
          seamWidthPx: 6,
          seamRgb: GREENSM_TURQUOISE_RGB,
        },
      },

      // Act 5 (out 23.40s - 27.70s, 4.30s = 129f, 0.30s [9f] parallax_push up): Pure Electric & ~6,59kg CO2 Magnifier
      {
        id: "act5_green_co2",
        kind: "device",
        durationSec: 4.3,
        viewport: { centerX: 0.5, centerY: 0.6, heightRatio: 0.6 },
        lighting: { preset: "studio_bright" },
        shadow: { mode: "floating", opacity: 0.42 },
        background: {
          type: "radial_gradient",
          innerRgb: [242, 253, 250],
          outerRgb: [204, 238, 232],
          centerX: 0.5,
          centerY: 0.58,
          radius: 0.88,
        },
        backgroundOrbs: [
          {
            colorRgb: [16, 185, 148],
            opacity: 0.14,
            centerX: 0.82,
            centerY: 0.24,
            radius: 0.42,
            driftX: -0.012,
            driftY: 0.01,
          },
          {
            colorRgb: GREENSM_TURQUOISE_RGB,
            opacity: 0.12,
            centerX: 0.18,
            centerY: 0.84,
            radius: 0.42,
            driftX: 0.012,
            driftY: -0.01,
          },
        ],
        motion: {
          preset: "hero_three_quarter",
          yawStartDeg: -16,
          yawEndDeg: -8,
          pitchDeg: 4,
          floatAmplitude: 0.002,
          cameraDistance: 0.4,
          cameraFovDeg: 34,
        },
        screenSegment: {
          path: act5GreenCo2Path,
          startSec: 0,
          keepAudio: false,
          holdEndFrame: true,
        },
        screenPatchRects: [IOS_RECORDING_PILL_PATCH],
        transitionIn: {
          type: "parallax_push",
          durationSec: 0.3,
          direction: "up",
        },
      },

      // Act 6 (out 27.30s - 30.00s, 2.70s = 81f, 0.40s [12f] diagonal_wipe): Brand Endcard
      {
        id: "act6_endcard",
        kind: "graphic",
        durationSec: 2.7,
        background: {
          type: "radial_gradient",
          innerRgb: [12, 52, 68],
          outerRgb: [3, 24, 34],
          centerX: 0.5,
          centerY: 0.46,
          radius: 0.9,
        },
        backgroundOrbs: [
          {
            colorRgb: GREENSM_TURQUOISE_RGB,
            opacity: 0.16,
            centerX: 0.22,
            centerY: 0.28,
            radius: 0.46,
            driftX: 0.012,
            driftY: 0.01,
          },
          {
            colorRgb: GREENSM_YELLOW_RGB,
            opacity: 0.11,
            centerX: 0.8,
            centerY: 0.72,
            radius: 0.44,
            driftX: -0.012,
            driftY: 0.01,
          },
        ],
        transitionIn: {
          type: "diagonal_wipe",
          durationSec: 0.4,
          angleDeg: 24,
          bandWidthPx: 54,
          colorRgb: GREENSM_TURQUOISE_RGB,
          accentRgb: GREENSM_YELLOW_RGB,
        },
      },
    ],
    overlays: [
      // --- ACT 1: Split-curtain hero hook headline clipped into whip_pan ---
      {
        id: "ov_act1_headline",
        kind: "headline",
        shotId: "act1_hook",
        slot: "top_safe",
        startSec: 0.25,
        endSec: 5.85,
        clipToShotTransition: true,
        text: "Mỗi chuyến đi\n*một nhịp riêng*",
        ...displayFontProps,
        fontSizePx: 68,
        fontWeight: 800,
        lineHeight: 1.28,
        colorRgb: [250, 254, 255],
        accentRgb: GREENSM_RIBBON_GOLD_RGB,
        textShadow: true,
        backdrop: {
          colorRgb: [4, 26, 36],
          opacity: 0.62,
          radiusPx: 28,
          paddingPx: 28,
        },
        enterAnimation: "split_curtain",
        exitAnimation: "fade_up",
        enterDurationSec: 0.55,
        exitDurationSec: 0.28,
        splitCurtain: {
          direction: "center_h",
          lineStaggerSec: 0.1,
          slideDistancePx: 36,
        },
      },

      // --- ACT 2: Highlight-sweep headline + cyan beacon & tap ripple on "Tuỳ chọn" ---
      {
        id: "ov_act2_headline",
        kind: "headline",
        shotId: "act2_options",
        slot: "top_safe",
        startSec: 6.22,
        endSec: 11.55,
        clipToShotTransition: true,
        text: "Chạm *Tùy chọn*\nchiều đúng ý bạn",
        ...displayFontProps,
        fontSizePx: 64,
        fontWeight: 800,
        lineHeight: 1.28,
        colorRgb: GREENSM_DARK_INK_RGB,
        accentRgb: GREENSM_RIBBON_GOLD_RGB,
        enterAnimation: "highlight_sweep",
        exitAnimation: "fade_up",
        enterDurationSec: 0.55,
        exitDurationSec: 0.25,
        highlightSweep: {
          highlightRgb: GREENSM_RIBBON_GOLD_RGB,
          highlightTextRgb: GREENSM_DARK_INK_RGB,
          direction: "left_to_right",
          padXPx: 14,
          padYPx: 6,
          radiusPx: 12,
        },
      },
      {
        id: "ov_act2_options_beacon",
        kind: "pulse_beacon",
        shotId: "act2_options",
        startSec: 6.45,
        endSec: 8.45,
        screenUv: [0.842, 0.872],
        colorRgb: GREENSM_TURQUOISE_RGB,
        pulseBeacon: {
          coreRadiusPx: 10,
          maxRadiusPx: 68,
          ringCount: 3,
          colorRgb: GREENSM_TURQUOISE_RGB,
          coreColorRgb: [255, 255, 255],
          softGlow: true,
          glowBlurPx: 18,
          opacity: 0.96,
        },
      },
      {
        id: "ov_act2_options_tap",
        kind: "tap_ripple",
        shotId: "act2_options",
        startSec: 7.85,
        endSec: 8.55,
        screenUv: [0.842, 0.872],
        colorRgb: GREENSM_TURQUOISE_RGB,
        tapRipple: {
          radiusPx: 76,
          colorRgb: GREENSM_TURQUOISE_RGB,
          ringCount: 3,
          lineWidthPx: 3.5,
          opacity: 0.95,
        },
      },

      // --- ACT 3: Odometer counter 500 triệu above Green SM Care modal ---
      {
        id: "ov_act3_odometer",
        kind: "counter",
        shotId: "act3_care",
        slot: "top_safe",
        startSec: 11.82,
        endSec: 16.35,
        ...displayFontProps,
        fontSizePx: 104,
        fontWeight: 800,
        colorRgb: GREENSM_RIBBON_GOLD_RGB,
        accentRgb: GREENSM_TURQUOISE_RGB,
        textShadow: true,
        allowScreenOverlap: true,
        backdrop: {
          colorRgb: [5, 28, 39],
          opacity: 0.92,
          radiusPx: 28,
          paddingPx: 24,
        },
        enterAnimation: "fade_up",
        exitAnimation: "fade_up",
        enterDurationSec: 0.38,
        exitDurationSec: 0.25,
        counter: {
          from: 0,
          to: 500,
          decimals: 0,
          suffix: " triệu",
          caption: "Bảo vệ Green SM Care · 2.000đ/chuyến",
          locale: "vi-VN",
          countDurationSec: 1.15,
          staggerSec: 0.12,
          captionSizePx: 31,
          style: "odometer_roll",
          odometer: {
            rollCycles: 1,
          },
        },
      },

      // --- ACT 4: 3 Timed Callout Pointers + Pulse Beacons synced to VO & real checkbox ticks ---
      // Beat 1 (16.65s - 18.80s): Chuyến xe im lặng
      {
        id: "ov_act4_beacon_silent",
        kind: "pulse_beacon",
        shotId: "act4_modes",
        startSec: 16.65,
        endSec: 18.8,
        screenUv: [0.897, 0.547],
        colorRgb: GREENSM_TURQUOISE_RGB,
        pulseBeacon: {
          coreRadiusPx: 9,
          maxRadiusPx: 58,
          ringCount: 3,
          colorRgb: GREENSM_TURQUOISE_RGB,
          coreColorRgb: [255, 255, 255],
          softGlow: true,
          glowBlurPx: 16,
          opacity: 0.95,
        },
      },
      {
        id: "ov_act4_pointer_silent",
        kind: "callout_pointer",
        shotId: "act4_modes",
        startSec: 16.65,
        endSec: 18.8,
        ...bodyFontProps,
        fontWeight: 700,
        lineHeight: 1.28,
        colorRgb: GREENSM_DARK_INK_RGB,
        accentRgb: GREENSM_TURQUOISE_RGB,
        enterDurationSec: 0.36,
        exitDurationSec: 0.22,
        calloutPointer: {
          title: "Chuyến xe im lặng",
          subtitle: "Yên tĩnh nghỉ ngơi trọn hành trình",
          targetUv: [0.897, 0.547],
          cardAnchor: { xRatio: 0.5, yRatio: 0.125 },
          lineStyle: "elbow",
          maxCardWidthPx: 460,
          titleFontSizePx: 34,
          subtitleFontSizePx: 23,
          cardFillRgb: [255, 255, 255],
          cardOpacity: 0.98,
          cardRadiusPx: 20,
          cardPadXPx: 24,
          cardPadYPx: 18,
          accentRgb: GREENSM_TURQUOISE_RGB,
          accentStripeSide: "left",
          accentStripeWidthPx: 6,
          titleColorRgb: GREENSM_DARK_INK_RGB,
          subtitleColorRgb: [42, 74, 86],
          lineColorRgb: [14, 134, 144],
          lineWidthPx: 3,
          anchorColorRgb: GREENSM_TURQUOISE_RGB,
          anchorRadiusPx: 8,
          elevationShadow: true,
        },
      },

      // Beat 2 (18.90s - 20.75s): Chuyến xe an toàn
      {
        id: "ov_act4_beacon_safe",
        kind: "pulse_beacon",
        shotId: "act4_modes",
        startSec: 18.9,
        endSec: 20.75,
        screenUv: [0.897, 0.568],
        colorRgb: GREENSM_TURQUOISE_RGB,
        pulseBeacon: {
          coreRadiusPx: 9,
          maxRadiusPx: 58,
          ringCount: 3,
          colorRgb: GREENSM_TURQUOISE_RGB,
          coreColorRgb: [255, 255, 255],
          softGlow: true,
          glowBlurPx: 16,
          opacity: 0.95,
        },
      },
      {
        id: "ov_act4_pointer_safe",
        kind: "callout_pointer",
        shotId: "act4_modes",
        startSec: 18.9,
        endSec: 20.75,
        ...bodyFontProps,
        fontWeight: 700,
        lineHeight: 1.28,
        colorRgb: GREENSM_DARK_INK_RGB,
        accentRgb: GREENSM_YELLOW_RGB,
        enterDurationSec: 0.36,
        exitDurationSec: 0.22,
        calloutPointer: {
          title: "Chuyến xe an toàn",
          subtitle: "Vững tâm về nhà sau buổi tiệc",
          targetUv: [0.897, 0.568],
          cardAnchor: { xRatio: 0.48, yRatio: 0.125 },
          lineStyle: "elbow",
          maxCardWidthPx: 460,
          titleFontSizePx: 34,
          subtitleFontSizePx: 23,
          cardFillRgb: [255, 255, 255],
          cardOpacity: 0.98,
          cardRadiusPx: 20,
          cardPadXPx: 24,
          cardPadYPx: 18,
          accentRgb: GREENSM_YELLOW_RGB,
          accentStripeSide: "left",
          accentStripeWidthPx: 6,
          titleColorRgb: GREENSM_DARK_INK_RGB,
          subtitleColorRgb: [42, 74, 86],
          lineColorRgb: [14, 134, 144],
          lineWidthPx: 3,
          anchorColorRgb: GREENSM_TURQUOISE_RGB,
          anchorRadiusPx: 8,
          elevationShadow: true,
        },
      },

      // Beat 3 (20.85s - 23.45s): Đi cùng trẻ em
      {
        id: "ov_act4_beacon_kids",
        kind: "pulse_beacon",
        shotId: "act4_modes",
        startSec: 20.85,
        endSec: 23.45,
        screenUv: [0.897, 0.73],
        colorRgb: GREENSM_TURQUOISE_RGB,
        pulseBeacon: {
          coreRadiusPx: 9,
          maxRadiusPx: 58,
          ringCount: 3,
          colorRgb: GREENSM_TURQUOISE_RGB,
          coreColorRgb: [255, 255, 255],
          softGlow: true,
          glowBlurPx: 16,
          opacity: 0.95,
        },
      },
      {
        id: "ov_act4_pointer_kids",
        kind: "callout_pointer",
        shotId: "act4_modes",
        startSec: 20.85,
        endSec: 23.45,
        ...bodyFontProps,
        fontWeight: 700,
        lineHeight: 1.28,
        colorRgb: GREENSM_DARK_INK_RGB,
        accentRgb: GREENSM_TURQUOISE_RGB,
        enterDurationSec: 0.36,
        exitDurationSec: 0.22,
        calloutPointer: {
          title: "Đi cùng trẻ em",
          subtitle: "Chăm sóc chu đáo, hỗ trợ tận nơi",
          targetUv: [0.897, 0.73],
          cardAnchor: { xRatio: 0.46, yRatio: 0.885 },
          lineStyle: "elbow",
          maxCardWidthPx: 470,
          titleFontSizePx: 34,
          subtitleFontSizePx: 23,
          cardFillRgb: [255, 255, 255],
          cardOpacity: 0.98,
          cardRadiusPx: 20,
          cardPadXPx: 24,
          cardPadYPx: 18,
          accentRgb: GREENSM_TURQUOISE_RGB,
          accentStripeSide: "left",
          accentStripeWidthPx: 6,
          titleColorRgb: GREENSM_DARK_INK_RGB,
          subtitleColorRgb: [42, 74, 86],
          lineColorRgb: [14, 134, 144],
          lineWidthPx: 3,
          anchorColorRgb: GREENSM_TURQUOISE_RGB,
          anchorRadiusPx: 8,
          elevationShadow: true,
        },
      },

      // --- ACT 5: Optical Lens Magnifier on "~6,59kg CO2" + Highlight Sweep Headline ---
      {
        id: "ov_act5_headline",
        kind: "headline",
        shotId: "act5_green_co2",
        slot: "top_safe",
        startSec: 23.62,
        endSec: 27.28,
        clipToShotTransition: true,
        text: "Thuần điện êm ái\n*phố thêm xanh*",
        ...displayFontProps,
        fontSizePx: 64,
        fontWeight: 800,
        lineHeight: 1.28,
        colorRgb: GREENSM_DARK_INK_RGB,
        accentRgb: GREENSM_TURQUOISE_RGB,
        enterAnimation: "highlight_sweep",
        exitAnimation: "fade_up",
        enterDurationSec: 0.52,
        exitDurationSec: 0.24,
        highlightSweep: {
          highlightRgb: GREENSM_TURQUOISE_RGB,
          highlightTextRgb: GREENSM_DEEP_NAVY_RGB,
          direction: "left_to_right",
          padXPx: 14,
          padYPx: 6,
          radiusPx: 12,
        },
      },
      {
        id: "ov_act5_co2_magnifier",
        kind: "lens_magnifier",
        shotId: "act5_green_co2",
        startSec: 23.95,
        endSec: 27.28,
        enterDurationSec: 0.42,
        exitDurationSec: 0.24,
        lensMagnifier: {
          sourceUvRect: [0.71, 0.456, 0.252, 0.04],
          anchor: { xRatio: 0.78, yRatio: 0.325 },
          radiusPx: 140,
          zoomFactor: 1.85,
          shape: "circle",
          rimColorRgb: [255, 255, 255],
          accentRgb: GREENSM_TURQUOISE_RGB,
          rimWidthPx: 5,
          dropShadow: true,
          showConnector: true,
          connectorColorRgb: GREENSM_TURQUOISE_RGB,
          connectorWidthPx: 3,
          connectorRingRadiusPx: 20,
        },
      },

      // --- ACT 6: HD Brand Logo + Char-Blur Tagline + Spring-Pop CTA Pill ---
      {
        id: "ov_act6_logo",
        kind: "logo",
        shotId: "act6_endcard",
        startSec: 27.45,
        endSec: 30.0,
        imagePath: logoHdPath,
        anchor: { xRatio: 0.5, yRatio: 0.39 },
        maxWidthRatio: 0.76,
        maxHeightPx: 236,
        enterAnimation: "blur_in",
        exitAnimation: "none",
        enterDurationSec: 0.45,
        exitDurationSec: 0,
      },
      {
        id: "ov_act6_tagline",
        kind: "subheadline",
        shotId: "act6_endcard",
        startSec: 27.54,
        endSec: 30.0,
        text: "Di chuyển thuần điện · Đúng ý bạn",
        ...bodyFontProps,
        anchor: { xRatio: 0.5, yRatio: 0.515 },
        maxWidthRatio: 0.86,
        fontSizePx: 38,
        fontWeight: 600,
        lineHeight: 1.32,
        colorRgb: [244, 252, 253],
        enterAnimation: "char_blur_in",
        exitAnimation: "none",
        enterDurationSec: 0.48,
        exitDurationSec: 0,
      },
      {
        id: "ov_act6_cta",
        kind: "cta_pill",
        shotId: "act6_endcard",
        startSec: 27.64,
        endSec: 30.0,
        text: "Đặt Green SM ngay",
        ...displayFontProps,
        anchor: { xRatio: 0.5, yRatio: 0.635 },
        fontSizePx: 42,
        fontWeight: 800,
        lineHeight: 1.2,
        paddingXPx: 62,
        paddingYPx: 28,
        buttonShape: "pill",
        colorRgb: GREENSM_DEEP_NAVY_RGB,
        accentRgb: GREENSM_YELLOW_RGB,
        elevationShadow: true,
        glow: {
          colorRgb: GREENSM_YELLOW_RGB,
          opacity: 0.28,
          radiusPx: 52,
        },
        enterAnimation: "spring_pop",
        exitAnimation: "none",
        enterDurationSec: 0.46,
        exitDurationSec: 0,
      },
    ],
    audio: {
      clipAudio: { enabled: false },
      voiceover: {
        path: voiceoverPath,
        startSec: 0,
        volumeDb: 0,
        fadeInSec: 0.04,
        fadeOutSec: 0.12,
      },
      bgm: {
        path: bgmPath,
        startSec: 0,
        volumeDb: -16,
        fadeInSec: 0.4,
        fadeOutSec: 1.2,
        loop: false,
      },
      ducking: {
        enabled: true,
        thresholdDb: -26,
        ratio: 6,
        attackMs: 25,
        releaseMs: 280,
      },
      sfx: [
        { preset: "whoosh_short", startSec: 6.0, volumeDb: -7 },
        { preset: "tap_soft", startSec: 7.88, volumeDb: -5 },
        { preset: "pop_elevate", startSec: 12.1, volumeDb: -6 },
        { preset: "tap_soft", startSec: 16.68, volumeDb: -5 },
        { preset: "tap_soft", startSec: 18.93, volumeDb: -5 },
        { preset: "tap_soft", startSec: 20.88, volumeDb: -5 },
        { preset: "pop_elevate", startSec: 24.02, volumeDb: -6 },
        { preset: "brand_chime", startSec: 27.55, volumeDb: -5 },
      ],
      normalizeLoudness: true,
    },
  };

  const validated = validateSceneAny(scene);
  const normalized = normalizeScene(validated);
  assert.equal(
    normalized.outputTotalFrames,
    900,
    `Expected exact 900 output frames, got ${normalized.outputTotalFrames}`,
  );
  assert.equal(
    normalized.outputDurationSec,
    30.0,
    `Expected exact 30.0s outputDurationSec, got ${normalized.outputDurationSec}`,
  );

  return { scene: validated, normalized };
}

export async function writeGreenSmSceneFile({ scene, outputPath }) {
  await mkdir(path.dirname(outputPath), { recursive: true });
  await writeFile(outputPath, JSON.stringify(scene, null, 2), "utf8");
  return outputPath;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const { prepareGreenSmAssets } = await import("./prepare-assets.mjs");
  const prepared = await prepareGreenSmAssets();
  const { scene, normalized } = buildGreenSmPromoScene({
    diffusionHookPath: prepared.rawAssets.diffusionHookPath,
    act2OptionsPath: prepared.segments.act2Options,
    act3CarePath: prepared.segments.act3Care,
    act4ModesStitchedPath: prepared.segments.act4ModesStitched,
    act5GreenCo2Path: prepared.segments.act5GreenCo2,
    logoHdPath: prepared.logoPath,
    voiceoverPath: prepared.rawAssets.voiceoverPath,
    bgmPath: prepared.rawAssets.bgmPath,
    displayFont: prepared.fonts.displayFont,
    bodyFont: prepared.fonts.bodyFont,
  });
  const outScenePath = path.join(prepared.tempDir, "scene.greensm.v1.json");
  await writeGreenSmSceneFile({ scene, outputPath: outScenePath });
  console.log(
    JSON.stringify(
      {
        ok: true,
        scenePath: outScenePath,
        outputTotalFrames: normalized.outputTotalFrames,
        outputDurationSec: normalized.outputDurationSec,
        shots: normalized.shots.map((s) => ({
          id: s.id,
          kind: s.kind,
          frameCount: s.frameCount,
          overlapFrames: s.transitionIn.overlapFrames,
          outputStartSec: Number((s.outputStartFrame / normalized.fps).toFixed(2)),
          outputEndSec: Number(((s.outputStartFrame + s.frameCount) / normalized.fps).toFixed(2)),
        })),
      },
      null,
      2,
    ),
  );
}
