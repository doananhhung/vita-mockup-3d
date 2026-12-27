/**
 * Comprehensive v3.1 Core Wiring & End-to-End Integration Test Suite.
 *
 * Verifies:
 * 1. Package version bump (3.1.0), public exports, backward-compatible CUSTOM_TRANSITION_TYPES (len=5),
 *    EXTRA_TRANSITION_TYPES (len=5), EXTRA_MOTION_PRESETS (len=4), and new overlay kinds/animations.
 * 2. Step-2 cache key invalidation on `screenPatchRects` with ZERO Step-1 cache key invalidation.
 * 3. Smooth per-frame `computeOverlayAnimState().stateKey` across all 7 new v3.1 animated primitives
 *    (`highlight_sweep`, `split_curtain`, `odometer_roll`, `callout_pointer`, `lens_magnifier`,
 *    `route_trace`, `pulse_beacon`).
 * 4. Extra transitions dispatch via `renderCustomTransitionFrame` and `blendExtraTransitionRgb24`.
 * 5. Real CLI `vita-mockup-3d analyze-app --deep --heatmap <png>` detecting a synthetic red iOS
 *    status-bar recording pill and localized UI interaction event.
 * 6. Strict critique (`critiqueScene({ scene, strict: true })`) returning 0 errors & 0 warnings on
 *    a full v3.1 commercial scene, plus negative checks for `callout_pointer` contrast/safe-zone
 *    and Vietnamese diacritic line-height on `highlight_sweep`.
 * 7. Full multi-shot 3D render (`360x640` @ `15fps`) exercising `screenPatchRects` (`edge_sample`
 *    erasing the red top-left pill with pixel proof `R - G < 40`), `diagonal_wipe`, `split_curtain_h`,
 *    `light_sweep`, `highlight_sweep`, `split_curtain`, `odometer_roll`, `callout_pointer`,
 *    `lens_magnifier`, `route_trace`, `pulse_beacon`, `whip_orbit_reveal`, `dolly_hotspot_zoom`,
 *    and `flat_lay_glide`, validated via `ffprobe` as a playable H.264 MP4.
 */

import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { mkdir, readFile, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import {
  analyzeAppDeep,
  applyScreenPatchRectsRgb24,
  blendExtraTransitionRgb24,
  computeOverlayAnimState,
  computeShotStep1CacheKey,
  computeStep2CacheKey,
  critiqueScene,
  CUSTOM_TRANSITION_TYPES,
  evaluateExtraCameraMotion,
  EXTRA_MOTION_PRESETS,
  EXTRA_TRANSITION_TYPES,
  isCustomTransitionType,
  isExtraMotionPreset,
  isExtraTransitionType,
  listMotionPresets,
  normalizeScene,
  openRawVideoReadPipe,
  projectSceneCheckpoints,
  renderCustomTransitionFrame,
  renderPreview,
  renderVideo,
  resolveRuntimeConfig,
  screenPatchRectSchema,
  shotTransitionTypeSchema,
} from "../dist/index.js";

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PKG_ROOT = path.resolve(__dirname, "..");
const CLI_PATH = path.join(PKG_ROOT, "dist", "cli.js");

function resolveWorkDir() {
  const envCache = process.env.VITA_CACHE_DIR?.trim();
  if (envCache) {
    return path.resolve(envCache, "..", "v31-integration-work");
  }
  return path.join(os.tmpdir(), `vita-v31-integration-${process.pid}-${Date.now()}`);
}

/**
 * Generates a deterministic synthetic 2-second 360x780 @ 15fps H.264 app recording MP4 with:
 * - Clean dark-navy status bar [18, 26, 42] along v in [0, 0.08]
 * - Vivid red iOS recording pill [236, 36, 36] at top-left u in [0.04, 0.24], v in [0.015, 0.055]
 * - Clean slate app body with cards + localized button highlight change at t=0.6s..1.2s
 */
async function generateSyntheticAppClipWithRedPill(outMp4Path, width = 360, height = 780, fps = 15, durationSec = 2.0) {
  const totalFrames = Math.round(durationSec * fps);
  const args = [
    "-y", "-v", "error",
    "-f", "rawvideo", "-pix_fmt", "rgb24",
    "-s", `${width}x${height}`, "-r", String(fps),
    "-i", "pipe:0",
    "-c:v", "libx264", "-preset", "ultrafast", "-crf", "16",
    "-pix_fmt", "yuv420p", "-movflags", "+faststart",
    outMp4Path,
  ];
  const proc = spawn("ffmpeg", args, { stdio: ["pipe", "ignore", "pipe"] });
  let stderr = "";
  proc.stderr?.on("data", (chunk) => { stderr += chunk.toString("utf8"); });
  const done = new Promise((resolve, reject) => {
    proc.on("error", reject);
    proc.on("close", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`ffmpeg synthetic clip failed (${code}): ${stderr.trim()}`));
    });
  });

  const frameBuf = Buffer.alloc(width * height * 3);
  const statusH = Math.round(height * 0.085);
  const pillX0 = Math.round(width * 0.04);
  const pillX1 = Math.round(width * 0.24);
  const pillY0 = Math.round(height * 0.016);
  const pillY1 = Math.round(height * 0.054);

  const btnX0 = Math.round(width * 0.30);
  const btnX1 = Math.round(width * 0.70);
  const btnY0 = Math.round(height * 0.44);
  const btnY1 = Math.round(height * 0.56);

  for (let f = 0; f < totalFrames; f++) {
    const t = f / fps;
    const btnActive = t >= 0.6 && t <= 1.3;
    for (let y = 0; y < height; y++) {
      const rowOff = y * width;
      for (let x = 0; x < width; x++) {
        let r = 242;
        let g = 246;
        let b = 252;
        if (y < statusH) {
          r = 18; g = 26; b = 42;
          if (x >= pillX0 && x < pillX1 && y >= pillY0 && y < pillY1) {
            r = 238; g = 32; b = 32;
          }
        } else if (x >= btnX0 && x < btnX1 && y >= btnY0 && y < btnY1) {
          if (btnActive) {
            r = 16; g = 185; b = 129;
          } else {
            r = 34; g = 54; b = 88;
          }
        } else if (y > Math.round(height * 0.14) && y < Math.round(height * 0.34) && x > Math.round(width * 0.08) && x < Math.round(width * 0.92)) {
          r = 220; g = 232; b = 246;
        }
        const off = (rowOff + x) * 3;
        frameBuf[off] = r;
        frameBuf[off + 1] = g;
        frameBuf[off + 2] = b;
      }
    }
    if (!proc.stdin.write(Buffer.from(frameBuf))) {
      await new Promise((resolve) => proc.stdin.once("drain", resolve));
    }
  }
  proc.stdin.end();
  await done;
}

async function runFfprobe(mp4Path) {
  const { stdout } = await execFileAsync("ffprobe", [
    "-v", "error",
    "-print_format", "json",
    "-show_format",
    "-show_streams",
    mp4Path,
  ]);
  return JSON.parse(stdout);
}

function buildV31CommercialScene(screenClipPath, resolution, fps) {
  const isCompact = resolution.width < 600;
  return {
    schemaVersion: "2.0",
    resolution,
    fps,
    safeZone: "none",
    typographyPreset: "editorial_clean",
    background: {
      type: "radial_gradient",
      innerRgb: [58, 78, 112],
      outerRgb: [20, 28, 46],
      centerX: 0.5,
      centerY: 0.56,
      radius: 0.85,
    },
    lighting: { preset: "dramatic_rim" },
    screenClip: { path: screenClipPath, keepAudio: false },
    shots: [
      {
        id: "s1_hook",
        kind: "device",
        durationSec: 1.4,
        viewport: { centerX: 0.5, centerY: 0.58, heightRatio: 0.58 },
        motion: { preset: "whip_orbit_reveal", floatAmplitude: 0.002 },
        screenPatchRects: [
          { u: 0.025, v: 0.008, w: 0.23, h: 0.056, mode: "edge_sample", featherPx: 2 },
        ],
      },
      {
        id: "s2_hotspot",
        kind: "device",
        durationSec: 1.4,
        viewport: { centerX: 0.5, centerY: 0.58, heightRatio: 0.62 },
        focusRect: [0.30, 0.44, 0.40, 0.14],
        motion: { preset: "dolly_hotspot_zoom", floatAmplitude: 0.001 },
        screenPatchRects: [
          { u: 0.025, v: 0.008, w: 0.23, h: 0.056, mode: "edge_sample", featherPx: 2 },
        ],
        transitionIn: {
          type: "diagonal_wipe",
          durationSec: 0.35,
          angleDeg: 24,
          bandWidthPx: isCompact ? 16 : 42,
          colorRgb: [16, 185, 129],
          accentRgb: [255, 255, 255],
        },
      },
      {
        id: "s3_metric",
        kind: "graphic",
        durationSec: 1.4,
        background: {
          type: "linear_gradient",
          topRgb: [10, 16, 30],
          bottomRgb: [22, 34, 58],
        },
        transitionIn: {
          type: "split_curtain_h",
          durationSec: 0.35,
          seamWidthPx: isCompact ? 3 : 6,
          seamRgb: [16, 185, 129],
        },
      },
      {
        id: "s4_glide",
        kind: "device",
        durationSec: 1.2,
        viewport: { centerX: 0.5, centerY: 0.54, heightRatio: 0.68 },
        motion: { preset: "flat_lay_glide", floatAmplitude: 0.001 },
        screenPatchRects: [
          { u: 0.025, v: 0.008, w: 0.23, h: 0.056, mode: "edge_sample", featherPx: 2 },
        ],
        transitionIn: {
          type: "light_sweep",
          durationSec: 0.35,
          angleDeg: 18,
          lightColorRgb: [215, 240, 255],
          intensity: 0.9,
        },
      },
    ],
    overlays: [
      {
        id: "ov_hook_title",
        kind: "headline",
        shotId: "s1_hook",
        slot: "top_safe",
        text: "Đặt *chuyến đi* ngay",
        fontSizePx: 64,
        lineHeight: 1.28,
        colorRgb: [248, 250, 252],
        accentRgb: [250, 204, 21],
        enterAnimation: "highlight_sweep",
        enterDurationSec: 0.5,
        highlightSweep: {
          highlightRgb: [250, 204, 21],
          direction: "left_to_right",
          padXPx: 8,
          padYPx: 4,
          radiusPx: 8,
        },
      },
      {
        id: "ov_hook_beacon",
        kind: "pulse_beacon",
        shotId: "s1_hook",
        screenUv: [0.5, 0.50],
        colorRgb: [16, 185, 129],
        pulseBeacon: {
          coreRadiusPx: 10,
          maxRadiusPx: 64,
          ringCount: 3,
        },
      },
      {
        id: "ov_hook_route",
        kind: "route_trace",
        shotId: "s1_hook",
        colorRgb: [56, 189, 248],
        accentRgb: [255, 255, 255],
        routeTrace: {
          waypointsUv: [[0.25, 0.30], [0.50, 0.50], [0.76, 0.68]],
          lineStyle: "dashed",
          curveMode: "bezier",
          lineWidthPx: 5,
          glowBlurPx: 10,
        },
      },
      {
        id: "ov_s2_lens",
        kind: "lens_magnifier",
        shotId: "s2_hotspot",
        enterDurationSec: 0.4,
        lensMagnifier: {
          sourceUvRect: [0.34, 0.45, 0.32, 0.12],
          anchor: { xRatio: 0.72, yRatio: 0.24 },
          radiusPx: 92,
          zoomFactor: 2.0,
          shape: "circle",
          rimColorRgb: [255, 255, 255],
          accentRgb: [16, 185, 129],
          showConnector: true,
        },
      },
      {
        id: "ov_s2_callout",
        kind: "callout_pointer",
        shotId: "s2_hotspot",
        enterDurationSec: 0.5,
        calloutPointer: {
          title: "Điểm đón chuẩn",
          subtitle: "Định vị tức thì",
          targetUv: [0.50, 0.50],
          cardAnchor: { xRatio: 0.34, yRatio: 0.16 },
          lineStyle: "elbow",
          cardFillRgb: [255, 255, 255],
          titleColorRgb: [15, 23, 42],
          subtitleColorRgb: [51, 65, 85],
          accentRgb: [16, 185, 129],
          lineColorRgb: [248, 250, 252],
          anchorColorRgb: [16, 185, 129],
        },
      },
      {
        id: "ov_s3_curtain_title",
        kind: "headline",
        shotId: "s3_metric",
        slot: "top_safe",
        text: "Nhanh hơn *mỗi ngày*",
        fontSizePx: 66,
        lineHeight: 1.28,
        colorRgb: [248, 250, 252],
        accentRgb: [52, 211, 153],
        enterAnimation: "split_curtain",
        enterDurationSec: 0.5,
        splitCurtain: {
          direction: "center_h",
          lineStaggerSec: 0.08,
        },
      },
      {
        id: "ov_s3_odometer",
        kind: "counter",
        shotId: "s3_metric",
        slot: "center",
        fontSizePx: 108,
        colorRgb: [248, 250, 252],
        counter: {
          from: 0,
          to: 1280,
          decimals: 0,
          suffix: "+",
          unit: "chuyến xe",
          countDurationSec: 0.9,
          style: "odometer_roll",
          odometer: { rollCycles: 1 },
        },
      },
    ],
  };
}

function testSchemaExportsAndCacheKeys() {
  // 1. Transition & motion constants + backward compatibility
  assert.equal(CUSTOM_TRANSITION_TYPES.length, 5, "CUSTOM_TRANSITION_TYPES must stay length 5 for v3 parity");
  assert.equal(EXTRA_TRANSITION_TYPES.length, 5, "EXTRA_TRANSITION_TYPES must have 5 extra transitions");
  for (const t of EXTRA_TRANSITION_TYPES) {
    assert.equal(isExtraTransitionType(t), true);
    assert.equal(isCustomTransitionType(t), false);
    assert.equal(shotTransitionTypeSchema.parse(t), t);
  }
  const allMotions = listMotionPresets();
  for (const m of EXTRA_MOTION_PRESETS) {
    assert.equal(isExtraMotionPreset(m), true);
    assert.ok(allMotions.includes(m), `listMotionPresets() must include ${m}`);
    const pose = evaluateExtraCameraMotion(m, { t: 0.5 });
    assert.equal(pose.pos.length, 3);
    assert.equal(pose.rot.length, 3);
  }

  // 2. screenPatchRectSchema validation
  assert.throws(() => screenPatchRectSchema.parse({ u: 0.8, v: 0.1, w: 0.3, h: 0.1 }));
  assert.throws(() => screenPatchRectSchema.parse({ u: 0.1, v: 0.1, w: 0.2, h: 0.1, mode: "solid" }));
  const validPatch = screenPatchRectSchema.parse({ u: 0.04, v: 0.01, w: 0.2, h: 0.05 });
  assert.equal(validPatch.mode, "edge_sample");
  assert.equal(validPatch.featherPx, 2);

  // 3. Step-2 cache invalidation on screenPatchRects with ZERO Step-1 invalidation
  const baseScene = {
    schemaVersion: "2.0",
    resolution: { width: 360, height: 640 },
    fps: 15,
    shots: [{ id: "s1", durationSec: 1.0, motion: { preset: "whip_orbit_reveal" } }],
  };
  const patchedScene = {
    ...baseScene,
    shots: [
      {
        id: "s1",
        durationSec: 1.0,
        motion: { preset: "whip_orbit_reveal" },
        screenPatchRects: [{ u: 0.03, v: 0.01, w: 0.2, h: 0.05, mode: "edge_sample", featherPx: 2 }],
      },
    ],
  };
  const tBase = normalizeScene(baseScene);
  const tPatched = normalizeScene(patchedScene);
  const runtime = resolveRuntimeConfig();
  const s1Base = computeShotStep1CacheKey({
    modelBytesHash: "model-hash",
    hdrBytesHash: "hdr-hash",
    timeline: tBase,
    shot: tBase.shots[0],
    runtime,
  });
  const s1Patched = computeShotStep1CacheKey({
    modelBytesHash: "model-hash",
    hdrBytesHash: "hdr-hash",
    timeline: tPatched,
    shot: tPatched.shots[0],
    runtime,
  });
  assert.equal(s1Base, s1Patched, "screenPatchRects must NOT invalidate Step-1 cache key");

  const s2Base = computeStep2CacheKey({
    step1Keys: [s1Base],
    timeline: tBase,
    screenClipHashes: [],
    bgImageHashes: [],
    runtime,
  });
  const s2Patched = computeStep2CacheKey({
    step1Keys: [s1Patched],
    timeline: tPatched,
    screenClipHashes: [],
    bgImageHashes: [],
    runtime,
  });
  assert.notEqual(s2Base, s2Patched, "screenPatchRects MUST invalidate Step-2 cache key");

  // 4. Extra transition dispatch through renderCustomTransitionFrame & blendExtraTransitionRgb24
  const w = 48;
  const h = 48;
  const frameA = new Uint8Array(w * h * 3).fill(20);
  const frameB = new Uint8Array(w * h * 3).fill(220);
  for (const type of EXTRA_TRANSITION_TYPES) {
    const f0 = renderCustomTransitionFrame({ fromRgb24: frameA, toRgb24: frameB, width: w, height: h, progress: 0, config: { type } });
    const f1 = renderCustomTransitionFrame({ fromRgb24: frameA, toRgb24: frameB, width: w, height: h, progress: 1, config: { type } });
    const fMid = renderCustomTransitionFrame({ fromRgb24: frameA, toRgb24: frameB, width: w, height: h, progress: 0.5, config: { type } });
    const fDirect = blendExtraTransitionRgb24(frameA, frameB, w, h, 0.5, { type });
    assert.deepEqual(f0, frameA, `${type} t=0 boundary mismatch`);
    assert.deepEqual(f1, frameB, `${type} t=1 boundary mismatch`);
    assert.deepEqual(fMid, fDirect, `${type} renderCustomTransitionFrame must match blendExtraTransitionRgb24`);
  }

  // 5. Direct unit test of applyScreenPatchRectsRgb24 erasing a vivid red top-left pill
  const sw = 120;
  const sh = 200;
  const raw = Buffer.alloc(sw * sh * 3);
  for (let y = 0; y < sh; y++) {
    for (let x = 0; x < sw; x++) {
      const off = (y * sw + x) * 3;
      const inPill = x >= 6 && x < 30 && y >= 4 && y < 14;
      raw[off] = inPill ? 240 : 20;
      raw[off + 1] = inPill ? 30 : 28;
      raw[off + 2] = inPill ? 30 : 44;
    }
  }
  const patched = applyScreenPatchRectsRgb24(raw, sw, sh, [
    { u: 0.04, v: 0.015, w: 0.22, h: 0.06, mode: "edge_sample", featherPx: 2 },
  ]);
  for (let y = 4; y < 14; y++) {
    for (let x = 6; x < 30; x++) {
      const off = (y * sw + x) * 3;
      const rMinusG = patched[off] - patched[off + 1];
      assert.ok(rMinusG < 40, `Expected patched pill pixel (${x},${y}) R-G < 40, got ${rMinusG}`);
    }
  }
}

function testOverlayAnimStateKeys(scene) {
  const timeline = normalizeScene(scene);
  const { width, height } = timeline.resolution;
  const checkVaryingKey = (overlayId, t1, t2) => {
    const ov = timeline.overlays.find((o) => o.id === overlayId);
    assert.ok(ov, `Overlay ${overlayId} must exist in timeline`);
    const s1 = computeOverlayAnimState(ov, t1, width, height);
    const s2 = computeOverlayAnimState(ov, t2, width, height);
    assert.equal(s1.visible, true, `${overlayId} must be visible at t=${t1}`);
    assert.equal(s2.visible, true, `${overlayId} must be visible at t=${t2}`);
    assert.notEqual(s1.stateKey, s2.stateKey, `${overlayId} stateKey must vary smoothly across frames (${s1.stateKey})`);
  };
  const s1Start = timeline.shots[0].outputStartFrame / timeline.fps;
  const s2Start = timeline.shots[1].outputStartFrame / timeline.fps;
  const s3Start = timeline.shots[2].outputStartFrame / timeline.fps;

  checkVaryingKey("ov_hook_title", s1Start + 0.1, s1Start + 0.35);
  checkVaryingKey("ov_hook_beacon", s1Start + 0.2, s1Start + 0.7);
  checkVaryingKey("ov_hook_route", s1Start + 0.2, s1Start + 0.7);
  checkVaryingKey("ov_s2_lens", s2Start + 0.08, s2Start + 0.28);
  checkVaryingKey("ov_s2_callout", s2Start + 0.10, s2Start + 0.35);
  checkVaryingKey("ov_s3_curtain_title", s3Start + 0.10, s3Start + 0.35);
  checkVaryingKey("ov_s3_odometer", s3Start + 0.15, s3Start + 0.55);
}

async function testCritiqueRules(screenClipPath) {
  // 1. Positive strict critique on full 1080x1920 commercial scene (0 error, 0 warning)
  const hdScene = buildV31CommercialScene(screenClipPath, { width: 1080, height: 1920 }, 15);
  const hdReport = await critiqueScene({ scene: hdScene, strict: true });
  assert.equal(
    hdReport.errorCount,
    0,
    `Expected 0 critique errors on HD v3.1 scene, got: ${JSON.stringify(hdReport.issues)}`,
  );
  assert.equal(
    hdReport.warningCount,
    0,
    `Expected 0 critique warnings on HD v3.1 scene, got: ${JSON.stringify(hdReport.issues)}`,
  );
  assert.equal(hdReport.ok, true);

  // 2. Negative check: low-contrast callout_pointer card must raise LOW_TEXT_CONTRAST
  const badContrastScene = structuredClone(hdScene);
  const cp = badContrastScene.overlays.find((o) => o.id === "ov_s2_callout");
  cp.calloutPointer.cardFillRgb = [235, 238, 242];
  cp.calloutPointer.titleColorRgb = [215, 218, 222];
  const badContrastReport = await critiqueScene({ scene: badContrastScene });
  assert.ok(
    badContrastReport.issues.some((i) => i.code === "LOW_TEXT_CONTRAST" && i.overlayId === "ov_s2_callout"),
    `Expected LOW_TEXT_CONTRAST for low-contrast callout_pointer card, got: ${JSON.stringify(badContrastReport.issues)}`,
  );

  // 3. Negative check: callout_pointer inside tiktok bottom safe-zone chrome must raise SAFE_ZONE_VIOLATION
  const badSafeZoneScene = structuredClone(hdScene);
  badSafeZoneScene.safeZone = "tiktok";
  const cp2 = badSafeZoneScene.overlays.find((o) => o.id === "ov_s2_callout");
  cp2.calloutPointer.cardAnchor = { xRatio: 0.5, yRatio: 0.90 };
  const badSafeReport = await critiqueScene({ scene: badSafeZoneScene, safeZone: "tiktok" });
  assert.ok(
    badSafeReport.issues.some((i) => i.code === "SAFE_ZONE_VIOLATION" && i.overlayId === "ov_s2_callout"),
    `Expected SAFE_ZONE_VIOLATION for callout_pointer in tiktok bottom chrome, got: ${JSON.stringify(badSafeReport.issues)}`,
  );

  // 4. Negative check: tight Vietnamese lineHeight on highlight_sweep uppercase headline
  const tightVnScene = structuredClone(hdScene);
  const hl = tightVnScene.overlays.find((o) => o.id === "ov_hook_title");
  hl.text = "ĐẶT CHUYẾN ĐI\nNHANH HƠN NGAY";
  hl.lineHeight = 1.05;
  const tightVnReport = await critiqueScene({ scene: tightVnScene });
  assert.ok(
    tightVnReport.issues.some((i) => i.code === "TIGHT_VIETNAMESE_LINE_HEIGHT" && i.overlayId === "ov_hook_title"),
    `Expected TIGHT_VIETNAMESE_LINE_HEIGHT on highlight_sweep Vietnamese headline, got: ${JSON.stringify(tightVnReport.issues)}`,
  );
  return hdReport;
}

async function testCliAnalyzeAppDeep(screenClipPath, workDir) {
  const heatmapPath = path.join(workDir, "analyze-deep-heatmap.png");
  const { stdout } = await execFileAsync(process.execPath, [
    CLI_PATH,
    "analyze-app",
    screenClipPath,
    "--deep",
    "--heatmap",
    heatmapPath,
    "--interval",
    "0.25",
  ], { maxBuffer: 16 * 1024 * 1024 });
  const parsed = JSON.parse(stdout);
  assert.ok(Array.isArray(parsed.segments) && parsed.segments.length >= 1, "analyze-app --deep must return segments");
  assert.ok(
    Array.isArray(parsed.detectedStatusBarArtifacts) && parsed.detectedStatusBarArtifacts.length >= 1,
    `analyze-app --deep must detect synthetic red status-bar pill, got: ${JSON.stringify(parsed.detectedStatusBarArtifacts)}`,
  );
  assert.equal(parsed.detectedStatusBarArtifacts[0].kind, "recording_pill");
  const hmStat = await stat(heatmapPath);
  assert.ok(hmStat.isFile() && hmStat.size > 1000, "heatmap PNG must be written and non-empty");

  // Direct API parity check
  const direct = await analyzeAppDeep({ videoPath: screenClipPath, sampleIntervalSec: 0.25 });
  assert.equal(direct.detectedStatusBarArtifacts.length, parsed.detectedStatusBarArtifacts.length);
}

async function main() {
  const pkgJson = JSON.parse(await readFile(path.join(PKG_ROOT, "package.json"), "utf8"));
  const [major, minor, patch] = String(pkgJson.version).split("-")[0].split(".").map(Number);
  assert.ok(
    Number.isInteger(major) && Number.isInteger(minor) && Number.isInteger(patch) && (major > 3 || (major === 3 && minor >= 1)),
    `Expected package.json version >= 3.1.0, got ${pkgJson.version}`,
  );

  testSchemaExportsAndCacheKeys();

  const workDir = resolveWorkDir();
  const cacheDir = path.join(workDir, "render-cache");
  await mkdir(workDir, { recursive: true });

  try {
    const clipPath = path.join(workDir, "synthetic-app-red-pill.mp4");
    await generateSyntheticAppClipWithRedPill(clipPath);

    // CLI analyze-app --deep + heatmap
    await testCliAnalyzeAppDeep(clipPath, workDir);

    // Strict critique + negative critique assertions
    const hdReport = await testCritiqueRules(clipPath);

    // Full multi-shot 3D render at compact 360x640 @ 15fps
    const compactScene = buildV31CommercialScene(clipPath, { width: 360, height: 640 }, 15);
    testOverlayAnimStateKeys(compactScene);

    const compactCritique = await critiqueScene({
      scene: compactScene,
      strict: true,
      runtime: { minScreenPx: 100 },
    });
    assert.equal(compactCritique.errorCount, 0, `Compact scene critique errors: ${JSON.stringify(compactCritique.issues)}`);
    assert.equal(compactCritique.warningCount, 0, `Compact scene critique warnings: ${JSON.stringify(compactCritique.issues)}`);
    assert.equal(compactCritique.ok, true);

    const outMp4 = path.join(workDir, "v31-integration-output.mp4");
    const renderRes = await renderVideo({
      scene: compactScene,
      outputPath: outMp4,
      cacheDir,
    });
    assert.ok(renderRes.outputTotalFrames > 40, `Expected > 40 rendered frames, got ${renderRes.outputTotalFrames}`);

    // Verify valid playable H.264 MP4 via ffprobe
    const probe = await runFfprobe(outMp4);
    const vStream = probe.streams.find((s) => s.codec_type === "video");
    assert.ok(vStream, "ffprobe must detect video stream");
    assert.equal(vStream.codec_name, "h264");
    assert.equal(vStream.width, 360);
    assert.equal(vStream.height, 640);
    assert.ok(Number(probe.format.duration) > 3.0, `Expected duration > 3.0s, got ${probe.format.duration}`);

    // Verify red pill is actually erased in the rendered 3D frame (R - G < 40 in patched top-left screen bbox!)
    const timeline = normalizeScene(compactScene);
    const checkpoints = await projectSceneCheckpoints(timeline, { msaaSamples: 1 });
    const s1Checkpoint = checkpoints.find((c) => c.shotId === "s1_hook" && c.timeSec >= 0.65);
    assert.ok(s1Checkpoint && s1Checkpoint.screenVisible, "Shot 1 screen must be visible at settle checkpoint");

    // Decode rendered MP4 up to s1Checkpoint.outputFrameIndex and sample the top-left pill region on the projected 3D screen
    const targetFrameIdx = s1Checkpoint.outputFrameIndex;
    const reader = openRawVideoReadPipe(outMp4, 360, 640, 15);
    let renderedFrame = null;
    try {
      for (let f = 0; f <= targetFrameIdx; f++) {
        renderedFrame = await reader.nextFrame();
      }
    } finally {
      await reader.close();
    }
    assert.ok(renderedFrame, `Must decode rendered frame #${targetFrameIdx} from ${outMp4}`);

    // Compute pixel bounds of the top-left pill inside the projected 3D screen bbox (u=0.05..0.22, v=0.02..0.05)
    const sb = s1Checkpoint.screenBbox;
    const px0 = Math.max(0, Math.floor(sb.x + sb.width * 0.06));
    const px1 = Math.min(360, Math.ceil(sb.x + sb.width * 0.21));
    const py0 = Math.max(0, Math.floor(sb.y + sb.height * 0.02));
    const py1 = Math.min(640, Math.ceil(sb.y + sb.height * 0.048));
    assert.ok(px1 > px0 && py1 > py0, `Projected pill region must be non-empty (${px0}..${px1}, ${py0}..${py1})`);

    let maxPatchedRMinusG = -255;
    let sumPatchedRMinusG = 0;
    let sampledCount = 0;
    for (let y = py0; y < py1; y++) {
      for (let x = px0; x < px1; x++) {
        const off = (y * 360 + x) * 3;
        const diff = renderedFrame[off] - renderedFrame[off + 1];
        if (diff > maxPatchedRMinusG) maxPatchedRMinusG = diff;
        sumPatchedRMinusG += diff;
        sampledCount += 1;
      }
    }
    const meanPatchedRMinusG = sumPatchedRMinusG / Math.max(1, sampledCount);
    assert.ok(
      maxPatchedRMinusG < 40,
      `Patched red pill region in rendered MP4 frame #${targetFrameIdx} must have R - G < 40 everywhere (max=${maxPatchedRMinusG}, mean=${meanPatchedRMinusG.toFixed(1)})`,
    );

    // Control check: verify WITHOUT screenPatchRects the exact same frame DOES exhibit the vivid red pill!
    const unpatchedScene = structuredClone(compactScene);
    delete unpatchedScene.shots[0].screenPatchRects;
    const unpatchedPng = path.join(workDir, "control-unpatched.png");
    await renderPreview({
      scene: unpatchedScene,
      frameIndex: targetFrameIdx,
      transparent: false,
      outputPath: unpatchedPng,
    });
    const unpatchedReader = openRawVideoReadPipe(unpatchedPng, 360, 640, 1);
    let unpatchedFrame = null;
    try {
      unpatchedFrame = await unpatchedReader.nextFrame();
    } finally {
      await unpatchedReader.close();
    }
    assert.ok(unpatchedFrame, "Control unpatched preview frame must decode");
    let maxUnpatchedRMinusG = -255;
    for (let y = py0; y < py1; y++) {
      for (let x = px0; x < px1; x++) {
        const off = (y * 360 + x) * 3;
        const diff = unpatchedFrame[off] - unpatchedFrame[off + 1];
        if (diff > maxUnpatchedRMinusG) maxUnpatchedRMinusG = diff;
      }
    }
    assert.ok(
      maxUnpatchedRMinusG > 80,
      `Control unpatched frame must visibly show red pill (expected R - G > 80, got ${maxUnpatchedRMinusG})`,
    );

    console.log(
      JSON.stringify(
        {
          ok: true,
          version: pkgJson.version,
          renderedFrames: renderRes.outputTotalFrames,
          mp4Codec: vStream.codec_name,
          mp4DurationSec: Number(probe.format.duration),
          critiqueHd: { errors: hdReport.errorCount, warnings: hdReport.warningCount },
          redPillControlMaxRMinusG: maxUnpatchedRMinusG,
          redPillPatchedMaxRMinusG: maxPatchedRMinusG,
        },
        null,
        2,
      ),
    );
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.stack ?? err.message : String(err));
  process.exitCode = 1;
});
