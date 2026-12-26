import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const require = createRequire(import.meta.url);
const wasm = require(path.join(ROOT, "pkg", "vita_mockup_wasm.js"));

/**
 * Builds a deterministic synthetic Pass 1 fixture with:
 * - Frame size: 160x160
 * - Tight bbox: x=16, y=16, w=128, h=128
 * - Outer 16px bezel ring inside bbox: opaque 3D body with high-contrast alternating stripe pattern
 *   (so any accidental blur/dim bleed onto the body is immediately caught bit-for-bit)
 * - 1px AA seam at bezel/screen boundary: blended 50% body + 50% screen + glass_spec
 * - Interior 94x94 region (bbox local [17..111) x [17..111)): 100% opaque screen with non-zero glass_spec
 * - Exact 1:1 screen homography mapping frame pixels [32..128) x [32..128) -> UV [0..1] x [0..1]
 */
function buildSyntheticPass1Fixture() {
  const frameWidth = 160;
  const frameHeight = 160;
  const bboxX = 16;
  const bboxY = 16;
  const bboxW = 128;
  const bboxH = 128;
  const pixels = bboxW * bboxH;

  const bodyRgba = new Uint8Array(pixels * 4);
  const screenAlpha = new Uint8Array(pixels);
  const glassSpec = new Uint8Array(pixels * 3);

  const bodyOnlyFrameOffsets = [];
  const screenInteriorFrameOffsets = [];
  const blendedEdgeFrameOffsets = [];

  for (let ly = 0; ly < bboxH; ly++) {
    for (let lx = 0; lx < bboxW; lx++) {
      const localIdx = ly * bboxW + lx;
      const fx = bboxX + lx;
      const fy = bboxY + ly;
      const frameOffset = (fy * frameWidth + fx) * 3;
      const isOuterBezel = lx < 16 || lx >= 112 || ly < 16 || ly >= 112;
      const isSeam = !isOuterBezel && (lx === 16 || lx === 111 || ly === 16 || ly === 111);

      if (isOuterBezel) {
        // Sharp alternating metallic bezel pattern to prove zero blur/dim leakage onto body.
        const stripe = ((lx + ly) % 2 === 0) ? 220 : 40;
        bodyRgba[localIdx * 4] = stripe;
        bodyRgba[localIdx * 4 + 1] = (stripe + 20) & 255;
        bodyRgba[localIdx * 4 + 2] = 180;
        bodyRgba[localIdx * 4 + 3] = 255;
        screenAlpha[localIdx] = 0;
        bodyOnlyFrameOffsets.push(frameOffset);
      } else if (isSeam) {
        bodyRgba[localIdx * 4] = 50;
        bodyRgba[localIdx * 4 + 1] = 60;
        bodyRgba[localIdx * 4 + 2] = 70;
        bodyRgba[localIdx * 4 + 3] = 128;
        screenAlpha[localIdx] = 127;
        glassSpec[localIdx * 3] = 32;
        glassSpec[localIdx * 3 + 1] = 32;
        glassSpec[localIdx * 3 + 2] = 32;
        blendedEdgeFrameOffsets.push(frameOffset);
      } else {
        bodyRgba[localIdx * 4 + 3] = 0;
        screenAlpha[localIdx] = 255;
        // Uniform subtle glass Fresnel sheen on interior screen.
        glassSpec[localIdx * 3] = 48;
        glassSpec[localIdx * 3 + 1] = 48;
        glassSpec[localIdx * 3 + 2] = 48;
        screenInteriorFrameOffsets.push(frameOffset);
      }
    }
  }

  // Screen interior maps frame [32, 128) -> UV [0, 1] (width=96, height=96).
  const invSpan = 1.0 / 96.0;
  const metaJson = JSON.stringify({
    frameWidth,
    frameHeight,
    bboxX,
    bboxY,
    bboxW,
    bboxH,
    screens: [
      {
        screen_id: 0,
        visible: true,
        homography_px_to_uv: [
          invSpan, 0, -32 * invSpan,
          0, invSpan, -32 * invSpan,
          0, 0, 1,
        ],
        screen_bbox: { x: 32, y: 32, w: 96, h: 96 },
        projected_width_px: 96,
        projected_height_px: 96,
      },
    ],
  });

  return {
    frameWidth,
    frameHeight,
    metaJson,
    bodyRgba,
    screenAlpha,
    glassSpec,
    bodyOnlyFrameOffsets,
    screenInteriorFrameOffsets,
    blendedEdgeFrameOffsets,
  };
}

function makeSolidScreenRgb(width, height, rgb) {
  const buf = new Uint8Array(width * height * 3);
  for (let i = 0; i < width * height; i++) {
    buf[i * 3] = rgb[0];
    buf[i * 3 + 1] = rgb[1];
    buf[i * 3 + 2] = rgb[2];
  }
  return buf;
}

function makeCheckerboardScreenRgb(width, height, cellPx) {
  const buf = new Uint8Array(width * height * 3);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const on = ((Math.floor(x / cellPx) + Math.floor(y / cellPx)) & 1) === 0;
      const v = on ? 245 : 15;
      const idx = (y * width + x) * 3;
      buf[idx] = v;
      buf[idx + 1] = v;
      buf[idx + 2] = v;
    }
  }
  return buf;
}

function assertOffsetsBitIdentical(bufA, bufB, offsets, label) {
  assert.ok(offsets.length > 0, `${label}: expected non-empty offset list`);
  for (const off of offsets) {
    if (bufA[off] !== bufB[off] || bufA[off + 1] !== bufB[off + 1] || bufA[off + 2] !== bufB[off + 2]) {
      assert.fail(
        `${label}: mismatch at byte offset ${off}: A=[${bufA[off]},${bufA[off + 1]},${bufA[off + 2]}] vs B=[${bufB[off]},${bufB[off + 1]},${bufB[off + 2]}]`,
      );
    }
  }
}

function computeRegionStats(frameRgb, frameWidth, x0, y0, x1, y1) {
  let count = 0;
  let sum = 0;
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const idx = (y * frameWidth + x) * 3;
      sum += frameRgb[idx];
      count++;
    }
  }
  const mean = sum / count;
  let sqSum = 0;
  let gradSum = 0;
  let gradCount = 0;
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const idx = (y * frameWidth + x) * 3;
      const diff = frameRgb[idx] - mean;
      sqSum += diff * diff;
      if (x + 1 < x1) {
        const rightIdx = (y * frameWidth + (x + 1)) * 3;
        gradSum += Math.abs(frameRgb[rightIdx] - frameRgb[idx]);
        gradCount++;
      }
      if (y + 1 < y1) {
        const downIdx = ((y + 1) * frameWidth + x) * 3;
        gradSum += Math.abs(frameRgb[downIdx] - frameRgb[idx]);
        gradCount++;
      }
    }
  }
  return {
    mean,
    variance: sqSum / count,
    meanEdgeGradient: gradSum / gradCount,
  };
}

function assertBuffersExactEqual(a, b, label) {
  assert.equal(a.length, b.length, `${label}: buffer lengths differ (${a.length} vs ${b.length})`);
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) {
      assert.fail(`${label}: first byte mismatch at index ${i} (${a[i]} !== ${b[i]})`);
    }
  }
}

function readPixel(buf, width, x, y) {
  const idx = (y * width + x) * 3;
  return [buf[idx], buf[idx + 1], buf[idx + 2]];
}

function testScreenDimAndGlassPreservation(fix) {
  const screenRgb = makeSolidScreenRgb(96, 96, [220, 170, 110]);
  const baseParams = {
    anisoMaxTaps: 8,
    glassReflectionIntensity: 0.0,
    background: { type: "solid", rgb: [12, 16, 24] },
    rgbaOutput: false,
  };

  const sharp = wasm.composite_pass2_frame_v2(
    fix.metaJson, fix.bodyRgba, fix.screenAlpha, fix.glassSpec,
    screenRgb, 96, 96, undefined, JSON.stringify({ ...baseParams, screenDim: 0.0 }),
  );
  const dimmed = wasm.composite_pass2_frame_v2(
    fix.metaJson, fix.bodyRgba, fix.screenAlpha, fix.glassSpec,
    screenRgb, 96, 96, undefined, JSON.stringify({ ...baseParams, screenDim: 0.5 }),
  );
  const blackWithSpec = wasm.composite_pass2_frame_v2(
    fix.metaJson, fix.bodyRgba, fix.screenAlpha, fix.glassSpec,
    screenRgb, 96, 96, undefined, JSON.stringify({ ...baseParams, glassReflectionIntensity: 0.5, screenDim: 1.0 }),
  );

  // (a) Body pixels stay bit-for-bit identical under screenDim.
  assertOffsetsBitIdentical(sharp, dimmed, fix.bodyOnlyFrameOffsets, "screenDim=0.5 body pixels");
  assertOffsetsBitIdentical(sharp, blackWithSpec, fix.bodyOnlyFrameOffsets, "screenDim=1.0 body pixels");

  // Screen interior darkens cleanly in linear light.
  const sharpCenter = readPixel(sharp, fix.frameWidth, 80, 80);
  const dimCenter = readPixel(dimmed, fix.frameWidth, 80, 80);
  assert.ok(Math.abs(sharpCenter[0] - 220) <= 1, `Expected sharp R~220, got ${sharpCenter[0]}`);
  assert.ok(dimCenter[0] < sharpCenter[0] - 40 && dimCenter[0] > 120, `Expected dimmed R in (120,180), got ${dimCenter[0]}`);
  assert.ok(dimCenter[1] < sharpCenter[1] - 30, `Expected dimmed G < ${sharpCenter[1] - 30}, got ${dimCenter[1]}`);
  assert.ok(dimCenter[2] < sharpCenter[2] - 20, `Expected dimmed B < ${sharpCenter[2] - 20}, got ${dimCenter[2]}`);

  // Blended bezel/screen seam also dims compared to sharp.
  const seamOff = fix.blendedEdgeFrameOffsets[10];
  assert.ok(dimmed[seamOff] < sharp[seamOff], "Blended edge screen contribution must also dim");

  // With screenDim=1.0 and glassReflectionIntensity=0.5, Fresnel glass_spec remains intact (>100 sRGB).
  const specCenter = readPixel(blackWithSpec, fix.frameWidth, 80, 80);
  assert.ok(specCenter[0] > 100 && specCenter[0] === specCenter[1] && specCenter[1] === specCenter[2],
    `Expected neutral Fresnel specular > 100 when screenDim=1.0, got ${JSON.stringify(specCenter)}`);

  return { sharpCenter, dimCenter, specCenter };
}

function testScreenBlurCheckerboardAndSharpBezel(fix) {
  const checkerRgb = makeCheckerboardScreenRgb(96, 96, 4);
  const baseParams = {
    anisoMaxTaps: 8,
    glassReflectionIntensity: 0.0,
    background: { type: "solid", rgb: [12, 16, 24] },
    rgbaOutput: false,
  };

  const sharp = wasm.composite_pass2_frame_v2(
    fix.metaJson, fix.bodyRgba, fix.screenAlpha, fix.glassSpec,
    checkerRgb, 96, 96, undefined, JSON.stringify({ ...baseParams, screenBlurPx: 0 }),
  );
  const blurred = wasm.composite_pass2_frame_v2(
    fix.metaJson, fix.bodyRgba, fix.screenAlpha, fix.glassSpec,
    checkerRgb, 96, 96, undefined, JSON.stringify({ ...baseParams, screenBlurPx: 12 }),
  );

  // (b) High-contrast metallic bezel/body pixels stay 100% razor-sharp & bit-for-bit identical.
  assertOffsetsBitIdentical(sharp, blurred, fix.bodyOnlyFrameOffsets, "screenBlurPx=12 body/bezel pixels");

  // Screen interior checkerboard variance & edge gradient drop sharply.
  const sharpStats = computeRegionStats(sharp, fix.frameWidth, 36, 36, 124, 124);
  const blurStats = computeRegionStats(blurred, fix.frameWidth, 36, 36, 124, 124);
  assert.ok(
    blurStats.variance < sharpStats.variance * 0.05,
    `Expected >95% variance drop with screenBlurPx=12 (sharp=${sharpStats.variance.toFixed(1)}, blur=${blurStats.variance.toFixed(1)})`,
  );
  assert.ok(
    blurStats.meanEdgeGradient < sharpStats.meanEdgeGradient * 0.15,
    `Expected >85% edge gradient drop with screenBlurPx=12 (sharp=${sharpStats.meanEdgeGradient.toFixed(2)}, blur=${blurStats.meanEdgeGradient.toFixed(2)})`,
  );

  return { sharpStats, blurStats };
}

function testScreenRedactRectsUv(fix) {
  const baseRgb = makeSolidScreenRgb(96, 96, [24, 48, 84]);
  const redactColor = [235, 220, 200];
  const redactRects = [
    { u: 0.25, v: 0.25, w: 0.5, h: 0.5, radiusUv: 0.125, rgb: redactColor },
  ];
  const params = {
    anisoMaxTaps: 8,
    glassReflectionIntensity: 0.0,
    background: { type: "solid", rgb: [12, 16, 24] },
    rgbaOutput: false,
    screenRedactRects: redactRects,
  };

  const unredacted = wasm.composite_pass2_frame_v2(
    fix.metaJson, fix.bodyRgba, fix.screenAlpha, fix.glassSpec,
    baseRgb, 96, 96, undefined, JSON.stringify({ ...params, screenRedactRects: [] }),
  );
  const redacted = wasm.composite_pass2_frame_v2(
    fix.metaJson, fix.bodyRgba, fix.screenAlpha, fix.glassSpec,
    baseRgb, 96, 96, undefined, JSON.stringify(params),
  );

  // Body remains bit-for-bit identical.
  assertOffsetsBitIdentical(unredacted, redacted, fix.bodyOnlyFrameOffsets, "screenRedactRects body pixels");

  // (c) Verify exact UV coordinates in screen space (frame [32..128) -> UV [0..1]):
  // Center (u=0.5, v=0.5) => frame (80, 80) must be exact redactColor.
  const centerPx = readPixel(redacted, fix.frameWidth, 80, 80);
  for (let c = 0; c < 3; c++) {
    assert.ok(Math.abs(centerPx[c] - redactColor[c]) <= 1, `Center redact channel ${c} mismatch: ${centerPx[c]} vs ${redactColor[c]}`);
  }

  // Outside rect (u=0.1, v=0.1) => frame (41, 41) must remain base screen color.
  const outsidePx = readPixel(redacted, fix.frameWidth, 41, 41);
  for (let c = 0; c < 3; c++) {
    assert.ok(Math.abs(outsidePx[c] - [24, 48, 84][c]) <= 1, `Outside redact channel ${c} changed: ${outsidePx[c]}`);
  }

  // Top-left bounding-box corner of rect: u=0.25, v=0.25 => screen pixel (24, 24) => frame (56, 56).
  // Because radiusUv=0.125 => 12px circular corner radius, pixel (56, 56) is OUTSIDE the rounded arc!
  const carvedCornerPx = readPixel(redacted, fix.frameWidth, 56, 56);
  for (let c = 0; c < 3; c++) {
    assert.ok(Math.abs(carvedCornerPx[c] - [24, 48, 84][c]) <= 1,
      `Rounded corner pixel (56,56) should remain untouched base screen color, got ${JSON.stringify(carvedCornerPx)}`);
  }

  // Past the corner radius along the top edge: screen pixel (48, 26) => frame (80, 58) is strictly inside.
  const topMidInsidePx = readPixel(redacted, fix.frameWidth, 80, 58);
  for (let c = 0; c < 3; c++) {
    assert.ok(Math.abs(topMidInsidePx[c] - redactColor[c]) <= 1,
      `Top-edge interior pixel (80,58) should be redacted, got ${JSON.stringify(topMidInsidePx)}`);
  }

  return { centerPx, outsidePx, carvedCornerPx };
}

function testVideoCompositorStatefulTransitionsAndParity(fix) {
  const checkerRgb = makeCheckerboardScreenRgb(96, 96, 4);
  const baseParams = {
    anisoMaxTaps: 8,
    glassReflectionIntensity: 0.04,
    background: { type: "solid", rgb: [18, 22, 30] },
    rgbaOutput: false,
  };
  const redactRects = [
    { u: 0.2, v: 0.3, w: 0.6, h: 0.25, radiusUv: 0.06, rgb: [190, 200, 215] },
  ];

  const comp = new wasm.VideoCompositor(fix.frameWidth, fix.frameHeight, JSON.stringify(baseParams), undefined);
  try {
    // Upload screen ONCE while FX is OFF.
    comp.update_screen(checkerRgb, 96, 96);
    const frameSharpInitial = comp.composite_frame(fix.metaJson, fix.bodyRgba, fix.screenAlpha, fix.glassSpec);

    // (e) Parity check: sharp VideoCompositor == sharp stateless composite_pass2_frame_v2.
    const statelessSharp = wasm.composite_pass2_frame_v2(
      fix.metaJson, fix.bodyRgba, fix.screenAlpha, fix.glassSpec,
      checkerRgb, 96, 96, undefined, JSON.stringify(baseParams),
    );
    assertBuffersExactEqual(frameSharpInitial, statelessSharp, "Parity: sharp");

    // (d) Turn blur ON via set_screen_fx WITHOUT re-uploading screen bytes.
    comp.set_screen_fx(0.0, 12.0, undefined);
    const frameBlurred = comp.composite_frame(fix.metaJson, fix.bodyRgba, fix.screenAlpha, fix.glassSpec);
    const statelessBlurred = wasm.composite_pass2_frame_v2(
      fix.metaJson, fix.bodyRgba, fix.screenAlpha, fix.glassSpec,
      checkerRgb, 96, 96, undefined, JSON.stringify({ ...baseParams, screenBlurPx: 12.0 }),
    );
    assertBuffersExactEqual(frameBlurred, statelessBlurred, "Parity: blur=12");

    // Verify blur actually occurred compared to initial sharp frame.
    const sharpStats = computeRegionStats(frameSharpInitial, fix.frameWidth, 36, 36, 124, 124);
    const blurStats = computeRegionStats(frameBlurred, fix.frameWidth, 36, 36, 124, 124);
    assert.ok(blurStats.variance < sharpStats.variance * 0.05, "Stateful set_screen_fx(blur=12) must blur screen");
    assertOffsetsBitIdentical(frameSharpInitial, frameBlurred, fix.bodyOnlyFrameOffsets, "Stateful blur body pixels");

    // (d) Turn blur back OFF without re-uploading screen bytes -> must restore EXACT sharp pixels!
    comp.set_screen_fx(0.0, 0.0, undefined);
    const frameSharpRestored = comp.composite_frame(fix.metaJson, fix.bodyRgba, fix.screenAlpha, fix.glassSpec);
    assertBuffersExactEqual(frameSharpRestored, frameSharpInitial, "Stateful blur OFF restores exact sharp pixels");

    // (d) Update screenDim without re-uploading screen bytes -> must match stateless dimmed frame.
    comp.set_screen_fx(0.5, 0.0, undefined);
    const frameDimmed = comp.composite_frame(fix.metaJson, fix.bodyRgba, fix.screenAlpha, fix.glassSpec);
    const statelessDimmed = wasm.composite_pass2_frame_v2(
      fix.metaJson, fix.bodyRgba, fix.screenAlpha, fix.glassSpec,
      checkerRgb, 96, 96, undefined, JSON.stringify({ ...baseParams, screenDim: 0.5 }),
    );
    assertBuffersExactEqual(frameDimmed, statelessDimmed, "Parity: screenDim=0.5");

    // (d) Combined FX (dim + blur + redact) via set_screen_fx matches stateless composite_pass2_frame_v2 bit-for-bit.
    comp.set_screen_fx(0.35, 10.0, JSON.stringify(redactRects));
    const frameCombined = comp.composite_frame(fix.metaJson, fix.bodyRgba, fix.screenAlpha, fix.glassSpec);
    const statelessCombined = wasm.composite_pass2_frame_v2(
      fix.metaJson, fix.bodyRgba, fix.screenAlpha, fix.glassSpec,
      checkerRgb, 96, 96, undefined, JSON.stringify({
        ...baseParams,
        screenDim: 0.35,
        screenBlurPx: 10.0,
        screenRedactRects: redactRects,
      }),
    );
    assertBuffersExactEqual(frameCombined, statelessCombined, "Parity: combined dim+blur+redact");

    // Turn all FX back OFF -> must restore exact sharp frame again.
    comp.set_screen_fx(0.0, 0.0, "[]");
    const frameSharpRestoredAgain = comp.composite_frame(fix.metaJson, fix.bodyRgba, fix.screenAlpha, fix.glassSpec);
    assertBuffersExactEqual(frameSharpRestoredAgain, frameSharpInitial, "Stateful full FX OFF restores exact sharp pixels");

    // Update screen with NEW dimensions while FX is active -> must resize texture cleanly and match stateless.
    const smallChecker = makeCheckerboardScreenRgb(48, 48, 2);
    comp.set_screen_fx(0.25, 6.0, JSON.stringify(redactRects));
    comp.update_screen(smallChecker, 48, 48);
    const frameResized = comp.composite_frame(fix.metaJson, fix.bodyRgba, fix.screenAlpha, fix.glassSpec);
    const statelessResized = wasm.composite_pass2_frame_v2(
      fix.metaJson, fix.bodyRgba, fix.screenAlpha, fix.glassSpec,
      smallChecker, 48, 48, undefined, JSON.stringify({
        ...baseParams,
        screenDim: 0.25,
        screenBlurPx: 6.0,
        screenRedactRects: redactRects,
      }),
    );
    assertBuffersExactEqual(frameResized, statelessResized, "Parity: resized screen with active FX");

    // Error handling: invalid JSON and non-finite inputs must throw cleanly without corrupting state.
    assert.throws(() => comp.set_screen_fx(0.0, 0.0, "{not-valid-json"), /Invalid redact rects JSON/);
    assert.throws(() => comp.set_screen_fx(Number.NaN, 0.0, undefined), /Invalid screenDim/);
    assert.throws(() => comp.set_screen_fx(0.0, Number.POSITIVE_INFINITY, undefined), /Invalid screenBlurPx/);
  } finally {
    comp.free();
  }

  // Also verify VideoCompositor constructed WITH initial blur/redact FX -> turning OFF restores exact sharp pixels.
  const sharpExpected = wasm.composite_pass2_frame(
    fix.metaJson, fix.bodyRgba, fix.screenAlpha, fix.glassSpec,
    checkerRgb, 96, 96, JSON.stringify(baseParams),
  );
  const noRadiusRects = [{ u: 0.25, v: 0.25, w: 0.5, h: 0.5, rgb: [180, 190, 200] }];
  const initFxComp = new wasm.VideoCompositor(
    fix.frameWidth,
    fix.frameHeight,
    JSON.stringify({ ...baseParams, screenDim: 0.3, screenBlurPx: 12.0, screenRedactRects: noRadiusRects }),
    undefined,
  );
  try {
    initFxComp.update_screen(checkerRgb, 96, 96);
    const initFxFrame = initFxComp.composite_frame(fix.metaJson, fix.bodyRgba, fix.screenAlpha, fix.glassSpec);
    const statelessInitFx = wasm.composite_pass2_frame_v2(
      fix.metaJson, fix.bodyRgba, fix.screenAlpha, fix.glassSpec,
      checkerRgb, 96, 96, undefined,
      JSON.stringify({ ...baseParams, screenDim: 0.3, screenBlurPx: 12.0, screenRedactRects: noRadiusRects }),
    );
    assertBuffersExactEqual(initFxFrame, statelessInitFx, "Parity: constructor-initialized FX with omitted radiusUv");

    initFxComp.set_screen_fx(0.0, 0.0, undefined);
    const restoredSharp = initFxComp.composite_frame(fix.metaJson, fix.bodyRgba, fix.screenAlpha, fix.glassSpec);
    assertBuffersExactEqual(restoredSharp, sharpExpected, "Constructor-initialized FX -> OFF restores exact sharp pixels");
  } finally {
    initFxComp.free();
  }
}

function testRealGlbPass1Isolation() {
  const glbBytes = readFileSync(path.join(ROOT, "assets", "models", "iphone-15-pro-max.glb"));
  const session = new wasm.MockupSession(glbBytes, undefined);
  const width = 240;
  const height = 426;
  let pass1;
  try {
    const setupJson = JSON.stringify({
      width,
      height,
      msaaSamples: 4,
      tileSize: 32,
      exposure: 1.0,
      toneMapping: "aces",
      materialMode: "realistic",
      shadowMode: "floating",
      shadowOpacity: 0.4,
      envIntensity: 1.0,
      envRotationDeg: 0,
    });
    const poseJson = JSON.stringify({
      devicePosition: [0, 0, 0],
      deviceRotationDeg: [4, -14, 0],
      deviceScale: 1.0,
      cameraPosition: [0, 0.01, 0.46],
      cameraTarget: [0, 0, 0],
      cameraFovDeg: 32,
    });
    pass1 = session.render_pass1_frame(setupJson, poseJson);
    const metaJson = pass1.meta_json;
    const meta = JSON.parse(metaJson);
    const bodyRgba = pass1.body_rgba();
    const screenAlpha = pass1.screen_alpha();
    const glassSpec = pass1.glass_spec();

    // Collect pure body/bezel pixel offsets (screen_alpha === 0 && body_rgba alpha > 0)
    // and pure interior screen offsets (screen_alpha === 255 && body_rgba alpha === 0).
    const bodyOffsets = [];
    const screenOffsets = [];
    for (let ly = 0; ly < meta.bboxH; ly++) {
      for (let lx = 0; lx < meta.bboxW; lx++) {
        const idx = ly * meta.bboxW + lx;
        const bodyA = bodyRgba[idx * 4 + 3];
        const sa = screenAlpha[idx];
        const frameOff = ((meta.bboxY + ly) * width + (meta.bboxX + lx)) * 3;
        if (sa === 0 && bodyA > 0) {
          bodyOffsets.push(frameOff);
        } else if (sa === 255 && bodyA === 0) {
          screenOffsets.push(frameOff);
        }
      }
    }
    assert.ok(bodyOffsets.length > 500, `Expected >500 real 3D body pixels, got ${bodyOffsets.length}`);
    assert.ok(screenOffsets.length > 1000, `Expected >1000 real 3D screen pixels, got ${screenOffsets.length}`);

    const screenRgb = makeCheckerboardScreenRgb(120, 260, 6);
    const baseParams = {
      anisoMaxTaps: 8,
      glassReflectionIntensity: 0.05,
      background: { type: "solid", rgb: [16, 20, 28] },
      rgbaOutput: false,
    };

    const sharp = wasm.composite_pass2_frame_v2(
      metaJson, bodyRgba, screenAlpha, glassSpec,
      screenRgb, 120, 260, undefined, JSON.stringify(baseParams),
    );
    const fxOut = wasm.composite_pass2_frame_v2(
      metaJson, bodyRgba, screenAlpha, glassSpec,
      screenRgb, 120, 260, undefined, JSON.stringify({
        ...baseParams,
        screenDim: 0.5,
        screenBlurPx: 12,
        screenRedactRects: [{ u: 0.15, v: 0.35, w: 0.7, h: 0.15, radiusUv: 0.04, rgb: [215, 220, 230] }],
      }),
    );

    // Every single real 3D phone body / bezel / Dynamic Island / shadow pixel must be 100% bit-for-bit identical!
    assertOffsetsBitIdentical(sharp, fxOut, bodyOffsets, "Real iPhone 15 Pro Max body/bezel/Dynamic Island pixels");

    // Screen pixels must differ substantially under FX.
    let changedScreenPixels = 0;
    for (const off of screenOffsets) {
      if (sharp[off] !== fxOut[off] || sharp[off + 1] !== fxOut[off + 1] || sharp[off + 2] !== fxOut[off + 2]) {
        changedScreenPixels++;
      }
    }
    assert.ok(
      changedScreenPixels > screenOffsets.length * 0.9,
      `Expected >90% of real screen pixels to change under FX, got ${changedScreenPixels}/${screenOffsets.length}`,
    );

    // Real iPhone 15 Pro Max body/bezel/Dynamic Island pixels also stay bit-for-bit identical under perceptual scrim.
    const scrimOut = wasm.composite_pass2_frame_v2(
      metaJson, bodyRgba, screenAlpha, glassSpec,
      screenRgb, 120, 260, undefined, JSON.stringify({
        ...baseParams,
        screenScrimOpacity: 0.55,
        screenScrimRgb: [0, 0, 0],
      }),
    );
    assertOffsetsBitIdentical(sharp, scrimOut, bodyOffsets, "Real iPhone 15 Pro Max body/bezel/Dynamic Island under perceptual scrim");

    return { bodyPixelsVerified: bodyOffsets.length, screenPixelsVerified: screenOffsets.length };
  } finally {
    if (pass1) pass1.free();
    session.free();
  }
}

function testPerceptualScreenScrim(fix) {
  const whiteRgb = makeSolidScreenRgb(96, 96, [255, 255, 255]);
  const midtoneRgb = makeSolidScreenRgb(96, 96, [180, 120, 60]);
  const blackRgb = makeSolidScreenRgb(96, 96, [0, 0, 0]);
  const checkerRgb = makeCheckerboardScreenRgb(96, 96, 4);
  const baseParams = {
    anisoMaxTaps: 8,
    glassReflectionIntensity: 0.0,
    background: { type: "solid", rgb: [14, 18, 26] },
    rgbaOutput: false,
  };

  // 1. Default omitted screenScrimOpacity and explicit 0.0 are bit-for-bit no-ops.
  const whiteBase = wasm.composite_pass2_frame_v2(
    fix.metaJson, fix.bodyRgba, fix.screenAlpha, fix.glassSpec,
    whiteRgb, 96, 96, undefined, JSON.stringify(baseParams),
  );
  const whiteZeroScrim = wasm.composite_pass2_frame_v2(
    fix.metaJson, fix.bodyRgba, fix.screenAlpha, fix.glassSpec,
    whiteRgb, 96, 96, undefined, JSON.stringify({ ...baseParams, screenScrimOpacity: 0.0, screenScrimRgb: [20, 40, 80] }),
  );
  assertBuffersExactEqual(whiteBase, whiteZeroScrim, "screenScrimOpacity=0.0 is an exact no-op");

  // 2. Perceptual black scrim: opacity 0.55 with [0, 0, 0] dims white [255,255,255] to ~115 (110..120).
  const whiteScrim = wasm.composite_pass2_frame_v2(
    fix.metaJson, fix.bodyRgba, fix.screenAlpha, fix.glassSpec,
    whiteRgb, 96, 96, undefined, JSON.stringify({
      ...baseParams,
      screenScrimOpacity: 0.55,
      screenScrimRgb: [0, 0, 0],
    }),
  );
  assertOffsetsBitIdentical(whiteBase, whiteScrim, fix.bodyOnlyFrameOffsets, "screenScrimOpacity=0.55 body pixels");
  const whiteScrimCenter = readPixel(whiteScrim, fix.frameWidth, 80, 80);
  for (let c = 0; c < 3; c++) {
    assert.ok(
      whiteScrimCenter[c] >= 110 && whiteScrimCenter[c] <= 120,
      `Expected white + 0.55 black scrim channel ${c} in [110..120], got ${whiteScrimCenter[c]}`,
    );
    assert.ok(
      Math.abs(whiteScrimCenter[c] - 115) <= 1,
      `Expected white + 0.55 black scrim channel ${c} ~115, got ${whiteScrimCenter[c]}`,
    );
  }
  const seamOff = fix.blendedEdgeFrameOffsets[10];
  assert.ok(whiteScrim[seamOff] < whiteBase[seamOff], "Blended bezel/screen seam must also dim under perceptual scrim");

  // 3. Non-black scrim tint [20, 40, 80] blends accurately on both white and colored UI.
  const tintedWhite = wasm.composite_pass2_frame_v2(
    fix.metaJson, fix.bodyRgba, fix.screenAlpha, fix.glassSpec,
    whiteRgb, 96, 96, undefined, JSON.stringify({
      ...baseParams,
      screenScrimOpacity: 0.6,
      screenScrimRgb: [20, 40, 80],
    }),
  );
  assertOffsetsBitIdentical(whiteBase, tintedWhite, fix.bodyOnlyFrameOffsets, "tinted scrim body pixels");
  const tintedWhiteCenter = readPixel(tintedWhite, fix.frameWidth, 80, 80);
  const expectedTintedWhite = [
    Math.round(255 * 0.4 + 20 * 0.6),
    Math.round(255 * 0.4 + 40 * 0.6),
    Math.round(255 * 0.4 + 80 * 0.6),
  ];
  for (let c = 0; c < 3; c++) {
    assert.ok(
      Math.abs(tintedWhiteCenter[c] - expectedTintedWhite[c]) <= 1,
      `Tinted white channel ${c} mismatch: got ${tintedWhiteCenter[c]}, expected ${expectedTintedWhite[c]}`,
    );
  }

  const tintedMid = wasm.composite_pass2_frame_v2(
    fix.metaJson, fix.bodyRgba, fix.screenAlpha, fix.glassSpec,
    midtoneRgb, 96, 96, undefined, JSON.stringify({
      ...baseParams,
      screenScrimOpacity: 0.5,
      screenScrimRgb: [20, 40, 80],
    }),
  );
  const tintedMidCenter = readPixel(tintedMid, fix.frameWidth, 80, 80);
  const expectedTintedMid = [
    Math.round(180 * 0.5 + 20 * 0.5),
    Math.round(120 * 0.5 + 40 * 0.5),
    Math.round(60 * 0.5 + 80 * 0.5),
  ];
  for (let c = 0; c < 3; c++) {
    assert.ok(
      Math.abs(tintedMidCenter[c] - expectedTintedMid[c]) <= 1,
      `Tinted midtone channel ${c} mismatch: got ${tintedMidCenter[c]}, expected ${expectedTintedMid[c]}`,
    );
  }

  // 4. glass_spec wash is attenuated proportionally by (1 - scrim_op * 0.75) BEFORE sRGB encoding.
  const specParams = { ...baseParams, glassReflectionIntensity: 0.5 };
  const specNoScrim = wasm.composite_pass2_frame_v2(
    fix.metaJson, fix.bodyRgba, fix.screenAlpha, fix.glassSpec,
    blackRgb, 96, 96, undefined, JSON.stringify({ ...specParams, screenScrimOpacity: 0.0 }),
  );
  const specScrim03 = wasm.composite_pass2_frame_v2(
    fix.metaJson, fix.bodyRgba, fix.screenAlpha, fix.glassSpec,
    blackRgb, 96, 96, undefined, JSON.stringify({ ...specParams, screenScrimOpacity: 0.3, screenScrimRgb: [0, 0, 0] }),
  );
  const specScrim07 = wasm.composite_pass2_frame_v2(
    fix.metaJson, fix.bodyRgba, fix.screenAlpha, fix.glassSpec,
    blackRgb, 96, 96, undefined, JSON.stringify({ ...specParams, screenScrimOpacity: 0.7, screenScrimRgb: [0, 0, 0] }),
  );
  assertOffsetsBitIdentical(specNoScrim, specScrim07, fix.bodyOnlyFrameOffsets, "glass_spec scrim body pixels");

  const specBaseVal = readPixel(specNoScrim, fix.frameWidth, 80, 80)[0];
  const spec03Val = readPixel(specScrim03, fix.frameWidth, 80, 80)[0];
  const spec07Val = readPixel(specScrim07, fix.frameWidth, 80, 80)[0];
  const unattenuated03 = Math.round(specBaseVal * 0.7);
  const unattenuated07 = Math.round(specBaseVal * 0.3);
  assert.ok(specBaseVal > 110, `Expected visible baseline glass_spec > 110, got ${specBaseVal}`);
  assert.ok(
    spec03Val + 5 < unattenuated03,
    `scrim=0.3 must attenuate glass_spec before sRGB blend: got ${spec03Val}, unattenuated=${unattenuated03}`,
  );
  assert.ok(
    spec07Val + 5 < unattenuated07,
    `scrim=0.7 must attenuate glass_spec before sRGB blend: got ${spec07Val}, unattenuated=${unattenuated07}`,
  );
  assert.ok(
    spec07Val / unattenuated07 < spec03Val / unattenuated03,
    `Expected stronger relative specular attenuation at higher scrim opacity (${(spec07Val / unattenuated07).toFixed(3)} vs ${(spec03Val / unattenuated03).toFixed(3)})`,
  );

  // 5. VideoCompositor.set_screen_scrim matches stateless composite_pass2_frame_v2 bit-for-bit with zero re-upload.
  const compParams = { ...baseParams, glassReflectionIntensity: 0.05 };
  const comp = new wasm.VideoCompositor(fix.frameWidth, fix.frameHeight, JSON.stringify(compParams), undefined);
  try {
    comp.update_screen(checkerRgb, 96, 96);
    const frameInitial = comp.composite_frame(fix.metaJson, fix.bodyRgba, fix.screenAlpha, fix.glassSpec);

    // Apply black scrim 0.55 without re-uploading screen bytes.
    comp.set_screen_scrim(0.55, 0, 0, 0);
    const frameScrimBlack = comp.composite_frame(fix.metaJson, fix.bodyRgba, fix.screenAlpha, fix.glassSpec);
    const statelessScrimBlack = wasm.composite_pass2_frame_v2(
      fix.metaJson, fix.bodyRgba, fix.screenAlpha, fix.glassSpec,
      checkerRgb, 96, 96, undefined, JSON.stringify({
        ...compParams,
        screenScrimOpacity: 0.55,
        screenScrimRgb: [0, 0, 0],
      }),
    );
    assertBuffersExactEqual(frameScrimBlack, statelessScrimBlack, "Parity: VideoCompositor.set_screen_scrim(0.55, 0,0,0)");
    assertOffsetsBitIdentical(frameInitial, frameScrimBlack, fix.bodyOnlyFrameOffsets, "Stateful set_screen_scrim body pixels");

    // Switch to tinted scrim without re-uploading screen bytes.
    comp.set_screen_scrim(0.6, 20, 40, 80);
    const frameScrimTint = comp.composite_frame(fix.metaJson, fix.bodyRgba, fix.screenAlpha, fix.glassSpec);
    const statelessScrimTint = wasm.composite_pass2_frame_v2(
      fix.metaJson, fix.bodyRgba, fix.screenAlpha, fix.glassSpec,
      checkerRgb, 96, 96, undefined, JSON.stringify({
        ...compParams,
        screenScrimOpacity: 0.6,
        screenScrimRgb: [20, 40, 80],
      }),
    );
    assertBuffersExactEqual(frameScrimTint, statelessScrimTint, "Parity: VideoCompositor.set_screen_scrim(0.6, 20,40,80)");

    // Combine with set_screen_fx (blur + dim) to verify both stay independent & match stateless bit-for-bit.
    comp.set_screen_fx(0.2, 8.0, undefined);
    const frameScrimAndFx = comp.composite_frame(fix.metaJson, fix.bodyRgba, fix.screenAlpha, fix.glassSpec);
    const statelessScrimAndFx = wasm.composite_pass2_frame_v2(
      fix.metaJson, fix.bodyRgba, fix.screenAlpha, fix.glassSpec,
      checkerRgb, 96, 96, undefined, JSON.stringify({
        ...compParams,
        screenDim: 0.2,
        screenBlurPx: 8.0,
        screenScrimOpacity: 0.6,
        screenScrimRgb: [20, 40, 80],
      }),
    );
    assertBuffersExactEqual(frameScrimAndFx, statelessScrimAndFx, "Parity: set_screen_scrim + set_screen_fx combined");

    // Reset both to zero without re-uploading screen -> exact initial sharp frame restored.
    comp.set_screen_scrim(0.0, 0, 0, 0);
    comp.set_screen_fx(0.0, 0.0, undefined);
    const frameRestored = comp.composite_frame(fix.metaJson, fix.bodyRgba, fix.screenAlpha, fix.glassSpec);
    assertBuffersExactEqual(frameRestored, frameInitial, "Stateful set_screen_scrim OFF restores exact initial frame");
  } finally {
    comp.free();
  }

  // Constructor-initialized scrim parity with stateless composite_pass2_frame_v2.
  const initScrimComp = new wasm.VideoCompositor(
    fix.frameWidth,
    fix.frameHeight,
    JSON.stringify({ ...compParams, screenScrimOpacity: 0.55, screenScrimRgb: [20, 40, 80] }),
    undefined,
  );
  try {
    initScrimComp.update_screen(checkerRgb, 96, 96);
    const initScrimFrame = initScrimComp.composite_frame(fix.metaJson, fix.bodyRgba, fix.screenAlpha, fix.glassSpec);
    const statelessInitScrim = wasm.composite_pass2_frame_v2(
      fix.metaJson, fix.bodyRgba, fix.screenAlpha, fix.glassSpec,
      checkerRgb, 96, 96, undefined, JSON.stringify({
        ...compParams,
        screenScrimOpacity: 0.55,
        screenScrimRgb: [20, 40, 80],
      }),
    );
    assertBuffersExactEqual(initScrimFrame, statelessInitScrim, "Parity: constructor-initialized screenScrim");
  } finally {
    initScrimComp.free();
  }

  return {
    whiteScrimCenter,
    tintedWhiteCenter,
    tintedMidCenter,
    specAttenuation: { specBaseVal, spec03Val, unattenuated03, spec07Val, unattenuated07 },
  };
}

function main() {
  const fixture = buildSyntheticPass1Fixture();
  const dimReport = testScreenDimAndGlassPreservation(fixture);
  const blurReport = testScreenBlurCheckerboardAndSharpBezel(fixture);
  const redactReport = testScreenRedactRectsUv(fixture);
  testVideoCompositorStatefulTransitionsAndParity(fixture);
  const scrimReport = testPerceptualScreenScrim(fixture);
  const realGlbReport = testRealGlbPass1Isolation();

  console.log(JSON.stringify({
    ok: true,
    dimReport,
    blurReport: {
      sharpVariance: Number(blurReport.sharpStats.variance.toFixed(1)),
      blurVariance: Number(blurReport.blurStats.variance.toFixed(1)),
      sharpEdgeGradient: Number(blurReport.sharpStats.meanEdgeGradient.toFixed(2)),
      blurEdgeGradient: Number(blurReport.blurStats.meanEdgeGradient.toFixed(2)),
    },
    redactReport,
    scrimReport,
    realGlbReport,
  }, null, 2));
}

main();
