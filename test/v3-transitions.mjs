#!/usr/bin/env node
/**
 * Verification suite for T2: Procedural Micro-SFX & Brand-Agnostic Custom Transitions.
 */

import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import {
  isSfxPresetId,
  listSfxPresets,
  resolveSfxPresetPath,
  SFX_PRESET_IDS,
} from "../dist/sfx-presets.js";
import {
  CUSTOM_TRANSITION_TYPES,
  isCustomTransitionType,
  renderCustomTransitionFrame,
} from "../dist/transitions.js";

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, "..");
const SFX_DIR = path.join(ROOT_DIR, "assets", "sfx");

const EXPECTED_SFX_DURATION_BOUNDS_SEC = {
  tap_soft: [0.05, 0.12],
  lock_click: [0.1, 0.2],
  whoosh_short: [0.2, 0.35],
  pop_elevate: [0.08, 0.18],
  shutter_close: [0.14, 0.24],
  brand_chime: [0.45, 0.68],
};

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

function makePatternRgb24(width, height, variant) {
  const buf = new Uint8Array(width * height * 3);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const o = (y * width + x) * 3;
      const checker = ((x >> 4) + (y >> 4)) & 1;
      if (variant === "from") {
        buf[o] = checker ? 235 : 175;
        buf[o + 1] = Math.round((x / width) * 60);
        buf[o + 2] = 20;
      } else {
        buf[o] = 20;
        buf[o + 1] = Math.round((y / height) * 80) + 120;
        buf[o + 2] = checker ? 245 : 185;
      }
    }
  }
  return buf;
}

function getPixel(buf, width, x, y) {
  const o = (y * width + x) * 3;
  return [buf[o], buf[o + 1], buf[o + 2]];
}

function buffersEqual(a, b) {
  if (a.byteLength !== b.byteLength) return false;
  for (let i = 0; i < a.byteLength; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function colorDist(a, b) {
  return Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + Math.abs(a[2] - b[2]);
}

function countFrameRegions(frame, fromRgb, toRgb) {
  const pxCount = frame.byteLength / 3;
  let exactFrom = 0;
  let exactTo = 0;
  let blended = 0;
  for (let i = 0; i < pxCount; i++) {
    const o = i * 3;
    const r = frame[o];
    const g = frame[o + 1];
    const b = frame[o + 2];
    if (r === fromRgb[0] && g === fromRgb[1] && b === fromRgb[2]) {
      exactFrom++;
    } else if (r === toRgb[0] && g === toRgb[1] && b === toRgb[2]) {
      exactTo++;
    } else {
      blended++;
    }
  }
  return { exactFrom, exactTo, blended, pxCount };
}

function readWavPcmSamples(wavBuffer) {
  assert.equal(wavBuffer.toString("ascii", 0, 4), "RIFF", "WAV must start with RIFF");
  assert.equal(wavBuffer.toString("ascii", 8, 12), "WAVE", "WAV must have WAVE header");
  let offset = 12;
  let dataOffset = -1;
  let dataSize = 0;
  while (offset + 8 <= wavBuffer.byteLength) {
    const chunkId = wavBuffer.toString("ascii", offset, offset + 4);
    const chunkSize = wavBuffer.readUInt32LE(offset + 4);
    if (chunkId === "data") {
      dataOffset = offset + 8;
      dataSize = chunkSize;
      break;
    }
    offset += 8 + chunkSize + (chunkSize % 2);
  }
  assert.ok(dataOffset >= 44, "WAV must contain a valid data chunk");
  assert.ok(dataSize > 0 && dataSize % 2 === 0, "WAV data chunk must contain non-zero 16-bit samples");
  const sampleCount = dataSize / 2;
  const samples = new Int16Array(sampleCount);
  for (let i = 0; i < sampleCount; i++) {
    samples[i] = wavBuffer.readInt16LE(dataOffset + i * 2);
  }
  return samples;
}

async function testSfxAssetsAndPresets() {
  assert.deepEqual(
    [...SFX_PRESET_IDS],
    ["tap_soft", "lock_click", "whoosh_short", "pop_elevate", "shutter_close", "brand_chime"],
  );

  // Type guard checks
  for (const id of SFX_PRESET_IDS) {
    assert.equal(isSfxPresetId(id), true);
  }
  for (const invalid of ["", "tap_hard", "custom_chime", null, undefined, 42, {}, "__proto__"]) {
    assert.equal(isSfxPresetId(invalid), false);
  }

  // listSfxPresets checks
  const presets = listSfxPresets();
  assert.equal(presets.length, 6);
  for (const preset of presets) {
    assert.equal(isSfxPresetId(preset.id), true);
    assert.equal(preset.path, resolveSfxPresetPath(preset.id));
    assert.ok(preset.description.length > 5);
  }

  // Invalid resolve throws cleanly
  assert.throws(() => resolveSfxPresetPath("nonexistent_sfx"), /Invalid SFX preset/);

  // Directory total size strictly < 200 KB
  const entries = await readdir(SFX_DIR);
  const wavFiles = entries.filter((name) => name.endsWith(".wav")).sort();
  assert.equal(wavFiles.length, 6, `Expected 6 wav files in assets/sfx, found ${wavFiles.length}`);

  let totalBytes = 0;
  for (const entry of entries) {
    const st = await stat(path.join(SFX_DIR, entry));
    if (st.isFile()) totalBytes += st.size;
  }
  assert.ok(
    totalBytes > 0 && totalBytes < 200 * 1024,
    `Total assets/sfx size must be strictly < 204800 bytes, got ${totalBytes}`,
  );

  // Verify every preset with ffprobe + raw PCM sample audit
  for (const id of SFX_PRESET_IDS) {
    const filePath = resolveSfxPresetPath(id);
    const { stdout } = await execFileAsync(
      "ffprobe",
      ["-v", "error", "-print_format", "json", "-show_streams", "-show_format", filePath],
      { maxBuffer: 4 * 1024 * 1024 },
    );
    const meta = JSON.parse(stdout);
    const audioStream = (meta.streams ?? []).find((s) => s.codec_type === "audio");
    assert.ok(audioStream, `ffprobe found no audio stream in ${id}.wav`);
    assert.equal(audioStream.codec_name, "pcm_s16le", `${id}.wav codec must be pcm_s16le`);
    assert.equal(Number(audioStream.sample_rate), 48000, `${id}.wav must be 48000 Hz`);
    assert.equal(Number(audioStream.channels), 1, `${id}.wav must be mono`);

    const durSec = Number(audioStream.duration ?? meta.format?.duration);
    const [minDur, maxDur] = EXPECTED_SFX_DURATION_BOUNDS_SEC[id];
    assert.ok(
      Number.isFinite(durSec) && durSec >= minDur && durSec <= maxDur,
      `${id}.wav duration ${durSec}s outside [${minDur}, ${maxDur}]s`,
    );

    const rawBytes = await readFile(filePath);
    const samples = readWavPcmSamples(rawBytes);
    let maxAbs = 0;
    for (let i = 0; i < samples.length; i++) {
      const a = Math.abs(samples[i]);
      if (a > maxAbs) maxAbs = a;
    }
    assert.ok(maxAbs <= 32767, `${id}.wav clipped: maxAbs=${maxAbs}`);
    assert.ok(maxAbs >= 8000, `${id}.wav is unexpectedly quiet: maxAbs=${maxAbs}`);
    assert.equal(samples[0], 0, `${id}.wav should fade in cleanly from 0`);
    assert.equal(samples[samples.length - 1], 0, `${id}.wav should fade out cleanly to 0`);
  }

  console.log(
    `[PASS] SFX assets & presets: 6/6 WAVs verified via ffprobe + PCM audit (${totalBytes} bytes = ${(totalBytes / 1024).toFixed(2)} KB < 200 KB)`,
  );
}

function assertBoundaryFidelity(fromRgb24, toRgb24, width, height, config) {
  const f0 = renderCustomTransitionFrame({ fromRgb24, toRgb24, width, height, progress: 0, config });
  assert.ok(buffersEqual(f0, fromRgb24), `${config.type}: t=0 must equal fromRgb24`);
  assert.notEqual(f0, fromRgb24, `${config.type}: t=0 must return a copy, not alias input`);

  const fNeg = renderCustomTransitionFrame({ fromRgb24, toRgb24, width, height, progress: -0.25, config });
  assert.ok(buffersEqual(fNeg, fromRgb24), `${config.type}: t<0 must equal fromRgb24`);

  const f1 = renderCustomTransitionFrame({ fromRgb24, toRgb24, width, height, progress: 1, config });
  assert.ok(buffersEqual(f1, toRgb24), `${config.type}: t=1 must equal toRgb24`);
  assert.notEqual(f1, toRgb24, `${config.type}: t=1 must return a copy, not alias input`);

  const fOver = renderCustomTransitionFrame({ fromRgb24, toRgb24, width, height, progress: 1.5, config });
  assert.ok(buffersEqual(fOver, toRgb24), `${config.type}: t>1 must equal toRgb24`);
}

function testTransitions() {
  assert.deepEqual(
    [...CUSTOM_TRANSITION_TYPES],
    ["shape_portal", "circle_iris_out", "circle_iris_in", "whip_zoom", "whip_pan"],
  );
  for (const type of CUSTOM_TRANSITION_TYPES) {
    assert.equal(isCustomTransitionType(type), true);
  }
  for (const invalid of ["", "fade", "custom_portal", null, undefined, 123]) {
    assert.equal(isCustomTransitionType(invalid), false);
  }

  const width = 160;
  const height = 96;
  const fromColor = [230, 30, 30];
  const toColor = [25, 115, 240];
  const fromSolid = makeSolidRgb24(width, height, fromColor);
  const toSolid = makeSolidRgb24(width, height, toColor);
  const fromPattern = makePatternRgb24(width, height, "from");
  const toPattern = makePatternRgb24(width, height, "to");

  // 1. shape_portal with all 4 built-in shapes
  for (const shape of ["shield", "circle", "squircle", "pill"]) {
    const config = { type: "shape_portal", shape };
    assertBoundaryFidelity(fromSolid, toSolid, width, height, config);

    const mid = renderCustomTransitionFrame({
      fromRgb24: fromSolid,
      toRgb24: toSolid,
      width,
      height,
      progress: 0.5,
      config,
    });
    const stats = countFrameRegions(mid, fromColor, toColor);
    assert.ok(stats.exactTo > 150, `shape_portal(${shape}) midpoint must reveal toRgb24 inside shape`);
    assert.ok(stats.exactFrom > 150, `shape_portal(${shape}) midpoint must retain fromRgb24 outside shape`);
    assert.ok(
      stats.blended > 20,
      `shape_portal(${shape}) midpoint must have smooth anti-aliased edge pixels (got ${stats.blended})`,
    );
    // Center pixel should be fully inside the portal
    assert.deepEqual(getPixel(mid, width, width >> 1, height >> 1), toColor);
    // Corner pixel should still be fromColor at t=0.5
    assert.deepEqual(getPixel(mid, width, 0, 0), fromColor);

    // Near end (t=0.98) should fully uncover the frame
    const nearEnd = renderCustomTransitionFrame({
      fromRgb24: fromSolid,
      toRgb24: toSolid,
      width,
      height,
      progress: 0.98,
      config,
    });
    const endStats = countFrameRegions(nearEnd, fromColor, toColor);
    assert.ok(
      endStats.exactTo > stats.pxCount * 0.99,
      `shape_portal(${shape}) at t=0.98 should cover frame cleanly`,
    );
  }

  // 2. shape_portal with custom normalized SVG path (exercising M/L/H/V/C/Q/Z + relative commands)
  //    plus parameterized colorRgb/accentRgb and iconStyle="sparkle_check"
  const customDiamondCurvedPath =
    "M 0.5 0.04 Q 0.78 0.22 0.96 0.5 C 0.82 0.72 0.68 0.86 0.5 0.96 l -0.46 -0.46 h 0.02 v -0.02 Q 0.22 0.22 0.5 0.04 Z";
  const badgeColor = [24, 178, 124];
  const accentColor = [255, 224, 102];
  const svgBadgeConfig = {
    type: "shape_portal",
    svgPath: customDiamondCurvedPath,
    colorRgb: badgeColor,
    accentRgb: accentColor,
    iconStyle: "sparkle_check",
  };
  assertBoundaryFidelity(fromSolid, toSolid, width, height, svgBadgeConfig);

  // Early stage (~14%): solid colored badge + white checkmark/sparkle visible over fromRgb24
  const early = renderCustomTransitionFrame({
    fromRgb24: fromSolid,
    toRgb24: toSolid,
    width,
    height,
    progress: 0.14,
    config: svgBadgeConfig,
  });
  let badgePixels = 0;
  let brightIconPixels = 0;
  for (let i = 0; i < width * height; i++) {
    const px = [early[i * 3], early[i * 3 + 1], early[i * 3 + 2]];
    if (colorDist(px, badgeColor) < 25) badgePixels++;
    if (px[0] > 235 && px[1] > 215 && px[2] > 95) brightIconPixels++;
  }
  assert.ok(badgePixels > 120, `shape_portal badge phase should render colored shape (got ${badgePixels})`);
  assert.ok(
    brightIconPixels > 12,
    `shape_portal(sparkle_check) early phase should render white checkmark/sparkle (got ${brightIconPixels})`,
  );

  // Midpoint (t=0.5): inner portal opens revealing toColor, rim shows badgeColor, corners show fromColor
  const svgMid = renderCustomTransitionFrame({
    fromRgb24: fromSolid,
    toRgb24: toSolid,
    width,
    height,
    progress: 0.5,
    config: svgBadgeConfig,
  });
  assert.deepEqual(getPixel(svgMid, width, width >> 1, height >> 1), toColor);
  assert.deepEqual(getPixel(svgMid, width, 0, 0), fromColor);
  const svgMidStats = countFrameRegions(svgMid, fromColor, toColor);
  assert.ok(svgMidStats.exactTo > 80, "custom svgPath portal midpoint must reveal toColor inside");
  assert.ok(svgMidStats.blended > 40, "custom svgPath portal midpoint must have colored rim + anti-aliased edge");

  // Also test iconStyle: "check" on shield
  const checkShieldMid = renderCustomTransitionFrame({
    fromRgb24: fromSolid,
    toRgb24: toSolid,
    width,
    height,
    progress: 0.14,
    config: { type: "shape_portal", shape: "shield", colorRgb: [52, 92, 210], iconStyle: "check" },
  });
  let whiteCheckPx = 0;
  for (let i = 0; i < width * height; i++) {
    if (checkShieldMid[i * 3] > 240 && checkShieldMid[i * 3 + 1] > 240 && checkShieldMid[i * 3 + 2] > 240) {
      whiteCheckPx++;
    }
  }
  assert.ok(whiteCheckPx > 8, `shape_portal(check) early phase should render white checkmark (got ${whiteCheckPx})`);

  // 3. circle_iris_out (default + off-center + flash ring colorRgb)
  const irisOutCfg = { type: "circle_iris_out", centerX: 0.5, centerY: 0.5 };
  assertBoundaryFidelity(fromSolid, toSolid, width, height, irisOutCfg);
  const irisOutMid = renderCustomTransitionFrame({
    fromRgb24: fromSolid,
    toRgb24: toSolid,
    width,
    height,
    progress: 0.5,
    config: irisOutCfg,
  });
  const irisOutStats = countFrameRegions(irisOutMid, fromColor, toColor);
  assert.deepEqual(getPixel(irisOutMid, width, width >> 1, height >> 1), toColor);
  assert.deepEqual(getPixel(irisOutMid, width, 0, 0), fromColor);
  assert.ok(irisOutStats.blended > 40, `circle_iris_out must have smooth anti-aliased ring (${irisOutStats.blended})`);

  const irisOutFlash = renderCustomTransitionFrame({
    fromRgb24: fromSolid,
    toRgb24: toSolid,
    width,
    height,
    progress: 0.5,
    config: { type: "circle_iris_out", centerX: 0.25, centerY: 0.75, colorRgb: [255, 240, 80] },
  });
  assert.deepEqual(getPixel(irisOutFlash, width, Math.round(width * 0.25), Math.round(height * 0.75)), toColor);
  assert.ok(!buffersEqual(irisOutFlash, irisOutMid), "off-center flash ring iris should differ from centered plain iris");

  // 4. circle_iris_in
  const irisInCfg = { type: "circle_iris_in", centerX: 0.5, centerY: 0.5 };
  assertBoundaryFidelity(fromSolid, toSolid, width, height, irisInCfg);
  const irisInMid = renderCustomTransitionFrame({
    fromRgb24: fromSolid,
    toRgb24: toSolid,
    width,
    height,
    progress: 0.5,
    config: irisInCfg,
  });
  const irisInStats = countFrameRegions(irisInMid, fromColor, toColor);
  // In circle_iris_in, center is still fromColor while outer corners have closed to toColor
  assert.deepEqual(getPixel(irisInMid, width, width >> 1, height >> 1), fromColor);
  assert.deepEqual(getPixel(irisInMid, width, 0, 0), toColor);
  assert.ok(irisInStats.blended > 40, `circle_iris_in must have smooth anti-aliased ring (${irisInStats.blended})`);

  // 5. whip_zoom (solid midpoint blend + patterned radial blur verification)
  const whipZoomCfg = { type: "whip_zoom", centerX: 0.5, centerY: 0.5 };
  assertBoundaryFidelity(fromPattern, toPattern, width, height, whipZoomCfg);
  const whipZoomSolidMid = renderCustomTransitionFrame({
    fromRgb24: fromSolid,
    toRgb24: toSolid,
    width,
    height,
    progress: 0.5,
    config: whipZoomCfg,
  });
  const wzPx = getPixel(whipZoomSolidMid, width, width >> 1, height >> 1);
  // At t=0.5, swapWeight = 0.5 -> average of fromColor and toColor
  assert.ok(Math.abs(wzPx[0] - Math.round((fromColor[0] + toColor[0]) / 2)) <= 2);
  assert.ok(Math.abs(wzPx[2] - Math.round((fromColor[2] + toColor[2]) / 2)) <= 2);

  const whipZoomPatMid = renderCustomTransitionFrame({
    fromRgb24: fromPattern,
    toRgb24: toPattern,
    width,
    height,
    progress: 0.5,
    config: whipZoomCfg,
  });
  assert.ok(!buffersEqual(whipZoomPatMid, fromPattern));
  assert.ok(!buffersEqual(whipZoomPatMid, toPattern));

  // Verify portrait aspect ratio (96x160) & compact SVG path without spaces
  const pw = 96;
  const ph = 160;
  const pFrom = makeSolidRgb24(pw, ph, fromColor);
  const pTo = makeSolidRgb24(pw, ph, toColor);
  const compactStar =
    "M.5.04L.62.36L.96.36L.68.56L.79.92L.5.70L.21.92L.32.56L.04.36L.38.36Z";
  const portraitStarMid = renderCustomTransitionFrame({
    fromRgb24: pFrom,
    toRgb24: pTo,
    width: pw,
    height: ph,
    progress: 0.5,
    config: { type: "shape_portal", svgPath: compactStar },
  });
  assert.deepEqual(getPixel(portraitStarMid, pw, pw >> 1, ph >> 1), toColor);
  assert.deepEqual(getPixel(portraitStarMid, pw, 0, 0), fromColor);
  const portraitStarEnd = renderCustomTransitionFrame({
    fromRgb24: pFrom,
    toRgb24: pTo,
    width: pw,
    height: ph,
    progress: 0.99,
    config: { type: "shape_portal", svgPath: compactStar },
  });
  const portraitEndStats = countFrameRegions(portraitStarEnd, fromColor, toColor);
  assert.ok(portraitEndStats.exactTo > pw * ph * 0.98, "portrait custom svgPath should cover cleanly near t=1");

  // 6. whip_pan across all 4 directions
  for (const direction of ["left", "right", "up", "down"]) {
    const cfg = { type: "whip_pan", direction };
    assertBoundaryFidelity(fromSolid, toSolid, width, height, cfg);
    const panMid = renderCustomTransitionFrame({
      fromRgb24: fromSolid,
      toRgb24: toSolid,
      width,
      height,
      progress: 0.5,
      config: cfg,
    });
    const panStats = countFrameRegions(panMid, fromColor, toColor);
    assert.ok(panStats.exactFrom > 100, `whip_pan(${direction}) midpoint should show fromRgb24`);
    assert.ok(panStats.exactTo > 100, `whip_pan(${direction}) midpoint should show toRgb24`);
    assert.ok(
      panStats.blended > 200,
      `whip_pan(${direction}) midpoint should have smooth motion-blurred seam (got ${panStats.blended})`,
    );

    if (direction === "left") {
      assert.deepEqual(getPixel(panMid, width, 2, height >> 1), fromColor);
      assert.deepEqual(getPixel(panMid, width, width - 3, height >> 1), toColor);
    } else if (direction === "right") {
      assert.deepEqual(getPixel(panMid, width, 2, height >> 1), toColor);
      assert.deepEqual(getPixel(panMid, width, width - 3, height >> 1), fromColor);
    } else if (direction === "up") {
      assert.deepEqual(getPixel(panMid, width, width >> 1, 2), fromColor);
      assert.deepEqual(getPixel(panMid, width, width >> 1, height - 3), toColor);
    } else {
      assert.deepEqual(getPixel(panMid, width, width >> 1, 2), toColor);
      assert.deepEqual(getPixel(panMid, width, width >> 1, height - 3), fromColor);
    }
  }

  // 7. Validation & error handling checks
  assert.throws(
    () =>
      renderCustomTransitionFrame({
        fromRgb24: new Uint8Array(10),
        toRgb24: toSolid,
        width,
        height,
        progress: 0.5,
        config: { type: "circle_iris_out" },
      }),
    /fromRgb24 length mismatch/,
  );
  assert.throws(
    () =>
      renderCustomTransitionFrame({
        fromRgb24: fromSolid,
        toRgb24: new Uint8Array(10),
        width,
        height,
        progress: 0.5,
        config: { type: "circle_iris_out" },
      }),
    /toRgb24 length mismatch/,
  );
  assert.throws(
    () =>
      renderCustomTransitionFrame({
        fromRgb24: fromSolid,
        toRgb24: toSolid,
        width: 0,
        height,
        progress: 0.5,
        config: { type: "circle_iris_out" },
      }),
    /Invalid transition dimensions/,
  );
  assert.throws(
    () =>
      renderCustomTransitionFrame({
        fromRgb24: fromSolid,
        toRgb24: toSolid,
        width,
        height,
        progress: Number.NaN,
        config: { type: "circle_iris_out" },
      }),
    /Invalid transition progress/,
  );
  assert.throws(
    () =>
      renderCustomTransitionFrame({
        fromRgb24: fromSolid,
        toRgb24: toSolid,
        width,
        height,
        progress: 0.5,
        config: { type: "unknown_transition" },
      }),
    /Invalid custom transition type/,
  );
  assert.throws(
    () =>
      renderCustomTransitionFrame({
        fromRgb24: fromSolid,
        toRgb24: toSolid,
        width,
        height,
        progress: 0.5,
        config: { type: "shape_portal", svgPath: "X 0.5 0.5" },
      }),
    /Invalid token|Unsupported/,
  );
  assert.throws(
    () =>
      renderCustomTransitionFrame({
        fromRgb24: fromSolid,
        toRgb24: toSolid,
        width,
        height,
        progress: 0.5,
        config: { type: "shape_portal", svgPath: "   " },
      }),
    /empty/,
  );
  assert.throws(
    () =>
      renderCustomTransitionFrame({
        fromRgb24: fromSolid,
        toRgb24: toSolid,
        width,
        height,
        progress: 0.5,
        config: { type: "shape_portal", svgPath: "M 0 0 L 1 0 Z 0.5 0.5" },
      }),
    /unexpected numeric argument after "Z"/,
  );
  assert.throws(
    () =>
      renderCustomTransitionFrame({
        fromRgb24: fromSolid,
        toRgb24: toSolid,
        width,
        height,
        progress: 0.5,
        config: { type: "shape_portal", svgPath: "M 0 0 L 1 0 z 0.5 0.5" },
      }),
    /unexpected numeric argument after "z"/,
  );

  console.log(
    "[PASS] Custom transitions: all 5 types + 4 portal shapes + custom SVG path + badge/icon + error validation verified",
  );
}

async function main() {
  await testSfxAssetsAndPresets();
  testTransitions();
  console.log("ALL T2 CHECKS PASSED");
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
