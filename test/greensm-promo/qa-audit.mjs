/**
 * Strict 6-Gate Commercial QA Audit for the Flagship Green SM Promo (`1080x1920 @ 30fps`, `30.00s`).
 *
 * Enforces:
 * 1. `critiqueScene({ scene, strict: true })`: `0 errors && 0 warnings`, plus exact normalized
 *    timeline `900` frames (`30.00s @ 30fps`).
 * 2. Zero MoMo primitives (`!shape_portal`, `!padlock`, `!ui_popout`), zero adjacent duplicate
 *    device motion presets or headline/text enterAnimations, and `>= 6` distinct v3.1 primitives.
 * 3. `ffprobe` container/stream audit: `1080x1920`, `30/1` CFR, `durationSec in [29.95, 30.05]`,
 *    `frameCount in [898, 902]`, `h264`, `yuv420p`, `aac`, `48000 Hz`, `channels === 2`.
 * 4. Broadcast loudness (`ffmpeg -af ebur128=peak=true`): integrated `I in [-18.5, -13.5] LUFS`
 *    and true/sample peak `< -0.8 dBFS`.
 * 5. 16-frame pixel integrity scan + projected top-left status-bar red iOS pill patch audit across
 *    Acts 2-5 (`max(R - G) < 40`) + Act 5 tail Control Center bleed immunity check.
 */

import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import {
  critiqueScene,
  EXTRA_MOTION_PRESETS,
  EXTRA_TRANSITION_TYPES,
  normalizeScene,
  openRawVideoReadPipe,
  projectSceneCheckpoints,
  validateSceneAny,
} from "../../dist/index.js";

const execFileAsync = promisify(execFile);

const V31_OVERLAY_KINDS = new Set([
  "callout_pointer",
  "lens_magnifier",
  "route_trace",
  "pulse_beacon",
]);

const V31_TEXT_ANIMATIONS = new Set([
  "highlight_sweep",
  "split_curtain",
]);

async function runFfprobeJson(mp4Path) {
  const { stdout } = await execFileAsync("ffprobe", [
    "-v",
    "error",
    "-print_format",
    "json",
    "-show_format",
    "-show_streams",
    mp4Path,
  ]);
  return JSON.parse(stdout);
}

async function measureEbur128Loudness(mp4Path) {
  const stderrText = await new Promise((resolve, reject) => {
    const proc = spawn(
      "ffmpeg",
      [
        "-hide_banner",
        "-nostats",
        "-i",
        mp4Path,
        "-af",
        "ebur128=peak=true",
        "-f",
        "null",
        "-",
      ],
      { stdio: ["ignore", "ignore", "pipe"] },
    );
    let errBuf = "";
    proc.stderr.on("data", (chunk) => {
      errBuf += chunk.toString("utf8");
    });
    proc.on("error", reject);
    proc.on("close", (code) => {
      if (code === 0) resolve(errBuf);
      else reject(new Error(`ffmpeg ebur128 failed with code ${code}: ${errBuf.slice(-600)}`));
    });
  });

  // Extract final Summary block from ebur128 output
  const summaryIdx = stderrText.lastIndexOf("Summary:");
  assert.ok(summaryIdx >= 0, "Expected Summary block in ffmpeg ebur128 output");
  const summaryBlock = stderrText.slice(summaryIdx);

  const integratedMatch = summaryBlock.match(/I:\s*(-?\d+(?:\.\d+)?)\s*LUFS/);
  const lraMatch = summaryBlock.match(/LRA:\s*(-?\d+(?:\.\d+)?)\s*LU/);
  const peakMatch = summaryBlock.match(/Peak:\s*(-?\d+(?:\.\d+)?)\s*dBFS/);

  assert.ok(integratedMatch, `Could not parse Integrated LUFS from ebur128 summary:\n${summaryBlock}`);
  assert.ok(peakMatch, `Could not parse True/Sample Peak dBFS from ebur128 summary:\n${summaryBlock}`);

  return {
    integratedLufs: Number(integratedMatch[1]),
    lraLu: lraMatch ? Number(lraMatch[1]) : null,
    peakDbfs: Number(peakMatch[1]),
  };
}

function auditGrammarAndPrimitives(timeline) {
  const forbiddenFound = [];
  const v31Primitives = new Set();

  for (const shot of timeline.shots) {
    const tType = shot.transitionIn.type;
    if (tType === "shape_portal") {
      forbiddenFound.push(`shot:${shot.id}:transitionIn:shape_portal`);
    }
    if (EXTRA_TRANSITION_TYPES.includes(tType)) {
      v31Primitives.add(`transition:${tType}`);
    }
    for (const dev of shot.devices) {
      if (EXTRA_MOTION_PRESETS.includes(dev.motionPreset)) {
        v31Primitives.add(`camera:${dev.motionPreset}`);
      }
      if (dev.screenPatchRects.length > 0) {
        v31Primitives.add(`screenPatch:${dev.screenPatchRects[0].mode}`);
      }
    }
  }

  // Verify zero adjacent duplicate motion presets across device shots
  const deviceShots = timeline.shots.filter((s) => s.kind === "device" && s.devices.length > 0);
  const adjacentDuplicateMotions = [];
  for (let i = 1; i < deviceShots.length; i++) {
    const prev = deviceShots[i - 1].devices[0].motionPreset;
    const curr = deviceShots[i].devices[0].motionPreset;
    if (prev === curr) {
      adjacentDuplicateMotions.push(`${deviceShots[i - 1].id}->${deviceShots[i].id}:${curr}`);
    }
  }

  // Verify overlays: zero padlock, zero ui_popout, zero adjacent duplicate text enterAnimation
  const textOverlays = [];
  for (const ov of timeline.overlays) {
    if (ov.kind === "ui_popout") {
      forbiddenFound.push(`overlay:${ov.id}:ui_popout`);
    }
    if (ov.kind === "motion_asset" && ov.motionAsset?.kind === "padlock") {
      forbiddenFound.push(`overlay:${ov.id}:motion_asset:padlock`);
    }
    if (V31_OVERLAY_KINDS.has(ov.kind)) {
      v31Primitives.add(`overlay:${ov.kind}`);
    }
    if (V31_TEXT_ANIMATIONS.has(ov.enterAnimation)) {
      v31Primitives.add(`textAnim:${ov.enterAnimation}`);
    }
    if (ov.kind === "counter" && ov.counter?.style === "odometer_roll") {
      v31Primitives.add("counter:odometer_roll");
    }
    if (ov.kind === "headline" || ov.kind === "subheadline" || ov.kind === "eyebrow") {
      textOverlays.push(ov);
    }
  }

  textOverlays.sort((a, b) => a.startSec - b.startSec);
  const adjacentDuplicateEnterAnims = [];
  // Note: Act 2 (`highlight_sweep`) and Act 5 (`highlight_sweep`) are separated by Acts 3 (odometer) and 4 (3 callout_pointers);
  // Check adjacent shots' primary copy overlays across shot sequence
  const shotCopyAnims = [];
  for (const shot of timeline.shots) {
    const primaryOv = timeline.overlays.find(
      (o) =>
        o.shotId === shot.id &&
        (o.kind === "headline" || o.kind === "subheadline" || o.kind === "counter" || o.kind === "callout_pointer"),
    );
    if (primaryOv) {
      const animTag =
        primaryOv.kind === "counter" && primaryOv.counter?.style === "odometer_roll"
          ? "odometer_roll"
          : primaryOv.kind === "callout_pointer"
            ? "callout_pointer"
            : primaryOv.enterAnimation;
      shotCopyAnims.push({ shotId: shot.id, animTag });
    }
  }
  for (let i = 1; i < shotCopyAnims.length; i++) {
    if (shotCopyAnims[i - 1].animTag === shotCopyAnims[i].animTag) {
      adjacentDuplicateEnterAnims.push(
        `${shotCopyAnims[i - 1].shotId}->${shotCopyAnims[i].shotId}:${shotCopyAnims[i].animTag}`,
      );
    }
  }

  assert.equal(
    forbiddenFound.length,
    0,
    `Forbidden MoMo primitives detected: ${forbiddenFound.join(", ")}`,
  );
  assert.equal(
    adjacentDuplicateMotions.length,
    0,
    `Adjacent duplicate device motion presets detected: ${adjacentDuplicateMotions.join(", ")}`,
  );
  assert.equal(
    adjacentDuplicateEnterAnims.length,
    0,
    `Adjacent duplicate shot enter animations detected: ${adjacentDuplicateEnterAnims.join(", ")}`,
  );
  assert.ok(
    v31Primitives.size >= 6,
    `Expected >= 6 distinct v3.1 primitives, found ${v31Primitives.size}`,
  );

  return {
    zeroMomoPrimitives: true,
    adjacentDuplicateMotions,
    adjacentDuplicateEnterAnims,
    v31PrimitiveCount: v31Primitives.size,
    v31Primitives: [...v31Primitives].sort(),
  };
}

function computeFrameLumaStats(rgb24, width, height) {
  const step = 4;
  let sum = 0;
  let sumSq = 0;
  let count = 0;
  for (let y = 0; y < height; y += step) {
    const row = y * width;
    for (let x = 0; x < width; x += step) {
      const off = (row + x) * 3;
      const luma = 0.2126 * rgb24[off] + 0.7152 * rgb24[off + 1] + 0.0722 * rgb24[off + 2];
      sum += luma;
      sumSq += luma * luma;
      count += 1;
    }
  }
  const mean = sum / Math.max(1, count);
  const variance = Math.max(0, sumSq / Math.max(1, count) - mean * mean);
  return {
    meanLuma: Number(mean.toFixed(2)),
    stdDevLuma: Number(Math.sqrt(variance).toFixed(2)),
  };
}

function computeMeanAbsFrameDiff(rgbA, rgbB, width, height) {
  const step = 6;
  let diffSum = 0;
  let count = 0;
  for (let y = 0; y < height; y += step) {
    const row = y * width;
    for (let x = 0; x < width; x += step) {
      const off = (row + x) * 3;
      diffSum +=
        Math.abs(rgbA[off] - rgbB[off]) +
        Math.abs(rgbA[off + 1] - rgbB[off + 1]) +
        Math.abs(rgbA[off + 2] - rgbB[off + 2]);
      count += 3;
    }
  }
  return Number((diffSum / Math.max(1, count)).toFixed(2));
}

function measureTopLeftStatusBarMaxRMinusG(rgb24, width, height, shotId, screenBbox) {
  // For flat_lay_glide (rolled clockwise ~12-16 deg), the rotated top-left status bar spans slightly lower Y
  const isRolledFlatLay = shotId === "act4_modes";
  const uStart = isRolledFlatLay ? 0.04 : 0.055;
  const uEnd = isRolledFlatLay ? 0.38 : 0.245;
  const vStart = 0.01;
  const vEnd = isRolledFlatLay ? 0.14 : 0.046;

  const x0 = Math.max(0, Math.floor(screenBbox.x + screenBbox.width * uStart));
  const x1 = Math.min(width, Math.ceil(screenBbox.x + screenBbox.width * uEnd));
  const y0 = Math.max(0, Math.floor(screenBbox.y + screenBbox.height * vStart));
  const y1 = Math.min(height, Math.ceil(screenBbox.y + screenBbox.height * vEnd));
  assert.ok(
    x1 > x0 && y1 > y0,
    `Empty projected status-bar scan region on ${shotId}: [${x0}..${x1}, ${y0}..${y1}]`,
  );

  let maxRMinusG = -255;
  let sumRMinusG = 0;
  let count = 0;
  for (let y = y0; y < y1; y++) {
    const row = y * width;
    for (let x = x0; x < x1; x++) {
      const off = (row + x) * 3;
      const diff = rgb24[off] - rgb24[off + 1];
      if (diff > maxRMinusG) maxRMinusG = diff;
      sumRMinusG += diff;
      count += 1;
    }
  }
  return {
    shotId,
    scanRectPx: { x0, y0, width: x1 - x0, height: y1 - y0 },
    sampledPixels: count,
    maxRMinusG,
    meanRMinusG: Number((sumRMinusG / Math.max(1, count)).toFixed(2)),
  };
}

function measureBoxMeanLuma(rgb24, width, height, rect) {
  const x0 = Math.max(0, Math.floor(rect.x));
  const x1 = Math.min(width, Math.ceil(rect.x + rect.width));
  const y0 = Math.max(0, Math.floor(rect.y));
  const y1 = Math.min(height, Math.ceil(rect.y + rect.height));
  let sum = 0;
  let count = 0;
  for (let y = y0; y < y1; y += 2) {
    const row = y * width;
    for (let x = x0; x < x1; x += 2) {
      const off = (row + x) * 3;
      sum += 0.2126 * rgb24[off] + 0.7152 * rgb24[off + 1] + 0.0722 * rgb24[off + 2];
      count += 1;
    }
  }
  return Number((sum / Math.max(1, count)).toFixed(2));
}

async function scanVideoPixelIntegrity(videoPath, timeline) {
  const { width, height } = timeline.resolution;
  const totalFrames = timeline.outputTotalFrames;

  // 16 evenly-spaced sample frames across 0..899
  const sample16Indices = new Set(
    Array.from({ length: 16 }, (_, i) => Math.round((i / 15) * (totalFrames - 1))),
  );

  // Settle checkpoint per device act (Acts 2, 3, 4, 5) for red iOS pill patch audit
  const checkpoints = await projectSceneCheckpoints(timeline, { msaaSamples: 1 });
  const deviceActIds = ["act2_options", "act3_care", "act4_modes", "act5_green_co2"];
  const pillAuditTargets = new Map();
  for (const actId of deviceActIds) {
    const actCps = checkpoints.filter((cp) => cp.shotId === actId && cp.screenVisible);
    assert.ok(actCps.length > 0, `Expected visible projected checkpoint for ${actId}`);
    // Pick settle checkpoint (second checkpoint if available, avoiding incoming transition overlap)
    const chosen = actCps[Math.min(1, actCps.length - 1)];
    pillAuditTargets.set(chosen.outputFrameIndex, chosen);
  }

  // Act 5 Control Center bleed check frames: mid Act 5 (25.5s = f765) vs late Act 5 (27.15s = f814)
  const act5MidFrameIdx = 765;
  const act5TailFrameIdx = 814;
  const act5Cp =
    checkpoints.filter((cp) => cp.shotId === "act5_green_co2" && cp.screenVisible).slice(-1)[0];
  assert.ok(act5Cp, "Expected visible checkpoint for act5_green_co2");

  const wantedFrames = new Set([
    ...sample16Indices,
    ...pillAuditTargets.keys(),
    act5MidFrameIdx,
    act5TailFrameIdx,
  ]);

  const captured = new Map();
  const reader = openRawVideoReadPipe(videoPath, width, height, timeline.fps);
  let decodedCount = 0;
  try {
    while (true) {
      const frame = await reader.nextFrame();
      if (!frame) break;
      if (wantedFrames.has(decodedCount)) {
        captured.set(decodedCount, Buffer.from(frame));
      }
      decodedCount += 1;
    }
  } finally {
    await reader.close();
  }

  assert.ok(
    decodedCount >= 898 && decodedCount <= 902,
    `Decoded raw frame count must be in [898, 902], got ${decodedCount}`,
  );

  const ordered16 = [...sample16Indices].sort((a, b) => a - b);
  const frame16Stats = [];
  let minStdDev = Number.POSITIVE_INFINITY;
  let minAdjacentDiff = Number.POSITIVE_INFINITY;

  for (let i = 0; i < ordered16.length; i++) {
    const fIdx = ordered16[i];
    const buf = captured.get(fIdx);
    assert.ok(buf, `Missing sampled frame #${fIdx}`);
    const stats = computeFrameLumaStats(buf, width, height);
    assert.ok(
      stats.stdDevLuma > 8,
      `Frame #${fIdx} (${(fIdx / timeline.fps).toFixed(2)}s) stdDev=${stats.stdDevLuma} <= 8 (black/blank frame!)`,
    );
    if (stats.stdDevLuma < minStdDev) minStdDev = stats.stdDevLuma;

    let diffFromPrev = null;
    if (i > 0) {
      const prevBuf = captured.get(ordered16[i - 1]);
      diffFromPrev = computeMeanAbsFrameDiff(prevBuf, buf, width, height);
      assert.ok(
        diffFromPrev > 0.5,
        `Frozen video detected between frames #${ordered16[i - 1]} and #${fIdx} (meanAbsDiff=${diffFromPrev})`,
      );
      if (diffFromPrev < minAdjacentDiff) minAdjacentDiff = diffFromPrev;
    }
    frame16Stats.push({
      frameIndex: fIdx,
      timeSec: Number((fIdx / timeline.fps).toFixed(2)),
      ...stats,
      ...(diffFromPrev !== null ? { meanAbsDiffFromPrev: diffFromPrev } : {}),
    });
  }

  const redPillPatchAudits = [];
  for (const [fIdx, cp] of pillAuditTargets.entries()) {
    const buf = captured.get(fIdx);
    assert.ok(buf, `Missing device checkpoint frame #${fIdx} (${cp.shotId})`);
    const audit = measureTopLeftStatusBarMaxRMinusG(buf, width, height, cp.shotId, cp.screenBbox);
    assert.ok(
      audit.maxRMinusG < 40,
      `Red iOS recording pill bleed detected on ${cp.shotId} frame #${fIdx}: max(R - G)=${audit.maxRMinusG} >= 40`,
    );
    redPillPatchAudits.push({
      frameIndex: fIdx,
      timeSec: Number((fIdx / timeline.fps).toFixed(2)),
      ...audit,
    });
  }

  // Control Center bleed check at tail of Act 5
  const act5MidBuf = captured.get(act5MidFrameIdx);
  const act5TailBuf = captured.get(act5TailFrameIdx);
  assert.ok(act5MidBuf && act5TailBuf, "Expected decoded mid & tail frames for Act 5");
  const cardCheckRect = {
    x: act5Cp.screenBbox.x + act5Cp.screenBbox.width * 0.18,
    y: act5Cp.screenBbox.y + act5Cp.screenBbox.height * 0.58,
    width: act5Cp.screenBbox.width * 0.64,
    height: act5Cp.screenBbox.height * 0.22,
  };
  const midCardLuma = measureBoxMeanLuma(act5MidBuf, width, height, cardCheckRect);
  const tailCardLuma = measureBoxMeanLuma(act5TailBuf, width, height, cardCheckRect);
  const lumaDrop = Math.abs(midCardLuma - tailCardLuma);
  assert.ok(
    tailCardLuma > 185 && lumaDrop < 22,
    `Act 5 tail Control Center bleed suspected: midCardLuma=${midCardLuma}, tailCardLuma=${tailCardLuma}, drop=${lumaDrop.toFixed(2)}`,
  );

  return {
    decodedRawFrames: decodedCount,
    minStdDevLuma: minStdDev,
    minAdjacentSampleMeanAbsDiff: minAdjacentDiff,
    frame16Stats,
    redPillPatchAudits,
    controlCenterImmunity: {
      midFrameIndex: act5MidFrameIdx,
      tailFrameIndex: act5TailFrameIdx,
      midCardMeanLuma: midCardLuma,
      tailCardMeanLuma: tailCardLuma,
      absLumaDelta: Number(lumaDrop.toFixed(2)),
      clean: true,
    },
  };
}

/**
 * Runs all 6 strict QA gates and optionally persists `qa-report.json`.
 */
export async function runGreenSmQaAudit({ sceneOrPath, videoPath, reportOutPath }) {
  const rawScene =
    typeof sceneOrPath === "string"
      ? JSON.parse(await readFile(sceneOrPath, "utf8"))
      : sceneOrPath;
  const scene = validateSceneAny(rawScene);
  const timeline = normalizeScene(scene);

  // Gate 0 / Timeline invariants
  assert.equal(timeline.outputTotalFrames, 900, `Expected 900 output frames, got ${timeline.outputTotalFrames}`);
  assert.equal(timeline.outputDurationSec, 30.0, `Expected 30.0s output duration, got ${timeline.outputDurationSec}`);

  // Gate 1: Strict Critique (0 errors && 0 warnings)
  const critique = await critiqueScene({ scene, strict: true });
  assert.equal(
    critique.errorCount,
    0,
    `Strict critique errors (${critique.errorCount}): ${JSON.stringify(critique.issues)}`,
  );
  assert.equal(
    critique.warningCount,
    0,
    `Strict critique warnings (${critique.warningCount}): ${JSON.stringify(critique.issues)}`,
  );
  assert.equal(critique.ok, true, "critiqueScene must report ok: true");

  // Gate 2: Zero MoMo primitives & v3.1 primitive richness
  const grammarAudit = auditGrammarAndPrimitives(timeline);

  // Gate 3: ffprobe video & audio stream verification
  const probe = await runFfprobeJson(videoPath);
  const vStream = probe.streams.find((s) => s.codec_type === "video");
  const aStream = probe.streams.find((s) => s.codec_type === "audio");
  assert.ok(vStream, "Rendered MP4 must have a video stream");
  assert.ok(aStream, "Rendered MP4 must have an audio stream");

  const durationSec = Number(probe.format.duration ?? vStream.duration);
  const frameCount = Number(vStream.nb_frames);
  assert.equal(Number(vStream.width), 1080, `Expected width 1080, got ${vStream.width}`);
  assert.equal(Number(vStream.height), 1920, `Expected height 1920, got ${vStream.height}`);
  assert.equal(String(vStream.r_frame_rate), "30/1", `Expected r_frame_rate 30/1, got ${vStream.r_frame_rate}`);
  assert.equal(String(vStream.avg_frame_rate), "30/1", `Expected avg_frame_rate 30/1, got ${vStream.avg_frame_rate}`);
  assert.ok(
    durationSec >= 29.95 && durationSec <= 30.05,
    `Expected durationSec in [29.95, 30.05], got ${durationSec}`,
  );
  assert.ok(
    frameCount >= 898 && frameCount <= 902,
    `Expected frameCount in [898, 902], got ${frameCount}`,
  );
  assert.equal(String(vStream.codec_name), "h264", `Expected h264 video codec, got ${vStream.codec_name}`);
  assert.equal(String(vStream.pix_fmt), "yuv420p", `Expected yuv420p pixel format, got ${vStream.pix_fmt}`);
  assert.equal(String(aStream.codec_name), "aac", `Expected aac audio codec, got ${aStream.codec_name}`);
  assert.equal(Number(aStream.sample_rate), 48000, `Expected 48000 Hz audio, got ${aStream.sample_rate}`);
  assert.equal(Number(aStream.channels), 2, `Expected stereo (2 channels) audio, got ${aStream.channels}`);

  const ffprobeAudit = {
    width: Number(vStream.width),
    height: Number(vStream.height),
    rFrameRate: String(vStream.r_frame_rate),
    avgFrameRate: String(vStream.avg_frame_rate),
    durationSec,
    frameCount,
    videoCodec: String(vStream.codec_name),
    pixelFormat: String(vStream.pix_fmt),
    audioCodec: String(aStream.codec_name),
    sampleRateHz: Number(aStream.sample_rate),
    channels: Number(aStream.channels),
    sizeBytes: Number(probe.format.size),
  };

  // Gate 4: Loudness & Peak (ebur128)
  const loudness = await measureEbur128Loudness(videoPath);
  assert.ok(
    loudness.integratedLufs >= -18.5 && loudness.integratedLufs <= -13.5,
    `Expected integrated loudness I in [-18.5, -13.5] LUFS, got ${loudness.integratedLufs} LUFS`,
  );
  assert.ok(
    loudness.peakDbfs < -0.8,
    `Expected peak < -0.8 dBFS, got ${loudness.peakDbfs} dBFS`,
  );

  // Gate 5: 16-frame pixel integrity, red iOS pill patch proof, Control Center immunity
  const pixelAudit = await scanVideoPixelIntegrity(videoPath, timeline);

  const report = {
    ok: true,
    generatedAt: new Date().toISOString(),
    videoPath,
    gates: {
      critiqueStrict: {
        ok: critique.ok,
        errorCount: critique.errorCount,
        warningCount: critique.warningCount,
        sampledCheckpoints: critique.sampledCheckpoints,
      },
      grammarAndPrimitives: grammarAudit,
      ffprobe: ffprobeAudit,
      loudnessEbur128: loudness,
      pixelIntegrity: pixelAudit,
    },
  };

  if (reportOutPath) {
    await mkdir(path.dirname(reportOutPath), { recursive: true });
    await writeFile(reportOutPath, JSON.stringify(report, null, 2), "utf8");
  }

  return report;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const sceneArg = process.argv[2];
  const videoArg = process.argv[3];
  const outArg = process.argv[4];
  if (!sceneArg || !videoArg) {
    throw new Error("Usage: node test/greensm-promo/qa-audit.mjs <scene.json> <rendered.mp4> [qa-report.json]");
  }
  runGreenSmQaAudit({
    sceneOrPath: sceneArg,
    videoPath: videoArg,
    ...(outArg ? { reportOutPath: outArg } : {}),
  })
    .then((report) => {
      console.log(JSON.stringify({ ok: report.ok, gates: {
        critiqueStrict: report.gates.critiqueStrict,
        v31PrimitiveCount: report.gates.grammarAndPrimitives.v31PrimitiveCount,
        ffprobe: report.gates.ffprobe,
        loudnessEbur128: report.gates.loudnessEbur128,
        minStdDevLuma: report.gates.pixelIntegrity.minStdDevLuma,
        redPillMaxRMinusG: report.gates.pixelIntegrity.redPillPatchAudits.map((r) => `${r.shotId}:${r.maxRMinusG}`),
        controlCenterClean: report.gates.pixelIntegrity.controlCenterImmunity.clean,
      } }, null, 2));
    })
    .catch((err) => {
      console.error(err instanceof Error ? err.stack ?? err.message : String(err));
      process.exitCode = 1;
    });
}
