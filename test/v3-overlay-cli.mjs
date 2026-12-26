#!/usr/bin/env node
/**
 * Verification suite for T6:
 * - OverlaySession.renderFrameRgba(t, screenContexts) wiring for ui_popout, tap_ripple,
 *   shockwave_ring, motion_asset (padlock, shield_check, external single/sequence)
 * - New text animation primitives: line_stagger, scale_implode, wordTimingsSec
 * - measureOverlayRectsAtTime non-crashing bounds for all v3 overlay kinds
 * - CLI `probe --image <png> --uv-grid --out <png>` and scene `probe --uv-grid`
 * - CLI `align-voice` (flat words[] + Whisper segments[].words[], Vietnamese diacritics)
 * - critiqueScene exemptions for v3 FX overlays and `kind: "footage"` choreography handling
 * - CLI `schema` output for all v3 primitives
 */

import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import {
  computeOverlayAnimState,
  computeRectHomography,
  createOverlaySession,
  critiqueScene,
  getCompactSchemaReference,
  invertMat3RowMajor,
  measureOverlayRectsAtTime,
  normalizeScene,
  probeSceneFrame,
  projectUvToPx,
  validateOverlayAssets,
  validateSceneAny,
} from "../dist/index.js";
import { alignVoiceToScene, normalizeAlignmentWord, parseTranscriptWords } from "../dist/visual.js";

const execFileAsync = promisify(execFile);
const require = createRequire(import.meta.url);
const { createCanvas, loadImage } = require("@napi-rs/canvas");
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, "..");
const CLI_PATH = path.join(ROOT_DIR, "dist", "cli.js");

function getPixelRgba(rgba, width, x, y) {
  const ix = Math.max(0, Math.min(width - 1, Math.round(x)));
  const iy = Math.max(0, Math.round(y));
  const off = (iy * width + ix) * 4;
  return [rgba[off], rgba[off + 1], rgba[off + 2], rgba[off + 3]];
}

function countAlphaInRect(rgba, width, height, x0, y0, x1, y1, minAlpha = 16) {
  const sx = Math.max(0, Math.floor(x0));
  const sy = Math.max(0, Math.floor(y0));
  const ex = Math.min(width, Math.ceil(x1));
  const ey = Math.min(height, Math.ceil(y1));
  let count = 0;
  for (let y = sy; y < ey; y++) {
    for (let x = sx; x < ex; x++) {
      if (rgba[(y * width + x) * 4 + 3] >= minAlpha) count++;
    }
  }
  return count;
}

function activeAlphaBbox(rgba, width, height, minAlpha = 20) {
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  let count = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (rgba[(y * width + x) * 4 + 3] >= minAlpha) {
        count++;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (count === 0) return { x: 0, y: 0, width: 0, height: 0, count: 0 };
  return { x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1, count };
}

function maxAlphaRadius(rgba, width, height, cx, cy, minAlpha = 10) {
  let maxR = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (rgba[(y * width + x) * 4 + 3] >= minAlpha) {
        const r = Math.hypot(x - cx, y - cy);
        if (r > maxR) maxR = r;
      }
    }
  }
  return maxR;
}

function countDiffPixels(a, b, threshold = 16) {
  assert.equal(a.length, b.length);
  let diff = 0;
  for (let i = 0; i < a.length; i += 4) {
    const d =
      Math.abs(a[i] - b[i]) +
      Math.abs(a[i + 1] - b[i + 1]) +
      Math.abs(a[i + 2] - b[i + 2]) +
      Math.abs(a[i + 3] - b[i + 3]);
    if (d >= threshold) diff++;
  }
  return diff;
}

function buildQuadrantScreenRgb(width, height, uvRect, flipColors = false) {
  const [u0, v0, uw, vh] = uvRect;
  const uMid = u0 + uw * 0.5;
  const vMid = v0 + vh * 0.5;
  const rgb = new Uint8Array(width * height * 3);
  for (let y = 0; y < height; y++) {
    const v = (y + 0.5) / height;
    for (let x = 0; x < width; x++) {
      const u = (x + 0.5) / width;
      let color = [20, 24, 34];
      if (u >= u0 && u <= u0 + uw && v >= v0 && v <= v0 + vh) {
        const right = u >= uMid;
        const bottom = v >= vMid;
        if (!flipColors) {
          if (!right && !bottom) color = [235, 45, 45];
          else if (right && !bottom) color = [35, 210, 70];
          else if (!right && bottom) color = [40, 110, 240];
          else color = [245, 200, 30];
        } else {
          if (!right && !bottom) color = [40, 205, 220];
          else if (right && !bottom) color = [225, 65, 210];
          else if (!right && bottom) color = [240, 145, 25];
          else color = [130, 80, 245];
        }
      }
      const off = (y * width + x) * 3;
      rgb[off] = color[0];
      rgb[off + 1] = color[1];
      rgb[off + 2] = color[2];
    }
  }
  return rgb;
}

async function writeSolidPng(filePath, width, height, rgb) {
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = `rgb(${rgb[0]}, ${rgb[1]}, ${rgb[2]})`;
  ctx.fillRect(0, 0, width, height);
  await writeFile(filePath, canvas.toBuffer("image/png"));
}

async function runCli(args) {
  return execFileAsync(process.execPath, [CLI_PATH, ...args], {
    cwd: ROOT_DIR,
    maxBuffer: 8 * 1024 * 1024,
  });
}

async function testUiPopoutAndCacheInvalidation() {
  const frameW = 600;
  const frameH = 800;
  const screenW = 240;
  const screenH = 400;
  const sourceUvRect = [0.12, 0.22, 0.76, 0.38];

  const screenQuad = [
    [150, 110],
    [455, 145],
    [480, 690],
    [125, 650],
  ];
  const uvToPx = computeRectHomography(
    [
      [0, 0],
      [1, 0],
      [1, 1],
      [0, 1],
    ],
    screenQuad,
  );
  assert.ok(uvToPx);
  const pxToUv = invertMat3RowMajor(uvToPx);
  assert.ok(pxToUv);

  const screenRgbA = buildQuadrantScreenRgb(screenW, screenH, sourceUvRect, false);
  const screenRgbB = buildQuadrantScreenRgb(screenW, screenH, sourceUvRect, true);

  // 1. perspective_match via OverlaySession
  const perspTimeline = normalizeScene({
    schemaVersion: "2.0",
    resolution: { width: frameW, height: frameH },
    shots: [{ id: "s1", kind: "graphic", durationSec: 2.0 }],
    overlays: [
      {
        id: "pop-persp",
        kind: "ui_popout",
        shotId: "s1",
        deviceId: "hero-phone",
        enterDurationSec: 0,
        exitDurationSec: 0,
        uiPopout: {
          sourceUvRect,
          mode: "perspective_match",
          popScale: 1.24,
          radiusPx: 14,
          borderRgb: [255, 255, 255],
          elevationShadow: true,
        },
      },
    ],
  });

  const perspSession = await createOverlaySession({
    width: frameW,
    height: frameH,
    overlays: perspTimeline.overlays,
  });

  // Backward-compatible 1-arg call without screenContexts does not crash
  const noCtxBuf = perspSession.renderFrameRgba(1.0);
  assert.ok(noCtxBuf && noCtxBuf.byteLength === frameW * frameH * 4);

  const ctxA = {
    deviceId: "hero-phone",
    homographyPxToUv: pxToUv,
    visible: true,
    screenRgb: screenRgbA,
    screenWidth: screenW,
    screenHeight: screenH,
  };
  const perspRgbaA = Buffer.from(perspSession.renderFrameRgba(1.0, [ctxA]));
  const perspBox = activeAlphaBbox(perspRgbaA, frameW, frameH, 200);
  assert.ok(perspBox.count > 15000, `Expected substantial perspective popout pixels, got ${perspBox.count}`);

  // Sample TL quadrant inside projected popped card -> should match Red [235, 45, 45]
  const tlPx = projectUvToPx(uvToPx, sourceUvRect[0] + sourceUvRect[2] * 0.25, sourceUvRect[1] + sourceUvRect[3] * 0.25);
  const brPx = projectUvToPx(uvToPx, sourceUvRect[0] + sourceUvRect[2] * 0.75, sourceUvRect[1] + sourceUvRect[3] * 0.75);
  assert.ok(tlPx && brPx);
  const tlSample = getPixelRgba(perspRgbaA, frameW, tlPx[0], tlPx[1]);
  const brSample = getPixelRgba(perspRgbaA, frameW, brPx[0], brPx[1]);
  assert.ok(tlSample[0] > 200 && tlSample[1] < 80 && tlSample[3] > 230, `Expected red TL quadrant, got ${tlSample}`);
  assert.ok(brSample[0] > 210 && brSample[1] > 170 && brSample[2] < 70 && brSample[3] > 230, `Expected gold BR quadrant, got ${brSample}`);

  // Cache invalidation at SAME timestamp when screenRgb changes
  const ctxB = { ...ctxA, screenRgb: screenRgbB };
  const perspRgbaB = Buffer.from(perspSession.renderFrameRgba(1.0, [ctxB]));
  const pixelDiffRgb = countDiffPixels(perspRgbaA, perspRgbaB, 40);
  assert.ok(pixelDiffRgb > 10000, `Expected cache invalidation on screenRgb change, diff=${pixelDiffRgb}`);
  const tlSampleB = getPixelRgba(perspRgbaB, frameW, tlPx[0], tlPx[1]);
  assert.ok(tlSampleB[0] < 80 && tlSampleB[1] > 170 && tlSampleB[2] > 180, `Expected cyan TL quadrant after swap, got ${tlSampleB}`);

  // Cache invalidation at SAME timestamp when homography shifts
  const shiftedQuad = screenQuad.map(([x, y]) => [x + 40, y - 30]);
  const shiftedUvToPx = computeRectHomography(
    [
      [0, 0],
      [1, 0],
      [1, 1],
      [0, 1],
    ],
    shiftedQuad,
  );
  const shiftedPxToUv = invertMat3RowMajor(shiftedUvToPx);
  const ctxShifted = { ...ctxA, homographyPxToUv: shiftedPxToUv };
  const perspRgbaShift = Buffer.from(perspSession.renderFrameRgba(1.0, [ctxShifted]));
  const pixelDiffH = countDiffPixels(perspRgbaA, perspRgbaShift, 40);
  assert.ok(pixelDiffH > 5000, `Expected cache invalidation on homography change, diff=${pixelDiffH}`);

  // 2. flatten_overflow via OverlaySession
  const flatTimeline = normalizeScene({
    schemaVersion: "2.0",
    resolution: { width: frameW, height: frameH },
    shots: [{ id: "s1", kind: "graphic", durationSec: 2.0 }],
    overlays: [
      {
        id: "pop-flat",
        kind: "ui_popout",
        shotId: "s1",
        enterDurationSec: 0,
        exitDurationSec: 0,
        uiPopout: {
          sourceUvRect,
          mode: "flatten_overflow",
          widthRatio: 0.72,
          radiusPx: 18,
          anchorPx: [300, 420],
          glowRgb: [56, 189, 248],
        },
      },
    ],
  });
  const flatSession = await createOverlaySession({
    width: frameW,
    height: frameH,
    overlays: flatTimeline.overlays,
  });
  const flatRgba = Buffer.from(flatSession.renderFrameRgba(1.0, [ctxA]));
  const flatBox = activeAlphaBbox(flatRgba, frameW, frameH, 220);
  assert.ok(flatBox.width >= Math.round(frameW * 0.68), `Expected flatten_overflow width ~72% frame, got ${flatBox.width}`);
  const flatTl = getPixelRgba(flatRgba, frameW, flatBox.x + flatBox.width * 0.25, flatBox.y + flatBox.height * 0.25);
  const flatTr = getPixelRgba(flatRgba, frameW, flatBox.x + flatBox.width * 0.75, flatBox.y + flatBox.height * 0.25);
  assert.ok(flatTl[0] > 200 && flatTl[1] < 80, `Expected red TL on flatten_overflow, got ${flatTl}`);
  assert.ok(flatTr[1] > 180 && flatTr[0] < 80, `Expected green TR on flatten_overflow, got ${flatTr}`);
}

async function testMicroFxAndMotionAssets(tmpDir) {
  const frameW = 540;
  const frameH = 960;

  const screenQuad = [
    [110, 140],
    [430, 160],
    [440, 820],
    [100, 800],
  ];
  const uvToPx = computeRectHomography(
    [
      [0, 0],
      [1, 0],
      [1, 1],
      [0, 1],
    ],
    screenQuad,
  );
  const pxToUv = invertMat3RowMajor(uvToPx);
  const screenCtx = {
    deviceId: "primary",
    homographyPxToUv: pxToUv,
    visible: true,
    screenWidth: 200,
    screenHeight: 400,
  };

  // 1. tap_ripple projected at screenUv [0.6, 0.4]
  const tapUv = [0.6, 0.4];
  const tapTargetPx = projectUvToPx(uvToPx, tapUv[0], tapUv[1]);
  assert.ok(tapTargetPx);
  const tapTl = normalizeScene({
    schemaVersion: "2.0",
    resolution: { width: frameW, height: frameH },
    shots: [{ id: "s1", kind: "graphic", durationSec: 1.0 }],
    overlays: [
      {
        id: "tap-1",
        kind: "tap_ripple",
        shotId: "s1",
        deviceId: "primary",
        screenUv: tapUv,
        tapRipple: { radiusPx: 110, colorRgb: [56, 189, 248], ringCount: 2, opacity: 0.95 },
      },
    ],
  });
  const tapSession = await createOverlaySession({ width: frameW, height: frameH, overlays: tapTl.overlays });
  const tapEarly = Buffer.from(tapSession.renderFrameRgba(0.12, [screenCtx]));
  const tapMid = Buffer.from(tapSession.renderFrameRgba(0.62, [screenCtx]));
  const tapEarlyR = maxAlphaRadius(tapEarly, frameW, frameH, tapTargetPx[0], tapTargetPx[1], 12);
  const tapMidR = maxAlphaRadius(tapMid, frameW, frameH, tapTargetPx[0], tapTargetPx[1], 12);
  assert.ok(tapEarlyR > 8 && tapMidR > tapEarlyR * 1.25, `Expected tap_ripple expansion (${tapEarlyR.toFixed(1)} -> ${tapMidR.toFixed(1)})`);

  // 2. shockwave_ring expanding via anchor
  const swTl = normalizeScene({
    schemaVersion: "2.0",
    resolution: { width: frameW, height: frameH },
    shots: [{ id: "s1", kind: "graphic", durationSec: 1.0 }],
    overlays: [
      {
        id: "sw-1",
        kind: "shockwave_ring",
        shotId: "s1",
        anchor: { xRatio: 0.5, yRatio: 0.5 },
        shockwave: { startRadiusPx: 20, endRadiusPx: 240, colorRgb: [250, 204, 21], ringCount: 2 },
      },
    ],
  });
  const swSession = await createOverlaySession({ width: frameW, height: frameH, overlays: swTl.overlays });
  const swEarly = Buffer.from(swSession.renderFrameRgba(0.1, [screenCtx]));
  const swLate = Buffer.from(swSession.renderFrameRgba(0.65, [screenCtx]));
  const swEarlyR = maxAlphaRadius(swEarly, frameW, frameH, frameW * 0.5, frameH * 0.5, 10);
  const swLateR = maxAlphaRadius(swLate, frameW, frameH, frameW * 0.5, frameH * 0.5, 10);
  assert.ok(swLateR > swEarlyR * 1.35, `Expected shockwave_ring expansion (${swEarlyR.toFixed(1)} -> ${swLateR.toFixed(1)})`);

  // 3. motion_asset: padlock (open vs locked shut) + shield_check
  const lockTl = normalizeScene({
    schemaVersion: "2.0",
    resolution: { width: frameW, height: frameH },
    shots: [{ id: "s1", kind: "graphic", durationSec: 1.0 }],
    overlays: [
      {
        id: "lock-1",
        kind: "motion_asset",
        shotId: "s1",
        anchor: { xRatio: 0.5, yRatio: 0.5 },
        motionAsset: {
          kind: "padlock",
          sizePx: 220,
          triggerProgress: 0.5,
          openAngleDeg: 30,
          emitShockwave: true,
          glowRgb: [16, 185, 129],
        },
      },
    ],
  });
  const lockSession = await createOverlaySession({ width: frameW, height: frameH, overlays: lockTl.overlays });
  const lockOpen = Buffer.from(lockSession.renderFrameRgba(0.1));
  const lockClosed = Buffer.from(lockSession.renderFrameRgba(0.82));
  const lockDiff = countDiffPixels(lockOpen, lockClosed, 20);
  assert.ok(lockDiff > 1500, `Expected padlock open vs locked shut visual difference, got diff=${lockDiff}`);

  const shieldTl = normalizeScene({
    schemaVersion: "2.0",
    resolution: { width: frameW, height: frameH },
    shots: [{ id: "s1", kind: "graphic", durationSec: 1.0 }],
    overlays: [
      {
        id: "shield-1",
        kind: "motion_asset",
        shotId: "s1",
        slot: "center",
        motionAsset: { kind: "shield_check", sizePx: 220, colorRgb: [16, 185, 129], sparkle: true },
      },
    ],
  });
  const shieldSession = await createOverlaySession({ width: frameW, height: frameH, overlays: shieldTl.overlays });
  const shieldEarly = Buffer.from(shieldSession.renderFrameRgba(0.1));
  const shieldFull = Buffer.from(shieldSession.renderFrameRgba(0.85));
  assert.ok(activeAlphaBbox(shieldFull, frameW, frameH, 40).count > 4000, "Expected shield_check rendered pixels");
  assert.ok(countDiffPixels(shieldEarly, shieldFull, 20) > 1500, "Expected shield_check animation progress");

  // 4. motion_asset: external image sequence + validateOverlayAssets checks
  const frame0Path = path.join(tmpDir, "ext-0.png");
  const frame1Path = path.join(tmpDir, "ext-1.png");
  const frame2Path = path.join(tmpDir, "ext-2.png");
  await Promise.all([
    writeSolidPng(frame0Path, 100, 100, [230, 40, 40]),
    writeSolidPng(frame1Path, 100, 100, [40, 210, 60]),
    writeSolidPng(frame2Path, 100, 100, [45, 95, 235]),
  ]);

  const extTl = normalizeScene({
    schemaVersion: "2.0",
    resolution: { width: frameW, height: frameH },
    shots: [{ id: "s1", kind: "graphic", durationSec: 1.0 }],
    overlays: [
      {
        id: "ext-seq",
        kind: "motion_asset",
        shotId: "s1",
        anchor: { xRatio: 0.5, yRatio: 0.5 },
        motionAsset: { kind: "external", sizePx: 180, framePaths: [frame0Path, frame1Path, frame2Path] },
      },
    ],
  });
  await validateOverlayAssets(extTl.overlays);
  const extSession = await createOverlaySession({ width: frameW, height: frameH, overlays: extTl.overlays });
  const extStart = Buffer.from(extSession.renderFrameRgba(0.05));
  const extMid = Buffer.from(extSession.renderFrameRgba(0.5));
  const extEnd = Buffer.from(extSession.renderFrameRgba(0.95));
  const startCenter = getPixelRgba(extStart, frameW, frameW * 0.5, frameH * 0.5);
  const midCenter = getPixelRgba(extMid, frameW, frameW * 0.5, frameH * 0.5);
  const endCenter = getPixelRgba(extEnd, frameW, frameW * 0.5, frameH * 0.5);
  assert.ok(startCenter[0] > 200 && startCenter[2] < 80, `Expected red frame0 early, got ${startCenter}`);
  assert.ok(midCenter[1] > 180 && midCenter[0] < 80, `Expected green frame1 mid, got ${midCenter}`);
  assert.ok(endCenter[2] > 200 && endCenter[0] < 80, `Expected blue frame2 late, got ${endCenter}`);

  // Missing external asset path must fail validateOverlayAssets cleanly
  const badExtTl = normalizeScene({
    schemaVersion: "2.0",
    resolution: { width: frameW, height: frameH },
    shots: [{ id: "s1", kind: "graphic", durationSec: 1.0 }],
    overlays: [
      {
        id: "ext-missing",
        kind: "motion_asset",
        shotId: "s1",
        motionAsset: { kind: "external", imagePath: path.join(tmpDir, "does-not-exist.png") },
      },
    ],
  });
  await assert.rejects(() => validateOverlayAssets(badExtTl.overlays), /not found|unreadable/i);

  // 5. measureOverlayRectsAtTime handles all 4 v3 kinds without crashing
  const mixedTl = normalizeScene({
    schemaVersion: "2.0",
    resolution: { width: frameW, height: frameH },
    shots: [{ id: "s1", kind: "graphic", durationSec: 2.0 }],
    overlays: [
      { id: "m-pop", kind: "ui_popout", shotId: "s1", uiPopout: { sourceUvRect: [0.1, 0.2, 0.8, 0.3] } },
      { id: "m-tap", kind: "tap_ripple", shotId: "s1", screenUv: [0.5, 0.5] },
      { id: "m-sw", kind: "shockwave_ring", shotId: "s1", anchor: { xRatio: 0.5, yRatio: 0.5 } },
      { id: "m-lock", kind: "motion_asset", shotId: "s1", motionAsset: { kind: "padlock", sizePx: 140 } },
    ],
  });
  const measuredNoCtx = await measureOverlayRectsAtTime({ width: frameW, height: frameH, overlays: mixedTl.overlays, timeSec: 0.5 });
  const measuredWithCtx = await measureOverlayRectsAtTime({
    width: frameW,
    height: frameH,
    overlays: mixedTl.overlays,
    timeSec: 0.5,
    screenContexts: [screenCtx],
  });
  assert.equal(measuredNoCtx.length, 4);
  assert.equal(measuredWithCtx.length, 4);
  for (const p of [...measuredNoCtx, ...measuredWithCtx]) {
    assert.ok(p.rect.width > 0 && p.rect.height > 0, `Invalid measured rect for ${p.overlay.id}: ${JSON.stringify(p.rect)}`);
  }
}

async function testTextAnimationsV3() {
  const width = 900;
  const height = 600;

  // 1. line_stagger: 3 lines revealed progressively across enterDurationSec
  const lineTl = normalizeScene({
    schemaVersion: "2.0",
    resolution: { width, height },
    shots: [{ id: "g1", kind: "graphic", durationSec: 2.5 }],
    overlays: [
      {
        id: "ls-1",
        kind: "headline",
        slot: "center",
        shotId: "g1",
        text: "Dòng Thứ Nhất\nDòng Thứ Hai\nDòng Thứ Ba",
        fontSizePx: 84,
        lineHeight: 1.35,
        colorRgb: [255, 255, 255],
        enterAnimation: "line_stagger",
        enterDurationSec: 0.9,
        exitAnimation: "none",
      },
    ],
  });
  const lineSess = await createOverlaySession({ width, height, overlays: lineTl.overlays });
  const lineFull = Buffer.from(lineSess.renderFrameRgba(1.2));
  const fullBox = activeAlphaBbox(lineFull, width, height, 30);
  const bandH = fullBox.height / 3;
  const bandCounts = (buf) => [
    countAlphaInRect(buf, width, height, 0, fullBox.y, width, fullBox.y + bandH * 0.85, 20),
    countAlphaInRect(buf, width, height, 0, fullBox.y + bandH * 1.1, width, fullBox.y + bandH * 1.9, 20),
    countAlphaInRect(buf, width, height, 0, fullBox.y + bandH * 2.15, width, fullBox.y + fullBox.height + 10, 20),
  ];
  const earlyLines = bandCounts(Buffer.from(lineSess.renderFrameRgba(0.12)));
  const midLines = bandCounts(Buffer.from(lineSess.renderFrameRgba(0.46)));
  const lateLines = bandCounts(lineFull);
  assert.ok(earlyLines[0] > 100 && earlyLines[1] === 0 && earlyLines[2] === 0, `Expected only line 1 early, got ${earlyLines}`);
  assert.ok(midLines[0] > 100 && midLines[1] > 100 && midLines[2] === 0, `Expected lines 1-2 mid, got ${midLines}`);
  assert.ok(lateLines[0] > 100 && lateLines[1] > 100 && lateLines[2] > 100, `Expected all 3 lines late, got ${lateLines}`);

  // 2. scale_implode: exit bounds shrink smoothly toward center
  const impTl = normalizeScene({
    schemaVersion: "2.0",
    resolution: { width, height },
    shots: [{ id: "g1", kind: "graphic", durationSec: 2.0 }],
    overlays: [
      {
        id: "imp-1",
        kind: "headline",
        slot: "center",
        shotId: "g1",
        text: "THU NHỎ NHANH",
        fontSizePx: 110,
        colorRgb: [255, 255, 255],
        enterAnimation: "none",
        exitAnimation: "scale_implode",
        exitDurationSec: 0.6,
      },
    ],
  });
  const impSess = await createOverlaySession({ width, height, overlays: impTl.overlays });
  const boxHold = activeAlphaBbox(Buffer.from(impSess.renderFrameRgba(0.8)), width, height, 20);
  const boxMidExit = activeAlphaBbox(Buffer.from(impSess.renderFrameRgba(1.7)), width, height, 20);
  const boxLateExit = activeAlphaBbox(Buffer.from(impSess.renderFrameRgba(1.88)), width, height, 20);
  assert.ok(
    boxHold.width > boxMidExit.width * 1.2 && boxMidExit.width > boxLateExit.width * 1.3 && boxLateExit.width > 0,
    `Expected monotonic scale_implode shrink: hold=${boxHold.width}, mid=${boxMidExit.width}, late=${boxLateExit.width}`,
  );
  const holdCx = boxHold.x + boxHold.width * 0.5;
  const lateCx = boxLateExit.x + boxLateExit.width * 0.5;
  assert.ok(Math.abs(holdCx - lateCx) < 25, `Expected implode centered (${holdCx} vs ${lateCx})`);

  // 3. wordTimingsSec: reveal words precisely at startSec + wordTimingsSec[i]
  const wtTl = normalizeScene({
    schemaVersion: "2.0",
    resolution: { width, height },
    shots: [{ id: "g1", kind: "graphic", durationSec: 3.5 }],
    overlays: [
      {
        id: "wt-1",
        kind: "headline",
        slot: "center",
        startSec: 1.0,
        endSec: 3.2,
        text: "ALPHA BRAVO CHARLIE",
        fontSizePx: 72,
        colorRgb: [255, 255, 255],
        enterAnimation: "word_stagger",
        exitAnimation: "none",
        wordTimingsSec: [0.0, 0.5, 1.2],
      },
    ],
  });
  const wtSess = await createOverlaySession({ width, height, overlays: wtTl.overlays });
  const wtAll = Buffer.from(wtSess.renderFrameRgba(2.5));
  const wtBox = activeAlphaBbox(wtAll, width, height, 20);
  const thirdW = wtBox.width / 3;
  const wordBandCounts = (buf) => [
    countAlphaInRect(buf, width, height, wtBox.x, 0, wtBox.x + thirdW * 0.85, height, 20),
    countAlphaInRect(buf, width, height, wtBox.x + thirdW * 1.05, 0, wtBox.x + thirdW * 1.9, height, 20),
    countAlphaInRect(buf, width, height, wtBox.x + thirdW * 2.1, 0, wtBox.x + wtBox.width + 5, height, 20),
  ];
  const at115 = wordBandCounts(Buffer.from(wtSess.renderFrameRgba(1.15)));
  const at148 = wordBandCounts(Buffer.from(wtSess.renderFrameRgba(1.48)));
  const at152 = wordBandCounts(Buffer.from(wtSess.renderFrameRgba(1.52)));
  const at222 = wordBandCounts(Buffer.from(wtSess.renderFrameRgba(2.22)));
  assert.ok(at115[0] > 80 && at115[1] === 0 && at115[2] === 0, `t=1.15 should reveal only word 1, got ${at115}`);
  assert.ok(at148[0] > 80 && at148[1] === 0 && at148[2] === 0, `t=1.48 should still hold only word 1, got ${at148}`);
  assert.ok(at152[0] > 80 && at152[1] > 80 && at152[2] === 0, `t=1.52 should reveal words 1+2, got ${at152}`);
  assert.ok(at222[0] > 80 && at222[1] > 80 && at222[2] > 80, `t=2.22 should reveal all 3 words, got ${at222}`);
}

async function testProbeUvGridCliAndScene(tmpDir) {
  const imgPath = path.join(tmpDir, "synthetic-screen.png");
  const outImgPath = path.join(tmpDir, "synthetic-screen-uv.png");
  await writeSolidPng(imgPath, 360, 640, [242, 246, 250]);

  const { stdout } = await runCli(["probe", "--image", imgPath, "--uv-grid", "--out", outImgPath]);
  const report = JSON.parse(stdout);
  assert.equal(report.width, 360);
  assert.equal(report.height, 640);
  assert.equal(report.uvGrid, true);
  assert.equal(report.gridSteps.length, 9);

  const rawPng = await readFile(outImgPath);
  assert.deepEqual([...rawPng.subarray(0, 4)], [0x89, 0x50, 0x4e, 0x47], "Output must be a valid PNG");

  // Verify grid lines were actually drawn at u=0.5 (x=180) and v=0.5 (y=320)
  const loaded = await loadImage(outImgPath);
  const c = createCanvas(loaded.width, loaded.height);
  const ctx = c.getContext("2d");
  ctx.drawImage(loaded, 0, 0);
  const data = ctx.getImageData(0, 0, loaded.width, loaded.height).data;
  const centerPx = getPixelRgba(data, 360, 180, 320);
  const deltaFromBg = Math.abs(centerPx[0] - 242) + Math.abs(centerPx[1] - 246) + Math.abs(centerPx[2] - 250);
  assert.ok(deltaFromBg > 60, `Expected UV grid line drawn at center (0.5, 0.5), got pixel ${centerPx}`);

  // Also test scene probeSceneFrame with uvGrid: true
  const sceneOutPath = path.join(tmpDir, "scene-uv-probe.png");
  const sceneProbeReport = await probeSceneFrame({
    scene: {
      schemaVersion: "2.0",
      resolution: { width: 360, height: 640 },
      shots: [{ id: "dev1", kind: "device", durationSec: 1.5, motion: { preset: "rise_in" } }],
    },
    outputPath: sceneOutPath,
    shotId: "dev1",
    uvGrid: true,
    draft: true,
  });
  assert.equal(sceneProbeReport.uvGridApplied, true);
  assert.ok((await stat(sceneOutPath)).size > 5000);
}

async function testAlignVoiceCliAndDiacritics(tmpDir) {
  // Verify Vietnamese diacritic preservation: "khóa" !== "khoa", case/punct insensitive
  assert.equal(normalizeAlignmentWord("*KHÓA!"), "khóa");
  assert.notEqual(normalizeAlignmentWord("khóa"), normalizeAlignmentWord("khoa"));
  assert.equal(normalizeAlignmentWord("Đóng."), "đóng");

  const sceneObj = {
    schemaVersion: "2.0",
    resolution: { width: 1080, height: 1920 },
    fps: 30,
    shots: [
      { id: "shot-a", kind: "graphic", durationSec: 2.5 },
      { id: "shot-b", kind: "graphic", durationSec: 2.5 },
    ],
    overlays: [
      {
        id: "ov-unset",
        kind: "headline",
        slot: "center",
        shotId: "shot-a",
        text: "*KHÓA VÍ* CHỈ MỘT CHẠM!",
      },
      {
        id: "ov-explicit-anim",
        kind: "headline",
        slot: "center",
        shotId: "shot-b",
        text: "An toàn tuyệt đối.",
        enterAnimation: "line_stagger",
      },
      {
        id: "ov-fx-skip",
        kind: "tap_ripple",
        shotId: "shot-a",
        screenUv: [0.5, 0.5],
      },
    ],
  };

  // Format 1: flat { words: [{ word, startSec, endSec }] }
  const flatTranscript = {
    words: [
      { word: "Giờ", startSec: 0.0, endSec: 0.15 },
      { word: "khóa", startSec: 0.2, endSec: 0.42 },
      { word: "ví", startSec: 0.45, endSec: 0.65 },
      { word: "chỉ", startSec: 0.7, endSec: 0.9 },
      { word: "một", startSec: 0.95, endSec: 1.15 },
      { word: "chạm", startSec: 1.2, endSec: 1.5 },
      { word: "An", startSec: 2.6, endSec: 2.8 },
      { word: "toàn", startSec: 2.85, endSec: 3.1 },
      { word: "tuyệt", startSec: 3.2, endSec: 3.5 },
      { word: "đối", startSec: 3.6, endSec: 3.95 },
    ],
  };

  // Format 2: Whisper-style { segments: [{ words: [{ word, start, end }] }] }
  const whisperTranscript = {
    segments: [
      {
        id: 0,
        words: [
          { word: " khóa", start: 0.2, end: 0.42 },
          { word: " ví", start: 0.45, end: 0.65 },
          { word: " chỉ", start: 0.7, end: 0.9 },
          { word: " một", start: 0.95, end: 1.15 },
          { word: " chạm,", start: 1.2, end: 1.5 },
        ],
      },
      {
        id: 1,
        words: [
          { word: " An", start: 2.6, end: 2.8 },
          { word: " toàn", start: 2.85, end: 3.1 },
          { word: " tuyệt", start: 3.2, end: 3.5 },
          { word: " đối!", start: 3.6, end: 3.95 },
        ],
      },
    ],
  };

  assert.equal(parseTranscriptWords(whisperTranscript).length, 9);
  const directRes = alignVoiceToScene({ transcript: flatTranscript, scene: sceneObj });
  assert.equal(directRes.report.alignedCount, 2);
  assert.equal(directRes.report.unmatchedCount, 0);
  assert.deepEqual(directRes.report.overlays[0].wordTimingsSec, [0.2, 0.45, 0.7, 0.95, 1.2]);
  // shot-b starts at 2.5s -> relative timings: 2.6-2.5=0.1, 2.85-2.5=0.35, 3.2-2.5=0.7, 3.6-2.5=1.1
  assert.deepEqual(directRes.report.overlays[1].wordTimingsSec, [0.1, 0.35, 0.7, 1.1]);

  // CLI execution with Whisper format + --out
  const sceneFile = path.join(tmpDir, "scene-in.json");
  const whisperFile = path.join(tmpDir, "whisper.json");
  const outSceneFile = path.join(tmpDir, "scene-aligned.json");
  await writeFile(sceneFile, JSON.stringify(sceneObj, null, 2), "utf8");
  await writeFile(whisperFile, JSON.stringify(whisperTranscript, null, 2), "utf8");

  const { stdout: cliOut } = await runCli(["align-voice", whisperFile, "--scene", sceneFile, "--out", outSceneFile]);
  const cliReport = JSON.parse(cliOut);
  assert.equal(cliReport.ok, true);
  assert.equal(cliReport.alignedCount, 2);
  assert.equal(cliReport.outputPath, outSceneFile);

  const writtenRaw = JSON.parse(await readFile(outSceneFile, "utf8"));
  validateSceneAny(writtenRaw);
  const ov0 = writtenRaw.overlays.find((o) => o.id === "ov-unset");
  const ov1 = writtenRaw.overlays.find((o) => o.id === "ov-explicit-anim");
  assert.deepEqual(ov0.wordTimingsSec, [0.2, 0.45, 0.7, 0.95, 1.2]);
  assert.equal(ov0.enterAnimation, "word_stagger", "Unset enterAnimation must default to word_stagger");
  assert.deepEqual(ov1.wordTimingsSec, [0.1, 0.35, 0.7, 1.1]);
  assert.equal(ov1.enterAnimation, "line_stagger", "Explicit enterAnimation must be preserved");

  // CLI without --out prints summary report cleanly
  const { stdout: stdoutOnly } = await runCli(["align-voice", whisperFile, "--scene", sceneFile]);
  const summaryReport = JSON.parse(stdoutOnly);
  assert.equal(summaryReport.ok, true);
  assert.equal(summaryReport.alignedCount, 2);
  assert.equal(summaryReport.outputPath, undefined);
}

async function testCritiqueExemptionsAndFootageVariety() {
  const scene = {
    schemaVersion: "2.0",
    resolution: { width: 1080, height: 1920 },
    fps: 30,
    lighting: { preset: "studio_bright" },
    background: { type: "solid", rgb: [246, 248, 251] },
    shots: [
      { id: "hook-broll", kind: "footage", durationSec: 2.5, footage: { path: "hook.mp4", dim: 0.25 } },
      { id: "dev-1", kind: "device", durationSec: 2.2, framing: "center", focusRect: [0.2, 0.3, 0.6, 0.4], motion: { preset: "rise_in" } },
      { id: "dev-2", kind: "device", durationSec: 2.2, framing: "center", motion: { preset: "tilt_settle" } },
      { id: "dev-3", kind: "device", durationSec: 2.2, framing: "center", motion: { preset: "gentle_float" } },
      { id: "dev-4", kind: "device", durationSec: 2.2, framing: "center", motion: { preset: "hero_outro" } },
    ],
    overlays: [
      {
        id: "fx-popout",
        kind: "ui_popout",
        shotId: "dev-1",
        uiPopout: { sourceUvRect: [0.15, 0.25, 0.7, 0.45], mode: "perspective_match", popScale: 1.2 },
      },
      {
        id: "fx-tap",
        kind: "tap_ripple",
        shotId: "dev-1",
        anchor: { xRatio: 0.5, yRatio: 0.5 },
        colorRgb: [250, 250, 250],
      },
      {
        id: "fx-sw",
        kind: "shockwave_ring",
        shotId: "dev-2",
        anchor: { xRatio: 0.5, yRatio: 0.5 },
        colorRgb: [250, 250, 250],
      },
      {
        id: "fx-lock",
        kind: "motion_asset",
        shotId: "dev-3",
        anchor: { xRatio: 0.5, yRatio: 0.5 },
        motionAsset: { kind: "padlock", sizePx: 180 },
      },
      {
        id: "fx-shield",
        kind: "motion_asset",
        shotId: "dev-4",
        anchor: { xRatio: 0.5, yRatio: 0.5 },
        motionAsset: { kind: "shield_check", sizePx: 180, sparkle: true },
      },
      {
        id: "footage-caption",
        kind: "headline",
        slot: "center",
        shotId: "hook-broll",
        text: "Bảo vệ tức thì",
        colorRgb: [255, 255, 255],
      },
    ],
  };

  const report = await critiqueScene({ scene, safeZone: "tiktok" });
  const forbiddenCodes = new Set([
    "TEXT_OVERLAPS_SCREEN",
    "TEXT_OVERLAPS_FOCUS_RECT",
    "HEADLINE_TOO_LONG",
    "TEXT_READING_SPEED_HIGH",
    "LOW_TEXT_CONTRAST",
    "MISSING_VISUAL_VARIETY",
  ]);
  const badIssues = report.issues.filter((i) => forbiddenCodes.has(i.code));
  assert.equal(badIssues.length, 0, `Unexpected critique issues: ${JSON.stringify(badIssues, null, 2)}`);
  assert.equal(report.ok, true, `Expected critique ok=true, got issues: ${JSON.stringify(report.issues, null, 2)}`);
}

async function testSchemaCliReference() {
  const { stdout } = await runCli(["schema"]);
  const lines = stdout.trim().split("\n");
  assert.ok(lines.length < 85, `Expected compact schema < 85 lines, got ${lines.length}`);
  const direct = getCompactSchemaReference("all");
  assert.equal(stdout.trim(), direct.trim());

  const requiredTokens = [
    "footage",
    "screenDimKeyframes",
    "screenBlurKeyframes",
    "screenRedactRects",
    "shape_portal",
    "circle_iris_out",
    "circle_iris_in",
    "whip_zoom",
    "whip_pan",
    "ui_popout",
    "tap_ripple",
    "shockwave_ring",
    "motion_asset",
    "line_stagger",
    "scale_implode",
    "wordTimingsSec",
    "preset",
  ];
  for (const token of requiredTokens) {
    assert.ok(stdout.includes(token), `Compact schema reference missing "${token}"`);
  }
}

async function testP4AnchorOriginSmoothWordAndPadlockFilter() {
  const width = 1000;
  const height = 1000;

  // 1. Exact anchorOriginX / anchorOriginY alignment regardless of line length
  const anchorTl = normalizeScene({
    schemaVersion: "2.0",
    resolution: { width, height },
    shots: [{ id: "g1", kind: "graphic", durationSec: 2.0 }],
    overlays: [
      {
        id: "left-short",
        kind: "headline",
        shotId: "g1",
        text: "HI",
        fontSizePx: 64,
        align: "left",
        anchor: { xRatio: 0.06, yRatio: 0.12 },
        anchorOriginX: "left",
        anchorOriginY: "top",
        enterAnimation: "none",
        exitAnimation: "none",
      },
      {
        id: "left-long",
        kind: "headline",
        shotId: "g1",
        text: "A MUCH LONGER HEADLINE LINE",
        fontSizePx: 64,
        align: "left",
        anchor: { xRatio: 0.06, yRatio: 0.12 },
        anchorOriginX: "left",
        anchorOriginY: "top",
        enterAnimation: "none",
        exitAnimation: "none",
      },
      {
        id: "right-bottom",
        kind: "headline",
        shotId: "g1",
        text: "CORNER",
        fontSizePx: 56,
        align: "right",
        anchor: { xRatio: 0.9, yRatio: 0.85 },
        anchorOriginX: "right",
        anchorOriginY: "bottom",
        enterAnimation: "none",
        exitAnimation: "none",
      },
      {
        id: "center-default",
        kind: "headline",
        shotId: "g1",
        text: "CENTERED",
        fontSizePx: 56,
        anchor: { xRatio: 0.5, yRatio: 0.5 },
        enterAnimation: "none",
        exitAnimation: "none",
      },
    ],
  });

  const measured = await measureOverlayRectsAtTime({
    width,
    height,
    overlays: anchorTl.overlays,
    timeSec: 0.5,
  });
  const byId = new Map(measured.map((m) => [m.overlay.id, m.rect]));
  const rShort = byId.get("left-short");
  const rLong = byId.get("left-long");
  const rRightBot = byId.get("right-bottom");
  const rCenter = byId.get("center-default");

  assert.equal(rShort.x, 60, `left-short rect.x must lock to exact 0.06*1000=60, got ${rShort.x}`);
  assert.equal(rShort.y, 120, `left-short rect.y must lock to exact 0.12*1000=120, got ${rShort.y}`);
  assert.equal(rLong.x, 60, `left-long rect.x must lock to exact 60 regardless of width, got ${rLong.x}`);
  assert.equal(rLong.y, 120, `left-long rect.y must lock to exact 120 regardless of height, got ${rLong.y}`);
  assert.ok(rLong.width > rShort.width * 2, `Expected left-long (${rLong.width}) much wider than left-short (${rShort.width})`);
  assert.ok(Math.abs(rRightBot.x + rRightBot.width - 900) <= 1, `right-bottom right edge must pin to 900, got ${rRightBot.x + rRightBot.width}`);
  assert.ok(Math.abs(rRightBot.y + rRightBot.height - 850) <= 1, `right-bottom bottom edge must pin to 850, got ${rRightBot.y + rRightBot.height}`);
  assert.ok(Math.abs(rCenter.x + rCenter.width / 2 - 500) <= 1, `default center X must center around 500, got ${rCenter.x + rCenter.width / 2}`);
  assert.ok(Math.abs(rCenter.y + rCenter.height / 2 - 500) <= 1, `default center Y must center around 500, got ${rCenter.y + rCenter.height / 2}`);

  // Also verify rendered pixels of left-short start near x=60 (not shifted left of 55)
  const leftShortSess = await createOverlaySession({
    width,
    height,
    overlays: anchorTl.overlays,
    filter: (o) => o.id === "left-short",
  });
  const leftShortBox = activeAlphaBbox(Buffer.from(leftShortSess.renderFrameRgba(0.5)), width, height, 20);
  assert.ok(leftShortBox.x >= 56 && leftShortBox.x <= 72, `Rendered left-short ink must start at x~60, got ${leftShortBox.x}`);

  // 2. Smooth wordRevealDurationSec alpha ramp (0 -> 1) + vertical glide + stateKey expiry window
  const smoothTl = normalizeScene({
    schemaVersion: "2.0",
    resolution: { width: 900, height: 500 },
    shots: [{ id: "g1", kind: "graphic", durationSec: 2.5 }],
    overlays: [
      {
        id: "smooth-wt",
        kind: "headline",
        slot: "center",
        startSec: 0.0,
        endSec: 2.2,
        text: "ONE TWO",
        fontSizePx: 88,
        colorRgb: [255, 255, 255],
        enterAnimation: "word_stagger",
        exitAnimation: "none",
        wordTimingsSec: [0.0, 0.5],
        wordRevealDurationSec: 0.24,
      },
    ],
  });
  const smoothOv = smoothTl.overlays[0];
  // stateKey must vary inside maxWt + revealDur (0.5 + 0.24 = 0.74) and stabilize after +0.04 (0.78)
  const stEarly = computeOverlayAnimState(smoothOv, 0.68, 900, 500);
  const stLate = computeOverlayAnimState(smoothOv, 0.72, 900, 500);
  const stSettledA = computeOverlayAnimState(smoothOv, 0.85, 900, 500);
  const stSettledB = computeOverlayAnimState(smoothOv, 0.95, 900, 500);
  assert.notEqual(stEarly.stateKey, stLate.stateKey, "wordTimingKey must stay active across full wordRevealDurationSec");
  assert.equal(stSettledA.stateKey, stSettledB.stateKey, "wordTimingKey must expire after maxWt + revealDur + 0.04");

  const smoothSess = await createOverlaySession({ width: 900, height: 500, overlays: smoothTl.overlays });
  const settledBuf = Buffer.from(smoothSess.renderFrameRgba(1.0));
  const fullBox = activeAlphaBbox(settledBuf, 900, 500, 20);
  const w2x0 = Math.floor(fullBox.x + fullBox.width * 0.52);
  const w2x1 = fullBox.x + fullBox.width + 6;
  const word2Stats = (buf) => {
    let maxA = 0;
    let sumY = 0;
    let sumW = 0;
    for (let y = 0; y < 500; y++) {
      for (let x = w2x0; x < Math.min(900, w2x1); x++) {
        const a = buf[(y * 900 + x) * 4 + 3];
        if (a > maxA) maxA = a;
        if (a >= 10) {
          sumY += y * a;
          sumW += a;
        }
      }
    }
    return { maxA, centroidY: sumW > 0 ? sumY / sumW : 0 };
  };
  const beforeW2 = word2Stats(Buffer.from(smoothSess.renderFrameRgba(0.49)));
  const earlyW2 = word2Stats(Buffer.from(smoothSess.renderFrameRgba(0.52))); // dt=0.02, eased~0.23
  const midW2 = word2Stats(Buffer.from(smoothSess.renderFrameRgba(0.60))); // dt=0.10, eased~0.80
  const doneW2 = word2Stats(settledBuf);

  assert.equal(beforeW2.maxA, 0, "Word 2 must have 0 alpha before its reveal timestamp");
  assert.ok(
    earlyW2.maxA >= 25 && earlyW2.maxA <= 110,
    `Smooth wordRevealDurationSec must ramp alpha from 0 (not jump to 0.65=166!), got maxA=${earlyW2.maxA}`,
  );
  assert.ok(
    midW2.maxA > earlyW2.maxA + 60 && doneW2.maxA >= 245,
    `Alpha must rise smoothly (${earlyW2.maxA} -> ${midW2.maxA} -> ${doneW2.maxA})`,
  );
  assert.ok(
    earlyW2.centroidY > doneW2.centroidY + 3.0 && earlyW2.centroidY > midW2.centroidY,
    `Word 2 must glide smoothly upward into place (centroidY: ${earlyW2.centroidY.toFixed(1)} -> ${midW2.centroidY.toFixed(1)} -> ${doneW2.centroidY.toFixed(1)})`,
  );

  // 3. Padlock shackle-only slide_down + bodyOpacity: 0 + showKeyhole: false + glassWashOpacity + createOverlaySession filter
  const lockTl = normalizeScene({
    schemaVersion: "2.0",
    resolution: { width: 600, height: 600 },
    shots: [{ id: "g1", kind: "graphic", durationSec: 1.0 }],
    overlays: [
      {
        id: "lock-slide-only",
        kind: "motion_asset",
        shotId: "g1",
        anchor: { xRatio: 0.5, yRatio: 0.5 },
        clipToShotTransition: true,
        motionAsset: {
          kind: "padlock",
          sizePx: 220,
          bodyOpacity: 0,
          showKeyhole: false,
          shackleMotion: "slide_down",
          shackleWidthRatio: 0.56,
          glassWashOpacity: 0.12,
          triggerProgress: 0.5,
          emitShockwave: false,
        },
      },
      {
        id: "post-label",
        kind: "headline",
        shotId: "g1",
        text: "POST ONLY",
        fontSizePx: 48,
        anchor: { xRatio: 0.5, yRatio: 0.9 },
        enterAnimation: "none",
        exitAnimation: "none",
        clipToShotTransition: false,
      },
    ],
  });
  const preSess = await createOverlaySession({
    width: 600,
    height: 600,
    overlays: lockTl.overlays,
    filter: (o) => o.clipToShotTransition === true,
  });
  const postSess = await createOverlaySession({
    width: 600,
    height: 600,
    overlays: lockTl.overlays,
    filter: (o) => o.clipToShotTransition === false,
  });

  const preOpen = Buffer.from(preSess.renderFrameRgba(0.1));
  const preClose = Buffer.from(preSess.renderFrameRgba(0.55));
  const postFrame = Buffer.from(postSess.renderFrameRgba(0.55));

  // Center of card at t=0.1 (bodyOpacity=0, showKeyhole=false, before wash) must be 100% transparent
  const centerOpen = getPixelRgba(preOpen, 600, 300, 300);
  assert.equal(centerOpen[3], 0, `Shackle-only padlock card center must be 100% transparent when open, got alpha=${centerOpen[3]}`);
  // Shackle strictly above top edge (y < 300 - 0.46*220*(600/1080) ~ 244) must have visible frosted pixels
  const shacklePixels = countAlphaInRect(preOpen, 600, 600, 200, 120, 400, 250, 40);
  assert.ok(shacklePixels > 100, `Expected visible frosted slide_down shackle above card, got ${shacklePixels} px`);
  // Near closure (t=0.55), subtle glassWashOpacity=0.12 washes card center with alpha <= 35
  const centerWash = getPixelRgba(preClose, 600, 300, 300);
  assert.ok(
    centerWash[3] > 0 && centerWash[3] <= 36,
    `Expected subtle glass wash (0 < alpha <= 36) at closure, got alpha=${centerWash[3]}`,
  );
  // Filter isolation: preSess has 0 pixels in bottom headline band (y=500..590); postSess has >50 pixels there & 0 in shackle region
  assert.equal(countAlphaInRect(preClose, 600, 600, 100, 500, 500, 595, 20), 0, "preSess filter must exclude post-label");
  assert.ok(countAlphaInRect(postFrame, 600, 600, 100, 500, 500, 595, 20) > 50, "postSess filter must include post-label");
  assert.equal(countAlphaInRect(postFrame, 600, 600, 200, 120, 400, 250, 20), 0, "postSess filter must exclude lock-slide-only");
}

async function main() {
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), "vita-v3-overlay-cli-"));
  try {
    await testUiPopoutAndCacheInvalidation();
    await testMicroFxAndMotionAssets(tmpDir);
    await testTextAnimationsV3();
    await testP4AnchorOriginSmoothWordAndPadlockFilter();
    await testProbeUvGridCliAndScene(tmpDir);
    await testAlignVoiceCliAndDiacritics(tmpDir);
    await testCritiqueExemptionsAndFootageVariety();
    await testSchemaCliReference();
    console.log(
      JSON.stringify(
        {
          ok: true,
          suite: "v3-overlay-cli",
          passedGroups: [
            "ui_popout_and_cache_invalidation",
            "micro_fx_and_motion_assets",
            "text_animations_v3",
            "p4_anchor_origin_smooth_word_and_padlock_filter",
            "probe_uv_grid_cli_and_scene",
            "align_voice_cli_and_diacritics",
            "critique_exemptions_and_footage_variety",
            "schema_cli_reference",
          ],
        },
        null,
        2,
      ),
    );
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
