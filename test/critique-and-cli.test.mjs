import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { writeCopy } from "./helpers.mjs";
import {
  computeWcagContrastRatio,
  critiqueScene,
  getRecipeTemplate,
  listGuideTopics,
  listRecipeTemplates,
  normalizeScene,
  readGuideTopic,
  runBenchmarkV2,
  sampleBackgroundLuminanceAndRgb,
  validateSceneAny,
} from "../dist/index.js";

const execFileAsync = promisify(execFile);
const ROOT = process.cwd();
const OUT_DIR = path.join(ROOT, "test", "out", "v2-stage2c");
const REPORT_PATH = path.join(OUT_DIR, "stage2c-report.json");

async function runCli(args, expectFailure = false) {
  try {
    const out = await execFileAsync(process.execPath, [path.join(ROOT, "dist", "cli.js"), ...args], {
      maxBuffer: 4 * 1024 * 1024,
    });
    if (expectFailure) throw new Error(`Expected CLI failure for args: ${args.join(" ")}`);
    return { code: 0, stdout: out.stdout, stderr: out.stderr };
  } catch (err) {
    if (!expectFailure) throw err;
    const errorObj = err;
    return { code: Number(errorObj.code ?? 1), stdout: String(errorObj.stdout ?? ""), stderr: String(errorObj.stderr ?? "") };
  }
}

async function verifyGuidesAndRecipes() {
  const topics = listGuideTopics();
  assert.equal(topics.length, 13);
  // Also given to Agents that build without this package, so it names no tool.
  const idea = (await runCli(["guide", "creative-direction"])).stdout;
  for (const kind of ["Tạo mới", "Tạo biến thể", "Chỉnh sửa", "ảnh chụp màn hình"]) assert.ok(idea.includes(kind), kind);
  assert.doesNotMatch(idea, /vita-mockup|three\.?js|showcase|sequence|popout|focusRect|\bcompose\b|\bdirect\b/i);
  for (const topic of topics) {
    const content = await readGuideTopic(topic.id);
    assert.ok(content.markdown.length > 200, `Guide "${topic.id}" looks unexpectedly short`);
    assert.ok(!content.markdown.includes("—") && !content.markdown.includes("–"), `Guide "${topic.id}" contains banned em/en dash`);
  }
  await assert.rejects(() => readGuideTopic("nonexistent-topic"), /Valid topics:/);
  assert.throws(() => getRecipeTemplate("toString"), /Unknown recipe "toString"/);

  const recipes = listRecipeTemplates();
  assert.equal(recipes.length, 5);
  const recipeResults = [];
  for (const recipe of recipes) {
    const templateA = getRecipeTemplate(recipe.id);
    templateA.shots[0].durationSec = 9.99;
    const templateB = getRecipeTemplate(recipe.id);
    assert.notEqual(templateB.shots[0].durationSec, 9.99, "Recipe template must be deep-cloned");
    const valid = validateSceneAny(templateB);
    const norm = normalizeScene(valid);
    assert.equal(norm.overlays[0].align, "center", `Vertical 9:16 recipe "${recipe.id}" must default to centered text alignment`);
    const report = await critiqueScene({ scene: writeCopy(templateB), safeZone: "tiktok" });
    assert.equal(report.ok, true, `Recipe "${recipe.id}" failed critique: ${JSON.stringify(report.issues)}`);
    assert.equal(report.errorCount, 0);
    // "warm_lifestyle" asks for Playfair Display, which is not installed everywhere. Recipes are three plain shots for a draft.
    const unexpected = report.issues.filter((i) => i.code !== "FLAT_CAMERA" && (i.code !== "FONT_NOT_INSTALLED" || i.measuredValue !== "Playfair Display"));
    assert.equal(unexpected.length, 0, `Recipe "${recipe.id}" had unexpected warnings: ${JSON.stringify(unexpected)}`);
    recipeResults.push({ id: recipe.id, warnings: report.warningCount, elapsedMs: report.elapsedMs });
  }
  const pitchBlackRim = await critiqueScene({
    scene: {
      schemaVersion: "2.0",
      resolution: { width: 1080, height: 1920 },
      lighting: { preset: "dramatic_rim" },
      shots: [{ id: "dark-flat", durationSec: 2, framing: "bottom_peek", background: { type: "solid", rgb: [11, 14, 20] } }],
    },
  });
  assert.ok(
    pitchBlackRim.issues.some((i) => i.code === "DARK_PHONE_ON_DARK_BG"),
    "Pitch-black solid backdrop behind dark finish phone must trigger DARK_PHONE_ON_DARK_BG even with dramatic_rim",
  );
  return { topicCount: topics.length, recipeResults };
}

function buildFlawedCritiqueScene() {
  return {
    schemaVersion: "2.0",
    resolution: { width: 720, height: 1280 },
    fps: 30,
    lighting: { preset: "studio_dark" },
    typographyPreset: "editorial_clean",
    shots: [
      {
        id: "flawed-1", durationSec: 1.2, framing: "center",
        motion: { preset: "hero_reveal", yawStartDeg: 45, yawEndDeg: 52, cameraDistance: 0.95 },
        background: { type: "solid", rgb: [10, 12, 18] },
        screenSegment: { path: "virtual-clip.mp4", startSec: 0, keepAudio: false },
        focusRect: [0.1, 0.1, 0.8, 0.8],
      },
      {
        id: "flawed-img", durationSec: 1.2, framing: "bottom_peek", motion: { preset: "rise_in" },
        background: { type: "image", path: "virtual-bg.png", blur: 10, dim: 0.2, vignette: 0.1 },
      },
    ],
    overlays: [
      { id: "bad-overlap", kind: "headline", slot: "top_safe", shotId: "flawed-1", text: "Một hai ba bốn năm sáu bảy tám chín mười từ rất dài", colorRgb: [16, 20, 28], offsetYPx: 420 },
      { id: "bad-safezone", kind: "cta_pill", slot: "bottom_safe", shotId: "flawed-1", text: "Bấm ngay", offsetYPx: 340 },
      { id: "img-no-scrim", kind: "subheadline", slot: "top_safe", shotId: "flawed-img", text: "Kiểm tra ảnh nền không scrim" },
    ],
  };
}

async function verifyAllNineCritiqueCodes() {
  assert.ok(computeWcagContrastRatio([255, 255, 255], [0, 0, 0]) > 20.9);
  assert.equal(sampleBackgroundLuminanceAndRgb({ type: "image", path: "a.png", blur: 0, dim: 0.2, vignette: 0.1 }, 0.5, 0.5), null);
  const flawed = buildFlawedCritiqueScene();
  const report = await critiqueScene({ scene: flawed, safeZone: "tiktok" });
  assert.equal(report.ok, false);
  const codes = new Set(report.issues.map((issue) => issue.code));
  const expectedCodes = [
    "TEXT_OVERLAPS_SCREEN",
    "TEXT_OVERLAPS_FOCUS_RECT",
    "SAFE_ZONE_VIOLATION",
    "LOW_TEXT_CONTRAST",
    "DARK_PHONE_ON_DARK_BG",
    "STEEP_VIEWING_ANGLE",
    "SMALL_PROJECTED_SCREEN",
    "HEADLINE_TOO_LONG",
    "TEXT_READING_SPEED_HIGH",
  ];
  for (const code of expectedCodes) {
    assert.ok(codes.has(code), `Missing expected critique code "${code}". Got: ${[...codes].join(", ")}`);
  }
  for (const issue of report.issues) {
    assert.ok(issue.suggestedFix.trim().length > 10, `Empty suggestedFix on ${issue.code}`);
  }
  return { triggeredCodes: [...codes].sort(), issueCount: report.issues.length };
}

async function verifyImageScrimContrastCases() {
  const imgScrimScene = {
    schemaVersion: "2.0",
    // A phone that stays clear of the title: the image does not exist, so text over the phone cannot be measured.
    deviceId: "iphone-18-pro-max",
    resolution: { width: 720, height: 1280 },
    fps: 30,
    edgeScrims: [{ position: "top", colorRgb: [8, 10, 16], opacity: 0.7, heightRatio: 0.45 }],
    shots: [{ id: "img-shot", durationSec: 2, framing: "center", viewport: { centerX: 0.5, centerY: 0.5, heightRatio: 0.4 }, background: { type: "image", path: "virtual.png", blur: 10, dim: 0.2, vignette: 0.1 } }],
    overlays: [
      { id: "dark-on-scrim", kind: "headline", slot: "top_safe", shotId: "img-shot", text: "Chữ tối", colorRgb: [10, 12, 18] },
      { id: "bottom-uncovered", kind: "subheadline", slot: "bottom_safe", shotId: "img-shot", text: "Không có scrim đáy" },
    ],
  };
  const imgReport = await critiqueScene({ scene: imgScrimScene });
  const darkScrimErr = imgReport.issues.find((i) => i.code === "LOW_TEXT_CONTRAST" && i.overlayId === "dark-on-scrim" && i.severity === "error");
  const bottomWarn = imgReport.issues.find((i) => i.code === "LOW_TEXT_CONTRAST" && i.overlayId === "bottom-uncovered" && i.severity === "warning");
  assert.ok(darkScrimErr, "Expected error LOW_TEXT_CONTRAST for dark text over dark top edgeScrim on image bg");
  assert.ok(bottomWarn, "Expected warning LOW_TEXT_CONTRAST for uncovered bottom overlay when only top edgeScrim exists");

  const fullScrimScene = {
    schemaVersion: "2.0",
    deviceId: "iphone-18-pro-max",
    resolution: { width: 1080, height: 1920 },
    fps: 30,
    edgeScrims: [
      { position: "top", colorRgb: [8, 10, 16], opacity: 0.6, heightRatio: 0.45 },
      { position: "bottom", colorRgb: [8, 10, 16], opacity: 0.6, heightRatio: 0.5 },
    ],
    shots: [{ id: "img-ok", durationSec: 2, framing: "center", viewport: { centerX: 0.5, centerY: 0.5, heightRatio: 0.4 }, background: { type: "image", path: "virtual.png", blur: 16, dim: 0.4, vignette: 0.25 } }],
    overlays: [
      { id: "top-ok", kind: "headline", slot: "top_safe", shotId: "img-ok", text: "Chữ trắng rõ", colorRgb: [248, 250, 252] },
      { id: "bot-ok", kind: "subheadline", slot: "bottom_safe", shotId: "img-ok", text: "Phụ đề rõ", colorRgb: [248, 250, 252] },
      { id: "faint-op", kind: "headline", slot: "top_safe", shotId: "img-ok", text: "Chữ mờ", colorRgb: [255, 255, 255], opacity: 0.15 },
    ],
  };
  const fullReport = await critiqueScene({ scene: fullScrimScene });
  assert.equal(fullReport.issues.some((i) => i.overlayId === "top-ok" && i.code === "LOW_TEXT_CONTRAST"), false);
  assert.equal(fullReport.issues.some((i) => i.overlayId === "bot-ok" && i.code === "LOW_TEXT_CONTRAST"), false);
  assert.ok(fullReport.issues.some((i) => i.overlayId === "faint-op" && i.code === "LOW_TEXT_CONTRAST" && i.severity === "error"));
}

async function verifyCliCommands() {
  const guideList = await runCli(["guide", "--json"]);
  assert.equal(JSON.parse(guideList.stdout).topics.length, 13);
  const guideTypo = await runCli(["guide", "typography"]);
  assert.ok(guideTypo.stdout.includes("editorial_clean"));
  const devicesOut = JSON.parse((await runCli(["devices"])).stdout);
  assert.equal(devicesOut.guideTopics.length, 13);
  assert.equal(devicesOut.recipes.length, 5);

  const badScenePath = path.join(OUT_DIR, "bad-scene.json");
  const cleanScenePath = path.join(OUT_DIR, "clean-scene.json");
  await writeFile(badScenePath, JSON.stringify(buildFlawedCritiqueScene(), null, 2), "utf8");
  await writeFile(cleanScenePath, JSON.stringify(writeCopy(getRecipeTemplate("fintech_trust")), null, 2), "utf8");
  const badRes = await runCli(["validate", "--safe-zone", "tiktok", "--critique", badScenePath], true);
  assert.equal(badRes.code, 1);
  assert.equal(JSON.parse(badRes.stdout).ok, false);
  const cleanRes = await runCli(["critique", "--safe-zone", "tiktok", cleanScenePath]);
  assert.equal(JSON.parse(cleanRes.stdout).ok, true);
  const missingFlagVal = await runCli(["critique", cleanScenePath, "--safe-zone"], true);
  assert.equal(missingFlagVal.code, 1);
  assert.ok(missingFlagVal.stderr.includes("Missing value for flag --safe-zone"));
}

async function verifyNpmPackBudget() {
  const npmBin = process.platform === "win32" ? "cmd.exe" : "npm";
  const npmArgs = process.platform === "win32" ? ["/c", "npm", "pack", "--dry-run", "--json"] : ["pack", "--dry-run", "--json"];
  const { stdout } = await execFileAsync(npmBin, npmArgs, { cwd: ROOT, maxBuffer: 4 * 1024 * 1024 });
  const packInfo = JSON.parse(stdout)[0];
  assert.ok(packInfo.size > 0 && packInfo.size < 20 * 1024 * 1024, `Tarball size ${packInfo.size} exceeds 20 MB budget`);
  const packagedPaths = new Set(packInfo.files.map((file) => file.path));
  for (const topic of listGuideTopics()) {
    assert.ok(packagedPaths.has(`assets/guides/${topic.id}.md`), `Missing bundled guide assets/guides/${topic.id}.md`);
  }
  return { tarballBytes: packInfo.size, unpackedBytes: packInfo.unpackedSize, fileCount: packInfo.entryCount };
}

async function main() {
  await rm(OUT_DIR, { recursive: true, force: true });
  await mkdir(OUT_DIR, { recursive: true });
  const guideCheck = await verifyGuidesAndRecipes();
  const critiqueCheck = await verifyAllNineCritiqueCodes();
  await verifyImageScrimContrastCases();
  await verifyCliCommands();
  const benchV2 = await runBenchmarkV2({ durationSec: 3, width: 721, height: 1281, fps: 30 });
  assert.equal(benchV2.config.width % 2, 0);
  assert.equal(benchV2.config.height % 2, 0);
  assert.equal(benchV2.coldRun.pixelFormat, "yuv420p");
  assert.equal(benchV2.coldRun.hasAudio, true);
  assert.equal(benchV2.step3OnlyEditRun.step2CacheHit, true);
  assert.equal(benchV2.step3OnlyEditRun.pass1RenderedFrames, 0);
  assert.ok(benchV2.coldToStep3Speedup > 1.0);
  const packBudget = await verifyNpmPackBudget();
  const report = { ok: true, guideCheck, critiqueCheck, benchV2, packBudget };
  await writeFile(REPORT_PATH, JSON.stringify(report, null, 2), "utf8");
  console.log(JSON.stringify({
    ok: true,
    guideTopics: guideCheck.topicCount,
    recipesPassed: guideCheck.recipeResults.length,
    critiqueCodesVerified: critiqueCheck.triggeredCodes.length,
    benchV2ColdMs: benchV2.coldRun.wallMs,
    benchV2Step3EditMs: benchV2.step3OnlyEditRun.wallMs,
    benchV2Speedup: benchV2.coldToStep3Speedup,
    tarballMb: Number((packBudget.tarballBytes / (1024 * 1024)).toFixed(2)),
    reportPath: REPORT_PATH,
  }, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
