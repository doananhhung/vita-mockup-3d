#!/usr/bin/env node
/**
 * v5.2.0 De-Templating & Neutral Defaults adversarial verification suite.
 *
 * Covers:
 * 1. `badge` with explicit `backdrop` renders exact `backdrop.colorRgb` (ZERO emerald green
 *    `[34, 197, 94]` tint leak) and `critiqueScene` computes contrast against `backdrop` rather
 *    than default `accentRgb`.
 * 2. `badge` without `backdrop` and without `accentRgb` uses neutral ink-derived tint (NOT green).
 * 3. `composeFromApp({ fxPack: "whip_clean" })` emits zero `shield_check`/`motion_asset` overlays
 *    and passes `critiqueScene({ strict: true })`.
 * 4. `analyzeAppDeep` (`ui-analyzer.ts`) and `analyzeAppRecording` (`visual.ts`) detect warm
 *    parchment/terracotta UI video as `recommendedTheme: "warm_editorial"`, and
 *    `resolveAdaptiveStoryAxes` maps it to `style: "editorial_warm"`.
 * 5. `preflight` CLI `nextStep` stays neutral (does not prescribe `tactile_card`, `followPopoutId`,
 *    or `top_bleed_macro`).
 * 6. `composeSceneBlueprint` & `getRecipeTemplate("fintech_trust")` pass strict critique with zero
 *    fintech/cliche placeholder strings.
 */

import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import {
  analyzeAppDeep,
  analyzeAppRecording,
  composeFromApp,
  composeSceneBlueprint,
  createOverlaySession,
  critiqueScene,
  getRecipeTemplate,
  normalizeScene,
  resolveAdaptiveStoryAxes,
} from "../dist/index.js";

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");
const CLI_PATH = path.join(REPO_ROOT, "dist", "cli.js");

function findCenterPixel(rgba, w, h) {
  const cx = Math.floor(w / 2);
  const cy = Math.floor(h / 2);
  // Pick a background pixel inside the pill just left of center-edge (avoid glyph stroke)
  for (let dx = -180; dx <= 180; dx += 6) {
    const x = cx + dx;
    if (x < 20 || x >= w - 20) continue;
    for (let dy = -30; dy <= 30; dy += 10) {
      const y = cy + dy;
      if (y < 20 || y >= h - 20) continue;
      const o = (y * w + x) * 4;
      const r = rgba[o];
      const g = rgba[o + 1];
      const b = rgba[o + 2];
      const a = rgba[o + 3];
      // Look for opaque warm/tinted fill (not dark text)
      if (a > 240 && r > 180) {
        return [r, g, b, a];
      }
    }
  }
  return null;
}

async function testBadgeBackdropAndNeutralAccent() {
  const frameW = 720;
  const frameH = 1280;

  // 1a. Explicit warm peach backdrop without accentRgb must render exact warm peach, NOT green tint
  const warmBackdropScene = normalizeScene({
    schemaVersion: "2.0",
    resolution: { width: frameW, height: frameH },
    fps: 30,
    background: { type: "solid", rgb: [248, 242, 234] },
    shots: [{ id: "s1", kind: "graphic", durationSec: 2.0 }],
    overlays: [
      {
        id: "b_warm",
        kind: "badge",
        shotId: "s1",
        slot: "center",
        text: "THÔNG BÁO MỚI",
        fontSizePx: 28,
        colorRgb: [148, 62, 18],
        backdrop: { colorRgb: [248, 226, 202], opacity: 1.0, radiusPx: 18, paddingPx: 16 },
        enterAnimation: "none",
        exitAnimation: "none",
      },
    ],
  });
  const badgeOverlay = warmBackdropScene.overlays[0];
  assert.deepEqual(
    badgeOverlay.accentRgb,
    [148, 62, 18],
    `badge without accentRgb must derive neutral ink-based accentRgb, got ${JSON.stringify(badgeOverlay.accentRgb)}`,
  );

  const sessWarm = await createOverlaySession({ width: frameW, height: frameH, overlays: warmBackdropScene.overlays });
  const rgbaWarm = sessWarm.renderFrameRgba(0.5, []);
  const pillPx = findCenterPixel(rgbaWarm, frameW, frameH);
  assert.ok(pillPx, "Expected opaque badge backdrop pixel");
  assert.ok(
    Math.abs(pillPx[0] - 248) <= 6 && Math.abs(pillPx[1] - 226) <= 6 && Math.abs(pillPx[2] - 202) <= 6,
    `Expected rendered badge backdrop near [248, 226, 202], got ${JSON.stringify(pillPx)}`,
  );

  // 1b. Contrast critique uses backdrop color (white text on white backdrop MUST fail contrast)
  const badContrastCrit = await critiqueScene({
    scene: {
      schemaVersion: "2.0",
      resolution: { width: 1080, height: 1920 },
      background: { type: "solid", rgb: [12, 18, 28] },
      shots: [{ id: "s1", kind: "graphic", durationSec: 2.0 }],
      overlays: [
        {
          id: "b_bad",
          kind: "badge",
          shotId: "s1",
          slot: "center",
          text: "BAD CONTRAST",
          colorRgb: [255, 255, 255],
          backdrop: { colorRgb: [250, 250, 250], opacity: 1.0, radiusPx: 16, paddingPx: 12 },
          enterAnimation: "none",
          exitAnimation: "none",
        },
      ],
    },
    strict: false,
  });
  assert.ok(
    badContrastCrit.issues.some((i) => i.code === "LOW_TEXT_CONTRAST" && i.overlayId === "b_bad"),
    `Expected LOW_TEXT_CONTRAST when white badge sits on explicit white backdrop, got ${JSON.stringify(badContrastCrit.issues)}`,
  );

  // 1c. Badge without backdrop and without accentRgb must NOT default to emerald green [34, 197, 94]
  const plainBadge = normalizeScene({
    schemaVersion: "2.0",
    resolution: { width: frameW, height: frameH },
    shots: [{ id: "s1", kind: "graphic", durationSec: 2.0 }],
    overlays: [{ id: "b_plain", kind: "badge", shotId: "s1", slot: "center", text: "NHÃN", colorRgb: [40, 44, 52] }],
  }).overlays[0];
  assert.notDeepEqual(plainBadge.accentRgb, [34, 197, 94], "badge default accentRgb must never be emerald green");
  assert.deepEqual(plainBadge.accentRgb, [40, 44, 52]);

  console.log("[PASS] 1. badge backdrop fidelity & neutral default accentRgb verified");
}

async function testWarmThemeDetectionAndCleanWhip(tmpDir) {
  // Generate a 2.0s warm parchment + terracotta synthetic app clip (no external fixture dependency)
  const warmClipPath = path.join(tmpDir, "warm-app.mp4");
  await execFileAsync("ffmpeg", [
    "-y",
    "-v",
    "error",
    "-f",
    "lavfi",
    "-i",
    "color=c=0xFAF3E6:s=360x780:r=30:d=2.0",
    "-vf",
    "drawbox=x=30:y=160:w=300:h=160:color=0xC25A28:t=fill,drawbox=x=40:y=400:w=280:h=120:color=0x9A3412:t=fill,format=yuv420p",
    "-c:v",
    "libx264",
    "-crf",
    "20",
    "-preset",
    "veryfast",
    warmClipPath,
  ]);

  const deepMap = await analyzeAppDeep({ videoPath: warmClipPath, sampleIntervalSec: 0.25 });
  assert.equal(
    deepMap.recommendedPalette.recommendedTheme,
    "warm_editorial",
    `analyzeAppDeep warm clip expected warm_editorial, got ${JSON.stringify(deepMap.recommendedPalette)}`,
  );

  const recReport = await analyzeAppRecording({ videoPath: warmClipPath, maxSamples: 4 });
  assert.equal(
    recReport.recommendedPalette.recommendedTheme,
    "warm_editorial",
    `analyzeAppRecording warm clip expected warm_editorial, got ${JSON.stringify(recReport.recommendedPalette)}`,
  );

  const adaptiveAxes = resolveAdaptiveStoryAxes(deepMap);
  assert.equal(adaptiveAxes.style, "editorial_warm", `Expected editorial_warm style for warm_editorial theme, got ${adaptiveAxes.style}`);

  // whip_clean must NOT emit hardcoded shield_check or motion_asset
  const cleanScene = composeFromApp({
    uiMap: deepMap,
    style: "editorial_warm",
    cameraPack: "isometric_editorial",
    textPack: "pointer_annotated",
    fxPack: "whip_clean",
  });
  const motionAssets = cleanScene.overlays.filter((o) => o.kind === "motion_asset");
  assert.equal(motionAssets.length, 0, `whip_clean must emit 0 motion_asset/shield_check overlays, got ${JSON.stringify(motionAssets)}`);
  const cleanCrit = await critiqueScene({ scene: cleanScene, strict: true });
  assert.equal(cleanCrit.errorCount, 0, `whip_clean strict errors: ${JSON.stringify(cleanCrit.issues)}`);
  assert.equal(cleanCrit.warningCount, 0, `whip_clean strict warnings: ${JSON.stringify(cleanCrit.issues)}`);

  console.log("[PASS] 2. warm_editorial detection (visual + ui-analyzer) & zero-shield whip_clean verified");
}

async function testNeutralCliAndScaffolds() {
  const { stdout } = await execFileAsync(process.execPath, [CLI_PATH, "preflight"], {
    cwd: REPO_ROOT,
    maxBuffer: 8 * 1024 * 1024,
  });
  const preflight = JSON.parse(stdout);
  assert.equal(preflight.ok, true);
  assert.equal(
    /tactile_card|followPopoutId|top_bleed_macro/.test(preflight.nextStep),
    false,
    `preflight.nextStep must stay neutral, got: ${preflight.nextStep}`,
  );

  const recipe = getRecipeTemplate("fintech_trust");
  const recipeText = JSON.stringify(recipe);
  assert.equal(
    /Chuyển tiền quốc tế|Mở tài khoản miễn phí|Một chạm cho/.test(recipeText),
    false,
    `fintech_trust recipe still has hardcoded cliche copy: ${recipeText}`,
  );
  const recipeCrit = await critiqueScene({ scene: recipe, strict: true });
  assert.equal(recipeCrit.ok, true, `fintech_trust recipe must pass strict critique: ${JSON.stringify(recipeCrit.issues)}`);

  const bp = composeSceneBlueprint({ theme: "warm_editorial", blueprint: "launch_multi_act", aspectRatio: "9:16" });
  const bpText = JSON.stringify(bp);
  assert.equal(
    /nhanh gấp đôi|trải nghiệm mượt|98|hài lòng|Mọi màn hình/.test(bpText),
    false,
    `composeSceneBlueprint still has cliche copy: ${bpText}`,
  );
  const bpCrit = await critiqueScene({ scene: bp, strict: true });
  assert.equal(bpCrit.ok, true, `launch_multi_act blueprint must pass strict critique: ${JSON.stringify(bpCrit.issues)}`);

  console.log("[PASS] 3. neutral preflight.nextStep, recipe & blueprint scaffolds verified");
}

async function main() {
  const tmpDir = path.join(os.tmpdir(), `vita-v52-detemplate-${process.pid}-${Date.now()}`);
  await mkdir(tmpDir, { recursive: true });
  try {
    await testBadgeBackdropAndNeutralAccent();
    await testWarmThemeDetectionAndCleanWhip(tmpDir);
    await testNeutralCliAndScaffolds();
    console.log("v52-detemplate ALL CHECKS PASSED");
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.stack ?? err.message : String(err));
  process.exit(1);
});
