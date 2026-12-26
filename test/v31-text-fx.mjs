import assert from "node:assert/strict";
import { createRequire } from "node:module";
import {
  chooseWcagContrastingRgb,
  computeWcagContrast,
  measureCalloutPointerBounds,
  measureHighlightSweepBounds,
  measureOdometerBounds,
  measureSplitCurtainBounds,
  parseTextFxRichSpans,
  renderCalloutPointer,
  renderHighlightSweepText,
  renderOdometerCounter,
  renderSplitCurtainText,
} from "../dist/text-fx.js";

const require = createRequire(import.meta.url);
const { createCanvas } = require("@napi-rs/canvas");

function getRgba(canvas) {
  const ctx = canvas.getContext("2d");
  return ctx.getImageData(0, 0, canvas.width, canvas.height).data;
}

function getPixel(rgba, width, x, y) {
  const ix = Math.max(0, Math.min(width - 1, Math.round(x)));
  const iy = Math.max(0, Math.round(y));
  const off = (iy * width + ix) * 4;
  return [rgba[off], rgba[off + 1], rgba[off + 2], rgba[off + 3]];
}

function countAlphaPixels(rgba, minAlpha = 1) {
  let count = 0;
  for (let i = 3; i < rgba.length; i += 4) {
    if (rgba[i] >= minAlpha) count++;
  }
  return count;
}

function computeRgbaDiff(a, b, threshold = 10) {
  assert.equal(a.length, b.length, "RGBA buffers must have identical length");
  let changedPixels = 0;
  let maxChannelDelta = 0;
  for (let i = 0; i < a.length; i += 4) {
    const dr = Math.abs(a[i] - b[i]);
    const dg = Math.abs(a[i + 1] - b[i + 1]);
    const db = Math.abs(a[i + 2] - b[i + 2]);
    const da = Math.abs(a[i + 3] - b[i + 3]);
    const maxD = Math.max(dr, dg, db, da);
    if (maxD > maxChannelDelta) maxChannelDelta = maxD;
    if (dr + dg + db + da >= threshold) changedPixels++;
  }
  return { changedPixels, maxChannelDelta };
}

function computeRectDiff(a, b, width, height, rect, threshold = 10) {
  const x0 = Math.max(0, Math.floor(rect.x));
  const x1 = Math.min(width - 1, Math.ceil(rect.x + rect.width));
  const y0 = Math.max(0, Math.floor(rect.y));
  const y1 = Math.min(height - 1, Math.ceil(rect.y + rect.height));
  let changedPixels = 0;
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const off = (y * width + x) * 4;
      const sum =
        Math.abs(a[off] - b[off]) +
        Math.abs(a[off + 1] - b[off + 1]) +
        Math.abs(a[off + 2] - b[off + 2]) +
        Math.abs(a[off + 3] - b[off + 3]);
      if (sum >= threshold) changedPixels++;
    }
  }
  return changedPixels;
}

function scanMatchingPixelBounds(rgba, width, height, predicate, region = null) {
  const x0 = region ? Math.max(0, Math.floor(region.x)) : 0;
  const x1 = region ? Math.min(width - 1, Math.ceil(region.x + region.width)) : width - 1;
  const y0 = region ? Math.max(0, Math.floor(region.y)) : 0;
  const y1 = region ? Math.min(height - 1, Math.ceil(region.y + region.height)) : height - 1;
  let count = 0;
  let minX = width;
  let maxX = -1;
  let minY = height;
  let maxY = -1;
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const off = (y * width + x) * 4;
      if (predicate(rgba[off], rgba[off + 1], rgba[off + 2], rgba[off + 3], x, y)) {
        count++;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  return { count, minX, maxX, minY, maxY };
}

function assertByteIdentical(a, b, label) {
  assert.equal(a.length, b.length, `${label}: buffer lengths differ`);
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) {
      assert.fail(`${label}: first byte mismatch at index ${i} (${a[i]} !== ${b[i]})`);
    }
  }
}

function testProgressiveDeltasAllPrimitives() {
  const checkpoints = [0.0, 0.25, 0.5, 0.75, 1.0];
  const summary = {};

  // 1. renderHighlightSweepText
  {
    const w = 960;
    const h = 360;
    const frames = checkpoints.map((progress) => {
      const c = createCanvas(w, h);
      const ctx = c.getContext("2d");
      renderHighlightSweepText(ctx, {
        text: "Di chuyển *xanh sạch*\n*êm ái* mỗi ngày",
        x: 480,
        y: 60,
        align: "center",
        fontSizePx: 54,
        colorRgb: [255, 255, 255],
        highlightRgb: [253, 224, 71],
        progress,
      });
      return getRgba(c);
    });
    const deltas = [];
    for (let i = 1; i < frames.length; i++) {
      const diff = computeRgbaDiff(frames[i - 1], frames[i]);
      deltas.push(diff.changedPixels);
      assert.ok(
        diff.changedPixels > 300,
        `highlightSweep delta ${checkpoints[i - 1]}->${checkpoints[i]} too small: ${diff.changedPixels}`,
      );
    }
    // Verify yellow ribbon pixels grow monotonically across checkpoints
    const yellowCounts = frames.map((rgba) =>
      scanMatchingPixelBounds(rgba, w, h, (r, g, b, a) => a > 200 && r > 220 && g > 190 && b < 110).count,
    );
    assert.equal(yellowCounts[0], 0, "highlightSweep at p=0 should draw zero yellow ribbon pixels");
    for (let i = 1; i < yellowCounts.length; i++) {
      assert.ok(
        yellowCounts[i] > yellowCounts[i - 1] + 200,
        `highlightSweep ribbon pixels should grow monotonically (${yellowCounts.join(" -> ")})`,
      );
    }

    // Verify WCAG auto-ink contrast on both bright and dark ribbons + explicit highlightTextRgb + \* escape
    const brightMeasure = measureHighlightSweepBounds(createCanvas(10, 10).getContext("2d"), {
      text: "Check *bright* \\*literal\\*",
      x: 40,
      y: 40,
      colorRgb: [255, 255, 255],
      highlightRgb: [253, 224, 71],
    });
    assert.ok(
      computeWcagContrast(brightMeasure.resolvedHighlightTextRgb, [253, 224, 71]) >= 4.5,
      "Auto ink on bright yellow ribbon must meet WCAG AA >= 4.5:1",
    );
    assert.equal(brightMeasure.lines[0], "Check bright *literal*", "\\* escape should produce literal asterisks");

    const darkMeasure = measureHighlightSweepBounds(createCanvas(10, 10).getContext("2d"), {
      text: "Check *dark*",
      x: 40,
      y: 40,
      colorRgb: [15, 23, 42],
      highlightRgb: [15, 118, 110],
    });
    assert.ok(
      computeWcagContrast(darkMeasure.resolvedHighlightTextRgb, [15, 118, 110]) >= 4.5,
      "Auto ink on deep teal ribbon must meet WCAG AA >= 4.5:1",
    );

    const customInk = measureHighlightSweepBounds(createCanvas(10, 10).getContext("2d"), {
      text: "Custom *ink*",
      x: 40,
      y: 40,
      highlightRgb: [253, 224, 71],
      highlightTextRgb: [120, 20, 160],
    });
    assert.deepEqual(customInk.resolvedHighlightTextRgb, [120, 20, 160]);
    assert.ok(computeWcagContrast(chooseWcagContrastingRgb([128, 128, 128]), [128, 128, 128]) >= 4.5);

    summary.highlightSweepDeltas = deltas;
  }

  // 2. renderSplitCurtainText (all 3 directions)
  summary.splitCurtainDeltas = {};
  for (const direction of ["center_h", "center_v", "baseline_up"]) {
    const w = 960;
    const h = 340;
    const frames = checkpoints.map((progress) => {
      const c = createCanvas(w, h);
      const ctx = c.getContext("2d");
      renderSplitCurtainText(ctx, {
        text: "Công nghệ *dẫn đầu*\nTrải nghiệm *đỉnh cao*",
        x: 480,
        y: 60,
        align: "center",
        fontSizePx: 54,
        direction,
        colorRgb: [248, 250, 252],
        accentRgb: [16, 185, 129],
        progress,
      });
      return getRgba(c);
    });
    assert.equal(countAlphaPixels(frames[0], 1), 0, `splitCurtain(${direction}) at p=0 must draw 0 pixels`);
    const deltas = [];
    for (let i = 1; i < frames.length; i++) {
      const diff = computeRgbaDiff(frames[i - 1], frames[i]);
      deltas.push(diff.changedPixels);
      assert.ok(
        diff.changedPixels > 300,
        `splitCurtain(${direction}) delta ${checkpoints[i - 1]}->${checkpoints[i]} too small: ${diff.changedPixels}`,
      );
    }
    // Verify accent color pixels appear in final frame
    const accentPixels = scanMatchingPixelBounds(
      frames[4],
      w,
      h,
      (r, g, b, a) => a > 120 && g > 140 && g > r + 40 && b > 80,
    ).count;
    assert.ok(accentPixels > 500, `splitCurtain(${direction}) should render *accent* span pixels, got ${accentPixels}`);
    summary.splitCurtainDeltas[direction] = deltas;
  }

  // 3. renderOdometerCounter
  {
    const w = 820;
    const h = 340;
    const frames = checkpoints.map((progress) => {
      const c = createCanvas(w, h);
      const ctx = c.getContext("2d");
      renderOdometerCounter(ctx, {
        from: 0,
        to: 500,
        x: 410,
        y: 170,
        decimals: 0,
        locale: "vi-VN",
        suffix: " triệu",
        unit: "km xanh",
        caption: "tổng quãng đường đã đi",
        fontSizePx: 96,
        colorRgb: [255, 255, 255],
        progress,
      });
      return getRgba(c);
    });
    const deltas = [];
    for (let i = 1; i < frames.length; i++) {
      const diff = computeRgbaDiff(frames[i - 1], frames[i]);
      deltas.push(diff.changedPixels);
      assert.ok(
        diff.changedPixels > 300,
        `odometer delta ${checkpoints[i - 1]}->${checkpoints[i]} too small: ${diff.changedPixels}`,
      );
    }
    summary.odometerDeltas = deltas;
  }

  // 4. renderCalloutPointer (both "elbow" and "straight")
  summary.calloutDeltas = {};
  for (const lineStyle of ["elbow", "straight"]) {
    const w = 840;
    const h = 480;
    const frames = checkpoints.map((progress) => {
      const c = createCanvas(w, h);
      const ctx = c.getContext("2d");
      renderCalloutPointer(ctx, {
        targetX: 210,
        targetY: 310,
        cardX: 540,
        cardY: 165,
        title: "Chế độ yên tĩnh",
        subtitle: "Giảm ồn khoang lái 40%",
        lineStyle,
        accentRgb: [16, 185, 129],
        cardFillRgb: [255, 255, 255],
        progress,
      });
      return getRgba(c);
    });
    assert.equal(countAlphaPixels(frames[0], 1), 0, `calloutPointer(${lineStyle}) at p=0 must draw 0 pixels`);
    const deltas = [];
    for (let i = 1; i < frames.length; i++) {
      const diff = computeRgbaDiff(frames[i - 1], frames[i]);
      deltas.push(diff.changedPixels);
      assert.ok(
        diff.changedPixels > 120,
        `calloutPointer(${lineStyle}) delta ${checkpoints[i - 1]}->${checkpoints[i]} too small: ${diff.changedPixels}`,
      );
    }
    summary.calloutDeltas[lineStyle] = deltas;
  }

  return summary;
}

function testStackedVietnameseDiacriticsUnclipped() {
  const plainLines = ["CHUYẾN XE ẤM ÁP", "ĐIỀU KHIỂN ƯU VIỆT"];
  const richText = `*${plainLines[0]}*\n*${plainLines[1]}*`;
  const w = 1120;
  const h = 420;
  const fontSizePx = 64;
  const x = 560;
  const y = 70;

  // --- A. Highlight Sweep Diacritic Clipping Check ---
  const cMeasure = createCanvas(w, h);
  const measureBounds = measureHighlightSweepBounds(cMeasure.getContext("2d"), {
    text: richText,
    x,
    y,
    align: "center",
    originY: "top",
    fontSizePx,
    colorRgb: [255, 255, 255],
    highlightRgb: [253, 224, 71],
    highlightTextRgb: [10, 14, 22],
  });
  assert.equal(countAlphaPixels(getRgba(cMeasure), 1), 0, "measureHighlightSweepBounds must be pure (0 pixels drawn)");
  assert.deepEqual(measureBounds.lines, plainLines);
  assert.equal(measureBounds.spans.length, 2);

  const cSweep = createCanvas(w, h);
  const sweepCtx = cSweep.getContext("2d");
  const sweepBounds = renderHighlightSweepText(sweepCtx, {
    text: richText,
    x,
    y,
    align: "center",
    originY: "top",
    fontSizePx,
    colorRgb: [255, 255, 255],
    highlightRgb: [253, 224, 71],
    highlightTextRgb: [10, 14, 22],
    progress: 1.0,
  });
  assert.deepEqual(sweepBounds, measureBounds);
  const sweepRgba = getRgba(cSweep);

  // Render an unclipped reference of the exact 2 lines at the exact same baseline coordinates
  const fontCss = `700 ${fontSizePx}px "Be Vietnam Pro", "Be Vietnam Pro", "Inter", "Segoe UI Variable", "Segoe UI", "Noto Sans", "Roboto", "Helvetica Neue", Arial, sans-serif`;
  const lineChecks = [];
  for (let i = 0; i < 2; i++) {
    const span = sweepBounds.spans[i];
    assert.ok(span && span.ribbonRect, `Line ${i} must have a measured ribbonRect`);
    const ribbon = span.ribbonRect;
    const baselineY = ribbon.y + sweepBounds.padTopPx + sweepBounds.ascentPx;

    const cRef = createCanvas(w, h);
    const refCtx = cRef.getContext("2d");
    refCtx.font = fontCss;
    refCtx.textBaseline = "alphabetic";
    refCtx.textAlign = "left";
    refCtx.fillStyle = "rgba(10, 14, 22, 1)";
    refCtx.fillText(plainLines[i], span.x, baselineY);
    const refRgba = getRgba(cRef);
    const refInk = scanMatchingPixelBounds(refRgba, w, h, (_r, _g, _b, a) => a >= 64);
    assert.ok(refInk.count > 1500, `Reference Vietnamese line ${i} should render substantial glyph pixels`);

    // 1. Ribbon rect must strictly contain true unclipped top & bottom diacritics with generous vertical margin.
    const topMarginPx = refInk.minY - ribbon.y;
    const bottomMarginPx = ribbon.y + ribbon.height - 1 - refInk.maxY;
    assert.ok(
      topMarginPx >= 4,
      `Line ${i} ("${plainLines[i]}") top diacritic margin inside ribbon too small: ${topMarginPx}px`,
    );
    assert.ok(
      bottomMarginPx >= 4,
      `Line ${i} ("${plainLines[i]}") bottom diacritic margin inside ribbon too small: ${bottomMarginPx}px`,
    );

    // 2. Actual dark ink pixels inside the rendered highlight sweep must reach exact same minY/maxY as unclipped ref.
    const sweptInk = scanMatchingPixelBounds(
      sweepRgba,
      w,
      h,
      (r, g, b, a) => a >= 180 && r < 110 && g < 110 && b < 90,
      { x: ribbon.x, y: ribbon.y, width: ribbon.width, height: ribbon.height },
    );
    assert.ok(
      Math.abs(sweptInk.minY - refInk.minY) <= 1,
      `Line ${i} top Vietnamese diacritics clipped! sweptMinY=${sweptInk.minY} vs refMinY=${refInk.minY}`,
    );
    assert.ok(
      Math.abs(sweptInk.maxY - refInk.maxY) <= 1,
      `Line ${i} bottom Vietnamese diacritics clipped! sweptMaxY=${sweptInk.maxY} vs refMaxY=${refInk.maxY}`,
    );

    // 3. Yellow highlight ribbon background must remain clearly visible ABOVE top diacritics and BELOW bottom diacritics.
    const topBandYellow = scanMatchingPixelBounds(
      sweepRgba,
      w,
      h,
      (r, g, b, a) => a > 200 && r > 220 && g > 190 && b < 110,
      { x: ribbon.x + 12, y: ribbon.y + 1, width: ribbon.width - 24, height: Math.max(1, topMarginPx - 2) },
    );
    const botBandYellow = scanMatchingPixelBounds(
      sweepRgba,
      w,
      h,
      (r, g, b, a) => a > 200 && r > 220 && g > 190 && b < 110,
      { x: ribbon.x + 12, y: refInk.maxY + 2, width: ribbon.width - 24, height: Math.max(1, bottomMarginPx - 2) },
    );
    assert.ok(topBandYellow.count > 100, `Line ${i} should have visible ribbon padding above top diacritics`);
    assert.ok(botBandYellow.count > 100, `Line ${i} should have visible ribbon padding below bottom diacritics`);

    lineChecks.push({ line: plainLines[i], refMinY: refInk.minY, refMaxY: refInk.maxY, topMarginPx, bottomMarginPx });
  }

  // Verify measured outer bounds strictly enclose all rendered pixels of highlight sweep
  const allSweepPx = scanMatchingPixelBounds(sweepRgba, w, h, (_r, _g, _b, a) => a >= 16);
  assert.ok(allSweepPx.minX >= sweepBounds.x - 1 && allSweepPx.maxX <= sweepBounds.x + sweepBounds.width + 1);
  assert.ok(allSweepPx.minY >= sweepBounds.y - 1 && allSweepPx.maxY <= sweepBounds.y + sweepBounds.height + 1);

  // --- B. Split Curtain Diacritic Clipping Check (all 3 directions) ---
  const plainText = `${plainLines[0]}\n${plainLines[1]}`;
  const curtainMeasured = measureSplitCurtainBounds(createCanvas(w, h).getContext("2d"), {
    text: plainText,
    x,
    y,
    align: "center",
    originY: "top",
    fontSizePx,
    colorRgb: [255, 255, 255],
  });

  // Render exact unclipped reference at curtain baseline coordinates
  const cCurtainRef = createCanvas(w, h);
  const cRefCtx = cCurtainRef.getContext("2d");
  cRefCtx.font = fontCss;
  cRefCtx.textBaseline = "alphabetic";
  cRefCtx.textAlign = "left";
  cRefCtx.fillStyle = "rgba(255, 255, 255, 1)";
  for (let i = 0; i < 2; i++) {
    const lineW = cRefCtx.measureText(plainLines[i]).width;
    const startX = x - lineW * 0.5;
    const baselineY =
      curtainMeasured.y + i * curtainMeasured.lineHeightPx + curtainMeasured.clipPadTopPx + curtainMeasured.ascentPx;
    cRefCtx.fillText(plainLines[i], startX, baselineY);
  }
  const curtainRefRgba = getRgba(cCurtainRef);
  const curtainRefBounds = scanMatchingPixelBounds(curtainRefRgba, w, h, (_r, _g, _b, a) => a >= 16);

  for (const direction of ["center_h", "center_v", "baseline_up"]) {
    const cCur = createCanvas(w, h);
    renderSplitCurtainText(cCur.getContext("2d"), {
      text: plainText,
      x,
      y,
      align: "center",
      originY: "top",
      fontSizePx,
      direction,
      colorRgb: [255, 255, 255],
      progress: 1.0,
    });
    const curRgba = getRgba(cCur);
    const diff = computeRgbaDiff(curRgba, curtainRefRgba, 4);
    assert.equal(
      diff.changedPixels,
      0,
      `splitCurtain(${direction}) at p=1.0 clipped or altered Vietnamese diacritics! changedPixels=${diff.changedPixels}`,
    );
    const curPx = scanMatchingPixelBounds(curRgba, w, h, (_r, _g, _b, a) => a >= 16);
    assert.equal(curPx.minY, curtainRefBounds.minY);
    assert.equal(curPx.maxY, curtainRefBounds.maxY);
  }

  return { lineChecks, curtainRefMinY: curtainRefBounds.minY, curtainRefMaxY: curtainRefBounds.maxY };
}

function testOdometerRollCases() {
  const w = 960;
  const h = 360;
  const checkpoints = [0.0, 0.25, 0.5, 0.75, 1.0];

  // --- Case 1: "500" with suffix " triệu" ---
  const measure500 = measureOdometerBounds(createCanvas(w, h).getContext("2d"), {
    from: 0,
    to: 500,
    x: 480,
    y: 160,
    decimals: 0,
    locale: "vi-VN",
    suffix: " triệu",
    unit: "lượt di chuyển",
    caption: "trên toàn quốc",
    fontSizePx: 100,
    colorRgb: [255, 255, 255],
  });
  assert.equal(measure500.formattedTarget, "500 triệu");
  assert.equal(measure500.digitCount, 3);
  assert.ok(measure500.tabularDigitWidthPx >= 40);

  const frames500 = checkpoints.map((progress) => {
    const c = createCanvas(w, h);
    renderOdometerCounter(c.getContext("2d"), {
      from: 0,
      to: 500,
      x: 480,
      y: 160,
      decimals: 0,
      locale: "vi-VN",
      suffix: " triệu",
      unit: "lượt di chuyển",
      caption: "trên toàn quốc",
      fontSizePx: 100,
      colorRgb: [255, 255, 255],
      progress,
    });
    return getRgba(c);
  });

  // Verify every single one of the 3 digit drum columns visibly rolls vertically during mid-animation!
  const rowStartX500 = 480 - (measure500.tabularDigitWidthPx * 3 + measureSuffixWidth(" triệu", 100)) * 0.5;
  const digitColMotions500 = [];
  for (let col = 0; col < 3; col++) {
    const colRect = {
      x: rowStartX500 + col * measure500.tabularDigitWidthPx,
      y: measure500.drumTopY,
      width: measure500.tabularDigitWidthPx,
      height: measure500.drumHeightPx,
    };
    const d01 = computeRectDiff(frames500[0], frames500[1], w, h, colRect);
    const d12 = computeRectDiff(frames500[1], frames500[2], w, h, colRect);
    const d23 = computeRectDiff(frames500[2], frames500[3], w, h, colRect);
    const d34 = computeRectDiff(frames500[3], frames500[4], w, h, colRect);
    assert.ok(
      d01 > 50 && d12 > 50 && d23 > 50 && d34 > 50,
      `"500" digit col ${col} should visibly roll across all checkpoints, got [${d01}, ${d12}, ${d23}, ${d34}]`,
    );
    // Verify strict vertical drum clip (zero leaked digit pixels above drumTopY during mid-roll p=0.5)
    const aboveLeak = scanMatchingPixelBounds(
      frames500[2],
      w,
      h,
      (_r, _g, _b, a) => a >= 16,
      { x: colRect.x + 2, y: 0, width: colRect.width - 4, height: Math.max(0, measure500.drumTopY - 2) },
    );
    assert.equal(aboveLeak.count, 0, `"500" digit col ${col} leaked pixels above vertical drum clip`);
    digitColMotions500.push([d01, d12, d23, d34]);
  }

  // Verify tabular stability: suffix " triệu" stays at exact same pixels across all checkpoints!
  const suffixRegion500 = {
    x: rowStartX500 + measure500.tabularDigitWidthPx * 3 + 6,
    y: measure500.drumTopY - 10,
    width: 300,
    height: measure500.drumHeightPx + 20,
  };
  for (let i = 1; i < frames500.length; i++) {
    const suffixDiff = computeRectDiff(frames500[0], frames500[i], w, h, suffixRegion500, 8);
    assert.equal(
      suffixDiff,
      0,
      `"500 triệu" suffix must remain 100% horizontally stationary (tabular alignment), got diff=${suffixDiff}`,
    );
  }

  // Verify caption stagger: absent at p=0.25, clearly rendered at p=1.0
  const captionBand = {
    x: 100,
    y: measure500.y + measure500.height - 40,
    width: 760,
    height: 45,
  };
  const capAt025 = scanMatchingPixelBounds(frames500[1], w, h, (_r, _g, _b, a) => a >= 24, captionBand).count;
  const capAt100 = scanMatchingPixelBounds(frames500[4], w, h, (_r, _g, _b, a) => a >= 24, captionBand).count;
  assert.equal(capAt025, 0, "Staggered caption should not be visible at p=0.25");
  assert.ok(capAt100 > 200, `Staggered caption should be clearly visible at p=1.0, got ${capAt100}`);

  // --- Case 2: "-6,59" with suffix " kg CO₂", locale "vi-VN" ---
  const measureCo2 = measureOdometerBounds(createCanvas(w, h).getContext("2d"), {
    from: 0,
    to: -6.59,
    x: 480,
    y: 180,
    decimals: 2,
    locale: "vi-VN",
    suffix: " kg CO₂",
    fontSizePx: 92,
    colorRgb: [16, 185, 129],
  });
  assert.equal(measureCo2.formattedTarget, "-6,59 kg CO₂");
  assert.equal(measureCo2.digitCount, 3);

  // Also verify vi-VN dot thousands formatting
  const measureThousands = measureOdometerBounds(createCanvas(w, h).getContext("2d"), {
    from: 0,
    to: 12500,
    x: 480,
    y: 180,
    decimals: 0,
    locale: "vi-VN",
    prefix: "~",
    fontSizePx: 80,
  });
  assert.equal(measureThousands.formattedTarget, "~12.500");

  const framesCo2 = checkpoints.map((progress) => {
    const c = createCanvas(w, h);
    renderOdometerCounter(c.getContext("2d"), {
      from: 0,
      to: -6.59,
      x: 480,
      y: 180,
      decimals: 2,
      locale: "vi-VN",
      suffix: " kg CO₂",
      fontSizePx: 92,
      colorRgb: [16, 185, 129],
      progress,
    });
    return getRgba(c);
  });

  const co2Deltas = [];
  for (let i = 1; i < framesCo2.length; i++) {
    const diff = computeRgbaDiff(framesCo2[i - 1], framesCo2[i]);
    co2Deltas.push(diff.changedPixels);
    assert.ok(
      diff.changedPixels > 250,
      `"-6,59 kg CO₂" delta ${checkpoints[i - 1]}->${checkpoints[i]} too small: ${diff.changedPixels}`,
    );
  }
  assert.ok(
    computeRgbaDiff(framesCo2[0], framesCo2[4]).changedPixels > 2000,
    "Final -6,59 frame must differ substantially from initial 0,00 frame",
  );

  // Verify final rendered digits match exact target "6", "5", "9" inside the tabular drum slots
  const fontCss92 = `800 92px "Be Vietnam Pro", "Be Vietnam Pro", "Inter", "Segoe UI Variable", "Segoe UI", "Noto Sans", "Roboto", "Helvetica Neue", Arial, sans-serif`;
  const tmpCtx = createCanvas(400, 200).getContext("2d");
  tmpCtx.font = fontCss92;
  const minusW = tmpCtx.measureText("-").width;
  const commaW = tmpCtx.measureText(",").width;
  const suffixW = tmpCtx.measureText(" kg CO₂").width;
  const totalCo2W = minusW + measureCo2.tabularDigitWidthPx * 3 + commaW + suffixW;
  const co2StartX = 480 - totalCo2W * 0.5;
  const slotXs = [
    co2StartX + minusW,
    co2StartX + minusW + measureCo2.tabularDigitWidthPx + commaW,
    co2StartX + minusW + measureCo2.tabularDigitWidthPx * 2 + commaW,
  ];
  const expectedDigits = ["6", "5", "9"];
  for (let idx = 0; idx < 3; idx++) {
    const cRefDigit = createCanvas(w, h);
    const rCtx = cRefDigit.getContext("2d");
    rCtx.font = fontCss92;
    rCtx.textBaseline = "alphabetic";
    rCtx.textAlign = "center";
    rCtx.fillStyle = "rgba(16, 185, 129, 1)";
    rCtx.fillText(expectedDigits[idx], slotXs[idx] + measureCo2.tabularDigitWidthPx * 0.5, measureCo2.baselineY);
    const slotRect = {
      x: slotXs[idx] + 1,
      y: measureCo2.drumTopY + 1,
      width: measureCo2.tabularDigitWidthPx - 2,
      height: measureCo2.drumHeightPx - 2,
    };
    const slotErr = computeRectDiff(framesCo2[4], getRgba(cRefDigit), w, h, slotRect, 12);
    assert.equal(
      slotErr,
      0,
      `"-6,59" settled digit #${idx} ("${expectedDigits[idx]}") at p=1.0 did not match reference glyph (err=${slotErr})`,
    );
  }

  return { digitColMotions500, co2Deltas };
}

function measureSuffixWidth(suffix, fontSizePx) {
  const c = createCanvas(400, 200);
  const ctx = c.getContext("2d");
  ctx.font = `800 ${fontSizePx}px "Be Vietnam Pro", "Be Vietnam Pro", "Inter", "Segoe UI Variable", "Segoe UI", "Noto Sans", "Roboto", "Helvetica Neue", Arial, sans-serif`;
  return ctx.measureText(suffix).width;
}

function testCalloutPointerGeometryAndPixels() {
  const w = 900;
  const h = 540;
  const targetX = 240;
  const targetY = 340;
  const cardX = 590;
  const cardY = 170;
  const accentRgb = [16, 185, 129];

  const results = {};

  for (const lineStyle of ["elbow", "straight"]) {
    const paramsBase = {
      targetX,
      targetY,
      cardX,
      cardY,
      title: "Pin LFP siêu bền",
      subtitle: "Sạc nhanh 10% → 70% trong 24 phút",
      lineStyle,
      accentRgb,
      anchorColorRgb: accentRgb,
      cardFillRgb: [255, 255, 255],
      anchorRadiusPx: 9,
      accentStripeSide: "left",
      accentStripeWidthPx: 6,
    };

    // 1. Pure measurement helper draws 0 pixels and returns union bounds + cardRect
    const cPure = createCanvas(w, h);
    const measured = measureCalloutPointerBounds(cPure.getContext("2d"), paramsBase);
    assert.equal(countAlphaPixels(getRgba(cPure), 1), 0, "measureCalloutPointerBounds must not draw pixels");

    // Card center (cardX, cardY) lies strictly inside measured.cardRect
    assert.ok(
      cardX >= measured.cardRect.x &&
        cardX <= measured.cardRect.x + measured.cardRect.width &&
        cardY >= measured.cardRect.y &&
        cardY <= measured.cardRect.y + measured.cardRect.height,
      `(${cardX}, ${cardY}) must sit inside measured.cardRect`,
    );

    // Union bounds strictly enclose cardRect and anchorRect
    assert.ok(measured.x <= measured.cardRect.x && measured.x + measured.width >= measured.cardRect.x + measured.cardRect.width);
    assert.ok(measured.y <= measured.cardRect.y && measured.y + measured.height >= measured.cardRect.y + measured.cardRect.height);
    assert.ok(measured.x <= measured.anchorRect.x && measured.x + measured.width >= measured.anchorRect.x + measured.anchorRect.width);

    // Non-obscuring geometry: target is outside cardRect AND leader-line starts outside anchorRadiusPx
    const targetInsideCard =
      targetX >= measured.cardRect.x &&
      targetX <= measured.cardRect.x + measured.cardRect.width &&
      targetY >= measured.cardRect.y &&
      targetY <= measured.cardRect.y + measured.cardRect.height;
    assert.equal(targetInsideCard, false, "Card must not obscure target point");
    const lineStart = measured.linePoints[0];
    const startDist = Math.hypot(lineStart[0] - targetX, lineStart[1] - targetY);
    assert.ok(startDist >= 9, `Leader-line must start outside anchor radius (>=9px), got ${startDist.toFixed(2)}px`);

    // 2. Render at p=0.25 (early: anchor glowing, line partially drawn, card not yet shown)
    const cEarly = createCanvas(w, h);
    renderCalloutPointer(cEarly.getContext("2d"), { ...paramsBase, progress: 0.25 });
    const earlyRgba = getRgba(cEarly);

    // 3. Render at p=1.0 (complete: anchor + full leader-line + crisp card)
    const cFull = createCanvas(w, h);
    const fullBounds = renderCalloutPointer(cFull.getContext("2d"), { ...paramsBase, progress: 1.0 });
    assert.deepEqual(fullBounds, measured);
    const fullRgba = getRgba(cFull);

    // Assert glowing anchor pixels within <= 2px of (targetX, targetY) at BOTH p=0.25 and p=1.0
    for (const [label, rgba] of [
      ["p=0.25", earlyRgba],
      ["p=1.0", fullRgba],
    ]) {
      let anchorGlowCount = 0;
      let maxAnchorAlpha = 0;
      for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -2; dx <= 2; dx++) {
          if (Math.hypot(dx, dy) > 2.0001) continue;
          const [r, g, b, a] = getPixel(rgba, w, targetX + dx, targetY + dy);
          if (a > maxAnchorAlpha) maxAnchorAlpha = a;
          if (a >= 90 && g >= r && g >= 110) anchorGlowCount++;
        }
      }
      assert.ok(
        anchorGlowCount >= 5 && maxAnchorAlpha >= 140,
        `calloutPointer(${lineStyle}) ${label} missing glowing anchor pixels within <=2px of target (count=${anchorGlowCount}, maxA=${maxAnchorAlpha})`,
      );
    }

    // Assert progressive leader-line: midpoint of final segment near card is empty at p=0.25, drawn at p=1.0
    const lastIdx = measured.linePoints.length - 1;
    const prevPt = measured.linePoints[lastIdx - 1];
    const endPt = measured.linePoints[lastIdx];
    const nearCardX = prevPt[0] + (endPt[0] - prevPt[0]) * 0.85;
    const nearCardY = prevPt[1] + (endPt[1] - prevPt[1]) * 0.85;
    const nearCardEarly = scanMatchingPixelBounds(
      earlyRgba,
      w,
      h,
      (_r, _g, _b, a) => a >= 40,
      { x: nearCardX - 4, y: nearCardY - 4, width: 8, height: 8 },
    );
    const nearCardFull = scanMatchingPixelBounds(
      fullRgba,
      w,
      h,
      (r, g, _b, a) => a >= 100 && g > r,
      { x: nearCardX - 4, y: nearCardY - 4, width: 8, height: 8 },
    );
    assert.equal(nearCardEarly.count, 0, `calloutPointer(${lineStyle}) leader-line should not reach card yet at p=0.25`);
    assert.ok(nearCardFull.count >= 6, `calloutPointer(${lineStyle}) leader-line must reach card cleanly at p=1.0`);

    // Assert crisp card pixels strictly inside measured.cardRect at (cardX, cardY)
    const cr = measured.cardRect;
    const cardWhiteFill = scanMatchingPixelBounds(
      fullRgba,
      w,
      h,
      (r, g, b, a) => a >= 230 && r >= 235 && g >= 235 && b >= 235,
      cr,
    );
    const cardDarkInk = scanMatchingPixelBounds(
      fullRgba,
      w,
      h,
      (r, g, b, a) => a >= 200 && r < 90 && g < 90 && b < 90,
      cr,
    );
    const cardAccentStripe = scanMatchingPixelBounds(
      fullRgba,
      w,
      h,
      (r, g, b, a) => a >= 200 && g > 140 && g > r + 60 && b > 80,
      { x: cr.x, y: cr.y, width: 10, height: cr.height },
    );
    assert.ok(
      cardWhiteFill.count > cr.width * cr.height * 0.45,
      `calloutPointer(${lineStyle}) expected crisp card fill inside cardRect, got ${cardWhiteFill.count}`,
    );
    assert.ok(
      cardDarkInk.count > 400,
      `calloutPointer(${lineStyle}) expected crisp WCAG dark title/subtitle ink pixels inside cardRect, got ${cardDarkInk.count}`,
    );
    assert.ok(
      cardAccentStripe.count > cr.height * 2,
      `calloutPointer(${lineStyle}) expected crisp left accent stripe inside cardRect, got ${cardAccentStripe.count}`,
    );

    results[lineStyle] = {
      cardRect: cr,
      cardWhiteFillPx: cardWhiteFill.count,
      cardDarkInkPx: cardDarkInk.count,
      cardAccentStripePx: cardAccentStripe.count,
    };
  }

  return results;
}

function testEdgeCasesAndValidation() {
  const c = createCanvas(400, 260);
  const ctx = c.getContext("2d");

  // 1. Finite-coord validation errors across all primitives & measurement helpers
  assert.throws(
    () => renderHighlightSweepText(ctx, { text: "hi", x: Number.NaN, y: 10, progress: 0.5 }),
    /requires finite x/,
  );
  assert.throws(
    () => renderHighlightSweepText(ctx, { text: "hi", x: 10, y: Number.POSITIVE_INFINITY, progress: 0.5 }),
    /requires finite y/,
  );
  assert.throws(
    () => renderHighlightSweepText(ctx, { text: "hi", x: 10, y: 10, progress: Number.NaN }),
    /requires finite progress/,
  );
  assert.throws(
    () => measureHighlightSweepBounds(ctx, { text: "hi", x: 10, y: 10, fontSizePx: -12 }),
    /positive finite fontSizePx/,
  );

  assert.throws(
    () => renderSplitCurtainText(ctx, { text: "hi", x: Number.NEGATIVE_INFINITY, y: 10, progress: 0.5 }),
    /requires finite x/,
  );
  assert.throws(
    () => renderSplitCurtainText(ctx, { text: "hi", x: 10, y: 10, progress: 0.5, direction: "invalid_dir" }),
    /invalid direction/,
  );
  assert.throws(
    () => measureSplitCurtainBounds(ctx, { text: "hi", x: 10, y: Number.NaN }),
    /requires finite y/,
  );

  assert.throws(
    () => renderOdometerCounter(ctx, { from: Number.NaN, to: 100, x: 10, y: 10, progress: 0.5 }),
    /requires finite from/,
  );
  assert.throws(
    () => renderOdometerCounter(ctx, { from: 0, to: Number.POSITIVE_INFINITY, x: 10, y: 10, progress: 0.5 }),
    /requires finite to/,
  );
  assert.throws(
    () => renderOdometerCounter(ctx, { from: 0, to: 100, x: 10, y: 10, progress: 0.5, decimals: -1 }),
    /decimals/,
  );
  assert.throws(
    () => measureOdometerBounds(ctx, { from: 0, to: 100, x: Number.NaN, y: 10 }),
    /requires finite x/,
  );

  assert.throws(
    () =>
      renderCalloutPointer(ctx, {
        targetX: Number.NaN,
        targetY: 100,
        cardX: 200,
        cardY: 100,
        title: "Test",
        progress: 0.5,
      }),
    /requires finite targetX/,
  );
  assert.throws(
    () =>
      renderCalloutPointer(ctx, {
        targetX: 100,
        targetY: 100,
        cardX: 200,
        cardY: Number.POSITIVE_INFINITY,
        title: "Test",
        progress: 0.5,
      }),
    /requires finite cardY/,
  );
  assert.throws(
    () =>
      measureCalloutPointerBounds(ctx, {
        targetX: 100,
        targetY: 100,
        cardX: 200,
        cardY: 100,
        title: "Test",
        lineStyle: "curved_bad",
      }),
    /invalid lineStyle/,
  );

  // 2. Empty highlight span & empty string handling
  assert.deepEqual(parseTextFxRichSpans("**"), []);
  assert.deepEqual(parseTextFxRichSpans("Hello ** world"), [
    { text: "Hello ", highlighted: false },
    { text: " world", highlighted: false },
  ]);

  const cEmptyHighlight = createCanvas(480, 180);
  const emptyHiBounds = renderHighlightSweepText(cEmptyHighlight.getContext("2d"), {
    text: "Hello ** world *   *",
    x: 40,
    y: 40,
    fontSizePx: 42,
    colorRgb: [255, 255, 255],
    highlightRgb: [253, 224, 71],
    progress: 1.0,
  });
  assert.equal(
    emptyHiBounds.spans.filter((s) => s.highlighted).length,
    0,
    "Empty/whitespace highlight spans should produce zero active highlight ribbons",
  );
  const emptyHiRgba = getRgba(cEmptyHighlight);
  assert.equal(
    scanMatchingPixelBounds(emptyHiRgba, 480, 180, (r, g, b, a) => a > 120 && r > 220 && g > 190 && b < 110).count,
    0,
    "Empty highlight spans must not render stray ribbon pixels",
  );
  assert.ok(countAlphaPixels(emptyHiRgba, 64) > 300, "Surrounding text around empty highlight span must still render");

  const cEmptyText = createCanvas(200, 100);
  const bEmpty = renderHighlightSweepText(cEmptyText.getContext("2d"), { text: "", x: 20, y: 20, progress: 0.5 });
  assert.equal(bEmpty.width, 0);
  assert.equal(bEmpty.height, 0);
  assert.equal(countAlphaPixels(getRgba(cEmptyText), 1), 0);

  // Degenerate zero-distance callout pointer (target == card) should not throw or emit NaN
  const cDegen = createCanvas(360, 220);
  const bDegen = renderCalloutPointer(cDegen.getContext("2d"), {
    targetX: 180,
    targetY: 110,
    cardX: 180,
    cardY: 110,
    title: "Overlap test",
    progress: 1.0,
  });
  assert.ok(Number.isFinite(bDegen.x) && Number.isFinite(bDegen.width) && bDegen.width > 0);

  // 3. Progress clamping strictly to [0, 1] across ALL 4 primitives (byte-for-byte parity)
  const clampChecks = [
    {
      name: "highlightSweep",
      render: (p) => {
        const cv = createCanvas(520, 180);
        renderHighlightSweepText(cv.getContext("2d"), {
          text: "Clamp *sweep*",
          x: 260,
          y: 40,
          align: "center",
          fontSizePx: 44,
          progress: p,
        });
        return getRgba(cv);
      },
    },
    {
      name: "splitCurtain",
      render: (p) => {
        const cv = createCanvas(520, 180);
        renderSplitCurtainText(cv.getContext("2d"), {
          text: "Clamp *curtain*",
          x: 260,
          y: 40,
          align: "center",
          fontSizePx: 44,
          direction: "baseline_up",
          progress: p,
        });
        return getRgba(cv);
      },
    },
    {
      name: "odometerCounter",
      render: (p) => {
        const cv = createCanvas(520, 200);
        renderOdometerCounter(cv.getContext("2d"), {
          from: 0,
          to: -6.59,
          decimals: 2,
          locale: "vi-VN",
          suffix: " kg CO₂",
          x: 260,
          y: 100,
          fontSizePx: 64,
          progress: p,
        });
        return getRgba(cv);
      },
    },
    {
      name: "calloutPointer",
      render: (p) => {
        const cv = createCanvas(560, 300);
        renderCalloutPointer(cv.getContext("2d"), {
          targetX: 140,
          targetY: 210,
          cardX: 380,
          cardY: 110,
          title: "Clamp pointer",
          subtitle: "Verified",
          progress: p,
        });
        return getRgba(cv);
      },
    },
  ];

  for (const check of clampChecks) {
    assertByteIdentical(check.render(-0.75), check.render(0.0), `${check.name} clamp(-0.75 === 0.0)`);
    assertByteIdentical(check.render(1.85), check.render(1.0), `${check.name} clamp(1.85 === 1.0)`);
  }

  return { validationChecksPassed: 14, clampPrimitivesVerified: clampChecks.length };
}

function main() {
  const progressive = testProgressiveDeltasAllPrimitives();
  const vietnamese = testStackedVietnameseDiacriticsUnclipped();
  const odometer = testOdometerRollCases();
  const callout = testCalloutPointerGeometryAndPixels();
  const edges = testEdgeCasesAndValidation();

  console.log(
    JSON.stringify(
      {
        ok: true,
        progressive,
        vietnamese,
        odometer,
        callout,
        edges,
      },
      null,
      2,
    ),
  );
}

main();
