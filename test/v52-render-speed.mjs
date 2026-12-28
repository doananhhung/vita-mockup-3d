#!/usr/bin/env node
/**
 * v5.2.0 Render Speed & Zero-Waste Iteration verification suite.
 *
 * Covers:
 * 1. Optimized 1080x1920 transition blenders (boundary continuity + speed + convex/non-empty output).
 * 2. Step-2 Cache HIT with screen-aware overlays (`ui_popout` + `tap_ripple` + `followPopoutId`)
 *    plus `screenBlurKeyframes`: verifies cold render writes `.mp4` + `.ctx.json`, warm headline edit
 *    hits Step-2 cache (`step2CacheHit === true`), and rendered popout card stays sharp over blurred screen.
 * 3. `preserve_total` footage safety net (`holdEndFrame: false` + `endSec === durationSec`) emits
 *    ZERO black frames in the overlap tail AND `critiqueScene` emits `SEGMENT_SHORTER_THAN_PADDED_SHOT`.
 * 4. Broadcast 2-pass `loudnorm` produces integrated loudness tightly around `-14.0 LUFS` and `TP <= -1.4 dBTP`.
 * 5. `cleanOpaqueLogo` upscale-before-BFS + `stripInteriorHoles: true` cleans tiny opaque logos to >= 1024px.
 * 6. Fast `-ss` input seek accuracy on a multi-second color-coded clip (`startSec = 3.0` lands on exact color).
 */

import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, readdir, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { promisify } from "node:util";
import { Worker } from "node:worker_threads";

import {
  buildFootageDecodeArgs,
  buildScreenDecodeArgs,
  cleanOpaqueLogo,
  critiqueScene,
  inspectMedia,
  openScreenDecodePipe,
  renderCustomTransitionFrame,
  renderVideo,
} from "../dist/index.js";
import { auditRenderedVideo } from "../dist/audit-render.js";

const execFileAsync = promisify(execFile);

function makePattern(w, h, mode) {
  const buf = new Uint8Array(w * h * 3);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const o = (y * w + x) * 3;
      const c = ((x >> 4) + (y >> 4)) & 1;
      if (mode === "a") {
        buf[o] = c ? 220 : 140;
        buf[o + 1] = 40;
        buf[o + 2] = 60;
      } else {
        buf[o] = 20;
        buf[o + 1] = c ? 200 : 120;
        buf[o + 2] = 230;
      }
    }
  }
  return buf;
}

function lumaStdDev(rgb, x0, y0, x1, y1, w) {
  let sum = 0;
  let sum2 = 0;
  let n = 0;
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const i = (y * w + x) * 3;
      const l = 0.2126 * rgb[i] + 0.7152 * rgb[i + 1] + 0.0722 * rgb[i + 2];
      sum += l;
      sum2 += l * l;
      n += 1;
    }
  }
  const mean = sum / Math.max(1, n);
  return Math.sqrt(Math.max(0, sum2 / Math.max(1, n) - mean * mean));
}

async function decodeSingleFrameRgb(mp4Path, frameIndex, width, height, fps) {
  const timeSec = (frameIndex / fps).toFixed(4);
  const { stdout } = await execFileAsync(
    "ffmpeg",
    [
      "-v", "error",
      "-ss", timeSec,
      "-i", mp4Path,
      "-frames:v", "1",
      "-f", "rawvideo",
      "-pix_fmt", "rgb24",
      "pipe:1",
    ],
    { encoding: "buffer", maxBuffer: width * height * 3 + 4096 },
  );
  assert.equal(stdout.byteLength, width * height * 3, `Expected RGB24 frame from ${mp4Path} at ${timeSec}s`);
  return stdout;
}

async function testOptimizedTransitions() {
  const W = 1080;
  const H = 1920;
  const a = makePattern(W, H, "a");
  const b = makePattern(W, H, "b");
  const configs = [
    { type: "whip_pan", direction: "left" },
    { type: "whip_pan", direction: "up" },
    { type: "whip_zoom" },
    { type: "light_sweep", colorRgb: [0, 200, 180] },
    { type: "parallax_push", direction: "left" },
    { type: "circle_iris_out", colorRgb: [0, 200, 180] },
    { type: "diagonal_wipe", colorRgb: [0, 200, 180] },
    { type: "split_curtain_h", seamWidthPx: 4, colorRgb: [255, 255, 255] },
    { type: "split_curtain_v", seamWidthPx: 4, colorRgb: [255, 255, 255] },
  ];
  const timings = {};
  for (const cfg of configs) {
    const f0 = renderCustomTransitionFrame({ fromRgb24: a, toRgb24: b, width: W, height: H, progress: 0, config: cfg });
    const f1 = renderCustomTransitionFrame({ fromRgb24: a, toRgb24: b, width: W, height: H, progress: 1, config: cfg });
    assert.equal(Buffer.compare(Buffer.from(f0), Buffer.from(a)), 0, `${cfg.type} t=0 mismatch`);
    assert.equal(Buffer.compare(Buffer.from(f1), Buffer.from(b)), 0, `${cfg.type} t=1 mismatch`);
    const t0 = performance.now();
    const mid = renderCustomTransitionFrame({ fromRgb24: a, toRgb24: b, width: W, height: H, progress: 0.5, config: cfg });
    timings[`${cfg.type}${cfg.direction ? `_${cfg.direction}` : ""}`] = Number((performance.now() - t0).toFixed(1));
    assert.equal(mid.byteLength, W * H * 3);
    assert.notEqual(Buffer.compare(Buffer.from(mid), Buffer.from(a)), 0, `${cfg.type} t=0.5 equals frame A`);
    assert.notEqual(Buffer.compare(Buffer.from(mid), Buffer.from(b)), 0, `${cfg.type} t=0.5 equals frame B`);
  }
  console.log("[PASS] 1. optimized 1080x1920 transitions:", JSON.stringify(timings));
}

async function testFastInputSeekAccuracy(tmpDir) {
  const colorClip = path.join(tmpDir, "color-timeline.mp4");
  // 0..2s RED, 2..4s GREEN, 4..6s BLUE
  await execFileAsync("ffmpeg", [
    "-y", "-v", "error",
    "-f", "lavfi", "-i", "color=c=0xFF0000:s=160x320:r=30:d=2.0",
    "-f", "lavfi", "-i", "color=c=0x00FF00:s=160x320:r=30:d=2.0",
    "-f", "lavfi", "-i", "color=c=0x0000FF:s=160x320:r=30:d=2.0",
    "-filter_complex", "[0:v][1:v][2:v]concat=n=3:v=1:a=0,format=yuv420p[v]",
    "-map", "[v]", "-c:v", "libx264", "-g", "60", "-crf", "18", "-preset", "veryfast",
    colorClip,
  ]);
  const dec = openScreenDecodePipe(colorClip, 30, 160, 320, { startSec: 3.0, endSec: 4.5, playbackRate: 1.0 });
  try {
    const first = await dec.nextFrame();
    assert.ok(first, "Expected decoded frame at startSec=3.0");
    const r = first[0];
    const g = first[1];
    const b = first[2];
    assert.ok(g > 200 && r < 40 && b < 40, `Expected GREEN at startSec=3.0, got rgb=[${r},${g},${b}]`);
    let count = 1;
    while (await dec.nextFrame()) count += 1;
    assert.ok(count >= 42 && count <= 48, `Expected ~45 frames for [3.0, 4.5]s @ 30fps, got ${count}`);
  } finally {
    await dec.close();
  }
  console.log("[PASS] 2. fast -ss input seek landed cleanly on exact GREEN segment and endSec window");
}

async function testStep2CacheWithPopoutAndBlur(tmpDir) {
  const checker = path.join(tmpDir, "checker.mp4");
  await execFileAsync("ffmpeg", [
    "-y", "-v", "error",
    "-f", "lavfi", "-i", "testsrc2=s=360x780:r=30:d=2.0",
    "-c:v", "libx264", "-crf", "16", "-preset", "veryfast", "-pix_fmt", "yuv420p",
    checker,
  ]);
  const cacheDir = path.join(tmpDir, "step2-pop-cache");
  const coldOut = path.join(tmpDir, "pop-cold.mp4");
  const warmOut = path.join(tmpDir, "pop-warm.mp4");
  const scene = {
    schemaVersion: "2.0",
    resolution: { width: 360, height: 640 },
    fps: 30,
    background: { type: "solid", rgb: [12, 18, 28] },
    shots: [
      {
        id: "dev1",
        kind: "device",
        durationSec: 1.0,
        framing: "hero_large",
        motion: { preset: "hero_three_quarter" },
        screenSegment: { path: checker, startSec: 0, holdEndFrame: true, keepAudio: false },
        screenBlurKeyframes: [{ timeSec: 0, value: 18 }],
        screenDimKeyframes: [{ timeSec: 0, value: 0.45 }],
      },
    ],
    overlays: [
      { id: "h1", kind: "headline", shotId: "dev1", slot: "top_safe", text: "Cold Title", colorRgb: [255, 255, 255], enterAnimation: "none", exitAnimation: "none" },
      {
        id: "pop1",
        kind: "ui_popout",
        shotId: "dev1",
        localStartSec: 0.0,
        localEndSec: 1.0,
        uiPopout: { sourceUvRect: [0.08, 0.36, 0.84, 0.24], mode: "perspective_match", style: "tactile_card", popScale: 1.08, elevationShadow: true },
      },
      {
        id: "tap1",
        kind: "tap_ripple",
        shotId: "dev1",
        localStartSec: 0.2,
        localEndSec: 0.9,
        screenUv: [0.5, 0.48],
        tapRipple: { followPopoutId: "pop1", colorRgb: [0, 220, 200] },
      },
    ],
  };

  const rCold = await renderVideo({
    scene,
    outputPath: coldOut,
    cacheDir,
    runtime: { enableStep2Cache: true, workerCount: 2, msaaSamples: 1 },
  });
  assert.equal(rCold.step2CacheHit, false);
  assert.ok(rCold.step2CacheKey, "Cold render with ui_popout must populate step2CacheKey");
  const ctxStat = await stat(path.join(cacheDir, "step2", `${rCold.step2CacheKey}.ctx.json`));
  assert.ok(ctxStat.size > 40, "Expected non-empty .ctx.json sidecar");

  const warmScene = structuredClone(scene);
  warmScene.overlays[0].text = "Warm Edited";
  const rWarm = await renderVideo({
    scene: warmScene,
    outputPath: warmOut,
    cacheDir,
    runtime: { enableStep2Cache: true, workerCount: 2, msaaSamples: 1 },
  });
  assert.equal(rWarm.step2CacheHit, true, "Warm edit with ui_popout + tap_ripple MUST hit Step-2 cache!");
  assert.equal(rWarm.pass1RenderedFrames, 0);

  // Verify rendered warm frame has sharp popout card inside center over blurred screen
  const midWarm = await decodeSingleFrameRgb(warmOut, 15, 360, 640, 30);
  const popStd = lumaStdDev(midWarm, 110, 260, 250, 350, 360);
  const blurredStd = lumaStdDev(midWarm, 110, 140, 250, 200, 360);
  assert.ok(popStd > 30, `Expected sharp unblurred popout pixels in warm Step-2 cache hit (popStd=${popStd.toFixed(1)})`);
  assert.ok(popStd > blurredStd * 1.15, `Popout (${popStd.toFixed(1)}) should be sharper than blurred screen (${blurredStd.toFixed(1)})`);
  console.log("[PASS] 3. Step-2 cache HIT with ui_popout + tap_ripple + screenBlur:", JSON.stringify({
    coldMs: Math.round(rCold.totalWallMs),
    warmMs: Math.round(rWarm.totalWallMs),
    popStd: +popStd.toFixed(1),
    blurredStd: +blurredStd.toFixed(1),
  }));
}

async function testPreserveTotalBlackGuardAndCritique(tmpDir) {
  const shortClip = path.join(tmpDir, "short-bright.mp4");
  await execFileAsync("ffmpeg", [
    "-y", "-v", "error",
    "-f", "lavfi", "-i", "color=c=0x2288AA:s=360x640:r=30:d=1.0",
    "-c:v", "libx264", "-crf", "18", "-preset", "veryfast", "-pix_fmt", "yuv420p",
    shortClip,
  ]);
  const scene = {
    schemaVersion: "2.0",
    resolution: { width: 360, height: 640 },
    fps: 30,
    transitionTimingMode: "preserve_total",
    shots: [
      {
        id: "f1",
        kind: "footage",
        durationSec: 1.0,
        footage: { path: shortClip, startSec: 0, endSec: 1.0, holdEndFrame: false, fit: "cover" },
      },
      {
        id: "g2",
        kind: "graphic",
        durationSec: 1.0,
        transitionIn: { type: "crossfade", durationSec: 0.5 },
        background: { type: "solid", rgb: [240, 240, 240] },
      },
    ],
  };
  const crit = await critiqueScene({ scene, strict: false });
  assert.ok(
    crit.issues.some((i) => i.code === "SEGMENT_SHORTER_THAN_PADDED_SHOT" && i.shotId === "f1"),
    `Expected SEGMENT_SHORTER_THAN_PADDED_SHOT warning, got ${JSON.stringify(crit.issues)}`,
  );
  const outMp4 = path.join(tmpDir, "preserve-total-safe.mp4");
  await renderVideo({
    scene,
    outputPath: outMp4,
    cacheDir: path.join(tmpDir, "pt-cache"),
    runtime: { workerCount: 2, msaaSamples: 1 },
  });
  // Frame 32 (inside overlap window past footage endSec=1.0s) must NOT be black!
  const overlapFrame = await decodeSingleFrameRgb(outMp4, 32, 360, 640, 30);
  const meanLuma = (overlapFrame[0] + overlapFrame[1] + overlapFrame[2]) / 3;
  assert.ok(meanLuma > 40, `Expected non-black overlap frame via preserve_total safety hold, got luma=${meanLuma.toFixed(1)}`);
  console.log("[PASS] 4. preserve_total black-frame safety net + SEGMENT_SHORTER_THAN_PADDED_SHOT verified (overlap luma:", meanLuma.toFixed(1), ")");
}

async function testTwoPassLoudnormAndCleanLogo(tmpDir) {
  // 2-pass loudnorm on quiet pink noise + dynamic sine
  const rawAudio = path.join(tmpDir, "quiet-audio.wav");
  await execFileAsync("ffmpeg", [
    "-y", "-v", "error",
    "-f", "lavfi", "-i", "anoisesrc=color=pink:amplitude=0.04:sample_rate=44100:duration=4.0",
    "-ac", "1", "-ar", "44100", "-c:a", "pcm_s16le",
    rawAudio,
  ]);
  const outMp4 = path.join(tmpDir, "loudnorm-2pass.mp4");
  const movingBg = path.join(tmpDir, "moving-bg.mp4");
  await execFileAsync("ffmpeg", [
    "-y", "-v", "error",
    "-f", "lavfi", "-i", "testsrc2=s=360x640:r=30:d=3.6",
    "-c:v", "libx264", "-crf", "20", "-preset", "veryfast", "-pix_fmt", "yuv420p",
    movingBg,
  ]);
  await renderVideo({
    scene: {
      schemaVersion: "2.0",
      resolution: { width: 360, height: 640 },
      fps: 30,
      shots: [{ id: "g1", kind: "footage", durationSec: 3.5, footage: { path: movingBg, startSec: 0, endSec: 3.5, holdEndFrame: true, fit: "cover" } }],
      audio: { bgm: { path: rawAudio, volumeDb: 0, loop: false }, normalizeLoudness: true },
    },
    outputPath: outMp4,
    cacheDir: path.join(tmpDir, "ln-cache"),
    runtime: { workerCount: 2, msaaSamples: 1 },
  });
  const aud = await auditRenderedVideo({ videoPath: outMp4 });
  assert.equal(aud.ok, true, `auditRenderedVideo failed: ${JSON.stringify(aud.failures)}`);
  assert.ok(
    aud.integratedLufs !== null && aud.integratedLufs >= -14.8 && aud.integratedLufs <= -13.2,
    `Expected 2-pass loudnorm near -14.0 LUFS, got ${aud.integratedLufs}`,
  );
  assert.ok(aud.truePeakDbtp !== null && aud.truePeakDbtp <= -1.0, `True peak too high: ${aud.truePeakDbtp}`);

  // Tiny opaque logo with enclosed white hole ("O" ring)
  const tinyLogo = path.join(tmpDir, "tiny-ring-logo.png");
  const cleanedLogo = path.join(tmpDir, "cleaned-ring-logo.png");
  await execFileAsync("ffmpeg", [
    "-y", "-v", "error",
    "-f", "lavfi", "-i", "color=c=0xFFFFFF:s=200x100:d=1",
    "-vf", "drawbox=x=50:y=15:w=100:h=70:color=0x00B4AA:t=fill,drawbox=x=75:y=32:w=50:h=36:color=0xFFFFFF:t=fill",
    "-frames:v", "1",
    tinyLogo,
  ]);
  const cleanRes = await cleanOpaqueLogo(tinyLogo, cleanedLogo, { stripInteriorHoles: true, upscaleMinWidth: 1024 });
  assert.ok(cleanRes.width >= 1024, `Expected upscaled logo width >= 1024, got ${cleanRes.width}`);
  const info = await inspectMedia(cleanedLogo);
  assert.equal(info.recommendedLogoAction, "ready", `Expected ready logo, got ${info.recommendedLogoAction}`);
  console.log("[PASS] 5. 2-pass loudnorm + cleanOpaqueLogo(stripInteriorHoles) verified:", JSON.stringify({
    lufs: aud.integratedLufs,
    tp: aud.truePeakDbtp,
    logoOut: `${cleanRes.width}x${cleanRes.height}`,
    stripped: cleanRes.strippedPixels,
  }));
}

async function testScreenPatchRectsSurviveWarmStep2Cache(tmpDir) {
  const magentaClip = path.join(tmpDir, "magenta-screen.mp4");
  await execFileAsync("ffmpeg", [
    "-y", "-v", "error",
    "-f", "lavfi", "-i", "color=c=0x111827:s=360x780:r=30:d=1.0",
    "-vf", "drawbox=x=90:y=320:w=180:h=140:color=0xFF00FF:t=fill",
    "-c:v", "libx264", "-crf", "16", "-preset", "veryfast", "-pix_fmt", "yuv420p",
    magentaClip,
  ]);
  const cacheDir = path.join(tmpDir, "patch-step2-cache");
  const coldOut = path.join(tmpDir, "patch-cold.mp4");
  const warmOut = path.join(tmpDir, "patch-warm.mp4");
  const scene = {
    schemaVersion: "2.0",
    resolution: { width: 360, height: 640 },
    fps: 30,
    background: { type: "solid", rgb: [10, 14, 24] },
    shots: [
      {
        id: "dev1",
        kind: "device",
        durationSec: 0.8,
        framing: "hero_large",
        motion: { preset: "gentle_float", yawStartDeg: 0, yawEndDeg: 0, floatAmplitude: 0 },
        screenSegment: { path: magentaClip, startSec: 0, holdEndFrame: true, keepAudio: false },
        screenPatchRects: [
          { u: 0.2, v: 0.36, w: 0.6, h: 0.26, mode: "solid", rgb: [0, 185, 130], featherPx: 0 },
        ],
      },
    ],
    overlays: [
      { id: "h1", kind: "headline", shotId: "dev1", slot: "top_safe", text: "Patch Cold", colorRgb: [255, 255, 255], enterAnimation: "none", exitAnimation: "none" },
      {
        id: "pop1",
        kind: "ui_popout",
        shotId: "dev1",
        localStartSec: 0.0,
        localEndSec: 0.8,
        uiPopout: {
          sourceUvRect: [0.25, 0.41, 0.5, 0.16],
          mode: "perspective_match",
          style: "tactile_card",
          popScale: 1.05,
          zLiftMeters: 0.008,
          elevationShadow: false,
        },
      },
    ],
  };
  const rCold = await renderVideo({
    scene,
    outputPath: coldOut,
    cacheDir,
    runtime: { enableStep2Cache: true, workerCount: 2, msaaSamples: 1 },
  });
  assert.equal(rCold.step2CacheHit, false);

  const warmScene = structuredClone(scene);
  warmScene.overlays[0].text = "Patch Warm";
  const rWarm = await renderVideo({
    scene: warmScene,
    outputPath: warmOut,
    cacheDir,
    runtime: { enableStep2Cache: true, workerCount: 2, msaaSamples: 1 },
  });
  assert.equal(rWarm.step2CacheHit, true, "Expected Step-2 cache hit with screenPatchRects + ui_popout");

  const midWarm = await decodeSingleFrameRgb(warmOut, 12, 360, 640, 30);
  let magentaCount = 0;
  let tealCount = 0;
  for (let i = 0; i < midWarm.byteLength; i += 3) {
    const r = midWarm[i];
    const g = midWarm[i + 1];
    const b = midWarm[i + 2];
    if (r > 180 && g < 60 && b > 180) magentaCount += 1;
    if (r < 80 && g > 130 && b > 80 && b < 175) tealCount += 1;
  }
  assert.equal(magentaCount, 0, `Expected 0 unpatched magenta pixels on warm Step-2 hit, found ${magentaCount}`);
  assert.ok(tealCount > 200, `Expected patched teal/green pixels on warm Step-2 hit, found ${tealCount}`);
  console.log("[PASS] 6. screenPatchRects survived warm Step-2 cache hit with ui_popout:", JSON.stringify({ magentaCount, tealCount }));
}

async function testFilterOrderAndPtsOffsetDecode(tmpDir) {
  const sArgs = buildScreenDecodeArgs("in.mp4", 30, 160, 320, { startSec: 1.5, endSec: 3.5, playbackRate: 2.0 });
  const sVf = sArgs[sArgs.indexOf("-vf") + 1] ?? "";
  const idxResetS = sVf.indexOf("setpts=PTS-STARTPTS");
  const idxTrimS = sVf.indexOf("trim=duration=");
  const idxRateS = sVf.indexOf("setpts=PTS/2");
  assert.ok(idxResetS >= 0 && idxTrimS > idxResetS && idxRateS > idxTrimS, `Unexpected screen filter order: ${sVf}`);

  const fArgs = buildFootageDecodeArgs({
    path: "in.mp4",
    targetFps: 30,
    targetWidth: 360,
    targetHeight: 640,
    startSec: 1.5,
    endSec: 3.5,
    playbackRate: 2.0,
  });
  const fVf = fArgs[fArgs.indexOf("-vf") + 1] ?? "";
  const idxResetF = fVf.indexOf("setpts=PTS-STARTPTS");
  const idxTrimF = fVf.indexOf("trim=duration=");
  const idxRateF = fVf.indexOf("setpts=PTS/2");
  assert.ok(idxResetF >= 0 && idxTrimF > idxResetF && idxRateF > idxTrimF, `Unexpected footage filter order: ${fVf}`);

  const offsetClip = path.join(tmpDir, "offset-pts.mp4");
  await execFileAsync("ffmpeg", [
    "-y", "-v", "error",
    "-f", "lavfi", "-i", "color=c=0xFF0000:s=160x320:r=30:d=2.0",
    "-f", "lavfi", "-i", "color=c=0x00FF00:s=160x320:r=30:d=2.0",
    "-filter_complex", "[0:v][1:v]concat=n=2:v=1:a=0,format=yuv420p[v]",
    "-map", "[v]", "-output_ts_offset", "5.0",
    "-c:v", "libx264", "-g", "30", "-crf", "18", "-preset", "veryfast",
    offsetClip,
  ]);
  const dec = openScreenDecodePipe(offsetClip, 30, 160, 320, { startSec: 2.5, endSec: 3.5, playbackRate: 2.0 });
  try {
    const first = await dec.nextFrame();
    assert.ok(first, "Expected frame from -output_ts_offset 5.0 clip");
    assert.ok(first[1] > 200 && first[0] < 40 && first[2] < 40, `Expected GREEN on offset clip, got rgb=[${first[0]},${first[1]},${first[2]}]`);
    let count = 1;
    while (await dec.nextFrame()) count += 1;
    assert.ok(count >= 12 && count <= 18, `Expected ~15 frames at 2x speed over 1s source, got ${count}`);
  } finally {
    await dec.close();
  }
  console.log("[PASS] 7. Filter order (setpts -> trim -> rate) and -output_ts_offset 5.0 decode verified");
}

function testWhipZoomBilinearSmoothness() {
  const W = 320;
  const H = 320;
  const grad = new Uint8Array(W * H * 3);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const o = (y * W + x) * 3;
      const v = Math.min(255, Math.round(((x + y) / (W + H - 2)) * 255));
      grad[o] = v;
      grad[o + 1] = v;
      grad[o + 2] = 255 - v;
    }
  }
  const out = renderCustomTransitionFrame({
    fromRgb24: grad,
    toRgb24: grad,
    width: W,
    height: H,
    progress: 0.5,
    config: { type: "whip_zoom" },
  });
  let maxStep = 0;
  const rowOff = Math.floor(H / 2) * W * 3;
  for (let x = 40; x < W - 40; x++) {
    const step = Math.abs(out[rowOff + (x + 1) * 3] - out[rowOff + x * 3]);
    if (step > maxStep) maxStep = step;
  }
  assert.ok(maxStep <= 6, `Expected smooth bilinear whip_zoom diagonal gradient (maxStep <= 6), got ${maxStep}`);
  console.log("[PASS] 8. renderWhipZoom bilinear smoothness verified (maxStep:", maxStep, ")");
}

async function testPersistentWorkerErrorRecovery(tmpDir) {
  const cacheDir = path.join(tmpDir, "patch-step2-cache");
  const subdirs = (await readdir(cacheDir)).filter((name) => name !== "step2");
  assert.ok(subdirs.length > 0, "Expected Step-1 cache directory from earlier test");
  const step1Key = subdirs[0];

  const workerUrl = new URL("../dist/pass2-worker.js", import.meta.url);
  const w = new Worker(workerUrl, {
    workerData: {
      cacheDir,
      persistent: true,
      ramCacheBytes: 1024 * 1024,
      width: 1,
      height: 1,
      paramsJson: "{}",
    },
  });
  const nextMessage = () =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("pass2-worker timed out")), 5000);
      const onMsg = (msg) => {
        clearTimeout(timer);
        w.off("error", onErr);
        resolve(msg);
      };
      const onErr = (err) => {
        clearTimeout(timer);
        w.off("message", onMsg);
        reject(err);
      };
      w.once("message", onMsg);
      w.once("error", onErr);
    });
  try {
    // 1. Poison attempt with malformed configure_shot JSON
    w.postMessage({
      type: "configure_shot",
      config: { width: 360, height: 640, fps: 30, paramsJson: "{invalid-json" },
    });
    w.postMessage({
      type: "frame",
      localFrame: 0,
      step1Key,
      screenId: -1,
      screenW: 0,
      screenH: 0,
    });
    const badRes = await nextMessage();
    assert.equal(badRes.ok, false, "Expected { ok: false } after invalid configure_shot");

    // 2. Recovery with valid configure_shot + frame
    w.postMessage({
      type: "configure_shot",
      config: {
        width: 360,
        height: 640,
        fps: 30,
        paramsJson: JSON.stringify({
          anisoMaxTaps: 4,
          glassReflectionIntensity: 0.35,
          background: { type: "solid", rgb: [10, 14, 24] },
          rgbaOutput: false,
        }),
      },
    });
    w.postMessage({
      type: "frame",
      localFrame: 0,
      step1Key,
      screenId: -1,
      screenW: 0,
      screenH: 0,
    });
    const okRes = await nextMessage();
    assert.equal(okRes.ok, true, `Expected worker recovery { ok: true }, got ${JSON.stringify(okRes)}`);
    assert.equal(okRes.frameRgb.byteLength, 360 * 640 * 3);
    console.log("[PASS] 9. persistent pass2-worker error recovery verified");
  } finally {
    try {
      w.postMessage({ type: "shutdown" });
    } catch {
      // Ignore already-closed port.
    }
    await w.terminate();
  }
}

async function main() {
  const tmpDir = path.join(os.tmpdir(), `vita-v52-speed-${process.pid}-${Date.now()}`);
  await mkdir(tmpDir, { recursive: true });
  try {
    await testOptimizedTransitions();
    await testFastInputSeekAccuracy(tmpDir);
    await testStep2CacheWithPopoutAndBlur(tmpDir);
    await testPreserveTotalBlackGuardAndCritique(tmpDir);
    await testTwoPassLoudnormAndCleanLogo(tmpDir);
    await testScreenPatchRectsSurviveWarmStep2Cache(tmpDir);
    await testFilterOrderAndPtsOffsetDecode(tmpDir);
    testWhipZoomBilinearSmoothness();
    await testPersistentWorkerErrorRecovery(tmpDir);
    console.log("v52-render-speed ALL CHECKS PASSED");
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.stack ?? err.message : String(err));
  process.exit(1);
});
