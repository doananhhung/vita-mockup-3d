import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { createCanvas } from "@napi-rs/canvas";
import {
  applyBoxBlurRgb24,
  applyBoxBlurRgba,
  buildAudioFilterGraph,
  buildShotTransitionFilter,
  computeFramePose,
  computeOverlayAnimState,
  computeShotFramePose,
  createOverlaySession,
  critiqueScene,
  formatCounterValue,
  measureOverlayRectsAtTime,
  normalizeScene,
  parseInlineRichText,
  renderContactSheet,
  renderGraphicBackgroundRgb24,
  renderGraphicBackgroundRgba,
  renderPreview,
  renderVideo,
  validateSceneAny,
} from "../dist/index.js";

const execFileAsync = promisify(execFile);
const ROOT = process.cwd();
const OUT_DIR = path.join(ROOT, "test", "out", "v2-stage21");
const CACHE_DIR = path.join(OUT_DIR, "cache");
const REPORT_PATH = path.join(OUT_DIR, "stage21-report.json");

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

function makeTestIconPng(hex = "#22C55E") {
  const canvas = createCanvas(96, 96);
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = hex;
  ctx.fillRect(8, 8, 80, 80);
  ctx.fillStyle = "#FFFFFF";
  ctx.fillRect(30, 30, 36, 36);
  return canvas.toBuffer("image/png");
}

function makeTestChartPng() {
  const canvas = createCanvas(320, 320);
  const ctx = canvas.getContext("2d");
  ctx.strokeStyle = "#22C55E";
  ctx.lineWidth = 36;
  ctx.beginPath();
  ctx.arc(160, 160, 108, 0, Math.PI * 1.45);
  ctx.stroke();
  ctx.strokeStyle = "#A855F7";
  ctx.beginPath();
  ctx.arc(160, 160, 108, Math.PI * 1.45, Math.PI * 2);
  ctx.stroke();
  return canvas.toBuffer("image/png");
}

async function createSyntheticAssets() {
  const iconPath = path.join(OUT_DIR, "app-icon.png");
  const chartPath = path.join(OUT_DIR, "donut-callout.png");
  const sfxPopPath = path.join(OUT_DIR, "sfx-pop.wav");
  const sfxChimePath = path.join(OUT_DIR, "sfx-chime.wav");
  const bgmPath = path.join(OUT_DIR, "bgm.wav");
  const emptyPath = path.join(OUT_DIR, "empty.bin");
  await writeFile(iconPath, makeTestIconPng());
  await writeFile(chartPath, makeTestChartPng());
  await writeFile(emptyPath, Buffer.alloc(0));
  await runFfmpeg(["-f", "lavfi", "-i", "sine=frequency=880:sample_rate=48000:duration=0.18", "-c:a", "pcm_s16le", sfxPopPath]);
  await runFfmpeg(["-f", "lavfi", "-i", "sine=frequency=1320:sample_rate=48000:duration=0.25", "-c:a", "pcm_s16le", sfxChimePath]);
  await runFfmpeg(["-f", "lavfi", "-i", "sine=frequency=220:sample_rate=48000:duration=3.0", "-c:a", "pcm_s16le", bgmPath]);
  return { iconPath, chartPath, sfxPopPath, sfxChimePath, bgmPath, emptyPath };
}

function verifyRichTextAndCounterPure() {
  const spans = parseInlineRichText("Where does it all *go?* \\*literal\\*");
  assert.deepEqual(spans, [
    { text: "Where does it all ", highlighted: false },
    { text: "go?", highlighted: true },
    { text: " *literal*", highlighted: false },
  ]);
  assert.equal(
    formatCounterValue({ from: 0, to: 10674, decimals: 0, suffix: " km", locale: "en-US" }, 1),
    "10,674 km",
  );
  assert.equal(
    formatCounterValue({ from: 0.14, to: 0.2, decimals: 2, prefix: "$", locale: "en-US" }, 0),
    "$0.14",
  );
}

function verifyBlurAndGraphicBgPure() {
  const width = 24;
  const height = 24;
  const hardRgb = new Uint8Array(width * height * 3);
  const hardRgba = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const value = x >= 12 ? 255 : 0;
      hardRgb.fill(value, (y * width + x) * 3, (y * width + x) * 3 + 3);
      hardRgba.set([value, value, value, 200], (y * width + x) * 4);
    }
  }
  const blurredRgb = applyBoxBlurRgb24(hardRgb, width, height, 3);
  const edgeVal = blurredRgb[(12 * width + 11) * 3];
  assert.ok(edgeVal > 20 && edgeVal < 235, `Expected softened edge pixel, got ${edgeVal}`);
  assert.equal(applyBoxBlurRgba(hardRgba, width, height, 3)[(12 * width + 11) * 4 + 3], 200);
  assert.throws(() => applyBoxBlurRgb24(hardRgb, width, height, Number.NaN), /Invalid blur radiusPx/);
  assert.throws(() => applyBoxBlurRgb24(new Uint8Array(10), width, height, 2), /Blur buffer size mismatch/);

  assert.deepEqual(Array.from(renderGraphicBackgroundRgb24({ type: "solid", rgb: [12, 34, 56] }, 4, 4).subarray(0, 3)), [12, 34, 56]);
  assert.equal(renderGraphicBackgroundRgba({ type: "mesh_gradient", topLeftRgb: [10, 20, 30], topRightRgb: [40, 50, 60], bottomLeftRgb: [70, 80, 90], bottomRightRgb: [100, 110, 120] }, 4, 4)[3], 255);
  assert.throws(() => renderGraphicBackgroundRgb24({ type: "solid", rgb: [0, 0, 0] }, Number.NaN, 10), /Invalid graphic background dimensions/);
  assert.throws(() => renderGraphicBackgroundRgba({ type: "transparent" }, 10.5, 10), /Invalid graphic background dimensions/);
}

function verifyXfadeEasingAndAudioPure() {
  const transTimeline = normalizeScene({
    schemaVersion: "2.0",
    fps: 30,
    shots: [
      { id: "s0", kind: "graphic", durationSec: 1.0, background: { type: "solid", rgb: [240, 244, 248] } },
      { id: "s1", kind: "graphic", durationSec: 1.0, transitionIn: { type: "slide_up", durationSec: 0.25 }, background: { type: "solid", rgb: [30, 120, 240] } },
      { id: "s2", kind: "graphic", durationSec: 1.0, transitionIn: { type: "slide_down", durationSec: 0.25 }, background: { type: "solid", rgb: [248, 250, 252] } },
      { id: "s3", kind: "graphic", durationSec: 1.0, transitionIn: { type: "smooth_left", durationSec: 0.25 }, background: { type: "solid", rgb: [34, 197, 94] } },
      { id: "s4", kind: "graphic", durationSec: 1.0, transitionIn: { type: "smooth_right", durationSec: 0.25 }, background: { type: "solid", rgb: [15, 23, 42] } },
      { id: "s5", kind: "graphic", durationSec: 1.0, transitionIn: { type: "zoom_in", durationSec: 0.25 }, background: { type: "solid", rgb: [244, 248, 252] } },
    ],
  });
  const xfadeJoined = buildShotTransitionFilter(transTimeline, "[0:v]").filterParts.join(";");
  for (const name of ["slideup", "slidedown", "smoothleft", "smoothright", "zoomin"]) {
    assert.ok(xfadeJoined.includes(`transition=${name}`), `Missing xfade transition=${name}`);
  }
  const midPose = computeFramePose(
    {
      schemaVersion: "1.0", deviceId: "iphone-18-pro-max", materialMode: "realistic",
      resolution: { width: 360, height: 640 }, fps: 30, durationSec: 1,
      motion: { archetype: "hero_reveal", easing: "ease_out_back", yawStartDeg: 0, yawEndDeg: 20, pitchDeg: 0, rollDeg: 0, floatAmplitude: 0, cameraDistance: 0.42, cameraFovDeg: 34 },
      lighting: { envPreset: "studio", envIntensity: 1, envRotationDeg: 0, exposure: 1, toneMapping: "aces" },
      shadow: { mode: "none", opacity: 0 },
      background: { type: "solid", rgb: [240, 240, 240] },
    },
    18,
    30,
  );
  assert.ok(midPose.deviceRotationDeg[1] > 20, `Expected ease_out_back overshoot > 20 deg, got ${midPose.deviceRotationDeg[1]}`);
  const riseShot = normalizeScene({
    schemaVersion: "2.0", fps: 30,
    shots: [{ id: "r1", durationSec: 1.5, motion: { preset: "rise_in", easing: "ease_out_back" } }],
  }).shots[0];
  assert.ok(computeShotFramePose(riseShot, 16, 30, 9 / 16).deviceScale > 1.0, "Expected rise_in with ease_out_back to overshoot deviceScale > 1.0");
  const tiltSpring = normalizeScene({ schemaVersion: "2.0", fps: 30, shots: [{ id: "t1", durationSec: 1.5, motion: { preset: "tilt_settle", easing: "ease_out_back" } }] }).shots[0];
  const tiltLinear = normalizeScene({ schemaVersion: "2.0", fps: 30, shots: [{ id: "t2", durationSec: 1.5, motion: { preset: "tilt_settle", easing: "linear" } }] }).shots[0];
  assert.notEqual(computeShotFramePose(tiltSpring, 12, 30, 9 / 16).deviceRotationDeg[1], computeShotFramePose(tiltLinear, 12, 30, 9 / 16).deviceRotationDeg[1]);
}

function verifyAudioSfxGraphPure() {
  const audioGraph = buildAudioFilterGraph({
    outputDurationSec: 3,
    audioConfig: {
      bgm: { path: "bgm.wav", startSec: 0, volumeDb: -12, fadeInSec: 0.2, fadeOutSec: 0.3, loop: true },
      sfx: [
        { path: "pop.wav", startSec: 0.5, volumeDb: -4, fadeInSec: 0.01, fadeOutSec: 0.03 },
        { path: "chime.wav", startSec: 1.8, volumeDb: -6, fadeInSec: 0.01, fadeOutSec: 0.04 },
      ],
      normalizeLoudness: false,
    },
    baseInputIndex: 2,
  });
  assert.ok(audioGraph.activeTracks.includes("sfx"));
  assert.ok(audioGraph.filterParts.join(";").includes("adelay=500|500"));
}

async function verifyKineticOverlayAndMultiSpaceRichText() {
  const norm = normalizeScene({
    schemaVersion: "2.0",
    resolution: { width: 480, height: 480 },
    shots: [{ id: "g1", kind: "graphic", durationSec: 2, background: { type: "solid", rgb: [245, 247, 250] } }],
    overlays: [
      { id: "o-blur", kind: "headline", slot: "center", shotId: "g1", text: "AA   *BB*\r\n  *CC*", colorRgb: [255, 0, 0], accentRgb: [0, 255, 0], enterAnimation: "blur_in", enterDurationSec: 0.5 },
      { id: "o-spring", kind: "cta_pill", slot: "bottom_safe", shotId: "g1", text: "Download", enterAnimation: "spring_pop", enterDurationSec: 0.5 },
      { id: "o-cnt", kind: "counter", slot: "center", shotId: "g1", counter: { from: 0, to: 100, countDurationSec: 1.0 } },
    ],
  });
  assert.ok(computeOverlayAnimState(norm.overlays[0], 0.1, 720, 1280).blurPx > 0);
  assert.ok(computeOverlayAnimState(norm.overlays[1], 0.3, 720, 1280).scale > 1.0);
  assert.ok(computeOverlayAnimState(norm.overlays[2], 0.4, 720, 1280).stateKey.includes(":c"));

  const session = await createOverlaySession({ width: 480, height: 480, overlays: [norm.overlays[0]] });
  const rgba = session.renderFrameRgba(1.0);
  assert.ok(rgba);
  let redPixels = 0;
  let greenPixels = 0;
  for (let i = 0; i < rgba.byteLength; i += 4) {
    if (rgba[i + 3] < 120) continue;
    if (rgba[i] > 180 && rgba[i + 1] < 80) redPixels++;
    if (rgba[i + 1] > 180 && rgba[i] < 80) greenPixels++;
  }
  assert.ok(redPixels > 50 && greenPixels > 50, `Expected both red & green pixels after multi-space rich text, got red=${redPixels}, green=${greenPixels}`);
}

function measureGreenToWhiteGap(rgba, width, height) {
  let greenMaxX = -1;
  let whiteAfterMinX = width + 1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      if (rgba[i + 3] >= 140 && rgba[i + 1] > 180 && rgba[i] < 80) greenMaxX = Math.max(greenMaxX, x);
    }
  }
  for (let y = 0; y < height; y++) {
    for (let x = greenMaxX + 1; x < width; x++) {
      const i = (y * width + x) * 4;
      if (rgba[i + 3] >= 140 && rgba[i] > 180 && rgba[i + 1] > 180) whiteAfterMinX = Math.min(whiteAfterMinX, x);
    }
  }
  return whiteAfterMinX - greenMaxX;
}

async function verifyRichSpacingAndAnchoredScrim(assets) {
  const makeTextRgba = async (text) => {
    const ov = normalizeScene({
      schemaVersion: "2.0", resolution: { width: 480, height: 480 },
      shots: [{ id: "g", kind: "graphic", durationSec: 2, background: { type: "solid", rgb: [0, 0, 0] } }],
      overlays: [{ id: "t", kind: "headline", slot: "center", shotId: "g", text, fontSizePx: 72, colorRgb: [255, 255, 255], accentRgb: [0, 255, 0], enterAnimation: "none" }],
    }).overlays;
    const sess = await createOverlaySession({ width: 480, height: 480, overlays: ov });
    return sess.renderFrameRgba(0.5);
  };
  const spacedGap = measureGreenToWhiteGap(await makeTextRgba("A *B* C"), 480, 480);
  const tightGap = measureGreenToWhiteGap(await makeTextRgba("A *B*C"), 480, 480);
  assert.ok(spacedGap > tightGap + 4, `Expected preserved space after *B*: spacedGap=${spacedGap}, tightGap=${tightGap}`);

  const anchoredNorm = normalizeScene({
    schemaVersion: "2.0", resolution: { width: 360, height: 640 },
    edgeScrims: [{ position: "bottom", colorRgb: [8, 10, 16], opacity: 0.7, heightRatio: 0.45 }],
    shots: [{ id: "g", kind: "graphic", durationSec: 2, background: { type: "solid", rgb: [250, 250, 250] } }],
    overlays: [
      { id: "anc", kind: "headline", shotId: "g", anchor: { xRatio: 0.5, yRatio: 0.85 }, text: "Bottom", colorRgb: [255, 255, 255], enterAnimation: "none" },
      { id: "ws-img", kind: "callout", shotId: "g", anchor: { xRatio: 0.5, yRatio: 0.4 }, text: "   ", imagePath: assets.chartPath, maxHeightPx: 140, enterAnimation: "none" },
    ],
  });
  const anchoredSess = await createOverlaySession({ width: 360, height: 640, overlays: anchoredNorm.overlays, edgeScrims: anchoredNorm.edgeScrims });
  const anchoredRgba = anchoredSess.renderFrameRgba(0.5);
  assert.ok(anchoredRgba[(630 * 360 + 10) * 4 + 3] > 120, "Bottom edgeScrim must render for anchored overlay at yRatio=0.85");
  assert.equal(anchoredNorm.overlays[1].text, undefined, "Whitespace-only text must normalize to undefined");
  const plainCallout = normalizeScene({
    schemaVersion: "2.0", resolution: { width: 1080, height: 1920 },
    shots: [{ id: "g", kind: "graphic", durationSec: 2, background: { type: "solid", rgb: [245, 247, 250] } }],
    overlays: [{ id: "c1", kind: "callout", shotId: "g", anchor: { xRatio: 0.5, yRatio: 0.5 }, text: "Very Long Callout Headline Text", fontSizePx: 32, enterAnimation: "none" }],
  }).overlays;
  const badgedCallout = normalizeScene({
    schemaVersion: "2.0", resolution: { width: 1080, height: 1920 },
    shots: [{ id: "g", kind: "graphic", durationSec: 2, background: { type: "solid", rgb: [245, 247, 250] } }],
    overlays: [{ id: "c2", kind: "callout", shotId: "g", anchor: { xRatio: 0.5, yRatio: 0.5 }, text: "Very Long Callout Headline Text", fontSizePx: 32, callout: { badgeText: "TIP", subtitle: "Short" }, enterAnimation: "none" }],
  }).overlays;
  const plainRect = (await measureOverlayRectsAtTime({ width: 1080, height: 1920, overlays: plainCallout, timeSec: 0.5 }))[0].rect;
  const badgedRect = (await measureOverlayRectsAtTime({ width: 1080, height: 1920, overlays: badgedCallout, timeSec: 0.5 }))[0].rect;
  assert.ok(badgedRect.width >= plainRect.width, `Callout with badge/subtitle must not shrink title boxW (${badgedRect.width} < ${plainRect.width})`);
}

async function verifyNegativeCasesV21(assets) {
  assert.throws(() => validateSceneAny({ schemaVersion: "2.0", shots: [{ id: "g1", kind: "graphic", durationSec: 1 }], overlays: [{ id: "bad-counter", kind: "counter" }] }));
  assert.throws(() => validateSceneAny({ schemaVersion: "2.0", shots: [{ id: "g1", kind: "graphic", durationSec: 1 }], overlays: [{ id: "bad-locale", kind: "counter", counter: { from: 0, to: 10, locale: "en_US" } }] }));
  assert.throws(() => validateSceneAny({ schemaVersion: "2.0", shots: [{ id: "g1", kind: "graphic", durationSec: 1 }], overlays: [{ id: "bad-callout", kind: "callout" }] }));
  await assert.rejects(() => createOverlaySession({
    width: 360, height: 640,
    overlays: normalizeScene({ schemaVersion: "2.0", shots: [{ id: "g1", kind: "graphic", durationSec: 1 }], overlays: [{ id: "empty-logo", kind: "logo", imagePath: assets.emptyPath }] }).overlays,
  }));
  await assert.rejects(() => renderVideo({
    scene: { schemaVersion: "2.0", resolution: { width: 360, height: 640 }, shots: [{ id: "g1", kind: "graphic", durationSec: 1, background: { type: "solid", rgb: [240, 240, 240] } }], audio: { sfx: [{ path: assets.emptyPath, startSec: 0.2 }] } },
    outputPath: path.join(OUT_DIR, "fail-sfx.mp4"), cacheDir: CACHE_DIR,
  }));
  await assert.rejects(() => renderVideo({
    scene: { schemaVersion: "2.0", resolution: { width: 360, height: 640 }, shots: [{ id: "g1", kind: "graphic", durationSec: 1, background: { type: "solid", rgb: [240, 240, 240] } }], overlays: [{ id: "bad-icon", kind: "callout", text: "Alert", callout: { iconPath: assets.emptyPath } }] },
    outputPath: path.join(OUT_DIR, "fail-callout-icon.mp4"), cacheDir: CACHE_DIR,
  }));
}

function buildMacroCritiqueScene(assets) {
  return {
    schemaVersion: "2.0",
    resolution: { width: 540, height: 960 },
    fps: 30,
    lighting: { preset: "studio_bright" },
    edgeScrims: [{ position: "bottom", colorRgb: [248, 250, 252], opacity: 0.65, heightRatio: 0.45 }],
    shots: [
      {
        id: "macro-1", kind: "device", durationSec: 1.5, framing: "center",
        motion: {
          preset: "keyframes",
          keyframes: [
            { timeSec: 0, devicePosition: [0, 0, 0], deviceRotationDeg: [4, -6, -12], cameraPosition: [0, 0, 0.14], cameraTarget: [0, 0, 0], cameraFovDeg: 34 },
            { timeSec: 1.5, devicePosition: [0, 0, 0], deviceRotationDeg: [4, -4, -10], cameraPosition: [0, 0, 0.14], cameraTarget: [0, 0, 0], cameraFovDeg: 34 },
          ],
        },
        background: { type: "solid", rgb: [244, 246, 250] },
      },
      { id: "graphic-dark", kind: "graphic", durationSec: 1.2, background: { type: "solid", rgb: [10, 12, 18] } },
    ],
    overlays: [
      { id: "macro-cap", kind: "headline", slot: "bottom_safe", shotId: "macro-1", text: "*in seconds.*", colorRgb: [15, 23, 42], accentRgb: [22, 163, 74] },
      { id: "callout-ok", kind: "callout", shotId: "macro-1", anchor: { xRatio: 0.5, yRatio: 0.35 }, text: "Oil Change due", colorRgb: [15, 23, 42], callout: { badgeText: "FUEL TRACKER", subtitle: "At 66,000 km", iconPath: assets.iconPath, cardFillRgb: [255, 255, 255] } },
      { id: "graphic-title", kind: "headline", slot: "center", shotId: "graphic-dark", text: "Zero Step 1", colorRgb: [248, 250, 252] },
    ],
  };
}

async function verifyMacroAndCalloutCritique(assets) {
  const macroScene = buildMacroCritiqueScene(assets);
  const macroReport = await critiqueScene({ scene: macroScene, safeZone: "none" });
  assert.equal(macroReport.ok, true, `Macro/callout scene failed critique: ${JSON.stringify(macroReport.issues)}`);
  assert.equal(macroReport.issues.some((i) => i.code === "TEXT_OVERLAPS_SCREEN"), false);
  assert.equal(macroReport.issues.some((i) => i.code === "DARK_PHONE_ON_DARK_BG"), false);

  const translucentFail = await critiqueScene({
    scene: {
      schemaVersion: "2.0", resolution: { width: 540, height: 960 },
      shots: [{ id: "dark-g", kind: "graphic", durationSec: 1.5, background: { type: "solid", rgb: [10, 12, 16] } }],
      overlays: [{ id: "low-op", kind: "callout", shotId: "dark-g", anchor: { xRatio: 0.5, yRatio: 0.5 }, text: "Dark text", colorRgb: [15, 20, 30], callout: { cardFillRgb: [255, 255, 255], cardOpacity: 0.1 } }],
    },
    safeZone: "none",
  });
  assert.ok(translucentFail.issues.some((i) => i.code === "LOW_TEXT_CONTRAST" && i.overlayId === "low-op"));
}

async function verifyVideoOutput(filePath, expectedFrames) {
  const fileStat = await stat(filePath);
  assert.ok(fileStat.size > 0);
  const probe = await ffprobeJson(filePath);
  const video = probe.streams.find((stream) => stream.codec_type === "video");
  const audio = probe.streams.find((stream) => stream.codec_type === "audio");
  assert.ok(video && audio, "Expected video and audio streams");
  assert.equal(video.pix_fmt, "yuv420p");
  assert.equal(Number(video.nb_read_frames), expectedFrames);
  assert.equal(Number(audio.sample_rate), 48000);
}

function buildHybridV21Scene(assets) {
  return {
    schemaVersion: "2.0",
    resolution: { width: 540, height: 960 },
    fps: 30,
    lighting: { preset: "studio_bright" },
    typographyPreset: "minimal_keynote",
    shots: [
      { id: "hook", kind: "graphic", durationSec: 1.0, background: { type: "solid", rgb: [246, 249, 248] } },
      {
        id: "dof-callout", kind: "device", durationSec: 1.8, framing: "center", deviceBlurPx: 12, deviceBlurStartSec: 0.35,
        transitionIn: { type: "slide_up", durationSec: 0.25 },
        motion: { preset: "rise_in", easing: "ease_out_back", cameraDistance: 0.34 },
        background: { type: "radial_gradient", innerRgb: [250, 252, 255], outerRgb: [224, 232, 242], centerX: 0.5, centerY: 0.55, radius: 0.85 },
      },
      { id: "stat-flip", kind: "graphic", durationSec: 1.1, transitionIn: { type: "zoom_in", durationSec: 0.25 }, background: { type: "solid", rgb: [14, 128, 66] } },
    ],
    overlays: [
      { id: "h1", kind: "headline", slot: "center", shotId: "hook", text: "Every *dollar*\ncounts.", colorRgb: [12, 18, 28], accentRgb: [22, 163, 74], enterAnimation: "blur_in" },
      { id: "chart-pop", kind: "callout", shotId: "dof-callout", anchor: { xRatio: 0.5, yRatio: 0.52 }, imagePath: assets.chartPath, maxHeightPx: 260, elevationShadow: true, enterAnimation: "spring_pop" },
      { id: "notif-pop", kind: "callout", shotId: "dof-callout", anchor: { xRatio: 0.5, yRatio: 0.22 }, text: "Oil change due", colorRgb: [15, 23, 42], accentRgb: [14, 128, 66], callout: { badgeText: "FUEL TRACKER", subtitle: "Toyota Corolla · 66,000 km", iconPath: assets.iconPath, cardFillRgb: [255, 255, 255], radiusPx: 24 }, elevationShadow: true, enterAnimation: "spring_pop" },
      { id: "cnt-km", kind: "counter", slot: "center", shotId: "stat-flip", colorRgb: [255, 255, 255], counter: { from: 0, to: 10674, decimals: 0, unit: "km", caption: "logged, every one", countDurationSec: 0.7 } },
    ],
    audio: {
      bgm: { path: assets.bgmPath, startSec: 0, volumeDb: -12, fadeInSec: 0.15, fadeOutSec: 0.25, loop: true },
      sfx: [
        { path: assets.sfxPopPath, startSec: 0.9, volumeDb: -4 },
        { path: assets.sfxChimePath, startSec: 2.1, volumeDb: -5 },
      ],
      normalizeLoudness: false,
    },
  };
}

async function verifyPureGraphicRender(assets) {
  const scene = {
    schemaVersion: "2.0", resolution: { width: 360, height: 640 }, fps: 30,
    shots: [
      { id: "g-hook", kind: "graphic", durationSec: 1.0, background: { type: "radial_gradient", innerRgb: [248, 252, 250], outerRgb: [228, 238, 234], centerX: 0.5, centerY: 0.5, radius: 0.9 } },
      { id: "g-stat", kind: "graphic", durationSec: 1.1, transitionIn: { type: "slide_up", durationSec: 0.2 }, background: { type: "solid", rgb: [29, 140, 248] } },
    ],
    overlays: [
      { id: "hook-txt", kind: "headline", slot: "center", shotId: "g-hook", text: "Where does\nit all *go?*", colorRgb: [12, 18, 28], accentRgb: [22, 163, 74], enterAnimation: "word_stagger" },
      { id: "stat-cnt", kind: "counter", slot: "center", shotId: "g-stat", colorRgb: [255, 255, 255], counter: { from: 5.9, to: 6.5, decimals: 1, unit: "L/100km", caption: "fuel efficiency", countDurationSec: 0.7 } },
    ],
    audio: { bgm: { path: assets.bgmPath, startSec: 0, volumeDb: -12, fadeInSec: 0.1, fadeOutSec: 0.2, loop: true }, sfx: [{ path: assets.sfxPopPath, startSec: 0.85, volumeDb: -4 }] },
  };
  const outPath = path.join(OUT_DIR, "pure-graphic.mp4");
  const result = await renderVideo({ scene, outputPath: outPath, cacheDir: CACHE_DIR });
  assert.equal(result.pass1RenderedFrames, 0, "Graphic-only scene must render 0 Step 1 frames");
  await verifyVideoOutput(outPath, result.outputTotalFrames);
  return result.pass1RenderedFrames;
}

async function verifyHybridRender(assets) {
  const hybridScene = buildHybridV21Scene(assets);
  const critique = await critiqueScene({ scene: hybridScene, safeZone: "none" });
  assert.equal(critique.ok, true, `Hybrid v2.1 scene critique failed: ${JSON.stringify(critique.issues)}`);
  assert.equal(critique.warningCount, 0, `Unexpected hybrid warnings: ${JSON.stringify(critique.issues)}`);
  const sheetPath = path.join(OUT_DIR, "hybrid-contact-sheet.png");
  const hybridMp4 = path.join(OUT_DIR, "hybrid-v21.mp4");
  const inlineMp4 = path.join(OUT_DIR, "hybrid-v21-inline.mp4");
  const previewGraphic = await renderPreview({ scene: hybridScene, outputPath: path.join(OUT_DIR, "preview-graphic.png"), frameIndex: 10, transparent: false });
  assert.equal(previewGraphic.pass1Ms, 0);
  await renderPreview({ scene: hybridScene, outputPath: path.join(OUT_DIR, "preview-dof.png"), frameIndex: 48, transparent: false });
  await renderContactSheet({ scene: hybridScene, outputPath: sheetPath, cols: 3, rows: 3, cellWidth: 240, safeZone: "none" });
  const cachedResult = await renderVideo({ scene: hybridScene, outputPath: hybridMp4, cacheDir: CACHE_DIR });
  await verifyVideoOutput(hybridMp4, cachedResult.outputTotalFrames);
  const inlineResult = await renderVideo({ scene: hybridScene, outputPath: inlineMp4, cacheDir: CACHE_DIR, runtime: { enableStep2Cache: false } });
  await verifyVideoOutput(inlineMp4, inlineResult.outputTotalFrames);
  assert.equal(cachedResult.outputTotalFrames, inlineResult.outputTotalFrames);
  return { hybridTotalFrames: cachedResult.outputTotalFrames, hybridCritiqueWarnings: critique.warningCount, hybridWallMs: Math.round(cachedResult.totalWallMs), hybridMp4, sheetPath };
}

async function main() {
  await rm(OUT_DIR, { recursive: true, force: true });
  await mkdir(OUT_DIR, { recursive: true });
  const assets = await createSyntheticAssets();
  verifyRichTextAndCounterPure();
  verifyBlurAndGraphicBgPure();
  verifyXfadeEasingAndAudioPure();
  verifyAudioSfxGraphPure();
  await verifyKineticOverlayAndMultiSpaceRichText();
  await verifyRichSpacingAndAnchoredScrim(assets);
  await verifyNegativeCasesV21(assets);
  await verifyMacroAndCalloutCritique(assets);
  const graphicOnlyStep1Frames = await verifyPureGraphicRender(assets);
  const hybridSummary = await verifyHybridRender(assets);
  const report = { ok: true, stage: "v2.1", graphicOnlyStep1Frames, ...hybridSummary };
  await writeFile(REPORT_PATH, JSON.stringify(report, null, 2), "utf8");
  console.log(JSON.stringify(report, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
