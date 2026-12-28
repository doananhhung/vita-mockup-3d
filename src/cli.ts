#!/usr/bin/env node
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  alignVoiceWithAudioFallback,
  analyzeAppDeep,
  analyzeAppRecording,
  analyzeReferenceVideo,
  analyzeVoiceAudio,
  auditRenderedVideo,
  buildTimelineSummary,
  cleanOpaqueLogo,
  compareVideos,
  composeFromApp,
  composeSceneBlueprint,
  critiqueScene,
  DEFAULT_DEVICE_ID,
  diffScenes,
  distributeTextAcrossVoiceBeats,
  getCompactSchemaReference,
  inspectMedia,
  listDevices,
  listEnvPresets,
  listGuideTopics,
  listLightingPresets,
  listMotionPresets,
  listPacingBlueprints,
  listRecipeTemplates,
  listStoryGrammars,
  listThemePresets,
  listTypographyPresets,
  normalizeScene,
  preflight,
  probeSceneFrame,
  readGuideTopic,
  renderContactSheet,
  renderPreview,
  renderVideo,
  resolveAdaptiveStoryAxes,
  runBenchmark,
  runBenchmarkV2,
  safeZonePresetSchema,
  validateSceneAny,
  type AnySceneConfig,
  type AspectRatioId,
  type CameraPackId,
  type FxPackId,
  type NarrativeArcId,
  type PacingBlueprintId,
  type SafeZonePresetId,
  type SchemaSectionId,
  type StoryStyleId,
  type TextPackId,
  type ThemePresetId,
} from "./index.js";
import { probeImageUvGrid } from "./visual.js";

function parseFlag(args: string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  if (idx < 0) return undefined;
  const value = args[idx + 1];
  if (value === undefined || value.trim() === "" || value.startsWith("--")) {
    throw new Error(`Missing value for flag ${flag}`);
  }
  return value;
}

function parseFiniteNumberFlag(args: string[], flag: string): number | undefined {
  const raw = parseFlag(args, flag);
  if (raw === undefined) return undefined;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) {
    throw new Error(`Invalid numeric value for ${flag}: "${raw}"`);
  }
  return parsed;
}

function parseSafeZoneFlag(args: string[]): SafeZonePresetId | undefined {
  const raw = parseFlag(args, "--safe-zone");
  if (raw === undefined) return undefined;
  return safeZonePresetSchema.parse(raw);
}

function findPositionalArg(args: string[], valueFlags: ReadonlySet<string>): string | undefined {
  for (let i = 0; i < args.length; i++) {
    const token = args[i]!;
    if (valueFlags.has(token)) {
      i += 1;
      continue;
    }
    if (!token.startsWith("--")) return token;
  }
  return undefined;
}

async function readAndValidateScene(sceneFile: string): Promise<AnySceneConfig> {
  const raw = JSON.parse(await readFile(sceneFile, "utf8")) as unknown;
  return validateSceneAny(raw);
}

async function handlePreflight(rest: string[]): Promise<void> {
  const report = await preflight(parseFlag(rest, "--device") ?? DEFAULT_DEVICE_ID);
  console.log(
    JSON.stringify(
      {
        ...report,
        guideHint: "If bash stdout truncates around 4KB, copy node_modules/vita-mockup-3d/AGENT_GUIDE.md to guide.md and read it with your file-read tool instead of cat.",
        nextStep: "Run `vita-mockup-3d schema` and `grammars` to inspect all framing, camera, transition, and micro-FX primitives, `inspect` on every input (cinemaRecommendation + logo hygiene), `clean-logo` for opaque logo cards, `analyze-app <clip.mp4> --deep`, design shots freely around the brand's actual UI and visual identity (or use `compose-from-app` as an optional scaffold), `analyze-voice <audio>` or standalone `align-voice --audio vo.mp3 --text \"...\" --out align.json`, `validate --critique --strict`, `render`, and `audit-render`.",
      },
      null,
      2,
    ),
  );
  if (!report.ok) process.exitCode = 1;
}

async function handleDevices(): Promise<void> {
  const [devices, envPresets] = await Promise.all([listDevices(), listEnvPresets()]);
  console.log(
    JSON.stringify(
      {
        defaultDeviceId: DEFAULT_DEVICE_ID,
        devices,
        envPresets,
        lightingPresets: listLightingPresets().map((preset) => ({
          id: preset.id,
          displayName: preset.displayName,
        })),
        motionPresets: listMotionPresets(),
        typographyPresets: listTypographyPresets().map((preset) => ({
          id: preset.id,
          displayName: preset.displayName,
        })),
        themes: listThemePresets().map((t) => ({ id: t.id, displayName: t.displayName })),
        blueprints: listPacingBlueprints(),
        recipes: listRecipeTemplates(),
        storyGrammars: listStoryGrammars(),
        guideTopics: listGuideTopics().map((topic) => topic.id),
        safeZonePresets: ["none", "tiktok", "reels", "shorts"],
      },
      null,
      2,
    ),
  );
}

async function handleInspect(rest: string[]): Promise<void> {
  const target = rest[0];
  if (!target) throw new Error("Usage: vita-mockup-3d inspect <media-file>");
  console.log(JSON.stringify(await inspectMedia(target), null, 2));
}

async function handleSchema(rest: string[]): Promise<void> {
  const section = (rest.find((arg) => !arg.startsWith("--")) ?? "all") as SchemaSectionId;
  console.log(getCompactSchemaReference(section));
}

async function handleGuide(rest: string[]): Promise<void> {
  const wantJson = rest.includes("--json");
  const topicArg = rest.find((arg) => !arg.startsWith("--"));
  if (!topicArg) {
    const topics = listGuideTopics();
    if (wantJson) {
      console.log(JSON.stringify({ topics }, null, 2));
      return;
    }
    for (const item of topics) {
      console.log(`- ${item.id}: ${item.title} (${item.summary})`);
    }
    return;
  }
  const guide = await readGuideTopic(topicArg);
  if (wantJson) {
    console.log(JSON.stringify(guide, null, 2));
  } else {
    console.log(guide.markdown);
  }
}

const CRITIQUE_VALUE_FLAGS: ReadonlySet<string> = new Set(["--safe-zone"]);

async function handleCritique(rest: string[]): Promise<void> {
  const target = findPositionalArg(rest, CRITIQUE_VALUE_FLAGS);
  if (!target) throw new Error("Usage: vita-mockup-3d critique <scene.json> [--safe-zone none|tiktok|reels|shorts] [--strict]");
  const scene = await readAndValidateScene(target);
  const safeZone = parseSafeZoneFlag(rest);
  const report = await critiqueScene({ scene, ...(safeZone ? { safeZone } : {}) });
  console.log(JSON.stringify(report, null, 2));
  if (!report.ok || (rest.includes("--strict") && report.warningCount > 0)) {
    process.exitCode = 1;
  }
}

async function handleValidate(rest: string[]): Promise<void> {
  const target = findPositionalArg(rest, CRITIQUE_VALUE_FLAGS);
  if (!target) throw new Error("Usage: vita-mockup-3d validate <scene.json> [--critique] [--safe-zone none|tiktok|reels|shorts] [--strict]");
  const valid = await readAndValidateScene(target);
  const timelineSummary = buildTimelineSummary(normalizeScene(valid));
  if (rest.includes("--critique")) {
    const safeZone = parseSafeZoneFlag(rest);
    const critique = await critiqueScene({ scene: valid, ...(safeZone ? { safeZone } : {}) });
    console.log(JSON.stringify({ ok: critique.ok, schemaVersion: valid.schemaVersion, timelineSummary, critique }, null, 2));
    if (!critique.ok || (rest.includes("--strict") && critique.warningCount > 0)) {
      process.exitCode = 1;
    }
    return;
  }
  console.log(JSON.stringify({ ok: true, schemaVersion: valid.schemaVersion, timelineSummary, scene: valid }, null, 2));
}

async function handlePreview(rest: string[]): Promise<void> {
  const sceneFile = parseFlag(rest, "--scene");
  const outFile = parseFlag(rest, "--out");
  if (!sceneFile || !outFile) {
    throw new Error(
      "Usage: vita-mockup-3d preview --scene <scene.json> --out <preview.png> [--progress 0.5 | --frame N] [--transparent true|false] [--draft] [--safe-zone none|tiktok|reels|shorts]",
    );
  }
  const scene = await readAndValidateScene(sceneFile);
  const progress = parseFiniteNumberFlag(rest, "--progress");
  const frameIndex = parseFiniteNumberFlag(rest, "--frame");
  const transparentRaw = parseFlag(rest, "--transparent");
  const safeZone = parseSafeZoneFlag(rest);
  const previewResult = await renderPreview({
    scene,
    outputPath: outFile,
    transparent: transparentRaw !== undefined ? transparentRaw !== "false" : true,
    draft: rest.includes("--draft"),
    ...(safeZone ? { safeZone } : {}),
    ...(frameIndex !== undefined ? { frameIndex } : { progress: progress ?? 0.5 }),
  });
  console.log(JSON.stringify(previewResult, null, 2));
}

async function handleContactSheet(rest: string[]): Promise<void> {
  const sceneFile = parseFlag(rest, "--scene");
  const outFile = parseFlag(rest, "--out");
  if (!sceneFile || !outFile) {
    throw new Error(
      "Usage: vita-mockup-3d contact-sheet --scene <scene.json> --out <sheet.png> [--cols 3] [--rows 3] [--cell-width 360] [--safe-zone none|tiktok|reels|shorts]",
    );
  }
  const scene = await readAndValidateScene(sceneFile);
  const cols = parseFiniteNumberFlag(rest, "--cols");
  const rows = parseFiniteNumberFlag(rest, "--rows");
  const cellWidth = parseFiniteNumberFlag(rest, "--cell-width");
  const safeZone = parseSafeZoneFlag(rest);
  const sheetResult = await renderContactSheet({
    scene,
    outputPath: outFile,
    ...(cols !== undefined ? { cols } : {}),
    ...(rows !== undefined ? { rows } : {}),
    ...(cellWidth !== undefined ? { cellWidth } : {}),
    ...(safeZone ? { safeZone } : {}),
  });
  console.log(
    JSON.stringify(
      {
        ...sheetResult,
        nextStep: "Inspect this contact sheet visually; use `vita-mockup-3d probe --scene <f> --time <sec> --out probe.png` for 1-frame Full HD coordinate inspection before `render`.",
      },
      null,
      2,
    ),
  );
}

async function handleRender(rest: string[]): Promise<void> {
  const sceneFile = parseFlag(rest, "--scene");
  const outFile = parseFlag(rest, "--out");
  if (!sceneFile || !outFile) {
    throw new Error("Usage: vita-mockup-3d render --scene <scene.json> --out <output.mp4> [--cache-dir <dir>] [--draft] [--skip-critique]");
  }
  const scene = await readAndValidateScene(sceneFile);
  const isDraft = rest.includes("--draft");
  if (!isDraft && !rest.includes("--skip-critique")) {
    const critique = await critiqueScene({ scene });
    if (!critique.ok) {
      console.log(
        JSON.stringify(
          {
            ok: false,
            blockedByCritique: true,
            critique,
            nextStep: "Fix critique errors above (check suggestedFix), or re-run with --skip-critique to override.",
          },
          null,
          2,
        ),
      );
      process.exitCode = 1;
      return;
    }
  }
  const cacheDir = parseFlag(rest, "--cache-dir");
  const renderResult = await renderVideo({
    scene,
    outputPath: outFile,
    draft: isDraft,
    ...(cacheDir ? { cacheDir } : {}),
  });
  console.log(
    JSON.stringify(
      {
        ...renderResult,
        nextStep: "Verify final frames with `probe` or side-by-side `compare <a.mp4> <b.mp4> --out cmp.png --diff-mask` before finalizing.",
      },
      null,
      2,
    ),
  );
}

async function handleAnalyzeApp(rest: string[]): Promise<void> {
  const valueFlags = new Set([
    "--out",
    "--heatmap",
    "--threshold",
    "--min-shot",
    "--max-scenes",
    "--cell-width",
    "--interval",
    "--grid-cols",
    "--grid-rows",
    "--max-tiles",
  ]);
  const videoPath = findPositionalArg(rest, valueFlags);
  if (!videoPath) {
    throw new Error(
      "Usage: vita-mockup-3d analyze-app <clip.mp4> [--deep [--heatmap <out.png>] [--interval 0.25] [--grid-cols 16] [--grid-rows 28] [--max-tiles 24]] [--out <storyboard.png>] [--threshold 8] [--min-shot 0.6] [--max-scenes 12] [--cell-width 200]",
    );
  }
  const cellWidth = parseFiniteNumberFlag(rest, "--cell-width");
  if (rest.includes("--deep")) {
    const outHeatmapPath = parseFlag(rest, "--heatmap") ?? parseFlag(rest, "--out");
    const sampleIntervalSec = parseFiniteNumberFlag(rest, "--interval");
    const gridCols = parseFiniteNumberFlag(rest, "--grid-cols");
    const gridRows = parseFiniteNumberFlag(rest, "--grid-rows");
    const maxHeatmapTiles = parseFiniteNumberFlag(rest, "--max-tiles");
    const report = await analyzeAppDeep({
      videoPath,
      ...(outHeatmapPath ? { outHeatmapPath } : {}),
      ...(sampleIntervalSec !== undefined ? { sampleIntervalSec } : {}),
      ...(gridCols !== undefined ? { gridCols } : {}),
      ...(gridRows !== undefined ? { gridRows } : {}),
      ...(cellWidth !== undefined ? { heatmapCellWidth: cellWidth } : {}),
      ...(maxHeatmapTiles !== undefined ? { maxHeatmapTiles } : {}),
    });
    console.log(JSON.stringify(report, null, 2));
    return;
  }
  const outStoryboardPath = parseFlag(rest, "--out");
  const sceneThreshold = parseFiniteNumberFlag(rest, "--threshold");
  const minShotSec = parseFiniteNumberFlag(rest, "--min-shot");
  const maxScenes = parseFiniteNumberFlag(rest, "--max-scenes");
  const report = await analyzeAppRecording({
    videoPath,
    ...(outStoryboardPath ? { outStoryboardPath } : {}),
    ...(sceneThreshold !== undefined ? { sceneThreshold } : {}),
    ...(minShotSec !== undefined ? { minShotSec } : {}),
    ...(maxScenes !== undefined ? { maxScenes } : {}),
    ...(cellWidth !== undefined ? { cellWidth } : {}),
  });
  console.log(JSON.stringify(report, null, 2));
}

async function handleAnalyzeRef(rest: string[]): Promise<void> {
  const valueFlags = new Set(["--out", "--threshold", "--min-shot", "--max-scenes", "--cell-width"]);
  const videoPath = findPositionalArg(rest, valueFlags);
  if (!videoPath) {
    throw new Error("Usage: vita-mockup-3d analyze-ref <ref.mp4> [--out <storyboard.png>] [--threshold 12] [--max-scenes 16]");
  }
  const outStoryboardPath = parseFlag(rest, "--out");
  const sceneThreshold = parseFiniteNumberFlag(rest, "--threshold");
  const minShotSec = parseFiniteNumberFlag(rest, "--min-shot");
  const maxScenes = parseFiniteNumberFlag(rest, "--max-scenes");
  const cellWidth = parseFiniteNumberFlag(rest, "--cell-width");
  const report = await analyzeReferenceVideo({
    videoPath,
    ...(outStoryboardPath ? { outStoryboardPath } : {}),
    ...(sceneThreshold !== undefined ? { sceneThreshold } : {}),
    ...(minShotSec !== undefined ? { minShotSec } : {}),
    ...(maxScenes !== undefined ? { maxScenes } : {}),
    ...(cellWidth !== undefined ? { cellWidth } : {}),
  });
  console.log(JSON.stringify(report, null, 2));
}

async function handleCompare(rest: string[]): Promise<void> {
  const valueFlags = new Set(["--out", "--times", "--samples", "--cell-width", "--left-label", "--right-label"]);
  const positionals: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const tok = rest[i]!;
    if (valueFlags.has(tok)) {
      i += 1;
      continue;
    }
    if (!tok.startsWith("--")) positionals.push(tok);
  }
  const [leftPath, rightPath] = positionals;
  const outputPath = parseFlag(rest, "--out");
  if (!leftPath || !rightPath || !outputPath) {
    throw new Error("Usage: vita-mockup-3d compare <a.mp4> <b.mp4> --out <grid.png> [--times 0.25,2.2] [--samples 6] [--diff-mask]");
  }
  const timesRaw = parseFlag(rest, "--times");
  const timesSec = timesRaw ? timesRaw.split(",").map((s) => Number(s.trim())).filter((n) => Number.isFinite(n)) : undefined;
  const sampleCount = parseFiniteNumberFlag(rest, "--samples");
  const cellWidth = parseFiniteNumberFlag(rest, "--cell-width");
  const leftLabel = parseFlag(rest, "--left-label");
  const rightLabel = parseFlag(rest, "--right-label");
  const report = await compareVideos({
    leftPath, rightPath, outputPath,
    ...(timesSec && timesSec.length > 0 ? { timesSec } : {}),
    ...(sampleCount !== undefined ? { sampleCount } : {}),
    ...(cellWidth !== undefined ? { cellWidth } : {}),
    diffMask: rest.includes("--diff-mask"),
    ...(leftLabel ? { leftLabel } : {}),
    ...(rightLabel ? { rightLabel } : {}),
  });
  console.log(JSON.stringify(report, null, 2));
}

async function handleProbe(rest: string[]): Promise<void> {
  const imageFile = parseFlag(rest, "--image");
  const sceneFile = parseFlag(rest, "--scene");
  const outputPath = parseFlag(rest, "--out");
  const uvGrid = rest.includes("--uv-grid");
  if (imageFile) {
    if (!outputPath) {
      throw new Error("Usage: vita-mockup-3d probe --image <screen.png> --uv-grid --out <out.png>");
    }
    const report = await probeImageUvGrid({
      imagePath: imageFile,
      outputPath,
      uvGrid: uvGrid || !rest.includes("--no-uv-grid"),
    });
    console.log(JSON.stringify(report, null, 2));
    return;
  }
  if (!sceneFile || !outputPath) {
    throw new Error(
      "Usage: vita-mockup-3d probe (--scene <s.json> [--time 10.6 | --shot <id>] [--uv-grid] [--no-grid] [--no-boxes] [--draft] | --image <screen.png> --uv-grid) --out <probe.png>",
    );
  }
  const scene = await readAndValidateScene(sceneFile);
  const timeSec = parseFiniteNumberFlag(rest, "--time");
  const shotId = parseFlag(rest, "--shot");
  const safeZone = parseSafeZoneFlag(rest);
  const report = await probeSceneFrame({
    scene, outputPath,
    ...(timeSec !== undefined ? { timeSec } : {}),
    ...(shotId ? { shotId } : {}),
    grid: !rest.includes("--no-grid"),
    boxes: !rest.includes("--no-boxes"),
    ...(uvGrid ? { uvGrid: true } : {}),
    ...(safeZone ? { safeZone } : {}),
    draft: rest.includes("--draft"),
  });
  console.log(JSON.stringify(report, null, 2));
}

const ANALYZE_VOICE_VALUE_FLAGS: ReadonlySet<string> = new Set(["--noise-db", "--min-silence", "--pad"]);

async function handleAnalyzeVoice(rest: string[]): Promise<void> {
  const audioPath = findPositionalArg(rest, ANALYZE_VOICE_VALUE_FLAGS);
  if (!audioPath) {
    throw new Error("Usage: vita-mockup-3d analyze-voice <audio> [--noise-db -32] [--min-silence 0.25] [--pad 0.04]");
  }
  const noiseDb = parseFiniteNumberFlag(rest, "--noise-db");
  const minSilenceSec = parseFiniteNumberFlag(rest, "--min-silence");
  const paddingSec = parseFiniteNumberFlag(rest, "--pad");
  const report = await analyzeVoiceAudio(audioPath, {
    ...(noiseDb !== undefined ? { noiseDb } : {}),
    ...(minSilenceSec !== undefined ? { minSilenceSec } : {}),
    ...(paddingSec !== undefined ? { paddingSec } : {}),
  });
  console.log(JSON.stringify(report, null, 2));
}

async function resolveTextOrFile(textOrFile: string): Promise<string> {
  try {
    const info = await stat(textOrFile);
    if (info.isFile()) {
      return await readFile(textOrFile, "utf8");
    }
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code !== "ENOENT" && code !== "ENOTDIR" && code !== "ENAMETOOLONG" && code !== "EINVAL") {
      throw err;
    }
  }
  return textOrFile;
}

const ALIGN_VOICE_VALUE_FLAGS: ReadonlySet<string> = new Set(["--scene", "--out", "--transcript", "--audio", "--text"]);

async function handleAlignVoice(rest: string[]): Promise<void> {
  const transcriptFile = parseFlag(rest, "--transcript") ?? findPositionalArg(rest, ALIGN_VOICE_VALUE_FLAGS);
  const audioPath = parseFlag(rest, "--audio");
  const textArg = parseFlag(rest, "--text");
  const sceneFile = parseFlag(rest, "--scene");
  const outFile = parseFlag(rest, "--out");
  if (!transcriptFile && !audioPath) {
    throw new Error(
      "Usage: vita-mockup-3d align-voice [<transcript.json>] [--transcript <f>] [--audio <file>] [--text <text-or-file>] [--scene <scene.json>] [--out <out.json>]",
    );
  }
  let transcriptRaw: unknown;
  if (transcriptFile) {
    const rawContent = await readFile(transcriptFile, "utf8");
    try {
      transcriptRaw = JSON.parse(rawContent) as unknown;
    } catch (err) {
      if (!audioPath) {
        throw err;
      }
      transcriptRaw = rawContent;
    }
  }
  const plainText = textArg !== undefined ? await resolveTextOrFile(textArg) : undefined;

  // Standalone timing mode: returns phrase segments & distributed word timestamps without requiring --scene.
  if (!sceneFile) {
    if (!audioPath) {
      throw new Error("Standalone align-voice (without --scene) requires --audio <file> and --text <text-or-file>.");
    }
    const textFromTranscript =
      typeof transcriptRaw === "string"
        ? transcriptRaw
        : transcriptRaw && typeof transcriptRaw === "object" && "text" in transcriptRaw && typeof (transcriptRaw as { text?: unknown }).text === "string"
          ? (transcriptRaw as { text: string }).text
          : "";
    const resolvedText = (plainText ?? textFromTranscript).trim();
    if (!resolvedText) {
      throw new Error("Standalone align-voice requires non-empty --text <text-or-file> (or transcript text).");
    }
    const voiceBeats = await analyzeVoiceAudio(audioPath);
    const words = distributeTextAcrossVoiceBeats(resolvedText, voiceBeats.segments);
    const payload = {
      ok: true,
      alignmentSource: "audio_silencedetect" as const,
      audioPath: voiceBeats.audioPath,
      durationSec: voiceBeats.durationSec,
      segments: voiceBeats.segments,
      silences: voiceBeats.silences,
      wordCount: words.length,
      words,
    };
    if (outFile) {
      await mkdir(path.dirname(path.resolve(outFile)), { recursive: true });
      await writeFile(outFile, JSON.stringify(payload, null, 2), "utf8");
      console.log(JSON.stringify({ ...payload, outputPath: outFile }, null, 2));
      return;
    }
    console.log(JSON.stringify(payload, null, 2));
    return;
  }

  const sceneRaw = JSON.parse(await readFile(sceneFile, "utf8")) as unknown;
  const { updatedRawScene, report, alignmentSource, voiceBeats } = await alignVoiceWithAudioFallback({
    ...(transcriptRaw !== undefined ? { transcript: transcriptRaw } : {}),
    ...(audioPath ? { audioPath } : {}),
    ...(plainText !== undefined ? { plainText } : {}),
    scene: sceneRaw,
  });
  const payload = {
    ...report,
    alignmentSource,
    ...(voiceBeats ? { voiceBeats } : {}),
  };
  if (outFile) {
    await mkdir(path.dirname(path.resolve(outFile)), { recursive: true });
    await writeFile(outFile, JSON.stringify(updatedRawScene, null, 2), "utf8");
    console.log(JSON.stringify({ ...payload, outputPath: outFile }, null, 2));
    return;
  }
  console.log(JSON.stringify(payload, null, 2));
}

async function handleDiffScene(rest: string[]): Promise<void> {
  const positionals = rest.filter((t) => !t.startsWith("--"));
  const [beforeFile, afterFile] = positionals;
  if (!beforeFile || !afterFile) {
    throw new Error("Usage: vita-mockup-3d diff-scene <v1.json> <v2.json>");
  }
  const [beforeScene, afterScene] = await Promise.all([readAndValidateScene(beforeFile), readAndValidateScene(afterFile)]);
  console.log(JSON.stringify(diffScenes(beforeScene, afterScene), null, 2));
}

async function handleGrammars(): Promise<void> {
  console.log(JSON.stringify(listStoryGrammars(), null, 2));
}

function parseMultiFlag(args: string[], flag: string): string[] {
  const values: string[] = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] !== flag) continue;
    const value = args[i + 1];
    if (value === undefined || value.trim() === "" || value.startsWith("--")) {
      throw new Error(`Missing value for flag ${flag}`);
    }
    values.push(value);
    i += 1;
  }
  return values;
}

const COMPOSE_FROM_APP_VALUE_FLAGS: ReadonlySet<string> = new Set([
  "--style",
  "--camera-pack",
  "--text-pack",
  "--fx-pack",
  "--aspect",
  "--brand",
  "--cta",
  "--logo",
  "--diffusion-hook",
  "--footage-hook",
  "--footage-cutaway",
  "--footage-closing",
  "--narrative-arc",
  "--voiceover",
  "--bgm",
  "--safe-zone",
  "--fps",
  "--interval",
  "--out",
]);

async function handleComposeFromApp(rest: string[]): Promise<void> {
  const videoPath = findPositionalArg(rest, COMPOSE_FROM_APP_VALUE_FLAGS);
  if (!videoPath) {
    throw new Error(
      "Usage: vita-mockup-3d compose-from-app <clip.mp4> [--style kinetic_mobility|minimal_swiss|dark_neon_pulse|tactile_loupe|editorial_warm] [--camera-pack dynamic_whip|precision_dolly|isometric_editorial|cinema_macro] [--text-pack highlight_editorial|split_bold|pointer_annotated|minimal_kinetic] [--fx-pack diagonal_loupe|curtain_beacon|light_trace|whip_clean] [--narrative-arc auto|hook_demo_proof|pov_journey|problem_relief|editorial_montage|feature_escalation] [--aspect 9:16|4:5|1:1|16:9] [--brand <name>] [--cta <label>] [--logo <png>] [--footage-hook <mp4>] [--footage-cutaway <mp4>]... [--footage-closing <mp4>] [--voiceover <audio>] [--bgm <audio>] [--safe-zone none|tiktok|reels|shorts] [--fps 30] [--interval 0.25] [--out scene.json]",
    );
  }
  const style = parseFlag(rest, "--style") as StoryStyleId | undefined;
  const cameraPack = parseFlag(rest, "--camera-pack") as CameraPackId | undefined;
  const textPack = parseFlag(rest, "--text-pack") as TextPackId | undefined;
  const fxPack = parseFlag(rest, "--fx-pack") as FxPackId | undefined;
  const narrativeArc = parseFlag(rest, "--narrative-arc") as NarrativeArcId | undefined;
  const aspectRatio = parseFlag(rest, "--aspect") as AspectRatioId | undefined;
  const brand = parseFlag(rest, "--brand");
  const cta = parseFlag(rest, "--cta");
  const logoPath = parseFlag(rest, "--logo");
  const diffusionHookPath = parseFlag(rest, "--footage-hook") ?? parseFlag(rest, "--diffusion-hook");
  const diffusionCutawayPaths = parseMultiFlag(rest, "--footage-cutaway");
  const diffusionClosingPath = parseFlag(rest, "--footage-closing");
  const voiceoverPath = parseFlag(rest, "--voiceover");
  const bgmPath = parseFlag(rest, "--bgm");
  const safeZone = parseSafeZoneFlag(rest);
  const fps = parseFiniteNumberFlag(rest, "--fps");
  const sampleIntervalSec = parseFiniteNumberFlag(rest, "--interval");
  const outFile = parseFlag(rest, "--out");

  const uiMap = await analyzeAppDeep({
    videoPath,
    ...(sampleIntervalSec !== undefined ? { sampleIntervalSec } : {}),
  });
  const adaptiveAxes = resolveAdaptiveStoryAxes(uiMap);
  const resolvedStyle = style ?? adaptiveAxes.style;
  const resolvedCameraPack = cameraPack ?? adaptiveAxes.cameraPack;
  const resolvedTextPack = textPack ?? adaptiveAxes.textPack;
  const resolvedFxPack = fxPack ?? adaptiveAxes.fxPack;
  const scene = composeFromApp({
    uiMap,
    style: resolvedStyle,
    cameraPack: resolvedCameraPack,
    textPack: resolvedTextPack,
    fxPack: resolvedFxPack,
    ...(narrativeArc ? { narrativeArc } : {}),
    ...(aspectRatio ? { aspectRatio } : {}),
    ...(brand ? { brand } : {}),
    ...(cta ? { cta } : {}),
    ...(logoPath ? { logoPath } : {}),
    ...(diffusionHookPath ? { diffusionHookPath } : {}),
    ...(diffusionCutawayPaths.length > 0 ? { diffusionCutawayPaths } : {}),
    ...(diffusionClosingPath ? { diffusionClosingPath } : {}),
    ...(voiceoverPath ? { voiceoverPath } : {}),
    ...(bgmPath ? { bgmPath } : {}),
    ...(safeZone ? { safeZone } : {}),
    ...(fps !== undefined ? { fps } : {}),
  });

  const footageCount =
    (diffusionHookPath ? 1 : 0) + diffusionCutawayPaths.length + (diffusionClosingPath ? 1 : 0);
  const cinemaHint =
    footageCount === 0
      ? "No Diffusion footage clips attached. For agency-grade hybrid commercials, generate 2-4+ real AI video clips via generate_video (recompose landscape/low-res photos to 9:16 via generate_image first) and pass --footage-hook, --footage-cutaway, and --footage-closing."
      : undefined;

  if (outFile) {
    await mkdir(path.dirname(path.resolve(outFile)), { recursive: true });
    await writeFile(outFile, JSON.stringify(scene, null, 2), "utf8");
    console.log(
      JSON.stringify(
        {
          ok: true,
          outputPath: outFile,
          style: resolvedStyle,
          cameraPack: resolvedCameraPack,
          textPack: resolvedTextPack,
          fxPack: resolvedFxPack,
          narrativeArc: narrativeArc ?? "auto",
          footageClips: footageCount,
          aspectRatio: aspectRatio ?? "9:16",
          cleanStartSec: uiMap.cleanStartSec,
          cleanEndSec: uiMap.cleanEndSec,
          statusBarPatches: uiMap.detectedStatusBarArtifacts.length,
          shots: scene.shots.length,
          overlays: scene.overlays?.length ?? 0,
          ...(cinemaHint ? { cinemaHint } : {}),
        },
        null,
        2,
      ),
    );
    return;
  }
  console.log(JSON.stringify(scene, null, 2));
}

const CLEAN_LOGO_VALUE_FLAGS: ReadonlySet<string> = new Set(["--out", "--tolerance", "--min-width"]);

async function handleCleanLogo(rest: string[]): Promise<void> {
  const inputPath = findPositionalArg(rest, CLEAN_LOGO_VALUE_FLAGS);
  const outputPath = parseFlag(rest, "--out");
  if (!inputPath || !outputPath) {
    throw new Error("Usage: vita-mockup-3d clean-logo <in.png> --out <out.png> [--tolerance 32] [--min-width 1024]");
  }
  const tolerance = parseFiniteNumberFlag(rest, "--tolerance");
  const upscaleMinWidth = parseFiniteNumberFlag(rest, "--min-width");
  const stripInteriorHoles = rest.includes("--strip-holes");
  const result = await cleanOpaqueLogo(inputPath, outputPath, {
    ...(tolerance !== undefined ? { tolerance } : {}),
    ...(upscaleMinWidth !== undefined ? { upscaleMinWidth } : {}),
    ...(stripInteriorHoles ? { stripInteriorHoles: true } : {}),
  });
  console.log(JSON.stringify({ ok: true, ...result }, null, 2));
}

const AUDIT_RENDER_VALUE_FLAGS: ReadonlySet<string> = new Set(["--scene", "--out-grid", "--interval"]);

async function handleAuditRender(rest: string[]): Promise<void> {
  const videoPath = findPositionalArg(rest, AUDIT_RENDER_VALUE_FLAGS);
  if (!videoPath) {
    throw new Error("Usage: vita-mockup-3d audit-render <video.mp4> [--scene <scene.json>] [--out-grid <grid.png>] [--interval 1.0]");
  }
  const scenePath = parseFlag(rest, "--scene");
  const outGridPath = parseFlag(rest, "--out-grid");
  const sampleIntervalSec = parseFiniteNumberFlag(rest, "--interval");
  const report = await auditRenderedVideo({
    videoPath,
    ...(scenePath ? { scenePath } : {}),
    ...(outGridPath ? { outGridPath } : {}),
    ...(sampleIntervalSec !== undefined ? { sampleIntervalSec } : {}),
  });
  console.log(JSON.stringify(report, null, 2));
  if (!report.ok) {
    process.exitCode = 1;
  }
}

async function handleCompose(rest: string[]): Promise<void> {
  const theme = (parseFlag(rest, "--theme") ?? "apple_light") as ThemePresetId;
  const blueprint = (parseFlag(rest, "--blueprint") ?? "launch_multi_act") as PacingBlueprintId;
  const aspectRatio = (parseFlag(rest, "--aspect") ?? "9:16") as AspectRatioId;
  const safeZone = parseSafeZoneFlag(rest);
  const outFile = parseFlag(rest, "--out");
  const scene = composeSceneBlueprint({ theme, blueprint, aspectRatio, ...(safeZone ? { safeZone } : {}) });
  if (outFile) {
    await writeFile(outFile, JSON.stringify(scene, null, 2), "utf8");
    console.log(JSON.stringify({ ok: true, outputPath: outFile, theme, blueprint, aspectRatio, shots: scene.shots.length }, null, 2));
    return;
  }
  console.log(JSON.stringify(scene, null, 2));
}

async function handleBench(rest: string[]): Promise<void> {
  const durationSec = parseFiniteNumberFlag(rest, "--duration");
  const fps = parseFiniteNumberFlag(rest, "--fps");
  const width = parseFiniteNumberFlag(rest, "--width");
  const height = parseFiniteNumberFlag(rest, "--height");
  const workDir = parseFlag(rest, "--out-dir");
  if (rest.includes("--v2")) {
    const benchV2 = await runBenchmarkV2({
      ...(durationSec !== undefined ? { durationSec } : {}),
      ...(fps !== undefined ? { fps } : {}),
      ...(width !== undefined ? { width } : {}),
      ...(height !== undefined ? { height } : {}),
      ...(workDir !== undefined ? { workDir } : {}),
      keepArtifacts: rest.includes("--keep") || workDir !== undefined,
    });
    console.log(JSON.stringify(benchV2, null, 2));
    return;
  }
  const clipAPath = parseFlag(rest, "--clip-a");
  const clipBPath = parseFlag(rest, "--clip-b");
  const benchResult = await runBenchmark({
    ...(durationSec !== undefined ? { durationSec } : {}),
    ...(fps !== undefined ? { fps } : {}),
    ...(width !== undefined ? { width } : {}),
    ...(height !== undefined ? { height } : {}),
    ...(clipAPath !== undefined ? { clipAPath } : {}),
    ...(clipBPath !== undefined ? { clipBPath } : {}),
    ...(workDir !== undefined ? { workDir } : {}),
    keepArtifacts: rest.includes("--keep") || workDir !== undefined,
    anisoAb: rest.includes("--aniso-ab"),
  });
  console.log(JSON.stringify(benchResult, null, 2));
}

async function main(): Promise<void> {
  const [command, ...rest] = process.argv.slice(2);
  switch (command) {
    case "preflight":
      return handlePreflight(rest);
    case "devices":
      return handleDevices();
    case "guide":
      return handleGuide(rest);
    case "schema":
      return handleSchema(rest);
    case "inspect":
      return handleInspect(rest);
    case "validate":
      return handleValidate(rest);
    case "critique":
      return handleCritique(rest);
    case "preview":
      return handlePreview(rest);
    case "contact-sheet":
      return handleContactSheet(rest);
    case "render":
      return handleRender(rest);
    case "analyze-app":
      return handleAnalyzeApp(rest);
    case "analyze-ref":
      return handleAnalyzeRef(rest);
    case "compare":
      return handleCompare(rest);
    case "probe":
      return handleProbe(rest);
    case "analyze-voice":
      return handleAnalyzeVoice(rest);
    case "align-voice":
      return handleAlignVoice(rest);
    case "diff-scene":
      return handleDiffScene(rest);
    case "grammars":
      return handleGrammars();
    case "compose-from-app":
      return handleComposeFromApp(rest);
    case "clean-logo":
      return handleCleanLogo(rest);
    case "audit-render":
      return handleAuditRender(rest);
    case "compose":
      return handleCompose(rest);
    case "bench":
      return handleBench(rest);
    default:
      console.error(
        "Commands: preflight | schema [scene|shot|overlay|audio] | devices | grammars | guide [topic] [--json] | analyze-app <clip.mp4> [--deep [--heatmap <png>]] [--out <png>] | compose-from-app <clip.mp4> [--style ...] [--camera-pack ...] [--text-pack ...] [--fx-pack ...] [--narrative-arc ...] [--footage-hook <mp4>] [--footage-cutaway <mp4>]... [--footage-closing <mp4>] [--aspect ...] [--brand ...] [--cta ...] [--out <f>] | clean-logo <in.png> --out <out.png> [--tolerance 32] [--min-width 512] | audit-render <video.mp4> [--scene <f>] [--out-grid <png>] [--interval 1.0] | analyze-ref <ref.mp4> [--out <png>] | compose [--theme ...] [--blueprint ...] [--aspect ...] [--out <f>] | inspect <file> | compare <a.mp4> <b.mp4> --out <png> [--times ...] [--diff-mask] | probe (--scene <f> [--time N | --shot id] [--uv-grid] | --image <png> --uv-grid) --out <png> | analyze-voice <audio> [--noise-db -32] [--min-silence 0.25] [--pad 0.04] | align-voice [<transcript.json>] [--transcript <f>] [--audio <file>] [--text <text-or-file>] --scene <f> [--out <f>] | diff-scene <v1.json> <v2.json> | validate <scene.json> [--critique] | critique <scene.json> | preview --scene <f> --out <png> | contact-sheet --scene <f> --out <png> | render --scene <f> --out <mp4> [--draft] [--skip-critique] | bench [--v2]",
      );
      process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
});
