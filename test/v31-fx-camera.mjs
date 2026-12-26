#!/usr/bin/env node
/**
 * Verification suite for T3:
 * - src/transitions-extra.ts (5 brand-agnostic commercial transitions)
 * - src/micro-fx-extra.ts (renderLensMagnifier, renderRouteTrace, renderPulseBeacon)
 * - src/camera-motions.ts (4 deterministic commercial 3D camera motion presets)
 */

import assert from "node:assert/strict";
import { createRequire } from "node:module";
import {
  EXTRA_TRANSITION_TYPES,
  blendExtraTransitionRgb24,
  isExtraTransitionType,
  renderExtraTransitionFrame,
} from "../dist/transitions-extra.js";
import {
  renderLensMagnifier,
  renderPulseBeacon,
  renderRouteTrace,
} from "../dist/micro-fx-extra.js";
import {
  EXTRA_MOTION_PRESETS,
  evaluateExtraCameraMotion,
  isExtraMotionPreset,
} from "../dist/camera-motions.js";
import { computeRectHomography, invertMat3RowMajor } from "../dist/popout.js";

const require = createRequire(import.meta.url);
const { createCanvas } = require("@napi-rs/canvas");

function makeSolidRgb24(width, height, rgb) {
  const buf = new Uint8Array(width * height * 3);
  for (let i = 0; i < width * height; i++) {
    const o = i * 3;
    buf[o] = rgb[0];
    buf[o + 1] = rgb[1];
    buf[o + 2] = rgb[2];
  }
  return buf;
}

/** High-brightness patterned frame (every pixel luma sum >= 260) to catch any black border leak. */
function makeBrightPatternRgb24(width, height, variant) {
  const buf = new Uint8Array(width * height * 3);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const o = (y * width + x) * 3;
      const stripe = ((x >> 3) + (y >> 3)) & 1;
      if (variant === "A") {
        buf[o] = stripe ? 240 : 185;
        buf[o + 1] = 95 + Math.round((x / width) * 65);
        buf[o + 2] = 60 + Math.round((y / height) * 50);
      } else {
        buf[o] = 55 + Math.round((x / width) * 50);
        buf[o + 1] = stripe ? 215 : 155;
        buf[o + 2] = 175 + Math.round((y / height) * 70);
      }
    }
  }
  return buf;
}

function maxByteDelta(a, b) {
  assert.equal(a.byteLength, b.byteLength);
  let maxErr = 0;
  for (let i = 0; i < a.byteLength; i++) {
    const d = Math.abs(a[i] - b[i]);
    if (d > maxErr) maxErr = d;
  }
  return maxErr;
}

function getRgbPixel(buf, width, x, y) {
  const o = (y * width + x) * 3;
  return [buf[o], buf[o + 1], buf[o + 2]];
}

function colorDist(a, b) {
  return Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + Math.abs(a[2] - b[2]);
}

function meanLumaRgb24(buf) {
  let sum = 0;
  const pxCount = buf.byteLength / 3;
  for (let i = 0; i < buf.byteLength; i += 3) {
    sum += 0.299 * buf[i] + 0.587 * buf[i + 1] + 0.114 * buf[i + 2];
  }
  return sum / pxCount;
}

function assertNoNaNAndNoBlackLeaks(buf, width, height, label) {
  assert.equal(buf.byteLength, width * height * 3, `${label}: unexpected byteLength`);
  let blackPixels = 0;
  let borderBlackPixels = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const o = (y * width + x) * 3;
      const r = buf[o];
      const g = buf[o + 1];
      const b = buf[o + 2];
      assert.ok(
        Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b),
        `${label}: non-finite channel at (${x},${y})`,
      );
      if (r < 12 && g < 12 && b < 12) {
        blackPixels++;
        if (x === 0 || x === width - 1 || y === 0 || y === height - 1) {
          borderBlackPixels++;
        }
      }
    }
  }
  assert.equal(
    blackPixels,
    0,
    `${label}: detected ${blackPixels} black pixels (${borderBlackPixels} on border)`,
  );
}

function computeRgbaDiff(a, b) {
  assert.equal(a.length, b.length);
  let changedPixels = 0;
  let totalAbs = 0;
  for (let i = 0; i < a.length; i += 4) {
    const sum =
      Math.abs(a[i] - b[i]) +
      Math.abs(a[i + 1] - b[i + 1]) +
      Math.abs(a[i + 2] - b[i + 2]) +
      Math.abs(a[i + 3] - b[i + 3]);
    totalAbs += sum;
    if (sum >= 12) changedPixels++;
  }
  return { changedPixels, meanAbsPerChannel: totalAbs / a.length };
}

function countAlphaPixels(rgba, minAlpha = 12) {
  let count = 0;
  for (let i = 3; i < rgba.length; i += 4) {
    if (rgba[i] >= minAlpha) count++;
  }
  return count;
}

function maxActiveRadiusFromCenter(rgba, width, height, cx, cy, minAlpha = 12) {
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

function testExtraTransitions() {
  assert.deepEqual(
    [...EXTRA_TRANSITION_TYPES],
    ["diagonal_wipe", "split_curtain_h", "split_curtain_v", "light_sweep", "parallax_push"],
  );
  for (const type of EXTRA_TRANSITION_TYPES) {
    assert.equal(isExtraTransitionType(type), true);
  }
  for (const bad of ["", "whip_pan", "crossfade", null, undefined, 42, {}]) {
    assert.equal(isExtraTransitionType(bad), false);
  }

  const width = 160;
  const height = 100;
  const colorA = [232, 108, 48];
  const colorB = [36, 192, 224];
  const solidA = makeSolidRgb24(width, height, colorA);
  const solidB = makeSolidRgb24(width, height, colorB);
  const patA = makeBrightPatternRgb24(width, height, "A");
  const patB = makeBrightPatternRgb24(width, height, "B");

  // 1. Exact boundary continuity + non-trivial midpoint + zero NaN/black border leaks for ALL 5 transitions
  const configs = [
    {
      type: "diagonal_wipe",
      angleDeg: 24,
      colorRgb: [16, 185, 129],
      accentRgb: [250, 204, 21],
      bandWidthPx: 14,
    },
    { type: "split_curtain_h", colorRgb: [255, 255, 255], seamWidthPx: 3 },
    { type: "split_curtain_v", accentRgb: [56, 189, 248], seamWidthPx: 3 },
    { type: "light_sweep", colorRgb: [220, 245, 255], accentRgb: [255, 255, 255], bloomIntensity: 0.9 },
    { type: "parallax_push", direction: "left" },
  ];

  for (const cfg of configs) {
    const f0 = blendExtraTransitionRgb24(patA, patB, width, height, 0, cfg);
    assert.equal(maxByteDelta(f0, patA), 0, `${cfg.type}: p=0 max pixel error must be 0`);
    assert.notEqual(f0, patA, `${cfg.type}: p=0 must return a copy, not alias input`);

    const fNeg = blendExtraTransitionRgb24(patA, patB, width, height, -0.5, cfg);
    assert.equal(maxByteDelta(fNeg, patA), 0, `${cfg.type}: p<0 max pixel error must be 0`);

    const f1 = blendExtraTransitionRgb24(patA, patB, width, height, 1, cfg);
    assert.equal(maxByteDelta(f1, patB), 0, `${cfg.type}: p=1 max pixel error must be 0`);
    assert.notEqual(f1, patB, `${cfg.type}: p=1 must return a copy, not alias input`);

    const fOver = blendExtraTransitionRgb24(patA, patB, width, height, 1.4, cfg);
    assert.equal(maxByteDelta(fOver, patB), 0, `${cfg.type}: p>1 max pixel error must be 0`);

    for (const p of [0.15, 0.35, 0.5, 0.65, 0.85]) {
      const frame = blendExtraTransitionRgb24(patA, patB, width, height, p, cfg);
      assertNoNaNAndNoBlackLeaks(frame, width, height, `${cfg.type}@${p}`);
    }

    const mid = blendExtraTransitionRgb24(patA, patB, width, height, 0.5, cfg);
    assert.ok(maxByteDelta(mid, patA) > 40, `${cfg.type}: midpoint must differ meaningfully from A`);
    assert.ok(maxByteDelta(mid, patB) > 40, `${cfg.type}: midpoint must differ meaningfully from B`);

    // Verify convenience wrapper matches byte-for-byte
    const wrapped = renderExtraTransitionFrame({
      fromRgb24: patA,
      toRgb24: patB,
      width,
      height,
      progress: 0.5,
      config: cfg,
    });
    assert.equal(maxByteDelta(mid, wrapped), 0, `${cfg.type}: wrapper must match positional function`);
  }

  // 2. diagonal_wipe dual-tone ribbon & angle verification
  const diagColor = [16, 185, 129];
  const diagAccent = [250, 204, 21];
  const diagMid = blendExtraTransitionRgb24(solidA, solidB, width, height, 0.5, {
    type: "diagonal_wipe",
    angleDeg: 24,
    colorRgb: diagColor,
    accentRgb: diagAccent,
    bandWidthPx: 14,
  });
  assert.deepEqual(getRgbPixel(diagMid, width, 2, 2), colorB, "diagonal_wipe: top-left should be B");
  assert.deepEqual(
    getRgbPixel(diagMid, width, width - 3, height - 3),
    colorA,
    "diagonal_wipe: bottom-right should be A",
  );
  let primaryRibbonPx = 0;
  let accentRibbonPx = 0;
  for (let i = 0; i < width * height; i++) {
    const px = [diagMid[i * 3], diagMid[i * 3 + 1], diagMid[i * 3 + 2]];
    if (colorDist(px, diagColor) < 25) primaryRibbonPx++;
    if (colorDist(px, diagAccent) < 25) accentRibbonPx++;
  }
  assert.ok(primaryRibbonPx > 250, `diagonal_wipe: expected primary ribbon pixels, got ${primaryRibbonPx}`);
  assert.ok(accentRibbonPx > 150, `diagonal_wipe: expected accent ribbon pixels, got ${accentRibbonPx}`);

  const diagFlat = blendExtraTransitionRgb24(solidA, solidB, width, height, 0.5, {
    type: "diagonal_wipe",
    angleDeg: 0,
    colorRgb: diagColor,
    accentRgb: diagAccent,
    bandWidthPx: 14,
  });
  assert.ok(maxByteDelta(diagMid, diagFlat) > 40, "diagonal_wipe: angleDeg=24 should differ from angleDeg=0");

  // 3. split_curtain_h & split_curtain_v parting geometry + optional seam
  const curH = blendExtraTransitionRgb24(solidA, solidB, width, height, 0.5, {
    type: "split_curtain_h",
    accentRgb: [250, 204, 21],
    seamWidthPx: 3,
  });
  assert.deepEqual(getRgbPixel(curH, width, width >> 1, height >> 1), colorB);
  assert.deepEqual(getRgbPixel(curH, width, 2, height >> 1), colorA);
  assert.deepEqual(getRgbPixel(curH, width, width - 3, height >> 1), colorA);
  let seamHPx = 0;
  for (let i = 0; i < width * height; i++) {
    const px = [curH[i * 3], curH[i * 3 + 1], curH[i * 3 + 2]];
    if (colorDist(px, [250, 204, 21]) < 45) seamHPx++;
  }
  assert.ok(seamHPx > 100, `split_curtain_h: expected visible accent seam pixels, got ${seamHPx}`);

  const curV = blendExtraTransitionRgb24(solidA, solidB, width, height, 0.5, {
    type: "split_curtain_v",
    accentRgb: [250, 204, 21],
    seamWidthPx: 3,
  });
  assert.deepEqual(getRgbPixel(curV, width, width >> 1, height >> 1), colorB);
  assert.deepEqual(getRgbPixel(curV, width, width >> 1, 2), colorA);
  assert.deepEqual(getRgbPixel(curV, width, width >> 1, height - 3), colorA);

  // 4. light_sweep additive highlight bloom peak near midpoint (0.45-0.55)
  const darkishA = makeSolidRgb24(width, height, [90, 95, 110]);
  const darkishB = makeSolidRgb24(width, height, [95, 110, 125]);
  const lsCfg = { type: "light_sweep", colorRgb: [215, 240, 255], accentRgb: [255, 255, 255], bloomIntensity: 0.95 };
  const ls15 = blendExtraTransitionRgb24(darkishA, darkishB, width, height, 0.15, lsCfg);
  const ls50 = blendExtraTransitionRgb24(darkishA, darkishB, width, height, 0.5, lsCfg);
  const ls85 = blendExtraTransitionRgb24(darkishA, darkishB, width, height, 0.85, lsCfg);
  const baseLuma = 0.5 * (meanLumaRgb24(darkishA) + meanLumaRgb24(darkishB));
  const luma15 = meanLumaRgb24(ls15);
  const luma50 = meanLumaRgb24(ls50);
  const luma85 = meanLumaRgb24(ls85);
  assert.ok(
    luma50 > baseLuma + 20 && luma50 > luma15 + 10 && luma50 > luma85 + 10,
    `light_sweep: midpoint luminance (${luma50.toFixed(1)}) must peak above base (${baseLuma.toFixed(1)}), p=0.15 (${luma15.toFixed(1)}), p=0.85 (${luma85.toFixed(1)})`,
  );
  // Center pixel at p=0.5 should be strongly bloom-lit
  const centerLs = getRgbPixel(ls50, width, width >> 1, height >> 1);
  assert.ok(centerLs[0] > 210 && centerLs[1] > 220 && centerLs[2] > 230, `light_sweep center should glow brightly, got ${centerLs}`);

  // 5. parallax_push across all 4 directions (faster B, dimmed receding A, zero black border leaks)
  for (const direction of ["left", "right", "up", "down"]) {
    const ppMid = blendExtraTransitionRgb24(solidA, solidB, width, height, 0.5, {
      type: "parallax_push",
      direction,
    });
    assertNoNaNAndNoBlackLeaks(ppMid, width, height, `parallax_push(${direction})@0.5`);

    const sampleA =
      direction === "left"
        ? getRgbPixel(ppMid, width, 4, height >> 1)
        : direction === "right"
          ? getRgbPixel(ppMid, width, width - 5, height >> 1)
          : direction === "up"
            ? getRgbPixel(ppMid, width, width >> 1, 4)
            : getRgbPixel(ppMid, width, width >> 1, height - 5);
    const sampleB =
      direction === "left"
        ? getRgbPixel(ppMid, width, width - 5, height >> 1)
        : direction === "right"
          ? getRgbPixel(ppMid, width, 4, height >> 1)
          : direction === "up"
            ? getRgbPixel(ppMid, width, width >> 1, height - 5)
            : getRgbPixel(ppMid, width, width >> 1, 4);

    // Receding A should be visibly dimmed relative to original solidA yet clearly non-black
    assert.ok(
      sampleA[0] < colorA[0] - 20 && sampleA[0] > 100,
      `parallax_push(${direction}): receding A should be subtly dimmed (${sampleA} vs ${colorA})`,
    );
    assert.deepEqual(sampleB, colorB, `parallax_push(${direction}): incoming B interior should be crisp B`);
  }

  // Validation error guards
  assert.throws(
    () => blendExtraTransitionRgb24(new Uint8Array(12), patB, width, height, 0.5, { type: "diagonal_wipe" }),
    /frameA length mismatch/,
  );
  assert.throws(
    () => blendExtraTransitionRgb24(patA, patB, width, height, Number.NaN, { type: "diagonal_wipe" }),
    /Invalid transition progress/,
  );
  assert.throws(
    () => blendExtraTransitionRgb24(patA, patB, width, height, 0.5, { type: "unknown_fx" }),
    /Invalid extra transition type/,
  );

  console.log("[PASS] Extra transitions: 5/5 verified (exact boundary fidelity, midpoint blends, zero NaN/black border leaks)");
}

/**
 * Builds a crisp high-contrast synthetic checkerboard RGB24 buffer with exact `cellPx` square cells.
 */
function buildCheckerboardScreen(width, height, cellPx) {
  const buf = new Uint8Array(width * height * 3);
  for (let y = 0; y < height; y++) {
    const cy = Math.floor(y / cellPx);
    for (let x = 0; x < width; x++) {
      const cx = Math.floor(x / cellPx);
      const isLight = ((cx + cy) & 1) === 0;
      const o = (y * width + x) * 3;
      const v = isLight ? 245 : 22;
      buf[o] = v;
      buf[o + 1] = v;
      buf[o + 2] = v;
    }
  }
  return buf;
}

/**
 * Measures average full stripe period (2 * average half-period between luminance threshold crossings)
 * along a 1D scanline of RGBA pixels.
 */
function measureScanlinePeriodPx(samples) {
  const transitions = [];
  for (let i = 1; i < samples.length; i++) {
    const prev = samples[i - 1] - 128;
    const curr = samples[i] - 128;
    if ((prev < 0 && curr >= 0) || (prev >= 0 && curr < 0)) {
      const frac = Math.abs(prev) / Math.max(1e-6, Math.abs(prev) + Math.abs(curr));
      transitions.push(i - 1 + frac);
    }
  }
  assert.ok(
    transitions.length >= 4,
    `Expected >= 4 stripe transitions on scanline, found ${transitions.length}`,
  );
  let totalSpan = 0;
  for (let i = 1; i < transitions.length; i++) {
    totalSpan += transitions[i] - transitions[i - 1];
  }
  const avgHalfPeriod = totalSpan / (transitions.length - 1);
  return avgHalfPeriod * 2;
}

function testLensMagnifier() {
  const frameW = 512;
  const frameH = 512;
  const screenW = 256;
  const screenH = 256;
  const cellPx = 8; // Full stripe period = 16 px in source screen
  const expectedSourcePeriodPx = cellPx * 2;
  const screenRgb = buildCheckerboardScreen(screenW, screenH, cellPx);

  // Measure source scanline directly on screenRgb to verify baseline period = 16 px
  const srcRow = [];
  const srcY = Math.floor(screenH * 0.5) + 2;
  for (let x = 0; x < screenW; x++) {
    srcRow.push(screenRgb[(srcY * screenW + x) * 3]);
  }
  const measuredSrcPeriod = measureScanlinePeriodPx(srcRow);
  assert.ok(
    Math.abs(measuredSrcPeriod - expectedSourcePeriodPx) < 0.25,
    `Baseline source period should be ${expectedSourcePeriodPx}px, got ${measuredSrcPeriod.toFixed(2)}px`,
  );

  // 1:1 screen placement inside the 512x512 canvas at [40, 40] -> [296, 296]
  const screenQuad = [
    [40, 40],
    [40 + screenW, 40],
    [40 + screenW, 40 + screenH],
    [40, 40 + screenH],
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

  const screenContext = {
    deviceId: "checker-phone",
    homographyPxToUv: pxToUv,
    visible: true,
    screenRgb,
    screenWidth: screenW,
    screenHeight: screenH,
  };

  // Render circular lens magnifier at zoomFactor=2.0 displaced cleanly to (340, 320) with connector
  const canvas = createCanvas(frameW, frameH);
  const ctx = canvas.getContext("2d");
  const lensX = 340;
  const lensY = 320;
  const radiusPx = 104;
  const bounds = renderLensMagnifier(ctx, {
    screenContext,
    sourceUvRect: [0.35, 0.35, 0.3, 0.3],
    frameWidth: frameW,
    frameHeight: frameH,
    x: lensX,
    y: lensY,
    radiusPx,
    zoomFactor: 2.0,
    shape: "circle",
    rimColorRgb: [255, 255, 255],
    accentRgb: [16, 185, 129],
    showConnector: true,
    createOffscreenCanvas: (w, h) => createCanvas(w, h),
  });
  assert.ok(bounds);
  assert.equal(bounds.width, radiusPx * 2);
  assert.equal(bounds.height, radiusPx * 2);

  const rgba = ctx.getImageData(0, 0, frameW, frameH).data;

  // Measure horizontal stripe period inside the lower-middle interior of the lens (away from top specular sheen)
  const scanY = lensY + 12;
  const halfSpan = Math.floor(radiusPx * 0.72);
  const lensRowH = [];
  for (let x = lensX - halfSpan; x <= lensX + halfSpan; x++) {
    const o = (scanY * frameW + x) * 4;
    assert.equal(rgba[o + 3], 255, `Interior lens pixel (${x},${scanY}) must be opaque`);
    lensRowH.push(rgba[o]);
  }
  const measuredLensPeriodH = measureScanlinePeriodPx(lensRowH);
  const ratioH = measuredLensPeriodH / measuredSrcPeriod;
  assert.ok(
    ratioH >= 1.85 && ratioH <= 2.15,
    `Expected ~2.0x horizontal stripe period inside lens, got ${measuredLensPeriodH.toFixed(2)}px vs ${measuredSrcPeriod.toFixed(2)}px (ratio=${ratioH.toFixed(3)})`,
  );

  // Measure vertical stripe period inside lens as well
  const scanX = lensX + 12;
  const lensColV = [];
  for (let y = lensY - halfSpan + 16; y <= lensY + halfSpan; y++) {
    const o = (y * frameW + scanX) * 4;
    lensColV.push(rgba[o]);
  }
  const measuredLensPeriodV = measureScanlinePeriodPx(lensColV);
  const ratioV = measuredLensPeriodV / measuredSrcPeriod;
  assert.ok(
    ratioV >= 1.85 && ratioV <= 2.15,
    `Expected ~2.0x vertical stripe period inside lens, got ${measuredLensPeriodV.toFixed(2)}px vs ${measuredSrcPeriod.toFixed(2)}px (ratio=${ratioV.toFixed(3)})`,
  );

  // Verify connector ring drew non-zero pixels around projected source center (40 + 128 = 168, 168)
  let connectorPxCount = 0;
  for (let y = 140; y <= 196; y++) {
    for (let x = 140; x <= 196; x++) {
      if (rgba[(y * frameW + x) * 4 + 3] >= 40) connectorPxCount++;
    }
  }
  assert.ok(connectorPxCount > 80, `Expected visible connector ring at source center, got ${connectorPxCount} px`);

  // Verify squircle mode AND fallback path (no createOffscreenCanvas)
  const sqCanvas = createCanvas(frameW, frameH);
  const sqCtx = sqCanvas.getContext("2d");
  const sqBounds = renderLensMagnifier(sqCtx, {
    screenContext,
    sourceUvRect: [0.35, 0.35, 0.3, 0.3],
    frameWidth: frameW,
    frameHeight: frameH,
    x: 256,
    y: 256,
    radiusPx: 92,
    zoomFactor: 2.0,
    shape: "squircle",
    showConnector: false,
    dropShadow: false,
  });
  assert.ok(sqBounds);
  const sqRgba = sqCtx.getImageData(0, 0, frameW, frameH).data;
  const sqRow = [];
  for (let x = 256 - 64; x <= 256 + 64; x++) {
    sqRow.push(sqRgba[((256 + 10) * frameW + x) * 4]);
  }
  const sqRatio = measureScanlinePeriodPx(sqRow) / measuredSrcPeriod;
  assert.ok(
    sqRatio >= 1.85 && sqRatio <= 2.15,
    `Squircle fallback path expected ~2.0x magnification, got ratio=${sqRatio.toFixed(3)}`,
  );
  // Sharp bounding corner outside squircle radius must remain transparent
  assert.equal(sqRgba[((256 - 92) * frameW + (256 - 92)) * 4 + 3], 0, "Squircle outer corner must be transparent");

  console.log(
    `[PASS] renderLensMagnifier: circle H=${ratioH.toFixed(3)}x V=${ratioV.toFixed(3)}x, squircle fallback=${sqRatio.toFixed(3)}x (~2.0x verified)`,
  );
}

function testRouteTraceAndPulseBeacon() {
  const size = 400;

  // Perspective-tilted screen quad inside 400x400 canvas
  const screenQuad = [
    [90, 40],
    [325, 65],
    [340, 360],
    [70, 340],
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

  const screenContext = {
    deviceId: "route-phone",
    homographyPxToUv: pxToUv,
    visible: true,
    screenWidth: 200,
    screenHeight: 360,
  };

  const waypointsUv = [
    [0.15, 0.85],
    [0.35, 0.62],
    [0.62, 0.44],
    [0.84, 0.16],
  ];

  // --- 1. renderRouteTrace progressive assertions across p = 0.1, 0.5, 0.9 ---
  for (const variant of [
    { label: "bezier+solid", curveMode: "bezier", lineStyle: "solid" },
    { label: "polyline+dashed", curveMode: "polyline", lineStyle: "dashed" },
  ]) {
    const snapshots = {};
    const results = {};
    for (const p of [0.1, 0.5, 0.9]) {
      const c = createCanvas(size, size);
      const res = renderRouteTrace(c.getContext("2d"), {
        waypointsUv,
        screenContext,
        progress: p,
        curveMode: variant.curveMode,
        lineStyle: variant.lineStyle,
        colorRgb: [16, 185, 129],
        headColorRgb: [255, 255, 255],
        lineWidthPx: 6,
        glowBlurPx: 14,
        showWaypoints: true,
      });
      assert.ok(res, `route_trace(${variant.label})@${p} should return RouteTraceResult`);
      snapshots[p] = c.getContext("2d").getImageData(0, 0, size, size).data;
      results[p] = res;
    }

    const alpha10 = countAlphaPixels(snapshots[0.1], 16);
    const alpha50 = countAlphaPixels(snapshots[0.5], 16);
    const alpha90 = countAlphaPixels(snapshots[0.9], 16);
    const diff10to50 = computeRgbaDiff(snapshots[0.1], snapshots[0.5]);
    const diff50to90 = computeRgbaDiff(snapshots[0.5], snapshots[0.9]);
    const diff10to90 = computeRgbaDiff(snapshots[0.1], snapshots[0.9]);

    assert.ok(
      alpha10 > 200 && alpha50 > alpha10 + 400 && alpha90 > alpha50 + 400,
      `route_trace(${variant.label}): alpha coverage must grow monotonically (${alpha10} -> ${alpha50} -> ${alpha90})`,
    );
    assert.ok(
      diff10to50.changedPixels > 600,
      `route_trace(${variant.label}): expected measurable delta 0.1->0.5, got ${diff10to50.changedPixels}`,
    );
    assert.ok(
      diff50to90.changedPixels > 600,
      `route_trace(${variant.label}): expected measurable delta 0.5->0.9, got ${diff50to90.changedPixels}`,
    );
    assert.ok(
      diff10to90.changedPixels > 1200,
      `route_trace(${variant.label}): expected large delta 0.1->0.9, got ${diff10to90.changedPixels}`,
    );
    assert.ok(
      results[0.1].drawnLengthPx < results[0.5].drawnLengthPx &&
        results[0.5].drawnLengthPx < results[0.9].drawnLengthPx,
      `route_trace(${variant.label}): drawnLengthPx must advance progressively`,
    );
    // Head position moves generally up-right along projected waypoints
    assert.ok(results[0.9].headPx[0] > results[0.1].headPx[0] + 80);
    assert.ok(results[0.9].headPx[1] < results[0.1].headPx[1] - 80);
  }

  // --- 2. renderPulseBeacon progressive assertions across p = 0.1, 0.5, 0.9 ---
  const bx = 200;
  const by = 200;
  const beaconSnaps = {};
  const beaconMaxR = {};
  for (const p of [0.1, 0.5, 0.9]) {
    const c = createCanvas(size, size);
    renderPulseBeacon(c.getContext("2d"), {
      x: bx,
      y: by,
      progress: p,
      coreRadiusPx: 11,
      maxRadiusPx: 115,
      ringCount: 3,
      colorRgb: [16, 185, 129],
      coreColorRgb: [255, 255, 255],
      softGlow: true,
      glowBlurPx: 16,
    });
    const rgba = c.getContext("2d").getImageData(0, 0, size, size).data;
    beaconSnaps[p] = rgba;
    beaconMaxR[p] = maxActiveRadiusFromCenter(rgba, size, size, bx, by, 14);
    // Core dot center remains crisp & opaque
    assert.ok(rgba[(by * size + bx) * 4 + 3] >= 245, `pulse_beacon@${p}: core dot must be opaque`);
  }

  const bDiff10to50 = computeRgbaDiff(beaconSnaps[0.1], beaconSnaps[0.5]);
  const bDiff50to90 = computeRgbaDiff(beaconSnaps[0.5], beaconSnaps[0.9]);
  const bDiff10to90 = computeRgbaDiff(beaconSnaps[0.1], beaconSnaps[0.9]);

  assert.ok(
    bDiff10to50.changedPixels > 1200,
    `pulse_beacon: expected progressive pixel delta 0.1->0.5, got ${bDiff10to50.changedPixels}`,
  );
  assert.ok(
    bDiff50to90.changedPixels > 1200,
    `pulse_beacon: expected progressive pixel delta 0.5->0.9, got ${bDiff50to90.changedPixels}`,
  );
  assert.ok(
    bDiff10to90.changedPixels > 2000,
    `pulse_beacon: expected progressive pixel delta 0.1->0.9, got ${bDiff10to90.changedPixels}`,
  );
  assert.ok(
    beaconMaxR[0.5] > beaconMaxR[0.1] + 18 && beaconMaxR[0.9] > beaconMaxR[0.5] + 8,
    `pulse_beacon: max active ring radius should expand across 0.1->0.5->0.9 (${beaconMaxR[0.1].toFixed(1)} -> ${beaconMaxR[0.5].toFixed(1)} -> ${beaconMaxR[0.9].toFixed(1)})`,
  );

  // Validation error guards
  const errCtx = createCanvas(64, 64).getContext("2d");
  assert.throws(
    () => renderRouteTrace(errCtx, { waypointsUv: [[0.5, 0.5]], screenContext, progress: 0.5 }),
    /at least 2 points/,
  );
  assert.throws(
    () => renderPulseBeacon(errCtx, { x: Number.NaN, y: 32, progress: 0.5 }),
    /requires finite/,
  );

  console.log(
    `[PASS] renderRouteTrace & renderPulseBeacon: progressive pixel deltas verified (beacon radii ${beaconMaxR[0.1].toFixed(1)} -> ${beaconMaxR[0.5].toFixed(1)} -> ${beaconMaxR[0.9].toFixed(1)} px)`,
  );
}

function assertFinitePose(pose, label) {
  for (const field of ["pos", "rot", "camPos", "camTarget"]) {
    assert.ok(Array.isArray(pose[field]) && pose[field].length === 3, `${label}.${field} must be vec3`);
    for (let i = 0; i < 3; i++) {
      assert.ok(Number.isFinite(pose[field][i]), `${label}.${field}[${i}] must be finite`);
    }
  }
  assert.ok(Number.isFinite(pose.scale) && pose.scale > 0, `${label}.scale must be positive finite`);
  assert.ok(
    Number.isFinite(pose.fovDeg) && pose.fovDeg >= 15 && pose.fovDeg <= 90,
    `${label}.fovDeg must be in [15, 90], got ${pose.fovDeg}`,
  );
  assert.ok(pose.camPos[2] > 0, `${label}.camPos[2] must be > 0`);
}

function testExtraCameraMotions() {
  assert.deepEqual(
    [...EXTRA_MOTION_PRESETS],
    ["whip_orbit_reveal", "dolly_hotspot_zoom", "flat_lay_glide", "parallax_duo_stack"],
  );
  for (const preset of EXTRA_MOTION_PRESETS) {
    assert.equal(isExtraMotionPreset(preset), true);
  }
  for (const bad of ["", "orbit_showcase", "focus_zoom", null, undefined, 7]) {
    assert.equal(isExtraMotionPreset(bad), false);
  }

  const sampleTimes = [0, 0.25, 0.35, 0.5, 0.75, 1.0];

  // 1. All 4 presets return finite, deterministic poses across sampleTimes and satisfy |yaw| <= 32 deg for t >= 0.35
  for (const preset of EXTRA_MOTION_PRESETS) {
    for (const t of sampleTimes) {
      const p1 = evaluateExtraCameraMotion(preset, { t });
      const p2 = evaluateExtraCameraMotion(preset, { t });
      assertFinitePose(p1, `${preset}@${t}`);
      assert.deepEqual(p1, p2, `${preset}@${t} must be strictly deterministic`);
      if (t >= 0.35) {
        assert.ok(
          Math.abs(p1.rot[1]) <= 32,
          `${preset}@${t}: reading beat |yaw| must be <= 32 deg, got ${p1.rot[1].toFixed(2)}`,
        );
      }
    }
  }

  // 2. whip_orbit_reveal: high-velocity quintic arrival sweep decelerating sharply into hero angle
  const whip0 = evaluateExtraCameraMotion("whip_orbit_reveal", { t: 0 });
  const whip25 = evaluateExtraCameraMotion("whip_orbit_reveal", { t: 0.25 });
  const whip50 = evaluateExtraCameraMotion("whip_orbit_reveal", { t: 0.5 });
  const whip100 = evaluateExtraCameraMotion("whip_orbit_reveal", { t: 1.0 });
  const earlyYawTravel = Math.abs(whip25.rot[1] - whip0.rot[1]);
  const lateYawTravel = Math.abs(whip100.rot[1] - whip50.rot[1]);
  assert.ok(
    earlyYawTravel > 30 && earlyYawTravel > lateYawTravel * 3,
    `whip_orbit_reveal: expected high-velocity arrival decelerating smoothly (early=${earlyYawTravel.toFixed(1)} deg, late=${lateYawTravel.toFixed(1)} deg)`,
  );
  // Even with aggressive start yaw hint, reading beat at t=0.35 stays <= 32 deg
  const whipAggressive35 = evaluateExtraCameraMotion("whip_orbit_reveal", {
    t: 0.35,
    yawStartDeg: -85,
  });
  assert.ok(Math.abs(whipAggressive35.rot[1]) <= 32);

  // 3. dolly_hotspot_zoom: camTarget shifts measurably toward non-center focusRect & hotspotUvRect + dollies closer
  const topRightRect = [0.65, 0.1, 0.25, 0.2]; // cx=0.775 (>0.5 => +X), cy=0.2 (<0.5 => +Y)
  const bottomLeftRect = [0.08, 0.72, 0.24, 0.2]; // cx=0.2 (<0.5 => -X), cy=0.82 (>0.5 => -Y)

  const dollyStart = evaluateExtraCameraMotion("dolly_hotspot_zoom", {
    t: 0,
    focusRect: topRightRect,
  });
  const dollyTopRight = evaluateExtraCameraMotion("dolly_hotspot_zoom", {
    t: 0.75,
    focusRect: topRightRect,
  });
  const dollyBottomLeft = evaluateExtraCameraMotion("dolly_hotspot_zoom", {
    t: 0.75,
    hotspotUvRect: bottomLeftRect,
  });
  const dollyCenter = evaluateExtraCameraMotion("dolly_hotspot_zoom", {
    t: 0.75,
    focusRect: [0.25, 0.25, 0.5, 0.5],
  });

  assert.ok(
    dollyTopRight.camTarget[0] > dollyCenter.camTarget[0] + 0.01 &&
      dollyTopRight.camTarget[1] > dollyCenter.camTarget[1] + 0.02,
    `dolly_hotspot_zoom(top-right) must shift camTarget toward (+X, +Y): got ${JSON.stringify(dollyTopRight.camTarget)} vs center ${JSON.stringify(dollyCenter.camTarget)}`,
  );
  assert.ok(
    dollyBottomLeft.camTarget[0] < dollyCenter.camTarget[0] - 0.01 &&
      dollyBottomLeft.camTarget[1] < dollyCenter.camTarget[1] - 0.02,
    `dolly_hotspot_zoom(bottom-left) must shift camTarget toward (-X, -Y): got ${JSON.stringify(dollyBottomLeft.camTarget)} vs center ${JSON.stringify(dollyCenter.camTarget)}`,
  );
  assert.ok(
    dollyTopRight.camPos[2] < dollyStart.camPos[2] - 0.08,
    `dolly_hotspot_zoom must dolly camera closer (${dollyStart.camPos[2].toFixed(3)} -> ${dollyTopRight.camPos[2].toFixed(3)})`,
  );
  for (const t of [0.35, 0.5, 0.75, 1.0]) {
    const p = evaluateExtraCameraMotion("dolly_hotspot_zoom", { t, focusRect: topRightRect });
    assert.ok(Math.abs(p.rot[1]) <= 32, `dolly_hotspot_zoom@${t} |yaw| <= 32 violated: ${p.rot[1]}`);
  }

  // 4. flat_lay_glide: elevated isometric pitch + vertical/diagonal list sweep + |yaw| <= 32 everywhere
  const flat0 = evaluateExtraCameraMotion("flat_lay_glide", { t: 0 });
  const flat50 = evaluateExtraCameraMotion("flat_lay_glide", { t: 0.5 });
  const flat100 = evaluateExtraCameraMotion("flat_lay_glide", { t: 1.0 });
  assert.ok(flat0.rot[0] <= -25 && flat100.rot[0] <= -25, "flat_lay_glide should hold elevated isometric pitch");
  assert.ok(
    flat0.camTarget[1] - flat100.camTarget[1] > 0.04,
    `flat_lay_glide should glide vertically across list rows (${flat0.camTarget[1].toFixed(4)} -> ${flat100.camTarget[1].toFixed(4)})`,
  );
  assert.ok(
    Math.abs(flat100.camTarget[0] - flat0.camTarget[0]) > 0.01,
    "flat_lay_glide should include subtle diagonal travel",
  );
  for (const pose of [flat0, flat50, flat100]) {
    assert.ok(Math.abs(pose.rot[1]) <= 32, `flat_lay_glide |yaw| must stay <= 32, got ${pose.rot[1]}`);
  }

  // 5. parallax_duo_stack: layered depth offset by deviceZIndex / deviceIndex + shared coherent camera
  const duoFront = evaluateExtraCameraMotion("parallax_duo_stack", { t: 0.65, deviceZIndex: 0 });
  const duoRear = evaluateExtraCameraMotion("parallax_duo_stack", { t: 0.65, deviceZIndex: 1 });
  const duoRearAlias = evaluateExtraCameraMotion("parallax_duo_stack", { t: 0.65, deviceIndex: 1 });
  assert.deepEqual(duoRear, duoRearAlias, "deviceIndex should match deviceZIndex when deviceZIndex omitted");
  assert.ok(
    duoRear.pos[2] < duoFront.pos[2] - 0.03,
    `parallax_duo_stack: rear device must recede in Z (${duoRear.pos[2].toFixed(4)} vs ${duoFront.pos[2].toFixed(4)})`,
  );
  assert.ok(
    Math.abs(duoRear.pos[0] - duoFront.pos[0]) > 0.03,
    "parallax_duo_stack: front and rear devices must fan out laterally",
  );
  assert.ok(duoRear.scale < duoFront.scale, "parallax_duo_stack: rear device should scale subtly smaller");
  assert.deepEqual(duoFront.camPos, duoRear.camPos, "parallax_duo_stack: layers should share coherent camera");
  assert.ok(Math.abs(duoFront.rot[1]) <= 32 && Math.abs(duoRear.rot[1]) <= 32);

  // Validation error guards
  assert.throws(
    () => evaluateExtraCameraMotion("invalid_preset", { t: 0.5 }),
    /Invalid extra motion preset/,
  );
  assert.throws(
    () => evaluateExtraCameraMotion("dolly_hotspot_zoom", { t: Number.NaN }),
    /Invalid camera motion t/,
  );
  assert.throws(
    () => evaluateExtraCameraMotion("dolly_hotspot_zoom", { t: 0.5, focusRect: [0.8, 0.2, 0.5, 0.2] }),
    /Invalid camera motion focusRect/,
  );

  console.log("[PASS] Extra camera motions: 4/4 verified (finite poses, hotspot camTarget tracking, |yaw| <= 32 deg)");
}

testExtraTransitions();
testLensMagnifier();
testRouteTraceAndPulseBeacon();
testExtraCameraMotions();
console.log("[ALL PASS] test/v31-fx-camera.mjs");
