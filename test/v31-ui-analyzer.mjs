#!/usr/bin/env node
/**
 * Verification suite for standalone, brand-agnostic UI Event & Hotspot Analyzer (`src/ui-analyzer.ts`).
 *
 * Covers:
 * 1. Pure helper invariants (`clampUvRect`, `computeSpatialChangeGrid`, `detectStatusBarRecordingPills`, `computeSafeTextRegions`).
 * 2. Synthetic edge cases:
 *    - Invalid / missing / unreadable / corrupt video path & invalid options.
 *    - Pure static video (zero false artifacts, clean bounds, high safeTextRegion uniformity).
 *    - Dark-mode synthetic app with top-right red recording pill, localized 1.5% checkbox tap,
 *      dimmed-scrim bottom modal popup, and trailing frosted Control Center pull-down.
 * 3. Real recording (`D:\programing\project\Vita Dream\greensm-assets\ui-recording.mp4`):
 *    (a) Control Center around 41.8-42.8s flagged `os_chrome_artifact`, `cleanEndSec < 41.8`, NOT `heroSegmentIndex`.
 *    (b) Modal popup around 22.2-25.5s detected as `modal_popup` with hotspot in bottom half (`v > 0.45` or `v + h > 0.6`).
 *    (c) Localized checkbox ticks in 28.0-37.6s produce `tap_control` / hotspot events overlapping right column (`u + w > 0.78`).
 *    (d) Red iOS recording pill in top-left (`v < 0.06`, `u < 0.35`) detected in `detectedStatusBarArtifacts`.
 *    (e) Debug heatmap PNG written inside `<TEMP_DIR>` and verified > 5KB with valid PNG signature.
 */

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import {
  analyzeAppDeep,
  clampUvRect,
  computeSafeTextRegions,
  computeSpatialChangeGrid,
  detectStatusBarRecordingPills,
} from "../dist/ui-analyzer.js";

const require = createRequire(import.meta.url);
const { createCanvas } = require("@napi-rs/canvas");

const REAL_RECORDING_PATH = "D:\\programing\\project\\Vita Dream\\greensm-assets\\ui-recording.mp4";
const TMP_BASE = process.env.VITA_CACHE_DIR
  ? path.resolve(process.env.VITA_CACHE_DIR, "..")
  : path.join(os.tmpdir(), "vita-v31-ui-analyzer");

function assertValidUvRect(rect, label) {
  assert.ok(Array.isArray(rect) && rect.length === 4, `${label}: expected 4-tuple UV rect`);
  const [u, v, w, h] = rect;
  for (const val of rect) {
    assert.ok(Number.isFinite(val), `${label}: non-finite UV value ${String(val)}`);
  }
  assert.ok(u >= 0 && u <= 1, `${label}: u=${u} out of [0,1]`);
  assert.ok(v >= 0 && v <= 1, `${label}: v=${v} out of [0,1]`);
  assert.ok(w > 0 && w <= 1, `${label}: w=${w} out of (0,1]`);
  assert.ok(h > 0 && h <= 1, `${label}: h=${h} out of (0,1]`);
  assert.ok(u + w <= 1.0002, `${label}: u+w=${u + w} exceeds 1`);
  assert.ok(v + h <= 1.0002, `${label}: v+h=${v + h} exceeds 1`);
}

function assertCleanStoryboardBounds(map, label) {
  assert.ok(map.sampledFrameCount >= 1, `${label}: sampledFrameCount >= 1`);
  assert.ok(map.segments.length >= 1, `${label}: segments >= 1`);
  assert.ok(map.cleanStartSec >= 0, `${label}: cleanStartSec >= 0`);
  assert.ok(map.cleanEndSec <= map.media.durationSec + 0.05, `${label}: cleanEndSec <= durationSec`);
  assert.ok(map.cleanStartSec <= map.cleanEndSec, `${label}: cleanStartSec <= cleanEndSec`);

  let heroCount = 0;
  for (let i = 0; i < map.segments.length; i++) {
    const seg = map.segments[i];
    assert.equal(seg.index, i + 1, `${label}: segment index must be 1-based contiguous`);
    assert.ok(seg.startSec >= 0 && seg.endSec >= seg.startSec, `${label}: invalid segment time bounds`);
    assert.ok(seg.endSec <= map.media.durationSec + 0.05, `${label}: segment end exceeds media duration`);
    assert.ok(seg.activityScore >= 0 && seg.activityScore <= 1, `${label}: activityScore in [0,1]`);
    assertValidUvRect(seg.recommendedFocusUvRect, `${label}:seg#${seg.index}.recommendedFocusUvRect`);
    if (seg.hotspotUvRect !== null) {
      assertValidUvRect(seg.hotspotUvRect, `${label}:seg#${seg.index}.hotspotUvRect`);
    }
    assert.ok(seg.safeTextRegions.length >= 1, `${label}:seg#${seg.index} must have >=1 safeTextRegions`);
    for (const r of seg.safeTextRegions) {
      assertValidUvRect(r.uvRect, `${label}:seg#${seg.index}.safeTextRegion`);
      assert.ok(r.uniformityScore >= 0 && r.uniformityScore <= 1);
      assert.ok(r.suggestedInk === "dark" || r.suggestedInk === "light");
    }
    if (seg.isHeroMoment) {
      heroCount += 1;
      assert.equal(seg.isOsArtifact, false, `${label}: hero segment must NEVER be an OS artifact`);
      assert.notEqual(seg.eventKind, "os_chrome_artifact");
    }
  }
  if (map.segments.some((s) => !s.isOsArtifact)) {
    assert.equal(heroCount, 1, `${label}: expected exactly 1 hero segment`);
    assert.ok(map.heroSegmentIndex >= 1 && map.heroSegmentIndex <= map.segments.length);
  }
  for (const ev of map.events) {
    assertValidUvRect(ev.hotspotUvRect, `${label}:${ev.id}.hotspotUvRect`);
    assert.ok(ev.endSec >= ev.startSec);
  }
  for (const pill of map.detectedStatusBarArtifacts) {
    assertValidUvRect(pill.uvRect, `${label}:pill.uvRect`);
    assert.ok(pill.uvRect[1] < 0.06, `${label}: status bar pill v must be < 0.06`);
    assert.ok(pill.confidence > 0 && pill.confidence <= 1);
  }
  assert.ok(
    map.recommendedPalette.mode === "dark" ||
      map.recommendedPalette.mode === "light" ||
      map.recommendedPalette.mode === "mixed",
  );
  assert.ok(
    map.recommendedPalette.recommendedTheme === "midnight_dark" ||
      map.recommendedPalette.recommendedTheme === "apple_light" ||
      map.recommendedPalette.recommendedTheme === "fintech_ice" ||
      map.recommendedPalette.recommendedTheme === "warm_editorial",
  );
  assert.ok(map.recommendedPalette.accentPalette.length >= 1);
}

async function encodeCanvasVideo(outPath, width, height, fps, durationSec, drawFrame) {
  const totalFrames = Math.max(1, Math.round(durationSec * fps));
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext("2d");

  const proc = spawn(
    "ffmpeg",
    [
      "-y",
      "-v",
      "error",
      "-f",
      "rawvideo",
      "-pix_fmt",
      "rgba",
      "-s",
      `${width}x${height}`,
      "-r",
      String(fps),
      "-i",
      "pipe:0",
      "-an",
      "-c:v",
      "libx264",
      "-preset",
      "ultrafast",
      "-crf",
      "16",
      "-pix_fmt",
      "yuv420p",
      outPath,
    ],
    { stdio: ["pipe", "ignore", "pipe"] },
  );
  let stderr = "";
  proc.stderr.on("data", (d) => (stderr += d.toString()));
  const done = new Promise((resolve, reject) => {
    proc.on("error", reject);
    proc.on("close", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`ffmpeg synthetic encode failed (${code}): ${stderr}`));
    });
  });

  for (let i = 0; i < totalFrames; i++) {
    drawFrame(ctx, i / fps, i, width, height);
    const rgba = ctx.getImageData(0, 0, width, height).data;
    const buf = Buffer.from(rgba.buffer, rgba.byteOffset, rgba.byteLength);
    if (!proc.stdin.write(buf)) {
      await new Promise((resolve) => proc.stdin.once("drain", resolve));
    }
  }
  proc.stdin.end();
  await done;
}

function testPureHelpers() {
  // 1. clampUvRect bounds enforcement
  const clamped = clampUvRect([-0.2, 0.95, 0.5, 0.3]);
  assertValidUvRect(clamped, "clampUvRect");
  assert.equal(clamped[0], 0);
  assert.ok(clamped[1] + clamped[3] <= 1.0001);

  // 2. computeSpatialChangeGrid detects a tiny ~1.2% localized change cleanly
  const w = 160;
  const h = 336;
  const base = Buffer.alloc(w * h * 3, 240);
  const mod = Buffer.from(base);
  // Flip a small 18x20 checkbox around u=0.81..0.92, v=0.50..0.56 (~0.67% of total pixels)
  for (let y = 168; y < 188; y++) {
    for (let x = 130; x < 148; x++) {
      const o = (y * w + x) * 3;
      mod[o] = 16;
      mod[o + 1] = 185;
      mod[o + 2] = 129;
    }
  }
  const grid = computeSpatialChangeGrid(base, mod, w, h, 16, 28);
  assert.ok(grid.totalChangedRatio > 0.004 && grid.totalChangedRatio < 0.02, `Expected ~0.7% change, got ${grid.totalChangedRatio}`);
  assert.ok(grid.hotspotUvRect !== null, "Expected localized micro-interaction hotspot");
  assertValidUvRect(grid.hotspotUvRect, "micro-grid-hotspot");
  assert.ok(grid.hotspotUvRect[0] >= 0.7 && grid.hotspotUvRect[0] + grid.hotspotUvRect[2] > 0.85);
  assert.throws(() => computeSpatialChangeGrid(base, Buffer.alloc(12), w, h), /buffer mismatch/);

  // 3. computeSafeTextRegions finds clean region on half-uniform / half-noisy frame
  const halfNoisy = Buffer.alloc(w * h * 3, 245);
  for (let y = Math.floor(h * 0.5); y < h; y++) {
    for (let x = 0; x < w; x++) {
      const o = (y * w + x) * 3;
      const v = ((x + y) % 2 === 0) ? 20 : 230;
      halfNoisy[o] = v;
      halfNoisy[o + 1] = v;
      halfNoisy[o + 2] = v;
    }
  }
  const regions = computeSafeTextRegions(halfNoisy, w, h, 16, 28);
  assert.ok(regions.length >= 1);
  assert.ok(regions[0].uvRect[1] < 0.45, `Top uniform half should win safeTextRegion, got v=${regions[0].uvRect[1]}`);
  assert.ok(regions[0].uniformityScore > 0.9, `Expected high uniformity > 0.9, got ${regions[0].uniformityScore}`);
  assert.equal(regions[0].suggestedInk, "dark");

  // 4. detectStatusBarRecordingPills rejects transient banner & full-width header, keeps persistent pill
  const frames = [];
  for (let f = 0; f < 10; f++) {
    const buf = Buffer.alloc(w * h * 3, 240);
    // Persistent top-right red pill in 9/10 frames
    if (f < 9) {
      for (let y = 3; y < 14; y++) {
        for (let x = 118; x < 150; x++) {
          const o = (y * w + x) * 3;
          buf[o] = 232;
          buf[o + 1] = 52;
          buf[o + 2] = 44;
        }
      }
    }
    // Transient red banner in frame 0 only (should be rejected)
    if (f === 0) {
      for (let y = 0; y < 18; y++) {
        for (let x = 0; x < 70; x++) {
          const o = (y * w + x) * 3;
          buf[o] = 220;
          buf[o + 1] = 40;
          buf[o + 2] = 35;
        }
      }
    }
    frames.push(buf);
  }
  const pills = detectStatusBarRecordingPills(frames, w, h);
  assert.equal(pills.length, 1, `Expected exactly 1 persistent pill, got ${pills.length}`);
  assert.equal(pills[0].position, "top_right");
  assert.ok(pills[0].uvRect[0] > 0.65 && pills[0].uvRect[1] < 0.06);
  assert.ok(pills[0].confidence >= 0.8);
}

async function testSyntheticEdgeCases(tmpDir) {
  // 1. Missing / empty / corrupt paths and invalid options
  await assert.rejects(() => analyzeAppDeep({ videoPath: "" }), /non-empty videoPath/);
  await assert.rejects(
    () => analyzeAppDeep({ videoPath: path.join(tmpDir, "does-not-exist-video.mp4") }),
    /not found or unreadable/,
  );
  const corruptPath = path.join(tmpDir, "corrupt.mp4");
  await writeFile(corruptPath, "not a valid mp4 stream", "utf8");
  await assert.rejects(() => analyzeAppDeep({ videoPath: corruptPath }), /Failed to inspect video/);
  await assert.rejects(
    () => analyzeAppDeep({ videoPath: corruptPath, sampleIntervalSec: 0 }),
    /Invalid sampleIntervalSec/,
  );
  await assert.rejects(
    () => analyzeAppDeep({ videoPath: corruptPath, gridCols: 2 }),
    /Invalid spatial grid dimensions/,
  );

  // 2. Pure static video edge case
  const staticPath = path.join(tmpDir, "pure-static.mp4");
  await encodeCanvasVideo(staticPath, 240, 480, 20, 2.5, (ctx, _t, _f, w, h) => {
    ctx.fillStyle = "#0F172A";
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = "#38BDF8";
    ctx.fillRect(24, 180, w - 48, 80);
  });
  const staticMap = await analyzeAppDeep({ videoPath: staticPath, sampleIntervalSec: 0.25 });
  assertCleanStoryboardBounds(staticMap, "pure-static");
  assert.equal(staticMap.segments.length, 1, `Pure static video should yield 1 segment, got ${staticMap.segments.length}`);
  assert.equal(staticMap.segments[0].eventKind, "static_read");
  assert.equal(staticMap.segments[0].isOsArtifact, false);
  assert.equal(staticMap.heroSegmentIndex, 1);
  assert.equal(staticMap.cleanStartSec, 0);
  assert.ok(Math.abs(staticMap.cleanEndSec - staticMap.media.durationSec) < 0.05);
  assert.equal(staticMap.events.length, 0);
  assert.equal(staticMap.detectedStatusBarArtifacts.length, 0);
  assert.equal(staticMap.recommendedPalette.recommendedTheme, "midnight_dark");

  // 3. Synthetic interactive flow: top-right red pill + checkbox tick + bottom modal + trailing OS Control Center
  const synthPath = path.join(tmpDir, "synth-flow.mp4");
  await encodeCanvasVideo(synthPath, 320, 672, 20, 6.0, (ctx, t, _f, w, h) => {
    // Base crisp light app UI (list of rows with checkboxes on right column)
    ctx.fillStyle = "#F8FAFC";
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = "#0F172A";
    ctx.font = "700 20px Arial, sans-serif";
    ctx.fillText("Settings", 24, 72);

    for (let row = 0; row < 5; row++) {
      const ry = 110 + row * 92;
      ctx.fillStyle = "#FFFFFF";
      ctx.fillRect(18, ry, w - 36, 76);
      ctx.strokeStyle = "#CBD5E1";
      ctx.lineWidth = 2;
      ctx.strokeRect(18, ry, w - 36, 76);
      ctx.fillStyle = "#1E293B";
      ctx.font = "600 16px Arial, sans-serif";
      ctx.fillText(`Option Row ${row + 1}`, 34, ry + 44);
      // Right-column checkbox
      const checked = row === 2 && t >= 1.5;
      ctx.fillStyle = checked ? "#10B981" : "#E2E8F0";
      ctx.fillRect(w - 58, ry + 22, 28, 28);
      if (checked) {
        ctx.fillStyle = "#FFFFFF";
        ctx.fillRect(w - 50, ry + 32, 12, 8);
      }
    }

    // Bottom sheet modal during 2.6..4.2s with dimmed scrim on top
    if (t >= 2.6 && t < 4.2) {
      ctx.fillStyle = "rgba(0, 0, 0, 0.52)";
      ctx.fillRect(0, 0, w, h);
      ctx.fillStyle = "#FFFFFF";
      ctx.fillRect(0, Math.round(h * 0.54), w, Math.round(h * 0.46));
      ctx.fillStyle = "#0F172A";
      ctx.font = "700 22px Arial, sans-serif";
      ctx.fillText("Confirm Action", 32, Math.round(h * 0.64));
      ctx.fillStyle = "#0EA5E9";
      ctx.fillRect(32, Math.round(h * 0.84), w - 64, 52);
    }

    // Top-right red screen recording pill present during app UI (occluded by Control Center at end)
    if (t < 5.0) {
      ctx.fillStyle = "#EA382E";
      ctx.fillRect(w - 78, 8, 62, 20);
      ctx.fillStyle = "#FFFFFF";
      ctx.font = "700 11px Arial, sans-serif";
      ctx.fillText("REC", w - 60, 22);
    }

    // Trailing frosted OS Control Center pull-down during 5.0..6.0s
    if (t >= 5.0) {
      ctx.fillStyle = "#B8BDC6";
      ctx.fillRect(0, 0, w, h);
      const tileColors = ["#707680", "#7A818C", "#686E78", "#808792"];
      let idx = 0;
      for (let tr = 0; tr < 4; tr++) {
        for (let tc = 0; tc < 2; tc++) {
          ctx.fillStyle = tileColors[idx++ % tileColors.length];
          ctx.fillRect(26 + tc * 144, 70 + tr * 130, 124, 102);
        }
      }
    }
  });

  const synthMap = await analyzeAppDeep({ videoPath: synthPath, sampleIntervalSec: 0.25 });
  assertCleanStoryboardBounds(synthMap, "synth-flow");

  // Top-right pill detected
  assert.ok(
    synthMap.detectedStatusBarArtifacts.some((p) => p.position === "top_right" && p.uvRect[1] < 0.06),
    `Expected synthetic top-right pill, got ${JSON.stringify(synthMap.detectedStatusBarArtifacts)}`,
  );
  // Tap detected on right checkbox column around 1.5s
  const synthTaps = synthMap.events.filter(
    (e) => e.eventKind === "tap_control" && e.startSec >= 1.0 && e.startSec <= 2.2,
  );
  assert.ok(
    synthTaps.some((e) => e.hotspotUvRect[0] + e.hotspotUvRect[2] > 0.78),
    `Expected synthetic checkbox tap on right column, got ${JSON.stringify(synthMap.events)}`,
  );
  // Modal popup detected around 2.6..4.2s with bottom-half hotspot
  const synthModal = synthMap.segments.find((s) => s.eventKind === "modal_popup");
  assert.ok(synthModal && synthModal.hotspotUvRect, "Expected synthetic modal_popup segment");
  assert.ok(
    synthModal.hotspotUvRect[1] > 0.45 && synthModal.hotspotUvRect[1] + synthModal.hotspotUvRect[3] > 0.6,
    `Expected bottom-half synthetic modal hotspot, got ${JSON.stringify(synthModal.hotspotUvRect)}`,
  );
  // Trailing Control Center flagged & excluded
  const synthOs = synthMap.segments.find((s) => s.eventKind === "os_chrome_artifact");
  assert.ok(synthOs, "Expected synthetic trailing os_chrome_artifact segment");
  assert.ok(synthMap.cleanEndSec <= 5.1, `Expected synthetic cleanEndSec <= 5.1, got ${synthMap.cleanEndSec}`);
  assert.notEqual(synthMap.heroSegmentIndex, synthOs.index);
}

async function testRealRecording(tmpDir) {
  const heatmapPath = path.join(tmpDir, "ui-recording-heatmap.png");
  const t0 = Date.now();
  const map = await analyzeAppDeep({
    videoPath: REAL_RECORDING_PATH,
    sampleIntervalSec: 0.25,
    outHeatmapPath: heatmapPath,
  });
  const elapsedMs = Date.now() - t0;

  assertCleanStoryboardBounds(map, "real-recording");

  // (a) Control Center around 41.8-42.8s is flagged `os_chrome_artifact`, `cleanEndSec < 41.8`, and NOT `heroSegmentIndex`
  const osSegments = map.segments.filter(
    (s) => s.eventKind === "os_chrome_artifact" && s.endSec >= 42.0 && s.startSec <= 42.2,
  );
  assert.ok(
    osSegments.length >= 1,
    `Expected Control Center near 41.8-42.8s to be flagged os_chrome_artifact. Segments: ${JSON.stringify(
      map.segments.map((s) => ({ i: s.index, s: s.startSec, e: s.endSec, kind: s.eventKind })),
    )}`,
  );
  assert.ok(
    map.cleanEndSec < 41.8,
    `Expected cleanEndSec < 41.8s (excluding Control Center), got ${map.cleanEndSec}s`,
  );
  const heroSeg = map.segments.find((s) => s.index === map.heroSegmentIndex);
  assert.ok(heroSeg, `Hero segment #${map.heroSegmentIndex} not found`);
  assert.notEqual(
    heroSeg.eventKind,
    "os_chrome_artifact",
    `Hero segment #${heroSeg.index} must NOT be os_chrome_artifact`,
  );
  assert.equal(heroSeg.isOsArtifact, false);

  // (b) Modal popup around 22.2-25.5s is detected as `modal_popup` with hotspot in bottom half (`v > 0.45` or `v + h > 0.6`)
  const modalSeg = map.segments.find(
    (s) => s.eventKind === "modal_popup" && s.startSec <= 23.0 && s.endSec >= 24.5,
  );
  assert.ok(
    modalSeg,
    `Expected modal_popup segment overlapping 22.2-25.5s. Segments: ${JSON.stringify(
      map.segments.map((s) => ({ i: s.index, s: s.startSec, e: s.endSec, kind: s.eventKind, hs: s.hotspotUvRect })),
    )}`,
  );
  assert.ok(modalSeg.hotspotUvRect !== null, "modal_popup segment must have non-null hotspotUvRect");
  const [, mv, , mh] = modalSeg.hotspotUvRect;
  assert.ok(
    mv > 0.45 || mv + mh > 0.6,
    `Expected modal hotspot in bottom half (v > 0.45 or v + h > 0.6), got ${JSON.stringify(modalSeg.hotspotUvRect)}`,
  );
  assert.ok(mv > 0.45, `Expected modal foreground v > 0.45 (scrim excluded), got v=${mv}`);

  // (c) Localized checkbox ticks in 28.0-37.6s produce `tap_control` / hotspot events overlapping right column (`u + w > 0.78`)
  const checkboxTaps = map.events.filter(
    (e) =>
      e.eventKind === "tap_control" &&
      e.startSec >= 28.0 &&
      e.startSec <= 37.6 &&
      e.hotspotUvRect[0] + e.hotspotUvRect[2] > 0.78,
  );
  assert.ok(
    checkboxTaps.length >= 2,
    `Expected >= 2 right-column checkbox tap_control events in 28.0-37.6s (u+w > 0.78), got ${JSON.stringify(
      map.events.filter((e) => e.startSec >= 27.5 && e.startSec <= 38.0),
    )}`,
  );

  // (d) Red iOS recording pill in top-left (`v < 0.06`, `u < 0.35`) detected in `detectedStatusBarArtifacts`
  const topLeftPill = map.detectedStatusBarArtifacts.find(
    (p) => p.uvRect[1] < 0.06 && p.uvRect[0] < 0.35 && p.confidence >= 0.6,
  );
  assert.ok(
    topLeftPill,
    `Expected top-left red recording pill (v < 0.06, u < 0.35), got ${JSON.stringify(map.detectedStatusBarArtifacts)}`,
  );

  // (e) Debug heatmap PNG written inside `<TEMP_DIR>` and verified > 5KB
  assert.equal(map.heatmapPath, heatmapPath);
  const st = await stat(heatmapPath);
  assert.ok(st.size > 5120, `Expected debug heatmap PNG > 5KB, got ${st.size} bytes`);
  const header = (await readFile(heatmapPath)).subarray(0, 8);
  assert.deepEqual(
    [...header],
    [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
    "Debug heatmap file must have valid PNG magic header",
  );

  return {
    elapsedMs,
    sampledFrameCount: map.sampledFrameCount,
    cleanStartSec: map.cleanStartSec,
    cleanEndSec: map.cleanEndSec,
    heroSegmentIndex: map.heroSegmentIndex,
    heroKind: heroSeg.eventKind,
    segmentCount: map.segments.length,
    modalSeg: { startSec: modalSeg.startSec, endSec: modalSeg.endSec, hotspotUvRect: modalSeg.hotspotUvRect },
    checkboxTapCount: checkboxTaps.length,
    checkboxTaps: checkboxTaps.map((e) => ({ t: e.startSec, hotspot: e.hotspotUvRect })),
    osSegments: osSegments.map((s) => ({ i: s.index, s: s.startSec, e: s.endSec, reason: s.reason })),
    topLeftPill,
    recommendedPalette: map.recommendedPalette,
    heatmapBytes: st.size,
  };
}

async function main() {
  const runDir = path.join(TMP_BASE, "v31-ui-analyzer-test");
  await mkdir(runDir, { recursive: true });
  try {
    testPureHelpers();
    await testSyntheticEdgeCases(runDir);
    const realSummary = await testRealRecording(runDir);
    console.log(JSON.stringify({ ok: true, suite: "v31-ui-analyzer", realSummary }, null, 2));
  } finally {
    if (process.env.KEEP_HEATMAP !== "1") {
      await rm(runDir, { recursive: true, force: true });
    }
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.stack || err.message : String(err));
  process.exitCode = 1;
});
