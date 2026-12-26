#!/usr/bin/env node
/**
 * Neutral Second-Brand End-to-End Verification Suite (`Veloce` dark emerald/slate fintech):
 * 1. Proves zero brand lock-in by composing ALL v3 primitives in a completely different order
 *    and visual identity:
 *      Shot 1 (device): screenRedactRects + screenBlurKeyframes + screenDimKeyframes
 *                       + ui_popout (flatten_overflow)
 *      Shot 2 (graphic): whip_pan transition + line_stagger + scale_implode exit
 *      Shot 3 (footage): circle_iris_in transition + dim + vignette
 *      Shot 4 (device): whip_zoom transition + hero_three_quarter + ui_popout (perspective_match)
 *                       + motion_asset (shield_check) + tap_ripple (screenUv)
 *      Audio: built-in sfx[].preset ("whoosh_short", "pop_elevate", "tap_soft", "brand_chime")
 * 2. Verifies exact MP4 dimensions, fps, frame count, duration, and AAC audio via ffprobe
 * 3. Verifies ZERO leaked temporary PNGs under output directory
 * 4. Brand-lock-in guard: asserts ZERO case-insensitive "momo" strings inside
 *    `core/`, `bindings/`, `src/`, `skills/`, and `AGENT_GUIDE.md`!
 */

import assert from "node:assert/strict";
import { execFile, spawn, spawnSync } from "node:child_process";
import { mkdir, readdir, readFile, rm, stat } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { normalizeScene, renderVideo } from "../dist/index.js";

const execFileAsync = promisify(execFile);
const require = createRequire(import.meta.url);
const { createCanvas } = require("@napi-rs/canvas");

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");
const OUT_DIR = path.join(__dirname, "out", "v3-e2e-veloce");

const EMERALD = [16, 185, 129];
const EMERALD_LIGHT = [110, 231, 183];
const SLATE_BG = [11, 17, 28];

async function generateVeloceScreenMp4(outPath, width, height, fps, durationSec) {
  const totalFrames = Math.max(1, Math.round(durationSec * fps));
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext("2d");

  const proc = spawn(
    "ffmpeg",
    [
      "-y", "-v", "error",
      "-f", "rawvideo", "-pix_fmt", "rgba",
      "-s", `${width}x${height}`, "-r", String(fps),
      "-i", "pipe:0",
      "-an",
      "-c:v", "libx264", "-preset", "ultrafast", "-crf", "16", "-pix_fmt", "yuv420p",
      outPath,
    ],
    { stdio: ["pipe", "ignore", "pipe"] },
  );

  let stderr = "";
  proc.stderr.on("data", (d) => (stderr += d.toString()));
  const done = new Promise((resolve, reject) => {
    proc.on("error", reject);
    proc.on("close", (code) => {
      if (code !== 0) reject(new Error(`ffmpeg Veloce screen failed (${code}): ${stderr}`));
      else resolve();
    });
  });

  for (let i = 0; i < totalFrames; i++) {
    const t = i / fps;
    // Dark emerald/slate Veloce portfolio UI
    const grad = ctx.createLinearGradient(0, 0, 0, height);
    grad.addColorStop(0, "#0E1726");
    grad.addColorStop(1, "#07101C");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, width, height);

    // Header
    ctx.fillStyle = "#10B981";
    ctx.font = '700 26px "Segoe UI", Arial, sans-serif';
    ctx.fillText("VELOCE VAULT", 26, 98);

    // Account balance card (redacted region at u:0.08..0.92, v:0.17..0.28)
    ctx.fillStyle = "#16243B";
    ctx.fillRect(24, 130, width - 48, 92);
    ctx.fillStyle = "#E2E8F0";
    ctx.font = '700 32px "Segoe UI", Arial, sans-serif';
    ctx.fillText("$84,920.50", 42, 184);

    // Highlight metric tile (popped in Shot 1 via flatten_overflow: [0.07, 0.36, 0.86, 0.14])
    const yCard1 = Math.round(height * 0.36);
    const hCard1 = Math.round(height * 0.14);
    ctx.fillStyle = "#0F2F2A";
    ctx.fillRect(Math.round(width * 0.07), yCard1, Math.round(width * 0.86), hCard1);
    ctx.strokeStyle = "#10B981";
    ctx.lineWidth = 3;
    ctx.strokeRect(Math.round(width * 0.07), yCard1, Math.round(width * 0.86), hCard1);
    ctx.fillStyle = "#6EE7B7";
    ctx.font = '700 20px "Segoe UI", Arial, sans-serif';
    ctx.fillText("ZERO-KNOWLEDGE LEDGER", 42, yCard1 + 42);
    ctx.fillStyle = "#FFFFFF";
    ctx.font = '600 18px "Segoe UI", Arial, sans-serif';
    ctx.fillText("Encrypted on device  >", 42, yCard1 + 78);

    // Action tile (popped in Shot 4 via perspective_match: [0.10, 0.56, 0.80, 0.20])
    const yCard2 = Math.round(height * 0.56);
    const hCard2 = Math.round(height * 0.20);
    ctx.fillStyle = "#13233A";
    ctx.fillRect(Math.round(width * 0.10), yCard2, Math.round(width * 0.80), hCard2);
    ctx.strokeStyle = "#34D399";
    ctx.lineWidth = 2.5;
    ctx.strokeRect(Math.round(width * 0.10), yCard2, Math.round(width * 0.80), hCard2);
    const barW = Math.round(140 + 40 * Math.sin(t * 4));
    ctx.fillStyle = "#10B981";
    ctx.fillRect(54, yCard2 + 96, barW, 18);
    ctx.fillStyle = "#F8FAFC";
    ctx.font = '700 20px "Segoe UI", Arial, sans-serif';
    ctx.fillText("Hardware Key Active", 54, yCard2 + 54);

    const rgba = ctx.getImageData(0, 0, width, height).data;
    const chunk = Buffer.from(rgba.buffer, rgba.byteOffset, rgba.byteLength);
    if (!proc.stdin.write(chunk)) {
      await new Promise((resolve) => proc.stdin.once("drain", resolve));
    }
  }
  proc.stdin.end();
  await done;
}

function generateVeloceFootageMp4(outPath) {
  const res = spawnSync(
    "ffmpeg",
    [
      "-y", "-v", "error",
      "-f", "lavfi",
      "-i", "color=c=#0d3b32:s=360x640:r=25:d=1.6,format=rgb24,geq=r='clip(14+24*sin((X+T*80)/45),0,255)':g='clip(110+55*cos((Y-T*60)/55),0,255)':b='clip(92+35*sin((X+Y)/70),0,255)'",
      "-c:v", "libx264", "-preset", "ultrafast", "-crf", "16", "-pix_fmt", "yuv420p",
      outPath,
    ],
    { encoding: "utf8", maxBuffer: 8 * 1024 * 1024 },
  );
  assert.equal(res.status, 0, `generate Veloce footage failed: ${res.stderr}`);
}

async function ffprobeVideo(videoPath) {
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
  assert.ok(video, `Missing video stream in ${videoPath}`);
  return {
    width: video.width,
    height: video.height,
    rFrameRate: video.r_frame_rate,
    frameCount: Number(video.nb_read_packets ?? video.nb_frames ?? 0),
    durationSec: Number(video.duration ?? parsed.format?.duration ?? 0),
    hasAudio: Boolean(audio),
    audioCodec: audio?.codec_name ?? null,
    sizeBytes: Number(parsed.format?.size ?? (await stat(videoPath)).size),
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

async function collectTextFiles(targetPath) {
  const info = await stat(targetPath);
  if (info.isFile()) return [targetPath];
  const files = [];
  const entries = await readdir(targetPath, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.name === "target" || entry.name === "node_modules" || entry.name === "dist") continue;
    const full = path.join(targetPath, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await collectTextFiles(full)));
    } else if (/\.(ts|tsx|js|mjs|cjs|rs|md|json|toml|txt|yaml|yml)$/i.test(entry.name)) {
      files.push(full);
    }
  }
  return files;
}

async function assertZeroBrandLockIn() {
  const scanRoots = [
    path.join(REPO_ROOT, "core"),
    path.join(REPO_ROOT, "bindings"),
    path.join(REPO_ROOT, "src"),
    path.join(REPO_ROOT, "skills"),
    path.join(REPO_ROOT, "AGENT_GUIDE.md"),
  ];
  const hits = [];
  let scannedFiles = 0;
  for (const root of scanRoots) {
    const files = await collectTextFiles(root);
    for (const filePath of files) {
      scannedFiles += 1;
      const content = await readFile(filePath, "utf8");
      if (/momo/i.test(content)) {
        const rel = path.relative(REPO_ROOT, filePath);
        const lines = content.split(/\r?\n/);
        lines.forEach((line, idx) => {
          if (/momo/i.test(line)) {
            hits.push(`${rel}:${idx + 1}: ${line.trim()}`);
          }
        });
      }
    }
  }
  assert.equal(
    hits.length,
    0,
    `Brand lock-in violation! Found "momo" inside brand-agnostic package files:\n${hits.join("\n")}`,
  );
  return { scannedFiles, hits: 0 };
}

async function runNeutralBrandRender() {
  await rm(OUT_DIR, { recursive: true, force: true });
  await mkdir(OUT_DIR, { recursive: true });

  const screenPath = path.join(OUT_DIR, "veloce-screen.mp4");
  const footagePath = path.join(OUT_DIR, "veloce-footage.mp4");
  const outMp4 = path.join(OUT_DIR, "veloce-e2e.mp4");

  await generateVeloceScreenMp4(screenPath, 360, 780, 25, 2.0);
  generateVeloceFootageMp4(footagePath);

  const scene = {
    schemaVersion: "2.0",
    deviceId: "iphone-15-pro-max",
    materialMode: "realistic",
    resolution: { width: 360, height: 640 },
    fps: 25,
    safeZone: "none",
    typographyPreset: "bold_campaign",
    lighting: { preset: "dramatic_rim" },
    background: {
      type: "linear_gradient",
      topRgb: SLATE_BG,
      bottomRgb: [16, 36, 44],
    },
    shots: [
      // 1. Device FIRST: screenRedactRects + screenBlurKeyframes + screenDimKeyframes + flatten_overflow
      {
        id: "veloce-redact-device",
        kind: "device",
        durationSec: 1.40,
        viewport: { centerX: 0.5, centerY: 0.62, heightRatio: 0.78 },
        motion: { preset: "gentle_float", yawStartDeg: 0, yawEndDeg: 0, pitchDeg: 0, rollDeg: 0, floatAmplitude: 0.001 },
        screenSegment: { path: screenPath, startSec: 0, holdEndFrame: true, keepAudio: false },
        screenRedactRects: [
          { u: 0.08, v: 0.17, w: 0.84, h: 0.11, radiusUv: 0.02, rgb: [22, 42, 58] },
        ],
        screenBlurKeyframes: [
          { timeSec: 0.0, value: 0.0, easing: "linear" },
          { timeSec: 0.35, value: 0.0, easing: "linear" },
          { timeSec: 0.85, value: 12.0, easing: "ease_out_cubic" },
        ],
        screenDimKeyframes: [
          { timeSec: 0.0, value: 0.0, easing: "linear" },
          { timeSec: 0.35, value: 0.0, easing: "linear" },
          { timeSec: 0.85, value: 0.38, easing: "ease_out_cubic" },
        ],
        backgroundOrbs: [
          { colorRgb: EMERALD, opacity: 0.22, centerX: 0.5, centerY: 0.65, radius: 0.6, driftX: 0.02, driftY: -0.02 },
        ],
      },
      // 2. Graphic entered via whip_pan + line_stagger + scale_implode exit
      {
        id: "veloce-statement",
        kind: "graphic",
        durationSec: 1.40,
        background: {
          type: "radial_gradient",
          innerRgb: [16, 48, 44],
          outerRgb: SLATE_BG,
          centerX: 0.5,
          centerY: 0.5,
          radius: 0.85,
        },
        transitionIn: {
          type: "whip_pan",
          durationSec: 0.28,
          direction: "left",
        },
      },
      // 3. Footage entered via circle_iris_in
      {
        id: "veloce-footage",
        kind: "footage",
        durationSec: 1.28,
        footage: {
          path: footagePath,
          startSec: 0,
          playbackRate: 1.0,
          fit: "cover",
          keepAudio: false,
          holdEndFrame: true,
          dim: 0.12,
          vignette: 0.22,
        },
        transitionIn: {
          type: "circle_iris_in",
          durationSec: 0.28,
          centerX: 0.5,
          centerY: 0.5,
          colorRgb: EMERALD,
        },
      },
      // 4. Device entered via whip_zoom + perspective_match + shield_check + tap_ripple
      {
        id: "veloce-hero-lock",
        kind: "device",
        durationSec: 1.48,
        viewport: { centerX: 0.5, centerY: 0.64, heightRatio: 0.78 },
        motion: { preset: "hero_three_quarter", yawStartDeg: 22, yawEndDeg: 10 },
        screenSegment: { path: screenPath, startSec: 0.2, holdEndFrame: true, keepAudio: false },
        screenDimKeyframes: [
          { timeSec: 0.0, value: 0.0, easing: "linear" },
          { timeSec: 0.5, value: 0.35, easing: "ease_out_cubic" },
        ],
        transitionIn: {
          type: "whip_zoom",
          durationSec: 0.28,
          centerX: 0.5,
          centerY: 0.5,
        },
      },
    ],
    overlays: [
      {
        id: "veloce-ov-pop-flat",
        kind: "ui_popout",
        shotId: "veloce-redact-device",
        startSec: 0.40,
        endSec: 1.12,
        enterDurationSec: 0.24,
        exitDurationSec: 0.0,
        zIndex: 10,
        uiPopout: {
          sourceUvRect: [0.07, 0.36, 0.86, 0.14],
          mode: "flatten_overflow",
          widthRatio: 0.88,
          radiusPx: 18,
          borderRgb: EMERALD,
          borderWidthPx: 2,
          elevationShadow: true,
        },
      },
      {
        id: "veloce-ov-headline",
        kind: "headline",
        shotId: "veloce-statement",
        slot: "center",
        fontFamily: "Segoe UI",
        text: "Private by *design*.\nInstant *control*.",
        colorRgb: [248, 250, 252],
        accentRgb: EMERALD_LIGHT,
        fontSizePx: 82,
        enterAnimation: "line_stagger",
        enterDurationSec: 0.42,
        exitAnimation: "scale_implode",
        exitDurationSec: 0.24,
      },
      {
        id: "veloce-ov-pop-persp",
        kind: "ui_popout",
        shotId: "veloce-hero-lock",
        startSec: 3.55,
        endSec: 4.72,
        enterDurationSec: 0.26,
        exitDurationSec: 0.0,
        zIndex: 10,
        uiPopout: {
          sourceUvRect: [0.10, 0.56, 0.80, 0.20],
          mode: "perspective_match",
          popScale: 1.24,
          radiusPx: 16,
          borderRgb: EMERALD_LIGHT,
          borderWidthPx: 2.5,
          glowRgb: EMERALD,
          glowOpacity: 0.55,
          glowBlurPx: 26,
          elevationShadow: true,
        },
      },
      {
        id: "veloce-ov-shield",
        kind: "motion_asset",
        shotId: "veloce-hero-lock",
        startSec: 3.65,
        endSec: 4.72,
        screenUv: [0.50, 0.66],
        zIndex: 15,
        motionAsset: {
          kind: "shield_check",
          sizePx: 160,
          colorRgb: EMERALD,
          accentRgb: EMERALD_LIGHT,
          checkRgb: [255, 255, 255],
          sparkle: true,
        },
      },
      {
        id: "veloce-ov-tap",
        kind: "tap_ripple",
        shotId: "veloce-hero-lock",
        startSec: 4.10,
        endSec: 4.68,
        screenUv: [0.50, 0.66],
        zIndex: 20,
        tapRipple: {
          radiusPx: 110,
          colorRgb: EMERALD_LIGHT,
          ringCount: 2,
          opacity: 0.9,
        },
      },
    ],
    audio: {
      sfx: [
        { preset: "pop_elevate", startSec: 0.42, volumeDb: -4 },
        { preset: "whoosh_short", startSec: 1.15, volumeDb: -6 },
        { preset: "tap_soft", startSec: 4.12, volumeDb: -3 },
        { preset: "brand_chime", startSec: 4.20, volumeDb: -5 },
      ],
      normalizeLoudness: false,
    },
  };

  const timeline = normalizeScene(scene);
  const res = await renderVideo({
    scene,
    outputPath: outMp4,
    cacheDir: path.join(OUT_DIR, ".cache"),
    runtime: { enableStep2Cache: false, workerCount: 2, msaaSamples: 1 },
  });

  const probe = await ffprobeVideo(outMp4);
  assert.equal(probe.width, 360, `width mismatch: ${probe.width}`);
  assert.equal(probe.height, 640, `height mismatch: ${probe.height}`);
  assert.equal(probe.rFrameRate, "25/1", `fps mismatch: ${probe.rFrameRate}`);
  assert.equal(probe.frameCount, timeline.outputTotalFrames, `frameCount mismatch: ${probe.frameCount} vs ${timeline.outputTotalFrames}`);
  assert.ok(
    Math.abs(probe.durationSec - timeline.outputDurationSec) < 0.08,
    `duration mismatch: ${probe.durationSec}s vs ${timeline.outputDurationSec}s`,
  );
  assert.equal(probe.hasAudio, true, "Expected AAC audio stream from sfx[].preset");
  assert.equal(probe.audioCodec, "aac", `Expected AAC audio codec, got ${probe.audioCodec}`);

  const leakedPngs = await findFilesByExt(OUT_DIR, ".png");
  assert.equal(leakedPngs.length, 0, `Expected ZERO temp PNGs under ${OUT_DIR}, found: ${leakedPngs.join(", ")}`);

  return { outMp4, probe, renderTotalMs: res.totalMs, outputFrames: timeline.outputTotalFrames };
}

async function main() {
  const brandAudit = await assertZeroBrandLockIn();
  const veloce = await runNeutralBrandRender();
  console.log(
    JSON.stringify(
      {
        ok: true,
        brandAudit,
        veloce,
      },
      null,
      2,
    ),
  );
}

main().catch((err) => {
  console.error(err instanceof Error ? err.stack || err.message : String(err));
  process.exitCode = 1;
});
