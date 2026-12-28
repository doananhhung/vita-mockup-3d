#!/usr/bin/env node
/**
 * Verification suite for T4:
 * - Backward-compatible Schema v2.0 extensions (v1/v2 scenes unchanged + all v3 primitives)
 * - Invalid schema error diagnostics
 * - Step 1 cache key invariance vs Step 2 cache key invalidation
 * - Audio preset path resolution, footage audio mixing, and real FFmpeg filter graph execution
 * - Barrel re-exports from dist/index.js + live Wave 1 WASM/transition/popout integration
 */

import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import {
  anchorOriginXSchema,
  anchorOriginYSchema,
  buildAudioFilterGraph,
  buildFootageDecodeArgs,
  computeDeviceStep1CacheKey,
  computeRectHomography,
  computeShotStep1CacheKey,
  computeStep2CacheKey,
  CUSTOM_TRANSITION_TYPES,
  footageSchema,
  inspectAudioStream,
  invertMat3RowMajor,
  isCustomTransitionType,
  isSfxPresetId,
  listSfxPresets,
  measurePopoutBounds,
  motionAssetConfigSchema,
  motionAssetKindSchema,
  normalizeScene,
  openFootageDecodePipe,
  openRawVideoReadPipe,
  overlayAnimationSchema,
  overlayKindSchema,
  padlockShackleMotionSchema,
  projectPxToUv,
  projectUvToPx,
  renderCustomTransitionFrame,
  renderMotionAsset,
  renderShockwaveRing,
  renderTapRipple,
  renderUiPopout,
  resolveSfxPath,
  resolveSfxPresetPath,
  screenDimKeyframeSchema,
  screenRedactRectSchema,
  screenScrimKeyframeSchema,
  selectMotionAssetFrameIndex,
  SFX_PRESET_IDS,
  sfxPresetIdSchema,
  sfxTrackSchema,
  shockwaveConfigSchema,
  shotKindSchema,
  shotTransitionSchema,
  shotTransitionTypeSchema,
  tapRippleConfigSchema,
  transitionDirectionSchema,
  transitionIconStyleSchema,
  transitionPortalStyleSchema,
  transitionShapeSchema,
  uiPopoutConfigSchema,
  uiPopoutModeSchema,
  validateScene,
  validateSceneAny,
  validateSceneAudioInputs,
} from "../dist/index.js";

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, "..");
const OUT_DIR = path.join(__dirname, "out", "v3-schema-audio");
const require = createRequire(import.meta.url);

function testBarrelExports() {
  const exported = [
    SFX_PRESET_IDS,
    isSfxPresetId,
    listSfxPresets,
    resolveSfxPresetPath,
    CUSTOM_TRANSITION_TYPES,
    isCustomTransitionType,
    renderCustomTransitionFrame,
    computeRectHomography,
    invertMat3RowMajor,
    measurePopoutBounds,
    projectPxToUv,
    projectUvToPx,
    renderUiPopout,
    renderMotionAsset,
    renderShockwaveRing,
    renderTapRipple,
    selectMotionAssetFrameIndex,
    resolveSfxPath,
    footageSchema,
    screenDimKeyframeSchema,
    screenRedactRectSchema,
    screenScrimKeyframeSchema,
    anchorOriginXSchema,
    anchorOriginYSchema,
    padlockShackleMotionSchema,
    transitionPortalStyleSchema,
    buildFootageDecodeArgs,
    openFootageDecodePipe,
    openRawVideoReadPipe,
    shotKindSchema,
    shotTransitionSchema,
    shotTransitionTypeSchema,
    transitionShapeSchema,
    transitionDirectionSchema,
    transitionIconStyleSchema,
    overlayKindSchema,
    overlayAnimationSchema,
    uiPopoutConfigSchema,
    uiPopoutModeSchema,
    tapRippleConfigSchema,
    shockwaveConfigSchema,
    motionAssetConfigSchema,
    motionAssetKindSchema,
    sfxPresetIdSchema,
    sfxTrackSchema,
  ];
  for (const item of exported) {
    assert.ok(item !== undefined, "Every Wave 1 and T4 public export must be defined on dist/index.js");
  }
  assert.equal(listSfxPresets().length, 6);
  assert.equal(CUSTOM_TRANSITION_TYPES.length, 5);
}

function testLegacyV1AndV2BackwardCompatibility() {
  // 1. Minimal v1.0 scene
  const v1Minimal = validateScene({
    durationSec: 3.0,
    motion: {},
  });
  assert.equal(v1Minimal.schemaVersion, "1.0");
  const v1Norm = normalizeScene({
    schemaVersion: "1.0",
    durationSec: 2.0,
    fps: 30,
    motion: { archetype: "hero_reveal", yawStartDeg: -18, yawEndDeg: 18 },
    screenClip: { path: "clip.mp4", keepAudio: true },
  });
  assert.equal(v1Norm.schemaVersion, "1.0");
  assert.equal(v1Norm.shots.length, 1);
  assert.equal(v1Norm.shots[0].kind, "device");
  assert.equal(v1Norm.shots[0].footage, undefined);
  assert.deepEqual(v1Norm.shots[0].screenDimKeyframes, []);
  assert.deepEqual(v1Norm.shots[0].screenBlurKeyframes, []);
  assert.deepEqual(v1Norm.shots[0].screenRedactRects, []);
  assert.deepEqual(v1Norm.shots[0].screenScrimKeyframes, []);
  assert.deepEqual(v1Norm.shots[0].screenScrimRgb, [0, 0, 0]);
  assert.deepEqual(v1Norm.shots[0].devices[0].screenDimKeyframes, []);
  assert.deepEqual(v1Norm.shots[0].devices[0].screenBlurKeyframes, []);
  assert.deepEqual(v1Norm.shots[0].devices[0].screenRedactRects, []);
  assert.deepEqual(v1Norm.shots[0].devices[0].screenScrimKeyframes, []);
  assert.deepEqual(v1Norm.shots[0].devices[0].screenScrimRgb, [0, 0, 0]);

  // 2. Existing v2.0 multi-shot scene with graphic + device, xfade, v2 overlays, custom sfx path
  const v2Scene = {
    schemaVersion: "2.0",
    resolution: { width: 1080, height: 1920 },
    fps: 30,
    lighting: { preset: "studio_dark" },
    shots: [
      { id: "intro", kind: "graphic", durationSec: 1.5, background: { type: "solid", rgb: [12, 16, 24] } },
      {
        id: "hero",
        kind: "device",
        durationSec: 2.5,
        framing: "bottom_peek",
        transitionIn: { type: "crossfade", durationSec: 0.3 },
        motion: { preset: "rise_in" },
        screenSegment: { path: "demo.mp4", startSec: 0.5, endSec: 3.0, playbackRate: 1.0 },
      },
    ],
    overlays: [
      { id: "h1", kind: "headline", slot: "center", shotId: "intro", text: "Hello World", enterAnimation: "word_stagger" },
      { id: "c1", kind: "counter", slot: "top_safe", shotId: "hero", counter: { from: 0, to: 100, suffix: "%" } },
      { id: "logo1", kind: "logo", slot: "bottom_safe", shotId: "hero", imagePath: "logo.png" },
      {
        id: "d1",
        kind: "donut_chart",
        slot: "center",
        shotId: "intro",
        donut: { slices: [{ value: 60, colorRgb: [34, 197, 94] }, { value: 40, colorRgb: [56, 189, 248] }] },
      },
      { id: "cal1", kind: "callout", slot: "top_safe", shotId: "hero", text: "Verified" },
    ],
    audio: {
      bgm: { path: "bgm.mp3", volumeDb: -16 },
      sfx: [{ path: "legacy-click.wav", startSec: 1.2, volumeDb: -4, fadeInSec: 0.01, fadeOutSec: 0.03 }],
    },
  };
  const v2Parsed = validateSceneAny(v2Scene);
  assert.equal(v2Parsed.schemaVersion, "2.0");
  const v2Norm = normalizeScene(v2Scene);
  assert.equal(v2Norm.shots.length, 2);
  assert.equal(v2Norm.shots[0].devices.length, 0);
  assert.equal(v2Norm.shots[1].devices.length, 1);
  assert.equal(v2Norm.shots[1].transitionIn.type, "crossfade");
  assert.equal(v2Norm.shots[1].transitionIn.overlapFrames, 9);
  assert.equal(v2Norm.overlays.length, 5);
  assert.equal(v2Norm.audio?.sfx?.[0]?.path, "legacy-click.wav");
}

function testV3PrimitivesParseAndNormalize() {
  const customSvg = "M 0.5 0.05 L 0.95 0.5 L 0.5 0.95 L 0.05 0.5 Z";
  const v3Scene = {
    schemaVersion: "2.0",
    resolution: { width: 1080, height: 1920 },
    fps: 30,
    shots: [
      {
        id: "footage-open",
        kind: "footage",
        durationSec: 2.0,
        footage: {
          path: "broll-open.mp4",
          startSec: 1.25,
          endSec: 4.5,
          playbackRate: 1.5,
          fit: "contain",
          keepAudio: true,
          holdEndFrame: false,
          dim: 0.2,
          vignette: 0.35,
        },
      },
      {
        id: "footage-defaults",
        kind: "footage",
        durationSec: 1.5,
        footage: { path: "broll-default.mp4" },
        transitionIn: {
          type: "whip_pan",
          durationSec: 0.3,
          direction: "left",
        },
      },
      {
        id: "device-fx-single",
        kind: "device",
        durationSec: 2.5,
        // Intentionally unsorted keyframes to verify sorting in normalizeScene
        screenDimKeyframes: [
          { timeSec: 1.5, value: 0.55, easing: "ease_out_cubic" },
          { timeSec: 0.0, value: 0.0, easing: "linear" },
        ],
        screenBlurKeyframes: [
          { timeSec: 1.0, value: 14, easing: "ease_in_out_cubic" },
          { timeSec: 0.2, value: 0, easing: "linear" },
        ],
        screenRedactRects: [
          { u: 0.1, v: 0.2, w: 0.8, h: 0.12 }, // verify default radiusUv=0 and default rgb
          { u: 0.1, v: 0.4, w: 0.5, h: 0.08, radiusUv: 0.04, rgb: [200, 210, 220] },
        ],
        transitionIn: {
          type: "shape_portal",
          durationSec: 0.4,
          shape: "shield",
          svgPath: customSvg,
          colorRgb: [16, 185, 129],
          accentRgb: [255, 255, 255],
          centerX: 0.5,
          centerY: 0.48,
          iconStyle: "sparkle_check",
        },
      },
      {
        id: "device-fx-multi",
        kind: "device",
        durationSec: 2.0,
        screenDimKeyframes: [{ timeSec: 0, value: 0.3 }],
        screenBlurKeyframes: [{ timeSec: 0, value: 6 }],
        screenRedactRects: [{ u: 0.1, v: 0.1, w: 0.3, h: 0.1, rgb: [180, 190, 200] }],
        devices: [
          { id: "dev-inherit", zIndex: 0 },
          {
            id: "dev-override",
            zIndex: 1,
            screenDimKeyframes: [{ timeSec: 0.5, value: 0.7 }, { timeSec: 0, value: 0.1 }],
            screenBlurKeyframes: [{ timeSec: 0, value: 20 }],
            screenRedactRects: [],
          },
        ],
        transitionIn: {
          type: "circle_iris_out",
          durationSec: 0.3,
          centerX: 0.4,
          centerY: 0.6,
          colorRgb: [255, 240, 120],
        },
      },
      {
        id: "outro-iris-in",
        kind: "graphic",
        durationSec: 1.5,
        transitionIn: { type: "circle_iris_in", durationSec: 0.3, centerX: 0.5, centerY: 0.5 },
      },
      {
        id: "outro-whip-zoom",
        kind: "graphic",
        durationSec: 1.5,
        transitionIn: { type: "whip_zoom", durationSec: 0.3, centerX: 0.5, centerY: 0.5 },
      },
    ],
    overlays: [
      {
        id: "ov-line-stagger",
        kind: "headline",
        slot: "center",
        shotId: "footage-open",
        text: "Line one\nLine two",
        enterAnimation: "line_stagger",
        exitAnimation: "scale_implode",
        wordTimingsSec: [0.0, 0.25, 0.55, 0.9],
      },
      {
        id: "ov-popout",
        kind: "ui_popout",
        shotId: "device-fx-single",
        deviceId: "primary",
        uiPopout: {
          sourceUvRect: [0.1, 0.25, 0.8, 0.3],
          mode: "perspective_match",
          popScale: 1.24,
          liftXPx: 12,
          liftYPx: -18,
          radiusPx: 20,
          borderRgb: [255, 255, 255],
          glowRgb: [56, 189, 248],
          elevationShadow: true,
        },
      },
      {
        id: "ov-tap-default",
        kind: "tap_ripple",
        shotId: "device-fx-single",
        screenUv: [0.5, 0.62],
        deviceId: "primary",
      },
      {
        id: "ov-tap-custom",
        kind: "tap_ripple",
        shotId: "device-fx-single",
        screenUv: [0.25, 0.75],
        tapRipple: { radiusPx: 92, colorRgb: [56, 189, 248], ringCount: 3, lineWidthPx: 4, opacity: 0.85 },
      },
      {
        id: "ov-shockwave-default",
        kind: "shockwave_ring",
        shotId: "device-fx-single",
        screenUv: [0.5, 0.5],
      },
      {
        id: "ov-shockwave-custom",
        kind: "shockwave_ring",
        shotId: "device-fx-single",
        shockwave: {
          startRadiusPx: 20,
          endRadiusPx: 240,
          colorRgb: [99, 102, 241],
          ringCount: 2,
          lineWidthPx: 5,
          glowBlurPx: 18,
          opacity: 0.9,
        },
      },
      {
        id: "ov-padlock",
        kind: "motion_asset",
        shotId: "device-fx-multi",
        deviceId: "dev-override",
        screenUv: [0.5, 0.45],
        motionAsset: {
          kind: "padlock",
          sizePx: 150,
          bodyColorRgb: [240, 246, 255],
          shackleColorRgb: [220, 228, 240],
          accentRgb: [16, 185, 129],
          glowRgb: [16, 185, 129],
          triggerProgress: 0.45,
          openAngleDeg: 28,
          emitShockwave: true,
          shockwaveColorRgb: [52, 211, 153],
          shockwaveRadiusPx: 210,
        },
      },
      {
        id: "ov-shield",
        kind: "motion_asset",
        shotId: "outro-iris-in",
        motionAsset: {
          kind: "shield_check",
          sizePx: 160,
          colorRgb: [16, 185, 129],
          accentRgb: [52, 211, 153],
          checkRgb: [255, 255, 255],
          sparkle: true,
        },
      },
      {
        id: "ov-external-seq",
        kind: "motion_asset",
        shotId: "outro-whip-zoom",
        motionAsset: {
          kind: "external",
          sizePx: 120,
          framePaths: ["f0.png", "f1.png", "f2.png"],
        },
      },
    ],
    audio: {
      sfx: [
        { preset: "tap_soft", startSec: 0.3, volumeDb: -4, fadeInSec: 0.005, fadeOutSec: 0.02 },
        { preset: "lock_click", startSec: 1.1 },
        { preset: "whoosh_short", startSec: 2.0 },
        { preset: "pop_elevate", startSec: 2.6 },
        { preset: "shutter_close", startSec: 3.4 },
        { preset: "brand_chime", startSec: 4.5, volumeDb: -3 },
        { path: "override.wav", preset: "tap_soft", startSec: 5.0 },
      ],
    },
  };

  const timeline = normalizeScene(v3Scene);
  assert.equal(timeline.shots.length, 6);

  // Footage shot assertions
  const footageOpen = timeline.shots[0];
  assert.equal(footageOpen.kind, "footage");
  assert.equal(footageOpen.devices.length, 0);
  assert.equal(footageOpen.screenSegment, undefined);
  assert.deepEqual(footageOpen.footage, {
    path: "broll-open.mp4",
    startSec: 1.25,
    endSec: 4.5,
    playbackRate: 1.5,
    fit: "contain",
    keepAudio: true,
    holdEndFrame: false,
    dim: 0.2,
    vignette: 0.35,
    sourceKind: "diffusion",
  });

  const footageDef = timeline.shots[1];
  assert.equal(footageDef.kind, "footage");
  assert.equal(footageDef.devices.length, 0);
  assert.deepEqual(footageDef.footage, {
    path: "broll-default.mp4",
    startSec: 0,
    playbackRate: 1.0,
    fit: "cover",
    keepAudio: true,
    holdEndFrame: true,
    dim: 0,
    vignette: 0,
    sourceKind: "diffusion",
  });
  assert.equal(footageDef.transitionIn.type, "whip_pan");
  assert.equal(footageDef.transitionIn.direction, "left");

  // Single-device shot Pass 2 screen FX sorting, defaults, and propagation
  const devShot = timeline.shots[2];
  assert.equal(devShot.devices.length, 1);
  assert.equal(devShot.screenDimKeyframes[0].timeSec, 0.0);
  assert.equal(devShot.screenDimKeyframes[1].timeSec, 1.5);
  assert.equal(devShot.screenBlurKeyframes[0].timeSec, 0.2);
  assert.equal(devShot.screenBlurKeyframes[1].timeSec, 1.0);
  assert.equal(devShot.screenRedactRects.length, 2);
  assert.equal(devShot.screenRedactRects[0].radiusUv, 0);
  assert.deepEqual(devShot.screenRedactRects[0].rgb, [224, 230, 238]);
  assert.deepEqual(devShot.devices[0].screenDimKeyframes, devShot.screenDimKeyframes);
  assert.deepEqual(devShot.devices[0].screenBlurKeyframes, devShot.screenBlurKeyframes);
  assert.deepEqual(devShot.devices[0].screenRedactRects, devShot.screenRedactRects);

  // Live Rust/WASM serde parity check for screenRedactRects!
  const wasm = require(path.join(ROOT_DIR, "pkg", "vita_mockup_wasm.js"));
  const comp = new wasm.VideoCompositor(
    16,
    16,
    JSON.stringify({
      anisoMaxTaps: 8,
      glassReflectionIntensity: 0.04,
      background: { type: "solid", rgb: [12, 16, 24] },
      rgbaOutput: false,
      screenRedactRects: devShot.devices[0].screenRedactRects,
    }),
    undefined,
  );
  try {
    comp.set_screen_fx(0.3, 4.0, JSON.stringify(devShot.devices[0].screenRedactRects));
  } finally {
    comp.free();
  }

  // Custom transition fields propagated & live-compatible with renderCustomTransitionFrame
  assert.equal(devShot.transitionIn.type, "shape_portal");
  assert.equal(devShot.transitionIn.shape, "shield");
  assert.equal(devShot.transitionIn.svgPath, customSvg);
  assert.deepEqual(devShot.transitionIn.colorRgb, [16, 185, 129]);
  assert.deepEqual(devShot.transitionIn.accentRgb, [255, 255, 255]);
  assert.equal(devShot.transitionIn.centerX, 0.5);
  assert.equal(devShot.transitionIn.centerY, 0.48);
  assert.equal(devShot.transitionIn.iconStyle, "sparkle_check");
  assert.equal(isCustomTransitionType(devShot.transitionIn.type), true);

  const fromBuf = new Uint8Array(32 * 32 * 3).fill(200);
  const toBuf = new Uint8Array(32 * 32 * 3).fill(40);
  const transFrame = renderCustomTransitionFrame({
    fromRgb24: fromBuf,
    toRgb24: toBuf,
    width: 32,
    height: 32,
    progress: 0.5,
    config: devShot.transitionIn,
  });
  assert.equal(transFrame.byteLength, 32 * 32 * 3);

  // Multi-device inheritance vs explicit override (including empty screenRedactRects)
  const multiShot = timeline.shots[3];
  assert.equal(multiShot.devices.length, 2);
  const devInherit = multiShot.devices[0];
  const devOverride = multiShot.devices[1];
  assert.equal(devInherit.id, "dev-inherit");
  assert.equal(devInherit.screenDimKeyframes[0].value, 0.3);
  assert.equal(devInherit.screenBlurKeyframes[0].value, 6);
  assert.equal(devInherit.screenRedactRects.length, 1);
  assert.equal(devOverride.id, "dev-override");
  assert.equal(devOverride.screenDimKeyframes[0].timeSec, 0);
  assert.equal(devOverride.screenDimKeyframes[1].timeSec, 0.5);
  assert.equal(devOverride.screenBlurKeyframes[0].value, 20);
  assert.deepEqual(devOverride.screenRedactRects, []);

  // Overlays assertions
  const byId = new Map(timeline.overlays.map((o) => [o.id, o]));
  const ovLine = byId.get("ov-line-stagger");
  assert.ok(ovLine);
  assert.equal(ovLine.enterAnimation, "line_stagger");
  assert.equal(ovLine.exitAnimation, "scale_implode");
  assert.deepEqual(ovLine.wordTimingsSec, [0.0, 0.25, 0.55, 0.9]);
  assert.equal(ovLine.startSec, 0);
  assert.ok(ovLine.endSec > 0 && ovLine.endSec <= 2.0);

  const ovPopout = byId.get("ov-popout");
  assert.ok(ovPopout && ovPopout.uiPopout);
  assert.equal(ovPopout.deviceId, "primary");
  assert.equal(ovPopout.uiPopout.mode, "perspective_match");
  assert.equal(ovPopout.uiPopout.popScale, 1.24);
  assert.deepEqual(ovPopout.uiPopout.sourceUvRect, [0.1, 0.25, 0.8, 0.3]);

  // Live check: resolved uiPopout spreads directly into measurePopoutBounds
  const uvToPx = computeRectHomography(
    [[0, 0], [1, 0], [1, 1], [0, 1]],
    [[200, 200], [880, 220], [900, 1700], [180, 1680]],
  );
  assert.ok(uvToPx);
  const pxToUv = invertMat3RowMajor(uvToPx);
  assert.ok(pxToUv);
  const popBounds = measurePopoutBounds({
    ...ovPopout.uiPopout,
    screenContext: {
      deviceId: "primary",
      homographyPxToUv: pxToUv,
      visible: true,
      screenWidth: 540,
      screenHeight: 1170,
    },
    frameWidth: 1080,
    frameHeight: 1920,
    progress: 1,
  });
  assert.ok(popBounds && popBounds.width > 100 && popBounds.height > 100);

  const ovTapDef = byId.get("ov-tap-default");
  assert.ok(ovTapDef);
  assert.deepEqual(ovTapDef.screenUv, [0.5, 0.62]);
  assert.equal(ovTapDef.text, undefined);
  assert.equal(ovTapDef.tapRipple, undefined);

  const ovTapCust = byId.get("ov-tap-custom");
  assert.ok(ovTapCust && ovTapCust.tapRipple);
  assert.equal(ovTapCust.tapRipple.radiusPx, 92);
  assert.equal(ovTapCust.tapRipple.ringCount, 3);

  const ovSwCust = byId.get("ov-shockwave-custom");
  assert.ok(ovSwCust && ovSwCust.shockwave);
  assert.equal(ovSwCust.shockwave.endRadiusPx, 240);

  const ovPadlock = byId.get("ov-padlock");
  assert.ok(ovPadlock && ovPadlock.motionAsset);
  assert.equal(ovPadlock.motionAsset.kind, "padlock");
  assert.equal(ovPadlock.motionAsset.emitShockwave, true);
  assert.deepEqual(ovPadlock.screenUv, [0.5, 0.45]);

  const ovExt = byId.get("ov-external-seq");
  assert.ok(ovExt && ovExt.motionAsset);
  assert.deepEqual(ovExt.motionAsset.framePaths, ["f0.png", "f1.png", "f2.png"]);

  // SFX preset path resolution vs explicit path override
  assert.equal(resolveSfxPath(timeline.audio.sfx[0]), resolveSfxPresetPath("tap_soft"));
  assert.equal(resolveSfxPath(timeline.audio.sfx[6]), "override.wav");
}

function testP4SchemaExtensionsAndNormalization() {
  const p4Scene = {
    schemaVersion: "2.0",
    resolution: { width: 1080, height: 1920 },
    fps: 30,
    shots: [
      {
        id: "shot-a",
        kind: "device",
        durationSec: 1.5,
        screenScrimKeyframes: [
          { timeSec: 1.0, value: 0.65, easing: "ease_out_cubic" },
          { timeSec: 0.0, value: 0.0, easing: "linear" },
        ],
        screenScrimRgb: [12, 18, 32],
        devices: [
          { id: "dev-inherit", zIndex: 0 },
          {
            id: "dev-override",
            zIndex: 1,
            screenScrimKeyframes: [
              { timeSec: 0.8, value: 0.9 },
              { timeSec: 0.2, value: 0.1 },
            ],
            screenScrimRgb: [40, 10, 20],
          },
        ],
      },
      {
        id: "shot-b",
        kind: "device",
        durationSec: 1.5,
        transitionIn: {
          type: "shape_portal",
          durationSec: 0.4,
          shape: "shield",
          portalStyle: "clean_cutout",
          colorRgb: [16, 185, 129],
          iconStyle: "sparkle_check",
        },
      },
      {
        id: "shot-c",
        kind: "graphic",
        durationSec: 1.2,
        transitionIn: {
          type: "circle_iris_out",
          durationSec: 0.4,
          centerX: 0.5,
          centerY: 0.5,
          ringWidthPx: 0,
          colorRgb: [255, 255, 255],
        },
      },
    ],
    overlays: [
      {
        id: "ov-defaults",
        kind: "headline",
        shotId: "shot-a",
        text: "Default behavior",
      },
      {
        id: "ov-clipped-out",
        kind: "headline",
        shotId: "shot-a",
        text: "Stays into transition",
        anchor: { xRatio: 0.06, yRatio: 0.12 },
        anchorOriginX: "left",
        anchorOriginY: "top",
        wordTimingsSec: [0.0, 0.2, 0.4],
        wordRevealDurationSec: 0.24,
        clipToShotTransition: true,
      },
      {
        id: "ov-padlock-shackle-only",
        kind: "motion_asset",
        shotId: "shot-b",
        anchor: { xRatio: 0.5, yRatio: 0.5 },
        motionAsset: {
          kind: "padlock",
          sizePx: 200,
          bodyOpacity: 0,
          showKeyhole: false,
          shackleMotion: "slide_down",
          shackleWidthRatio: 0.62,
          glassWashOpacity: 0.14,
          triggerProgress: 0.5,
          emitShockwave: true,
        },
      },
    ],
  };

  const tl = normalizeScene(p4Scene);

  // Perceptual scrim sorting, default [0,0,0], inheritance, and device override
  const shotA = tl.shots[0];
  assert.equal(shotA.screenScrimKeyframes[0].timeSec, 0.0);
  assert.equal(shotA.screenScrimKeyframes[1].timeSec, 1.0);
  assert.deepEqual(shotA.screenScrimRgb, [12, 18, 32]);
  assert.deepEqual(shotA.devices[0].screenScrimKeyframes, shotA.screenScrimKeyframes);
  assert.deepEqual(shotA.devices[0].screenScrimRgb, [12, 18, 32]);
  assert.equal(shotA.devices[1].screenScrimKeyframes[0].timeSec, 0.2);
  assert.equal(shotA.devices[1].screenScrimKeyframes[1].timeSec, 0.8);
  assert.deepEqual(shotA.devices[1].screenScrimRgb, [40, 10, 20]);

  const shotB = tl.shots[1];
  assert.deepEqual(shotB.screenScrimKeyframes, []);
  assert.deepEqual(shotB.screenScrimRgb, [0, 0, 0]);
  assert.deepEqual(shotB.devices[0].screenScrimRgb, [0, 0, 0]);

  // Transition portalStyle & ringWidthPx
  assert.equal(shotB.transitionIn.portalStyle, "clean_cutout");
  assert.equal(tl.shots[2].transitionIn.ringWidthPx, 0);

  // Overlays: defaults vs explicit P4 fields & clipToShotTransition window extension
  const byId = new Map(tl.overlays.map((o) => [o.id, o]));
  const ovDef = byId.get("ov-defaults");
  assert.equal(ovDef.anchorOriginX, "center");
  assert.equal(ovDef.anchorOriginY, "center");
  assert.equal(ovDef.wordRevealDurationSec, 0.16);
  assert.equal(ovDef.clipToShotTransition, false);
  // Non-clipped overlay on shot-a stops at shot-b's outputStartFrame (1.1s)
  assert.ok(Math.abs(ovDef.endSec - shotB.outputStartFrame / tl.fps) < 1e-6);

  const ovClip = byId.get("ov-clipped-out");
  assert.equal(ovClip.anchorOriginX, "left");
  assert.equal(ovClip.anchorOriginY, "top");
  assert.equal(ovClip.wordRevealDurationSec, 0.24);
  assert.equal(ovClip.clipToShotTransition, true);
  // Clipped overlay on shot-a spans shot-a's full duration including outgoing overlap tail (1.5s)
  assert.ok(Math.abs(ovClip.endSec - shotA.frameCount / tl.fps) < 1e-6);

  // Padlock bodyOpacity: 0 & new fields
  const ovLock = byId.get("ov-padlock-shackle-only");
  assert.equal(ovLock.motionAsset.bodyOpacity, 0);
  assert.equal(ovLock.motionAsset.showKeyhole, false);
  assert.equal(ovLock.motionAsset.shackleMotion, "slide_down");
  assert.equal(ovLock.motionAsset.shackleWidthRatio, 0.62);
  assert.equal(ovLock.motionAsset.glassWashOpacity, 0.14);

  // Invalid P4 values fail clearly
  assert.throws(
    () => validateSceneAny({ schemaVersion: "2.0", shots: [{ id: "d1", durationSec: 1, screenScrimKeyframes: [{ timeSec: 0, value: 1.2 }] }] }),
    /less than or equal to 1/,
  );
  assert.throws(
    () => validateSceneAny({ schemaVersion: "2.0", shots: [{ id: "s1", durationSec: 1 }, { id: "s2", durationSec: 1, transitionIn: { type: "circle_iris_out", ringWidthPx: 250 } }] }),
    /less than or equal to 200/,
  );
  assert.throws(
    () => validateSceneAny({ schemaVersion: "2.0", shots: [{ id: "s1", durationSec: 1 }], overlays: [{ id: "l1", kind: "motion_asset", shotId: "s1", motionAsset: { kind: "padlock", shackleWidthRatio: 0.1 } }] }),
    /greater than or equal to 0.25/,
  );
  assert.throws(
    () => validateSceneAny({ schemaVersion: "2.0", shots: [{ id: "s1", durationSec: 1 }], overlays: [{ id: "l2", kind: "motion_asset", shotId: "s1", motionAsset: { kind: "padlock", glassWashOpacity: 1.5 } }] }),
    /less than or equal to 1/,
  );
  assert.throws(
    () => validateSceneAny({ schemaVersion: "2.0", shots: [{ id: "s1", durationSec: 1 }], overlays: [{ id: "h1", kind: "headline", shotId: "s1", text: "Hi", wordRevealDurationSec: 0.001 }] }),
    /greater than or equal to 0.01/,
  );
}

function testInvalidCasesFailClearly() {
  // 1. kind: "footage" without footage config
  assert.throws(
    () =>
      validateSceneAny({
        schemaVersion: "2.0",
        shots: [{ id: "bad-footage", kind: "footage", durationSec: 2.0 }],
      }),
    /requires footage config/,
  );

  // 2. kind: "footage" with devices[]
  assert.throws(
    () =>
      validateSceneAny({
        schemaVersion: "2.0",
        shots: [
          {
            id: "bad-footage-dev",
            kind: "footage",
            durationSec: 2.0,
            footage: { path: "clip.mp4" },
            devices: [{ id: "d1" }],
          },
        ],
      }),
    /cannot declare devices\[\]/,
  );

  // 3. footage endSec <= startSec
  assert.throws(
    () =>
      validateSceneAny({
        schemaVersion: "2.0",
        shots: [
          {
            id: "bad-footage-range",
            kind: "footage",
            durationSec: 2.0,
            footage: { path: "clip.mp4", startSec: 3.0, endSec: 2.0 },
          },
        ],
      }),
    /endSec must be strictly greater than startSec/,
  );
  assert.throws(
    () =>
      validateSceneAny({
        schemaVersion: "2.0",
        shots: [
          {
            id: "bad-footage-eq",
            kind: "footage",
            durationSec: 2.0,
            footage: { path: "clip.mp4", startSec: 2.0, endSec: 2.0 },
          },
        ],
      }),
    /endSec must be strictly greater than startSec/,
  );

  // 4. sfx with neither path nor preset
  assert.throws(
    () =>
      validateSceneAny({
        schemaVersion: "2.0",
        shots: [{ id: "g1", kind: "graphic", durationSec: 1.0 }],
        audio: { sfx: [{ startSec: 0.5, volumeDb: -6 }] },
      }),
    /SFX track requires either path or preset/,
  );

  // 5. sfx with invalid preset id
  assert.throws(
    () =>
      validateSceneAny({
        schemaVersion: "2.0",
        shots: [{ id: "g1", kind: "graphic", durationSec: 1.0 }],
        audio: { sfx: [{ preset: "nonexistent_sound", startSec: 0.5 }] },
      }),
    /Invalid enum value/,
  );

  // 6. ui_popout missing uiPopout config
  assert.throws(
    () =>
      validateSceneAny({
        schemaVersion: "2.0",
        shots: [{ id: "d1", kind: "device", durationSec: 2.0 }],
        overlays: [{ id: "pop-missing", kind: "ui_popout", shotId: "d1" }],
      }),
    /requires uiPopout config/,
  );

  // 7. ui_popout out-of-bounds sourceUvRect
  assert.throws(
    () =>
      validateSceneAny({
        schemaVersion: "2.0",
        shots: [{ id: "d1", kind: "device", durationSec: 2.0 }],
        overlays: [{ id: "pop-oob", kind: "ui_popout", shotId: "d1", uiPopout: { sourceUvRect: [0.8, 0.2, 0.5, 0.3] } }],
      }),
    /sourceUvRect/,
  );

  // 8. motion_asset missing motionAsset config
  assert.throws(
    () =>
      validateSceneAny({
        schemaVersion: "2.0",
        shots: [{ id: "g1", kind: "graphic", durationSec: 2.0 }],
        overlays: [{ id: "ma-missing", kind: "motion_asset", shotId: "g1" }],
      }),
    /requires motionAsset config/,
  );

  // 9. motion_asset external missing imagePath / framePaths
  assert.throws(
    () =>
      validateSceneAny({
        schemaVersion: "2.0",
        shots: [{ id: "g1", kind: "graphic", durationSec: 2.0 }],
        overlays: [{ id: "ma-ext-empty", kind: "motion_asset", shotId: "g1", motionAsset: { kind: "external" } }],
      }),
    /requires imagePath or non-empty framePaths/,
  );

  // 10. screenRedactRects out-of-bounds, screenDim > 1, screenBlur > 40, bad screenUv, empty svgPath
  assert.throws(
    () =>
      validateSceneAny({
        schemaVersion: "2.0",
        shots: [{ id: "d1", durationSec: 2, screenRedactRects: [{ u: 0.7, v: 0.1, w: 0.5, h: 0.2 }] }],
      }),
    /screenRedactRect/,
  );
  assert.throws(
    () =>
      validateSceneAny({
        schemaVersion: "2.0",
        shots: [{ id: "d1", durationSec: 2, screenDimKeyframes: [{ timeSec: 0, value: 1.5 }] }],
      }),
    /Number must be less than or equal to 1/,
  );
  assert.throws(
    () =>
      validateSceneAny({
        schemaVersion: "2.0",
        shots: [{ id: "d1", durationSec: 2, screenBlurKeyframes: [{ timeSec: 0, value: 60 }] }],
      }),
    /Number must be less than or equal to 40/,
  );
  assert.throws(
    () =>
      validateSceneAny({
        schemaVersion: "2.0",
        shots: [{ id: "d1", durationSec: 2 }],
        overlays: [{ id: "bad-uv", kind: "tap_ripple", shotId: "d1", screenUv: [1.2, 0.5] }],
      }),
    /Number must be less than or equal to 1/,
  );
  assert.throws(
    () =>
      validateSceneAny({
        schemaVersion: "2.0",
        shots: [
          { id: "s1", durationSec: 1 },
          { id: "s2", durationSec: 1, transitionIn: { type: "shape_portal", svgPath: "   " } },
        ],
      }),
    /String must contain at least 1 character/,
  );
  assert.throws(() => resolveSfxPath({}), /SFX track requires either/);
}

function testStep1CacheInvarianceAndStep2Invalidation() {
  const baseScene = {
    schemaVersion: "2.0",
    resolution: { width: 1080, height: 1920 },
    fps: 30,
    shots: [
      {
        id: "device-main",
        kind: "device",
        durationSec: 2.0,
        framing: "center",
        motion: { preset: "hero_three_quarter" },
        lighting: { preset: "studio_dark" },
      },
      {
        id: "footage-broll",
        kind: "footage",
        durationSec: 1.5,
        footage: { path: "broll-a.mp4", startSec: 0.0, playbackRate: 1.0, fit: "cover" },
        transitionIn: { type: "cut" },
      },
      {
        id: "graphic-end",
        kind: "graphic",
        durationSec: 1.0,
        transitionIn: { type: "cut" },
      },
    ],
    overlays: [],
  };

  const runtimeStep1 = { msaaSamples: 4, tileSize: 64 };
  const runtimeStep2 = {
    anisoMaxTaps: 8,
    glassReflectionIntensity: 0.04,
    step2CacheCrf: 16,
    videoPreset: "medium",
  };
  const modelHash = "a".repeat(64);
  const hdrHash = "b".repeat(64);

  const computeKeys = (scene, footageHashes) => {
    const tl = normalizeScene(scene);
    const devShot = tl.shots[0];
    const devLayer = devShot.devices[0];
    const deviceStep1Key = computeDeviceStep1CacheKey({
      modelBytesHash: modelHash,
      hdrBytesHash: hdrHash,
      timeline: tl,
      shot: devShot,
      device: devLayer,
      deviceHeightMeters: 0.1599,
      runtime: runtimeStep1,
    });
    const shotStep1Key = computeShotStep1CacheKey({
      modelBytesHash: modelHash,
      hdrBytesHash: hdrHash,
      timeline: tl,
      shot: devShot,
      runtime: runtimeStep1,
    });
    const footageStep1Key = computeShotStep1CacheKey({
      modelBytesHash: modelHash,
      hdrBytesHash: hdrHash,
      timeline: tl,
      shot: tl.shots[1],
      runtime: runtimeStep1,
    });
    const graphicStep1Key = computeShotStep1CacheKey({
      modelBytesHash: modelHash,
      hdrBytesHash: hdrHash,
      timeline: tl,
      shot: tl.shots[2],
      runtime: runtimeStep1,
    });
    const step2Key = computeStep2CacheKey({
      step1Keys: [deviceStep1Key, footageStep1Key, graphicStep1Key],
      timeline: tl,
      screenClipHashes: [],
      bgImageHashes: [],
      ...(footageHashes ? { footageHashes } : {}),
      runtime: runtimeStep2,
    });
    return { deviceStep1Key, shotStep1Key, footageStep1Key, graphicStep1Key, step2Key };
  };

  const base = computeKeys(baseScene);
  assert.equal(base.deviceStep1Key, base.shotStep1Key);
  assert.equal(base.footageStep1Key, "footage-shot");
  assert.equal(base.graphicStep1Key, "graphic-shot");

  // --- Pass 2 mutations: MUST keep Step 1 100% IDENTICAL and MUST INVALIDATE Step 2 ---
  const pass2Mutations = [
    {
      label: "screenDimKeyframes",
      mutate: (s) => {
        s.shots[0].screenDimKeyframes = [{ timeSec: 0, value: 0 }, { timeSec: 1.0, value: 0.65 }];
      },
    },
    {
      label: "screenBlurKeyframes",
      mutate: (s) => {
        s.shots[0].screenBlurKeyframes = [{ timeSec: 0, value: 0 }, { timeSec: 1.0, value: 16 }];
      },
    },
    {
      label: "screenRedactRects",
      mutate: (s) => {
        s.shots[0].screenRedactRects = [{ u: 0.15, v: 0.3, w: 0.7, h: 0.12, radiusUv: 0.03, rgb: [215, 220, 230] }];
      },
    },
    {
      label: "screenScrimKeyframes",
      mutate: (s) => {
        s.shots[0].screenScrimKeyframes = [{ timeSec: 0, value: 0 }, { timeSec: 1.0, value: 0.55 }];
      },
    },
    {
      label: "screenScrimRgb",
      mutate: (s) => {
        s.shots[0].screenScrimRgb = [18, 28, 52];
      },
    },
    {
      label: "footage.path/startSec/dim/fit",
      mutate: (s) => {
        s.shots[1].footage = { path: "broll-b.mp4", startSec: 0.5, playbackRate: 1.25, fit: "contain", dim: 0.25, vignette: 0.3 };
      },
    },
  ];

  for (const { label, mutate } of pass2Mutations) {
    const cloned = structuredClone(baseScene);
    mutate(cloned);
    const next = computeKeys(cloned);
    assert.equal(
      next.deviceStep1Key,
      base.deviceStep1Key,
      `CRITICAL INVARIANT VIOLATION: computeDeviceStep1CacheKey changed on ${label}!`,
    );
    assert.equal(
      next.shotStep1Key,
      base.shotStep1Key,
      `CRITICAL INVARIANT VIOLATION: computeShotStep1CacheKey changed on ${label}!`,
    );
    assert.notEqual(
      next.step2Key,
      base.step2Key,
      `Expected computeStep2CacheKey to invalidate when ${label} changed`,
    );
  }

  // Also verify footageHashes file fingerprint invalidates Step 2 while keeping Step 1 identical
  const withFootageHashA = computeKeys(baseScene, [{ shotIndex: 1, path: "broll-a.mp4", size: 1000, mtimeMs: 100 }]);
  const withFootageHashB = computeKeys(baseScene, [{ shotIndex: 1, path: "broll-a.mp4", size: 2048, mtimeMs: 200 }]);
  assert.equal(withFootageHashA.deviceStep1Key, base.deviceStep1Key);
  assert.notEqual(withFootageHashA.step2Key, withFootageHashB.step2Key, "footageHashes change must invalidate Step 2");

  // --- Step 3 mutations: MUST keep BOTH Step 1 AND Step 2 100% IDENTICAL ---
  const step3Mutations = [
    {
      label: "uiPopout overlay",
      mutate: (s) => {
        s.overlays.push({
          id: "pop1",
          kind: "ui_popout",
          shotId: "device-main",
          uiPopout: { sourceUvRect: [0.1, 0.2, 0.8, 0.3], mode: "perspective_match", popScale: 1.2 },
        });
      },
    },
    {
      label: "wordTimingsSec + line_stagger",
      mutate: (s) => {
        s.overlays.push({
          id: "hl1",
          kind: "headline",
          shotId: "device-main",
          text: "Synced copy",
          enterAnimation: "line_stagger",
          wordTimingsSec: [0.0, 0.35],
        });
      },
    },
    {
      label: "sfx presets",
      mutate: (s) => {
        s.audio = {
          sfx: [
            { preset: "tap_soft", startSec: 0.5 },
            { preset: "lock_click", startSec: 1.1 },
          ],
        };
      },
    },
    {
      label: "transitionIn shape_portal",
      mutate: (s) => {
        s.shots[1].transitionIn = {
          type: "shape_portal",
          durationSec: 0.35,
          shape: "shield",
          portalStyle: "clean_cutout",
          ringWidthPx: 0,
          colorRgb: [16, 185, 129],
          iconStyle: "sparkle_check",
        };
      },
    },
    {
      label: "clipToShotTransition + anchorOrigin + wordRevealDurationSec",
      mutate: (s) => {
        s.overlays.push({
          id: "clip-hl",
          kind: "headline",
          shotId: "device-main",
          text: "Pinned copy",
          anchor: { xRatio: 0.06, yRatio: 0.1 },
          anchorOriginX: "left",
          anchorOriginY: "top",
          wordTimingsSec: [0, 0.2],
          wordRevealDurationSec: 0.2,
          clipToShotTransition: true,
        });
      },
    },
  ];

  for (const { label, mutate } of step3Mutations) {
    const cloned = structuredClone(baseScene);
    mutate(cloned);
    const next = computeKeys(cloned);
    assert.equal(
      next.deviceStep1Key,
      base.deviceStep1Key,
      `CRITICAL INVARIANT VIOLATION: computeDeviceStep1CacheKey changed on ${label}!`,
    );
    assert.equal(
      next.shotStep1Key,
      base.shotStep1Key,
      `CRITICAL INVARIANT VIOLATION: computeShotStep1CacheKey changed on ${label}!`,
    );
    assert.equal(
      next.step2Key,
      base.step2Key,
      `Step 2 cache key should remain invariant on Step-3-only change (${label})`,
    );
  }
}

function readWavRmsInWindow(wavBuf, startSec, endSec, sampleRate = 48000, channels = 2) {
  let offset = 12;
  let dataOffset = -1;
  let dataSize = 0;
  while (offset + 8 <= wavBuf.byteLength) {
    const chunkId = wavBuf.toString("ascii", offset, offset + 4);
    const chunkSize = wavBuf.readUInt32LE(offset + 4);
    if (chunkId === "data") {
      dataOffset = offset + 8;
      dataSize = chunkSize;
      break;
    }
    offset += 8 + chunkSize + (chunkSize % 2);
  }
  assert.ok(dataOffset >= 44, "Rendered WAV must have a valid data chunk");
  const totalFrames = Math.floor(dataSize / (2 * channels));
  const f0 = Math.max(0, Math.min(totalFrames, Math.floor(startSec * sampleRate)));
  const f1 = Math.max(f0, Math.min(totalFrames, Math.floor(endSec * sampleRate)));
  assert.ok(f1 > f0, `Empty RMS window [${startSec}, ${endSec}]`);
  let sqSum = 0;
  let count = 0;
  for (let f = f0; f < f1; f++) {
    for (let ch = 0; ch < channels; ch++) {
      const sample = wavBuf.readInt16LE(dataOffset + (f * channels + ch) * 2) / 32768;
      sqSum += sample * sample;
      count += 1;
    }
  }
  return Math.sqrt(sqSum / Math.max(1, count));
}

async function testAudioPresetsAndFootageMixWithFfmpeg() {
  await rm(OUT_DIR, { recursive: true, force: true });
  await mkdir(OUT_DIR, { recursive: true });

  // 1. Validate all 6 bundled SFX presets pass validateSceneAudioInputs (real ffprobe)
  const presetTimeline = normalizeScene({
    schemaVersion: "2.0",
    shots: [{ id: "g1", kind: "graphic", durationSec: 3.0 }],
    audio: {
      sfx: SFX_PRESET_IDS.map((preset, i) => ({ preset, startSec: i * 0.4, volumeDb: -6 })),
    },
  });
  await validateSceneAudioInputs(presetTimeline);

  // 2. Generate synthetic footage audio source (4s sine tone at 440Hz, 48kHz stereo)
  const footageClipPath = path.join(OUT_DIR, "footage-tone.wav");
  await execFileAsync("ffmpeg", [
    "-y",
    "-v",
    "error",
    "-f",
    "lavfi",
    "-i",
    "sine=frequency=440:sample_rate=48000:duration=4.0",
    "-ac",
    "2",
    "-ar",
    "48000",
    "-c:a",
    "pcm_s16le",
    footageClipPath,
  ]);

  // 3. Build filter graph combining bundled SFX presets + footage audio sources
  //    at extreme chained atempo rates (0.25x, 1.0x, 4.0x) and execute with REAL FFmpeg!
  const graph = buildAudioFilterGraph({
    outputDurationSec: 3.6,
    baseInputIndex: 0,
    audioConfig: {
      sfx: [
        { preset: "tap_soft", startSec: 0.1, volumeDb: -4, fadeInSec: 0.005, fadeOutSec: 0.02 },
        { preset: "brand_chime", startSec: 2.8, volumeDb: -4, fadeInSec: 0.01, fadeOutSec: 0.05 },
      ],
      normalizeLoudness: false,
    },
    footageAudioSources: [
      {
        path: footageClipPath,
        sourceStartSec: 0.5,
        timelineStartSec: 0.8,
        durationSec: 0.6,
        playbackRate: 0.25,
        volumeDb: -3,
        fadeInSec: 0.02,
        fadeOutSec: 0.02,
      },
      {
        path: footageClipPath,
        sourceStartSec: 0.25,
        timelineStartSec: 1.8,
        durationSec: 0.5,
        playbackRate: 4.0,
        volumeDb: -3,
        fadeInSec: 0.02,
        fadeOutSec: 0.02,
      },
    ],
  });

  assert.equal(graph.mapAudioLabel, "[a_out]");
  assert.ok(graph.activeTracks.includes("sfx"));
  assert.ok(graph.activeTracks.includes("footage"));

  // Verify bundled preset WAV paths were resolved into inputArgs
  const tapWav = resolveSfxPresetPath("tap_soft");
  const chimeWav = resolveSfxPresetPath("brand_chime");
  assert.ok(existsSync(tapWav), `Bundled preset missing: ${tapWav}`);
  assert.ok(existsSync(chimeWav), `Bundled preset missing: ${chimeWav}`);
  assert.ok(graph.inputArgs.includes(tapWav), "inputArgs must include resolved tap_soft.wav path");
  assert.ok(graph.inputArgs.includes(chimeWav), "inputArgs must include resolved brand_chime.wav path");

  // Verify chained atempo for 0.25x and 4.0x
  const joinedFilters = graph.filterParts.join(";");
  assert.ok(joinedFilters.includes("atempo=0.500000,atempo=0.500000"), `Expected chained 0.25x atempo in: ${joinedFilters}`);
  assert.ok(joinedFilters.includes("atempo=2.000000,atempo=2.000000"), `Expected chained 4.0x atempo in: ${joinedFilters}`);
  assert.ok(joinedFilters.includes("adelay=800|800"), "Expected adelay for footage track 0");
  assert.ok(joinedFilters.includes("adelay=1800|1800"), "Expected adelay for footage track 1");
  assert.ok(joinedFilters.includes("amix=inputs=4"), "Expected 4-input amix across 2 SFX + 2 footage tracks");

  // Execute FFmpeg directly with the generated filter graph!
  const mixedWavPath = path.join(OUT_DIR, "mixed-v3-audio.wav");
  await execFileAsync("ffmpeg", [
    "-y",
    "-v",
    "error",
    ...graph.inputArgs,
    "-filter_complex",
    joinedFilters,
    "-map",
    graph.mapAudioLabel,
    "-c:a",
    "pcm_s16le",
    mixedWavPath,
  ]);

  const info = await inspectAudioStream(mixedWavPath);
  assert.equal(info.sampleRate, 48000);
  assert.equal(info.channels, 2);
  assert.ok(Math.abs(info.durationSec - 3.6) < 0.08, `Expected ~3.6s mixed WAV, got ${info.durationSec}s`);

  // Verify real audio energy at each scheduled track window AND silence in unscheduled gap!
  const wavBytes = await readFile(mixedWavPath);
  const rmsTap = readWavRmsInWindow(wavBytes, 0.1, 0.2);
  const rmsGap1 = readWavRmsInWindow(wavBytes, 0.4, 0.7);
  const rmsFootageSlow = readWavRmsInWindow(wavBytes, 0.9, 1.3);
  const rmsGap2 = readWavRmsInWindow(wavBytes, 1.5, 1.7);
  const rmsFootageFast = readWavRmsInWindow(wavBytes, 1.9, 2.2);
  const rmsChime = readWavRmsInWindow(wavBytes, 2.85, 3.25);

  assert.ok(rmsTap > 0.02, `Expected audible tap_soft SFX energy at 0.1-0.2s, got RMS=${rmsTap.toFixed(4)}`);
  assert.ok(rmsGap1 < 0.001, `Expected silence in unscheduled gap 0.4-0.7s, got RMS=${rmsGap1.toFixed(4)}`);
  assert.ok(rmsFootageSlow > 0.02, `Expected audible 0.25x footage audio at 0.9-1.3s, got RMS=${rmsFootageSlow.toFixed(4)}`);
  assert.ok(rmsGap2 < 0.001, `Expected silence in gap 1.5-1.7s, got RMS=${rmsGap2.toFixed(4)}`);
  assert.ok(rmsFootageFast > 0.02, `Expected audible 4.0x footage audio at 1.9-2.2s, got RMS=${rmsFootageFast.toFixed(4)}`);
  assert.ok(rmsChime > 0.02, `Expected audible brand_chime SFX energy at 2.85-3.25s, got RMS=${rmsChime.toFixed(4)}`);

  // Verify backward-compatible call without footageAudioSources still works unchanged
  const legacyGraph = buildAudioFilterGraph({
    outputDurationSec: 2.0,
    baseInputIndex: 1,
    audioConfig: {
      sfx: [{ preset: "pop_elevate", startSec: 0.5, volumeDb: -6, fadeInSec: 0.01, fadeOutSec: 0.04 }],
      normalizeLoudness: false,
    },
  });
  assert.equal(legacyGraph.mapAudioLabel, "[a_out]");
  assert.deepEqual(legacyGraph.activeTracks, ["sfx"]);

  return {
    mixedDurationSec: Number(info.durationSec.toFixed(3)),
    rms: {
      tap: Number(rmsTap.toFixed(4)),
      gap1: Number(rmsGap1.toFixed(5)),
      footageSlow: Number(rmsFootageSlow.toFixed(4)),
      gap2: Number(rmsGap2.toFixed(5)),
      footageFast: Number(rmsFootageFast.toFixed(4)),
      chime: Number(rmsChime.toFixed(4)),
    },
  };
}

async function main() {
  testBarrelExports();
  testLegacyV1AndV2BackwardCompatibility();
  testV3PrimitivesParseAndNormalize();
  testP4SchemaExtensionsAndNormalization();
  testInvalidCasesFailClearly();
  testStep1CacheInvarianceAndStep2Invalidation();
  const audioReport = await testAudioPresetsAndFootageMixWithFfmpeg();

  console.log(
    JSON.stringify(
      {
        ok: true,
        suite: "v3-schema-audio",
        audioReport,
      },
      null,
      2,
    ),
  );
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
