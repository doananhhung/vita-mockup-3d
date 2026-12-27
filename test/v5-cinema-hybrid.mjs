/**
 * v5.0.0 Cinema-First Hybrid Engine verification suite.
 *
 * Covers:
 * 1. `inspectFootageMotion` calibrated against real Diffusion video (`diffusion-hook.mp4`)
 *    vs synthetic FFmpeg pan-crop vs synthetic FFmpeg blurred-pillarbox + zoompan.
 * 2. `critiqueScene --strict` emitting `FOOTAGE_PILLARBOX_OR_BLUR_PAD`,
 *    `FOOTAGE_LOW_RESOLUTION`, and `FOOTAGE_SUSPECTED_STATIC_PAN` (and exempting explicit
 *    `sourceKind: "still_motion"`).
 * 3. `cleanOpaqueLogo` stripping white card background from `greensm-logo-ref.png` so
 *    `inspectMedia` reports `hasTransparentPixels: true`, `recommendedLogoAction: "ready"`.
 * 4. `composeFromApp` + CLI `compose-from-app` with `--footage-hook`, `--footage-cutaway`,
 *    `--footage-closing`, and `--narrative-arc` producing strict-clean multi-clip scenes.
 * 5. `align-voice --text "..." --audio ...` direct CLI alignment without JSON transcript.
 * 6. `footage.grade` + `auditRenderedVideo` (`audit-render` CLI) pass/fail checks.
 */

import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import {
  analyzeAppDeep,
  auditRenderedVideo,
  cleanOpaqueLogo,
  composeFromApp,
  critiqueScene,
  inspectFootageMotion,
  inspectMedia,
  renderVideo,
} from "../dist/index.js";

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");
const CLI_PATH = path.join(REPO_ROOT, "dist", "cli.js");
const GREENSM_ASSETS = path.resolve(REPO_ROOT, "..", "greensm-assets");
const DIFFUSION_HOOK = path.join(GREENSM_ASSETS, "diffusion-hook.mp4");
const KEYFRAME_PNG = path.join(GREENSM_ASSETS, "keyframe-9x16.png");
const LOGO_REF = path.join(GREENSM_ASSETS, "greensm-logo-ref.png");
const UI_RECORDING = path.join(GREENSM_ASSETS, "ui-recording.mp4");
const VO_MP3 = path.join(GREENSM_ASSETS, "voiceover.mp3");
const BGM_MP3 = path.join(GREENSM_ASSETS, "bgm.mp3");

async function runCli(args) {
  const { stdout, stderr } = await execFileAsync(process.execPath, [CLI_PATH, ...args], {
    maxBuffer: 16 * 1024 * 1024,
  });
  return { stdout, stderr };
}

async function run() {
  const tmpDir = path.join(os.tmpdir(), `vita-v5-test-${Date.now()}`);
  await mkdir(tmpDir, { recursive: true });
  process.env.VITA_CACHE_DIR = path.join(tmpDir, "cache");

  try {
    // 1. Clean opaque logo (zero PIL)
    const cleanLogoPath = path.join(tmpDir, "logo_rgba.png");
    const rawLogoInfo = await inspectMedia(LOGO_REF);
    assert.equal(rawLogoInfo.cinemaRecommendation, "opaque_logo_run_clean_logo", "raw logo should recommend clean-logo");
    const cleanRes = await cleanOpaqueLogo(LOGO_REF, cleanLogoPath, { tolerance: 32 });
    assert.ok(cleanRes.strippedPixels > 0, "cleanOpaqueLogo must strip background pixels");
    assert.ok(cleanRes.width >= 1024, "cleanOpaqueLogo must upscale to default >= 1024px");
    const cleanedInfo = await inspectMedia(cleanLogoPath);
    assert.equal(cleanedInfo.hasTransparentPixels, true, "cleaned logo must have transparent pixels");
    assert.equal(cleanedInfo.likelyOpaqueCard, false, "cleaned logo must not look opaque");
    assert.equal(cleanedInfo.recommendedLogoAction, "ready", "cleaned logo must be ready");
    console.log("[PASS] 1. cleanOpaqueLogo + cinemaRecommendation:", { cleanRes, cleanedInfo: { w: cleanedInfo.width, h: cleanedInfo.height, action: cleanedInfo.recommendedLogoAction } });

    // 2. Build synthetic Session #1-style FFmpeg pan-crop & blurred-pillarbox zoompan clips
    const panCropPath = path.join(tmpDir, "syn_pan_crop.mp4");
    await execFileAsync("ffmpeg", [
      "-v", "error", "-y", "-loop", "1", "-framerate", "30", "-i", KEYFRAME_PNG, "-t", "3.0",
      "-vf", "scale=1600:-1:flags=lanczos,crop=w=1080:h=1920:x='100+360*(t/3.0)':y='200',format=yuv420p",
      "-c:v", "libx264", "-crf", "20", "-preset", "veryfast", "-r", "30", panCropPath,
    ]);

    const blurPadPath = path.join(tmpDir, "syn_blur_zoompan.mp4");
    await execFileAsync("ffmpeg", [
      "-v", "error", "-y", "-loop", "1", "-framerate", "30", "-i", KEYFRAME_PNG, "-t", "3.0",
      "-filter_complex",
      "[0:v]split[a][b];[a]scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,gblur=sigma=45,eq=brightness=-0.2[bg];[b]crop=iw:round(iw*9/16/2)*2:0:round(ih*0.28),scale=1080:608:flags=lanczos,zoompan=z='1.0+0.10*on/90':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=90:s=1080x608:fps=30[fg];[bg][fg]overlay=0:(H-h)/2,format=yuv420p",
      "-c:v", "libx264", "-crf", "20", "-preset", "veryfast", "-r", "30", blurPadPath,
    ]);

    const lowResPath = path.join(tmpDir, "syn_lowres.mp4");
    await execFileAsync("ffmpeg", [
      "-v", "error", "-y", "-i", DIFFUSION_HOOK, "-t", "2.0",
      "-vf", "scale=480:854:flags=lanczos,format=yuv420p",
      "-c:v", "libx264", "-crf", "22", "-preset", "veryfast", lowResPath,
    ]);

    // 3. Calibrate & verify inspectFootageMotion
    const realForensics = await inspectFootageMotion(DIFFUSION_HOOK, { width: 1080, height: 1920 });
    const panForensics = await inspectFootageMotion(panCropPath, { width: 1080, height: 1920 });
    const blurForensics = await inspectFootageMotion(blurPadPath, { width: 1080, height: 1920 });
    const lowResForensics = await inspectFootageMotion(lowResPath, { width: 1080, height: 1920 });
    console.log("[CALIBRATION] realDiffusion:", realForensics);
    console.log("[CALIBRATION] synPanCrop:", panForensics);
    console.log("[CALIBRATION] synBlurZoompan:", blurForensics);
    console.log("[CALIBRATION] synLowRes:", lowResForensics);

    assert.equal(realForensics.hasBlurredPillarbox, false, "real diffusion hook must NOT trigger blurred pillarbox");
    assert.equal(realForensics.suspectedStaticPan, false, "real diffusion hook must NOT trigger static pan");
    assert.equal(panForensics.suspectedStaticPan, true, "synthetic FFmpeg pan-crop MUST trigger suspectedStaticPan");
    assert.equal(blurForensics.hasBlurredPillarbox, true, "synthetic blurred-pillarbox MUST trigger hasBlurredPillarbox");
    assert.equal(blurForensics.suspectedStaticPan, true, "synthetic zoompan MUST trigger suspectedStaticPan");
    assert.ok(lowResForensics.shortEdgePx < 720, "low-res clip short edge must be < 720");
    console.log("[PASS] 2. inspectFootageMotion calibration passed cleanly");

    // 4. Critique checks for footage forensics + still_motion exemption
    const badCritique = await critiqueScene({
      scene: {
        schemaVersion: "2.0",
        resolution: { width: 1080, height: 1920 },
        fps: 30,
        shots: [
          { id: "s_pan", kind: "footage", durationSec: 2.0, footage: { path: panCropPath, keepAudio: false, fit: "cover" } },
          { id: "s_blur", kind: "footage", durationSec: 2.0, footage: { path: blurPadPath, keepAudio: false, fit: "cover" } },
          { id: "s_low", kind: "footage", durationSec: 2.0, footage: { path: lowResPath, keepAudio: false, fit: "cover" } },
        ],
      },
      strict: true,
    });
    const codes = new Set(badCritique.issues.map((i) => i.code));
    assert.ok(codes.has("FOOTAGE_SUSPECTED_STATIC_PAN"), `expected FOOTAGE_SUSPECTED_STATIC_PAN, got ${[...codes]}`);
    assert.ok(codes.has("FOOTAGE_PILLARBOX_OR_BLUR_PAD"), `expected FOOTAGE_PILLARBOX_OR_BLUR_PAD, got ${[...codes]}`);
    assert.ok(codes.has("FOOTAGE_LOW_RESOLUTION"), `expected FOOTAGE_LOW_RESOLUTION, got ${[...codes]}`);

    const exemptCritique = await critiqueScene({
      scene: {
        schemaVersion: "2.0",
        resolution: { width: 1080, height: 1920 },
        fps: 30,
        shots: [
          { id: "s_pan_ok", kind: "footage", durationSec: 2.0, footage: { path: panCropPath, keepAudio: false, fit: "cover", sourceKind: "still_motion" } },
        ],
      },
      strict: true,
    });
    assert.equal(
      exemptCritique.issues.some((i) => i.code === "FOOTAGE_SUSPECTED_STATIC_PAN"),
      false,
      "explicit sourceKind='still_motion' must suppress FOOTAGE_SUSPECTED_STATIC_PAN",
    );
    console.log("[PASS] 3. critiqueScene footage forensics & still_motion exemption");

    // 5. Multi-clip compose-from-app (hook + cutaway + closing + narrative-arc) + CLI cinemaHint
    const shortVoPath = path.join(tmpDir, "vo-4s.mp3");
    await execFileAsync("ffmpeg", ["-v", "error", "-y", "-i", VO_MP3, "-t", "4.0", "-c:a", "libmp3lame", "-b:a", "128k", shortVoPath]);
    const uiMap = await analyzeAppDeep({ videoPath: UI_RECORDING, sampleIntervalSec: 0.5 });
    const multiScene = composeFromApp({
      uiMap,
      diffusionHookPath: DIFFUSION_HOOK,
      diffusionCutawayPaths: [DIFFUSION_HOOK],
      diffusionClosingPath: DIFFUSION_HOOK,
      narrativeArc: "pov_journey",
      logoPath: cleanLogoPath,
      voiceoverPath: shortVoPath,
      bgmPath: BGM_MP3,
      brand: "Green SM",
      cta: "Đặt xe ngay",
      aspectRatio: "9:16",
    });
    assert.equal(multiScene.transitionTimingMode, "preserve_total", "multi-clip scene must default to preserve_total");
    const footageShots = multiScene.shots.filter((s) => s.kind === "footage");
    assert.equal(footageShots.length, 3, "expected 3 footage shots (hook + cutaway + closing)");
    const multiCritique = await critiqueScene({ scene: multiScene, strict: true });
    assert.equal(multiCritique.ok, true, `multi-clip scene failed strict critique: ${JSON.stringify(multiCritique.issues)}`);

    // CLI compose-from-app with zero footage emits cinemaHint
    const zeroScenePath = path.join(tmpDir, "zero.json");
    const { stdout: zeroOut } = await runCli(["compose-from-app", UI_RECORDING, "--interval", "1.0", "--out", zeroScenePath]);
    const zeroJson = JSON.parse(zeroOut);
    assert.ok(typeof zeroJson.cinemaHint === "string" && zeroJson.cinemaHint.includes("generate_video"), "expected cinemaHint when no footage passed");

    // CLI align-voice --text standalone (NO --scene required!)
    const standaloneAlignPath = path.join(tmpDir, "vo-aligned.json");
    const { stdout: standaloneOut } = await runCli([
      "align-voice",
      "--text", "Gọi xe điện, chỉ với một chạm. Giá rõ ràng, đi xanh an tâm.",
      "--audio", VO_MP3,
      "--out", standaloneAlignPath,
    ]);
    const standaloneJson = JSON.parse(standaloneOut);
    assert.equal(standaloneJson.ok, true, "standalone align-voice must return ok:true");
    assert.equal(standaloneJson.alignmentSource, "audio_silencedetect");
    assert.ok(standaloneJson.wordCount >= 10 && Array.isArray(standaloneJson.words), "standalone align-voice must return distributed words[]");
    assert.ok(Array.isArray(standaloneJson.segments) && standaloneJson.segments.length >= 1, "standalone align-voice must return segments[]");

    // CLI align-voice --text with --scene without transcript.json
    const alignedPath = path.join(tmpDir, "aligned.json");
    const { stdout: alignOut } = await runCli([
      "align-voice",
      "--text", "Gọi xe điện, chỉ với một chạm. Giá rõ ràng, đi xanh an tâm.",
      "--audio", VO_MP3,
      "--scene", zeroScenePath,
      "--out", alignedPath,
    ]);
    const alignJson = JSON.parse(alignOut);
    assert.equal(alignJson.alignmentSource, "audio_silencedetect", "align-voice --text should use audio_silencedetect fallback");
    console.log("[PASS] 4. Multi-clip composeFromApp + cinemaHint + align-voice --text");

    // 6. footage.grade render + auditRenderedVideo pass/fail
    const gradedOut = path.join(tmpDir, "graded_ok.mp4");
    const gradedGrid = path.join(tmpDir, "audit_grid.png");
    const gradedScenePath = path.join(tmpDir, "graded_scene.json");
    const gradedScene = {
      schemaVersion: "2.0",
      resolution: { width: 540, height: 960 },
      fps: 30,
      shots: [
        {
          id: "f1",
          kind: "footage",
          durationSec: 5.0,
          footage: {
            path: DIFFUSION_HOOK,
            keepAudio: false,
            fit: "cover",
            sourceKind: "diffusion",
            grade: { contrast: 1.06, saturation: 1.12, brightness: 0.02, warmth: 0.05 },
          },
        },
      ],
      audio: {
        bgm: { path: BGM_MP3, startSec: 12, volumeDb: 0, fadeInSec: 0.1, fadeOutSec: 0.2, loop: true },
        normalizeLoudness: true,
      },
    };
    await writeFile(gradedScenePath, JSON.stringify(gradedScene, null, 2), "utf8");
    await renderVideo({ scene: gradedScene, outputPath: gradedOut, skipCritique: true });
    const auditOk = await auditRenderedVideo({
      videoPath: gradedOut,
      scenePath: gradedScenePath,
      outGridPath: gradedGrid,
      sampleIntervalSec: 0.5,
    });
    console.log("[AUDIT OK]", auditOk);
    assert.equal(auditOk.ok, true, `expected auditOk=true, failures=${JSON.stringify(auditOk.failures)}`);
    assert.equal(auditOk.audioSampleRateHz, 48000);
    assert.equal(auditOk.audioChannels, 2);
    const gridStat = await readFile(gradedGrid);
    assert.ok(gridStat.byteLength > 1000, "audit grid image must be non-empty PNG");

    // Negative check: black video without audio must fail audit
    const badVidPath = path.join(tmpDir, "black_no_audio.mp4");
    await execFileAsync("ffmpeg", [
      "-v", "error", "-y", "-f", "lavfi", "-i", "color=c=black:s=540x960:r=30:d=2.0",
      "-c:v", "libx264", "-pix_fmt", "yuv420p", badVidPath,
    ]);
    const auditBad = await auditRenderedVideo({ videoPath: badVidPath });
    assert.equal(auditBad.ok, false, "black video without audio must fail audit");
    assert.ok(auditBad.failures.some((f) => f.includes("Black frame")), "must report black frame span");
    assert.ok(auditBad.failures.some((f) => f.includes("Missing audio")), "must report missing audio");
    console.log("[PASS] 5. footage.grade render + auditRenderedVideo pass/fail");

    console.log("\nALL v5-cinema-hybrid tests PASSED!");
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
}

run().catch((err) => {
  console.error(err instanceof Error ? err.stack ?? err.message : String(err));
  process.exit(1);
});
