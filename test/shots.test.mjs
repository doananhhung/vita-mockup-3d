import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readdir, rm, stat, utimes, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import {
  DEFAULT_DEVICE_ID,
  getLightingPreset,
  inspectMedia,
  listLightingPresets,
  listMotionPresets,
  normalizeScene,
  openScreenDecodePipe,
  renderContactSheet,
  renderPreview,
  renderVideo,
  Step2Cache,
  validateSceneAny,
} from "../dist/index.js";

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_DIR = path.join(__dirname, "out", "v2-stage2a");
const CACHE_DIR = path.join(OUT_DIR, "cache");

async function generateSyntheticClip(outPath, durationSec) {
  await execFileAsync("ffmpeg", [
    "-y", "-v", "error",
    "-f", "lavfi", "-i", `testsrc2=size=540x1170:rate=30:duration=${durationSec}`,
    "-f", "lavfi", "-i", `sine=frequency=520:sample_rate=48000:duration=${durationSec}`,
    "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
    "-c:a", "aac", "-b:a", "128k", "-shortest", outPath,
  ]);
}

async function generateSyntheticBgImage(outPath) {
  await execFileAsync("ffmpeg", [
    "-y", "-v", "error",
    "-f", "lavfi", "-i", "gradients=size=640x960:c0=0x1e293b:c1=0xf59e0b:nb_colors=2:duration=0.1",
    "-frames:v", "1", outPath,
  ]);
}

async function hashFrameAtIndex(clipPath, targetIdx) {
  const stream = openScreenDecodePipe(clipPath, 30, 120, 260);
  try {
    for (let idx = 0; idx <= targetIdx; idx++) {
      const frame = await stream.nextFrame();
      assert.ok(frame, `Expected source frame ${idx}`);
      if (idx === targetIdx) return createHash("sha256").update(frame).digest("hex");
    }
    throw new Error("Target frame index not reached");
  } finally {
    await stream.close();
  }
}

async function verifySegmentTrimAndPlaybackRate(clipPath) {
  const expectedFirstHash = await hashFrameAtIndex(clipPath, 30);
  const segStream = openScreenDecodePipe(clipPath, 30, 120, 260, {
    startSec: 1.0,
    endSec: 2.5,
    playbackRate: 0.75,
  });
  let frameCount = 0;
  let actualFirstHash = "";
  try {
    while (true) {
      const frame = await segStream.nextFrame();
      if (!frame) break;
      if (frameCount === 0) actualFirstHash = createHash("sha256").update(frame).digest("hex");
      frameCount += 1;
    }
  } finally {
    await segStream.close();
  }
  assert.equal(frameCount, 60, `Expected 60 frames for 1.5s @ 0.75x 30fps, got ${frameCount}`);
  assert.equal(actualFirstHash, expectedFirstHash, "First trimmed frame must match source frame at 1.0s");
}

function verifyWasmFallibleErrorHandling() {
  const require = createRequire(import.meta.url);
  const wasm = require(path.resolve(__dirname, "..", "pkg", "vita_mockup_wasm.js"));
  const metaJson = JSON.stringify({ frameWidth: 4, frameHeight: 4, bboxX: 0, bboxY: 0, bboxW: 0, bboxH: 0, screens: [] });
  const imageParams = JSON.stringify({ anisoMaxTaps: 8, glassReflectionIntensity: 0.04, background: { type: "image", dim: 0.2, vignette: 0.2 }, rgbaOutput: false });
  const emptyU8 = new Uint8Array(0);

  assert.throws(() => wasm.composite_pass2_frame(metaJson, emptyU8, emptyU8, emptyU8, undefined, 0, 0, imageParams), /requires bg_rgb24 buffer/);
  assert.throws(() => wasm.composite_pass2_frame_v2(metaJson, emptyU8, emptyU8, emptyU8, undefined, 0, 0, new Uint8Array(9), imageParams), /length 9 != expected 48/);

  const solidParams = JSON.stringify({ anisoMaxTaps: 8, glassReflectionIntensity: 0.04, background: { type: "solid", rgb: [12, 34, 56] }, rgbaOutput: false });
  const solidOut = wasm.composite_pass2_frame_v2(metaJson, emptyU8, emptyU8, emptyU8, undefined, 0, 0, undefined, solidParams);
  assert.equal(solidOut.length, 48);
  assert.deepEqual([...solidOut.slice(0, 3)], [12, 34, 56]);
}

function verifyPresetImmutabilityAndLightingPrecedence() {
  const presetCopy = getLightingPreset("dramatic_rim");
  const origColor0 = presetCopy.lights[0].colorRgb[0];
  presetCopy.lights[0].colorRgb[0] = 0;
  assert.equal(getLightingPreset("dramatic_rim").lights[0].colorRgb[0], origColor0, "getLightingPreset must deep-clone");

  const listCopy = listLightingPresets();
  listCopy[0].lights[0].intensity = 999;
  assert.notEqual(listLightingPresets()[0].lights[0].intensity, 999, "listLightingPresets must deep-clone");

  // Shot switching lighting.preset must NOT inherit stale scene-level custom overrides
  const probeA = normalizeScene({
    schemaVersion: "2.0",
    lighting: { preset: "studio_dark", envPreset: "studio_bright", envIntensity: 0.5, spotIntensity: 0.9, lights: [{ role: "key", kind: "spot", azimuthDeg: 0, elevationDeg: 0, distance: 0.4, colorRgb: [1, 2, 3], intensity: 0.8 }] },
    shots: [
      { id: "switch-preset", durationSec: 1, lighting: { preset: "dramatic_rim" } },
      { id: "explicit-lights", durationSec: 1, lighting: { lights: [{ role: "key", kind: "spot", azimuthDeg: -10, elevationDeg: 10, distance: 0.4, colorRgb: [255, 255, 255], intensity: 0.2 }] } },
    ],
  });
  assert.equal(probeA.shots[0].lighting.envPreset, "studio");
  assert.equal(probeA.shots[0].lighting.envIntensity, 0.95);
  assert.equal(probeA.shots[0].lighting.lights.length, 3);
  assert.equal(probeA.shots[1].lighting.lights[0].intensity, 0.2, "Scene spotIntensity must not overwrite shot explicit lights");
}

async function verifySharedLruEviction() {
  const lruDir = path.join(OUT_DIR, "lru-test");
  await mkdir(path.join(lruDir, "step2"), { recursive: true });
  await mkdir(path.join(lruDir, "0123456789abcdef01234567"), { recursive: true });
  const active = path.join(lruDir, "cuts-v1", "active.mp4");
  await mkdir(path.dirname(active), { recursive: true });
  await writeFile(active, Buffer.alloc(120000, 4));
  const oldStep1File = path.join(lruDir, "0123456789abcdef01234567", "f00000.vp1c");
  const oldStep2File = path.join(lruDir, "step2", "old-step2-key.mp4");
  const freshStep2File = path.join(lruDir, "step2", "fresh-step2-key.mp4");
  await Promise.all([
    writeFile(oldStep1File, Buffer.alloc(60000, 1)),
    writeFile(oldStep2File, Buffer.alloc(60000, 2)),
    writeFile(freshStep2File, Buffer.alloc(60000, 3)),
  ]);
  const past = new Date(Date.now() - 120_000);
  await Promise.all([utimes(active, past, past), utimes(oldStep1File, past, past), utimes(oldStep2File, past, past)]);

  const step2Cache = new Step2Cache(lruDir, 90_000);
  await step2Cache.touchAndEnforceBudget("fresh-step2-key");
  assert.equal(existsSync(freshStep2File), true);
  assert.equal(existsSync(active), true);
  assert.equal(existsSync(oldStep1File), false);
  assert.equal(existsSync(oldStep2File), false);
}

async function verifyCorruptImageFailsFastBeforeStep1() {
  const badCacheDir = path.join(OUT_DIR, "failfast-cache");
  const emptyPng = path.join(OUT_DIR, "empty.png");
  await writeFile(emptyPng, Buffer.alloc(0));
  await assert.rejects(
    () =>
      renderVideo({
        scene: {
          schemaVersion: "2.0",
          resolution: { width: 360, height: 640 },
          shots: [{ id: "corrupt-bg", durationSec: 0.5, background: { type: "image", path: emptyPng } }],
        },
        outputPath: path.join(OUT_DIR, "should-not-exist.mp4"),
        cacheDir: badCacheDir,
      }),
    /empty\.png/,
  );
  assert.equal(existsSync(badCacheDir), false, "Corrupt image must fail BEFORE Step 1 writes cache");
}

function buildShot1Hook() {
  return {
    id: "hook-rise",
    durationSec: 1.0,
    framing: "bottom_peek",
    motion: { preset: "rise_in", yawStartDeg: -24, yawEndDeg: 10 },
    lighting: { preset: "dramatic_rim" },
    background: { type: "mesh_gradient", topLeftRgb: [12, 18, 36], topRightRgb: [28, 16, 48], bottomLeftRgb: [10, 32, 42], bottomRightRgb: [18, 22, 34] },
  };
}

function buildShot2Zoom(clipPath) {
  return {
    id: "demo-zoom",
    durationSec: 1.0,
    framing: "center",
    motion: { preset: "focus_zoom", cameraDistance: 0.42 },
    focusRect: [0.1, 0.25, 0.8, 0.3],
    lighting: { preset: "studio_bright", spotIntensity: 0.16 },
    background: { type: "radial_gradient", innerRgb: [248, 250, 255], outerRgb: [204, 214, 232], centerX: 0.5, centerY: 0.45, radius: 0.85 },
    screenSegment: { path: clipPath, startSec: 1.0, endSec: 2.5, playbackRate: 0.75, holdEndFrame: true, keepAudio: true },
  };
}

function buildShot3Dock(bgImgPath) {
  return {
    id: "cta-dock",
    durationSec: 1.0,
    framing: "left_third",
    motion: { preset: "side_dock" },
    lighting: {
      preset: "warm_golden",
      lights: [
        { role: "key", kind: "spot", azimuthDeg: -22, elevationDeg: 18, distance: 0.42, colorRgb: [255, 228, 188], intensity: 0.36, angleDeg: 20, softness: 0.94 },
        { role: "rim", kind: "directional", azimuthDeg: 128, elevationDeg: 20, distance: 1.0, colorRgb: [120, 200, 255], intensity: 0.44 },
      ],
    },
    background: { type: "image", path: bgImgPath, blur: 8, dim: 0.3, vignette: 0.35 },
  };
}

function buildV2MultishotScene(clipPath, bgImgPath) {
  return {
    schemaVersion: "2.0",
    deviceId: DEFAULT_DEVICE_ID,
    materialMode: "realistic",
    resolution: { width: 720, height: 1280 },
    fps: 30,
    lighting: { preset: "studio_dark" },
    shadow: { mode: "floating", opacity: 0.5 },
    glassReflectionIntensity: 0.035,
    screenClip: { path: clipPath, startSec: 0, playbackRate: 1.0, keepAudio: true },
    shots: [buildShot1Hook(), buildShot2Zoom(clipPath), buildShot3Dock(bgImgPath)],
  };
}

function verifySchemaAndCatalogs() {
  assert.equal(listLightingPresets().length, 7);
  for (const preset of ["rise_in", "orbit_showcase", "focus_zoom", "tilt_settle", "side_dock", "hero_outro"]) {
    assert.ok(listMotionPresets().includes(preset));
  }
  assert.throws(
    () => validateSceneAny({ schemaVersion: "2.0", shots: [{ id: "bad", durationSec: 1, screenSegment: { path: "x.mp4", startSec: 2, endSec: 1.5 } }] }),
    /endSec must be strictly greater than startSec/,
  );
  assert.throws(
    () => validateSceneAny({ schemaVersion: "2.0", shots: [{ id: "bad", durationSec: 1, focusRect: [0.7, 0.7, 0.5, 0.5] }] }),
    /focusRect/,
  );
  verifyPresetImmutabilityAndLightingPrecedence();
}

async function runRenderVerifications(v2Scene) {
  const outMp4 = path.join(OUT_DIR, "v2-multishot.mp4");
  const coldResult = await renderVideo({ scene: v2Scene, outputPath: outMp4, cacheDir: CACHE_DIR });
  assert.equal(coldResult.step2CacheHit, false);
  assert.equal(coldResult.pass1RenderedFrames, 90);
  const mp4Info = await inspectMedia(outMp4);
  assert.equal(mp4Info.videoCodec, "h264");
  assert.equal(mp4Info.pixelFormat, "yuv420p");
  assert.equal(mp4Info.hasAudio, true);

  const warmMp4 = path.join(OUT_DIR, "v2-multishot-step2-hit.mp4");
  const warmResult = await renderVideo({ scene: v2Scene, outputPath: warmMp4, cacheDir: CACHE_DIR });
  assert.equal(warmResult.step2CacheHit, true);
  assert.equal(warmResult.pass1RenderedFrames, 0);
  const [stCold, stWarm] = await Promise.all([stat(outMp4), stat(warmMp4)]);
  assert.equal(stCold.size, stWarm.size);

  const noStep2Mp4 = path.join(OUT_DIR, "v2-multishot-no-step2cache.mp4");
  const noStep2Result = await renderVideo({ scene: v2Scene, outputPath: noStep2Mp4, cacheDir: CACHE_DIR, runtime: { enableStep2Cache: false } });
  assert.equal(noStep2Result.step2CacheHit, false);
  assert.equal(noStep2Result.pass1RenderedFrames, 0);
  assert.equal((await inspectMedia(noStep2Mp4)).hasAudio, true);

  const draftMp4 = path.join(OUT_DIR, "v2-multishot-draft.mp4");
  const draftResult = await renderVideo({ scene: v2Scene, outputPath: draftMp4, cacheDir: CACHE_DIR, draft: true });
  const draftInfo = await inspectMedia(draftMp4);
  assert.equal(draftInfo.width, 360);
  assert.equal(draftInfo.height, 640);
  assert.equal(draftInfo.pixelFormat, "yuv420p");

  const sheetPath = path.join(OUT_DIR, "v2-sheet.png");
  const sheetResult = await renderContactSheet({ scene: v2Scene, outputPath: sheetPath, cols: 3, rows: 3, cellWidth: 240 });
  assert.ok(existsSync(sheetPath));
  return { outMp4, coldResult, warmResult, noStep2Result, draftResult, sheetResult };
}

async function verifyDuplicateStep1KeyDedup(clipPath) {
  const dedupCacheDir = path.join(OUT_DIR, "dedup-cache");
  const dedupOut = path.join(OUT_DIR, "v2-dedup-shots.mp4");
  const sharedShotBase = {
    durationSec: 0.5,
    framing: "center",
    motion: { preset: "hero_reveal", yawStartDeg: -12, yawEndDeg: 12 },
    lighting: { preset: "studio_dark" },
  };
  const dedupResult = await renderVideo({
    scene: {
      schemaVersion: "2.0",
      resolution: { width: 360, height: 640 },
      fps: 30,
      screenClip: { path: clipPath, startSec: 0, keepAudio: false },
      shots: [
        { ...sharedShotBase, id: "dup-1", background: { type: "solid", rgb: [12, 16, 28] } },
        { ...sharedShotBase, id: "dup-2", background: { type: "linear_gradient", topRgb: [20, 28, 46], bottomRgb: [8, 12, 22] } },
      ],
    },
    outputPath: dedupOut,
    cacheDir: dedupCacheDir,
  });
  assert.equal(dedupResult.totalFrames, 30);
  assert.equal(dedupResult.pass1RenderedFrames, 15, "Identical Step 1 keys across 2 shots must render only once");
}

async function main() {
  await rm(OUT_DIR, { recursive: true, force: true });
  await mkdir(OUT_DIR, { recursive: true });

  verifySchemaAndCatalogs();
  verifyWasmFallibleErrorHandling();
  await verifySharedLruEviction();
  await verifyCorruptImageFailsFastBeforeStep1();

  const clipPath = path.join(OUT_DIR, "source-clip.mp4");
  const bgImgPath = path.join(OUT_DIR, "studio-bg.png");
  await Promise.all([generateSyntheticClip(clipPath, 4), generateSyntheticBgImage(bgImgPath)]);
  await verifySegmentTrimAndPlaybackRate(clipPath);

  await assert.rejects(
    () => renderPreview({ scene: { schemaVersion: "2.0", resolution: { width: 360, height: 640 }, shots: [{ id: "m", durationSec: 1, background: { type: "image", path: path.join(OUT_DIR, "missing.png") } }] }, outputPath: path.join(OUT_DIR, "fail.png"), transparent: false }),
    /missing\.png/,
  );

  const v2Scene = buildV2MultishotScene(clipPath, bgImgPath);
  const summary = await runRenderVerifications(v2Scene);
  await verifyDuplicateStep1KeyDedup(clipPath);
  const step2Files = await readdir(path.join(CACHE_DIR, "step2"));
  assert.ok(step2Files.every((fileName) => !fileName.includes(".tmp-")), "No leftover temp files");

  console.log(JSON.stringify({
    ok: true,
    coldWallMs: Math.round(summary.coldResult.totalWallMs),
    step2HitWallMs: Math.round(summary.warmResult.totalWallMs),
    noStep2CacheWallMs: Math.round(summary.noStep2Result.totalWallMs),
    draftWallMs: Math.round(summary.draftResult.totalWallMs),
    sheetMs: Math.round(summary.sheetResult.elapsedMs),
    step2CacheFiles: step2Files.length,
    outputMp4: summary.outMp4,
  }, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
