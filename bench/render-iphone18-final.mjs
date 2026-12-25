import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { inspectMedia, renderVideo } from "../dist/index.js";

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_DIR = path.join(__dirname, "..", ".cache", "iphone-18-pro-max-v2");
const INPUT_CLIP = process.argv[2] ?? process.env.VITA_TEST_CLIP;
if (!INPUT_CLIP) {
  throw new Error("Usage: node bench/render-iphone18-final.mjs <path-to-screen-clip.mp4>");
}

async function extractFrame(mp4Path, timeSec, pngPath) {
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
  await mkdir(OUT_DIR, { recursive: true });
  const cacheDir = path.join(OUT_DIR, "cache");
  await rm(cacheDir, { recursive: true, force: true });

  const outMp4 = path.join(OUT_DIR, "iphone-18-pro-max-12s.mp4");
  const scene = {
    schemaVersion: "1.0",
    deviceId: "iphone-18-pro-max",
    materialMode: "realistic",
    resolution: { width: 1080, height: 1920 },
    fps: 30,
    durationSec: 12,
    motion: {
      archetype: "keyframes",
      easing: "ease_in_out_cubic",
      floatAmplitude: 0.0022,
      keyframes: [
        {
          timeSec: 0.0,
          easing: "linear",
          devicePosition: [0.0, -0.028, -0.02],
          deviceRotationDeg: [16, -46, -10],
          deviceScale: 0.94,
          cameraPosition: [0.0, 0.055, 0.54],
          cameraTarget: [0.0, -0.006, 0.0],
          cameraFovDeg: 34,
        },
        {
          timeSec: 2.2,
          easing: "ease_out_quint",
          devicePosition: [0.0, 0.0, 0.0],
          deviceRotationDeg: [5, -16, 0],
          deviceScale: 1.0,
          cameraPosition: [0.0, 0.042, 0.43],
          cameraTarget: [0.0, -0.006, 0.0],
          cameraFovDeg: 34,
        },
        {
          timeSec: 4.3,
          easing: "ease_in_out_cubic",
          devicePosition: [0.0, 0.004, 0.0],
          deviceRotationDeg: [9, 152, 4],
          deviceScale: 1.0,
          cameraPosition: [0.012, 0.048, 0.39],
          cameraTarget: [-0.004, 0.012, 0.0],
          cameraFovDeg: 33,
        },
        {
          timeSec: 5.7,
          easing: "ease_in_out_sine",
          devicePosition: [0.0, 0.002, 0.0],
          deviceRotationDeg: [7, 206, -3],
          deviceScale: 1.0,
          cameraPosition: [-0.010, 0.044, 0.39],
          cameraTarget: [0.0, 0.008, 0.0],
          cameraFovDeg: 33,
        },
        {
          timeSec: 7.3,
          easing: "ease_in_out_cubic",
          devicePosition: [0.0, 0.0, 0.0],
          deviceRotationDeg: [2, 354, 0],
          deviceScale: 1.0,
          cameraPosition: [0.0, 0.024, 0.345],
          cameraTarget: [0.0, 0.004, 0.0],
          cameraFovDeg: 32,
        },
        {
          timeSec: 9.8,
          easing: "ease_in_out_sine",
          devicePosition: [0.0, -0.002, 0.0],
          deviceRotationDeg: [3, 370, 0],
          deviceScale: 1.0,
          cameraPosition: [0.0, 0.022, 0.345],
          cameraTarget: [0.0, -0.004, 0.0],
          cameraFovDeg: 32,
        },
        {
          timeSec: 12.0,
          easing: "ease_in_out_cubic",
          devicePosition: [0.0, 0.0, 0.0],
          deviceRotationDeg: [6, 344, 0],
          deviceScale: 1.0,
          cameraPosition: [0.0, 0.045, 0.445],
          cameraTarget: [0.0, -0.008, 0.0],
          cameraFovDeg: 34,
        },
      ],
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
      opacity: 0.55,
    },
    glassReflectionIntensity: 0.035,
    background: {
      type: "linear_gradient",
      topRgb: [10, 14, 24],
      bottomRgb: [26, 34, 52],
    },
    screenClip: {
      path: INPUT_CLIP,
      keepAudio: true,
    },
  };

  const res = await renderVideo({
    scene,
    outputPath: outMp4,
    overwrite: true,
    cacheDir,
  });

  const info = await inspectMedia(outMp4);
  assert.equal(info.width, 1080);
  assert.equal(info.height, 1920);
  assert.equal(info.videoCodec, "h264");
  assert.equal(info.hasAudio, true);
  assert.ok(Math.abs(info.durationSec - 12.0) < 0.15);

  await extractFrame(outMp4, 0.8, path.join(OUT_DIR, "frame-0.8s-tilt-glass.png"));
  await extractFrame(outMp4, 4.7, path.join(OUT_DIR, "frame-4.7s-back.png"));
  await extractFrame(outMp4, 8.2, path.join(OUT_DIR, "frame-8.2s-front.png"));

  console.log(
    JSON.stringify(
      {
        status: "ok",
        outMp4,
        width: info.width,
        height: info.height,
        durationSec: info.durationSec,
        totalWallSec: Number((res.totalWallMs / 1000).toFixed(2)),
        pass1Sec: Number((res.pass1Ms / 1000).toFixed(2)),
        pass2EncodeSec: Number((res.pass2AndEncodeMs / 1000).toFixed(2)),
        workers: res.workerCountUsed,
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
