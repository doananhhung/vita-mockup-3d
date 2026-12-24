import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, rm, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import {
  DEFAULT_DEVICE_ID,
  inspectMedia,
  listDevices,
  listEnvPresets,
  Pass1Cache,
  preflight,
  renderContactSheet,
  renderPreview,
  renderVideo,
} from "../dist/index.js";

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_DIR = path.join(__dirname, "out", "v1-suite");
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
      return `fontfile='${p.replace(/:/g, "\\:")}':`;
    }
  }
  return "";
}

async function generateSyntheticUiClip({ outPath, bgColor, cardColor, accentColor, title, toneHz, durationSec }) {
  const fontOpt = findDrawtextFontOption();
  const vf = [
    `drawbox=x=28:y=110:w=484:h=160:color=${cardColor}:t=fill`,
    `drawbox=x=28:y=300:w=484:h=340:color=${cardColor}:t=fill`,
    `drawbox=x=56:y=360:w=428:h=46:color=${accentColor}:t=fill`,
    `drawbox=x=28:y=670:w=484:h=360:color=${cardColor}:t=fill`,
    `drawbox=x=60:y=930:w=420:h=70:color=${accentColor}:t=fill`,
    `drawtext=${fontOpt}text='${title}':x=56:y=154:fontsize=36:fontcolor=white`,
    `drawtext=${fontOpt}text='FRAME %{frame_num}':x=56:y=710:fontsize=32:fontcolor=white`,
    `drawtext=${fontOpt}text='CTA ACTION':x=165:y=952:fontsize=28:fontcolor=white`,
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

async function main() {
  await rm(OUT_DIR, { recursive: true, force: true });
  await mkdir(OUT_DIR, { recursive: true });

  // 1. Preflight + catalog discovery
  const [pf, devices, envPresets] = await Promise.all([
    preflight(),
    listDevices(),
    listEnvPresets(),
  ]);
  assert.equal(pf.ok, true, `Preflight failed: ${pf.errors.join("; ")}`);
  assert.deepEqual(pf.availableModels, devices.map(d => d.deviceId));
  assert.ok(envPresets.includes("studio") && envPresets.includes("studio_bright"));
  for (const id of [DEFAULT_DEVICE_ID, "android-ultra", "android-orbit", "android-bar", "android-pixel-8", "galaxy-s26-ultra", "galaxy-s23-ultra-green", "iphone-18-pro-max", "iphone-15-pro-max", "iphone-duo"]) {
    assert.ok(pf.availableModels.includes(id), id);
  }

  // 2. Synthesize Clip A & Clip B
  const clipA = path.join(OUT_DIR, "clip-a.mp4");
  const clipB = path.join(OUT_DIR, "clip-b.mp4");
  await Promise.all([
    generateSyntheticUiClip({
      outPath: clipA,
      bgColor: "0x0e1726",
      cardColor: "0x1b2a44",
      accentColor: "0x3b82f6",
      title: "VITA V1 CLIP A",
      toneHz: 440,
      durationSec: 4,
    }),
    generateSyntheticUiClip({
      outPath: clipB,
      bgColor: "0x0b1f1a",
      cardColor: "0x13382e",
      accentColor: "0x10b981",
      title: "VITA V1 CLIP B",
      toneHz: 660,
      durationSec: 4,
    }),
  ]);

  // 3. GS-1 (9:16, 4s, 30fps): Cold Clip A -> Warm RAM Clip B -> Warm Disk Clip B
  const gs1Scene = {
    schemaVersion: "1.0",
    deviceId: DEFAULT_DEVICE_ID,
    materialMode: "realistic",
    resolution: { width: 1080, height: 1920 },
    fps: 30,
    durationSec: 4,
    motion: {
      archetype: "hero_reveal",
      easing: "ease_in_out_cubic",
      yawStartDeg: -24,
      yawEndDeg: 18,
      pitchDeg: 6,
      rollDeg: 0,
      floatAmplitude: 0.003,
      cameraDistance: 0.42,
      cameraFovDeg: 34,
    },
    lighting: { envPreset: "studio", envIntensity: 1.0, exposure: 1.0, toneMapping: "aces" },
    shadow: { mode: "floating", opacity: 0.52 },
    glassReflectionIntensity: 0.035,
    background: { type: "linear_gradient", topRgb: [10, 14, 24], bottomRgb: [26, 34, 52] },
  };

  const cache = new Pass1Cache(CACHE_DIR, 512 * 1024 * 1024, 384 * 1024 * 1024);
  const gs1Cold = await renderVideo({
    scene: { ...gs1Scene, screenClip: { path: clipA, keepAudio: true } },
    outputPath: path.join(OUT_DIR, "gs1-clip-a.mp4"),
    cacheDir: CACHE_DIR,
    cache,
  });
  const gs1WarmRam = await renderVideo({
    scene: { ...gs1Scene, screenClip: { path: clipB, keepAudio: true } },
    outputPath: path.join(OUT_DIR, "gs1-clip-b-ram.mp4"),
    cacheDir: CACHE_DIR,
    cache,
  });
  const gs1WarmDisk = await renderVideo({
    scene: { ...gs1Scene, screenClip: { path: clipB, keepAudio: true } },
    outputPath: path.join(OUT_DIR, "gs1-clip-b-disk.mp4"),
    cacheDir: CACHE_DIR,
  });

  const infoA = await inspectMedia(path.join(OUT_DIR, "gs1-clip-a.mp4"));
  const infoBRam = await inspectMedia(path.join(OUT_DIR, "gs1-clip-b-ram.mp4"));
  const stRam = await stat(path.join(OUT_DIR, "gs1-clip-b-ram.mp4"));
  const stDisk = await stat(path.join(OUT_DIR, "gs1-clip-b-disk.mp4"));

  assert.equal(gs1Cold.totalFrames, 120);
  assert.equal(gs1Cold.pass1RenderedFrames, 120);
  assert.equal(gs1WarmRam.cacheKey, gs1Cold.cacheKey);
  assert.equal(gs1WarmRam.pass1RenderedFrames, 0);
  assert.equal(gs1WarmRam.pass1CacheHitsRam, 120);
  assert.equal(gs1WarmDisk.pass1RenderedFrames, 0);
  assert.equal(gs1WarmDisk.pass1CacheHitsDisk, 120);
  assert.equal(stRam.size, stDisk.size, "RAM and Disk cache outputs must be byte-identical");
  assert.equal(infoA.videoCodec, "h264");
  assert.equal(infoA.pixelFormat, "yuv420p");
  assert.equal(infoA.hasAudio, true);
  assert.equal(infoBRam.hasAudio, true);

  // 4. GS-2 (1:1): Floor ShadowCatcher on Black Titanium (studio_bright light bg + studio dark bg)
  const gs2Base = {
    schemaVersion: "1.0",
    deviceId: DEFAULT_DEVICE_ID,
    materialMode: "realistic",
    resolution: { width: 720, height: 720 },
    fps: 30,
    durationSec: 2,
    motion: {
      archetype: "turntable_360",
      easing: "linear",
      yawStartDeg: 155,
      yawEndDeg: 515,
      pitchDeg: 8,
      rollDeg: 0,
      floatAmplitude: 0,
      cameraDistance: 0.36,
      cameraFovDeg: 34,
    },
    shadow: { mode: "floor", opacity: 0.45, offsetY: -0.088 },
    screenClip: { path: clipA, keepAudio: false },
  };

  const gs2LightFloorPng = path.join(OUT_DIR, "gs2-black-light-floor.png");
  const gs2DarkFloorPng = path.join(OUT_DIR, "gs2-black-dark-floor.png");
  await renderPreview({
    scene: {
      ...gs2Base,
      lighting: { envPreset: "studio_bright", envIntensity: 1.0, exposure: 1.0, toneMapping: "aces" },
      background: { type: "linear_gradient", topRgb: [242, 245, 250], bottomRgb: [215, 222, 234] },
    },
    outputPath: gs2LightFloorPng,
    progress: 0.0,
    transparent: false,
  });
  await renderPreview({
    scene: {
      ...gs2Base,
      lighting: { envPreset: "studio", envIntensity: 1.0, exposure: 1.0, toneMapping: "aces" },
      background: { type: "linear_gradient", topRgb: [10, 14, 24], bottomRgb: [26, 34, 52] },
    },
    outputPath: gs2DarkFloorPng,
    progress: 0.0,
    transparent: false,
  });

  // 5. GS-3 (16:9): Transparent PNG + 3x3 Contact Sheet
  const gs3Scene = {
    schemaVersion: "1.0",
    deviceId: DEFAULT_DEVICE_ID,
    materialMode: "realistic",
    resolution: { width: 1280, height: 720 },
    fps: 30,
    durationSec: 4,
    motion: {
      archetype: "turntable_360",
      easing: "ease_in_out_cubic",
      yawStartDeg: -30,
      yawEndDeg: 330,
      pitchDeg: 6,
      rollDeg: 0,
      floatAmplitude: 0.002,
      cameraDistance: 0.34,
      cameraFovDeg: 34,
    },
    lighting: { envPreset: "studio", envIntensity: 1.0, exposure: 1.0, toneMapping: "aces" },
    shadow: { mode: "floating", opacity: 0.5 },
    glassReflectionIntensity: 0.035,
    background: { type: "linear_gradient", topRgb: [10, 14, 24], bottomRgb: [26, 34, 52] },
    screenClip: { path: clipA, keepAudio: false },
  };

  const gs3Png = path.join(OUT_DIR, "gs3-transparent-16x9.png");
  const gs3Sheet = path.join(OUT_DIR, "gs3-contact-sheet-3x3.png");
  await renderPreview({
    scene: gs3Scene,
    outputPath: gs3Png,
    progress: 0.05,
    transparent: true,
  });
  const sheetRes = await renderContactSheet({
    scene: gs3Scene,
    outputPath: gs3Sheet,
    cols: 3,
    rows: 3,
    cellWidth: 360,
  });

  const gs3PngInfo = await inspectMedia(gs3Png);
  const gs3SheetInfo = await inspectMedia(gs3Sheet);
  assert.equal(gs3PngInfo.width, 1280);
  assert.equal(gs3PngInfo.height, 720);
  assert.equal(gs3PngInfo.pixelFormat, "rgba");
  assert.equal(gs3SheetInfo.width, sheetRes.width);
  assert.equal(gs3SheetInfo.height, sheetRes.height);
  assert.equal(sheetRes.sampledFrameIndices.length, 9);

  console.log(
    JSON.stringify(
      {
        status: "ALL_V1_SUITE_PASSED",
        preflight: { ok: pf.ok, models: pf.availableModels, envPresets: pf.availableEnvPresets },
        gs1: {
          coldWallSec: Number((gs1Cold.totalWallMs / 1000).toFixed(2)),
          coldPass1Sec: Number((gs1Cold.pass1Ms / 1000).toFixed(2)),
          coldPass2EncodeSec: Number((gs1Cold.pass2AndEncodeMs / 1000).toFixed(2)),
          warmRamWallSec: Number((gs1WarmRam.totalWallMs / 1000).toFixed(2)),
          warmRamPass2MsPerFrame: Number((gs1WarmRam.pass2AndEncodeMs / gs1WarmRam.totalFrames).toFixed(1)),
          warmDiskWallSec: Number((gs1WarmDisk.totalWallMs / 1000).toFixed(2)),
          workers: gs1Cold.workerCountUsed,
        },
        gs2: { gs2LightFloorPng, gs2DarkFloorPng },
        gs3: {
          transparentPng: gs3Png,
          contactSheet: gs3Sheet,
          contactSheetSize: `${sheetRes.width}x${sheetRes.height}`,
          contactSheetMs: Math.round(sheetRes.elapsedMs),
        },
      },
      null,
      2,
    ),
  );
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
