import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, rm, stat } from "node:fs/promises";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { createRequire } from "node:module";
import {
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
      shots: [{ id: "bal", kind: "device", durationSec: 2.0, framing: "bottom_peek" }],
      overlays: [{ id: "h", kind: "headline", slot: "top_safe", shotId: "bal", text: "Cân bằng", colorRgb: [15, 23, 42] }],
    },
    safeZone: "none",
  });
  assert.equal(balancedCrit.issues.some((i) => i.code === "LOW_BOTTOM_MARGIN"), false);

  const lowMarginCrit = await critiqueScene({
    scene: {
      schemaVersion: "2.0",
      resolution: { width: 1080, height: 1920 },
      background: { type: "solid", rgb: [244, 247, 252] },
      shots: [{ id: "low", kind: "device", durationSec: 2.0, viewport: { centerX: 0.5, centerY: 0.65, heightRatio: 0.72 } }],
    },
    safeZone: "none",
  });
  assert.ok(lowMarginCrit.issues.some((i) => i.code === "LOW_BOTTOM_MARGIN"), "Expected LOW_BOTTOM_MARGIN warning when phone hits bottom edge");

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
}

async function main() {
  await rm(OUT_DIR, { recursive: true, force: true });
  await mkdir(OUT_DIR, { recursive: true });
  testDeHardcodedPrimitives();
  await testOverlayOverridesAndLandscapeScale();
  await testThemeBlueprintMatrix();
  testPixelDiffAndSceneDiff();
  await testV231RegressionFixes();
  await testVisualToolsEndToEnd();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
