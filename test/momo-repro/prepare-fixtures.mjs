#!/usr/bin/env node
/**
 * Prepares local fixtures for the 1:1 MoMo commercial reproduction demo:
 * - Downloads open-source SIL OFL `.ttf` fonts (Be Vietnam Pro static weights + Nunito)
 *   into gitignored `test/out/momo-repro/fonts/` with local caching & graceful fallback
 * - Cuts Act 2 (01.76s-11.00s, 9.24s = 231 frames at 25fps) simulating Diffusion footage
 *   so the 01.76s-02.60s clean_cutout shield shape_portal aligns frame-for-frame with REF
 * - Extracts 30.00s reference audio track (AAC M4A)
 *
 * Fails cleanly if the reference video is missing. Zero temp PNG files.
 */

import { spawnSync } from "node:child_process";
import { access, constants, mkdir, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(__dirname, "..", "..");
export const OUT_DIR = path.join(REPO_ROOT, "test", "out", "momo-repro");
export const DEFAULT_REFERENCE_VIDEO =
  "C:/Users/doana/.gemini/antigravity/brain/2717f443-6832-48bf-a219-9fffdfa299a2/.user_uploaded/media_1798275455050_da544950.mp4";

export const ACT2_CLIP_PATH = path.join(OUT_DIR, "act2-diffusion-sim.mp4");
export const REF_AUDIO_PATH = path.join(OUT_DIR, "ref-audio.m4a");
export const FONTS_DIR = path.join(OUT_DIR, "fonts");

// Official SIL OFL font files from google/fonts repository.
export const FONT_MANIFEST = [
  {
    key: "beVietnamRegular",
    family: "Be Vietnam Pro",
    fileName: "BeVietnamPro-Regular.ttf",
    url: "https://raw.githubusercontent.com/google/fonts/main/ofl/bevietnampro/BeVietnamPro-Regular.ttf",
  },
  {
    key: "beVietnamMedium",
    family: "Be Vietnam Pro",
    fileName: "BeVietnamPro-Medium.ttf",
    url: "https://raw.githubusercontent.com/google/fonts/main/ofl/bevietnampro/BeVietnamPro-Medium.ttf",
  },
  {
    key: "beVietnamSemiBold",
    family: "Be Vietnam Pro",
    fileName: "BeVietnamPro-SemiBold.ttf",
    url: "https://raw.githubusercontent.com/google/fonts/main/ofl/bevietnampro/BeVietnamPro-SemiBold.ttf",
  },
  {
    key: "beVietnamBold",
    family: "Be Vietnam Pro",
    fileName: "BeVietnamPro-Bold.ttf",
    url: "https://raw.githubusercontent.com/google/fonts/main/ofl/bevietnampro/BeVietnamPro-Bold.ttf",
  },
  {
    key: "beVietnamExtraBold",
    family: "Be Vietnam Pro",
    fileName: "BeVietnamPro-ExtraBold.ttf",
    url: "https://raw.githubusercontent.com/google/fonts/main/ofl/bevietnampro/BeVietnamPro-ExtraBold.ttf",
  },
  {
    key: "nunitoRounded",
    family: "Nunito",
    fileName: "Nunito-Variable.ttf",
    url: "https://raw.githubusercontent.com/google/fonts/main/ofl/nunito/Nunito%5Bwght%5D.ttf",
  },
];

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

async function isNonEmptyFile(filePath) {
  try {
    const info = await stat(filePath);
    return info.isFile() && info.size > 1024;
  } catch {
    return false;
  }
}

/**
 * Downloads (and caches) official SIL OFL `.ttf` fonts into `<outDir>/fonts/`.
 * Falls back cleanly to system font if offline/unreachable, reporting exact loaded paths.
 */
export async function ensureOflFonts(outDir = OUT_DIR) {
  const fontsDir = path.join(path.resolve(outDir), "fonts");
  await mkdir(fontsDir, { recursive: true });

  const resolved = {};
  const report = [];

  for (const spec of FONT_MANIFEST) {
    const targetPath = path.join(fontsDir, spec.fileName);
    let source = "cached";
    let loadedPath = null;

    if (await isNonEmptyFile(targetPath)) {
      loadedPath = targetPath;
    } else {
      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 20000);
        const resp = await fetch(spec.url, {
          headers: { "User-Agent": "vita-mockup-3d-momo-repro" },
          signal: controller.signal,
        });
        clearTimeout(timer);
        if (!resp.ok) {
          throw new Error(`HTTP ${resp.status} ${resp.statusText}`);
        }
        const buf = Buffer.from(await resp.arrayBuffer());
        if (buf.byteLength < 1024) {
          throw new Error(`Downloaded font too small (${buf.byteLength} bytes)`);
        }
        await writeFile(targetPath, buf);
        loadedPath = targetPath;
        source = "downloaded";
      } catch (err) {
        source = `fallback(${err instanceof Error ? err.message : String(err)})`;
        loadedPath = null;
      }
    }

    resolved[spec.key] = loadedPath;
    report.push({
      key: spec.key,
      family: loadedPath ? spec.family : "Segoe UI",
      path: loadedPath,
      source,
    });
  }

  return {
    fontsDir,
    paths: resolved,
    report,
  };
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

  const fonts = await ensureOflFonts(outDir);
  const act2Path = path.join(outDir, "act2-diffusion-sim.mp4");
  const audioPath = path.join(outDir, "ref-audio.m4a");

  // Output-side accurate seek for frame-exact 01.76s-11.00s (9.24s = 231 frames at 25fps).
  // During 01.76s-02.04s, clean_cutout shape_portal shows only the pink shield badge over Act 1;
  // starting at 02.05s the shield cutout opens directly onto pixel-synced Act 2 footage through 11.00s.
  runFfmpeg(
    [
      "-y",
      "-v", "error",
      "-i", refVideo,
      "-ss", "1.76",
      "-t", "9.24",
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
    fonts,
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
