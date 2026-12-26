#!/usr/bin/env node
/**
 * End-to-end 1:1 MoMo commercial reproduction runner:
 * 1. Prepares Act 2 footage + reference audio (`prepare-fixtures.mjs`)
 * 2. Generates 3 Motion-UI screens + wordmark (`generate-ui-screens.mjs`, zero temp PNGs)
 * 3. Builds `scene.v3.json` (`build-scene.mjs`)
 * 4. Builds TypeScript (`npm run build:ts`) only if `dist/` is missing
 * 5. Renders `repro.mp4` (720x1280, 25fps, 30.0s, AAC audio) and verifies via ffprobe
 * 6. Renders contact sheet `repro-sheet.png`
 * 7. Runs CLI `compare` against reference video -> `compare.png` with `--diff-mask`
 * 8. Verifies zero leaked temp PNGs under `test/out/momo-repro/`
 */

import assert from "node:assert/strict";
import { execFile, spawnSync } from "node:child_process";
import { access, constants, copyFile, mkdir, readdir, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { buildScene } from "./build-scene.mjs";
import { generateUiScreens } from "./generate-ui-screens.mjs";
import { OUT_DIR, prepareFixtures, REPO_ROOT } from "./prepare-fixtures.mjs";

const execFileAsync = promisify(execFile);

const ALLOWED_PNG_BASENAMES = new Set([
  "momo-logo.png",
  "repro-sheet.png",
  "compare.png",
]);

async function fileExists(p) {
  try {
    await access(p, constants.R_OK);
    return true;
  } catch {
    return false;
  }
}

async function ensureDistBuilt() {
  const indexJs = path.join(REPO_ROOT, "dist", "index.js");
  const cliJs = path.join(REPO_ROOT, "dist", "cli.js");
  if ((await fileExists(indexJs)) && (await fileExists(cliJs))) {
    return;
  }
  const npmCmd = process.platform === "win32" ? "npm.cmd" : "npm";
  const res = spawnSync(npmCmd, ["run", "build:ts"], {
    cwd: REPO_ROOT,
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
    shell: process.platform === "win32",
  });
  if (res.status !== 0) {
    throw new Error(`npm run build:ts failed (code ${res.status}):\n${res.stdout}\n${res.stderr}`);
  }
}

async function ffprobeSummary(videoPath) {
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
    formatDurationSec: Number(parsed.format?.duration ?? 0),
    sizeBytes: Number(parsed.format?.size ?? (await stat(videoPath)).size),
    hasAudio: Boolean(audio),
    audioCodec: audio?.codec_name ?? null,
  };
}

async function findAllPngs(dir) {
  const found = [];
  const entries = await readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      found.push(...(await findAllPngs(full)));
    } else if (entry.name.toLowerCase().endsWith(".png")) {
      found.push(full);
    }
  }
  return found;
}

async function main() {
  const t0 = Date.now();
  await ensureDistBuilt();

  const { normalizeScene, renderContactSheet, renderVideo } = await import("../../dist/index.js");

  // Step 1-3: Prepare fixtures, UI screens, and scene JSON
  const fixtures = await prepareFixtures({ outDir: OUT_DIR });
  const screens = await generateUiScreens({ outDir: OUT_DIR });
  const { scenePath, scene } = await buildScene({
    outDir: OUT_DIR,
    act2Path: fixtures.act2Path,
    act3Path: screens.act3Path,
    act4Path: screens.act4Path,
    act5Path: screens.act5Path,
    logoPath: screens.logoPath,
    audioPath: fixtures.audioPath,
  });

  const timeline = normalizeScene(scene);
  assert.equal(timeline.outputTotalFrames, 750, `Expected exact 750 output frames, got ${timeline.outputTotalFrames}`);
  assert.equal(timeline.outputDurationSec, 30.0, `Expected exact 30.0s output duration, got ${timeline.outputDurationSec}`);

  // Step 5: Render full 30.0s commercial MP4
  const reproMp4 = path.join(OUT_DIR, "repro.mp4");
  const cacheDir = path.join(OUT_DIR, ".cache");
  const renderRes = await renderVideo({
    scene,
    outputPath: reproMp4,
    cacheDir,
    runtime: { enableStep2Cache: false },
  });

  // Verify ffprobe contract
  const probe = await ffprobeSummary(reproMp4);
  assert.equal(probe.width, 720, `Expected width 720, got ${probe.width}`);
  assert.equal(probe.height, 1280, `Expected height 1280, got ${probe.height}`);
  assert.equal(probe.rFrameRate, "25/1", `Expected 25/1 fps, got ${probe.rFrameRate}`);
  assert.equal(probe.frameCount, 750, `Expected 750 video frames, got ${probe.frameCount}`);
  assert.ok(Math.abs(probe.durationSec - 30.0) < 0.08, `Expected ~30.0s video duration, got ${probe.durationSec}`);
  assert.equal(probe.hasAudio, true, "Expected AAC audio stream in repro.mp4");
  assert.equal(probe.audioCodec, "aac", `Expected AAC audio codec, got ${probe.audioCodec}`);

  // Step 6: Contact sheet across all 7 acts
  const sheetPng = path.join(OUT_DIR, "repro-sheet.png");
  const sheetRes = await renderContactSheet({
    scene,
    outputPath: sheetPng,
    cols: 4,
    rows: 3,
    cellWidth: 240,
    cacheDir,
  });
  assert.ok((await stat(sheetPng)).size > 5000, "repro-sheet.png must be non-empty");

  // Step 7: CLI compare against reference video with --diff-mask
  const comparePng = path.join(OUT_DIR, "compare.png");
  const cliPath = path.join(REPO_ROOT, "dist", "cli.js");
  const { stdout: cmpStdout } = await execFileAsync(
    process.execPath,
    [
      cliPath,
      "compare",
      fixtures.referenceVideo,
      reproMp4,
      "--out", comparePng,
      "--times", "1.0,2.8,6.0,12.5,14.2,17.2,20.5,24.2,26.8,29.2",
      "--diff-mask",
      "--left-label", "REF",
      "--right-label", "REPRO-V3",
    ],
    { cwd: REPO_ROOT, maxBuffer: 8 * 1024 * 1024 },
  );
  const compareReport = JSON.parse(cmpStdout);
  assert.ok((await stat(comparePng)).size > 5000, "compare.png must be non-empty");
  assert.ok(Number.isFinite(compareReport.overallSsim), "compare must report finite overallSsim");

  // Step 8: Verify zero leaked temp PNGs under OUT_DIR
  const allPngs = await findAllPngs(OUT_DIR);
  const leakedPngs = allPngs.filter((p) => {
    const rel = path.relative(OUT_DIR, p);
    return rel.includes(path.sep) || !ALLOWED_PNG_BASENAMES.has(path.basename(p));
  });
  assert.equal(
    leakedPngs.length,
    0,
    `Leaked temporary PNGs detected under ${OUT_DIR}: ${leakedPngs.join(", ")}`,
  );

  // Optional copy to brain artifact folder when REPRO_BRAIN_DIR is set
  const copiedBrainFiles = [];
  if (process.env.REPRO_BRAIN_DIR) {
    const brainDir = path.resolve(process.env.REPRO_BRAIN_DIR);
    await mkdir(brainDir, { recursive: true });
    for (const [src, name] of [
      [sheetPng, "repro-sheet.png"],
      [comparePng, "compare.png"],
    ]) {
      const dst = path.join(brainDir, name);
      await copyFile(src, dst);
      copiedBrainFiles.push(dst);
    }
  }

  console.log(
    JSON.stringify(
      {
        ok: true,
        elapsedSec: Number(((Date.now() - t0) / 1000).toFixed(2)),
        scenePath,
        reproMp4,
        sheetPng,
        comparePng,
        copiedBrainFiles,
        probe,
        renderTimingMs: {
          pass1Ms: renderRes.pass1Ms,
          pass2Ms: renderRes.pass2Ms,
          step3Ms: renderRes.step3Ms,
          totalMs: renderRes.totalMs,
        },
        sheetDimensions: `${sheetRes.width}x${sheetRes.height}`,
        compare: {
          overallSsim: compareReport.overallSsim,
          overallMeanColorDelta: compareReport.overallMeanColorDelta,
          pairs: compareReport.pairs,
        },
        leakedTempPngCount: leakedPngs.length,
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
