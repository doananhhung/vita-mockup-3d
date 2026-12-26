#!/usr/bin/env node
/**
 * End-to-end verification suite for T5:
 * - Streaming `openFootageDecodePipe` (`fit: cover|contain`, `playbackRate`, `dim`, `vignette`, `holdEndFrame`)
 * - 3-shot mixed timeline (`graphic` -> `shape_portal` -> `footage` -> `circle_iris_out` -> `device` with
 *   `screenDimKeyframes` + `screenBlurKeyframes` + `screenRedactRects`) verifying exact ffprobe metadata,
 *   zero temp PNG files, footage audio muxing (and silent footage safety), visually distinct shot & transition frames
 * - Both `enableStep2Cache: true` (`runStep3FromStep2File` custom transition path + cache hit)
 *   and `enableStep2Cache: false` (`createInlineStep3Compositor` path)
 * - `renderPreview` and `renderContactSheet` on `footage` + screen-FX `device` shots
 * - `OverlayScreenContext` propagation (valid invertible `homographyPxToUv` + raw unblurred/undimmed `screenRgb`)
 *   through both `createInlineStep3Compositor` and full `renderVideo`
 */

import assert from "node:assert/strict";
import { execFile, spawnSync } from "node:child_process";
import { mkdir, readdir, rm, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import {
  buildFootageDecodeArgs,
  createInlineStep3Compositor,
  inspectMedia,
  invertMat3RowMajor,
  normalizeScene,
  openFootageDecodePipe,
  openRawVideoReadPipe,
  openScreenDecodePipe,
  projectSceneCheckpoints,
  renderContactSheet,
  renderPreview,
  renderVideo,
} from "../dist/index.js";

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_DIR = path.join(__dirname, "out", "v3-pipeline");

function runFfmpegSync(args, label) {
  const res = spawnSync("ffmpeg", args, { encoding: "utf8", maxBuffer: 8 * 1024 * 1024 });
  assert.equal(res.status, 0, `${label} failed (code ${res.status}): ${res.stderr}`);
}

async function ffprobeVideoPackets(videoPath) {
  const { stdout } = await execFileAsync(
    "ffprobe",
    [
      "-v", "error",
      "-count_packets",
      "-print_format", "json",
      "-show_streams",
      "-show_format",
      videoPath,
    ],
    { maxBuffer: 4 * 1024 * 1024 },
  );
  const parsed = JSON.parse(stdout);
  const video = parsed.streams.find((s) => s.codec_type === "video");
  const audio = parsed.streams.find((s) => s.codec_type === "audio");
  assert.ok(video, `Expected video stream in ${videoPath}`);
  const packetCount = Number(video.nb_read_packets ?? video.nb_frames ?? 0);
  const durationSec = Number(video.duration ?? parsed.format?.duration ?? 0);
  return {
    width: video.width,
    height: video.height,
    rFrameRate: video.r_frame_rate,
    avgFrameRate: video.avg_frame_rate,
    frameCount: packetCount,
    durationSec,
    hasAudio: Boolean(audio),
  };
}

async function findFilesByExt(dir, ext) {
  const matches = [];
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return matches;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      matches.push(...(await findFilesByExt(full, ext)));
    } else if (entry.name.toLowerCase().endsWith(ext)) {
      matches.push(full);
    }
  }
  return matches;
}

function samplePixelRgb(buf, width, x, y) {
  const idx = (y * width + x) * 3;
  return [buf[idx], buf[idx + 1], buf[idx + 2]];
}

function meanRgbOfBuffer(buf) {
  let r = 0;
  let g = 0;
  let b = 0;
  const px = buf.byteLength / 3;
  for (let i = 0; i < buf.byteLength; i += 3) {
    r += buf[i];
    g += buf[i + 1];
    b += buf[i + 2];
  }
  return [r / px, g / px, b / px];
}

function meanAbsFrameDiff(a, b) {
  assert.equal(a.byteLength, b.byteLength);
  let sum = 0;
  for (let i = 0; i < a.byteLength; i++) {
    sum += Math.abs(a[i] - b[i]);
  }
  return sum / a.byteLength;
}

function computeLumaStdDevRgb(buf) {
  const px = buf.byteLength / 3;
  let sum = 0;
  for (let i = 0; i < buf.byteLength; i += 3) {
    sum += (buf[i] + buf[i + 1] + buf[i + 2]) / 3;
  }
  const mean = sum / Math.max(1, px);
  let varSum = 0;
  for (let i = 0; i < buf.byteLength; i += 3) {
    const d = (buf[i] + buf[i + 1] + buf[i + 2]) / 3 - mean;
    varSum += d * d;
  }
  return Math.sqrt(varSum / Math.max(1, px));
}

async function decodeFirstRawScreenFrame(clipPath, width, height, fps) {
  const pipe = openScreenDecodePipe(clipPath, fps, width, height, { startSec: 0, playbackRate: 1.0 });
  try {
    return await pipe.nextFrame();
  } finally {
    await pipe.close();
  }
}

async function decodeAllFrames(videoPath, width, height, fps) {
  const stream = openRawVideoReadPipe(videoPath, width, height, fps);
  const frames = [];
  try {
    for (;;) {
      const f = await stream.nextFrame();
      if (!f) break;
      frames.push(f);
    }
  } finally {
    await stream.close();
  }
  return frames;
}

function generateSyntheticAssets(assetsDir) {
  const landscapeAudioFootage = path.join(assetsDir, "footage-landscape-audio.mp4");
  const silentFootage = path.join(assetsDir, "footage-silent.mp4");
  const checkerScreen = path.join(assetsDir, "screen-checker.mp4");
  const shortFootage = path.join(assetsDir, "footage-short.mp4");

  // 1. Landscape bright-cyan footage with audible 440Hz sine track (320x180, 30fps, 1.0s)
  runFfmpegSync(
    [
      "-y", "-v", "error",
      "-f", "lavfi", "-i", "color=c=#1ec8ff:s=320x180:r=30:d=1.0",
      "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=1.0",
      "-c:v", "libx264", "-preset", "ultrafast", "-crf", "16", "-pix_fmt", "yuv420p",
      "-c:a", "aac", "-b:a", "128k",
      landscapeAudioFootage,
    ],
    "generate landscapeAudioFootage",
  );

  // 2. Silent magenta footage (no audio stream) to verify silent clips never break FFmpeg
  runFfmpegSync(
    [
      "-y", "-v", "error",
      "-f", "lavfi", "-i", "color=c=#cc33aa:s=180x320:r=30:d=0.6",
      "-c:v", "libx264", "-preset", "ultrafast", "-crf", "16", "-pix_fmt", "yuv420p",
      silentFootage,
    ],
    "generate silentFootage",
  );

  // 3. Short 0.3s (9 frames) bright yellow footage for holdEndFrame tests
  runFfmpegSync(
    [
      "-y", "-v", "error",
      "-f", "lavfi", "-i", "color=c=#ffd020:s=240x160:r=30:d=0.3",
      "-c:v", "libx264", "-preset", "ultrafast", "-crf", "16", "-pix_fmt", "yuv420p",
      shortFootage,
    ],
    "generate shortFootage",
  );

  // 4. High-contrast crisp checkerboard portrait screen clip (180x390, 30fps, 1.2s)
  // Using geq generates razor-sharp high-contrast cells so blur/dim/redact effects are unmistakable.
  runFfmpegSync(
    [
      "-y", "-v", "error",
      "-f", "lavfi",
      "-i", "color=c=white:s=180x390:r=30:d=1.2,format=rgb24,geq=r='if(eq(mod(floor(X/12)+floor(Y/12),2),0),245,15)':g='if(eq(mod(floor(X/12)+floor(Y/12),2),0),245,35)':b='if(eq(mod(floor(X/12)+floor(Y/12),2),0),245,90)'",
      "-c:v", "libx264", "-preset", "ultrafast", "-crf", "12", "-pix_fmt", "yuv420p",
      checkerScreen,
    ],
    "generate checkerScreen",
  );

  return { landscapeAudioFootage, silentFootage, shortFootage, checkerScreen };
}

async function testOpenFootageDecodePipe(assets) {
  const targetW = 120;
  const targetH = 200;

  // 1. fit: "cover" fills portrait frame completely (no black bars at top/bottom)
  const coverStream = openFootageDecodePipe({
    path: assets.landscapeAudioFootage,
    targetFps: 30,
    targetWidth: targetW,
    targetHeight: targetH,
    fit: "cover",
  });
  let coverFrame;
  try {
    coverFrame = await coverStream.nextFrame();
  } finally {
    await coverStream.close();
  }
  assert.ok(coverFrame && coverFrame.byteLength === targetW * targetH * 3);
  const coverTop = samplePixelRgb(coverFrame, targetW, 60, 4);
  const coverCenter = samplePixelRgb(coverFrame, targetW, 60, 100);
  assert.ok(coverTop[2] > 180 && coverTop[1] > 140, `cover top should be bright cyan, got ${JSON.stringify(coverTop)}`);
  assert.ok(coverCenter[2] > 180 && coverCenter[1] > 140, `cover center should be bright cyan, got ${JSON.stringify(coverCenter)}`);

  // 2. fit: "contain" letterboxes landscape source inside portrait frame with black bars
  const containStream = openFootageDecodePipe({
    path: assets.landscapeAudioFootage,
    targetFps: 30,
    targetWidth: targetW,
    targetHeight: targetH,
    fit: "contain",
  });
  let containFrame;
  try {
    containFrame = await containStream.nextFrame();
  } finally {
    await containStream.close();
  }
  assert.ok(containFrame && containFrame.byteLength === targetW * targetH * 3);
  const containTop = samplePixelRgb(containFrame, targetW, 60, 4);
  const containCenter = samplePixelRgb(containFrame, targetW, 60, 100);
  assert.ok(containTop[0] < 5 && containTop[1] < 5 && containTop[2] < 5, `contain top bar should be black, got ${JSON.stringify(containTop)}`);
  assert.ok(containCenter[2] > 180 && containCenter[1] > 140, `contain center should be bright cyan, got ${JSON.stringify(containCenter)}`);

  // 3. playbackRate: 2.0 produces ~half as many frames as 1.0
  const countStreamFrames = async (rate) => {
    const s = openFootageDecodePipe({
      path: assets.landscapeAudioFootage,
      targetFps: 30,
      targetWidth: 64,
      targetHeight: 64,
      playbackRate: rate,
      holdEndFrame: false,
    });
    let n = 0;
    try {
      while ((await s.nextFrame()) !== null) n += 1;
    } finally {
      await s.close();
    }
    return n;
  };
  const frames1x = await countStreamFrames(1.0);
  const frames2x = await countStreamFrames(2.0);
  assert.ok(frames1x >= 28 && frames1x <= 32, `Expected ~30 frames at 1.0x, got ${frames1x}`);
  assert.ok(frames2x >= 13 && frames2x <= 17, `Expected ~15 frames at 2.0x, got ${frames2x}`);
  assert.ok(frames2x < frames1x * 0.65, `Expected 2x rate (${frames2x}) < 0.65 * 1x (${frames1x})`);

  // 4. dim + vignette reduce brightness predictably (center dims by 50%, corners darker than center)
  const dimStream = openFootageDecodePipe({
    path: assets.landscapeAudioFootage,
    targetFps: 30,
    targetWidth: targetW,
    targetHeight: targetH,
    fit: "cover",
    dim: 0.5,
    vignette: 0.5,
  });
  let dimFrame;
  try {
    dimFrame = await dimStream.nextFrame();
  } finally {
    await dimStream.close();
  }
  assert.ok(dimFrame);
  const dimCenter = samplePixelRgb(dimFrame, targetW, 60, 100);
  const dimCorner = samplePixelRgb(dimFrame, targetW, 2, 2);
  assert.ok(
    dimCenter[2] < coverCenter[2] * 0.6 && dimCenter[2] > coverCenter[2] * 0.4,
    `Expected ~50% dimmed center B (${dimCenter[2]} vs ${coverCenter[2]})`,
  );
  assert.ok(
    dimCorner[2] < dimCenter[2] * 0.72,
    `Expected vignette corner (${dimCorner[2]}) noticeably darker than center (${dimCenter[2]})`,
  );

  // 5. holdEndFrame: true repeats last decoded frame cleanly; holdEndFrame: false returns null at EOF
  const shortHold = openFootageDecodePipe({
    path: assets.shortFootage,
    targetFps: 30,
    targetWidth: 64,
    targetHeight: 64,
    fit: "cover",
    holdEndFrame: true,
  });
  const pulledHold = [];
  try {
    for (let i = 0; i < 18; i++) {
      const f = await shortHold.nextFrame();
      assert.ok(f !== null, `holdEndFrame: true must never return null at frame ${i}`);
      pulledHold.push(f);
    }
  } finally {
    await shortHold.close();
  }
  assert.equal(pulledHold.length, 18);
  assert.equal(Buffer.compare(pulledHold[10], pulledHold[17]), 0, "Held end frames must be bit-identical");

  const shortNoHold = openFootageDecodePipe({
    path: assets.shortFootage,
    targetFps: 30,
    targetWidth: 64,
    targetHeight: 64,
    fit: "cover",
    holdEndFrame: false,
  });
  let noHoldCount = 0;
  try {
    while ((await shortNoHold.nextFrame()) !== null) noHoldCount += 1;
  } finally {
    await shortNoHold.close();
  }
  assert.ok(noHoldCount >= 7 && noHoldCount <= 11, `Expected ~9 frames without hold, got ${noHoldCount}`);

  return { frames1x, frames2x, noHoldCount, coverCenter, dimCenter, dimCorner };
}

function buildMixedThreeShotScene(assets, extra = {}) {
  return {
    schemaVersion: "2.0",
    resolution: { width: 180, height: 320 },
    fps: 30,
    safeZone: "none",
    shots: [
      {
        id: "shot-graphic",
        kind: "graphic",
        durationSec: 0.8, // 24 frames
        background: { type: "solid", rgb: [230, 110, 30] },
      },
      {
        id: "shot-footage",
        kind: "footage",
        durationSec: 0.8, // 24 frames, overlap 9
        footage: {
          path: assets.landscapeAudioFootage,
          startSec: 0.0,
          playbackRate: 1.0,
          fit: "cover",
          keepAudio: true,
          holdEndFrame: true,
          dim: 0.05,
          vignette: 0.1,
        },
        transitionIn: {
          type: "shape_portal",
          durationSec: 0.3,
          shape: "shield",
          colorRgb: [16, 185, 129],
          accentRgb: [255, 255, 255],
          centerX: 0.5,
          centerY: 0.5,
          iconStyle: "sparkle_check",
        },
      },
      {
        id: "shot-device",
        kind: "device",
        durationSec: 1.0, // 30 frames, overlap 9
        background: { type: "solid", rgb: [14, 18, 30] },
        viewport: { centerX: 0.5, centerY: 0.5, heightRatio: 0.78 },
        motion: { preset: "gentle_float", yawStartDeg: 0, yawEndDeg: 0, pitchDeg: 0, rollDeg: 0, floatAmplitude: 0 },
        screenSegment: { path: assets.checkerScreen, startSec: 0, holdEndFrame: true, keepAudio: false },
        screenDimKeyframes: [
          { timeSec: 0.0, value: 0.0, easing: "linear" },
          { timeSec: 0.4, value: 0.0, easing: "linear" },
          { timeSec: 0.8, value: 0.6, easing: "ease_out_cubic" },
        ],
        screenBlurKeyframes: [
          { timeSec: 0.0, value: 0.0, easing: "linear" },
          { timeSec: 0.4, value: 0.0, easing: "linear" },
          { timeSec: 0.8, value: 14.0, easing: "ease_out_cubic" },
        ],
        screenRedactRects: [
          { u: 0.15, v: 0.72, w: 0.7, h: 0.14, radiusUv: 0.04, rgb: [220, 40, 120] },
        ],
        transitionIn: {
          type: "circle_iris_out",
          durationSec: 0.3,
          centerX: 0.5,
          centerY: 0.5,
          colorRgb: [255, 240, 120],
        },
      },
    ],
    ...(extra.overlays ? { overlays: extra.overlays } : {}),
  };
}

async function verifyMixedMp4Output(mp4Path, timeline, label) {
  const probe = await ffprobeVideoPackets(mp4Path);
  assert.equal(probe.width, 180, `${label}: width mismatch`);
  assert.equal(probe.height, 320, `${label}: height mismatch`);
  assert.equal(probe.rFrameRate, "30/1", `${label}: rFrameRate mismatch`);
  assert.equal(probe.frameCount, timeline.outputTotalFrames, `${label}: exact frame count mismatch`);
  assert.ok(
    Math.abs(probe.durationSec - timeline.outputDurationSec) < 0.08,
    `${label}: duration ${probe.durationSec}s vs expected ${timeline.outputDurationSec}s`,
  );
  assert.equal(probe.hasAudio, true, `${label}: expected footage audio stream to be muxed`);

  const frames = await decodeAllFrames(mp4Path, 180, 320, 30);
  assert.equal(frames.length, timeline.outputTotalFrames, `${label}: decoded raw frame count mismatch`);

  // Timeline layout:
  // Shot 0 (graphic orange): output frames 0..14 pure, 15..23 shape_portal transition into Shot 1
  // Shot 1 (footage cyan): output frames 24..29 pure, 30..38 circle_iris_out transition into Shot 2
  // Shot 2 (device): output frames 39..59 (localFrame 9..29 => localSec 0.30..0.97)
  const fGraphic = frames[6];
  const fPortalOpenEarly = frames[19]; // progress=0.50: center reveals cyan footage while corner stays orange
  const fPortalMid = frames[21]; // progress=0.70: exponential portal covers ~60% of frame
  const fFootage = frames[26];
  const fIrisMid = frames[34]; // progress=0.50: circle iris covers ~50% of frame
  const fDeviceSharp = frames[40]; // localFrame 10 (0.33s): dim=0, blur=0
  const fDeviceFx = frames[56]; // localFrame 26 (0.87s): dim=0.6, blur=14

  const graphicMean = meanRgbOfBuffer(fGraphic);
  const footageMean = meanRgbOfBuffer(fFootage);
  assert.ok(graphicMean[0] > 190 && graphicMean[2] < 70, `${label}: shot 1 should be warm orange, got ${JSON.stringify(graphicMean)}`);
  assert.ok(footageMean[2] > 180 && footageMean[0] < 70, `${label}: shot 2 should be bright cyan, got ${JSON.stringify(footageMean)}`);

  // Verify shape_portal spatial geometry at p=0.50: center already reveals cyan footage while corner stays orange
  const portalCenterPx = samplePixelRgb(fPortalOpenEarly, 180, 90, 160);
  const portalCornerPx = samplePixelRgb(fPortalOpenEarly, 180, 6, 6);
  assert.ok(portalCenterPx[2] > 160 && portalCenterPx[0] < 90, `${label}: shape_portal center should reveal cyan footage, got ${JSON.stringify(portalCenterPx)}`);
  assert.ok(portalCornerPx[0] > 180 && portalCornerPx[2] < 80, `${label}: shape_portal corner should stay orange graphic, got ${JSON.stringify(portalCornerPx)}`);

  // Transition midpoints must be visually distinct from both neighboring pure shots!
  assert.ok(meanAbsFrameDiff(fPortalMid, fGraphic) > 40, `${label}: shape_portal midpoint must differ from Shot 1`);
  assert.ok(meanAbsFrameDiff(fPortalMid, fFootage) > 40, `${label}: shape_portal midpoint must differ from Shot 2`);
  assert.ok(meanAbsFrameDiff(fIrisMid, fFootage) > 25, `${label}: circle_iris_out midpoint must differ from Shot 2`);
  assert.ok(meanAbsFrameDiff(fIrisMid, fDeviceSharp) > 25, `${label}: circle_iris_out midpoint must differ from Shot 3`);

  // Shot 3 device screen FX: late frame (dim=0.6, blur=14) must be distinctly darker/smoother than early sharp frame!
  const centerCropStats = (frame) => {
    // Device screen sits near frame center (x: 65..115, y: 90..200)
    let sum = 0;
    let grad = 0;
    let cnt = 0;
    for (let y = 90; y < 200; y++) {
      for (let x = 65; x < 115; x++) {
        const i = (y * 180 + x) * 3;
        const iR = (y * 180 + (x + 1)) * 3;
        sum += frame[i] + frame[i + 1] + frame[i + 2];
        grad += Math.abs(frame[iR] - frame[i]);
        cnt += 1;
      }
    }
    return { meanLuma: sum / (cnt * 3), edgeGrad: grad / cnt };
  };
  const sharpStats = centerCropStats(fDeviceSharp);
  const fxStats = centerCropStats(fDeviceFx);
  assert.ok(
    fxStats.meanLuma < sharpStats.meanLuma * 0.78,
    `${label}: screenDim=0.6 should darken screen center (sharp=${sharpStats.meanLuma.toFixed(1)}, fx=${fxStats.meanLuma.toFixed(1)})`,
  );
  assert.ok(
    fxStats.edgeGrad < sharpStats.edgeGrad * 0.45,
    `${label}: screenBlur=14 should sharply reduce checkerboard edge gradient (sharp=${sharpStats.edgeGrad.toFixed(2)}, fx=${fxStats.edgeGrad.toFixed(2)})`,
  );

  return {
    frameCount: probe.frameCount,
    durationSec: probe.durationSec,
    sharpLuma: Number(sharpStats.meanLuma.toFixed(1)),
    fxLuma: Number(fxStats.meanLuma.toFixed(1)),
    sharpGrad: Number(sharpStats.edgeGrad.toFixed(2)),
    fxGrad: Number(fxStats.edgeGrad.toFixed(2)),
  };
}

async function testMixedPipelineCachedAndInline(assets) {
  const scene = buildMixedThreeShotScene(assets);
  const timeline = normalizeScene(scene);
  assert.equal(timeline.outputTotalFrames, 60);

  // Path A: enableStep2Cache: true (first render + Step 2 cache hit -> runStep3FromStep2File custom transition path)
  const cacheDirA = path.join(OUT_DIR, "cache-step2-on");
  const outA1 = path.join(OUT_DIR, "mixed-step2-on-1.mp4");
  const outA2 = path.join(OUT_DIR, "mixed-step2-on-2.mp4");
  const resA1 = await renderVideo({
    scene,
    outputPath: outA1,
    cacheDir: cacheDirA,
    runtime: { enableStep2Cache: true, workerCount: 2, msaaSamples: 1 },
  });
  assert.equal(resA1.step2CacheHit, false);
  assert.equal(resA1.step3Applied, true);
  const statsA1 = await verifyMixedMp4Output(outA1, timeline, "step2Cache:true (miss)");

  const resA2 = await renderVideo({
    scene,
    outputPath: outA2,
    cacheDir: cacheDirA,
    runtime: { enableStep2Cache: true, workerCount: 2, msaaSamples: 1 },
  });
  assert.equal(resA2.step2CacheHit, true, "Second render with enableStep2Cache: true must hit Step 2 cache");
  assert.equal(resA2.step3Applied, true);
  assert.equal(resA2.pass1RenderedFrames, 0);
  await verifyMixedMp4Output(outA2, timeline, "step2Cache:true (hit)");

  // Verify ZERO temp PNGs written anywhere inside cacheDirA or OUT_DIR so far
  const pngsA = await findFilesByExt(OUT_DIR, ".png");
  assert.equal(pngsA.length, 0, `Expected ZERO temp PNGs after renderVideo, found: ${pngsA.join(", ")}`);

  // Path B: enableStep2Cache: false (createInlineStep3Compositor path with 2 workers)
  const cacheDirB = path.join(OUT_DIR, "cache-step2-off");
  const outB = path.join(OUT_DIR, "mixed-step2-off.mp4");
  const resB = await renderVideo({
    scene,
    outputPath: outB,
    cacheDir: cacheDirB,
    runtime: { enableStep2Cache: false, workerCount: 2, msaaSamples: 1 },
  });
  assert.equal(resB.step2CacheHit, false);
  assert.equal(resB.step3Applied, true);
  const statsB = await verifyMixedMp4Output(outB, timeline, "step2Cache:false (inline)");

  // Path C: Silent footage-only render skips Step 1 completely (0ms 3D work) and succeeds with no audio stream!
  const silentScene = {
    schemaVersion: "2.0",
    resolution: { width: 180, height: 320 },
    fps: 30,
    shots: [
      {
        id: "silent-f",
        kind: "footage",
        durationSec: 0.5,
        footage: { path: assets.silentFootage, keepAudio: true, fit: "cover", holdEndFrame: true },
      },
    ],
  };
  const silentOut = path.join(OUT_DIR, "silent-footage-only.mp4");
  const resSilent = await renderVideo({
    scene: silentScene,
    outputPath: silentOut,
    cacheDir: path.join(OUT_DIR, "cache-silent"),
    runtime: { enableStep2Cache: true, workerCount: 2, msaaSamples: 1 },
  });
  assert.equal(resSilent.pass1RenderedFrames, 0, "Footage-only scene must render 0 Pass 1 frames");
  assert.ok(resSilent.pass1Ms < 5, `Footage-only scene must skip Step 1 (pass1Ms=${resSilent.pass1Ms})`);
  const silentInfo = await inspectMedia(silentOut);
  assert.equal(silentInfo.hasAudio, false);
  assert.equal(silentInfo.width, 180);
  assert.equal(silentInfo.height, 320);

  // Path D: Layered fastSingleCompositor worker path with screenDim/screenBlur/screenRedact
  const layeredFxScene = {
    schemaVersion: "2.0",
    resolution: { width: 180, height: 320 },
    fps: 30,
    shots: [
      {
        id: "layered-fx",
        kind: "device",
        durationSec: 0.6,
        background: { type: "solid", rgb: [12, 16, 26] },
        backgroundOrbs: [{ colorRgb: [56, 189, 248], opacity: 0.2, centerX: 0.5, centerY: 0.5, radius: 0.5, driftX: 0, driftY: 0 }],
        blurKeyframes: [{ timeSec: 0, value: 8 }, { timeSec: 0.2, value: 0 }],
        viewport: { centerX: 0.5, centerY: 0.5, heightRatio: 0.78 },
        motion: { preset: "hero_three_quarter" },
        screenSegment: { path: assets.checkerScreen, holdEndFrame: true, keepAudio: false },
        screenDimKeyframes: [{ timeSec: 0, value: 0.55 }],
        screenBlurKeyframes: [{ timeSec: 0, value: 12 }],
      },
    ],
  };
  const layeredOut = path.join(OUT_DIR, "layered-fast-single-fx.mp4");
  await renderVideo({
    scene: layeredFxScene,
    outputPath: layeredOut,
    cacheDir: path.join(OUT_DIR, "cache-layered-fx"),
    runtime: { enableStep2Cache: false, workerCount: 2, msaaSamples: 1 },
  });
  const layeredFrames = await decodeAllFrames(layeredOut, 180, 320, 30);
  assert.equal(layeredFrames.length, 18);
  // Frame 14 runs on fastSingleCompositor (blurKeyframes=0); screen must still be dimmed & blurred!
  const lateLayered = layeredFrames[14];
  let sumG = 0;
  let grad = 0;
  let cnt = 0;
  for (let y = 100; y < 200; y++) {
    for (let x = 68; x < 112; x++) {
      const i = (y * 180 + x) * 3;
      sumG += lateLayered[i + 1];
      grad += Math.abs(lateLayered[i + 3] - lateLayered[i]);
      cnt++;
    }
  }
  assert.ok(grad / cnt < 10, `fastSingleCompositor must apply screenBlurPx=12 (got edge grad ${(grad / cnt).toFixed(2)})`);
  assert.ok(sumG / cnt < 110, `fastSingleCompositor must apply screenDim=0.55 (got mean G ${(sumG / cnt).toFixed(1)})`);

  // Still zero temp PNGs from any renderVideo call!
  assert.equal((await findFilesByExt(OUT_DIR, ".png")).length, 0, "Zero temp PNGs allowed from renderVideo");

  return { statsA1, statsB };
}

async function testPreviewAndContactSheet(assets) {
  const mixedScene = buildMixedThreeShotScene(assets);

  // 1. renderPreview on footage shot (frameIndex 26 is inside shot-footage) -> pass1Ms === 0
  const footagePreviewPng = path.join(OUT_DIR, "preview-footage.png");
  const prevFootage = await renderPreview({
    scene: mixedScene,
    outputPath: footagePreviewPng,
    frameIndex: 26,
    transparent: false,
    runtime: { msaaSamples: 1 },
  });
  assert.equal(prevFootage.pass1Ms, 0, "Footage preview must skip Pass 1");
  assert.equal(prevFootage.width, 180);
  assert.equal(prevFootage.height, 320);
  assert.ok((await stat(footagePreviewPng)).size > 500);

  // 2. renderPreview on device shot WITH screen FX vs WITHOUT screen FX + mock overlaySession context check
  const capturedPreviewContexts = [];
  const mockPreviewOverlay = {
    width: 180,
    height: 320,
    renderFrameRgba(timeSec, screenContexts) {
      capturedPreviewContexts.push({ timeSec, screenContexts });
      return null;
    },
  };
  const deviceFxPng = path.join(OUT_DIR, "preview-device-fx.png");
  await renderPreview({
    scene: mixedScene,
    outputPath: deviceFxPng,
    frameIndex: 56, // late shot-device where screenDim=0.6 & screenBlur=14
    transparent: false,
    overlaySession: mockPreviewOverlay,
    runtime: { msaaSamples: 1 },
  });
  assert.equal(capturedPreviewContexts.length, 1);
  const pCtx = capturedPreviewContexts[0].screenContexts?.[0];
  assert.ok(pCtx, "renderPreview must pass screenContexts to overlaySession.renderFrameRgba");
  assert.equal(pCtx.deviceId, "primary");
  assert.equal(pCtx.visible, true);
  assert.equal(pCtx.homographyPxToUv.length, 9);
  assert.ok(invertMat3RowMajor(pCtx.homographyPxToUv) !== null, "Preview homographyPxToUv must be invertible");
  assert.ok(pCtx.screenRgb && pCtx.screenWidth > 0 && pCtx.screenHeight > 0);
  const previewRawStdDev = computeLumaStdDevRgb(pCtx.screenRgb);
  assert.ok(previewRawStdDev > 75, `Preview context screenRgb must remain raw/unblurred (stdDev=${previewRawStdDev.toFixed(2)})`);
  const refPreviewRaw = await decodeFirstRawScreenFrame(assets.checkerScreen, pCtx.screenWidth, pCtx.screenHeight, 30);
  assert.ok(refPreviewRaw && meanAbsFrameDiff(pCtx.screenRgb, refPreviewRaw) < 1.0, "Preview context screenRgb must match raw unblurred/undimmed screen frame");

  // Compare preview PNG WITH screen FX vs WITHOUT screen FX
  const noFxScene = structuredClone(mixedScene);
  delete noFxScene.shots[2].screenDimKeyframes;
  delete noFxScene.shots[2].screenBlurKeyframes;
  delete noFxScene.shots[2].screenRedactRects;
  const deviceCleanPng = path.join(OUT_DIR, "preview-device-clean.png");
  await renderPreview({
    scene: noFxScene,
    outputPath: deviceCleanPng,
    frameIndex: 56,
    transparent: false,
    runtime: { msaaSamples: 1 },
  });
  const fxRaw = (await decodeAllFrames(deviceFxPng, 180, 320, 30))[0];
  const cleanRaw = (await decodeAllFrames(deviceCleanPng, 180, 320, 30))[0];
  assert.ok(meanAbsFrameDiff(fxRaw, cleanRaw) > 8, "renderPreview must visibly apply screenDim/screenBlur/screenRedactRects");

  // 3. renderContactSheet spanning all 3 shots (graphic + footage + device with screen FX)
  const sheetPng = path.join(OUT_DIR, "contact-sheet-mixed.png");
  const sheetRes = await renderContactSheet({
    scene: mixedScene,
    outputPath: sheetPng,
    cols: 3,
    rows: 2,
    cellWidth: 120,
    gapPx: 4,
    runtime: { msaaSamples: 1 },
  });
  assert.equal(sheetRes.sampledFrameIndices.length, 6);
  assert.ok((await stat(sheetPng)).size > 2000);
  const sheetInfo = await inspectMedia(sheetPng);
  assert.equal(sheetInfo.width, sheetRes.width);
  assert.equal(sheetInfo.height, sheetRes.height);

  return { previewRawStdDev: Number(previewRawStdDev.toFixed(2)), sheetSize: `${sheetRes.width}x${sheetRes.height}` };
}

async function testScreenContextsThroughInlineAndRenderVideo(assets) {
  // Part 1: Direct InlineStep3Compositor unit test with mock overlaySession + custom transition
  const unitScene = {
    schemaVersion: "2.0",
    resolution: { width: 64, height: 64 },
    fps: 20,
    shots: [
      { id: "s1", kind: "graphic", durationSec: 0.5, background: { type: "solid", rgb: [20, 40, 80] } }, // 10 frames
      {
        id: "s2",
        kind: "device",
        durationSec: 0.5, // 10 frames, overlap 4
        transitionIn: { type: "whip_pan", durationSec: 0.2, direction: "left" },
      },
    ],
  };
  const unitTimeline = normalizeScene(unitScene);
  assert.equal(unitTimeline.outputTotalFrames, 16);

  const writtenFrames = [];
  const fakeEncoder = {
    async writeFrame(rgb24) {
      writtenFrames.push(Uint8Array.from(rgb24));
    },
    async finish() {},
    async abort() {},
  };

  const unitCalls = [];
  const mockOverlaySession = {
    width: 64,
    height: 64,
    renderFrameRgba(timeSec, screenContexts) {
      unitCalls.push({ timeSec, screenContexts });
      return null;
    },
  };

  const compositor = await createInlineStep3Compositor({
    timeline: unitTimeline,
    encoder: fakeEncoder,
    overlaySession: mockOverlaySession,
  });

  const fakeScreenRgb = new Uint8Array(16 * 16 * 3);
  for (let i = 0; i < fakeScreenRgb.length; i += 3) {
    const px = (i / 3) & 1;
    fakeScreenRgb[i] = px ? 250 : 10;
    fakeScreenRgb[i + 1] = px ? 250 : 10;
    fakeScreenRgb[i + 2] = px ? 250 : 10;
  }
  const fakeH = [1 / 64, 0, 0, 0, 1 / 64, 0, 0, 0, 1];
  const frameA = new Uint8Array(64 * 64 * 3).fill(30);
  const frameB = new Uint8Array(64 * 64 * 3).fill(210);

  for (let lf = 0; lf < 10; lf++) {
    await compositor.pushShotFrame(0, lf, frameA);
  }
  for (let lf = 0; lf < 10; lf++) {
    await compositor.pushShotFrame(1, lf, frameB, [
      {
        deviceId: "primary",
        homographyPxToUv: fakeH,
        visible: true,
        screenRgb: fakeScreenRgb,
        screenWidth: 16,
        screenHeight: 16,
      },
    ]);
  }
  assert.equal(compositor.outputFramesWritten, unitTimeline.outputTotalFrames);
  assert.equal(writtenFrames.length, unitTimeline.outputTotalFrames);
  assert.equal(unitCalls.length, unitTimeline.outputTotalFrames);
  // Check exact output timestamp invariant at every frame
  for (let k = 0; k < unitCalls.length; k++) {
    assert.ok(Math.abs(unitCalls[k].timeSec - k / 20) < 1e-9, `Timestamp mismatch at frame ${k}`);
  }
  // Shot 2 starts at output frame 6; frames 6..15 must have received the exact screenContexts
  for (let k = 6; k < 16; k++) {
    const ctx = unitCalls[k].screenContexts?.[0];
    assert.ok(ctx, `Expected screenContexts at output frame ${k}`);
    assert.equal(ctx.deviceId, "primary");
    assert.equal(ctx.visible, true);
    assert.deepEqual(ctx.homographyPxToUv, fakeH);
    assert.equal(ctx.screenRgb, fakeScreenRgb);
  }

  // Part 2: Full end-to-end renderVideo with ui_popout overlay + heavy screenBlur/screenDim + enableStep2Cache:true
  // Verifies renderer automatically bypasses Step 2 file shortcut and forwards RAW unblurred screenRgb + valid Pass 1 homography!
  const popoutScene = {
    schemaVersion: "2.0",
    resolution: { width: 180, height: 320 },
    fps: 30,
    safeZone: "none",
    shots: [
      {
        id: "pop-device",
        kind: "device",
        durationSec: 0.4, // 12 frames
        background: { type: "solid", rgb: [12, 16, 24] },
        viewport: { centerX: 0.5, centerY: 0.5, heightRatio: 0.78 },
        motion: { preset: "hero_three_quarter" },
        screenSegment: { path: assets.checkerScreen, startSec: 0, holdEndFrame: true, keepAudio: false },
        screenDimKeyframes: [{ timeSec: 0, value: 0.65 }],
        screenBlurKeyframes: [{ timeSec: 0, value: 16 }],
        screenRedactRects: [{ u: 0.1, v: 0.1, w: 0.8, h: 0.2, radiusUv: 0.02, rgb: [200, 200, 210] }],
      },
    ],
    overlays: [
      {
        id: "pop1",
        kind: "ui_popout",
        shotId: "pop-device",
        deviceId: "primary",
        uiPopout: {
          sourceUvRect: [0.1, 0.25, 0.8, 0.3],
          mode: "perspective_match",
          popScale: 1.18,
        },
      },
    ],
  };

  const renderVideoCalls = [];
  const spyOverlaySession = {
    width: 180,
    height: 320,
    renderFrameRgba(timeSec, screenContexts) {
      renderVideoCalls.push({
        timeSec,
        contexts: screenContexts ? screenContexts.map((c) => ({ ...c, screenRgb: c.screenRgb ? Uint8Array.from(c.screenRgb) : undefined })) : undefined,
      });
      return null;
    },
  };

  const popOutMp4 = path.join(OUT_DIR, "popout-screen-context.mp4");
  const popRes = await renderVideo({
    scene: popoutScene,
    outputPath: popOutMp4,
    cacheDir: path.join(OUT_DIR, "cache-popout"),
    overlaySession: spyOverlaySession,
    runtime: { enableStep2Cache: true, workerCount: 2, msaaSamples: 1 },
  });
  assert.equal(popRes.step2CacheHit, false, "Screen-aware overlays must bypass Step 2-only file cache");
  assert.equal(popRes.step3Applied, true);
  assert.equal(renderVideoCalls.length, 12, "Expected 12 overlay calls for 12-frame video");

  let minRawStdDev = Number.POSITIVE_INFINITY;
  const firstCtx = renderVideoCalls[0].contexts?.[0];
  assert.ok(firstCtx && firstCtx.screenWidth > 0 && firstCtx.screenHeight > 0);
  const refVideoRaw = await decodeFirstRawScreenFrame(assets.checkerScreen, firstCtx.screenWidth, firstCtx.screenHeight, 30);
  assert.ok(refVideoRaw, "Expected reference raw screen frame");

  for (let f = 0; f < renderVideoCalls.length; f++) {
    const call = renderVideoCalls[f];
    assert.ok(Math.abs(call.timeSec - f / 30) < 1e-9, `Frame ${f} timeSec mismatch`);
    const ctx = call.contexts?.[0];
    assert.ok(ctx, `Frame ${f} missing OverlayScreenContext`);
    assert.equal(ctx.deviceId, "primary");
    assert.equal(ctx.visible, true);
    assert.equal(ctx.homographyPxToUv.length, 9);
    assert.ok(invertMat3RowMajor(ctx.homographyPxToUv) !== null, `Frame ${f} homographyPxToUv must be invertible`);
    assert.ok(ctx.screenRgb && ctx.screenWidth > 0 && ctx.screenHeight > 0, `Frame ${f} missing screenRgb`);
    // Verify screenRgb is the RAW unblurred, undimmed, unredacted checkerboard,
    // NOT blurred by screenBlurKeyframes=16, dimmed by screenDimKeyframes=0.65, or painted with screenRedactRects!
    const stdDev = computeLumaStdDevRgb(ctx.screenRgb);
    minRawStdDev = Math.min(minRawStdDev, stdDev);
    assert.ok(stdDev > 75, `Frame ${f} screenRgb appears blurred/dimmed (stdDev=${stdDev.toFixed(2)}, expected > 75)`);
    assert.ok(meanAbsFrameDiff(ctx.screenRgb, refVideoRaw) < 1.0, `Frame ${f} screenRgb must match raw unblurred/undimmed screen frame`);
  }

  // Meanwhile, confirm the actual rendered video pixels on the phone screen ARE blurred & dimmed!
  const popFrames = await decodeAllFrames(popOutMp4, 180, 320, 30);
  const midPop = popFrames[6];
  let screenGrad = 0;
  let screenLuma = 0;
  let screenPx = 0;
  for (let y = 110; y < 210; y++) {
    for (let x = 70; x < 110; x++) {
      const i = (y * 180 + x) * 3;
      screenLuma += (midPop[i] + midPop[i + 1] + midPop[i + 2]) / 3;
      screenGrad += Math.abs(midPop[i + 3] - midPop[i]);
      screenPx += 1;
    }
  }
  assert.ok(screenGrad / screenPx < 8, `Rendered phone screen must be blurred (grad=${(screenGrad / screenPx).toFixed(2)})`);
  assert.ok(screenLuma / screenPx < 105, `Rendered phone screen must be dimmed (luma=${(screenLuma / screenPx).toFixed(1)})`);

  // Part 3: Verify single-threaded path (workerCount: 1) + screenUv overlay detection (tap_ripple)
  const stCalls = [];
  const stScene = {
    schemaVersion: "2.0",
    resolution: { width: 180, height: 320 },
    fps: 30,
    safeZone: "none",
    shots: [
      {
        id: "st-device",
        kind: "device",
        durationSec: 0.2, // 6 frames
        background: { type: "solid", rgb: [12, 16, 24] },
        viewport: { centerX: 0.5, centerY: 0.5, heightRatio: 0.78 },
        motion: { preset: "hero_three_quarter" },
        screenSegment: { path: assets.checkerScreen, startSec: 0, holdEndFrame: true, keepAudio: false },
        screenDimKeyframes: [{ timeSec: 0, value: 0.5 }],
        screenBlurKeyframes: [{ timeSec: 0, value: 12 }],
      },
    ],
    overlays: [
      {
        id: "tap1",
        kind: "tap_ripple",
        shotId: "st-device",
        screenUv: [0.5, 0.5],
        deviceId: "primary",
      },
    ],
  };
  const stOutMp4 = path.join(OUT_DIR, "screen-uv-single-thread.mp4");
  const stRes = await renderVideo({
    scene: stScene,
    outputPath: stOutMp4,
    cacheDir: path.join(OUT_DIR, "cache-st"),
    overlaySession: {
      width: 180,
      height: 320,
      renderFrameRgba(timeSec, screenContexts) {
        stCalls.push({ timeSec, count: screenContexts?.length ?? 0, visible: screenContexts?.[0]?.visible ?? false });
        return null;
      },
    },
    runtime: { enableStep2Cache: true, workerCount: 1, msaaSamples: 1 },
  });
  assert.equal(stRes.step2CacheHit, false, "screenUv overlay must bypass Step 2 file cache");
  assert.equal(stCalls.length, 6);
  for (const c of stCalls) {
    assert.equal(c.count, 1);
    assert.equal(c.visible, true);
  }

  return {
    unitCalls: unitCalls.length,
    renderVideoCalls: renderVideoCalls.length,
    singleThreadScreenUvCalls: stCalls.length,
    minRawScreenStdDev: Number(minRawStdDev.toFixed(2)),
    renderedBlurredScreenGrad: Number((screenGrad / screenPx).toFixed(2)),
    renderedDimmedScreenLuma: Number((screenLuma / screenPx).toFixed(1)),
  };
}

async function testPerceptualScreenScrimEndToEnd(assets) {
  assert.equal(typeof buildFootageDecodeArgs, "function", "buildFootageDecodeArgs must be re-exported from dist/index.js");

  const buildScrimScene = (extraShot = {}) => ({
    schemaVersion: "2.0",
    resolution: { width: 180, height: 320 },
    fps: 30,
    safeZone: "none",
    shots: [
      {
        id: "scrim-device",
        kind: "device",
        durationSec: 0.6, // 18 frames
        background: { type: "solid", rgb: [240, 244, 250] },
        viewport: { centerX: 0.5, centerY: 0.5, heightRatio: 0.78 },
        motion: { preset: "gentle_float", yawStartDeg: 28, yawEndDeg: 28, pitchDeg: 0, rollDeg: 0, floatAmplitude: 0 },
        screenSegment: { path: assets.checkerScreen, startSec: 0, holdEndFrame: true, keepAudio: false },
        screenScrimKeyframes: [
          { timeSec: 0.0, value: 0.0, easing: "linear" },
          { timeSec: 0.2, value: 0.0, easing: "linear" },
          { timeSec: 0.5, value: 0.75, easing: "ease_out_cubic" },
        ],
        screenScrimRgb: [0, 0, 0],
        ...extraShot,
      },
    ],
  });

  const baseScrimScene = buildScrimScene();
  const scrimCheckpoints = await projectSceneCheckpoints(normalizeScene(baseScrimScene));
  const scrBox = scrimCheckpoints[0].screenBbox;
  assert.ok(scrBox.width > 40 && scrBox.height > 100, `Expected visible screenBbox, got ${JSON.stringify(scrBox)}`);
  const scrX0 = Math.round(scrBox.x + scrBox.width * 0.25);
  const scrX1 = Math.round(scrBox.x + scrBox.width * 0.75);
  const scrY0 = Math.round(scrBox.y + scrBox.height * 0.25);
  const scrY1 = Math.round(scrBox.y + scrBox.height * 0.75);

  const measureScreenAndBorder = (frame) => {
    let screenSum = 0;
    let screenCnt = 0;
    for (let y = scrY0; y < scrY1; y++) {
      for (let x = scrX0; x < scrX1; x++) {
        const i = (y * 180 + x) * 3;
        screenSum += (frame[i] + frame[i + 1] + frame[i + 2]) / 3;
        screenCnt++;
      }
    }
    let bgSum = 0;
    let bgCnt = 0;
    for (let y = 6; y < 24; y++) {
      for (let x = 6; x < 174; x++) {
        const i = (y * 180 + x) * 3;
        bgSum += (frame[i] + frame[i + 1] + frame[i + 2]) / 3;
        bgCnt++;
      }
    }
    return { screenLuma: screenSum / screenCnt, bgLuma: bgSum / bgCnt };
  };

  // 1. Parallel worker path (workerCount: 2)
  const workerOut = path.join(OUT_DIR, "scrim-workers.mp4");
  await renderVideo({
    scene: baseScrimScene,
    outputPath: workerOut,
    cacheDir: path.join(OUT_DIR, "cache-scrim-workers"),
    runtime: { enableStep2Cache: false, workerCount: 2, msaaSamples: 1 },
  });
  const workerFrames = await decodeAllFrames(workerOut, 180, 320, 30);
  assert.equal(workerFrames.length, 18);
  const earlyW = measureScreenAndBorder(workerFrames[1]);
  const lateW = measureScreenAndBorder(workerFrames[16]);
  assert.ok(
    lateW.screenLuma < earlyW.screenLuma * 0.42,
    `Worker screenScrim=0.75 must perceptually darken screen (early=${earlyW.screenLuma.toFixed(1)}, late=${lateW.screenLuma.toFixed(1)})`,
  );
  assert.ok(
    Math.abs(lateW.bgLuma - earlyW.bgLuma) < 2.0,
    `Non-screen background/bezel must stay invariant under screenScrim (early=${earlyW.bgLuma.toFixed(1)}, late=${lateW.bgLuma.toFixed(1)})`,
  );

  // Check exposed 3D titanium body/chassis pixels strictly OUTSIDE screenBbox (with 3px H.264 margin)
  let bezelDiffSum = 0;
  let bezelPx = 0;
  for (let y = 25; y < 295; y++) {
    for (let x = 20; x < 160; x++) {
      const insideScreenMargin =
        x >= scrBox.x - 3 &&
        x <= scrBox.x + scrBox.width + 3 &&
        y >= scrBox.y - 3 &&
        y <= scrBox.y + scrBox.height + 3;
      if (insideScreenMargin) continue;
      const i = (y * 180 + x) * 3;
      const eLuma = (workerFrames[1][i] + workerFrames[1][i + 1] + workerFrames[1][i + 2]) / 3;
      if (eLuma < 120) {
        bezelDiffSum +=
          Math.abs(workerFrames[16][i] - workerFrames[1][i]) +
          Math.abs(workerFrames[16][i + 1] - workerFrames[1][i + 1]) +
          Math.abs(workerFrames[16][i + 2] - workerFrames[1][i + 2]);
        bezelPx++;
      }
    }
  }
  assert.ok(bezelPx > 100, `Expected exposed dark titanium body/bezel pixels outside screenBbox, got ${bezelPx}`);
  assert.ok(
    bezelDiffSum / (bezelPx * 3) < 5.0,
    `Device body/bezel pixels in H.264 MP4 must remain crisp & untouched by screenScrim (avgDiff=${(bezelDiffSum / (bezelPx * 3)).toFixed(2)}, px=${bezelPx})`,
  );

  // 1b. Single-threaded stateful VideoCompositor path (workerCount: 1)
  const singleOut = path.join(OUT_DIR, "scrim-single-thread.mp4");
  await renderVideo({
    scene: baseScrimScene,
    outputPath: singleOut,
    cacheDir: path.join(OUT_DIR, "cache-scrim-st"),
    runtime: { enableStep2Cache: false, workerCount: 1, msaaSamples: 1 },
  });
  const singleFrames = await decodeAllFrames(singleOut, 180, 320, 30);
  const lateS = measureScreenAndBorder(singleFrames[16]);
  assert.ok(
    lateS.screenLuma < earlyW.screenLuma * 0.42,
    `Single-threaded VideoCompositor must apply screenScrim=0.75 (late=${lateS.screenLuma.toFixed(1)} vs early=${earlyW.screenLuma.toFixed(1)})`,
  );

  // 1c. Lossless renderPreview comparison proves BIT-FOR-BIT zero diff on all 3D body/bezel pixels!
  const prevEarlyPng = path.join(OUT_DIR, "preview-scrim-early.png");
  const prevLatePng = path.join(OUT_DIR, "preview-scrim-late.png");
  await renderPreview({ scene: baseScrimScene, outputPath: prevEarlyPng, frameIndex: 1, transparent: false, runtime: { msaaSamples: 1 } });
  await renderPreview({ scene: baseScrimScene, outputPath: prevLatePng, frameIndex: 16, transparent: false, runtime: { msaaSamples: 1 } });
  const prevEarlyRgb = (await decodeAllFrames(prevEarlyPng, 180, 320, 30))[0];
  const prevLateRgb = (await decodeAllFrames(prevLatePng, 180, 320, 30))[0];
  let losslessBezelMaxDiff = 0;
  let losslessBezelPx = 0;
  for (let y = 25; y < 295; y++) {
    for (let x = 20; x < 160; x++) {
      const insideScreenMargin =
        x >= scrBox.x - 3 &&
        x <= scrBox.x + scrBox.width + 3 &&
        y >= scrBox.y - 3 &&
        y <= scrBox.y + scrBox.height + 3;
      if (insideScreenMargin) continue;
      const i = (y * 180 + x) * 3;
      if ((prevEarlyRgb[i] + prevEarlyRgb[i + 1] + prevEarlyRgb[i + 2]) / 3 < 120) {
        const d = Math.max(
          Math.abs(prevLateRgb[i] - prevEarlyRgb[i]),
          Math.abs(prevLateRgb[i + 1] - prevEarlyRgb[i + 1]),
          Math.abs(prevLateRgb[i + 2] - prevEarlyRgb[i + 2]),
        );
        if (d > losslessBezelMaxDiff) losslessBezelMaxDiff = d;
        losslessBezelPx++;
      }
    }
  }
  assert.ok(losslessBezelPx > 100);
  assert.equal(losslessBezelMaxDiff, 0, `Lossless body/bezel pixels must be bit-identical under screenScrim (maxDiff=${losslessBezelMaxDiff})`);

  // 2. Layered fastSingleCompositor worker path with screenScrimKeyframes
  const layeredOut = path.join(OUT_DIR, "scrim-layered-fast.mp4");
  await renderVideo({
    scene: buildScrimScene({
      backgroundOrbs: [{ colorRgb: [56, 189, 248], opacity: 0.15, centerX: 0.5, centerY: 0.5, radius: 0.5, driftX: 0, driftY: 0 }],
      blurKeyframes: [{ timeSec: 0, value: 4 }, { timeSec: 0.15, value: 0 }],
    }),
    outputPath: layeredOut,
    cacheDir: path.join(OUT_DIR, "cache-scrim-layered"),
    runtime: { enableStep2Cache: false, workerCount: 2, msaaSamples: 1 },
  });
  const layeredFrames = await decodeAllFrames(layeredOut, 180, 320, 30);
  const lateL = measureScreenAndBorder(layeredFrames[16]);
  assert.ok(
    lateL.screenLuma < earlyW.screenLuma * 0.42,
    `fastSingleCompositor must apply screenScrim=0.75 (late=${lateL.screenLuma.toFixed(1)} vs early=${earlyW.screenLuma.toFixed(1)})`,
  );

  // 3. Stateless preview path (composite_pass2_frame_v2) with tinted screenScrimRgb
  const tintedPreviewPng = path.join(OUT_DIR, "preview-scrim-tinted.png");
  await renderPreview({
    scene: buildScrimScene({ screenScrimRgb: [20, 40, 220] }),
    outputPath: tintedPreviewPng,
    frameIndex: 16,
    transparent: false,
    runtime: { msaaSamples: 1 },
  });
  const tintedFrame = (await decodeAllFrames(tintedPreviewPng, 180, 320, 30))[0];
  let sumR = 0;
  let sumB = 0;
  let cnt = 0;
  for (let y = scrY0; y < scrY1; y++) {
    for (let x = scrX0; x < scrX1; x++) {
      const i = (y * 180 + x) * 3;
      sumR += tintedFrame[i];
      sumB += tintedFrame[i + 2];
      cnt++;
    }
  }
  assert.ok(
    sumB / cnt > sumR / cnt + 85,
    `Tinted screenScrimRgb=[20,40,220] must push screen strongly blue (R=${(sumR / cnt).toFixed(1)}, B=${(sumB / cnt).toFixed(1)})`,
  );

  return {
    earlyScreenLuma: Number(earlyW.screenLuma.toFixed(1)),
    lateWorkerScreenLuma: Number(lateW.screenLuma.toFixed(1)),
    lateLayeredScreenLuma: Number(lateL.screenLuma.toFixed(1)),
    tintedMeanR: Number((sumR / cnt).toFixed(1)),
    tintedMeanB: Number((sumB / cnt).toFixed(1)),
  };
}

async function testClipToShotTransitionEndToEnd(assetsDir) {
  // Generate a wide solid-white logo PNG (500x200, aspect 2.5:1) centered on a 360x360 frame
  // (maxWidthRatio: 0.95 -> rendered 342x137px, spanning x=9..351, y=111..248).
  // At transition midpoint (progress=0.50 exact: localFrame=5 of 11 overlap frames), the
  // circle_iris_out radius on 360x360 is ~160px from center (180,180), so:
  // - center (180,180) (dist 0px) reveals the white logo INSIDE the circle;
  // - early transition (progress=0.333, radius ~45px) keeps (90,180) (deep inside logo, outside circle) 100% blue fromRgb24;
  // - midpoint (progress=0.50, radius ~160px) keeps (14,180) (inside logo bbox, outside circle) & corner (20,20) 100% fromRgb24!
  const logoPngPath = path.join(assetsDir, "clip-test-logo.png");
  runFfmpegSync(
    ["-y", "-v", "error", "-f", "lavfi", "-i", "color=c=white:s=500x200:d=0.1", "-frames:v", "1", logoPngPath],
    "generate clipTestLogo",
  );

  const clipScene = {
    schemaVersion: "2.0",
    resolution: { width: 360, height: 360 },
    fps: 30,
    safeZone: "none",
    edgeScrims: [{ position: "bottom", colorRgb: [0, 0, 0], opacity: 0.35, heightRatio: 0.18 }],
    shots: [
      {
        id: "act-from",
        kind: "graphic",
        durationSec: 1.0, // 30 frames
        background: { type: "solid", rgb: [20, 60, 210] }, // pure blue
      },
      {
        id: "act-to",
        kind: "graphic",
        durationSec: 1.0, // 30 frames, overlap 11 (Math.round(0.37 * 30) = 11 <= floor(30*0.45)=13) -> outputStartFrame = 19
        background: { type: "solid", rgb: [210, 40, 110] },
        transitionIn: {
          type: "circle_iris_out",
          durationSec: 0.37,
          centerX: 0.5,
          centerY: 0.5,
          ringWidthPx: 0,
        },
      },
    ],
    overlays: [
      {
        id: "act-to-logo",
        kind: "logo",
        shotId: "act-to",
        imagePath: logoPngPath,
        anchor: { xRatio: 0.5, yRatio: 0.5 },
        maxWidthRatio: 0.95,
        maxHeightPx: 420,
        enterAnimation: "none",
        exitAnimation: "none",
        clipToShotTransition: true,
      },
    ],
  };

  const timeline = normalizeScene(clipScene);
  assert.equal(timeline.shots[1].transitionIn.overlapFrames, 11);
  assert.equal(timeline.outputTotalFrames, 49);

  const verifyClippedVideo = async (mp4Path, label) => {
    const frames = await decodeAllFrames(mp4Path, 360, 360, 30);
    assert.equal(frames.length, 49, `${label}: expected 49 output frames`);

    // Shot 2 overlap frames: output frames 19..29 (localFrame 0..10).
    // - outputFrame 22 (localFrame 3): progress = 4/12 = 0.333 -> radius ~45px
    // - outputFrame 24 (localFrame 5): progress = 6/12 = 0.500 EXACT -> radius ~160px
    const fEarly = frames[22];
    const fMid = frames[24];

    const earlyCenterPx = samplePixelRgb(fEarly, 360, 180, 180);
    const earlyOutsideLogoPx = samplePixelRgb(fEarly, 360, 90, 180); // dist 90 > 45px, deep inside white logo bbox!
    assert.ok(
      earlyCenterPx[0] > 230 && earlyCenterPx[1] > 230 && earlyCenterPx[2] > 230,
      `${label}: t=0.33 center inside circle must reveal white logo, got ${JSON.stringify(earlyCenterPx)}`,
    );
    assert.ok(
      earlyOutsideLogoPx[2] > 180 && earlyOutsideLogoPx[0] < 45 && earlyOutsideLogoPx[1] < 85,
      `${label}: t=0.33 pixel (90,180) inside logo bbox but outside circle must stay 100% blue fromRgb24, got ${JSON.stringify(earlyOutsideLogoPx)}`,
    );

    const midCenterPx = samplePixelRgb(fMid, 360, 180, 180);
    const midEdgeLogoPx = samplePixelRgb(fMid, 360, 14, 180); // dist 166 > 160px, inside logo bbox (x=9..351), outside circle!
    const midCornerPx = samplePixelRgb(fMid, 360, 20, 20); // dist 226 > 160px
    assert.ok(
      midCenterPx[0] > 230 && midCenterPx[1] > 230 && midCenterPx[2] > 230,
      `${label}: t=0.50 center inside circle must reveal white logo, got ${JSON.stringify(midCenterPx)}`,
    );
    assert.ok(
      midEdgeLogoPx[2] > 180 && midEdgeLogoPx[0] < 45 && midEdgeLogoPx[1] < 85,
      `${label}: t=0.50 pixel (14,180) inside logo bbox but OUTSIDE circle must stay 100% blue fromRgb24, got ${JSON.stringify(midEdgeLogoPx)}`,
    );
    assert.ok(
      midCornerPx[2] > 180 && midCornerPx[0] < 45,
      `${label}: t=0.50 corner outside circle must stay 100% blue fromRgb24, got ${JSON.stringify(midCornerPx)}`,
    );

    // After transition finishes (outputFrame 36), full logo spans (14,180), (90,180), (180,180) as white
    const fPost = frames[36];
    const postLeftLogoPx = samplePixelRgb(fPost, 360, 14, 180);
    const postMidLogoPx = samplePixelRgb(fPost, 360, 90, 180);
    assert.ok(
      postLeftLogoPx[0] > 230 && postLeftLogoPx[1] > 230 && postLeftLogoPx[2] > 230,
      `${label}: post-transition logo pixel (14,180) must be white, got ${JSON.stringify(postLeftLogoPx)}`,
    );
    assert.ok(
      postMidLogoPx[0] > 230 && postMidLogoPx[1] > 230 && postMidLogoPx[2] > 230,
      `${label}: post-transition logo pixel (90,180) must be white, got ${JSON.stringify(postMidLogoPx)}`,
    );

    // Verify bottom edgeScrim (opacity 0.35 on magenta [210,40,110]) is applied ONCE (not doubled!):
    // Single pass at bottom edge y=354: R ~ 210 * (1 - 0.32) ~ 142; double pass would drop R to ~ 96!
    const bottomEdgePx = samplePixelRgb(fPost, 360, 180, 354);
    assert.ok(
      bottomEdgePx[0] > 125 && bottomEdgePx[0] < 175,
      `${label}: edgeScrim must be applied once (not doubled!), got bottom pixel ${JSON.stringify(bottomEdgePx)}`,
    );

    return { earlyCenterPx, earlyOutsideLogoPx, midCenterPx, midEdgeLogoPx, postLeftLogoPx, bottomEdgePx };
  };

  // Path 1: enableStep2Cache: true (runStep3FromStep2File custom transition path)
  const cachedMp4 = path.join(OUT_DIR, "clip-transition-step2-on.mp4");
  const cacheDirOn = path.join(OUT_DIR, "cache-clip-on");
  await renderVideo({
    scene: clipScene,
    outputPath: cachedMp4,
    cacheDir: cacheDirOn,
    runtime: { enableStep2Cache: true, workerCount: 2, msaaSamples: 1 },
  });
  const cachedStats = await verifyClippedVideo(cachedMp4, "clipToShotTransition (step2Cache:true)");

  // Path 2: enableStep2Cache: false (createInlineStep3Compositor direct path)
  const inlineMp4 = path.join(OUT_DIR, "clip-transition-step2-off.mp4");
  await renderVideo({
    scene: clipScene,
    outputPath: inlineMp4,
    cacheDir: path.join(OUT_DIR, "cache-clip-off"),
    runtime: { enableStep2Cache: false, workerCount: 2, msaaSamples: 1 },
  });
  const inlineStats = await verifyClippedVideo(inlineMp4, "clipToShotTransition (step2Cache:false)");

  // Verify zero temp PNGs inside Step 2 cache directory
  assert.equal((await findFilesByExt(cacheDirOn, ".png")).length, 0, "Zero temp PNGs allowed in cache dir");

  return { cachedStats, inlineStats };
}

async function main() {
  await rm(OUT_DIR, { recursive: true, force: true });
  await mkdir(OUT_DIR, { recursive: true });
  const assetsDir = path.join(OUT_DIR, "assets");
  await mkdir(assetsDir, { recursive: true });

  try {
    const assets = generateSyntheticAssets(assetsDir);
    const footagePipeReport = await testOpenFootageDecodePipe(assets);
    const mixedReport = await testMixedPipelineCachedAndInline(assets);
    const previewReport = await testPreviewAndContactSheet(assets);
    const contextReport = await testScreenContextsThroughInlineAndRenderVideo(assets);
    const scrimReport = await testPerceptualScreenScrimEndToEnd(assets);
    const clipTransitionReport = await testClipToShotTransitionEndToEnd(assetsDir);

    console.log(
      JSON.stringify(
        {
          ok: true,
          suite: "v3-pipeline",
          footagePipeReport,
          mixedReport,
          previewReport,
          contextReport,
          scrimReport,
          clipTransitionReport,
        },
        null,
        2,
      ),
    );
  } finally {
    await rm(OUT_DIR, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
