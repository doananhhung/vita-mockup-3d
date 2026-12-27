#!/usr/bin/env node
/**
 * Verification suite for v4 core schema, overlay, Step 3, critique, and voice-fallback contracts:
 * (a) Per-shot edgeScrims override (including explicit []) rendered via renderPreview + diffScenes step3_only.
 * (b) localStartSec / localEndSec resolution + Zod validation rejections.
 * (c) transitionTimingMode: "preserve_total" preserves exact sum(durationSec) & matches buildTimelineSummary.
 * (d) highlightSweep.direction: "right_to_left" & odometer digitHeightFactor / staggerPerDigit end-to-end pixels.
 * (e) All 4 new critiqueScene issue codes + clean counterparts + report.timelineSummary.
 * (f) alignVoiceWithAudioFallback with plain-text transcript + real multi-phrase WAV via FFmpeg.
 */

import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

import { critiqueScene } from "../dist/critique.js";
import { renderPreview } from "../dist/renderer.js";
import { buildTimelineSummary, normalizeScene, validateSceneAny } from "../dist/schema.js";
import { hasStep3Work } from "../dist/step3.js";
import { alignVoiceWithAudioFallback, diffScenes } from "../dist/visual.js";

const execFileAsync = promisify(execFile);
const require = createRequire(import.meta.url);
const { createCanvas, loadImage } = require("@napi-rs/canvas");

function resolveWorkDir() {
  const envCache = process.env.VITA_CACHE_DIR?.trim();
  if (envCache) {
    return path.resolve(envCache, "..", "v4-core-contract-work");
  }
  return path.join(os.tmpdir(), `vita-v4-core-contract-${process.pid}-${Date.now()}`);
}

async function readPngPixels(pngPath) {
  const img = await loadImage(pngPath);
  const canvas = createCanvas(img.width, img.height);
  const ctx = canvas.getContext("2d");
  ctx.drawImage(img, 0, 0, img.width, img.height);
  const data = ctx.getImageData(0, 0, img.width, img.height).data;
  return { width: img.width, height: img.height, data };
}

function sampleMeanRgb(img, x0, y0, x1, y1) {
  let r = 0;
  let g = 0;
  let b = 0;
  let n = 0;
  for (let y = Math.max(0, y0); y < Math.min(img.height, y1); y++) {
    for (let x = Math.max(0, x0); x < Math.min(img.width, x1); x++) {
      const off = (y * img.width + x) * 4;
      r += img.data[off];
      g += img.data[off + 1];
      b += img.data[off + 2];
      n += 1;
    }
  }
  assert.ok(n > 0, "sampleMeanRgb region must contain at least one pixel");
  return [r / n, g / n, b / n];
}

function rgbLuma(rgb) {
  return 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
}

function countDifferentPixels(a, b, threshold = 18) {
  assert.equal(a.width, b.width);
  assert.equal(a.height, b.height);
  let count = 0;
  for (let i = 0; i < a.data.length; i += 4) {
    const dr = Math.abs(a.data[i] - b.data[i]);
    const dg = Math.abs(a.data[i + 1] - b.data[i + 1]);
    const db = Math.abs(a.data[i + 2] - b.data[i + 2]);
    if (dr + dg + db > threshold) count += 1;
  }
  return count;
}

function countHighColorBandPixels(img, x0, y0, x1, y1, predicate) {
  let count = 0;
  for (let y = Math.max(0, y0); y < Math.min(img.height, y1); y++) {
    for (let x = Math.max(0, x0); x < Math.min(img.width, x1); x++) {
      const off = (y * img.width + x) * 4;
      if (predicate(img.data[off], img.data[off + 1], img.data[off + 2], img.data[off + 3])) {
        count += 1;
      }
    }
  }
  return count;
}

async function generateSolidMp4(outPath, width, height, durationSec, hexColor = "0xeeeeee") {
  await execFileAsync(
    "ffmpeg",
    [
      "-y", "-v", "error",
      "-f", "lavfi", "-i", `color=c=${hexColor}:s=${width}x${height}:r=15:d=${durationSec.toFixed(2)}`,
      "-c:v", "libx264", "-preset", "ultrafast", "-crf", "18",
      "-pix_fmt", "yuv420p", "-movflags", "+faststart",
      outPath,
    ],
    { maxBuffer: 4 * 1024 * 1024 },
  );
}

async function generateToneWav(outPath, durationSec, freqHz = 440) {
  await execFileAsync(
    "ffmpeg",
    [
      "-y", "-v", "error",
      "-f", "lavfi", "-i", `sine=frequency=${freqHz}:sample_rate=48000:duration=${durationSec.toFixed(2)}`,
      "-af", "volume=-6dB",
      "-c:a", "pcm_s16le",
      outPath,
    ],
    { maxBuffer: 4 * 1024 * 1024 },
  );
}

async function generateMultiPhraseWav(outPath) {
  // 3 clear phrases: [0.00..0.60], [1.10..1.80], [2.30..2.90] separated by 0.50s silences
  const filter = [
    "sine=frequency=440:sample_rate=48000:duration=0.60,volume=-6dB[p1]",
    "anullsrc=r=48000:cl=mono:d=0.50[g1]",
    "sine=frequency=520:sample_rate=48000:duration=0.70,volume=-6dB[p2]",
    "anullsrc=r=48000:cl=mono:d=0.50[g2]",
    "sine=frequency=480:sample_rate=48000:duration=0.60,volume=-6dB[p3]",
    "[p1][g1][p2][g2][p3]concat=n=5:v=0:a=1[out]",
  ].join(";");
  await execFileAsync(
    "ffmpeg",
    ["-y", "-v", "error", "-filter_complex", filter, "-map", "[out]", "-c:a", "pcm_s16le", outPath],
    { maxBuffer: 4 * 1024 * 1024 },
  );
}

async function writeLogoPng(outPath, transparent) {
  const size = 128;
  const canvas = createCanvas(size, size);
  const ctx = canvas.getContext("2d");
  if (!transparent) {
    ctx.fillStyle = "#FFFFFF";
    ctx.fillRect(0, 0, size, size);
  }
  ctx.fillStyle = "#E11D48";
  ctx.fillRect(32, 32, 64, 64);
  await writeFile(outPath, canvas.toBuffer("image/png"));
}

async function testPerShotEdgeScrims(workDir) {
  const scene = {
    schemaVersion: "2.0",
    resolution: { width: 360, height: 640 },
    fps: 10,
    background: { type: "solid", rgb: [248, 248, 248] },
    edgeScrims: [{ position: "top", colorRgb: [0, 0, 0], opacity: 0.78, heightRatio: 0.5 }],
    shots: [
      { id: "s1", kind: "graphic", durationSec: 1.0 },
      { id: "s2", kind: "graphic", durationSec: 1.0, edgeScrims: [] },
    ],
    overlays: [
      { id: "h1", kind: "headline", shotId: "s1", slot: "top_safe", text: "Top Scrim On", colorRgb: [255, 255, 255], enterAnimation: "none", exitAnimation: "none" },
      { id: "h2", kind: "headline", shotId: "s2", slot: "top_safe", text: "Top Scrim Off", colorRgb: [20, 20, 20], enterAnimation: "none", exitAnimation: "none" },
    ],
  };

  const timeline = normalizeScene(scene);
  assert.equal(timeline.shots[0].edgeScrims.length, 1);
  assert.equal(timeline.shots[1].edgeScrims.length, 0);

  // hasStep3Work detects shot-only edgeScrims with zero scene-level scrims or overlays
  const shotScrimOnlyTimeline = normalizeScene({
    schemaVersion: "2.0",
    resolution: { width: 360, height: 640 },
    fps: 10,
    shots: [{ id: "s1", kind: "graphic", durationSec: 1.0, edgeScrims: [{ position: "top", opacity: 0.5, heightRatio: 0.3 }] }],
  });
  assert.equal(hasStep3Work(shotScrimOnlyTimeline), true);

  // diffScenes classifies shot.edgeScrims changes as step3_only
  const modified = structuredClone(scene);
  modified.shots[1].edgeScrims = [{ position: "bottom", colorRgb: [0, 0, 0], opacity: 0.5, heightRatio: 0.3 }];
  const diff = diffScenes(scene, modified);
  assert.equal(diff.minInvalidation, "step3_only");
  assert.ok(diff.shots.some((s) => s.shotId === "s2" && s.invalidation === "step3_only" && s.changedFields.includes("edgeScrims")));

  const p1 = path.join(workDir, "scrim-s1.png");
  const p2 = path.join(workDir, "scrim-s2.png");
  await renderPreview({ scene, outputPath: p1, frameIndex: 5, transparent: false });
  await renderPreview({ scene, outputPath: p2, frameIndex: 15, transparent: false });

  const img1 = await readPngPixels(p1);
  const img2 = await readPngPixels(p2);
  // Sample top-left corner away from headline text glyphs
  const top1 = sampleMeanRgb(img1, 4, 4, 40, 28);
  const top2 = sampleMeanRgb(img2, 4, 4, 40, 28);
  const luma1 = rgbLuma(top1);
  const luma2 = rgbLuma(top2);
  assert.ok(luma1 < 100, `Expected shot 1 top corner darkened by scrim, got luma=${luma1.toFixed(1)}`);
  assert.ok(luma2 > 220, `Expected shot 2 top corner un-scrimmed bright bg, got luma=${luma2.toFixed(1)}`);
  assert.ok(luma2 - luma1 > 120, `Expected large luminance delta between s1 and s2, got ${(luma2 - luma1).toFixed(1)}`);
  console.log(`PASS (a) per-shot edgeScrims: s1 top luma=${luma1.toFixed(1)}, s2 top luma=${luma2.toFixed(1)}, diff=${diff.minInvalidation}`);
}

function testLocalStartEndSec() {
  const baseScene = {
    schemaVersion: "2.0",
    resolution: { width: 360, height: 640 },
    fps: 20,
    shots: [
      { id: "shot-1", kind: "graphic", durationSec: 2.0 },
      { id: "shot-2", kind: "graphic", durationSec: 2.0 },
    ],
    overlays: [
      { id: "ov-local-both", kind: "headline", shotId: "shot-2", localStartSec: 0.25, localEndSec: 1.5, text: "Local Window" },
      { id: "ov-local-start-only", kind: "eyebrow", shotId: "shot-2", localStartSec: 0.3, text: "Start Only" },
      { id: "ov-abs", kind: "subheadline", shotId: "shot-2", startSec: 2.1, endSec: 3.9, text: "Absolute" },
    ],
  };

  const timeline = normalizeScene(baseScene);
  const ovBoth = timeline.overlays.find((o) => o.id === "ov-local-both");
  const ovStartOnly = timeline.overlays.find((o) => o.id === "ov-local-start-only");
  const ovAbs = timeline.overlays.find((o) => o.id === "ov-abs");

  assert.equal(ovBoth.startSec, 2.25);
  assert.equal(ovBoth.endSec, 3.5);
  assert.equal(ovBoth.hasExplicitAbsoluteWindow, false);
  assert.equal(ovStartOnly.startSec, 2.3);
  assert.equal(ovStartOnly.endSec, 4.0);
  assert.equal(ovStartOnly.hasExplicitAbsoluteWindow, false);
  assert.equal(ovAbs.hasExplicitAbsoluteWindow, true);

  const badCases = [
    { name: "localStartSec without shotId", overlay: { id: "b1", kind: "headline", localStartSec: 0.2, text: "Bad" } },
    { name: "localEndSec without shotId", overlay: { id: "b2", kind: "headline", localEndSec: 1.0, text: "Bad" } },
    { name: "mix startSec + localStartSec", overlay: { id: "b3", kind: "headline", shotId: "shot-1", startSec: 0, localStartSec: 0.2, text: "Bad" } },
    { name: "mix endSec + localEndSec", overlay: { id: "b4", kind: "headline", shotId: "shot-1", endSec: 1.5, localEndSec: 1.0, text: "Bad" } },
    { name: "localEndSec <= localStartSec", overlay: { id: "b5", kind: "headline", shotId: "shot-1", localStartSec: 1.0, localEndSec: 0.5, text: "Bad" } },
  ];
  for (const tc of badCases) {
    assert.throws(
      () => validateSceneAny({ ...baseScene, overlays: [tc.overlay] }),
      `Expected validation rejection for ${tc.name}`,
    );
  }
  console.log(`PASS (b) localStartSec/localEndSec: resolved windows + ${badCases.length} validation rejections`);
}

function testPreserveTotalTransitionTiming() {
  const overlapScene = {
    schemaVersion: "2.0",
    resolution: { width: 360, height: 640 },
    fps: 30,
    shots: [
      { id: "a", kind: "graphic", durationSec: 2.0 },
      { id: "b", kind: "graphic", durationSec: 2.0, transitionIn: { type: "crossfade", durationSec: 0.4 } },
      { id: "c", kind: "graphic", durationSec: 1.0, transitionIn: { type: "slide_up", durationSec: 0.3 } },
    ],
  };
  const preserveScene = { ...overlapScene, transitionTimingMode: "preserve_total" };

  const tlOverlap = normalizeScene(overlapScene);
  const tlPreserve = normalizeScene(preserveScene);

  assert.equal(tlOverlap.transitionTimingMode, "overlap");
  assert.equal(tlOverlap.outputTotalFrames, 129); // 150 - 12 - 9
  assert.equal(tlPreserve.transitionTimingMode, "preserve_total");
  assert.equal(tlPreserve.outputTotalFrames, 150);
  assert.equal(tlPreserve.outputDurationSec, 5.0);
  assert.equal(tlPreserve.totalFrames, 171); // padded 72 + 69 + 30
  assert.equal(tlPreserve.shots[0].outputStartFrame, 0);
  assert.equal(tlPreserve.shots[1].outputStartFrame, 60);
  assert.equal(tlPreserve.shots[2].outputStartFrame, 120);
  assert.equal(tlPreserve.shots[0].frameCount, 72);
  assert.equal(tlPreserve.shots[1].frameCount, 69);
  assert.equal(tlPreserve.shots[2].frameCount, 30);

  const summary = buildTimelineSummary(tlPreserve);
  assert.equal(summary.transitionTimingMode, "preserve_total");
  assert.equal(summary.outputDurationSec, tlPreserve.outputDurationSec);
  assert.equal(summary.outputTotalFrames, tlPreserve.outputTotalFrames);
  assert.equal(summary.shots.length, 3);
  assert.deepEqual(summary.shots.map((s) => s.id), ["a", "b", "c"]);
  assert.equal(summary.shots[1].transitionInType, "crossfade");
  assert.equal(summary.shots[1].transitionOverlapSec, 0.4);
  assert.equal(summary.shots[2].transitionInType, "slide_up");
  assert.equal(summary.shots[2].transitionOverlapSec, 0.3);

  const diff = diffScenes(overlapScene, preserveScene);
  assert.equal(diff.minInvalidation, "step1");
  assert.ok(diff.globalChanges.includes("transitionTimingMode"));
  console.log(`PASS (c) preserve_total: outputDurationSec=${tlPreserve.outputDurationSec}, paddedTotalFrames=${tlPreserve.totalFrames}, diff=${diff.minInvalidation}`);
}

async function testHighlightSweepAndOdometerWiring(workDir) {
  const buildSweepScene = (direction) => ({
    schemaVersion: "2.0",
    resolution: { width: 720, height: 1280 },
    fps: 10,
    background: { type: "solid", rgb: [12, 16, 26] },
    shots: [{ id: "s1", kind: "graphic", durationSec: 2.0 }],
    overlays: [
      {
        id: "sweep",
        kind: "headline",
        slot: "center",
        text: "*FASTEST CHECKOUT EXPERIENCE*",
        fontSizePx: 72,
        colorRgb: [255, 255, 255],
        enterAnimation: "highlight_sweep",
        enterDurationSec: 1.0,
        exitAnimation: "none",
        highlightSweep: {
          direction,
          highlightRgb: [0, 230, 120],
          highlightTextRgb: [10, 16, 24],
        },
      },
    ],
  });

  const ltrPath = path.join(workDir, "sweep-ltr.png");
  const rtlPath = path.join(workDir, "sweep-rtl.png");
  await renderPreview({ scene: buildSweepScene("left_to_right"), outputPath: ltrPath, frameIndex: 4, transparent: false });
  await renderPreview({ scene: buildSweepScene("right_to_left"), outputPath: rtlPath, frameIndex: 4, transparent: false });

  const ltrImg = await readPngPixels(ltrPath);
  const rtlImg = await readPngPixels(rtlPath);
  const sweepDiff = countDifferentPixels(ltrImg, rtlImg, 20);
  const isRibbonGreen = (r, g, b) => g > 150 && g > r + 40;
  const ltrLeft = countHighColorBandPixels(ltrImg, 0, 0, ltrImg.width / 2, ltrImg.height, isRibbonGreen);
  const ltrRight = countHighColorBandPixels(ltrImg, ltrImg.width / 2, 0, ltrImg.width, ltrImg.height, isRibbonGreen);
  const rtlLeft = countHighColorBandPixels(rtlImg, 0, 0, rtlImg.width / 2, rtlImg.height, isRibbonGreen);
  const rtlRight = countHighColorBandPixels(rtlImg, rtlImg.width / 2, 0, rtlImg.width, rtlImg.height, isRibbonGreen);
  assert.ok(sweepDiff > 1000, `Expected LTR vs RTL highlightSweep to differ visibly, got ${sweepDiff} px`);
  assert.ok(ltrLeft > ltrRight, `Expected LTR ribbon left-heavy (${ltrLeft} > ${ltrRight})`);
  assert.ok(rtlRight > rtlLeft, `Expected RTL ribbon right-heavy (${rtlRight} > ${rtlLeft})`);

  const buildOdoScene = (odometer) => ({
    schemaVersion: "2.0",
    resolution: { width: 720, height: 1280 },
    fps: 10,
    background: { type: "solid", rgb: [12, 16, 26] },
    shots: [{ id: "s1", kind: "graphic", durationSec: 2.0 }],
    overlays: [
      {
        id: "odo",
        kind: "counter",
        slot: "center",
        fontSizePx: 140,
        colorRgb: [255, 255, 255],
        enterAnimation: "none",
        exitAnimation: "none",
        counter: {
          from: 1000,
          to: 9876,
          decimals: 0,
          countDurationSec: 1.0,
          style: "odometer_roll",
          odometer,
        },
      },
    ],
  });

  const odoBasePath = path.join(workDir, "odo-base.png");
  const odoTallPath = path.join(workDir, "odo-tall.png");
  const odoStaggerPath = path.join(workDir, "odo-stagger.png");
  await renderPreview({ scene: buildOdoScene({ digitHeightFactor: 1.0, staggerPerDigit: 0.0 }), outputPath: odoBasePath, frameIndex: 3, transparent: false });
  await renderPreview({ scene: buildOdoScene({ digitHeightFactor: 1.6, staggerPerDigit: 0.0 }), outputPath: odoTallPath, frameIndex: 3, transparent: false });
  await renderPreview({ scene: buildOdoScene({ digitHeightFactor: 1.0, staggerPerDigit: 0.25 }), outputPath: odoStaggerPath, frameIndex: 3, transparent: false });

  const odoBase = await readPngPixels(odoBasePath);
  const odoTall = await readPngPixels(odoTallPath);
  const odoStagger = await readPngPixels(odoStaggerPath);
  const tallDiff = countDifferentPixels(odoBase, odoTall, 20);
  const staggerDiff = countDifferentPixels(odoBase, odoStagger, 20);
  assert.ok(tallDiff > 500, `Expected digitHeightFactor 1.0 vs 1.6 pixel diff > 500, got ${tallDiff}`);
  assert.ok(staggerDiff > 500, `Expected staggerPerDigit 0.0 vs 0.25 pixel diff > 500, got ${staggerDiff}`);

  console.log(`PASS (d) highlightSweep RTL diff=${sweepDiff}px, odometer heightDiff=${tallDiff}px, staggerDiff=${staggerDiff}px`);
}

async function testCritiqueNewChecks(workDir) {
  const footagePath = path.join(workDir, "bright-footage.mp4");
  const voLongPath = path.join(workDir, "vo-long.wav");
  const voShortPath = path.join(workDir, "vo-short.wav");
  const opaqueLogoPath = path.join(workDir, "opaque-logo.png");
  const transparentLogoPath = path.join(workDir, "transparent-logo.png");

  await Promise.all([
    generateSolidMp4(footagePath, 360, 640, 2.0, "0xf0f0f0"),
    generateToneWav(voLongPath, 3.8, 440),
    generateToneWav(voShortPath, 1.4, 440),
    writeLogoPng(opaqueLogoPath, false),
    writeLogoPng(transparentLogoPath, true),
  ]);

  // 1. OVERLAY_OUTSIDE_SHOT_WINDOW
  const outsideBad = {
    schemaVersion: "2.0",
    resolution: { width: 360, height: 640 },
    fps: 10,
    background: { type: "solid", rgb: [16, 24, 40] },
    shots: [
      { id: "s1", kind: "graphic", durationSec: 2.0 },
      { id: "s2", kind: "graphic", durationSec: 2.0 },
    ],
    overlays: [
      { id: "bad-win", kind: "headline", shotId: "s1", startSec: 2.5, endSec: 3.5, text: "Outside", colorRgb: [255, 255, 255] },
    ],
  };
  const outsideClean = {
    ...outsideBad,
    overlays: [
      { id: "ok-win", kind: "headline", shotId: "s1", localStartSec: 0.2, localEndSec: 1.8, text: "Inside", colorRgb: [255, 255, 255] },
    ],
  };
  const repOutsideBad = await critiqueScene({ scene: outsideBad });
  const repOutsideClean = await critiqueScene({ scene: outsideClean, strict: true });
  assert.ok(repOutsideBad.issues.some((i) => i.code === "OVERLAY_OUTSIDE_SHOT_WINDOW" && i.severity === "error"));
  assert.equal(repOutsideClean.errorCount, 0);
  assert.equal(repOutsideClean.warningCount, 0);
  assert.ok(repOutsideClean.timelineSummary);
  assert.equal(repOutsideClean.timelineSummary.outputDurationSec, 4.0);
  assert.equal(repOutsideClean.timelineSummary.shots.length, 2);

  // 2. FOOTAGE_TEXT_NO_CONTRAST_GUARD
  const footageBad = {
    schemaVersion: "2.0",
    resolution: { width: 360, height: 640 },
    fps: 10,
    shots: [{ id: "f1", kind: "footage", durationSec: 2.0, footage: { path: footagePath, keepAudio: false } }],
    overlays: [{ id: "txt", kind: "headline", shotId: "f1", slot: "top_safe", text: "Hello", colorRgb: [255, 255, 255], textShadow: false }],
  };
  const footageClean = {
    ...footageBad,
    shots: [{
      id: "f1",
      kind: "footage",
      durationSec: 2.0,
      footage: { path: footagePath, keepAudio: false },
      edgeScrims: [{ position: "top", colorRgb: [8, 10, 16], opacity: 0.72, heightRatio: 0.48 }],
    }],
  };
  const repFootageBad = await critiqueScene({ scene: footageBad });
  const repFootageClean = await critiqueScene({ scene: footageClean, strict: true });
  assert.ok(repFootageBad.issues.some((i) => i.code === "FOOTAGE_TEXT_NO_CONTRAST_GUARD" && i.severity === "warning"));
  assert.equal(repFootageClean.errorCount, 0);
  assert.equal(repFootageClean.warningCount, 0);

  // 3. AUDIO_EXCEEDS_VIDEO_DURATION (+ missing VO file skips gracefully)
  const audioBad = {
    schemaVersion: "2.0",
    resolution: { width: 360, height: 640 },
    fps: 10,
    background: { type: "solid", rgb: [16, 24, 40] },
    shots: [{ id: "s1", kind: "graphic", durationSec: 2.0 }],
    audio: { voiceover: { path: voLongPath, startSec: 0 } },
  };
  const audioClean = { ...audioBad, audio: { voiceover: { path: voShortPath, startSec: 0 } } };
  const audioMissing = { ...audioBad, audio: { voiceover: { path: path.join(workDir, "does-not-exist.wav"), startSec: 0 } } };
  const repAudioBad = await critiqueScene({ scene: audioBad });
  const repAudioClean = await critiqueScene({ scene: audioClean, strict: true });
  const repAudioMissing = await critiqueScene({ scene: audioMissing, strict: true });
  assert.ok(repAudioBad.issues.some((i) => i.code === "AUDIO_EXCEEDS_VIDEO_DURATION" && i.severity === "warning"));
  assert.equal(repAudioClean.errorCount, 0);
  assert.equal(repAudioClean.warningCount, 0);
  assert.equal(repAudioMissing.errorCount, 0);
  assert.equal(repAudioMissing.warningCount, 0);

  // 4. OPAQUE_LOGO_ON_COLORED_BG (colored bg + footage bad; transparent + matching white bg clean)
  const logoBase = {
    schemaVersion: "2.0",
    resolution: { width: 360, height: 640 },
    fps: 10,
    background: { type: "solid", rgb: [16, 28, 52] },
    shots: [{ id: "s1", kind: "graphic", durationSec: 2.0 }],
    overlays: [{ id: "logo", kind: "logo", slot: "center", imagePath: opaqueLogoPath }],
  };
  const logoFootageBad = {
    ...logoBase,
    shots: [{ id: "s1", kind: "footage", durationSec: 2.0, footage: { path: footagePath, keepAudio: false } }],
  };
  const logoTransparentClean = {
    ...logoBase,
    overlays: [{ id: "logo", kind: "logo", slot: "center", imagePath: transparentLogoPath }],
  };
  const logoMatchingBgClean = {
    ...logoBase,
    background: { type: "solid", rgb: [255, 255, 255] },
  };
  const repLogoBad = await critiqueScene({ scene: logoBase });
  const repLogoFootageBad = await critiqueScene({ scene: logoFootageBad });
  const repLogoTransClean = await critiqueScene({ scene: logoTransparentClean, strict: true });
  const repLogoMatchClean = await critiqueScene({ scene: logoMatchingBgClean, strict: true });
  assert.ok(repLogoBad.issues.some((i) => i.code === "OPAQUE_LOGO_ON_COLORED_BG" && i.severity === "warning"));
  assert.ok(repLogoFootageBad.issues.some((i) => i.code === "OPAQUE_LOGO_ON_COLORED_BG" && i.severity === "warning"));
  assert.equal(repLogoTransClean.errorCount, 0);
  assert.equal(repLogoTransClean.warningCount, 0);
  assert.equal(repLogoMatchClean.errorCount, 0);
  assert.equal(repLogoMatchClean.warningCount, 0);

  console.log("PASS (e) all 4 new critiqueScene checks + clean counterparts + timelineSummary");
}

async function testAlignVoiceWithAudioFallback(workDir) {
  const wavPath = path.join(workDir, "multi-phrase.wav");
  await generateMultiPhraseWav(wavPath);

  const scene = {
    schemaVersion: "2.0",
    resolution: { width: 360, height: 640 },
    fps: 10,
    shots: [{ id: "s1", kind: "graphic", durationSec: 3.0 }],
    overlays: [
      { id: "o1", kind: "headline", shotId: "s1", localStartSec: 0, localEndSec: 1.0, text: "Xin chào Việt Nam" },
      { id: "o2", kind: "subheadline", shotId: "s1", localStartSec: 1.0, localEndSec: 2.0, text: "Trải nghiệm mượt" },
      { id: "o3", kind: "cta_pill", shotId: "s1", localStartSec: 2.0, localEndSec: 3.0, text: "Tải ngay" },
    ],
  };

  // Fallback path: plain-text transcript with no words[]
  const fallbackRes = await alignVoiceWithAudioFallback({
    transcript: { text: "Xin chào Việt Nam. Trải nghiệm mượt. Tải ngay." },
    audioPath: wavPath,
    scene,
  });
  assert.equal(fallbackRes.alignmentSource, "audio_silencedetect");
  assert.ok(fallbackRes.voiceBeats);
  assert.equal(fallbackRes.voiceBeats.segments.length, 3);
  assert.equal(fallbackRes.report.alignedCount, 3);
  for (const ov of fallbackRes.report.overlays) {
    assert.equal(ov.matched, true);
    assert.ok(Array.isArray(ov.wordTimingsSec) && ov.wordTimingsSec.length === ov.totalWords);
    for (let i = 1; i < ov.wordTimingsSec.length; i++) {
      assert.ok(
        ov.wordTimingsSec[i] >= ov.wordTimingsSec[i - 1],
        `Expected monotonic wordTimingsSec on ${ov.overlayId}: ${ov.wordTimingsSec.join(",")}`,
      );
    }
  }

  // Word-level path still uses transcript_words
  const wordRes = await alignVoiceWithAudioFallback({
    transcript: {
      words: [
        { word: "Xin", startSec: 0.0, endSec: 0.2 },
        { word: "chào", startSec: 0.2, endSec: 0.4 },
      ],
    },
    scene,
  });
  assert.equal(wordRes.alignmentSource, "transcript_words");
  assert.equal(wordRes.voiceBeats, undefined);

  // Missing audioPath with plain-text-only transcript throws clearly
  await assert.rejects(
    () => alignVoiceWithAudioFallback({ transcript: { text: "Xin chào" }, scene }),
    /audioPath/,
  );

  console.log(`PASS (f) alignVoiceWithAudioFallback: source=${fallbackRes.alignmentSource}, segments=${fallbackRes.voiceBeats.segments.length}, aligned=${fallbackRes.report.alignedCount}`);
}

async function main() {
  const workDir = resolveWorkDir();
  await mkdir(workDir, { recursive: true });
  try {
    await testPerShotEdgeScrims(workDir);
    testLocalStartEndSec();
    testPreserveTotalTransitionTiming();
    await testHighlightSweepAndOdometerWiring(workDir);
    await testCritiqueNewChecks(workDir);
    await testAlignVoiceWithAudioFallback(workDir);
    console.log("ALL v4-core-contract checks PASSED");
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
