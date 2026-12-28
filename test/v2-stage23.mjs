import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdir, rm, stat } from "node:fs/promises";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { createRequire } from "node:module";
import {
  analyzeAppRecording,
  analyzeReferenceVideo,
  buildShotTransitionFilter,
  compareVideos,
  composeSceneBlueprint,
  computeFrameDiffMetrics,
  computeReferenceScale,
  createOverlaySession,
  critiqueScene,
  deviceMetaSchema,
  diffScenes,
  getCompactSchemaReference,
  inspectMedia,
  listPacingBlueprints,
  listThemePresets,
  measureOverlayRectsAtTime,
  normalizeScene,
  probeSceneFrame,
  renderGraphicBackgroundRgb24,
  renderVideo,
  resolveFocusZoomTarget,
  resolveFramingOffset,
  resolveFramingViewport,
  validateSceneAny,
} from "../dist/index.js";

const OUT_DIR = path.resolve("test/out/v2-stage23");
const require = createRequire(import.meta.url);
const { createCanvas } = require("@napi-rs/canvas");

async function generateMultiCutVideo(outPath, segments) {
  const width = 360;
  const height = 640;
  const fps = 30;
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext("2d");
  const proc = spawn(
    "ffmpeg",
    ["-y", "-v", "error", "-f", "rawvideo", "-pix_fmt", "rgba", "-s", `${width}x${height}`, "-r", String(fps), "-i", "pipe:0", "-c:v", "libx264", "-preset", "ultrafast", "-crf", "18", "-pix_fmt", "yuv420p", outPath],
    { stdio: ["pipe", "ignore", "pipe"] },
  );
  const done = new Promise((resolve, reject) => proc.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`ffmpeg ${code}`)))));
  for (const seg of segments) {
    const frames = Math.round(seg.durationSec * fps);
    for (let i = 0; i < frames; i++) {
      ctx.fillStyle = seg.bgHex;
      ctx.fillRect(0, 0, width, height);
      ctx.fillStyle = seg.accentHex;
      ctx.fillRect(60, 180, width - 120, 220);
      ctx.fillStyle = seg.textHex;
      ctx.font = "700 40px Arial, sans-serif";
      ctx.textAlign = "center";
      ctx.fillText(seg.label, width / 2, 300);
      const px = ctx.getImageData(0, 0, width, height).data;
      if (!proc.stdin.write(Buffer.from(px.buffer, px.byteOffset, px.byteLength))) {
        await new Promise((r) => proc.stdin.once("drain", r));
      }
    }
  }
  proc.stdin.end();
  await done;
}

function testDeHardcodedPrimitives() {
  assert.equal(computeReferenceScale(1080, 1920), 1);
  assert.equal(computeReferenceScale(1920, 1080), 1);
  assert.equal(computeReferenceScale(540, 960), 0.5);
  assert.throws(() => computeReferenceScale(0, 1080), /Invalid dimensions/);
  assert.throws(() => computeReferenceScale(1080, Number.NaN), /Invalid dimensions/);

  const phoneZoom = resolveFocusZoomTarget([0.6, 0.2, 0.3, 0.2], 0.42, { widthMeters: 0.071438, heightMeters: 0.154374 });
  const tabletZoom = resolveFocusZoomTarget([0.6, 0.2, 0.3, 0.2], 0.42, { widthMeters: 0.21, heightMeters: 0.28 });
  assert.ok(tabletZoom.targetOffset[0] > phoneZoom.targetOffset[0] * 2.5);
  assert.ok(tabletZoom.targetOffset[1] > phoneZoom.targetOffset[1] * 1.5);

  const phoneFraming = resolveFramingOffset("bottom_peek", 9 / 16, 0.1599);
  const tabletFraming = resolveFramingOffset("bottom_peek", 9 / 16, 0.3198);
  assert.ok(Math.abs(tabletFraming.deviceOffset[1] - phoneFraming.deviceOffset[1] * 2) < 1e-6);

  for (const f of ["center", "left_third", "right_third", "bottom_peek", "top_heavy"]) {
    const vp = resolveFramingViewport(f, 16 / 9);
    assert.ok(vp.heightRatio > 0.5 && vp.heightRatio < 1.0);
  }

  const parsedMeta = deviceMetaSchema.parse({
    deviceId: "silver-pad", displayName: "Silver Pad", version: "1.0.0", bodyLuminance: 0.85,
    dimensionsMeters: { width: 0.2, height: 0.28, depth: 0.006 }, triangleCount: 1000, glbSizeBytes: 1000, dracoCompressed: false, screens: [],
  });
  assert.equal(parsedMeta.bodyLuminance, 0.85);
}

async function testOverlayOverridesAndLandscapeScale() {
  const norm = normalizeScene({
    schemaVersion: "2.0",
    resolution: { width: 1920, height: 1080 },
    shots: [{ id: "g1", kind: "graphic", durationSec: 1 }],
    overlays: [
      { id: "cta-compact", kind: "cta_pill", shotId: "g1", anchor: { xRatio: 0.3, yRatio: 0.5 }, text: "Go", fontSizePx: 40, paddingXPx: 16, paddingYPx: 8 },
      { id: "cta-spacious", kind: "cta_pill", shotId: "g1", anchor: { xRatio: 0.7, yRatio: 0.5 }, text: "Go", fontSizePx: 40, paddingXPx: 80, paddingYPx: 40 },
      { id: "cnt-custom", kind: "counter", shotId: "g1", anchor: { xRatio: 0.5, yRatio: 0.25 }, fontSizePx: 200, counter: { from: 0, to: 9.5, decimals: 1, unit: "pts", caption: "score", unitSizePx: 30, captionSizePx: 20 } },
    ],
  });
  const placed = await measureOverlayRectsAtTime({ width: 1920, height: 1080, overlays: norm.overlays, timeSec: 0.5 });
  const compact = placed.find((p) => p.overlay.id === "cta-compact")?.rect;
  const spacious = placed.find((p) => p.overlay.id === "cta-spacious")?.rect;
  assert.ok(compact && spacious);
  assert.ok(spacious.width > compact.width + 100);
  assert.ok(spacious.height > compact.height + 50);
  // Short-edge scale on 1920x1080 is 1.0 (not 1.78), so 40px + 2*8px padding stays compact (< 80px tall)
  assert.ok(compact.height < 80, `Expected landscape short-edge CTA height < 80px, got ${compact.height}`);
}

async function testThemeBlueprintMatrix() {
  const themes = listThemePresets();
  const blueprints = listPacingBlueprints();
  assert.equal(themes.length, 5);
  assert.equal(blueprints.length, 4);
  for (const t of themes) {
    for (const bp of blueprints) {
      for (const aspectRatio of ["9:16", "16:9", "1:1", "4:5"]) {
        const scene = composeSceneBlueprint({ theme: t.id, blueprint: bp.id, aspectRatio });
        const valid = validateSceneAny(scene);
        assert.equal(valid.schemaVersion, "2.0");
      }
    }
  }
  const sampleLandscape = composeSceneBlueprint({ theme: "midnight_dark", blueprint: "quick_3act", aspectRatio: "16:9" });
  const crit = await critiqueScene({ scene: sampleLandscape, safeZone: "none" });
  assert.equal(crit.ok, true, `Landscape composed blueprint critique failed: ${JSON.stringify(crit.issues)}`);
  assert.equal(crit.errorCount, 0);
}

function testPixelDiffAndSceneDiff() {
  const w = 16;
  const h = 16;
  const a = Buffer.alloc(w * h * 3, 200);
  const same = computeFrameDiffMetrics(a, a, w, h, true);
  assert.equal(same.ssim, 1);
  assert.equal(same.meanColorDelta, 0);
  assert.equal(same.changedPixelRatio, 0);
  assert.equal(same.diffRgb?.byteLength, w * h * 3);

  const b = Buffer.alloc(w * h * 3, 20);
  const diff = computeFrameDiffMetrics(a, b, w, h, true);
  assert.ok(diff.ssim < 0.25);
  assert.equal(diff.changedPixelRatio, 1);
  assert.throws(() => computeFrameDiffMetrics(a, Buffer.alloc(10), w, h), /buffer mismatch/);

  const base = composeSceneBlueprint({ theme: "apple_light", blueprint: "quick_3act", aspectRatio: "9:16" });
  const step3Edit = structuredClone(base);
  step3Edit.overlays[0].text = "Edited copy";
  const d3 = diffScenes(base, step3Edit);
  assert.equal(d3.minInvalidation, "step3_only");
  assert.ok(d3.overlays.some((o) => o.overlayId === "bp-hook" && o.change === "modified"));
  assert.ok(d3.recommendedCompareTimesSec.length >= 1);

  const step1Edit = structuredClone(base);
  step1Edit.shots[1].durationSec = 5.0;
  const d1 = diffScenes(base, step1Edit);
  assert.equal(d1.minInvalidation, "step1");
  assert.ok(d1.shots.some((s) => s.shotId === "hero" && s.invalidation === "step1"));
}

async function testVisualToolsEndToEnd() {
  const refPath = path.join(OUT_DIR, "ref.mp4");
  const modPath = path.join(OUT_DIR, "mod.mp4");
  const storyboardPath = path.join(OUT_DIR, "ref-storyboard.png");
  const comparePath = path.join(OUT_DIR, "compare-grid.png");
  const probePath = path.join(OUT_DIR, "probe-hero.png");

  await Promise.all([
    generateMultiCutVideo(refPath, [
      { durationSec: 1.0, bgHex: "#0B1120", accentHex: "#38BDF8", textHex: "#FFFFFF", label: "DARK" },
      { durationSec: 1.0, bgHex: "#F8FAFC", accentHex: "#16A34A", textHex: "#0F172A", label: "LIGHT" },
      { durationSec: 1.0, bgHex: "#1F2937", accentHex: "#F59E0B", textHex: "#FFFFFF", label: "AMBER" },
    ]),
    generateMultiCutVideo(modPath, [
      { durationSec: 1.0, bgHex: "#0B1120", accentHex: "#38BDF8", textHex: "#FFFFFF", label: "DARK" },
      { durationSec: 1.0, bgHex: "#1E1B4B", accentHex: "#DC2626", textHex: "#FFFFFF", label: "DIFF!" },
      { durationSec: 1.0, bgHex: "#1F2937", accentHex: "#F59E0B", textHex: "#FFFFFF", label: "AMBER" },
    ]),
  ]);

  const refReport = await analyzeReferenceVideo({ videoPath: refPath, outStoryboardPath: storyboardPath, sceneThreshold: 12 });
  assert.ok(refReport.scenes.length >= 2, `Expected >=2 detected scenes, got ${refReport.scenes.length}`);
  assert.equal(refReport.scenes[0].mood, "dark");
  assert.ok(refReport.scenes.some((s) => s.mood === "light"));
  assert.ok((await stat(storyboardPath)).size > 4000);

  const cmpReport = await compareVideos({ leftPath: refPath, rightPath: modPath, outputPath: comparePath, timesSec: [0.5, 1.5, 2.5], diffMask: true, leftLabel: "REF", rightLabel: "MOD" });
  assert.equal(cmpReport.pairs.length, 3);
  assert.ok(cmpReport.pairs[0].ssim > 0.98, `Identical scene 1 should have SSIM > 0.98, got ${cmpReport.pairs[0].ssim}`);
  assert.ok(cmpReport.pairs[1].ssim < 0.95 && cmpReport.pairs[1].meanColorDelta > 8, `Altered scene 2 should show measurable diff: ${JSON.stringify(cmpReport.pairs[1])}`);
  assert.ok((await stat(comparePath)).size > 8000);

  const probeScene = composeSceneBlueprint({ theme: "midnight_dark", blueprint: "quick_3act", aspectRatio: "9:16" });
  probeScene.resolution = { width: 360, height: 640 };
  const probeReport = await probeSceneFrame({ scene: probeScene, outputPath: probePath, shotId: "hero", grid: true, boxes: true });
  assert.equal(probeReport.shotId, "hero");
  assert.ok(probeReport.activeOverlays.some((o) => o.id === "bp-hero"));
  assert.ok(probeReport.deviceScreenBoxes.length >= 1);
  assert.ok((await stat(probePath)).size > 8000);
  await assert.rejects(() => probeSceneFrame({ scene: probeScene, outputPath: probePath, shotId: "missing-shot" }), /Unknown shotId/);

  console.log(JSON.stringify({
    ok: true,
    stage: "v2.3",
    detectedRefScenes: refReport.scenes.length,
    compareOverallSsim: cmpReport.overallSsim,
    probeShot: probeReport.shotId,
    probeOverlays: probeReport.activeOverlays.length,
    storyboardPath,
    comparePath,
    probePath,
  }, null, 2));
}

async function testV231RegressionFixes() {
  // 1. FFmpeg 7.1 xfade fix: setpts=PTS-STARTPTS before settb=1/<fps>,fps=<fps> and ZERO settb=AVTB
  const transScene = {
    schemaVersion: "2.0",
    resolution: { width: 240, height: 426 },
    fps: 30,
    shots: [
      { id: "s1", kind: "graphic", durationSec: 1.0, background: { type: "solid", rgb: [16, 24, 42] } },
      { id: "s2", kind: "graphic", durationSec: 1.0, transitionIn: { type: "cut" }, background: { type: "solid", rgb: [244, 248, 255] } },
      { id: "s3", kind: "graphic", durationSec: 1.0, transitionIn: { type: "crossfade", durationSec: 0.3 }, background: { type: "solid", rgb: [20, 120, 68] } },
      { id: "s4", kind: "graphic", durationSec: 1.0, transitionIn: { type: "slide_up", durationSec: 0.3 }, background: { type: "solid", rgb: [12, 16, 26] } },
    ],
    overlays: [{ id: "ov1", kind: "headline", slot: "center", shotId: "s3", text: "Xfade OK", colorRgb: [255, 255, 255] }],
  };
  const transTimeline = normalizeScene(transScene);
  const trans = buildShotTransitionFilter(transTimeline, "[0:v]");
  assert.equal(trans.hasCrossfade, true);
  for (const part of trans.filterParts.slice(1)) {
    assert.ok(part.includes("settb=1/30,fps=30"), `Missing settb=1/30,fps=30 in FFmpeg 7.1 filter: ${part}`);
    assert.equal(part.includes("settb=AVTB"), false, `Legacy settb=AVTB must not remain in filter: ${part}`);
  }
  const transOut = path.join(OUT_DIR, "xfade-chain.mp4");
  await renderVideo({ scene: transScene, outputPath: transOut, cacheDir: path.join(OUT_DIR, "cache-xf") });
  const transInfo = await inspectMedia(transOut);
  assert.equal(transInfo.isVfr, false);
  assert.ok(Math.abs(transInfo.durationSec - 3.4) < 0.15, `Expected ~3.4s after 2x 0.3s overlaps, got ${transInfo.durationSec}s`);

  // 2. Compact schema reference (< 85 lines, documents key v2.3 fields)
  const fullSchema = getCompactSchemaReference("all");
  assert.ok(fullSchema.split("\n").length < 85);
  assert.ok(fullSchema.includes("edgeScrims") && fullSchema.includes("minWidthRatio") && fullSchema.includes("backgroundOrbs"));
  assert.throws(() => getCompactSchemaReference("invalid_sec"), /Unknown schema section/);

  // 3. Vietnamese uppercase lineHeight default (both uppercase:true and literal ALL-CAPS) & critique warning
  const autoUpper = normalizeScene({
    schemaVersion: "2.0",
    shots: [{ id: "g1", kind: "graphic", durationSec: 2 }],
    overlays: [
      { id: "u1", kind: "headline", shotId: "g1", text: "Giấc ngủ\ntrong tầm tay", uppercase: true },
      { id: "u_lit", kind: "headline", shotId: "g1", text: "MỘT CON SỐ\n*CẢ ĐÊM NGỦ*" },
    ],
  });
  assert.ok(autoUpper.overlays[0].lineHeight >= 1.22, `Expected uppercase VN default lineHeight >= 1.22, got ${autoUpper.overlays[0].lineHeight}`);
  assert.ok(autoUpper.overlays[1].lineHeight >= 1.22, `Expected literal ALL-CAPS VN default lineHeight >= 1.22, got ${autoUpper.overlays[1].lineHeight}`);
  const tightCrit = await critiqueScene({
    scene: {
      schemaVersion: "2.0",
      background: { type: "solid", rgb: [12, 16, 26] },
      shots: [{ id: "g1", kind: "graphic", durationSec: 2 }],
      overlays: [{ id: "u2", kind: "headline", shotId: "g1", text: "GIẤC NGỦ\nTRONG TẦM TAY", lineHeight: 1.02, colorRgb: [255, 255, 255] }],
    },
    safeZone: "none",
  });
  assert.ok(tightCrit.issues.some((i) => i.code === "TIGHT_VIETNAMESE_LINE_HEIGHT"));

  // 3b. Zero-jump invariant at enter->hold transition for char_blur_in & word_stagger (plain + rich, kerning-safe)
  for (const enterAnimation of ["char_blur_in", "word_stagger"]) {
    for (const sampleText of ["GIẤC NGỦ\n*TỐT HƠN.*", "NGỦ TỐT HƠN.\nSỐNG TỐT HƠN."]) {
      const jitterTimeline = normalizeScene({
        schemaVersion: "2.0",
        resolution: { width: 1080, height: 600 },
        shots: [{ id: "g1", kind: "graphic", durationSec: 2.0 }],
        overlays: [
          {
            id: "j1",
            kind: "headline",
            slot: "center",
            shotId: "g1",
            text: sampleText,
            fontFamily: "Calibri",
            fontSizePx: 120,
            letterSpacingEm: -0.04,
            enterAnimation,
            enterDurationSec: 0.9,
            colorRgb: [15, 23, 42],
            accentRgb: [220, 38, 38],
          },
        ],
      });
      const session = await createOverlaySession({
        width: 1080,
        height: 600,
        overlays: jitterTimeline.overlays,
        layoutSafeZone: "none",
      });
      const fEnterEnd = Buffer.from(session.renderFrameRgba(0.899));
      const fHoldStart = Buffer.from(session.renderFrameRgba(0.901));
      let diffPx = 0;
      for (let i = 0; i < fEnterEnd.length; i += 4) {
        if (Math.abs(fEnterEnd[i + 3] - fHoldStart[i + 3]) > 16) diffPx++;
      }
      assert.ok(diffPx < 150, `Detected enter->hold text snap on ${enterAnimation} (${sampleText}): diffPx=${diffPx} (expected < 150)`);
    }
  }

  // 4. Auto-Critique Guard in CLI render blocks low-contrast error before rendering
  const badScenePath = path.join(OUT_DIR, "bad-contrast.json");
  const badOutPath = path.join(OUT_DIR, "should-not-render.mp4");
  await writeFile(badScenePath, JSON.stringify({
    schemaVersion: "2.0",
    background: { type: "solid", rgb: [250, 250, 250] },
    shots: [{ id: "g1", kind: "graphic", durationSec: 1 }],
    overlays: [{ id: "bad", kind: "subheadline", slot: "center", shotId: "g1", text: "Invisible", colorRgb: [245, 245, 245] }],
  }), "utf8");
  const cliExit = await new Promise((resolve) => {
    const p = spawn("node", ["dist/cli.js", "render", "--scene", badScenePath, "--out", badOutPath], { stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    p.stdout.on("data", (d) => (out += d.toString()));
    p.on("close", (code) => resolve({ code, out }));
  });
  assert.equal(cliExit.code, 1);
  assert.ok(cliExit.out.includes('"blockedByCritique": true'));

  // 5. Cinematography 3D presets + smooth_spline + vertical balance / LOW_BOTTOM_MARGIN guard
  const cinemaScene = {
    schemaVersion: "2.0",
    resolution: { width: 360, height: 640 },
    fps: 30,
    shots: [
      { id: "c1", kind: "device", durationSec: 1.0, motion: { preset: "hero_three_quarter" } },
      { id: "c2", kind: "device", durationSec: 1.0, motion: { preset: "low_angle_pitch_reveal" } },
      { id: "c3", kind: "device", durationSec: 1.0, glassReflectionIntensity: 1.5, motion: { preset: "diagonal_macro_glide" } },
      {
        id: "c4",
        kind: "device",
        durationSec: 1.0,
        motion: {
          preset: "keyframes",
          keyframes: [
            { timeSec: 0.0, easing: "linear", deviceRotationDeg: [-50, 0, 0], cameraPosition: [0, 0.05, 0.14], cameraTarget: [0, 0.04, 0], cameraFovDeg: 44 },
            { timeSec: 0.5, easing: "smooth_spline", deviceRotationDeg: [-30, 0, 0], cameraPosition: [0, 0.025, 0.21], cameraTarget: [0, 0.02, 0], cameraFovDeg: 41 },
            { timeSec: 1.0, easing: "smooth_spline", deviceRotationDeg: [-10, 0, 0], cameraPosition: [0, 0.0, 0.28], cameraTarget: [0, 0.0, 0], cameraFovDeg: 38 },
          ],
        },
      },
    ],
  };
  const cinemaTl = normalizeScene(cinemaScene);
  assert.equal(cinemaTl.shots.length, 4);
  assert.equal(cinemaTl.shots[2].glassReflectionIntensity, 1.5);

  const balancedCrit = await critiqueScene({
    scene: {
      schemaVersion: "2.0",
      resolution: { width: 1080, height: 1920 },
      background: { type: "solid", rgb: [244, 247, 252] },
      shots: [{ id: "bal", kind: "device", durationSec: 2.0, framing: "hero_large" }],
      overlays: [{ id: "h", kind: "headline", slot: "top_safe", shotId: "bal", text: "Cân bằng", colorRgb: [15, 23, 42] }],
    },
    safeZone: "none",
  });
  assert.equal(balancedCrit.issues.some((i) => i.code === "LOW_BOTTOM_MARGIN"), false);

  const macroBleedCrit = await critiqueScene({
    scene: {
      schemaVersion: "2.0",
      resolution: { width: 1080, height: 1920 },
      background: { type: "solid", rgb: [244, 247, 252] },
      shots: [{ id: "bleed", kind: "device", durationSec: 2.0, framing: "top_bleed_macro" }],
      overlays: [{ id: "hb", kind: "headline", slot: "bottom_safe", shotId: "bleed", text: "2.000đ/chuyến", colorRgb: [15, 23, 42] }],
    },
    safeZone: "none",
  });
  assert.equal(macroBleedCrit.issues.some((i) => i.code === "LOW_BOTTOM_MARGIN"), false);
  assert.equal(macroBleedCrit.issues.some((i) => i.code === "TEXT_OVERLAPS_SCREEN"), false);

  const lowMarginCrit = await critiqueScene({
    scene: {
      schemaVersion: "2.0",
      resolution: { width: 1080, height: 1920 },
      background: { type: "solid", rgb: [244, 247, 252] },
      shots: [{ id: "low", kind: "device", durationSec: 2.0, viewport: { centerX: 0.5, centerY: 0.695, heightRatio: 0.56 } }],
    },
    safeZone: "none",
  });
  assert.ok(lowMarginCrit.issues.some((i) => i.code === "LOW_BOTTOM_MARGIN"), "Expected LOW_BOTTOM_MARGIN warning when small phone is sunk near bottom edge");

  // v2.4.1 checks: MACRO_BACKDROP_OVER_SCREEN, stacked uppercase VN lineHeight & single-device inheritance
  const macroBackdropCrit = await critiqueScene({
    scene: {
      schemaVersion: "2.0",
      resolution: { width: 1080, height: 1920 },
      background: { type: "solid", rgb: [244, 247, 252] },
      shots: [{ id: "m1", kind: "device", durationSec: 2.0, motion: { preset: "diagonal_macro_glide" } }],
      overlays: [{
        id: "box1", kind: "headline", shotId: "m1", slot: "center",
        text: "4 GIAI ĐOẠN", colorRgb: [15, 23, 42], allowScreenOverlap: true,
        backdrop: { colorRgb: [255, 255, 255], opacity: 0.92, radiusPx: 24, paddingPx: 28 },
      }],
    },
    safeZone: "none",
  });
  const macroErr = macroBackdropCrit.issues.find((i) => i.code === "MACRO_BACKDROP_OVER_SCREEN");
  assert.ok(macroErr && macroErr.severity === "error", `Expected MACRO_BACKDROP_OVER_SCREEN error on sharp diagonal_macro_glide, got ${JSON.stringify(macroBackdropCrit.issues)}`);

  const stackedTl = normalizeScene({
    schemaVersion: "2.0",
    shots: [{ id: "g1", kind: "graphic", durationSec: 2.0 }],
    overlays: [{ id: "vn_stack", kind: "headline", shotId: "g1", text: "ĐÊM QUA,\nBẠN NGỦ\nTHẾ NÀO?" }],
  });
  assert.ok(stackedTl.overlays[0].lineHeight >= 1.28, `Expected stacked uppercase VN default lineHeight >= 1.28, got ${stackedTl.overlays[0].lineHeight}`);
  const tightStackedCrit = await critiqueScene({
    scene: {
      schemaVersion: "2.0",
      background: { type: "solid", rgb: [12, 16, 26] },
      shots: [{ id: "g1", kind: "graphic", durationSec: 2.0 }],
      overlays: [{ id: "vn_tight", kind: "headline", shotId: "g1", text: "ĐÊM QUA,\nBẠN NGỦ\nTHẾ NÀO?", lineHeight: 1.18, colorRgb: [255, 255, 255] }],
    },
    safeZone: "none",
  });
  assert.ok(tightStackedCrit.issues.some((i) => i.code === "TIGHT_VIETNAMESE_LINE_HEIGHT"), "Expected TIGHT_VIETNAMESE_LINE_HEIGHT at 1.18 for stacked uppercase VN");

  const inheritTl = normalizeScene({
    schemaVersion: "2.0",
    shots: [{
      id: "inh", kind: "device", durationSec: 2.0,
      viewport: { centerX: 0.5, centerY: 0.585, heightRatio: 0.61 },
      motion: { preset: "diagonal_macro_glide" },
      devices: [{ id: "main" }],
    }],
  });
  assert.equal(inheritTl.shots[0].devices[0].motionPreset, "diagonal_macro_glide", "Single devices[0] must inherit shot-level motion.preset");
  assert.deepEqual(inheritTl.shots[0].devices[0].viewport, { centerX: 0.5, centerY: 0.585, heightRatio: 0.61 }, "Single devices[0] must inherit shot-level viewport");

  const overlaySchemaRef = getCompactSchemaReference("overlay");
  assert.match(overlaySchemaRef, /NOT nested under `style`/i, "Overlay compact schema must warn that style fields are flat top-level fields");
}

function measureMp4CenterRgb(mp4Path, frameIndex, w, h) {
  const cw = Math.max(16, Math.round(w * 0.16));
  const ch = Math.max(16, Math.round(h * 0.10));
  const cx = Math.round((w - cw) / 2);
  const cy = Math.round((h - ch) / 2);
  const res = spawnSync("ffmpeg", [
    "-v", "error", "-i", mp4Path,
    "-vf", `select='eq(n,${frameIndex})',crop=${cw}:${ch}:${cx}:${cy}`,
    "-frames:v", "1", "-fps_mode", "vfr",
    "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1",
  ], { maxBuffer: 4 * 1024 * 1024 });
  assert.equal(res.status, 0, `ffmpeg probe failed: ${res.stderr?.toString()}`);
  const buf = res.stdout;
  assert.ok(buf.length >= 3, `Expected decoded RGB pixels for frame ${frameIndex}`);
  let r = 0, g = 0, b = 0;
  const px = buf.length / 3;
  for (let i = 0; i < buf.length; i += 3) {
    r += buf[i];
    g += buf[i + 1];
    b += buf[i + 2];
  }
  return { r: r / px, g: g / px, b: b / px };
}

async function testLayeredWorkerHeldScreenSync() {
  const shortCyanPath = path.join(OUT_DIR, "short-cyan-held.mp4");
  const cyanRun = spawnSync("ffmpeg", [
    "-v", "error", "-y", "-f", "lavfi",
    "-i", "color=c=#00d4ff:s=180x390:r=30:d=0.2",
    "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", shortCyanPath,
  ]);
  assert.equal(cyanRun.status, 0, "Failed to generate short cyan screen clip");

  const width = 270;
  const height = 480;
  const baseShot = {
    id: "s1",
    kind: "device",
    durationSec: 1.5,
    background: { type: "solid", rgb: [18, 20, 28] },
    backgroundOrbs: [{ colorRgb: [220, 40, 80], opacity: 0.16, centerX: 0.5, centerY: 0.5, radius: 0.5, driftX: 0, driftY: 0 }],
    viewport: { centerX: 0.5, centerY: 0.5, heightRatio: 0.65 },
    motion: { preset: "hero_three_quarter" },
  };
  const cases = [
    {
      name: "blur_down_held",
      shot: { ...baseShot, blurKeyframes: [{ timeSec: 0, value: 12 }, { timeSec: 0.5, value: 0 }], screenSegment: { path: shortCyanPath, holdEndFrame: true } },
      checkFrame: 35,
      expectCyan: true,
    },
    {
      name: "opacity_zero_to_one_held",
      shot: { ...baseShot, opacityKeyframes: [{ timeSec: 0, value: 0 }, { timeSec: 0.35, value: 0 }, { timeSec: 0.7, value: 1 }], screenSegment: { path: shortCyanPath, holdEndFrame: true } },
      checkFrame: 35,
      expectCyan: true,
    },
    {
      name: "blur_up_held",
      shot: { ...baseShot, blurKeyframes: [{ timeSec: 0, value: 0 }, { timeSec: 0.5, value: 0 }, { timeSec: 0.9, value: 10 }], screenSegment: { path: shortCyanPath, holdEndFrame: true } },
      checkFrame: 38,
      expectCyan: true,
    },
    {
      name: "hold_end_false_clears",
      shot: { ...baseShot, blurKeyframes: [{ timeSec: 0, value: 10 }, { timeSec: 0.5, value: 0 }], screenSegment: { path: shortCyanPath, holdEndFrame: false } },
      checkFrame: 35,
      expectCyan: false,
    },
  ];
  for (const c of cases) {
    const outMp4 = path.join(OUT_DIR, `held-${c.name}.mp4`);
    const cacheDir = path.join(OUT_DIR, `cache-held-${c.name}`);
    await renderVideo({
      scene: { schemaVersion: "2.0", resolution: { width, height }, fps: 30, safeZone: "none", shots: [c.shot] },
      outputPath: outMp4,
      runtime: { workerCount: 2, msaaSamples: 1, cacheDir, enableStep2Cache: false },
    });
    const rgb = measureMp4CenterRgb(outMp4, c.checkFrame, width, height);
    if (c.expectCyan) {
      assert.ok(rgb.g > 150 && rgb.b > 180, `${c.name}: expected bright cyan screen at f=${c.checkFrame}, got RGB(${rgb.r.toFixed(0)},${rgb.g.toFixed(0)},${rgb.b.toFixed(0)})`);
    } else {
      assert.ok(rgb.g < 80 && rgb.b < 80, `${c.name}: expected cleared dark screen at f=${c.checkFrame}, got RGB(${rgb.r.toFixed(0)},${rgb.g.toFixed(0)},${rgb.b.toFixed(0)})`);
    }
  }
}

async function generateSyntheticAppVideo(outPath) {
  const width = 360;
  const height = 640;
  const fps = 30;
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext("2d");
  const proc = spawn(
    "ffmpeg",
    ["-y", "-v", "error", "-f", "rawvideo", "-pix_fmt", "rgba", "-s", `${width}x${height}`, "-r", String(fps), "-i", "pipe:0", "-c:v", "libx264", "-preset", "ultrafast", "-crf", "18", "-pix_fmt", "yuv420p", outPath],
    { stdio: ["pipe", "ignore", "pipe"] },
  );
  const done = new Promise((resolve, reject) => proc.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`ffmpeg ${code}`)))));
  const totalFrames = fps * 4;
  for (let f = 0; f < totalFrames; f++) {
    if (f < 36) {
      // Static segment 1: dark navy + mint accent card
      ctx.fillStyle = "#0B1120";
      ctx.fillRect(0, 0, width, height);
      ctx.fillStyle = "#3CE8AA";
      ctx.fillRect(70, 200, width - 140, 120);
    } else if (f < 78) {
      // High-activity segment 2: animated cyan/amber UI bars moving smoothly
      const p = (f - 36) / 42;
      ctx.fillStyle = "#0C182C";
      ctx.fillRect(0, 0, width, height);
      ctx.fillStyle = "#28CDEB";
      ctx.fillRect(20, 60 + Math.round(p * 300), width - 40, 160);
      ctx.fillStyle = "#F59E0B";
      ctx.fillRect(Math.round(p * 180), 420, 150, 140);
      ctx.fillStyle = "#3CE8AA";
      ctx.fillRect(24, Math.round(480 - p * 360), 120, 120);
    } else {
      // Static segment 3: distinct deep indigo + coral accent
      ctx.fillStyle = "#1E1B4B";
      ctx.fillRect(0, 0, width, height);
      ctx.fillStyle = "#EC4899";
      ctx.fillRect(90, 240, width - 180, 150);
    }
    const px = ctx.getImageData(0, 0, width, height).data;
    if (!proc.stdin.write(Buffer.from(px.buffer, px.byteOffset, px.byteLength))) {
      await new Promise((r) => proc.stdin.once("drain", r));
    }
  }
  proc.stdin.end();
  await done;
}

async function testV250AppAnalysisAndChoreography() {
  // 1. analyzeAppRecording API + CLI
  const appPath = path.join(OUT_DIR, "app-demo.mp4");
  const appMapPath = path.join(OUT_DIR, "app-map.png");
  await generateSyntheticAppVideo(appPath);
  const appReport = await analyzeAppRecording({ videoPath: appPath, outStoryboardPath: appMapPath, sceneThreshold: 8 });
  assert.ok(appReport.segments.length >= 3, `Expected >= 3 app segments, got ${appReport.segments.length}`);
  const heroSeg = appReport.segments.find((s) => s.index === appReport.heroSegmentIndex);
  assert.ok(heroSeg && heroSeg.isHeroMoment && heroSeg.suggestedRole === "macro_highlight", "Hero segment must be tagged macro_highlight");
  const staticSeg1 = appReport.segments[0];
  assert.ok(heroSeg.activityScore > staticSeg1.activityScore + 0.08, `Expected animated hero activity (${heroSeg.activityScore}) > static (${staticSeg1.activityScore})`);
  assert.ok(appReport.recommendedPalette.accentPalette.length >= 1, "Expected >= 1 extracted accent color");
  assert.equal(appReport.recommendedPalette.recommendedTheme, "midnight_dark", "Dark UI should recommend midnight_dark theme");
  assert.ok((await stat(appMapPath)).size > 4000, "Expected storyboard PNG > 4KB");

  const cliApp = spawnSync("node", ["dist/cli.js", "analyze-app", appPath, "--out", path.join(OUT_DIR, "app-map-cli.png")], { encoding: "utf8" });
  assert.equal(cliApp.status, 0, `CLI analyze-app failed: ${cliApp.stderr}`);
  const cliAppJson = JSON.parse(cliApp.stdout);
  assert.equal(cliAppJson.heroSegmentIndex, appReport.heroSegmentIndex);

  // 2. All 5 anti-monotony choreography warnings trigger on Round-5-like monotonous slideshow
  const monoScene = {
    schemaVersion: "2.0",
    resolution: { width: 1080, height: 1920 },
    fps: 30,
    safeZone: "none",
    background: { type: "radial_gradient", innerRgb: [52, 72, 118], outerRgb: [10, 14, 26], centerX: 0.5, centerY: 0.58, radius: 0.8 },
    shots: [
      { id: "hook", kind: "graphic", durationSec: 2.0 },
      { id: "tab1", kind: "device", durationSec: 3.0, viewport: { centerX: 0.5, centerY: 0.585, heightRatio: 0.61 }, motion: { preset: "hero_three_quarter" } },
      { id: "tab2", kind: "device", durationSec: 3.0, viewport: { centerX: 0.5, centerY: 0.585, heightRatio: 0.61 }, motion: { preset: "hero_three_quarter" } },
      { id: "tab3", kind: "device", durationSec: 3.0, viewport: { centerX: 0.5, centerY: 0.585, heightRatio: 0.61 }, motion: { preset: "hero_three_quarter" } },
      { id: "tab4", kind: "device", durationSec: 3.0, viewport: { centerX: 0.5, centerY: 0.585, heightRatio: 0.61 }, motion: { preset: "rise_in" } },
    ],
    overlays: [
      { id: "h0", kind: "headline", shotId: "hook", slot: "center", text: "Ngủ sâu hơn", colorRgb: [248, 250, 252], enterAnimation: "blur_in" },
      { id: "h1", kind: "headline", shotId: "tab1", slot: "top_safe", text: "Điểm số mỗi sáng", colorRgb: [248, 250, 252], enterAnimation: "blur_in" },
      { id: "h2", kind: "headline", shotId: "tab2", slot: "top_safe", text: "Cấu trúc chu kỳ", colorRgb: [248, 250, 252], enterAnimation: "blur_in" },
      { id: "h3", kind: "headline", shotId: "tab3", slot: "top_safe", text: "Nhịp tim ổn định", colorRgb: [248, 250, 252], enterAnimation: "blur_in" },
      { id: "h4", kind: "headline", shotId: "tab4", slot: "top_safe", text: "Thư giãn nhẹ nhàng", colorRgb: [248, 250, 252], enterAnimation: "blur_in" },
    ],
  };
  const monoReport = await critiqueScene({ scene: monoScene, safeZone: "none" });
  assert.equal(monoReport.ok, true, "Choreography warnings must not turn ok=false");
  assert.equal(monoReport.errorCount, 0);
  const monoCodes = new Set(monoReport.issues.map((i) => i.code));
  for (const expected of [
    "MONOTONOUS_SHOT_LAYOUT",
    "REPETITIVE_MOTION_PRESET",
    "MISSING_VISUAL_VARIETY",
    "TEXT_ON_EVERY_SHOT",
    "REPETITIVE_OVERLAY_ANIMATION",
  ]) {
    assert.ok(monoCodes.has(expected), `Expected choreography warning "${expected}". Got: ${[...monoCodes].join(", ")}`);
  }

  // 3. Zero false positives on composed multi-act blueprints
  for (const bp of ["launch_multi_act", "feature_macro_dof"]) {
    const bpScene = composeSceneBlueprint({ theme: "midnight_dark", blueprint: bp, aspectRatio: "9:16" });
    const bpCrit = await critiqueScene({ scene: bpScene, safeZone: "none" });
    assert.equal(bpCrit.errorCount, 0, `Blueprint ${bp} had errors: ${JSON.stringify(bpCrit.issues)}`);
    assert.equal(bpCrit.warningCount, 0, `Blueprint ${bp} had warnings: ${JSON.stringify(bpCrit.issues)}`);
  }

  // 4. Bayer 4x4 ordered dithering on dark radial gradient: smooth micro-variation <= 1 LSB
  const gradW = 64;
  const gradH = 64;
  const gradBg = { type: "radial_gradient", innerRgb: [16, 48, 52], outerRgb: [7, 13, 26], centerX: 0.5, centerY: 0.5, radius: 0.85 };
  const gradRgb = renderGraphicBackgroundRgb24(gradBg, gradW, gradH);
  assert.equal(gradRgb.byteLength, gradW * gradH * 3);
  const distinctValues = new Set();
  for (let x = 0; x < 16; x++) {
    distinctValues.add(gradRgb[(0 * gradW + x) * 3]);
  }
  assert.ok(distinctValues.size >= 2, "Expected Bayer dither variation across gradient row");
  // Check exact solid fill stays 100% untouched (no dither)
  const solidRgb = renderGraphicBackgroundRgb24({ type: "solid", rgb: [12, 34, 56] }, 8, 8);
  for (let i = 0; i < solidRgb.byteLength; i += 3) {
    assert.equal(solidRgb[i], 12);
    assert.equal(solidRgb[i + 1], 34);
    assert.equal(solidRgb[i + 2], 56);
  }

  // 5. Fixed-pose `held` reuse with static backgroundOrbs must preserve orb tint (effectiveBgRgb)
  const heldPngPath = path.join(OUT_DIR, "held-static-screen.png");
  const heldCanvas = createCanvas(180, 390);
  const heldCtx = heldCanvas.getContext("2d");
  heldCtx.fillStyle = "#1E293B";
  heldCtx.fillRect(0, 0, 180, 390);
  await writeFile(heldPngPath, heldCanvas.toBuffer("image/png"));
  const heldOutMp4 = path.join(OUT_DIR, "held-static-orbs.mp4");
  await renderVideo({
    scene: {
      schemaVersion: "2.0",
      resolution: { width: 270, height: 480 },
      fps: 30,
      safeZone: "none",
      shots: [{
        id: "held-orb",
        kind: "device",
        durationSec: 0.8,
        background: { type: "solid", rgb: [10, 12, 20] },
        backgroundOrbs: [{ colorRgb: [0, 240, 180], opacity: 0.85, centerX: 0.12, centerY: 0.12, radius: 0.45, driftX: 0, driftY: 0 }],
        viewport: { centerX: 0.5, centerY: 0.65, heightRatio: 0.55 },
        motion: { preset: "gentle_float", yawStartDeg: 0, yawEndDeg: 0, floatAmplitude: 0 },
        screenSegment: { path: heldPngPath, keepAudio: false, holdEndFrame: true },
      }],
    },
    outputPath: heldOutMp4,
    runtime: { workerCount: 2, msaaSamples: 1, cacheDir: path.join(OUT_DIR, "cache-held-orb"), enableStep2Cache: false },
  });
  const cornerProbe = spawnSync("ffmpeg", [
    "-v", "error", "-i", heldOutMp4,
    "-vf", "select='eq(n,10)',crop=16:16:16:16",
    "-frames:v", "1", "-fps_mode", "vfr", "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1",
  ], { maxBuffer: 1024 * 1024 });
  assert.equal(cornerProbe.status, 0);
  let avgG = 0;
  const pxCnt = cornerProbe.stdout.length / 3;
  for (let i = 0; i < cornerProbe.stdout.length; i += 3) avgG += cornerProbe.stdout[i + 1];
  avgG /= Math.max(1, pxCnt);
  assert.ok(avgG > 90, `Expected static orb green tint preserved on held shot corner, got G=${avgG.toFixed(1)}`);
}

async function main() {
  await rm(OUT_DIR, { recursive: true, force: true });
  await mkdir(OUT_DIR, { recursive: true });
  testDeHardcodedPrimitives();
  await testOverlayOverridesAndLandscapeScale();
  await testThemeBlueprintMatrix();
  testPixelDiffAndSceneDiff();
  await testV231RegressionFixes();
  await testLayeredWorkerHeldScreenSync();
  await testV250AppAnalysisAndChoreography();
  await testVisualToolsEndToEnd();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
