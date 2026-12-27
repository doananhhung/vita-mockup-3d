import assert from "node:assert/strict";
import { createRequire } from "node:module";
import {
  measureHighlightSweepBounds,
  measureOdometerBounds,
  renderHighlightSweepText,
  renderOdometerCounter,
} from "../dist/text-fx.js";

const require = createRequire(import.meta.url);
const { createCanvas } = require("@napi-rs/canvas");

function getRgba(canvas) {
  return canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height).data;
}

function computeRgbaDiff(a, b, threshold = 10) {
  assert.equal(a.length, b.length, "RGBA buffers must have identical length");
  let changedPixels = 0;
  for (let i = 0; i < a.length; i += 4) {
    const sum =
      Math.abs(a[i] - b[i]) +
      Math.abs(a[i + 1] - b[i + 1]) +
      Math.abs(a[i + 2] - b[i + 2]) +
      Math.abs(a[i + 3] - b[i + 3]);
    if (sum >= threshold) changedPixels++;
  }
  return changedPixels;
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

const isYellowRibbon = (r, g, b, a) => a > 200 && r > 220 && g > 190 && b < 110;
const isDarkInvertedInk = (r, g, b, a) => a >= 180 && r < 110 && g < 110 && b < 90;
const isWhiteBaseInk = (r, g, b, a) => a >= 180 && r > 220 && g > 220 && b > 220;

function testHighlightSweepDirection() {
  const w = 1040;
  const h = 320;
  const phrase = "CHUYẾN ẤẾỐỨ ĐỆỘỰ";
  const baseParams = {
    text: `*${phrase}*`,
    x: 520,
    y: 70,
    align: "center",
    originY: "top",
    fontSizePx: 62,
    colorRgb: [255, 255, 255],
    highlightRgb: [253, 224, 71],
    highlightTextRgb: [10, 14, 22],
  };

  // Default (omitted direction) must be pixel-identical to explicit "left_to_right"
  const renderSweep = (direction, progress) => {
    const c = createCanvas(w, h);
    const bounds = renderHighlightSweepText(c.getContext("2d"), {
      ...baseParams,
      ...(direction !== undefined ? { direction } : {}),
      progress,
    });
    return { rgba: getRgba(c), bounds };
  };

  const defaultMid = renderSweep(undefined, 0.45);
  const ltrMid = renderSweep("left_to_right", 0.45);
  const rtlMid = renderSweep("right_to_left", 0.45);

  assertByteIdentical(defaultMid.rgba, ltrMid.rgba, "highlightSweep default === left_to_right at p=0.45");

  const span = ltrMid.bounds.spans[0];
  assert.ok(span && span.ribbonRect, "Expected measured highlight ribbonRect");
  const ribbon = span.ribbonRect;
  const midX = ribbon.x + ribbon.width * 0.5;
  const leftHalf = { x: ribbon.x, y: ribbon.y, width: midX - ribbon.x - 1, height: ribbon.height };
  const rightHalf = { x: midX + 1, y: ribbon.y, width: ribbon.x + ribbon.width - midX - 1, height: ribbon.height };

  // At progress=0.45, easeInOutSine(0.45) = 0.4218 < 0.5 so swept ribbon stays strictly within its starting half.
  const ltrLeftYellow = scanMatchingPixelBounds(ltrMid.rgba, w, h, isYellowRibbon, leftHalf).count;
  const ltrRightYellow = scanMatchingPixelBounds(ltrMid.rgba, w, h, isYellowRibbon, rightHalf).count;
  const rtlLeftYellow = scanMatchingPixelBounds(rtlMid.rgba, w, h, isYellowRibbon, leftHalf).count;
  const rtlRightYellow = scanMatchingPixelBounds(rtlMid.rgba, w, h, isYellowRibbon, rightHalf).count;

  assert.ok(ltrLeftYellow > 3000, `LTR at p=0.45 must paint yellow ribbon on left half, got ${ltrLeftYellow}`);
  assert.equal(ltrRightYellow, 0, `LTR at p=0.45 must not paint yellow ribbon on right half, got ${ltrRightYellow}`);
  assert.ok(rtlRightYellow > 3000, `RTL at p=0.45 must paint yellow ribbon on right half, got ${rtlRightYellow}`);
  assert.equal(rtlLeftYellow, 0, `RTL at p=0.45 must not paint yellow ribbon on left half, got ${rtlLeftYellow}`);

  // Verify WCAG-inverted ink inside the swept half and unswept white base ink outside on opposite sides.
  const ltrLeftDark = scanMatchingPixelBounds(ltrMid.rgba, w, h, isDarkInvertedInk, leftHalf).count;
  const ltrRightWhite = scanMatchingPixelBounds(ltrMid.rgba, w, h, isWhiteBaseInk, rightHalf).count;
  const rtlRightDark = scanMatchingPixelBounds(rtlMid.rgba, w, h, isDarkInvertedInk, rightHalf).count;
  const rtlLeftWhite = scanMatchingPixelBounds(rtlMid.rgba, w, h, isWhiteBaseInk, leftHalf).count;

  assert.ok(ltrLeftDark > 500, `LTR swept half must render inverted dark ink, got ${ltrLeftDark}`);
  assert.ok(ltrRightWhite > 500, `LTR unswept half must preserve base white ink, got ${ltrRightWhite}`);
  assert.ok(rtlRightDark > 500, `RTL swept half must render inverted dark ink, got ${rtlRightDark}`);
  assert.ok(rtlLeftWhite > 500, `RTL unswept half must preserve base white ink, got ${rtlLeftWhite}`);

  // Both directions converge identically at progress=1.0 with zero clipping of stacked Vietnamese diacritics (Ấ, Ế, Ố, Ứ).
  const ltrFull = renderSweep("left_to_right", 1.0);
  const rtlFull = renderSweep("right_to_left", 1.0);
  assertByteIdentical(ltrFull.rgba, rtlFull.rgba, "highlightSweep LTR === RTL at p=1.0");

  const fontCss =
    '700 62px "Be Vietnam Pro", "Be Vietnam Pro", "Inter", "Segoe UI Variable", "Segoe UI", "Noto Sans", "Roboto", "Helvetica Neue", Arial, sans-serif';
  const baselineY = ribbon.y + rtlFull.bounds.padTopPx + rtlFull.bounds.ascentPx;
  const cRef = createCanvas(w, h);
  const refCtx = cRef.getContext("2d");
  refCtx.font = fontCss;
  refCtx.textBaseline = "alphabetic";
  refCtx.textAlign = "left";
  refCtx.fillStyle = "rgba(10, 14, 22, 1)";
  refCtx.fillText(phrase, span.x, baselineY);
  const refInk = scanMatchingPixelBounds(getRgba(cRef), w, h, (_r, _g, _b, a) => a >= 64);

  const fullInk = scanMatchingPixelBounds(rtlFull.rgba, w, h, isDarkInvertedInk, ribbon);
  assert.ok(refInk.minY - ribbon.y >= 4, `Top Vietnamese diacritic margin too small: ${refInk.minY - ribbon.y}px`);
  assert.ok(
    ribbon.y + ribbon.height - 1 - refInk.maxY >= 4,
    `Bottom Vietnamese diacritic margin too small: ${ribbon.y + ribbon.height - 1 - refInk.maxY}px`,
  );
  assert.ok(
    Math.abs(fullInk.minY - refInk.minY) <= 1,
    `RTL p=1.0 top Vietnamese diacritics clipped: ${fullInk.minY} vs ${refInk.minY}`,
  );
  assert.ok(
    Math.abs(fullInk.maxY - refInk.maxY) <= 1,
    `RTL p=1.0 bottom Vietnamese diacritics clipped: ${fullInk.maxY} vs ${refInk.maxY}`,
  );

  return {
    ltrLeftYellow,
    ltrRightYellow,
    rtlLeftYellow,
    rtlRightYellow,
    refMinY: refInk.minY,
    refMaxY: refInk.maxY,
  };
}

function measureSlotXs(toValue, fontSizePx, tabularDigitWidthPx, centerX) {
  const fontCss = `800 ${fontSizePx}px "Be Vietnam Pro", "Be Vietnam Pro", "Inter", "Segoe UI Variable", "Segoe UI", "Noto Sans", "Roboto", "Helvetica Neue", Arial, sans-serif`;
  const tmpCtx = createCanvas(200, 100).getContext("2d");
  tmpCtx.font = fontCss;
  const parts = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 }).formatToParts(toValue);
  const rawSlots = [];
  let totalW = 0;
  for (const part of parts) {
    if (part.type === "integer") {
      for (const ch of part.value) {
        rawSlots.push({ kind: "digit", text: ch, width: tabularDigitWidthPx });
        totalW += tabularDigitWidthPx;
      }
    } else if (part.value.length > 0) {
      const sw = tmpCtx.measureText(part.value).width;
      rawSlots.push({ kind: "static", text: part.value, width: sw });
      totalW += sw;
    }
  }
  let cursorX = centerX - totalW * 0.5;
  const digits = [];
  const slotXs = [];
  for (const slot of rawSlots) {
    if (slot.kind === "digit") {
      digits.push(slot.text);
      slotXs.push(cursorX);
    }
    cursorX += slot.width;
  }
  return { fontCss, digits, slotXs };
}

function assertFinalDigitsUnclipped(rgba, bounds, w, h, toValue, fontSizePx, centerX, label) {
  const { fontCss, digits, slotXs } = measureSlotXs(toValue, fontSizePx, bounds.tabularDigitWidthPx, centerX);
  for (let i = 0; i < digits.length; i++) {
    const cRef = createCanvas(w, h);
    const rCtx = cRef.getContext("2d");
    rCtx.font = fontCss;
    rCtx.textBaseline = "alphabetic";
    rCtx.textAlign = "center";
    rCtx.fillStyle = "rgba(255, 255, 255, 1)";
    rCtx.fillText(digits[i], slotXs[i] + bounds.tabularDigitWidthPx * 0.5, bounds.baselineY);
    const refRgba = getRgba(cRef);
    const refInk = scanMatchingPixelBounds(refRgba, w, h, (_r, _g, _b, a) => a >= 64);

    // Ensure the full unclipped reference glyph sits inside the drum clip window.
    assert.ok(
      refInk.minY >= bounds.drumTopY && refInk.maxY < bounds.drumTopY + bounds.drumHeightPx,
      `${label}: digit "${digits[i]}" ref bounds [${refInk.minY}, ${refInk.maxY}] exceed drum [${bounds.drumTopY}, ${bounds.drumTopY + bounds.drumHeightPx - 1}]`,
    );

    // Ensure rendered slot matches exact unclipped reference glyph pixel-for-pixel.
    const slotRect = {
      x: slotXs[i] + 1,
      y: bounds.drumTopY,
      width: bounds.tabularDigitWidthPx - 2,
      height: bounds.drumHeightPx,
    };
    const slotErr = computeRectDiff(rgba, refRgba, w, h, slotRect, 12);
    assert.equal(slotErr, 0, `${label}: digit "${digits[i]}" at p=1.0 mismatch vs unclipped ref (err=${slotErr})`);
  }
}

function testOdometerDigitHeightFactor() {
  const w = 720;
  const h = 360;
  const centerX = 360;
  const centerY = 180;
  const fontSizePx = 96;
  const toValue = 589;

  const probeCtx = createCanvas(16, 16).getContext("2d");
  const m08 = measureOdometerBounds(probeCtx, { from: 0, to: toValue, x: centerX, y: centerY, fontSizePx, digitHeightFactor: 0.8 });
  const m09 = measureOdometerBounds(probeCtx, { from: 0, to: toValue, x: centerX, y: centerY, fontSizePx, digitHeightFactor: 0.9 });
  const mDefault = measureOdometerBounds(probeCtx, { from: 0, to: toValue, x: centerX, y: centerY, fontSizePx });
  const m10 = measureOdometerBounds(probeCtx, { from: 0, to: toValue, x: centerX, y: centerY, fontSizePx, digitHeightFactor: 1.0 });
  const m16 = measureOdometerBounds(probeCtx, { from: 0, to: toValue, x: centerX, y: centerY, fontSizePx, digitHeightFactor: 1.6 });
  const m20 = measureOdometerBounds(probeCtx, { from: 0, to: toValue, x: centerX, y: centerY, fontSizePx, digitHeightFactor: 2.0 });

  assert.equal(m10.drumHeightPx, mDefault.drumHeightPx, "digitHeightFactor=1.0 must match omitted default drumHeightPx");
  assert.ok(
    m08.drumHeightPx < m09.drumHeightPx &&
      m09.drumHeightPx < mDefault.drumHeightPx &&
      mDefault.drumHeightPx < m16.drumHeightPx &&
      m16.drumHeightPx < m20.drumHeightPx,
    `drumHeightPx must increase monotonically: ${[m08, m09, mDefault, m16, m20].map((m) => m.drumHeightPx).join(" < ")}`,
  );

  for (const [label, factor] of [
    ["factor=0.8", 0.8],
    ["factor=0.9", 0.9],
    ["factor=1.6", 1.6],
    ["factor=2.0", 2.0],
  ]) {
    const c = createCanvas(w, h);
    const bounds = renderOdometerCounter(c.getContext("2d"), {
      from: 0,
      to: toValue,
      x: centerX,
      y: centerY,
      fontSizePx,
      colorRgb: [255, 255, 255],
      digitHeightFactor: factor,
      progress: 1.0,
    });
    assertFinalDigitsUnclipped(getRgba(c), bounds, w, h, toValue, fontSizePx, centerX, label);
  }

  return {
    drumHeights: {
      f08: m08.drumHeightPx,
      f09: m09.drumHeightPx,
      default: mDefault.drumHeightPx,
      f16: m16.drumHeightPx,
      f20: m20.drumHeightPx,
    },
  };
}

function testOdometerStaggerPerDigit() {
  const w = 720;
  const h = 320;
  const centerX = 360;
  const centerY = 160;
  const fontSizePx = 96;
  const toValue = 589;

  const renderOdo = (staggerPerDigit, progress, to = toValue) => {
    const c = createCanvas(w, h);
    const bounds = renderOdometerCounter(c.getContext("2d"), {
      from: 0,
      to,
      x: centerX,
      y: centerY,
      fontSizePx,
      colorRgb: [255, 255, 255],
      ...(staggerPerDigit !== undefined ? { staggerPerDigit } : {}),
      progress,
    });
    return { rgba: getRgba(c), bounds };
  };

  const zeroStart = renderOdo(0.0, 0.0);
  const midStagger0 = renderOdo(0.0, 0.25);
  const midStagger25 = renderOdo(0.25, 0.25);
  const globalMidDiff = computeRgbaDiff(midStagger0.rgba, midStagger25.rgba);
  assert.ok(
    globalMidDiff > 500,
    `staggerPerDigit 0.0 vs 0.25 must produce distinct pixels at p=0.25, got ${globalMidDiff}`,
  );

  // Per-column proof on 3-digit "589":
  // staggerPerDigit=0.0 -> all 3 cols move at p=0.25 (localP=0.25)
  // staggerPerDigit=0.25 -> totalSpan=0.5, colDur=0.5 -> col0 at localP=0.5, col1 & col2 still at localP=0.0
  const { slotXs } = measureSlotXs(toValue, fontSizePx, zeroStart.bounds.tabularDigitWidthPx, centerX);
  const colDiffs0 = [];
  const colDiffs25 = [];
  for (let col = 0; col < 3; col++) {
    const colRect = {
      x: slotXs[col],
      y: zeroStart.bounds.drumTopY,
      width: zeroStart.bounds.tabularDigitWidthPx,
      height: zeroStart.bounds.drumHeightPx,
    };
    colDiffs0.push(computeRectDiff(zeroStart.rgba, midStagger0.rgba, w, h, colRect));
    colDiffs25.push(computeRectDiff(zeroStart.rgba, midStagger25.rgba, w, h, colRect));
  }
  assert.ok(
    colDiffs0.every((d) => d > 200),
    `staggerPerDigit=0.0 must move all 3 columns at p=0.25, got [${colDiffs0.join(", ")}]`,
  );
  assert.ok(colDiffs25[0] > 200, `staggerPerDigit=0.25 col0 must move at p=0.25, got ${colDiffs25[0]}`);
  assert.equal(colDiffs25[1], 0, `staggerPerDigit=0.25 col1 must not start before p=0.25, got ${colDiffs25[1]}`);
  assert.equal(colDiffs25[2], 0, `staggerPerDigit=0.25 col2 must not start before p=0.50, got ${colDiffs25[2]}`);

  // All stagger settings converge to identical exact target digits at p=1.0
  const finalDefault = renderOdo(undefined, 1.0);
  const final0 = renderOdo(0.0, 1.0);
  const final25 = renderOdo(0.25, 1.0);
  assertByteIdentical(final0.rgba, final25.rgba, "odometer stagger 0.0 === 0.25 at p=1.0");
  assertByteIdentical(finalDefault.rgba, final0.rgba, "odometer stagger omitted === 0.0 at p=1.0");
  assertFinalDigitsUnclipped(final25.rgba, final25.bounds, w, h, toValue, fontSizePx, centerX, "stagger=0.25");

  // Also check 4-digit counter at max valid staggerPerDigit=0.5 lands exactly on target digits at p=1.0
  const final4Max = renderOdo(0.5, 1.0, 1234);
  assertFinalDigitsUnclipped(final4Max.rgba, final4Max.bounds, w, h, 1234, fontSizePx, centerX, "4digit stagger=0.5");

  return { globalMidDiff, colDiffs0, colDiffs25 };
}

function testValidationErrors() {
  const ctx = createCanvas(200, 120).getContext("2d");
  let checks = 0;

  for (const badDir of ["top_to_bottom", "invalid", 42]) {
    assert.throws(
      () => renderHighlightSweepText(ctx, { text: "*Hi*", x: 10, y: 10, progress: 0.5, direction: badDir }),
      /invalid direction/,
    );
    checks++;
    assert.throws(
      () => measureHighlightSweepBounds(ctx, { text: "*Hi*", x: 10, y: 10, direction: badDir }),
      /invalid direction/,
    );
    checks++;
  }

  for (const badHeight of [0.5, 0.79, 2.01, 2.5, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
    assert.throws(
      () => renderOdometerCounter(ctx, { from: 0, to: 100, x: 10, y: 10, progress: 0.5, digitHeightFactor: badHeight }),
      /digitHeightFactor/,
    );
    checks++;
    assert.throws(
      () => measureOdometerBounds(ctx, { from: 0, to: 100, x: 10, y: 10, digitHeightFactor: badHeight }),
      /digitHeightFactor/,
    );
    checks++;
  }

  for (const badStagger of [-0.1, -0.001, 0.51, 0.8, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.throws(
      () => renderOdometerCounter(ctx, { from: 0, to: 100, x: 10, y: 10, progress: 0.5, staggerPerDigit: badStagger }),
      /staggerPerDigit/,
    );
    checks++;
    assert.throws(
      () => measureOdometerBounds(ctx, { from: 0, to: 100, x: 10, y: 10, staggerPerDigit: badStagger }),
      /staggerPerDigit/,
    );
    checks++;
  }

  return { validationChecksPassed: checks };
}

function main() {
  const sweepDirection = testHighlightSweepDirection();
  const digitHeightFactor = testOdometerDigitHeightFactor();
  const staggerPerDigit = testOdometerStaggerPerDigit();
  const validation = testValidationErrors();

  console.log(
    JSON.stringify(
      {
        ok: true,
        sweepDirection,
        digitHeightFactor,
        staggerPerDigit,
        validation,
      },
      null,
      2,
    ),
  );
}

main();
