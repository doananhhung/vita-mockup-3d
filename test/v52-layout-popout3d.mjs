#!/usr/bin/env node
/**
 * v5.2.0 Cohesive Layout, Critique Rules, True 3D Pop-out, Glass Pill & Text Gradient verification.
 *
 * Covers:
 * 1. 1080x1920 portrait layout cohesion (`eyebrow + headline + subheadline` in `top_safe`,
 *    `badge + headline + subheadline` in `bottom_safe`): measured rendered pixel gaps + `critique --strict`.
 * 2. Critique rules `EXCESSIVE_TEXT_STACK_GAP` and `TEXT_DEVICE_TOO_FAR` trigger with exact codes.
 * 3. Real `iphone-15-pro-max.glb` at yaw `+22deg` vs `-22deg`: true 3D `+Z` normal parallax
 *    (`dx > +4px` vs `dx < -4px`), `followPopoutId` lock error `< 2px`, `autoScreenDim`, and
 *    `thicknessMeters` side-extrusion bevel pixels.
 * 4. `badgeStyle: "glass_pill"` translucent fill + specular border and `textGradient` vertical RGB shift.
 */

import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { copyFile, mkdir, readFile, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";

import {
  createOverlayMeasurer,
  critiqueScene,
  measurePopoutBounds,
  normalizeScene,
  projectSceneCheckpoints,
  projectUvThroughPopout,
  renderPreview,
  renderUiPopout,
  resolveVisualDeviceVerticalBounds,
} from "../dist/index.js";

const execFileAsync = promisify(execFile);
const require = createRequire(import.meta.url);
const PKG_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

async function decodePngToRgb24(pngPath, width, height) {
  const { stdout } = await execFileAsync(
    "ffmpeg",
    ["-v", "error", "-i", pngPath, "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1"],
    { encoding: "buffer", maxBuffer: width * height * 3 + 4096 },
  );
  assert.equal(stdout.byteLength, width * height * 3);
  return stdout;
}

function rowBands(rgb, w, h, x0, x1, bgRgb, thresh = 18) {
  const bands = [];
  let inBand = false;
  let start = 0;
  for (let y = 0; y < h; y++) {
    let active = false;
    const rowOff = y * w;
    for (let x = x0; x < x1; x += 2) {
      const o = (rowOff + x) * 3;
      const d =
        Math.abs(rgb[o] - bgRgb[0]) +
        Math.abs(rgb[o + 1] - bgRgb[1]) +
        Math.abs(rgb[o + 2] - bgRgb[2]);
      if (d > thresh) {
        active = true;
        break;
      }
    }
    if (active && !inBand) {
      inBand = true;
      start = y;
    } else if (!active && inBand) {
      inBand = false;
      bands.push([start, y - 1]);
    }
  }
  if (inBand) bands.push([start, h - 1]);
  return bands;
}

function loadCanvas() {
  return require("@napi-rs/canvas");
}

async function testPortraitLayoutCohesion(tmpDir) {
  const W = 1080;
  const H = 1920;
  const bg = [10, 14, 24];
  const screenPng = path.join(tmpDir, "clean-screen.png");
  await execFileAsync("ffmpeg", [
    "-y", "-v", "error",
    "-f", "lavfi", "-i", "color=c=0x16243A:s=360x780:d=1",
    "-vf", "drawbox=x=24:y=60:w=312:h=160:color=0x224466:t=fill,drawbox=x=24:y=260:w=312:h=220:color=0x1C3A5C:t=fill",
    "-frames:v", "1",
    screenPng,
  ]);

  const baseScene = {
    schemaVersion: "2.0",
    resolution: { width: W, height: H },
    fps: 30,
    background: { type: "radial_gradient", innerRgb: [58, 76, 110], outerRgb: [14, 20, 34] },
    lighting: { preset: "dramatic_rim" },
    shots: [
      {
        id: "top_shot",
        kind: "device",
        durationSec: 2.0,
        framing: "bottom_peek",
        motion: { preset: "gentle_float", yawStartDeg: 0, yawEndDeg: 0, floatAmplitude: 0 },
        screenSegment: { path: screenPng, startSec: 0, holdEndFrame: true, keepAudio: false },
      },
      {
        id: "bot_shot",
        kind: "device",
        durationSec: 2.0,
        framing: "top_heavy",
        motion: { preset: "rise_in", yawStartDeg: 0, yawEndDeg: 0, floatAmplitude: 0 },
        screenSegment: { path: screenPng, startSec: 0, holdEndFrame: true, keepAudio: false },
      },
      {
        id: "breath",
        kind: "graphic",
        durationSec: 1.5,
        background: { type: "solid", rgb: [18, 22, 34] },
      },
    ],
    overlays: [
      {
        id: "ey1",
        kind: "eyebrow",
        shotId: "top_shot",
        slot: "top_safe",
        text: "TINH NANG MOI",
        colorRgb: [120, 220, 255],
        fontSizePx: 30,
        enterAnimation: "fade_up",
        exitAnimation: "none",
      },
      {
        id: "hl1",
        kind: "headline",
        shotId: "top_shot",
        slot: "top_safe",
        text: "Quan ly thong minh",
        colorRgb: [255, 255, 255],
        textGradient: { topRgb: [255, 255, 255], bottomRgb: [100, 215, 255] },
        fontSizePx: 76,
        enterAnimation: "fade_up",
        exitAnimation: "none",
      },
      {
        id: "sub1",
        kind: "subheadline",
        shotId: "top_shot",
        slot: "top_safe",
        text: "Toi uu moi thao tac",
        colorRgb: [200, 214, 232],
        fontSizePx: 38,
        enterAnimation: "fade_up",
        exitAnimation: "none",
      },
      {
        id: "bdg2",
        kind: "badge",
        shotId: "bot_shot",
        slot: "bottom_safe",
        text: "MOI 2026",
        badgeStyle: "glass_pill",
        paddingYPx: 18,
        paddingXPx: 28,
        colorRgb: [255, 255, 255],
        fontSizePx: 28,
        enterAnimation: "word_stagger",
        exitAnimation: "none",
      },
      {
        id: "hl2",
        kind: "headline",
        shotId: "bot_shot",
        slot: "bottom_safe",
        text: "Bao mat tuyet doi",
        colorRgb: [255, 255, 255],
        fontSizePx: 72,
        enterAnimation: "word_stagger",
        exitAnimation: "none",
      },
      {
        id: "sub2",
        kind: "subheadline",
        shotId: "bot_shot",
        slot: "bottom_safe",
        text: "Kiem soat tren mot man hinh",
        colorRgb: [200, 214, 232],
        fontSizePx: 36,
        enterAnimation: "word_stagger",
        exitAnimation: "none",
      },
    ],
  };

  const crit = await critiqueScene({ scene: baseScene, strict: true });
  assert.equal(
    crit.ok,
    true,
    `Expected strict critique ok on cohesive portrait scene, got issues: ${JSON.stringify(crit.issues, null, 2)}`,
  );

  // Render BOTH Shot 1 (settled text) and Shot 2 (settled text)
  const topPreviewPath = path.join(tmpDir, "portrait-cohesive-top.png");
  const botPreviewPath = path.join(tmpDir, "portrait-cohesive-bottom.png");
  await renderPreview({
    scene: baseScene,
    outputPath: topPreviewPath,
    frameIndex: 35,
    transparent: false,
    runtime: { msaaSamples: 1 },
  });
  await renderPreview({
    scene: baseScene,
    outputPath: botPreviewPath,
    frameIndex: 95,
    transparent: false,
    runtime: { msaaSamples: 1 },
  });
  const topRgb = await decodePngToRgb24(topPreviewPath, W, H);
  const botRgb = await decodePngToRgb24(botPreviewPath, W, H);
  const timeline = normalizeScene(baseScene);
  const cps = await projectSceneCheckpoints(timeline, { msaaSamples: 1 });
  const topCp = cps.find((c) => c.shotId === "top_shot");
  const botCp = cps.find((c) => c.shotId === "bot_shot");
  assert.ok(topCp && topCp.deviceBbox.height > 200);
  assert.ok(botCp && botCp.deviceBbox.height > 200);

  const unionShotBounds = (shotId, startSec, endSec) => {
    const list = cps.filter((c) => c.shotId === shotId);
    const devX0 = Math.min(...list.map((c) => c.deviceBbox.x));
    const devY0 = Math.min(...list.map((c) => c.deviceBbox.y));
    const devX1 = Math.max(...list.map((c) => c.deviceBbox.x + c.deviceBbox.width));
    const devY1 = Math.max(...list.map((c) => c.deviceBbox.y + c.deviceBbox.height));
    const scrX0 = Math.min(...list.map((c) => c.screenBbox.x));
    const scrY0 = Math.min(...list.map((c) => c.screenBbox.y));
    const scrX1 = Math.max(...list.map((c) => c.screenBbox.x + c.screenBbox.width));
    const scrY1 = Math.max(...list.map((c) => c.screenBbox.y + c.screenBbox.height));
    return {
      startSec,
      endSec,
      deviceBbox: { x: devX0, y: devY0, width: devX1 - devX0, height: devY1 - devY0 },
      screenBbox: { x: scrX0, y: scrY0, width: scrX1 - scrX0, height: scrY1 - scrY0 },
    };
  };
  const topWin = unionShotBounds("top_shot", 0, 2.0);
  const botWin = unionShotBounds("bot_shot", 2.0, 4.0);
  const measurer = await createOverlayMeasurer({
    width: W,
    height: H,
    overlays: timeline.overlays,
    layoutSafeZone: timeline.safeZone,
    shotDeviceBounds: [topWin, botWin],
  });
  const topRects = new Map(measurer.measureAtTime(35 / 30).map((r) => [r.overlay.id, r.rect]));
  const botRects = new Map(measurer.measureAtTime(95 / 30).map((r) => [r.overlay.id, r.rect]));

  const ey = topRects.get("ey1");
  const hl1 = topRects.get("hl1");
  const sub1 = topRects.get("sub1");
  const bdg2 = botRects.get("bdg2");
  const hl2 = botRects.get("hl2");
  assert.ok(ey && hl1 && sub1 && bdg2 && hl2, "Expected all measured overlay rects");

  const topVisual = resolveVisualDeviceVerticalBounds(topWin.deviceBbox, topWin.screenBbox);
  const botVisual = resolveVisualDeviceVerticalBounds(botWin.deviceBbox, botWin.screenBbox);
  const eyToHlGap = hl1.y - (ey.y + ey.height);
  const topToPhoneGap = topVisual.topY - (sub1.y + sub1.height);
  const bdgToHlGap = hl2.y - (bdg2.y + bdg2.height);
  const phoneToBottomGap = bdg2.y - botVisual.bottomY;

  assert.ok(eyToHlGap >= 0 && eyToHlGap <= 28, `Expected eyebrow->headline <= 28px, got ${eyToHlGap}`);
  assert.ok(topToPhoneGap >= 35 && topToPhoneGap <= 110, `Expected top_safe->phone in [35, 110]px, got ${topToPhoneGap}`);
  assert.ok(bdgToHlGap >= 0 && bdgToHlGap <= 32, `Expected badge->headline <= 32px, got ${bdgToHlGap}`);
  assert.ok(phoneToBottomGap >= 45 && phoneToBottomGap <= 120, `Expected phone->bottom_safe in [45, 120]px, got ${phoneToBottomGap}`);

  if (process.env.VITA_PROOF_DIR) {
    await mkdir(process.env.VITA_PROOF_DIR, { recursive: true });
    await copyFile(topPreviewPath, path.join(process.env.VITA_PROOF_DIR, "proof-cohesive-top.png"));
    await copyFile(botPreviewPath, path.join(process.env.VITA_PROOF_DIR, "proof-cohesive-bottom.png"));
  }

  // Confirm rendered PNG actually has high-contrast glyph pixels inside the measured overlay boxes
  const maxLumaInRect = (buf, rect) => {
    let hi = 0;
    const x0 = Math.max(0, rect.x);
    const y0 = Math.max(0, rect.y);
    const x1 = Math.min(W, rect.x + rect.width);
    const y1 = Math.min(H, rect.y + rect.height);
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) {
        const o = (y * W + x) * 3;
        const l = 0.2126 * buf[o] + 0.7152 * buf[o + 1] + 0.0722 * buf[o + 2];
        if (l > hi) hi = l;
      }
    }
    return hi;
  };
  assert.ok(maxLumaInRect(topRgb, ey) > 150 && maxLumaInRect(topRgb, hl1) > 180, "Expected visible top_safe text pixels");
  assert.ok(maxLumaInRect(botRgb, bdg2) > 150 && maxLumaInRect(botRgb, hl2) > 180, "Expected visible bottom_safe text pixels");

  console.log("[PASS] 1. 1080x1920 cohesive layout + critique strict OK:", JSON.stringify({
    eyToHlGap,
    topToPhoneGap,
    bdgToHlGap,
    phoneToBottomGap,
  }));

  return baseScene;
}

async function testCritiqueLayoutRules(baseScene) {
  const gapScene = structuredClone(baseScene);
  gapScene.overlays[0].offsetYPx = -100;
  gapScene.overlays[1].offsetYPx = 80;
  const gapCrit = await critiqueScene({ scene: gapScene, strict: false });
  assert.ok(
    gapCrit.issues.some((i) => i.code === "EXCESSIVE_TEXT_STACK_GAP"),
    `Expected EXCESSIVE_TEXT_STACK_GAP, got ${JSON.stringify(gapCrit.issues.map((i) => i.code))}`,
  );

  const farScene = structuredClone(baseScene);
  farScene.overlays[0].offsetYPx = -240;
  farScene.overlays[1].offsetYPx = -240;
  farScene.overlays[2].offsetYPx = -240;
  const farCrit = await critiqueScene({ scene: farScene, strict: false });
  assert.ok(
    farCrit.issues.some((i) => i.code === "TEXT_DEVICE_TOO_FAR"),
    `Expected TEXT_DEVICE_TOO_FAR, got ${JSON.stringify(farCrit.issues.map((i) => i.code))}`,
  );
  console.log("[PASS] 2. EXCESSIVE_TEXT_STACK_GAP and TEXT_DEVICE_TOO_FAR critique triggers verified");
}

function makeRichScreenRgb(w, h) {
  const buf = new Uint8Array(w * h * 3);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const o = (y * w + x) * 3;
      const inCard = y > h * 0.35 && y < h * 0.60 && x > w * 0.08 && x < w * 0.92;
      if (inCard) {
        buf[o] = 242;
        buf[o + 1] = 246;
        buf[o + 2] = 252;
      } else {
        buf[o] = 60 + ((x * 90) / w | 0);
        buf[o + 1] = 100 + ((y * 80) / h | 0);
        buf[o + 2] = 160;
      }
    }
  }
  return buf;
}

function meanLumaInRegion(imgData, w, x0, y0, x1, y1) {
  let sum = 0;
  let n = 0;
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const o = (y * w + x) * 4;
      sum += 0.2126 * imgData[o] + 0.7152 * imgData[o + 1] + 0.0722 * imgData[o + 2];
      n += 1;
    }
  }
  return sum / Math.max(1, n);
}

async function testTrue3DPopoutRealGlb(tmpDir) {
  const wasm = require(path.join(PKG_ROOT, "pkg", "vita_mockup_wasm.js"));
  const glbBytes = await readFile(path.join(PKG_ROOT, "assets", "models", "iphone-15-pro-max.glb"));
  const hdrBytes = await readFile(path.join(PKG_ROOT, "assets", "env", "studio.hdr"));
  const session = new wasm.MockupSession(glbBytes, hdrBytes);
  const W = 1080;
  const H = 1920;
  const setupJson = JSON.stringify({
    width: W,
    height: H,
    msaaSamples: 1,
    tileSize: 64,
    exposure: 1.0,
    toneMapping: "aces",
    materialMode: "realistic",
    shadowMode: "floating",
    shadowOpacity: 0.25,
    envIntensity: 1.0,
    envRotationDeg: 0,
  });

  const renderMetaForYaw = (yawDeg) => {
    const poseJson = JSON.stringify({
      devicePosition: [0, 0, 0],
      deviceRotationDeg: [-2, yawDeg, 0],
      deviceScale: 1.0,
      cameraPosition: [0, 0, 0.38],
      cameraTarget: [0, 0, 0],
      cameraFovDeg: 36,
    });
    const h = session.render_pass1_frame(setupJson, poseJson);
    try {
      const parsed = JSON.parse(h.meta_json);
      return {
        metaJson: h.meta_json,
        bodyRgba: h.body_rgba(),
        screenAlpha: h.screen_alpha(),
        glassSpec: h.glass_spec(),
        scr: parsed.screens[0],
      };
    } finally {
      h.free();
    }
  };

  try {
    const pos = renderMetaForYaw(22);
    const neg = renderMetaForYaw(-22);
    assert.equal(pos.scr.screen_to_px_clip.length, 9);
    assert.equal(pos.scr.normal_px_clip.length, 3);

    const screenRgb = makeRichScreenRgb(360, 780);
    const uvRect = [0.10, 0.36, 0.80, 0.22];

    const scPos = {
      deviceId: "main",
      visible: true,
      homographyPxToUv: pos.scr.homography_px_to_uv,
      screenToPxClip: pos.scr.screen_to_px_clip,
      normalPxClip: pos.scr.normal_px_clip,
      screenRgb,
      screenWidth: 360,
      screenHeight: 780,
    };
    const scNeg = {
      deviceId: "main",
      visible: true,
      homographyPxToUv: neg.scr.homography_px_to_uv,
      screenToPxClip: neg.scr.screen_to_px_clip,
      normalPxClip: neg.scr.normal_px_clip,
      screenRgb,
      screenWidth: 360,
      screenHeight: 780,
    };

    const basePos = measurePopoutBounds({
      screenContext: scPos,
      frameWidth: W,
      frameHeight: H,
      sourceUvRect: uvRect,
      mode: "perspective_match",
      popScale: 1.0,
      zLiftMeters: 0,
      progress: 1,
    });
    const liftPos = measurePopoutBounds({
      screenContext: scPos,
      frameWidth: W,
      frameHeight: H,
      sourceUvRect: uvRect,
      mode: "perspective_match",
      popScale: 1.0,
      zLiftMeters: 0.018,
      progress: 1,
    });
    const baseNeg = measurePopoutBounds({
      screenContext: scNeg,
      frameWidth: W,
      frameHeight: H,
      sourceUvRect: uvRect,
      mode: "perspective_match",
      popScale: 1.0,
      zLiftMeters: 0,
      progress: 1,
    });
    const liftNeg = measurePopoutBounds({
      screenContext: scNeg,
      frameWidth: W,
      frameHeight: H,
      sourceUvRect: uvRect,
      mode: "perspective_match",
      popScale: 1.0,
      zLiftMeters: 0.018,
      progress: 1,
    });
    const dxPos = (liftPos.x + liftPos.width * 0.5) - (basePos.x + basePos.width * 0.5);
    const dxNeg = (liftNeg.x + liftNeg.width * 0.5) - (baseNeg.x + baseNeg.width * 0.5);
    assert.ok(dxPos > 4, `Expected yaw +22deg +Z parallax dxPos > 4px, got ${dxPos.toFixed(2)}`);
    assert.ok(dxNeg < -4, `Expected yaw -22deg +Z parallax dxNeg < -4px, got ${dxNeg.toFixed(2)}`);

    // Verify followPopoutId target lock error < 2px against true 3D UV+Z projection and overlay measurer
    const tapUv = [0.5, 0.47];
    const popParams = {
      screenContext: scPos,
      frameWidth: W,
      frameHeight: H,
      sourceUvRect: uvRect,
      mode: "perspective_match",
      popScale: 1.0,
      zLiftMeters: 0.016,
      progress: 1,
    };
    const projectedTap = projectUvThroughPopout(popParams, tapUv);
    assert.ok(projectedTap);
    const m = pos.scr.screen_to_px_clip;
    const n = pos.scr.normal_px_clip;
    const qx = m[0] * tapUv[0] + m[1] * tapUv[1] + m[2] + 0.016 * n[0];
    const qy = m[3] * tapUv[0] + m[4] * tapUv[1] + m[5] + 0.016 * n[1];
    const qw = m[6] * tapUv[0] + m[7] * tapUv[1] + m[8] + 0.016 * n[2];
    const true3dX = qx / qw;
    const true3dY = qy / qw;
    const lockErr = Math.hypot(projectedTap[0] - true3dX, projectedTap[1] - true3dY);
    assert.ok(lockErr < 2.0, `Expected followPopoutId lock err < 2px vs true 3D projection, got ${lockErr.toFixed(2)}`);

    const followTl = normalizeScene({
      schemaVersion: "2.0",
      resolution: { width: W, height: H },
      fps: 30,
      shots: [{ id: "s1", kind: "graphic", durationSec: 1.0, background: { type: "solid", rgb: [10, 14, 24] } }],
      overlays: [
        {
          id: "pop_ref",
          kind: "ui_popout",
          shotId: "s1",
          localStartSec: 0,
          localEndSec: 1.0,
          enterAnimation: "none",
          exitAnimation: "none",
          uiPopout: { sourceUvRect: uvRect, mode: "perspective_match", popScale: 1.0, zLiftMeters: 0.016 },
        },
        {
          id: "tap_ref",
          kind: "tap_ripple",
          shotId: "s1",
          localStartSec: 0,
          localEndSec: 1.0,
          screenUv: tapUv,
          enterAnimation: "none",
          exitAnimation: "none",
          tapRipple: { followPopoutId: "pop_ref", radiusPx: 50, colorRgb: [0, 220, 200] },
        },
      ],
    });
    const followMeas = await createOverlayMeasurer({ width: W, height: H, overlays: followTl.overlays });
    const tapRect = followMeas.measureAtTime(0.5, [scPos]).find((r) => r.overlay.id === "tap_ref")?.rect;
    assert.ok(tapRect);
    const tapMeasErr = Math.hypot((tapRect.x + tapRect.width * 0.5) - true3dX, (tapRect.y + tapRect.height * 0.5) - true3dY);
    assert.ok(tapMeasErr < 2.0, `Expected tap_ripple measurer lock err < 2px, got ${tapMeasErr.toFixed(2)}`);

    // Verify autoScreenDim darkens background screen outside card + thicknessMeters renders bevel pixels
    const { createCanvas } = loadCanvas();
    const renderPop = (opts) => {
      const canvas = createCanvas(W, H);
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = "rgba(0,0,0,0)";
      ctx.fillRect(0, 0, W, H);
      renderUiPopout(ctx, {
        ...popParams,
        ...opts,
        elevationShadow: true,
        createOffscreenCanvas: (cw, ch) => createCanvas(cw, ch),
      });
      return { canvas, data: ctx.getImageData(0, 0, W, H).data };
    };

    const rFlat = renderPop({ thicknessMeters: 0, autoScreenDim: 0, sheenOpacity: 0 });
    const r3d = renderPop({ thicknessMeters: 0.006, autoScreenDim: 0.55, sheenOpacity: 0.2, sideEdgeRgb: [60, 80, 120] });

    // Count darkened screen pixels above the card (inside top screen area)
    const dimRegionAbove = { x0: 360, y0: 420, x1: 720, y1: 580 };
    let dimmedAlphaSum = 0;
    for (let y = dimRegionAbove.y0; y < dimRegionAbove.y1; y += 2) {
      for (let x = dimRegionAbove.x0; x < dimRegionAbove.x1; x += 2) {
        dimmedAlphaSum += r3d.data[(y * W + x) * 4 + 3];
      }
    }
    assert.ok(dimmedAlphaSum > 50000, `Expected autoScreenDim scrim alpha over top screen area, got ${dimmedAlphaSum}`);

    // Count visible extruded bevel diff pixels near the card edges
    let bevelDiffPixels = 0;
    const bx0 = Math.max(0, liftPos.x - 40);
    const by0 = Math.max(0, liftPos.y - 40);
    const bx1 = Math.min(W, liftPos.x + liftPos.width + 40);
    const by1 = Math.min(H, liftPos.y + liftPos.height + 40);
    for (let y = by0; y < by1; y++) {
      for (let x = bx0; x < bx1; x++) {
        const o = (y * W + x) * 4;
        if (r3d.data[o + 3] > 200 && rFlat.data[o + 3] < 40) {
          bevelDiffPixels += 1;
        }
      }
    }
    assert.ok(bevelDiffPixels > 200, `Expected visible extruded bevel pixels from thicknessMeters, got ${bevelDiffPixels}`);

    if (process.env.VITA_PROOF_DIR) {
      // Composite real phone + 3D popout for visual inspection
      const pass2Params = JSON.stringify({
        anisoMaxTaps: 4,
        glassReflectionIntensity: 0.35,
        background: { type: "solid", rgb: [10, 14, 24] },
        rgbaOutput: true,
      });
      const phoneRgba = wasm.composite_pass2_frame_v2(
        pos.metaJson,
        pos.bodyRgba,
        pos.screenAlpha,
        pos.glassSpec,
        screenRgb,
        360,
        780,
        undefined,
        pass2Params,
      );
      const outCanvas = createCanvas(W, H);
      const outCtx = outCanvas.getContext("2d");
      outCtx.fillStyle = "rgb(10, 14, 24)";
      outCtx.fillRect(0, 0, W, H);
      const pCanvas = createCanvas(W, H);
      const pCtx = pCanvas.getContext("2d");
      const pImg = pCtx.createImageData(W, H);
      pImg.data.set(phoneRgba);
      pCtx.putImageData(pImg, 0, 0);
      outCtx.drawImage(pCanvas, 0, 0);
      outCtx.drawImage(r3d.canvas, 0, 0);
      const { writeFile } = await import("node:fs/promises");
      await mkdir(process.env.VITA_PROOF_DIR, { recursive: true });
      await writeFile(path.join(process.env.VITA_PROOF_DIR, "proof-popout-3d.png"), outCanvas.toBuffer("image/png"));
    }

    console.log("[PASS] 3. Real GLB 3D +Z parallax, followPopoutId, autoScreenDim & bevel verified:", JSON.stringify({
      dxPos: +dxPos.toFixed(2),
      dxNeg: +dxNeg.toFixed(2),
      lockErr: +lockErr.toFixed(2),
      bevelDiffPixels,
    }));
  } finally {
    session.free();
  }
}

async function testGlassPillAndTextGradient() {
  const { createCanvas } = loadCanvas();
  const W = 800;
  const H = 600;
  const { createOverlaySession } = await import("../dist/index.js");
  const tl = normalizeScene({
    schemaVersion: "2.0",
    resolution: { width: W, height: H },
    fps: 30,
    shots: [{ id: "g1", kind: "graphic", durationSec: 1.0, background: { type: "solid", rgb: [12, 16, 26] } }],
    overlays: [
      {
        id: "gp",
        kind: "badge",
        shotId: "g1",
        slot: "center",
        text: "GLASS PILL",
        badgeStyle: "glass_pill",
        paddingYPx: 18,
        paddingXPx: 28,
        colorRgb: [255, 255, 255],
        fontSizePx: 30,
        enterAnimation: "none",
        exitAnimation: "none",
      },
      {
        id: "tg",
        kind: "headline",
        shotId: "g1",
        slot: "center",
        text: "GRADIENT",
        fontSizePx: 96,
        fontWeight: 800,
        colorRgb: [255, 255, 255],
        textGradient: { topRgb: [255, 240, 200], bottomRgb: [0, 180, 255] },
        enterAnimation: "none",
        exitAnimation: "none",
      },
    ],
  });
  const session = await createOverlaySession({ width: W, height: H, overlays: tl.overlays });
  const rgba = session.renderFrameRgba(0.5);
  assert.ok(rgba, "Expected rendered overlay RGBA");
  const measurer = await createOverlayMeasurer({ width: W, height: H, overlays: tl.overlays });
  const rects = new Map(measurer.measureAtTime(0.5).map((r) => [r.overlay.id, r.rect]));

  // glass_pill: expect translucent interior (0 < alpha < 245) and brighter border pixel near left edge
  const gpRect = rects.get("gp");
  assert.ok(gpRect);
  let foundTranslucent = false;
  let foundBrightBorder = false;
  const midX = Math.floor(gpRect.x + gpRect.width * 0.5);
  let topEdgeLum = 0;
  let interiorLum = 0;
  for (let y = gpRect.y; y < gpRect.y + gpRect.height; y++) {
    for (let x = gpRect.x; x < gpRect.x + gpRect.width; x++) {
      const o = (y * W + x) * 4;
      const a = rgba[o + 3];
      if (a > 100 && a < 210) foundTranslucent = true;
    }
  }
  for (let y = gpRect.y; y <= gpRect.y + 2; y++) {
    const o = (y * W + midX) * 4;
    topEdgeLum = Math.max(topEdgeLum, 0.2126 * rgba[o] + 0.7152 * rgba[o + 1] + 0.0722 * rgba[o + 2]);
  }
  for (let y = gpRect.y + 5; y <= gpRect.y + 7; y++) {
    const o = (y * W + midX) * 4;
    interiorLum = Math.max(interiorLum, 0.2126 * rgba[o] + 0.7152 * rgba[o + 1] + 0.0722 * rgba[o + 2]);
  }
  if (topEdgeLum > interiorLum + 35) foundBrightBorder = true;
  assert.ok(foundTranslucent, "Expected translucent interior pixels on glass_pill");
  assert.ok(
    foundBrightBorder,
    `Expected bright specular border pixels on glass_pill (topEdgeLum=${topEdgeLum.toFixed(1)}, interiorLum=${interiorLum.toFixed(1)})`,
  );

  // textGradient: compare top half vs bottom half average R - B delta of opaque glyph pixels
  const tgRect = rects.get("tg");
  assert.ok(tgRect);
  const midY = Math.floor(tgRect.y + tgRect.height * 0.5);
  let topRb = 0;
  let topN = 0;
  let botRb = 0;
  let botN = 0;
  for (let y = tgRect.y; y < tgRect.y + tgRect.height; y++) {
    for (let x = tgRect.x; x < tgRect.x + tgRect.width; x++) {
      const o = (y * W + x) * 4;
      if (rgba[o + 3] < 200) continue;
      const rb = rgba[o] - rgba[o + 2];
      if (y < midY) {
        topRb += rb;
        topN += 1;
      } else {
        botRb += rb;
        botN += 1;
      }
    }
  }
  assert.ok(topN > 20 && botN > 20, "Expected sufficient opaque glyph pixels in both halves");
  const topMean = topRb / topN;
  const botMean = botRb / botN;
  assert.ok(
    topMean - botMean > 40,
    `Expected strong vertical textGradient shift (top R-B=${topMean.toFixed(1)}, bot R-B=${botMean.toFixed(1)})`,
  );
  console.log("[PASS] 4. badgeStyle=glass_pill + textGradient verified:", JSON.stringify({
    topMeanRb: +topMean.toFixed(1),
    botMeanRb: +botMean.toFixed(1),
  }));
}

async function testAutoScreenDimZeroCornerBleed() {
  const wasm = require(path.join(PKG_ROOT, "pkg", "vita_mockup_wasm.js"));
  const glbBytes = await readFile(path.join(PKG_ROOT, "assets", "models", "iphone-15-pro-max.glb"));
  const hdrBytes = await readFile(path.join(PKG_ROOT, "assets", "env", "studio.hdr"));
  const session = new wasm.MockupSession(glbBytes, hdrBytes);
  const { createCanvas } = loadCanvas();
  const W = 1080;
  const H = 1920;
  const creamBg = [234, 219, 199];
  const setupJson = JSON.stringify({
    width: W,
    height: H,
    msaaSamples: 4,
    tileSize: 64,
    exposure: 1.0,
    toneMapping: "aces",
    materialMode: "realistic",
    shadowMode: "floating",
    shadowOpacity: 0.25,
    envIntensity: 1.0,
    envRotationDeg: 0,
  });
  const screenRgb = makeRichScreenRgb(360, 780);
  const uvRect = [0.18, 0.36, 0.64, 0.18];
  const poses = [
    { name: "coffee_hero_tilt", rot: [-3, -15, -3.5], cam: [0, 0, 0.38] },
    { name: "coffee_confirm_tilt", rot: [-4, 14, 3.5], cam: [0, 0, 0.38] },
    { name: "steep_yaw_35", rot: [0, 35, 0], cam: [0, 0, 0.38] },
    { name: "steep_pitch_roll", rot: [-28, 25, 10], cam: [0, 0, 0.38] },
  ];
  const summary = [];
  try {
    for (const pose of poses) {
      const poseJson = JSON.stringify({
        devicePosition: [0, 0, 0],
        deviceRotationDeg: pose.rot,
        deviceScale: 1.0,
        cameraPosition: pose.cam,
        cameraTarget: [0, 0, 0],
        cameraFovDeg: 36,
      });
      const h = session.render_pass1_frame(setupJson, poseJson);
      let meta;
      let bodyRgba;
      let screenAlpha;
      let glassSpec;
      let metaJson;
      try {
        metaJson = h.meta_json;
        meta = JSON.parse(metaJson);
        bodyRgba = h.body_rgba();
        screenAlpha = h.screen_alpha();
        glassSpec = h.glass_spec();
      } finally {
        h.free();
      }
      const scr = meta.screens[0];
      const bx = meta.bboxX;
      const by = meta.bboxY;
      const bw = meta.bboxW;
      const bh = meta.bboxH;
      const sc = {
        deviceId: "main",
        visible: true,
        homographyPxToUv: scr.homography_px_to_uv,
        screenToPxClip: scr.screen_to_px_clip,
        normalPxClip: scr.normal_px_clip,
        screenRgb,
        screenWidth: 360,
        screenHeight: 780,
      };
      const renderOverlay = (autoScreenDim) => {
        const c = createCanvas(W, H);
        const ctx = c.getContext("2d");
        renderUiPopout(ctx, {
          screenContext: sc,
          frameWidth: W,
          frameHeight: H,
          sourceUvRect: uvRect,
          mode: "perspective_match",
          popScale: 1.04,
          zLiftMeters: 0.018,
          thicknessMeters: 0,
          autoScreenDim,
          sheenOpacity: 0,
          elevationShadow: false,
          progress: 1,
          createOffscreenCanvas: (cw, ch) => createCanvas(cw, ch),
        });
        return { canvas: c, data: ctx.getImageData(0, 0, W, H).data };
      };
      const rNoDim = renderOverlay(0);
      const rDim = renderOverlay(0.4);

      let bgLeakPixels = 0;
      let screenExposedTotal = 0;
      let screenExposedDimmed = 0;
      for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
          const o = (y * W + x) * 4;
          const dimDelta = Math.abs(rDim.data[o + 3] - rNoDim.data[o + 3]);
          let bA = 0;
          let sA = 0;
          if (x >= bx && x < bx + bw && y >= by && y < by + bh) {
            const idx = (y - by) * bw + (x - bx);
            bA = bodyRgba[idx * 4 + 3];
            sA = screenAlpha[idx];
          }
          if (bA < 128 && sA < 128) {
            if (dimDelta > 0) bgLeakPixels += 1;
          } else if (sA > 200 && rNoDim.data[o + 3] === 0) {
            screenExposedTotal += 1;
            if (dimDelta > 0) screenExposedDimmed += 1;
          }
        }
      }
      const screenCoverage = screenExposedDimmed / Math.max(1, screenExposedTotal);
      assert.equal(
        bgLeakPixels,
        0,
        `Expected 0 autoScreenDim leaked background pixels for pose "${pose.name}", got ${bgLeakPixels}`,
      );
      assert.ok(
        screenCoverage >= 0.99,
        `Expected autoScreenDim screen coverage >= 0.99 for pose "${pose.name}", got ${(screenCoverage * 100).toFixed(2)}%`,
      );

      // Composite on bright cream background across all poses and confirm zero RGB deviation outside phone bezel
      const phoneRgba = wasm.composite_pass2_frame_v2(
        metaJson,
        bodyRgba,
        screenAlpha,
        glassSpec,
        screenRgb,
        360,
        780,
        undefined,
        JSON.stringify({
          anisoMaxTaps: 4,
          glassReflectionIntensity: 0.2,
          background: { type: "solid", rgb: creamBg },
          rgbaOutput: true,
        }),
      );
      const compositeWith = (overlayCanvas) => {
        const out = createCanvas(W, H);
        const octx = out.getContext("2d");
        const pCanvas = createCanvas(W, H);
        const pCtx = pCanvas.getContext("2d");
        const pImg = pCtx.createImageData(W, H);
        pImg.data.set(phoneRgba);
        pCtx.putImageData(pImg, 0, 0);
        octx.drawImage(pCanvas, 0, 0);
        octx.drawImage(overlayCanvas, 0, 0);
        return octx.getImageData(0, 0, W, H).data;
      };
      const compNoDim = compositeWith(rNoDim.canvas);
      const compDim = compositeWith(rDim.canvas);
      let creamDeviationPixels = 0;
      for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
          let bA = 0;
          let sA = 0;
          if (x >= bx && x < bx + bw && y >= by && y < by + bh) {
            const idx = (y - by) * bw + (x - bx);
            bA = bodyRgba[idx * 4 + 3];
            sA = screenAlpha[idx];
          }
          if (bA >= 128 || sA >= 128) continue;
          const o = (y * W + x) * 4;
          const diff =
            Math.abs(compDim[o] - compNoDim[o]) +
            Math.abs(compDim[o + 1] - compNoDim[o + 1]) +
            Math.abs(compDim[o + 2] - compNoDim[o + 2]);
          if (diff > 0) creamDeviationPixels += 1;
        }
      }
      assert.equal(
        creamDeviationPixels,
        0,
        `Expected 0 cream background RGB deviation outside bezel corners for pose "${pose.name}", got ${creamDeviationPixels}`,
      );

      summary.push({
        pose: pose.name,
        bgLeakPixels,
        screenCoveragePct: +(screenCoverage * 100).toFixed(2),
      });
    }
    console.log("[PASS] 5. autoScreenDim zero corner bleed verified on real GLB (MSAA 4x):", JSON.stringify(summary));
  } finally {
    session.free();
  }
}

async function testGlassPillAccentTintAndCritiqueParity() {
  const { createOverlaySession } = await import("../dist/index.js");
  const W = 800;
  const H = 400;
  const creamBg = [234, 219, 199];

  const makeScene = (badgeOverlay) => ({
    schemaVersion: "2.0",
    resolution: { width: W, height: H },
    fps: 30,
    shots: [{ id: "g1", kind: "graphic", durationSec: 1.0, background: { type: "solid", rgb: creamBg } }],
    overlays: [badgeOverlay],
  });

  const sampleInteriorRgba = async (badgeOverlay) => {
    const tl = normalizeScene(makeScene(badgeOverlay));
    const session = await createOverlaySession({ width: W, height: H, overlays: tl.overlays });
    const rgba = session.renderFrameRgba(0.5);
    assert.ok(rgba, "Expected rendered overlay RGBA");
    const measurer = await createOverlayMeasurer({ width: W, height: H, overlays: tl.overlays });
    const rect = measurer.measureAtTime(0.5).find((r) => r.overlay.id === badgeOverlay.id)?.rect;
    assert.ok(rect, `Expected measured rect for ${badgeOverlay.id}`);
    // Sample inside left padding zone (past rounded border, before glyph ink)
    const sampleY = Math.floor(rect.y + rect.height * 0.5);
    const samples = [];
    for (let dx = 10; dx <= Math.min(20, Math.floor(rect.width * 0.15)); dx++) {
      const x = rect.x + dx;
      const o = (sampleY * W + x) * 4;
      const a = rgba[o + 3];
      if (a > 80 && a < 230) {
        const af = a / 255;
        samples.push({
          rawR: rgba[o],
          rawG: rgba[o + 1],
          rawB: rgba[o + 2],
          rawA: a,
          compR: rgba[o] * af + creamBg[0] * (1 - af),
          compG: rgba[o + 1] * af + creamBg[1] * (1 - af),
          compB: rgba[o + 2] * af + creamBg[2] * (1 - af),
        });
      }
    }
    assert.ok(samples.length >= 3, `Expected interior translucent fill samples for ${badgeOverlay.id}, got ${samples.length}`);
    const avg = (k) => samples.reduce((s, p) => s + p[k], 0) / samples.length;
    return {
      rawR: avg("rawR"),
      rawG: avg("rawG"),
      rawB: avg("rawB"),
      rawA: avg("rawA"),
      compR: avg("compR"),
      compG: avg("compG"),
      compB: avg("compB"),
    };
  };

  // 1) Warm mahogany accentRgb without backdrop -> warm translucent pill + strict critique PASS
  const warmBadge = {
    id: "gp_warm",
    kind: "badge",
    shotId: "g1",
    slot: "center",
    text: "RANG MOI 48H",
    badgeStyle: "glass_pill",
    paddingXPx: 36,
    paddingYPx: 18,
    colorRgb: [255, 250, 244],
    accentRgb: [68, 28, 12],
    fontSizePx: 28,
    enterAnimation: "none",
    exitAnimation: "none",
  };
  const warmPx = await sampleInteriorRgba(warmBadge);
  assert.ok(
    warmPx.rawR > warmPx.rawB + 20,
    `Expected warm mahogany glass_pill fill (R > B + 20), got RGB(${warmPx.rawR.toFixed(1)}, ${warmPx.rawG.toFixed(1)}, ${warmPx.rawB.toFixed(1)})`,
  );
  const warmCrit = await critiqueScene({ scene: makeScene(warmBadge), strict: true });
  assert.equal(warmCrit.ok, true, `Expected warm glass_pill strict critique ok, got ${JSON.stringify(warmCrit.issues)}`);

  // 2) Adversarial parity: light accentRgb + light colorRgb without backdrop MUST fail LOW_TEXT_CONTRAST
  const lowContrastBadge = {
    id: "gp_low",
    kind: "badge",
    shotId: "g1",
    slot: "center",
    text: "CHU MO TREN NEN SANG",
    badgeStyle: "glass_pill",
    paddingXPx: 36,
    paddingYPx: 18,
    colorRgb: [255, 250, 244],
    accentRgb: [248, 240, 228],
    fontSizePx: 28,
    enterAnimation: "none",
    exitAnimation: "none",
  };
  const lowCrit = await critiqueScene({ scene: makeScene(lowContrastBadge), strict: false });
  assert.ok(
    lowCrit.issues.some((i) => i.code === "LOW_TEXT_CONTRAST" && i.overlayId === "gp_low"),
    `Expected LOW_TEXT_CONTRAST on light accentRgb + light ink glass_pill, got ${JSON.stringify(lowCrit.issues)}`,
  );

  // 3) Dark-ink default fallback (no accentRgb, no backdrop) -> raw light frosted glass RGB > 235 + strict critique PASS
  const darkInkBadge = {
    id: "gp_light_glass",
    kind: "badge",
    shotId: "g1",
    slot: "center",
    text: "DARK INK GLASS",
    badgeStyle: "glass_pill",
    paddingXPx: 36,
    paddingYPx: 18,
    colorRgb: [28, 18, 12],
    fontSizePx: 28,
    enterAnimation: "none",
    exitAnimation: "none",
  };
  const lightGlassPx = await sampleInteriorRgba(darkInkBadge);
  assert.ok(
    lightGlassPx.rawR > 235 && lightGlassPx.rawG > 235 && lightGlassPx.rawB > 235,
    `Expected light frosted glass raw fill RGB > 235, got RGB(${lightGlassPx.rawR.toFixed(1)}, ${lightGlassPx.rawG.toFixed(1)}, ${lightGlassPx.rawB.toFixed(1)})`,
  );
  const darkInkCrit = await critiqueScene({ scene: makeScene(darkInkBadge), strict: true });
  assert.equal(darkInkCrit.ok, true, `Expected dark-ink glass_pill strict critique ok, got ${JSON.stringify(darkInkCrit.issues)}`);

  // 3b) Explicit accentRgb === colorRgb MUST NOT be silently replaced by dark slate fallback
  const sameAccentBadge = {
    id: "gp_same_accent",
    kind: "badge",
    shotId: "g1",
    slot: "center",
    text: "TRANG TREN TRANG",
    badgeStyle: "glass_pill",
    paddingXPx: 36,
    paddingYPx: 18,
    colorRgb: [255, 250, 244],
    accentRgb: [255, 250, 244],
    fontSizePx: 28,
    enterAnimation: "none",
    exitAnimation: "none",
  };
  const sameAccentCrit = await critiqueScene({ scene: makeScene(sameAccentBadge), strict: false });
  assert.ok(
    sameAccentCrit.issues.some((i) => i.code === "LOW_TEXT_CONTRAST" && i.overlayId === "gp_same_accent"),
    `Expected LOW_TEXT_CONTRAST when accentRgb is explicitly equal to colorRgb, got ${JSON.stringify(sameAccentCrit.issues)}`,
  );

  // 3c) Low-opacity glass_pill on footage shot MUST NOT falsely treat tint as opaque
  const lowOpFootageTl = normalizeScene({
    schemaVersion: "2.0",
    resolution: { width: W, height: H },
    fps: 30,
    shots: [
      {
        id: "f1",
        kind: "footage",
        durationSec: 1.0,
        footage: { path: "dummy.mp4", startSec: 0, keepAudio: false },
      },
    ],
    overlays: [
      {
        id: "gp_footage_low_op",
        kind: "badge",
        shotId: "f1",
        slot: "center",
        text: "MO TREN VIDEO",
        badgeStyle: "glass_pill",
        colorRgb: [255, 255, 255],
        backdrop: { colorRgb: [10, 14, 24], opacity: 0.1 },
        fontSizePx: 28,
        enterAnimation: "none",
        exitAnimation: "none",
      },
    ],
  });
  const footageLowOpBadge = lowOpFootageTl.overlays[0];
  assert.equal(footageLowOpBadge.backdrop?.opacity, 0.1);
  // Check footage contrast path directly through critiqueScene using an existing file path or image bg guard
  const lowOpImageScene = {
    schemaVersion: "2.0",
    resolution: { width: W, height: H },
    fps: 30,
    shots: [
      {
        id: "img1",
        kind: "graphic",
        durationSec: 1.0,
        background: { type: "image", path: "nonexistent-bg.png" },
      },
    ],
    overlays: [
      {
        id: "gp_img_low_op",
        kind: "badge",
        shotId: "img1",
        slot: "center",
        text: "MO TREN ANH",
        badgeStyle: "glass_pill",
        colorRgb: [255, 255, 255],
        backdrop: { colorRgb: [10, 14, 24], opacity: 0.1 },
        fontSizePx: 28,
        enterAnimation: "none",
        exitAnimation: "none",
      },
    ],
  };
  const imgLowOpCrit = await critiqueScene({ scene: lowOpImageScene, strict: false });
  assert.ok(
    imgLowOpCrit.issues.some((i) => i.code === "LOW_TEXT_CONTRAST" && i.overlayId === "gp_img_low_op"),
    `Expected LOW_TEXT_CONTRAST warning on unverified image bg with 0.1-opacity glass_pill, got ${JSON.stringify(imgLowOpCrit.issues)}`,
  );

  // 4) Explicit backdrop still overrides accentRgb
  const explicitBackdropBadge = {
    id: "gp_explicit_bd",
    kind: "badge",
    shotId: "g1",
    slot: "center",
    text: "OVERRIDE TEST",
    badgeStyle: "glass_pill",
    paddingXPx: 36,
    paddingYPx: 18,
    colorRgb: [255, 255, 255],
    accentRgb: [180, 40, 20],
    backdrop: {
      colorRgb: [16, 48, 56],
      opacity: 0.68,
    },
    fontSizePx: 28,
    enterAnimation: "none",
    exitAnimation: "none",
  };
  const bdPx = await sampleInteriorRgba(explicitBackdropBadge);
  assert.ok(
    bdPx.rawB > bdPx.rawR,
    `Expected explicit backdrop [16,48,56] to override accentRgb [180,40,20] (B > R), got RGB(${bdPx.rawR.toFixed(1)}, ${bdPx.rawG.toFixed(1)}, ${bdPx.rawB.toFixed(1)})`,
  );

  console.log("[PASS] 6. glass_pill accentRgb tint & critique parity verified:", JSON.stringify({
    warmRawRgb: [Math.round(warmPx.rawR), Math.round(warmPx.rawG), Math.round(warmPx.rawB)],
    lightGlassCompRgb: [Math.round(lightGlassPx.compR), Math.round(lightGlassPx.compG), Math.round(lightGlassPx.compB)],
    explicitBackdropRawRgb: [Math.round(bdPx.rawR), Math.round(bdPx.rawG), Math.round(bdPx.rawB)],
  }));
}

async function main() {
  const tmpDir = path.join(os.tmpdir(), `vita-v52-layout-${process.pid}-${Date.now()}`);
  await mkdir(tmpDir, { recursive: true });
  try {
    const baseScene = await testPortraitLayoutCohesion(tmpDir);
    await testCritiqueLayoutRules(baseScene);
    await testTrue3DPopoutRealGlb(tmpDir);
    await testGlassPillAndTextGradient();
    await testAutoScreenDimZeroCornerBleed();
    await testGlassPillAccentTintAndCritiqueParity();
    console.log("v52-layout-popout3d ALL CHECKS PASSED");
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.stack ?? err.message : String(err));
  process.exit(1);
});
