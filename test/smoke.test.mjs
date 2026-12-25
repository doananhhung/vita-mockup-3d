import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import {
  inspectMedia,
  Pass1Cache,
  preflight,
  renderPreview,
  renderVideo,
} from "../dist/index.js";

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_DIR = path.join(__dirname, "out", "gs1");
const CACHE_DIR = path.join(OUT_DIR, "cache");

function findDrawtextFontOption() {
  const candidates =
    process.platform === "win32"
      ? [
          "C:/Windows/Fonts/segoeui.ttf",
          "C:/Windows/Fonts/arial.ttf",
          "C:/Windows/Fonts/calibri.ttf",
        ]
      : [
          "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
          "/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf",
        ];
  for (const p of candidates) {
    if (existsSync(p)) {
      // Escape ':' for FFmpeg filtergraph syntax (e.g. C\:/Windows/Fonts/arial.ttf).
      return `fontfile='${p.replace(/:/g, "\\:")}':`;
    }
  }
  return "";
}

async function generateSyntheticUiClip({
  outPath,
  bgColor,
  cardColor,
  accentColor,
  titleText,
  subtitleText,
  toneHz,
  durationSec,
}) {
  const fontOpt = findDrawtextFontOption();
  // High-contrast UI mockup video (540x1170 portrait, 30 fps) with crisp text + AAC sine tone.
  const vf = [
    `drawbox=x=28:y=110:w=484:h=160:color=${cardColor}:t=fill`,
    `drawbox=x=28:y=300:w=484:h=340:color=${cardColor}:t=fill`,
    `drawbox=x=56:y=360:w=428:h=46:color=${accentColor}:t=fill`,
    `drawbox=x=56:y=430:w=320:h=24:color=0xffffff@0.85:t=fill`,
    `drawbox=x=56:y=470:w=380:h=24:color=0xffffff@0.55:t=fill`,
    `drawbox=x=28:y=670:w=484:h=360:color=${cardColor}:t=fill`,
    `drawbox=x=60:y=930:w=420:h=70:color=${accentColor}:t=fill`,
    `drawtext=${fontOpt}text='${titleText}':x=56:y=148:fontsize=38:fontcolor=white`,
    `drawtext=${fontOpt}text='${subtitleText}':x=56:y=206:fontsize=24:fontcolor=0xd8e2f0`,
    `drawtext=${fontOpt}text='TOP HEADER 12pt':x=56:y=316:fontsize=22:fontcolor=0x9fb3cc`,
    `drawtext=${fontOpt}text='FRAME %{frame_num}':x=56:y=710:fontsize=32:fontcolor=white`,
    `drawtext=${fontOpt}text='BOTTOM CTA BUTTON':x=110:y=952:fontsize=28:fontcolor=white`,
  ].join(",");

  await execFileAsync("ffmpeg", [
    "-y",
    "-v",
    "error",
    "-f",
    "lavfi",
    "-i",
    `color=c=${bgColor}:s=540x1170:r=30:d=${durationSec}`,
    "-f",
    "lavfi",
    "-i",
    `sine=frequency=${toneHz}:sample_rate=48000:duration=${durationSec}`,
    "-vf",
    vf,
    "-c:v",
    "libx264",
    "-preset",
    "ultrafast",
    "-pix_fmt",
    "yuv420p",
    "-c:a",
    "aac",
    "-b:a",
    "128k",
    "-shortest",
    outPath,
  ]);
}

async function extractFramePng(mp4Path, timeSec, pngPath) {
  await execFileAsync("ffmpeg", [
    "-y",
    "-v",
    "error",
    "-ss",
    String(timeSec),
    "-i",
    mp4Path,
    "-frames:v",
    "1",
    pngPath,
  ]);
}

async function main() {
  await rm(OUT_DIR, { recursive: true, force: true });
  await mkdir(OUT_DIR, { recursive: true });

  // 1. Preflight check
  const pf = await preflight("iphone-18-pro-max");
  console.log("=== 1. PREFLIGHT ===");
  console.log(JSON.stringify(pf, null, 2));
  assert.equal(pf.ok, true, `Preflight failed: ${pf.errors.join("; ")}`);

  // 2. Synthesize Clip A (Ocean UI + 440Hz AAC) and Clip B (Emerald UI + 660Hz AAC)
  const clipA = path.join(OUT_DIR, "clip-a.mp4");
  const clipB = path.join(OUT_DIR, "clip-b.mp4");
  await generateSyntheticUiClip({
    outPath: clipA,
    bgColor: "0x0e1726",
    cardColor: "0x1b2a44",
    accentColor: "0x3b82f6",
    titleText: "VITA DREAM CLIP A",
    subtitleText: "Analytics Dashboard 99.4",
    toneHz: 440,
    durationSec: 5,
  });
  await generateSyntheticUiClip({
    outPath: clipB,
    bgColor: "0x0b1f1a",
    cardColor: "0x13382e",
    accentColor: "0x10b981",
    titleText: "VITA DREAM CLIP B",
    subtitleText: "Swapped In Pass 2 Only",
    toneHz: 660,
    durationSec: 5,
  });

  const baseScene = {
    schemaVersion: "1.0",
    deviceId: "iphone-18-pro-max",
    materialMode: "realistic",
    resolution: { width: 1080, height: 1920 },
    fps: 30,
    durationSec: 5,
    motion: {
      archetype: "hero_reveal",
      easing: "ease_in_out_cubic",
      yawStartDeg: -24,
      yawEndDeg: 20,
      pitchDeg: 6,
      rollDeg: 0,
      floatAmplitude: 0.004,
      cameraDistance: 0.44,
      cameraFovDeg: 34,
    },
    lighting: {
      envPreset: "studio",
      envIntensity: 1.0,
      envRotationDeg: 0,
      exposure: 1.0,
      toneMapping: "aces",
    },
    shadow: {
      mode: "floating",
      opacity: 0.32,
    },
    background: {
      type: "linear_gradient",
      topRgb: [244, 247, 252],
      bottomRgb: [216, 225, 238],
    },
  };

  // 3. Render transparent PNG preview
  const previewPng = path.join(OUT_DIR, "gs1-preview-transparent.png");
  const previewRes = await renderPreview({
    scene: { ...baseScene, screenClip: { path: clipA, keepAudio: true } },
    outputPath: previewPng,
    progress: 0.35,
    transparent: true,
  });
  const previewInfo = await inspectMedia(previewPng);
  console.log("=== 2. TRANSPARENT PNG PREVIEW ===");
  console.log(JSON.stringify({ previewRes, previewInfo }, null, 2));
  assert.equal(previewInfo.width, 1080);
  assert.equal(previewInfo.height, 1920);
  assert.equal(previewInfo.pixelFormat, "rgba", "Preview PNG must have alpha channel (rgba)");

  // 4. Render GS-1 Video with Clip A (COLD: builds Pass 1 cache)
  const sharedCache = new Pass1Cache(CACHE_DIR, 512 * 1024 * 1024, 384 * 1024 * 1024);
  const outMp4A = path.join(OUT_DIR, "gs1-clip-a.mp4");
  const coldRes = await renderVideo({
    scene: { ...baseScene, screenClip: { path: clipA, keepAudio: true } },
    outputPath: outMp4A,
    cacheDir: CACHE_DIR,
    cache: sharedCache,
  });
  const infoA = await inspectMedia(outMp4A);
  console.log("=== 3. GS-1 VIDEO CLIP A (COLD) ===");
  console.log(JSON.stringify({ coldRes, infoA }, null, 2));
  assert.equal(coldRes.totalFrames, 150);
  assert.equal(coldRes.pass1RenderedFrames, 150);
  assert.equal(coldRes.pass1CacheHitsRam + coldRes.pass1CacheHitsDisk, 0);
  assert.equal(infoA.width, 1080);
  assert.equal(infoA.height, 1920);
  assert.equal(infoA.videoCodec, "h264");
  assert.equal(infoA.pixelFormat, "yuv420p");
  assert.equal(infoA.hasAudio, true);
  assert.equal(infoA.audioCodec, "aac");
  assert.ok(Math.abs(infoA.durationSec - 5.0) < 0.15, `Expected ~5.0s, got ${infoA.durationSec}`);

  // 5. Render GS-1 Video swapped to Clip B (WARM RAM: 100% Pass 1 cache HIT)
  const outMp4B = path.join(OUT_DIR, "gs1-clip-b.mp4");
  const warmRamRes = await renderVideo({
    scene: { ...baseScene, screenClip: { path: clipB, keepAudio: true } },
    outputPath: outMp4B,
    cacheDir: CACHE_DIR,
    cache: sharedCache,
  });
  const infoB = await inspectMedia(outMp4B);
  console.log("=== 4. GS-1 VIDEO CLIP B (WARM RAM CACHE HIT) ===");
  console.log(JSON.stringify({ warmRamRes, infoB }, null, 2));
  assert.equal(warmRamRes.cacheKey, coldRes.cacheKey, "Cache key must match on clip swap");
  assert.equal(warmRamRes.pass1RenderedFrames, 0, "Expected 0 Pass 1 renders on warm clip swap");
  assert.equal(warmRamRes.pass1CacheHitsRam, 150, "Expected all 150 frames from RAM cache");
  assert.equal(infoB.hasAudio, true);

  // 6. Render GS-1 Video swapped to Clip B with fresh Pass1Cache (WARM DISK: 100% disk cache HIT)
  const outMp4BDisk = path.join(OUT_DIR, "gs1-clip-b-disk.mp4");
  const warmDiskRes = await renderVideo({
    scene: { ...baseScene, screenClip: { path: clipB, keepAudio: true } },
    outputPath: outMp4BDisk,
    cacheDir: CACHE_DIR,
  });
  console.log("=== 5. GS-1 VIDEO CLIP B (WARM DISK CACHE HIT) ===");
  console.log(JSON.stringify(warmDiskRes, null, 2));
  assert.equal(warmDiskRes.pass1RenderedFrames, 0, "Expected 0 Pass 1 renders on disk cache");
  assert.equal(warmDiskRes.pass1CacheHitsDisk, 150, "Expected all 150 frames from disk cache");

  // 7. Extract mid-frames from Clip A and Clip B renders for direct visual verification.
  await extractFramePng(outMp4A, 2.5, path.join(OUT_DIR, "gs1-clip-a-mid.png"));
  await extractFramePng(outMp4B, 2.5, path.join(OUT_DIR, "gs1-clip-b-mid.png"));
  console.log("ALL GS-1 VERTICAL SLICE CHECKS PASSED.");
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
