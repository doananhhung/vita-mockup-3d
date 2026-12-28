import assert from "node:assert/strict";
import { createRequire } from "node:module";
import {
  computeRectHomography,
  invertMat3RowMajor,
  measurePopoutBounds,
  projectPxToUv,
  projectUvToPx,
  renderUiPopout,
} from "../dist/popout.js";
import {
  renderMotionAsset,
  renderShockwaveRing,
  renderTapRipple,
  selectMotionAssetFrameIndex,
} from "../dist/micro-fx.js";

const require = createRequire(import.meta.url);
const { createCanvas } = require("@napi-rs/canvas");

function getPixelRgba(imgData, width, x, y) {
  const ix = Math.max(0, Math.min(width - 1, Math.round(x)));
  const iy = Math.max(0, Math.round(y));
  const off = (iy * width + ix) * 4;
  return [imgData[off], imgData[off + 1], imgData[off + 2], imgData[off + 3]];
}

function countAlphaPixels(rgba, minAlpha = 1) {
  let count = 0;
  for (let i = 3; i < rgba.length; i += 4) {
    if (rgba[i] >= minAlpha) count++;
  }
  return count;
}

function computeRgbaDiff(a, b) {
  assert.equal(a.length, b.length);
  let changedPixels = 0;
  let totalAbs = 0;
  const pxCount = a.length / 4;
  for (let i = 0; i < a.length; i += 4) {
    const dr = Math.abs(a[i] - b[i]);
    const dg = Math.abs(a[i + 1] - b[i + 1]);
    const db = Math.abs(a[i + 2] - b[i + 2]);
    const da = Math.abs(a[i + 3] - b[i + 3]);
    const sum = dr + dg + db + da;
    totalAbs += sum;
    if (sum >= 12) changedPixels++;
  }
  return { changedPixels, meanAbsPerChannel: totalAbs / (pxCount * 4) };
}

function maxActiveRadiusFromCenter(rgba, width, height, cx, cy, minAlpha = 10) {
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

/**
 * Builds a synthetic multi-color UI screen RGB24 buffer where `uvRect = [u0, v0, uw, vh]`
 * contains 4 crisp high-contrast quadrants:
 *   TL = Red [235, 45, 45], TR = Green [35, 210, 70],
 *   BL = Blue [40, 110, 240], BR = Gold [245, 200, 30]
 * and everything outside `uvRect` is neutral dark slate [24, 28, 36].
 */
function buildSyntheticQuadrantScreen(width, height, uvRect) {
  const [u0, v0, uw, vh] = uvRect;
  const uMid = u0 + uw * 0.5;
  const vMid = v0 + vh * 0.5;
  const rgb = new Uint8Array(width * height * 3);
  for (let y = 0; y < height; y++) {
    const v = (y + 0.5) / height;
    for (let x = 0; x < width; x++) {
      const u = (x + 0.5) / width;
      let color = [24, 28, 36];
      if (u >= u0 && u <= u0 + uw && v >= v0 && v <= v0 + vh) {
        const right = u >= uMid;
        const bottom = v >= vMid;
        if (!right && !bottom) color = [235, 45, 45];
        else if (right && !bottom) color = [35, 210, 70];
        else if (!right && bottom) color = [40, 110, 240];
        else color = [245, 200, 30];
      }
      const off = (y * width + x) * 3;
      rgb[off] = color[0];
      rgb[off + 1] = color[1];
      rgb[off + 2] = color[2];
    }
  }
  return rgb;
}

function testHomographyMath() {
  // Realistic perspective-tilted phone display quad inside 1080x1920 frame
  const unitUvQuad = [
    [0, 0],
    [1, 0],
    [1, 1],
    [0, 1],
  ];
  const tiltedScreenQuad = [
    [255, 280],
    [835, 345],
    [875, 1610],
    [195, 1520],
  ];

  const uvToPx = computeRectHomography(unitUvQuad, tiltedScreenQuad);
  assert.ok(uvToPx && uvToPx.length === 9, "computeRectHomography should return 9-element matrix");

  // Exact 4-corner mapping error < 1e-4
  for (let i = 0; i < 4; i++) {
    const [u, v] = unitUvQuad[i];
    const [expX, expY] = tiltedScreenQuad[i];
    const projected = projectUvToPx(uvToPx, u, v);
    assert.ok(projected, `Corner ${i} should project cleanly`);
    const err = Math.hypot(projected[0] - expX, projected[1] - expY);
    assert.ok(err < 1e-4, `Corner ${i} mapping error ${err} exceeded 1e-4`);
  }

  // Invert to px -> UV and verify dense grid round-trip error < 1e-4
  const pxToUv = invertMat3RowMajor(uvToPx);
  assert.ok(pxToUv && pxToUv.length === 9, "invertMat3RowMajor should invert valid homography");
  const invAgain = invertMat3RowMajor(pxToUv);
  assert.ok(invAgain, "Double inverse should succeed");

  let maxUvErr = 0;
  let maxPxErr = 0;
  for (let iy = 0; iy <= 4; iy++) {
    for (let ix = 0; ix <= 4; ix++) {
      const u = ix / 4;
      const v = iy / 4;
      const px = projectUvToPx(invAgain, u, v);
      assert.ok(px);
      const uvBack = projectPxToUv(pxToUv, px[0], px[1]);
      assert.ok(uvBack);
      const uvErr = Math.hypot(uvBack[0] - u, uvBack[1] - v);
      maxUvErr = Math.max(maxUvErr, uvErr);

      const pxBack = projectUvToPx(uvToPx, uvBack[0], uvBack[1]);
      assert.ok(pxBack);
      const pxErr = Math.hypot(pxBack[0] - px[0], pxBack[1] - px[1]);
      maxPxErr = Math.max(maxPxErr, pxErr);
    }
  }
  assert.ok(maxUvErr < 1e-4, `UV round-trip error ${maxUvErr} exceeded 1e-4`);
  assert.ok(maxPxErr < 1e-4, `Px round-trip error ${maxPxErr} exceeded 1e-4`);

  // Arbitrary quad-to-quad homography error < 1e-4
  const quadA = [
    [120, 80],
    [420, 110],
    [390, 510],
    [95, 480],
  ];
  const quadB = [
    [50, 140],
    [540, 60],
    [590, 720],
    [130, 640],
  ];
  const hAB = computeRectHomography(quadA, quadB);
  assert.ok(hAB);
  for (let i = 0; i < 4; i++) {
    const mapped = projectPxToUv(hAB, quadA[i][0], quadA[i][1]);
    assert.ok(mapped);
    const err = Math.hypot(mapped[0] - quadB[i][0], mapped[1] - quadB[i][1]);
    assert.ok(err < 1e-4, `Quad-to-quad corner ${i} error ${err} exceeded 1e-4`);
  }

  // Singular / invalid matrices return null
  assert.equal(invertMat3RowMajor([0, 0, 0, 0, 0, 0, 0, 0, 0]), null);
  assert.equal(invertMat3RowMajor([1, 2, 3, 2, 4, 6, 7, 8, 9]), null);
  assert.equal(invertMat3RowMajor([1, 0, 0, 0, 1, 0]), null);
  assert.equal(invertMat3RowMajor([1, 0, 0, 0, Number.NaN, 0, 0, 0, 1]), null);
  assert.equal(projectPxToUv([1, 0, 0, 0, 1, 0, 0, 0, 0], 10, 20), null);

  // Collinear / degenerate quad returns null
  const collinear = [
    [0, 0],
    [10, 10],
    [20, 20],
    [30, 30],
  ];
  assert.equal(computeRectHomography(collinear, quadB), null);
  assert.equal(computeRectHomography(quadA, collinear), null);

  return { maxUvErr, maxPxErr };
}

function testUiPopoutModes() {
  const frameW = 600;
  const frameH = 800;
  const screenW = 240;
  const screenH = 400;
  const sourceUvRect = [0.12, 0.22, 0.76, 0.38];
  const screenRgb = buildSyntheticQuadrantScreen(screenW, screenH, sourceUvRect);

  // Perspective-tilted screen quad inside 600x800 canvas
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

  const screenContext = {
    deviceId: "synthetic-phone",
    homographyPxToUv: pxToUv,
    visible: true,
    screenRgb,
    screenWidth: screenW,
    screenHeight: screenH,
  };

  // --- 1. perspective_match mode (popScale = 1.0 vs popScale = 1.28) ---
  const cPerspBase = createCanvas(frameW, frameH);
  const ctxPerspBase = cPerspBase.getContext("2d");
  const boundsBase = renderUiPopout(ctxPerspBase, {
    screenContext,
    frameWidth: frameW,
    frameHeight: frameH,
    sourceUvRect,
    mode: "perspective_match",
    popScale: 1.0,
    radiusPx: 22,
    elevationShadow: false,
    createOffscreenCanvas: (w, h) => createCanvas(w, h),
  });
  assert.ok(boundsBase);
  const measuredBase = measurePopoutBounds({
    screenContext,
    frameWidth: frameW,
    frameHeight: frameH,
    sourceUvRect,
    mode: "perspective_match",
    popScale: 1.0,
    radiusPx: 22,
  });
  assert.deepEqual(boundsBase, measuredBase);

  const cPerspPop = createCanvas(frameW, frameH);
  const ctxPerspPop = cPerspPop.getContext("2d");
  const popScale = 1.28;
  const boundsPop = renderUiPopout(ctxPerspPop, {
    screenContext,
    frameWidth: frameW,
    frameHeight: frameH,
    sourceUvRect,
    mode: "perspective_match",
    popScale,
    radiusPx: 22,
    elevationShadow: false,
    createOffscreenCanvas: (w, h) => createCanvas(w, h),
  });
  assert.ok(boundsPop);

  // Verify popScale scales bounds & filled area
  assert.ok(boundsPop.width > boundsBase.width * 1.2, `Expected popped width > 1.2x base (${boundsPop.width} vs ${boundsBase.width})`);
  assert.ok(boundsPop.height > boundsBase.height * 1.2, `Expected popped height > 1.2x base (${boundsPop.height} vs ${boundsBase.height})`);
  const rgbaBase = ctxPerspBase.getImageData(0, 0, frameW, frameH).data;
  const rgbaPop = ctxPerspPop.getImageData(0, 0, frameW, frameH).data;
  const filledBase = countAlphaPixels(rgbaBase, 200);
  const filledPop = countAlphaPixels(rgbaPop, 200);
  assert.ok(filledBase > 15000, `Expected substantial perspective pixels, got ${filledBase}`);
  assert.ok(filledPop > filledBase * 1.4, `Expected popScale=1.28 area > 1.4x base (${filledPop} vs ${filledBase})`);

  // Verify exact source quadrant colors inside popped perspective card
  const [u0, v0, uw, vh] = sourceUvRect;
  const rawCorners = [
    projectUvToPx(uvToPx, u0, v0),
    projectUvToPx(uvToPx, u0 + uw, v0),
    projectUvToPx(uvToPx, u0 + uw, v0 + vh),
    projectUvToPx(uvToPx, u0, v0 + vh),
  ];
  const cx = (rawCorners[0][0] + rawCorners[1][0] + rawCorners[2][0] + rawCorners[3][0]) * 0.25;
  const cy = (rawCorners[0][1] + rawCorners[1][1] + rawCorners[2][1] + rawCorners[3][1]) * 0.25;
  const poppedCorners = rawCorners.map(([px, py]) => [cx + (px - cx) * popScale, cy + (py - cy) * popScale]);
  const localToPopped = computeRectHomography(
    [
      [0, 0],
      [1, 0],
      [1, 1],
      [0, 1],
    ],
    poppedCorners,
  );
  assert.ok(localToPopped);

  const tlPx = projectUvToPx(localToPopped, 0.25, 0.25);
  const trPx = projectUvToPx(localToPopped, 0.75, 0.25);
  const blPx = projectUvToPx(localToPopped, 0.25, 0.75);
  const brPx = projectUvToPx(localToPopped, 0.75, 0.75);
  const tl = getPixelRgba(rgbaPop, frameW, tlPx[0], tlPx[1]);
  const tr = getPixelRgba(rgbaPop, frameW, trPx[0], trPx[1]);
  const bl = getPixelRgba(rgbaPop, frameW, blPx[0], blPx[1]);
  const br = getPixelRgba(rgbaPop, frameW, brPx[0], brPx[1]);

  assert.ok(tl[0] > 215 && tl[1] < 65 && tl[2] < 65 && tl[3] === 255, `TL should be red, got ${tl}`);
  assert.ok(tr[1] > 190 && tr[0] < 55 && tr[2] < 90 && tr[3] === 255, `TR should be green, got ${tr}`);
  assert.ok(bl[2] > 220 && bl[0] < 60 && bl[1] < 130 && bl[3] === 255, `BL should be blue, got ${bl}`);
  assert.ok(br[0] > 225 && br[1] > 180 && br[2] < 50 && br[3] === 255, `BR should be gold, got ${br}`);

  // Verify clean rounded-corner clipping: sharp quad vertices must be fully transparent (alpha === 0)
  for (let i = 0; i < 4; i++) {
    const [qx, qy] = poppedCorners[i];
    const cornerPx = getPixelRgba(rgbaPop, frameW, qx, qy);
    assert.equal(cornerPx[3], 0, `Perspective rounded corner ${i} at (${qx.toFixed(1)},${qy.toFixed(1)}) should be transparent, got alpha=${cornerPx[3]}`);
  }

  // Verify fallback path without createOffscreenCanvas produces identical quadrant fidelity
  const cFallback = createCanvas(frameW, frameH);
  const ctxFallback = cFallback.getContext("2d");
  renderUiPopout(ctxFallback, {
    screenContext,
    frameWidth: frameW,
    frameHeight: frameH,
    sourceUvRect,
    mode: "perspective_match",
    popScale,
    radiusPx: 22,
    elevationShadow: false,
  });
  const rgbaFallback = ctxFallback.getImageData(0, 0, frameW, frameH).data;
  const fbTl = getPixelRgba(rgbaFallback, frameW, tlPx[0], tlPx[1]);
  assert.ok(fbTl[0] > 215 && fbTl[3] === 255, `Fallback TL should be red, got ${fbTl}`);
  assert.equal(getPixelRgba(rgbaFallback, frameW, poppedCorners[0][0], poppedCorners[0][1])[3], 0);

  // Verify border + glow + elevationShadow + lift
  const cStyled = createCanvas(frameW, frameH);
  const ctxStyled = cStyled.getContext("2d");
  const styledBounds = renderUiPopout(ctxStyled, {
    screenContext,
    frameWidth: frameW,
    frameHeight: frameH,
    sourceUvRect,
    mode: "perspective_match",
    popScale: 1.16,
    liftXPx: 18,
    liftYPx: -24,
    radiusPx: 20,
    borderRgb: [255, 255, 255],
    borderWidthPx: 3,
    borderOpacity: 0.95,
    glowRgb: [56, 189, 248],
    glowOpacity: 0.45,
    glowBlurPx: 24,
    elevationShadow: true,
    createOffscreenCanvas: (w, h) => createCanvas(w, h),
  });
  assert.ok(styledBounds);
  assert.ok(countAlphaPixels(ctxStyled.getImageData(0, 0, frameW, frameH).data, 10) > filledBase);

  // --- 2. flatten_overflow mode ---
  const cFlat = createCanvas(frameW, frameH);
  const ctxFlat = cFlat.getContext("2d");
  const flatBounds = renderUiPopout(ctxFlat, {
    screenContext,
    frameWidth: frameW,
    frameHeight: frameH,
    sourceUvRect,
    mode: "flatten_overflow",
    widthRatio: 0.82,
    radiusPx: 26,
    elevationShadow: false,
    createOffscreenCanvas: (w, h) => createCanvas(w, h),
  });
  assert.ok(flatBounds);
  assert.ok(Math.abs(flatBounds.width - frameW * 0.82) <= 2, `Expected flatten width ~${frameW * 0.82}, got ${flatBounds.width}`);

  const rgbaFlat = ctxFlat.getImageData(0, 0, frameW, frameH).data;
  const flatFilled = countAlphaPixels(rgbaFlat, 200);
  assert.ok(flatFilled > 40000, `Expected substantial flatten_overflow pixels, got ${flatFilled}`);

  // Verify quadrant colors in un-warped flatten_overflow card
  const fTL = getPixelRgba(rgbaFlat, frameW, flatBounds.x + flatBounds.width * 0.25, flatBounds.y + flatBounds.height * 0.25);
  const fTR = getPixelRgba(rgbaFlat, frameW, flatBounds.x + flatBounds.width * 0.75, flatBounds.y + flatBounds.height * 0.25);
  const fBL = getPixelRgba(rgbaFlat, frameW, flatBounds.x + flatBounds.width * 0.25, flatBounds.y + flatBounds.height * 0.75);
  const fBR = getPixelRgba(rgbaFlat, frameW, flatBounds.x + flatBounds.width * 0.75, flatBounds.y + flatBounds.height * 0.75);
  assert.ok(fTL[0] > 215 && fTL[1] < 65 && fTL[2] < 65 && fTL[3] === 255, `Flat TL should be red, got ${fTL}`);
  assert.ok(fTR[1] > 190 && fTR[0] < 55 && fTR[2] < 90 && fTR[3] === 255, `Flat TR should be green, got ${fTR}`);
  assert.ok(fBL[2] > 220 && fBL[0] < 60 && fBL[1] < 130 && fBL[3] === 255, `Flat BL should be blue, got ${fBL}`);
  assert.ok(fBR[0] > 225 && fBR[1] > 180 && fBR[2] < 50 && fBR[3] === 255, `Flat BR should be gold, got ${fBR}`);

  // Verify clean rounded-corner clipping at all 4 bounding-box corners
  const flatCorners = [
    [flatBounds.x, flatBounds.y],
    [flatBounds.x + flatBounds.width - 1, flatBounds.y],
    [flatBounds.x, flatBounds.y + flatBounds.height - 1],
    [flatBounds.x + flatBounds.width - 1, flatBounds.y + flatBounds.height - 1],
  ];
  for (let i = 0; i < 4; i++) {
    const [cxCorner, cyCorner] = flatCorners[i];
    const px = getPixelRgba(rgbaFlat, frameW, cxCorner, cyCorner);
    assert.equal(px[3], 0, `Flatten rounded corner ${i} at (${cxCorner},${cyCorner}) should be transparent, got alpha=${px[3]}`);
  }

  // Verify flatten_overflow respects popScale when widthRatio is omitted
  const flatScale1 = measurePopoutBounds({
    screenContext,
    frameWidth: frameW,
    frameHeight: frameH,
    sourceUvRect,
    mode: "flatten_overflow",
    popScale: 1.0,
  });
  const flatScale135 = measurePopoutBounds({
    screenContext,
    frameWidth: frameW,
    frameHeight: frameH,
    sourceUvRect,
    mode: "flatten_overflow",
    popScale: 1.35,
  });
  assert.ok(flatScale1 && flatScale135);
  assert.ok(flatScale135.width > flatScale1.width * 1.3, `Expected flatten popScale=1.35 width > 1.3x (${flatScale135.width} vs ${flatScale1.width})`);

  // Verify anchorPx override and error / invisible guards
  const anchored = measurePopoutBounds({
    screenContext,
    frameWidth: frameW,
    frameHeight: frameH,
    sourceUvRect,
    mode: "flatten_overflow",
    widthRatio: 0.5,
    anchorPx: [200, 500],
  });
  assert.ok(anchored);
  assert.ok(Math.abs(anchored.x + anchored.width * 0.5 - 200) <= 1);
  assert.ok(Math.abs(anchored.y + anchored.height * 0.5 - 500) <= 1);

  assert.equal(
    renderUiPopout(ctxFlat, {
      screenContext: { ...screenContext, visible: false },
      frameWidth: frameW,
      frameHeight: frameH,
      sourceUvRect,
    }),
    null,
  );
  assert.throws(
    () =>
      renderUiPopout(ctxFlat, {
        screenContext,
        frameWidth: frameW,
        frameHeight: frameH,
        sourceUvRect: [0.8, 0.2, 0.5, 0.3],
      }),
    /Invalid sourceUvRect/,
  );
  assert.throws(
    () =>
      renderUiPopout(ctxFlat, {
        screenContext: { ...screenContext, screenRgb: new Uint8Array(12) },
        frameWidth: frameW,
        frameHeight: frameH,
        sourceUvRect,
      }),
    /byteLength mismatch/,
  );

  return { filledBase, filledPop, flatFilled };
}

function testMicroFxPrimitives() {
  const size = 320;
  const cx = 160;
  const cy = 160;

  // --- 1. renderTapRipple ---
  const cTapEarly = createCanvas(size, size);
  renderTapRipple(cTapEarly.getContext("2d"), {
    x: cx,
    y: cy,
    progress: 0.18,
    radiusPx: 96,
    colorRgb: [56, 189, 248],
    ringCount: 2,
    lineWidthPx: 4,
    opacity: 0.95,
  });
  const cTapLate = createCanvas(size, size);
  renderTapRipple(cTapLate.getContext("2d"), {
    x: cx,
    y: cy,
    progress: 0.72,
    radiusPx: 96,
    colorRgb: [56, 189, 248],
    ringCount: 2,
    lineWidthPx: 4,
    opacity: 0.95,
  });
  const tapEarlyRgba = cTapEarly.getContext("2d").getImageData(0, 0, size, size).data;
  const tapLateRgba = cTapLate.getContext("2d").getImageData(0, 0, size, size).data;
  const tapEarlyCount = countAlphaPixels(tapEarlyRgba, 8);
  const tapLateCount = countAlphaPixels(tapLateRgba, 8);
  const tapDiff = computeRgbaDiff(tapEarlyRgba, tapLateRgba);
  const tapEarlyMaxR = maxActiveRadiusFromCenter(tapEarlyRgba, size, size, cx, cy, 12);
  const tapLateMaxR = maxActiveRadiusFromCenter(tapLateRgba, size, size, cx, cy, 12);
  assert.ok(tapEarlyCount > 800 && tapLateCount > 800, `Tap ripple should render non-empty alpha (${tapEarlyCount}, ${tapLateCount})`);
  assert.ok(tapDiff.changedPixels > 1200, `Tap ripple states should have measurable diff, got ${tapDiff.changedPixels}`);
  assert.ok(tapLateMaxR > tapEarlyMaxR + 15, `Tap ripple should expand over progress (${tapEarlyMaxR.toFixed(1)} -> ${tapLateMaxR.toFixed(1)})`);

  // --- 2. renderShockwaveRing ---
  const cSwEarly = createCanvas(size, size);
  renderShockwaveRing(cSwEarly.getContext("2d"), {
    x: cx,
    y: cy,
    progress: 0.14,
    startRadiusPx: 20,
    endRadiusPx: 145,
    colorRgb: [99, 102, 241],
    ringCount: 2,
    lineWidthPx: 5,
    glowBlurPx: 14,
    opacity: 0.95,
  });
  const cSwLate = createCanvas(size, size);
  renderShockwaveRing(cSwLate.getContext("2d"), {
    x: cx,
    y: cy,
    progress: 0.62,
    startRadiusPx: 20,
    endRadiusPx: 145,
    colorRgb: [99, 102, 241],
    ringCount: 2,
    lineWidthPx: 5,
    glowBlurPx: 14,
    opacity: 0.95,
  });
  const swEarlyRgba = cSwEarly.getContext("2d").getImageData(0, 0, size, size).data;
  const swLateRgba = cSwLate.getContext("2d").getImageData(0, 0, size, size).data;
  const swEarlyCount = countAlphaPixels(swEarlyRgba, 8);
  const swLateCount = countAlphaPixels(swLateRgba, 8);
  const swDiff = computeRgbaDiff(swEarlyRgba, swLateRgba);
  const swEarlyMaxR = maxActiveRadiusFromCenter(swEarlyRgba, size, size, cx, cy, 12);
  const swLateMaxR = maxActiveRadiusFromCenter(swLateRgba, size, size, cx, cy, 12);
  assert.ok(swEarlyCount > 1500 && swLateCount > 2000, `Shockwave should render non-empty alpha (${swEarlyCount}, ${swLateCount})`);
  assert.ok(swDiff.changedPixels > 2500, `Shockwave states should have measurable diff, got ${swDiff.changedPixels}`);
  assert.ok(swLateMaxR > swEarlyMaxR + 20, `Shockwave should expand cleanly (${swEarlyMaxR.toFixed(1)} -> ${swLateMaxR.toFixed(1)})`);

  // --- 3. renderMotionAsset: padlock (progress=0 open vs progress=1 locked + emitShockwave) ---
  const cLockOpen = createCanvas(size, size);
  assert.equal(
    renderMotionAsset(cLockOpen.getContext("2d"), {
      kind: "padlock",
      x: cx,
      y: cy,
      sizePx: 150,
      progress: 0,
      triggerProgress: 0.5,
      openAngleDeg: 28,
      glowRgb: [56, 189, 248],
      glowBlurPx: 18,
    }),
    true,
  );
  const cLockShut = createCanvas(size, size);
  assert.equal(
    renderMotionAsset(cLockShut.getContext("2d"), {
      kind: "padlock",
      x: cx,
      y: cy,
      sizePx: 150,
      progress: 1,
      triggerProgress: 0.5,
      openAngleDeg: 28,
      glowRgb: [56, 189, 248],
      glowBlurPx: 18,
    }),
    true,
  );
  const lockOpenRgba = cLockOpen.getContext("2d").getImageData(0, 0, size, size).data;
  const lockShutRgba = cLockShut.getContext("2d").getImageData(0, 0, size, size).data;
  const lockOpenCount = countAlphaPixels(lockOpenRgba, 16);
  const lockShutCount = countAlphaPixels(lockShutRgba, 16);
  const lockDiff = computeRgbaDiff(lockOpenRgba, lockShutRgba);
  assert.ok(lockOpenCount > 6000 && lockShutCount > 6000, `Padlock should render rich glassmorphic pixels (${lockOpenCount}, ${lockShutCount})`);
  assert.ok(lockDiff.changedPixels > 800, `Padlock open (p=0) vs locked (p=1) must differ visibly, got ${lockDiff.changedPixels}`);

  // Padlock with built-in emitShockwave at closure burst vs without
  const cLockBurstOn = createCanvas(size, size);
  renderMotionAsset(cLockBurstOn.getContext("2d"), {
    kind: "padlock",
    x: cx,
    y: cy,
    sizePx: 130,
    progress: 0.72,
    triggerProgress: 0.5,
    emitShockwave: true,
    glowRgb: [56, 189, 248],
  });
  const cLockBurstOff = createCanvas(size, size);
  renderMotionAsset(cLockBurstOff.getContext("2d"), {
    kind: "padlock",
    x: cx,
    y: cy,
    sizePx: 130,
    progress: 0.72,
    triggerProgress: 0.5,
    emitShockwave: false,
    glowRgb: [56, 189, 248],
  });
  const lockBurstDiff = computeRgbaDiff(
    cLockBurstOn.getContext("2d").getImageData(0, 0, size, size).data,
    cLockBurstOff.getContext("2d").getImageData(0, 0, size, size).data,
  );
  assert.ok(lockBurstDiff.changedPixels > 1000, `Padlock emitShockwave should produce visible burst pixels, got ${lockBurstDiff.changedPixels}`);

  // Padlock with inner iconGlyph
  const cLockGlyph = createCanvas(size, size);
  renderMotionAsset(cLockGlyph.getContext("2d"), {
    kind: "padlock",
    x: cx,
    y: cy,
    sizePx: 150,
    progress: 1,
    iconGlyph: "2FA",
  });
  assert.ok(countAlphaPixels(cLockGlyph.getContext("2d").getImageData(0, 0, size, size).data, 16) > 5000);

  // --- 4. renderMotionAsset: shield_check (progress animation + sparkle) ---
  const cShieldEarly = createCanvas(size, size);
  renderMotionAsset(cShieldEarly.getContext("2d"), {
    kind: "shield_check",
    x: cx,
    y: cy,
    sizePx: 150,
    progress: 0.12,
    colorRgb: [16, 185, 129],
    accentRgb: [52, 211, 153],
    checkRgb: [255, 255, 255],
    sparkle: true,
  });
  const cShieldFullSparkle = createCanvas(size, size);
  renderMotionAsset(cShieldFullSparkle.getContext("2d"), {
    kind: "shield_check",
    x: cx,
    y: cy,
    sizePx: 150,
    progress: 1.0,
    colorRgb: [16, 185, 129],
    accentRgb: [52, 211, 153],
    checkRgb: [255, 255, 255],
    sparkle: true,
  });
  const cShieldNoSparkle = createCanvas(size, size);
  renderMotionAsset(cShieldNoSparkle.getContext("2d"), {
    kind: "shield_check",
    x: cx,
    y: cy,
    sizePx: 150,
    progress: 1.0,
    colorRgb: [16, 185, 129],
    accentRgb: [52, 211, 153],
    checkRgb: [255, 255, 255],
    sparkle: false,
  });
  const shieldEarlyRgba = cShieldEarly.getContext("2d").getImageData(0, 0, size, size).data;
  const shieldSparkleRgba = cShieldFullSparkle.getContext("2d").getImageData(0, 0, size, size).data;
  const shieldNoSparkleRgba = cShieldNoSparkle.getContext("2d").getImageData(0, 0, size, size).data;
  const shieldAnimDiff = computeRgbaDiff(shieldEarlyRgba, shieldSparkleRgba);
  const shieldSparkleDiff = computeRgbaDiff(shieldSparkleRgba, shieldNoSparkleRgba);
  assert.ok(countAlphaPixels(shieldSparkleRgba, 16) > 8000, "shield_check should render full shield alpha");
  assert.ok(shieldAnimDiff.changedPixels > 3000, `shield_check early vs complete should differ visibly, got ${shieldAnimDiff.changedPixels}`);
  assert.ok(shieldSparkleDiff.changedPixels > 250, `shield_check sparkle=true vs false should add visible 4-point sparkles, got ${shieldSparkleDiff.changedPixels}`);

  // --- 5. renderMotionAsset: external multi-frame sequence + single image ---
  assert.equal(selectMotionAssetFrameIndex(0, 3), 0);
  assert.equal(selectMotionAssetFrameIndex(0.49, 3), 0);
  assert.equal(selectMotionAssetFrameIndex(0.5, 3), 1);
  assert.equal(selectMotionAssetFrameIndex(0.99, 3), 1);
  assert.equal(selectMotionAssetFrameIndex(1.0, 3), 2);

  const makeSolidFrame = (rgb) => {
    const c = createCanvas(64, 64);
    const ctx = c.getContext("2d");
    ctx.fillStyle = `rgb(${rgb[0]}, ${rgb[1]}, ${rgb[2]})`;
    ctx.fillRect(0, 0, 64, 64);
    return c;
  };
  const seqFrames = [
    makeSolidFrame([230, 35, 35]),
    makeSolidFrame([30, 210, 80]),
    makeSolidFrame([35, 95, 240]),
  ];

  const renderSeqAt = (progress) => {
    const c = createCanvas(size, size);
    const ok = renderMotionAsset(c.getContext("2d"), {
      kind: "external",
      x: cx,
      y: cy,
      sizePx: 110,
      scale: 1.0,
      rotationDeg: 0,
      opacity: 1,
      progress,
      images: seqFrames,
    });
    assert.equal(ok, true);
    return c.getContext("2d").getImageData(0, 0, size, size).data;
  };

  const ext0 = renderSeqAt(0.0);
  const ext1 = renderSeqAt(0.5);
  const ext2 = renderSeqAt(1.0);
  const px0 = getPixelRgba(ext0, size, cx, cy);
  const px1 = getPixelRgba(ext1, size, cx, cy);
  const px2 = getPixelRgba(ext2, size, cx, cy);
  assert.ok(px0[0] > 210 && px0[1] < 50 && px0[3] === 255, `Frame 0 should be red, got ${px0}`);
  assert.ok(px1[1] > 190 && px1[0] < 50 && px1[3] === 255, `Frame 1 should be green, got ${px1}`);
  assert.ok(px2[2] > 220 && px2[0] < 50 && px2[3] === 255, `Frame 2 should be blue, got ${px2}`);
  assert.ok(computeRgbaDiff(ext0, ext1).changedPixels > 10000);
  assert.ok(computeRgbaDiff(ext1, ext2).changedPixels > 10000);

  // Single image + glow + rotation
  const cExtSingle = createCanvas(size, size);
  assert.equal(
    renderMotionAsset(cExtSingle.getContext("2d"), {
      kind: "external",
      x: cx,
      y: cy,
      sizePx: 90,
      scale: 1.1,
      rotationDeg: 18,
      opacity: 0.9,
      progress: 0.5,
      image: seqFrames[2],
      glowRgb: [56, 189, 248],
      glowBlurPx: 16,
    }),
    true,
  );
  assert.ok(countAlphaPixels(cExtSingle.getContext("2d").getImageData(0, 0, size, size).data, 16) > 8000);

  return {
    tapDiffPx: tapDiff.changedPixels,
    shockwaveDiffPx: swDiff.changedPixels,
    padlockOpenVsShutDiffPx: lockDiff.changedPixels,
    padlockBurstDiffPx: lockBurstDiff.changedPixels,
    shieldAnimDiffPx: shieldAnimDiff.changedPixels,
    shieldSparkleDiffPx: shieldSparkleDiff.changedPixels,
  };
}

function measureAlphaRegionStats(rgba, width, height, { minAlpha = 16, xMin = 0, xMax = width - 1, yMin = 0, yMax = height - 1 } = {}) {
  let count = 0;
  let minX = width;
  let maxX = -1;
  let minY = height;
  let maxY = -1;
  let maxAlpha = 0;
  let weightedY = 0;
  let totalWeight = 0;
  const x0 = Math.max(0, Math.floor(xMin));
  const x1 = Math.min(width - 1, Math.ceil(xMax));
  const y0 = Math.max(0, Math.floor(yMin));
  const y1 = Math.min(height - 1, Math.ceil(yMax));
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const a = rgba[(y * width + x) * 4 + 3];
      if (a > maxAlpha) maxAlpha = a;
      if (a >= minAlpha) {
        count++;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
        weightedY += y * a;
        totalWeight += a;
      }
    }
  }
  return {
    count,
    minX,
    maxX,
    minY,
    maxY,
    maxAlpha,
    meanY: totalWeight > 0 ? weightedY / totalWeight : Number.NaN,
  };
}

function testPadlockShackleOnlyAndGlassWash() {
  const size = 320;
  const cx = 160;
  const cy = 160;
  const sizePx = 140;
  const topEdgeY = cy - sizePx * 0.46; // 95.6
  const belowTopEdgeStartY = Math.ceil(topEdgeY); // 96

  // 1. Shackle-only slide_down with bodyOpacity=0, showKeyhole=false, glassWashOpacity=0
  const renderSlideOnly = (progress, overrides = {}) => {
    const c = createCanvas(size, size);
    const ok = renderMotionAsset(c.getContext("2d"), {
      kind: "padlock",
      x: cx,
      y: cy,
      sizePx,
      progress,
      triggerProgress: 0.5,
      bodyOpacity: 0,
      showKeyhole: false,
      shackleMotion: "slide_down",
      glassWashOpacity: 0,
      shackleColorRgb: [255, 255, 255],
      glowRgb: [255, 255, 255],
      glowOpacity: 0.55,
      glowBlurPx: 14,
      emitShockwave: false,
      ...overrides,
    });
    assert.equal(ok, true);
    return c.getContext("2d").getImageData(0, 0, size, size).data;
  };

  const openRgba = renderSlideOnly(0.1);
  const lockedRgba = renderSlideOnly(0.9);

  // Card center pixel must be 100% transparent (alpha === 0) both open and locked
  assert.equal(
    getPixelRgba(openRgba, size, cx, cy)[3],
    0,
    `Shackle-only open (p=0.1) card center must be 100% transparent, got alpha=${getPixelRgba(openRgba, size, cx, cy)[3]}`,
  );
  assert.equal(
    getPixelRgba(lockedRgba, size, cx, cy)[3],
    0,
    `Shackle-only locked (p=0.9) card center must be 100% transparent, got alpha=${getPixelRgba(lockedRgba, size, cx, cy)[3]}`,
  );

  // Shackle must render strictly above topEdgeY (zero pixels at or below ceil(topEdgeY))
  const openBelow = measureAlphaRegionStats(openRgba, size, size, {
    minAlpha: 1,
    yMin: belowTopEdgeStartY,
    yMax: size - 1,
  });
  const lockedBelow = measureAlphaRegionStats(lockedRgba, size, size, {
    minAlpha: 1,
    yMin: belowTopEdgeStartY,
    yMax: size - 1,
  });
  assert.equal(openBelow.count, 0, `Shackle-only open leaked ${openBelow.count} pixels below top edge y=${belowTopEdgeStartY}`);
  assert.equal(lockedBelow.count, 0, `Shackle-only locked leaked ${lockedBelow.count} pixels below top edge y=${belowTopEdgeStartY}`);

  // Luminous U-shackle renders cleanly above topEdgeY and moves measurably downward (p=0.1 -> p=0.9)
  const openAbove = measureAlphaRegionStats(openRgba, size, size, {
    minAlpha: 80,
    yMin: 0,
    yMax: belowTopEdgeStartY - 1,
  });
  const lockedAbove = measureAlphaRegionStats(lockedRgba, size, size, {
    minAlpha: 80,
    yMin: 0,
    yMax: belowTopEdgeStartY - 1,
  });
  assert.ok(openAbove.count > 600, `Expected luminous open shackle above top edge, got ${openAbove.count} px`);
  assert.ok(lockedAbove.count > 600, `Expected luminous locked shackle above top edge, got ${lockedAbove.count} px`);
  assert.ok(
    lockedAbove.minY > openAbove.minY + 12,
    `Shackle crown should move measurably downward from p=0.1 to p=0.9 (${openAbove.minY} -> ${lockedAbove.minY})`,
  );
  assert.ok(
    lockedAbove.meanY > openAbove.meanY + 10,
    `Shackle vertical centroid should move downward from p=0.1 to p=0.9 (${openAbove.meanY.toFixed(1)} -> ${lockedAbove.meanY.toFixed(1)})`,
  );

  // Right leg lifts open above topEdgeY at p=0.1 and slides straight down flush into topEdgeY at p=0.9
  const openRightLeg = measureAlphaRegionStats(openRgba, size, size, {
    minAlpha: 100,
    xMin: cx + 10,
    xMax: size - 1,
    yMin: 0,
    yMax: belowTopEdgeStartY - 1,
  });
  const lockedRightLeg = measureAlphaRegionStats(lockedRgba, size, size, {
    minAlpha: 100,
    xMin: cx + 10,
    xMax: size - 1,
    yMin: 0,
    yMax: belowTopEdgeStartY - 1,
  });
  assert.ok(
    lockedRightLeg.maxY > openRightLeg.maxY + 10,
    `Right shackle leg should slide measurably downward (${openRightLeg.maxY} -> ${lockedRightLeg.maxY})`,
  );
  assert.ok(
    Math.abs(lockedRightLeg.maxY - Math.floor(topEdgeY)) <= 2,
    `Locked right shackle leg should sit flush at top edge y~${Math.floor(topEdgeY)}, got ${lockedRightLeg.maxY}`,
  );

  // shackleWidthRatio widens/narrows shackle outer width cleanly
  const narrowRgba = renderSlideOnly(0.9, { shackleWidthRatio: 0.35, glowBlurPx: 4 });
  const wideRgba = renderSlideOnly(0.9, { shackleWidthRatio: 0.85, glowBlurPx: 4 });
  const narrowBox = measureAlphaRegionStats(narrowRgba, size, size, { minAlpha: 120, yMax: belowTopEdgeStartY - 1 });
  const wideBox = measureAlphaRegionStats(wideRgba, size, size, { minAlpha: 120, yMax: belowTopEdgeStartY - 1 });
  const narrowSpan = narrowBox.maxX - narrowBox.minX;
  const wideSpan = wideBox.maxX - wideBox.minX;
  assert.ok(
    wideSpan > narrowSpan + 45,
    `shackleWidthRatio=0.85 (${wideSpan}px) should render much wider than 0.35 (${narrowSpan}px)`,
  );

  // 2. Subtle frosted glass wash (glassWashOpacity: 0.25) near closure
  const washBeforeRgba = renderSlideOnly(0.1, { glassWashOpacity: 0.25 });
  assert.equal(
    getPixelRgba(washBeforeRgba, size, cx, cy)[3],
    0,
    "Glass wash should remain inactive before lock closure starts (p=0.1)",
  );
  const washCloseRgba = renderSlideOnly(0.64, { glassWashOpacity: 0.25 });
  const washCenterAlpha = getPixelRgba(washCloseRgba, size, cx, cy)[3];
  assert.ok(
    washCenterAlpha > 0 && washCenterAlpha < 120,
    `glassWashOpacity=0.25 near closure should yield subtle non-opaque wash (0 < alpha < 120), got ${washCenterAlpha}`,
  );
  assert.ok(
    washCenterAlpha <= Math.ceil(0.25 * 255) + 1,
    `glassWashOpacity=0.25 wash alpha (${washCenterAlpha}) must stay <= 0.25*255`,
  );
  const washCardStats = measureAlphaRegionStats(washCloseRgba, size, size, {
    minAlpha: 8,
    yMin: belowTopEdgeStartY,
    yMax: size - 1,
  });
  assert.ok(washCardStats.count > 5000, `Expected glass wash across card region, got ${washCardStats.count} px`);
  assert.ok(
    washCardStats.maxAlpha < 120,
    `Glass wash max alpha inside card must stay non-opaque (< 120), got ${washCardStats.maxAlpha}`,
  );

  // 3. emitShockwave: true produces measurable expanding double concentric ring pixels after closure
  const swEarlyRgba = renderSlideOnly(0.66, { emitShockwave: true, shockwaveRadiusPx: 150 });
  const swMidRgba = renderSlideOnly(0.74, { emitShockwave: true, shockwaveRadiusPx: 150 });
  const swLateRgba = renderSlideOnly(0.84, { emitShockwave: true, shockwaveRadiusPx: 150 });
  const swOffRgba = renderSlideOnly(0.74, { emitShockwave: false, shockwaveRadiusPx: 150 });

  const swDeltaDiff = computeRgbaDiff(swMidRgba, swOffRgba);
  assert.ok(
    swDeltaDiff.changedPixels > 2000,
    `slide_down emitShockwave=true should emit visible ring pixels vs false, got ${swDeltaDiff.changedPixels}`,
  );
  // Center pixel remains transparent even while shockwave expands around the card
  assert.equal(
    getPixelRgba(swMidRgba, size, cx, cy)[3],
    0,
    `Shockwave rings should not occlude card center pixel (alpha=${getPixelRgba(swMidRgba, size, cx, cy)[3]})`,
  );

  // Measure ring expansion radius below the shackle band (y >= belowTopEdgeStartY)
  const measureRingMaxRadius = (rgba) => {
    let maxR = 0;
    for (let y = belowTopEdgeStartY; y < size; y++) {
      for (let x = 0; x < size; x++) {
        if (rgba[(y * size + x) * 4 + 3] >= 12) {
          const r = Math.hypot(x - cx, y - cy);
          if (r > maxR) maxR = r;
        }
      }
    }
    return maxR;
  };
  const swEarlyR = measureRingMaxRadius(swEarlyRgba);
  const swLateR = measureRingMaxRadius(swLateRgba);
  assert.ok(
    swLateR > swEarlyR + 15,
    `Shockwave rings should expand measurably after lock closure (${swEarlyR.toFixed(1)} -> ${swLateR.toFixed(1)})`,
  );

  // 4. Default swing mode also supports bodyOpacity=0 + showKeyhole=false cleanly
  const cSwingBare = createCanvas(size, size);
  renderMotionAsset(cSwingBare.getContext("2d"), {
    kind: "padlock",
    x: cx,
    y: cy,
    sizePx,
    progress: 0.9,
    bodyOpacity: 0,
    showKeyhole: false,
    shackleMotion: "swing",
    glowRgb: [56, 189, 248],
  });
  const swingBareRgba = cSwingBare.getContext("2d").getImageData(0, 0, size, size).data;
  const swingBodyCenterY = Math.round(cy + sizePx * (0.54 * 0.34));
  assert.equal(
    getPixelRgba(swingBareRgba, size, cx, swingBodyCenterY)[3],
    0,
    "swing mode with bodyOpacity=0 and showKeyhole=false should leave body center transparent",
  );
  assert.ok(countAlphaPixels(swingBareRgba, 40) > 400, "swing mode with bodyOpacity=0 should still render shackle");

  return {
    openMinY: openAbove.minY,
    lockedMinY: lockedAbove.minY,
    openRightLegMaxY: openRightLeg.maxY,
    lockedRightLegMaxY: lockedRightLeg.maxY,
    narrowSpan,
    wideSpan,
    washCenterAlpha,
    swDeltaPx: swDeltaDiff.changedPixels,
    swEarlyR: Number(swEarlyR.toFixed(1)),
    swLateR: Number(swLateR.toFixed(1)),
  };
}

const homographyStats = testHomographyMath();
const popoutStats = testUiPopoutModes();
const microFxStats = testMicroFxPrimitives();
const padlockSlideWashStats = testPadlockShackleOnlyAndGlassWash();

console.log(
  JSON.stringify(
    {
      ok: true,
      suite: "v3-popout-fx",
      homographyStats,
      popoutStats,
      microFxStats,
      padlockSlideWashStats,
    },
    null,
    2,
  ),
);
