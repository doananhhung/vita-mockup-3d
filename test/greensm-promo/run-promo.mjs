/**
 * End-to-End Orchestrator for the Flagship Green SM Commercial Promo (`1080x1920 @ 30fps`, `30.00s`).
 *
 * Pipeline:
 * 1. Prepare HD transparent Green SM logo (`1200x420` RGBA), CFR 30fps UI clips, and SIL OFL Vietnamese fonts.
 * 2. Build and validate the 6-act, 900-frame (`30.00s`) non-MoMo commercial scene (`scene.greensm.v1.json`).
 * 3. Render 1-frame Full HD visual proofs for Acts 2-6 (`probe-act2.png`..`probe-act6.png`).
 * 4. Render Full HD commercial master (`greensm-promo-1080p.mp4`), `contact-sheet.png` (`4x4` = 16 frames),
 *    and `transition-strip.png` across `5.85-6.25s`, `16.25-16.65s`, and `27.30-27.70s`.
 * 5. Execute the strict 6-gate `qa-audit.mjs` verification suite and persist all 11 deliverables to
 *    `D:\programing\project\Vita Dream\greensm-deliverables\`.
 */

import { createCanvas, ImageData } from "@napi-rs/canvas";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, rename, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

import {
  openRawVideoReadPipe,
  probeSceneFrame,
  renderContactSheet,
  renderVideo,
} from "../../dist/index.js";
import { buildGreenSmPromoScene, writeGreenSmSceneFile } from "./build-scene.mjs";
import { prepareGreenSmAssets } from "./prepare-assets.mjs";
import { runGreenSmQaAudit } from "./qa-audit.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WORKTREE_ROOT = path.resolve(__dirname, "..", "..");
const DEFAULT_ASSETS_DIR = path.resolve(WORKTREE_ROOT, "..", "..", "..", "greensm-assets");
const DEFAULT_DELIVERABLES_DIR = path.resolve(WORKTREE_ROOT, "..", "..", "..", "greensm-deliverables");
const DEFAULT_TEMP_DIR = path.join(WORKTREE_ROOT, ".tmp-T6");

const TRANSITION_WINDOWS = [
  {
    label: "Act 1 -> Act 2 (whip_pan left)",
    timesSec: [5.85, 5.95, 6.05, 6.15, 6.25],
  },
  {
    label: "Act 3 -> Act 4 (split_curtain_h)",
    timesSec: [16.25, 16.35, 16.45, 16.55, 16.65],
  },
  {
    label: "Act 5 -> Act 6 (diagonal_wipe)",
    timesSec: [27.3, 27.4, 27.5, 27.6, 27.7],
  },
];

/**
 * Decodes exact rendered frames from `greensm-promo-1080p.mp4` across the three key
 * transition boundaries (`5.85-6.25s`, `16.25-16.65s`, `27.30-27.70s`) and composites
 * a crisp 3x5 annotated `transition-strip.png`.
 */
async function renderTransitionStripFromMp4({ videoPath, fps, width, height, outputPath }) {
  const wantedIndices = new Set();
  for (const row of TRANSITION_WINDOWS) {
    for (const t of row.timesSec) {
      wantedIndices.add(Math.min(899, Math.max(0, Math.round(t * fps))));
    }
  }

  const framesByIndex = new Map();
  const reader = openRawVideoReadPipe(videoPath, width, height, fps);
  let idx = 0;
  try {
    while (true) {
      const rgb = await reader.nextFrame();
      if (!rgb) break;
      if (wantedIndices.has(idx)) {
        framesByIndex.set(idx, Buffer.from(rgb));
      }
      idx += 1;
    }
  } finally {
    await reader.close();
  }

  const cellW = 270;
  const cellH = 480;
  const gap = 12;
  const rowHeaderH = 42;
  const cols = 5;
  const rows = TRANSITION_WINDOWS.length;
  const canvasW = cols * cellW + (cols + 1) * gap;
  const canvasH = rows * (rowHeaderH + cellH + gap) + gap;

  const sheet = createCanvas(canvasW, canvasH);
  const ctx = sheet.getContext("2d");
  ctx.fillStyle = "#041822";
  ctx.fillRect(0, 0, canvasW, canvasH);

  const srcCanvas = createCanvas(width, height);
  const srcCtx = srcCanvas.getContext("2d");
  const rgbaBuf = new Uint8ClampedArray(width * height * 4);

  for (let r = 0; r < rows; r++) {
    const win = TRANSITION_WINDOWS[r];
    const rowTop = gap + r * (rowHeaderH + cellH + gap);

    ctx.fillStyle = "#27C4CB";
    ctx.font = "bold 20px sans-serif";
    ctx.fillText(win.label, gap + 4, rowTop + 28);

    for (let c = 0; c < cols; c++) {
      const t = win.timesSec[c];
      const fIdx = Math.min(899, Math.max(0, Math.round(t * fps)));
      const rgb = framesByIndex.get(fIdx);
      assert.ok(rgb, `Missing frame #${fIdx} (${t.toFixed(2)}s) for transition-strip.png`);

      for (let p = 0, q = 0; p < rgb.length; p += 3, q += 4) {
        rgbaBuf[q] = rgb[p];
        rgbaBuf[q + 1] = rgb[p + 1];
        rgbaBuf[q + 2] = rgb[p + 2];
        rgbaBuf[q + 3] = 255;
      }
      srcCtx.putImageData(new ImageData(rgbaBuf, width, height), 0, 0);

      const dx = gap + c * (cellW + gap);
      const dy = rowTop + rowHeaderH;
      ctx.save();
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = "high";
      ctx.drawImage(srcCanvas, 0, 0, width, height, dx, dy, cellW, cellH);
      ctx.strokeStyle = "rgba(39, 196, 203, 0.35)";
      ctx.lineWidth = 1.5;
      ctx.strokeRect(dx, dy, cellW, cellH);

      ctx.fillStyle = "rgba(4, 24, 34, 0.82)";
      ctx.fillRect(dx + 8, dy + cellH - 34, 118, 26);
      ctx.fillStyle = "#FFC400";
      ctx.font = "bold 14px sans-serif";
      ctx.fillText(`${t.toFixed(2)}s (f${fIdx})`, dx + 14, dy + cellH - 16);
      ctx.restore();
    }
  }

  await mkdir(path.dirname(outputPath), { recursive: true });
  await writeFile(outputPath, sheet.toBuffer("image/png"));
  return { outputPath, width: canvasW, height: canvasH };
}

/**
 * Ensures the rendered MP4 audio stream is strictly 48000 Hz stereo AAC while copying the
 * H.264 video stream bit-for-bit (`-c:v copy`). FFmpeg 7+ `loudnorm` upsamples internally to
 * 192 kHz / 96 kHz unless explicitly downsampled back to 48000 Hz before AAC muxing.
 */
async function ensureAudio48kStereoCopyVideo({ videoPath, tempDir }) {
  const { stdout } = await execFileAsync("ffprobe", [
    "-v",
    "error",
    "-select_streams",
    "a:0",
    "-show_entries",
    "stream=sample_rate,channels",
    "-of",
    "json",
    videoPath,
  ]);
  const parsed = JSON.parse(stdout);
  const aStream = parsed.streams?.[0];
  if (aStream && Number(aStream.sample_rate) === 48000 && Number(aStream.channels) === 2) {
    return { remuxed: false, originalSampleRateHz: 48000 };
  }
  const origRate = Number(aStream?.sample_rate ?? 0);
  const tmpRemuxPath = path.join(tempDir, "greensm-promo-48k-remux.mp4");
  await execFileAsync("ffmpeg", [
    "-y",
    "-hide_banner",
    "-loglevel",
    "error",
    "-i",
    videoPath,
    "-map",
    "0:v:0",
    "-map",
    "0:a:0",
    "-c:v",
    "copy",
    "-c:a",
    "aac",
    "-b:a",
    "192k",
    "-ar",
    "48000",
    "-ac",
    "2",
    "-movflags",
    "+faststart",
    tmpRemuxPath,
  ]);
  await rename(tmpRemuxPath, videoPath);
  return { remuxed: true, originalSampleRateHz: origRate, finalSampleRateHz: 48000 };
}

export async function runGreenSmPromoPipeline({
  assetsDir = DEFAULT_ASSETS_DIR,
  deliverablesDir = DEFAULT_DELIVERABLES_DIR,
  tempDir = DEFAULT_TEMP_DIR,
} = {}) {
  const t0 = performance.now();
  const cacheDir = process.env.VITA_CACHE_DIR?.trim() || path.join(tempDir, "cache");
  await mkdir(cacheDir, { recursive: true });
  await mkdir(deliverablesDir, { recursive: true });

  const deliverableLogoPath = path.join(deliverablesDir, "greensm-logo-hd.png");
  const deliverableAssetsDir = path.join(deliverablesDir, "assets");
  const deliverableScenePath = path.join(deliverablesDir, "scene.greensm.v1.json");
  const deliverableVideoPath = path.join(deliverablesDir, "greensm-promo-1080p.mp4");
  const deliverableContactSheetPath = path.join(deliverablesDir, "contact-sheet.png");
  const deliverableTransitionStripPath = path.join(deliverablesDir, "transition-strip.png");
  const deliverableQaReportPath = path.join(deliverablesDir, "qa-report.json");

  // 1. Prepare HD logo, CFR 30fps UI clips, and SIL OFL Vietnamese fonts into durable deliverables/assets
  const prepared = await prepareGreenSmAssets({
    assetsDir,
    tempDir,
    durableAssetsDir: deliverableAssetsDir,
    logoOutputPath: deliverableLogoPath,
  });

  // 2. Build & persist validated 900-frame scene
  const { scene, normalized } = buildGreenSmPromoScene({
    diffusionHookPath: prepared.rawAssets.diffusionHookPath,
    act2OptionsPath: prepared.segments.act2Options,
    act3CarePath: prepared.segments.act3Care,
    act4ModesStitchedPath: prepared.segments.act4ModesStitched,
    act5GreenCo2Path: prepared.segments.act5GreenCo2,
    logoHdPath: deliverableLogoPath,
    voiceoverPath: prepared.rawAssets.voiceoverPath,
    bgmPath: prepared.rawAssets.bgmPath,
    displayFont: prepared.fonts.displayFont,
    bodyFont: prepared.fonts.bodyFont,
  });
  await writeGreenSmSceneFile({ scene, outputPath: deliverableScenePath });

  // 3. Render 1-frame Full HD visual proofs for Acts 2-6
  const actProbes = [
    { file: "probe-act2.png", timeSec: 8.05 },
    { file: "probe-act3.png", timeSec: 14.2 },
    { file: "probe-act4.png", timeSec: 22.45 },
    { file: "probe-act5.png", timeSec: 25.95 },
    { file: "probe-act6.png", timeSec: 28.8 },
  ];
  for (const p of actProbes) {
    await probeSceneFrame({
      scene,
      timeSec: p.timeSec,
      grid: false,
      boxes: false,
      outputPath: path.join(deliverablesDir, p.file),
    });
  }

  // 4. Render Full HD 1080x1920 @ 30fps commercial video + enforce 48kHz stereo AAC audio
  const renderResult = await renderVideo({
    scene,
    outputPath: deliverableVideoPath,
    cacheDir,
  });
  const audioSampleRateFix = await ensureAudio48kStereoCopyVideo({
    videoPath: deliverableVideoPath,
    tempDir,
  });

  // 5. Render 4x4 (16-frame) contact sheet + 3x5 transition strip
  const [contactSheetResult, transitionStripResult] = await Promise.all([
    renderContactSheet({
      scene,
      outputPath: deliverableContactSheetPath,
      cols: 4,
      rows: 4,
      cellWidth: 360,
    }),
    renderTransitionStripFromMp4({
      videoPath: deliverableVideoPath,
      fps: normalized.fps,
      width: normalized.resolution.width,
      height: normalized.resolution.height,
      outputPath: deliverableTransitionStripPath,
    }),
  ]);

  // 6. Run all 6 strict QA gates and persist qa-report.json
  const qaReport = await runGreenSmQaAudit({
    sceneOrPath: scene,
    videoPath: deliverableVideoPath,
    reportOutPath: deliverableQaReportPath,
  });

  // Verify all 11 required deliverables exist and are non-empty
  const requiredDeliverables = [
    "greensm-promo-1080p.mp4",
    "scene.greensm.v1.json",
    "greensm-logo-hd.png",
    "contact-sheet.png",
    "probe-act2.png",
    "probe-act3.png",
    "probe-act4.png",
    "probe-act5.png",
    "probe-act6.png",
    "transition-strip.png",
    "qa-report.json",
  ];
  for (const fileName of requiredDeliverables) {
    const info = await stat(path.join(deliverablesDir, fileName));
    assert.ok(info.isFile() && info.size > 0, `Deliverable missing or empty: ${fileName}`);
  }

  return {
    ok: true,
    elapsedSec: Number(((performance.now() - t0) / 1000).toFixed(2)),
    deliverablesDir,
    renderResult,
    audioSampleRateFix,
    contactSheet: {
      width: contactSheetResult.width,
      height: contactSheetResult.height,
      sampledFrameIndices: contactSheetResult.sampledFrameIndices,
    },
    transitionStrip: transitionStripResult,
    qaSummary: {
      critiqueStrict: qaReport.gates.critiqueStrict,
      v31PrimitiveCount: qaReport.gates.grammarAndPrimitives.v31PrimitiveCount,
      ffprobe: qaReport.gates.ffprobe,
      loudnessEbur128: qaReport.gates.loudnessEbur128,
      minStdDevLuma: qaReport.gates.pixelIntegrity.minStdDevLuma,
      redPillPatchAudits: qaReport.gates.pixelIntegrity.redPillPatchAudits,
      controlCenterImmunity: qaReport.gates.pixelIntegrity.controlCenterImmunity,
    },
  };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  runGreenSmPromoPipeline()
    .then((summary) => {
      console.log(JSON.stringify(summary, null, 2));
    })
    .catch((err) => {
      console.error(err instanceof Error ? err.stack ?? err.message : String(err));
      process.exitCode = 1;
    });
}
