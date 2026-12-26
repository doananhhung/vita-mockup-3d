#!/usr/bin/env node
/**
 * Prepares local fixtures for the 1:1 MoMo commercial reproduction demo:
 * - Cuts Act 2 (02.08s-11.00s, 8.92s, 720x1280, 25fps) simulating Diffusion footage
 *   so the 02.08s-02.60s shield portal transition matches reference timing seamlessly
 * - Extracts 30.00s reference audio track (AAC M4A)
 *
 * Fails cleanly if the reference video is missing. Zero temp PNG files.
 */

import { spawnSync } from "node:child_process";
import { access, constants, mkdir, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(__dirname, "..", "..");
export const OUT_DIR = path.join(REPO_ROOT, "test", "out", "momo-repro");
export const DEFAULT_REFERENCE_VIDEO =
  "C:/Users/doana/.gemini/antigravity/brain/2717f443-6832-48bf-a219-9fffdfa299a2/.user_uploaded/media_1798275455050_da544950.mp4";

export const ACT2_CLIP_PATH = path.join(OUT_DIR, "act2-diffusion-sim.mp4");
export const REF_AUDIO_PATH = path.join(OUT_DIR, "ref-audio.m4a");

function parseRefArg(argv) {
  const idx = argv.indexOf("--ref");
  if (idx >= 0 && argv[idx + 1]) return argv[idx + 1];
  return process.env.MOMO_REF_VIDEO || DEFAULT_REFERENCE_VIDEO;
}

function runFfmpeg(args, label) {
  const res = spawnSync("ffmpeg", args, {
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  });
  if (res.error) {
    throw new Error(`${label}: failed to spawn ffmpeg: ${res.error.message}`);
  }
  if (res.status !== 0) {
    throw new Error(`${label} failed (exit ${res.status}):\n${res.stderr}`);
  }
}

export async function prepareFixtures(options = {}) {
  const refVideo = path.resolve(options.referenceVideo ?? parseRefArg(process.argv.slice(2)));
  const outDir = path.resolve(options.outDir ?? OUT_DIR);

  try {
    await access(refVideo, constants.R_OK);
  } catch {
    throw new Error(
      `Reference video not found or unreadable: "${refVideo}". Pass --ref <path> or set MOMO_REF_VIDEO.`,
    );
  }
  const refStat = await stat(refVideo);
  if (!refStat.isFile() || refStat.size <= 0) {
    throw new Error(`Reference video is not a non-empty file: "${refVideo}"`);
  }

  await mkdir(outDir, { recursive: true });

  const act2Path = path.join(outDir, "act2-diffusion-sim.mp4");
  const audioPath = path.join(outDir, "ref-audio.m4a");

  // Output-side accurate seek for frame-exact 02.08s-11.00s (8.92s = 223 frames at 25fps).
  runFfmpeg(
    [
      "-y",
      "-v", "error",
      "-i", refVideo,
      "-ss", "2.08",
      "-t", "8.92",
      "-vf", "fps=25,scale=720:1280:force_original_aspect_ratio=increase,crop=720:1280,setsar=1",
      "-an",
      "-c:v", "libx264",
      "-preset", "fast",
      "-crf", "16",
      "-pix_fmt", "yuv420p",
      "-movflags", "+faststart",
      act2Path,
    ],
    "cut Act 2 footage",
  );

  // Extract full 30.00s reference audio track as clean stereo 48kHz AAC M4A.
  runFfmpeg(
    [
      "-y",
      "-v", "error",
      "-i", refVideo,
      "-t", "30.00",
      "-vn",
      "-c:a", "aac",
      "-ar", "48000",
      "-ac", "2",
      "-b:a", "128k",
      audioPath,
    ],
    "extract reference audio",
  );

  return {
    referenceVideo: refVideo,
    outDir,
    act2Path,
    audioPath,
  };
}

const isMain =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isMain) {
  prepareFixtures()
    .then((res) => {
      console.log(JSON.stringify({ ok: true, ...res }, null, 2));
    })
    .catch((err) => {
      console.error(err instanceof Error ? err.message : String(err));
      process.exitCode = 1;
    });
}
