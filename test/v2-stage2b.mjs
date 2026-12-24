import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { createCanvas } from "@napi-rs/canvas";
import {
  applyBeatSyncToShotFrames,
  blendRgbaOverRgba,
  buildAudioFilterGraph,
  buildShotTransitionFilter,
  computeOverlayAnimState,
  createOverlaySession,
  getSafeZoneRects,
  listTypographyPresets,
  normalizeScene,
  preflight,
  renderContactSheet,
  renderPreview,
  renderVideo,
  validateSceneAny,
} from "../dist/index.js";

const execFileAsync = promisify(execFile);
const ROOT = process.cwd();
const OUT_DIR = path.join(ROOT, "test", "out", "v2-stage2b");
const CACHE_DIR = path.join(OUT_DIR, "cache");

async function runFfmpeg(args) {
  await execFileAsync("ffmpeg", ["-y", "-v", "error", ...args], { maxBuffer: 4 * 1024 * 1024 });
}

async function ffprobeJson(filePath) {
  const { stdout } = await execFileAsync(
    "ffprobe",
    ["-v", "error", "-print_format", "json", "-show_streams", "-show_format", "-count_frames", filePath],
    { maxBuffer: 4 * 1024 * 1024 },
  );
  return JSON.parse(stdout);
}

async function sha256File(filePath) {
  return createHash("sha256").update(await readFile(filePath)).digest("hex");
}

async function measureMeanVolumeDb(filePath, startSec, durationSec) {
  const { stderr } = await execFileAsync(
    "ffmpeg",
    ["-v", "info", "-ss", String(startSec), "-t", String(durationSec), "-i", filePath, "-af", "volumedetect", "-f", "null", "-"],
    { maxBuffer: 4 * 1024 * 1024 },
  );
  const match = stderr.match(/mean_volume:\s*(-?\d+(?:\.\d+)?)\s*dB/);
  assert.ok(match, `Could not parse mean_volume from ffmpeg output: ${stderr}`);
  return Number(match[1]);
}

function renderBrandWordmarkPng() {
  const canvas = createCanvas(260, 56);
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#F8FAFC";
  ctx.beginPath();
  ctx.arc(22, 28, 12, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = "#0B0E14";
  ctx.beginPath();
  ctx.arc(26, 28, 5, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = "#F8FAFC";
  ctx.font = '600 28px "Be Vietnam Pro", "Segoe UI Variable", "Segoe UI", Arial, sans-serif';
  ctx.letterSpacing = "2px";
  ctx.textBaseline = "middle";
  ctx.fillText("KODO PAY", 48, 29);
  return canvas.toBuffer("image/png");
}

function drawRealisticAppUiPng() {
  const canvas = createCanvas(390, 844);
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#000000";
  ctx.fillRect(0, 0, 390, 844);
  const fontStack = '"Be Vietnam Pro", "Segoe UI Variable", "Segoe UI", Arial, sans-serif';
  ctx.fillStyle = "#94A3B8";
  ctx.font = `500 15px ${fontStack}`;
  ctx.fillText("Số dư khả dụng", 28, 118);
  ctx.fillStyle = "#F8FAFC";
  ctx.font = `600 38px ${fontStack}`;
  ctx.fillText("148.500.000 đ", 28, 166);
  ctx.fillStyle = "#111622";
  ctx.fillRect(28, 206, 334, 152);
  ctx.strokeStyle = "#38BDF8";
  ctx.lineWidth = 3;
  ctx.beginPath();
  const points = [312, 296, 304, 272, 278, 246, 232];
  points.forEach((py, idx) => (idx === 0 ? ctx.moveTo(48, py) : ctx.lineTo(48 + idx * 48, py)));
  ctx.stroke();
  const rows = [["Chuyển tới Tokyo", "-12.400.000 đ"], ["Nhận từ Singapore", "+45.000.000 đ"], ["Thanh toán AWS", "-3.280.000 đ"]];
  rows.forEach(([label, amt], idx) => {
    const ry = 412 + idx * 78;
    ctx.fillStyle = "#0D111A";
    ctx.fillRect(28, ry, 334, 62);
    ctx.fillStyle = "#E2E8F0";
    ctx.font = `500 16px ${fontStack}`;
    ctx.fillText(label, 44, ry + 37);
    ctx.fillStyle = amt.startsWith("+") ? "#4ADE80" : "#F8FAFC";
    ctx.fillText(amt, 218, ry + 37);
  });
  return canvas.toBuffer("image/png");
}

async function generateSyntheticAssets() {
  const uiStillPath = path.join(OUT_DIR, "app-ui.png");
  const clipPath = path.join(OUT_DIR, "clip-ui.mp4");
  const bgmPath = path.join(OUT_DIR, "bgm.wav");
  const voicePath = path.join(OUT_DIR, "voiceover.wav");
  const logoPath = path.join(OUT_DIR, "logo.png");
  const zeroBytesPath = path.join(OUT_DIR, "zero.wav");
  const corruptFontPath = path.join(OUT_DIR, "corrupt.ttf");
  await writeFile(uiStillPath, drawRealisticAppUiPng());
  await writeFile(logoPath, renderBrandWordmarkPng());
  await runFfmpeg([
    "-loop", "1", "-framerate", "30", "-t", "4", "-i", uiStillPath,
    "-f", "lavfi", "-i", "sine=frequency=180:sample_rate=48000:duration=4",
    "-c:v", "libx264", "-preset", "ultrafast", "-crf", "20", "-pix_fmt", "yuv420p",
    "-c:a", "aac", "-b:a", "128k", "-shortest", clipPath,
  ]);
  await runFfmpeg(["-f", "lavfi", "-i", "sine=frequency=220:sample_rate=48000:duration=2", "-c:a", "pcm_s16le", bgmPath]);
  await runFfmpeg(["-f", "lavfi", "-i", "sine=frequency=660:sample_rate=48000:duration=1", "-c:a", "pcm_s16le", voicePath]);
  await writeFile(zeroBytesPath, Buffer.alloc(0));
  await writeFile(corruptFontPath, Buffer.from("not a valid font file", "utf8"));
  return { clipPath, bgmPath, voicePath, logoPath, zeroBytesPath, corruptFontPath };
}

function verifyPureHelpers() {
  const typoPresets = listTypographyPresets();
  assert.equal(typoPresets.length, 4);
  typoPresets[0].ctaFillRgb[0] = 1;
  assert.notEqual(listTypographyPresets()[0].ctaFillRgb[0], 1);

  const beat = applyBeatSyncToShotFrames([33, 28, 29], 30, { bpm: 120, offsetSec: 0, snapMode: "nearest" });
  assert.deepEqual(beat.snappedBoundariesSec, [1, 2]);
  assert.equal(beat.frameCounts.reduce((a, b) => a + b, 0), 90);
  const customBeat = applyBeatSyncToShotFrames([35, 35], 30, { beatTimesSec: [0.5, 1.0, 1.5], offsetSec: 0, snapMode: "floor" });
  assert.deepEqual(customBeat.snappedBoundariesSec, [1.0]);

  const tiktok = getSafeZoneRects("tiktok", 1080, 1920);
  assert.equal(tiktok.obstructedRects.length, 3);
  assert.equal(getSafeZoneRects("none", 1080, 1920).obstructedRects.length, 0);

  assert.equal(buildAudioFilterGraph({ outputDurationSec: 3, baseInputIndex: 1 }).mapAudioLabel, null);
  const fullAudio = buildAudioFilterGraph({
    outputDurationSec: 3,
    clipAudioSource: { path: "clip.mp4", startSec: 0 },
    audioConfig: {
      clipAudio: { enabled: true, volumeDb: -6, fadeInSec: 0, fadeOutSec: 0 },
      bgm: { path: "bgm.wav", startSec: 0, volumeDb: -12, fadeInSec: 0.3, fadeOutSec: 0.4, loop: true },
      voiceover: { path: "vo.wav", startSec: 0.8, volumeDb: 0, fadeInSec: 0.05, fadeOutSec: 0.1 },
      ducking: { enabled: true, thresholdDb: -26, ratio: 6, attackMs: 25, releaseMs: 280 },
      normalizeLoudness: true,
    },
    baseInputIndex: 2,
  });
  assert.equal(fullAudio.duckingApplied, true);
  assert.equal(fullAudio.activeTracks.length, 3);
  const joined = fullAudio.filterParts.join(";");
  assert.ok(joined.includes("sidechaincompress=") && joined.includes("normalize=0") && joined.includes("alimiter=") && joined.includes("loudnorm="));
}

function verifyOverlayAnimPure() {
  const sample = {
    id: "h1", kind: "headline", slot: "top_safe", startSec: 0.5, endSec: 2.5, text: "Chuyển tiền quốc tế",
    fontFamily: "Be Vietnam Pro", fontSizePx: 78, fontWeight: 600, lineHeight: 1.08, letterSpacingEm: -0.028,
    uppercase: false, textShadow: false, buttonShape: "square", colorRgb: [248, 250, 252],
    accentRgb: [248, 250, 252], align: "left", opacity: 1, offsetXPx: 0, offsetYPx: 0,
    enterAnimation: "fade_up", exitAnimation: "mask_reveal", enterDurationSec: 0.4, exitDurationSec: 0.3,
  };
  assert.equal(computeOverlayAnimState(sample, 0.2, 720, 1280).visible, false);
  assert.ok(computeOverlayAnimState(sample, 0.65, 720, 1280).stateKey.startsWith("in:"));
  assert.equal(computeOverlayAnimState(sample, 1.2, 720, 1280).stateKey, "hold");
  assert.ok(computeOverlayAnimState(sample, 2.35, 720, 1280).stateKey.startsWith("out:"));
  assert.equal(computeOverlayAnimState(sample, 2.5, 720, 1280).visible, false);
  const crossfadeNorm = normalizeScene({
    schemaVersion: "2.0",
    fps: 30,
    shots: [
      { id: "s0", durationSec: 2.0 },
      { id: "s1", durationSec: 2.0, transitionIn: { type: "crossfade", durationSec: 0.3 } },
    ],
    overlays: [
      { id: "o0", kind: "headline", slot: "top_safe", shotId: "s0", text: "Shot zero" },
      { id: "o1", kind: "headline", slot: "top_safe", shotId: "s1", text: "Shot one" },
    ],
  });
  assert.ok(
    crossfadeNorm.overlays[0].endSec <= crossfadeNorm.overlays[1].startSec + 1e-6,
    `Expected shotId overlay to end before crossfade overlap (${crossfadeNorm.overlays[0].endSec} vs ${crossfadeNorm.overlays[1].startSec})`,
  );
  const dstPixel = new Uint8Array([255, 255, 255, 128]);
  blendRgbaOverRgba(dstPixel, new Uint8Array([255, 255, 255, 1]));
  assert.deepEqual(Array.from(dstPixel), [255, 255, 255, 128]);
}

async function verifyNegativeCases(assets) {
  assert.throws(() => validateSceneAny({ schemaVersion: "2.0", shots: [{ id: "s1", durationSec: 1 }], beatSync: {} }));
  assert.throws(() => validateSceneAny({ schemaVersion: "2.0", shots: [{ id: "s1", durationSec: 1 }], overlays: [{ id: "o1", kind: "headline" }] }));
  assert.throws(() => validateSceneAny({ schemaVersion: "2.0", shots: [{ id: "s1", durationSec: 1 }], overlays: [{ id: "o1", kind: "logo" }] }));
  assert.throws(() => validateSceneAny({ schemaVersion: "2.0", shots: [{ id: "s1", durationSec: 1 }], overlays: [{ id: "o1", kind: "headline", text: "A", startSec: 2, endSec: 1 }] }));
  assert.throws(() => normalizeScene({ schemaVersion: "2.0", shots: [{ id: "s1", durationSec: 1 }], overlays: [{ id: "o1", kind: "headline", text: "A", shotId: "missing" }] }));
  await assert.rejects(() =>
    renderVideo({
      scene: { schemaVersion: "2.0", resolution: { width: 360, height: 640 }, shots: [{ id: "s1", durationSec: 1 }], audio: { bgm: { path: assets.zeroBytesPath } } },
      outputPath: path.join(OUT_DIR, "fail-audio.mp4"),
      cacheDir: CACHE_DIR,
    }),
  );
  await assert.rejects(() =>
    renderVideo({
      scene: { schemaVersion: "2.0", resolution: { width: 360, height: 640 }, shots: [{ id: "s1", durationSec: 1 }], overlays: [{ id: "bad-logo", kind: "logo", imagePath: assets.zeroBytesPath }] },
      outputPath: path.join(OUT_DIR, "fail-logo.mp4"),
      cacheDir: CACHE_DIR,
    }),
  );
  await assert.rejects(() =>
    renderVideo({
      scene: { schemaVersion: "2.0", resolution: { width: 360, height: 640 }, shots: [{ id: "s1", durationSec: 1 }], overlays: [{ id: "bad-font", kind: "headline", text: "Test", fontPath: assets.corruptFontPath }] },
      outputPath: path.join(OUT_DIR, "fail-font.mp4"),
      cacheDir: CACHE_DIR,
    }),
  );
}

async function verifyStraightRgbaSession() {
  const session = await createOverlaySession({ width: 360, height: 640, overlays: [], safeZone: "tiktok" });
  const rgba = session.renderFrameRgba(0);
  assert.ok(rgba && rgba.byteLength === 360 * 640 * 4);
  const pixelIdx = (10 * 360 + 20) * 4;
  assert.ok(rgba[pixelIdx + 3] > 20 && rgba[pixelIdx + 3] < 80, `Expected translucent safe-zone alpha, got ${rgba[pixelIdx + 3]}`);
  assert.ok(rgba[pixelIdx] > 200, `Expected straight RGBA red channel > 200 (not premultiplied), got ${rgba[pixelIdx]}`);
}

async function verifyEmpiricalDucking(assets) {
  const duckedPath = path.join(OUT_DIR, "duck-probe.wav");
  const graph = buildAudioFilterGraph({
    outputDurationSec: 2.4,
    audioConfig: {
      clipAudio: { enabled: false, volumeDb: 0, fadeInSec: 0, fadeOutSec: 0 },
      bgm: { path: assets.bgmPath, startSec: 0, volumeDb: -6, fadeInSec: 0, fadeOutSec: 0, loop: true },
      voiceover: { path: assets.voicePath, startSec: 0.8, volumeDb: 0, fadeInSec: 0, fadeOutSec: 0 },
      ducking: { enabled: true, thresholdDb: -26, ratio: 8, attackMs: 20, releaseMs: 120 },
      normalizeLoudness: false,
    },
    baseInputIndex: 0,
  });
  const bgmDuckFilters = [...graph.filterParts.filter((part) => !part.includes("amix=")), "[a_vo_mix]anullsink"];
  await runFfmpeg([...graph.inputArgs, "-filter_complex", bgmDuckFilters.join(";"), "-map", "[a_bgm_duck]", "-c:a", "pcm_s16le", duckedPath]);
  const beforeDb = await measureMeanVolumeDb(duckedPath, 0.1, 0.5);
  const duringDb = await measureMeanVolumeDb(duckedPath, 1.0, 0.6);
  assert.ok(beforeDb - duringDb >= 3.0, `Expected BGM ducking >= 3 dB, got before=${beforeDb}dB during=${duringDb}dB`);
  return { beforeDb, duringDb };
}

function buildStage2bScene(assets) {
  return {
    schemaVersion: "2.0",
    resolution: { width: 720, height: 1280 },
    fps: 30,
    lighting: { preset: "dramatic_rim" },
    typographyPreset: "editorial_clean",
    screenClip: { path: assets.clipPath, startSec: 0, keepAudio: true },
    beatSync: { bpm: 120, offsetSec: 0, snapMode: "nearest" },
    shots: [
      { id: "hook", durationSec: 1.08, framing: "bottom_peek", motion: { preset: "rise_in" }, background: { type: "solid", rgb: [11, 14, 20] } },
      { id: "demo", durationSec: 0.95, framing: "bottom_peek", motion: { preset: "tilt_settle" }, transitionIn: { type: "crossfade", durationSec: 0.3 }, background: { type: "solid", rgb: [15, 19, 27] } },
      { id: "cta", durationSec: 0.97, framing: "top_heavy", motion: { preset: "hero_outro" }, lighting: { preset: "studio_dark" }, background: { type: "solid", rgb: [11, 14, 20] } },
    ],
    overlays: [
      { id: "headline-1", kind: "headline", slot: "top_safe", shotId: "hook", text: "Chuyển tiền quốc tế\ntrong ba giây", enterAnimation: "mask_reveal" },
      { id: "sub-1", kind: "subheadline", slot: "top_safe", shotId: "hook", text: "Phí minh bạch, tỷ giá thực theo từng phút.", colorRgb: [168, 179, 196], enterAnimation: "fade_up" },
      { id: "headline-2", kind: "headline", slot: "top_safe", shotId: "demo", text: "Một chạm cho\nmọi hóa đơn", enterAnimation: "fade_up" },
      { id: "brand-logo", kind: "logo", slot: "bottom_safe", shotId: "cta", imagePath: assets.logoPath, maxHeightPx: 40, enterAnimation: "fade_up", exitAnimation: "none" },
      { id: "cta-3", kind: "cta_pill", slot: "bottom_safe", shotId: "cta", text: "Mở tài khoản miễn phí", enterAnimation: "scale_pop", exitAnimation: "none" },
    ],
    audio: {
      clipAudio: { enabled: true, volumeDb: -12, fadeInSec: 0.1, fadeOutSec: 0.1 },
      bgm: { path: assets.bgmPath, startSec: 0, volumeDb: -10, fadeInSec: 0.25, fadeOutSec: 0.35, loop: true },
      voiceover: { path: assets.voicePath, startSec: 0.8, volumeDb: 0, fadeInSec: 0.05, fadeOutSec: 0.08 },
      ducking: { enabled: true, thresholdDb: -26, ratio: 6, attackMs: 25, releaseMs: 220 },
      normalizeLoudness: false,
    },
  };
}

async function verifyVideoArtifact(filePath, expectedFrames) {
  const fileStat = await stat(filePath);
  assert.ok(fileStat.size > 0);
  const probe = await ffprobeJson(filePath);
  const video = probe.streams.find((stream) => stream.codec_type === "video");
  const audio = probe.streams.find((stream) => stream.codec_type === "audio");
  assert.ok(video && audio, "Expected both video and audio streams");
  assert.equal(video.pix_fmt, "yuv420p");
  assert.equal(Number(video.nb_read_frames), expectedFrames);
  assert.equal(Number(audio.sample_rate), 48000);
  assert.equal(audio.channels, 2);
}

async function verifyVideoPipelineRuns(scene) {
  const outMp4 = path.join(OUT_DIR, "v2-stage2b-ad.mp4");
  const cold = await renderVideo({ scene, outputPath: outMp4, cacheDir: CACHE_DIR });
  assert.equal(cold.step2CacheHit, false);
  assert.equal(cold.step3Applied, true);
  assert.equal(cold.outputTotalFrames, 81);
  await verifyVideoArtifact(outMp4, 81);

  const editedScene = structuredClone(scene);
  editedScene.shots[1].transitionIn = { type: "cut" };
  editedScene.shots[2].transitionIn = { type: "crossfade", durationSec: 0.3 };
  editedScene.typographyPreset = "editorial_serif";
  editedScene.edgeScrims = [{ position: "top", colorRgb: [8, 10, 16], opacity: 0.4, heightRatio: 0.28 }];
  editedScene.overlays[0].text = "Thanh toán toàn cầu\nkhông phí ẩn";
  editedScene.audio.bgm.volumeDb = -16;
  editedScene.audio.bgm.loop = false;
  editedScene.audio.clipAudio.enabled = false;
  const editedMp4 = path.join(OUT_DIR, "v2-stage2b-edited.mp4");
  const step3Only = await renderVideo({ scene: editedScene, outputPath: editedMp4, cacheDir: CACHE_DIR });
  assert.equal(step3Only.step2CacheHit, true);
  assert.equal(step3Only.pass1RenderedFrames, 0);
  assert.equal(step3Only.step3Applied, true);
  assert.equal(step3Only.outputTotalFrames, 81);
  assert.notEqual(await sha256File(outMp4), await sha256File(editedMp4));
  await verifyVideoArtifact(editedMp4, 81);

  const noCacheMp4 = path.join(OUT_DIR, "v2-stage2b-nocache.mp4");
  const inlineRun = await renderVideo({ scene, outputPath: noCacheMp4, cacheDir: CACHE_DIR, runtime: { enableStep2Cache: false } });
  assert.equal(inlineRun.step2CacheHit, false);
  assert.equal(inlineRun.step3Applied, true);
  await verifyVideoArtifact(noCacheMp4, 81);
  return { outMp4, cold, step3Only, inlineRun };
}

async function verifySheetsAndPreview(scene) {
  const sheetTiktok = path.join(OUT_DIR, "v2-stage2b-sheet-tiktok.png");
  const sheetPlain = path.join(OUT_DIR, "v2-stage2b-sheet-plain.png");
  const previewClean = path.join(OUT_DIR, "v2-stage2b-preview-clean.png");
  const sheetResA = await renderContactSheet({ scene, outputPath: sheetTiktok, cols: 3, rows: 3, cellWidth: 240, safeZone: "tiktok" });
  const sheetResB = await renderContactSheet({ scene, outputPath: sheetPlain, cols: 3, rows: 3, cellWidth: 240, safeZone: "none" });
  await renderPreview({ scene, outputPath: previewClean, progress: 0.2, transparent: false, safeZone: "none" });
  assert.equal(sheetResA.width, sheetResB.width);
  assert.notEqual(await sha256File(sheetTiktok), await sha256File(sheetPlain));
  return { sheetTiktok, sheetPlain, previewClean };
}

async function main() {
  await rm(OUT_DIR, { recursive: true, force: true });
  await mkdir(OUT_DIR, { recursive: true });
  const pre = await preflight();
  assert.equal(pre.ok, true);
  assert.equal(pre.canvasAvailable, true);
  assert.ok(pre.canvasFontCount > 0);
  verifyPureHelpers();
  verifyOverlayAnimPure();
  await verifyStraightRgbaSession();
  const assets = await generateSyntheticAssets();
  await verifyNegativeCases(assets);
  const duckingDb = await verifyEmpiricalDucking(assets);
  const scene = buildStage2bScene(assets);
  const timeline = normalizeScene(scene);
  assert.equal(timeline.outputTotalFrames, 81);
  assert.equal(timeline.overlays[0].textShadow, false);
  assert.ok(timeline.overlays[0].letterSpacingEm < 0);
  assert.equal(buildShotTransitionFilter(timeline, "[0:v]").hasCrossfade, true);
  const runs = await verifyVideoPipelineRuns(scene);
  const sheets = await verifySheetsAndPreview(scene);
  console.log(JSON.stringify({
    ok: true,
    canvasFontCount: pre.canvasFontCount,
    duckingBeforeDb: duckingDb.beforeDb,
    duckingDuringDb: duckingDb.duringDb,
    coldWallMs: Math.round(runs.cold.totalWallMs),
    step3OnlyWallMs: Math.round(runs.step3Only.totalWallMs),
    step3OnlyStep3Ms: Math.round(runs.step3Only.step3Ms),
    inlineNoCacheWallMs: Math.round(runs.inlineRun.totalWallMs),
    outputMp4: runs.outMp4,
    sheetTiktok: sheets.sheetTiktok,
    sheetPlain: sheets.sheetPlain,
    previewClean: sheets.previewClean,
  }, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
