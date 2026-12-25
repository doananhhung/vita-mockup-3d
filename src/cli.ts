#!/usr/bin/env node
import { readFile, writeFile } from "node:fs/promises";
import { publishOutput } from "./media/publish.js";
import { describeUnknownName } from "./scene/suggest.js";
import {
  analyzeRecording,
  analyzeReferenceVideo,
  APPROVAL_PARTS,
  approveScene,
  compareVideos,
  compareWithApproval,
  composeSceneBlueprint,
  confirmRecordings,
  critiqueScene,
  cutOut,
  DEFAULT_DEVICE_ID,
  diffScenes,
  getCompactSchemaReference,
  hashRecording,
  inspectMedia,
  isApproval,
  listDevices,
  listEnvPresets,
  listGuideTopics,
  listLightingPresets,
  listMotionPresets,
  listPacingBlueprints,
  listRecipeTemplates,
  listThemePresets,
  listTypographyPresets,
  parseApprovalParts,
  preflight,
  probeSceneFrame,
  readGuideTopic,
  renderContactSheet,
  renderPreview,
  renderVideo,
  reviewMoments,
  runBenchmark,
  runBenchmarkV2,
  safeZonePresetSchema,
  swapRecording,
  validateSceneAny,
  type AnySceneConfig,
  type AspectRatioId,
  type CritiqueIssue,
  type PacingBlueprintId,
  type SafeZonePresetId,
  type SchemaSectionId,
  type ThemePresetId,
} from "./index.js";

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
    throw new Error(`${flag} must be a number, got "${raw}".`);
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

interface CommandSpec {
  usage: string;
  /** Options that take an argument. */
  values?: string[];
  /** Options of `values` whose argument must be a number. */
  numbers?: string[];
  /** Options of `values` with a fixed set of arguments. */
  choices?: Record<string, readonly string[]>;
  /** Options of `values` that may also be given bare, meaning this argument. */
  bare?: Record<string, string>;
  /** Options that take none. */
  switches?: string[];
  positionals?: number;
}

const SAFE_ZONES = safeZonePresetSchema.options;
const SAFE_ZONE_USAGE = `[--safe-zone ${SAFE_ZONES.join("|")}]`;

const COMMANDS: Record<string, CommandSpec> = {
  preflight: { usage: "preflight [--device <id>]", values: ["--device"] },
  devices: { usage: "devices" },
  guide: { usage: "guide [topic] [--json]", switches: ["--json"], positionals: 1 },
  compose: {
    usage: `compose [--theme <id>] [--blueprint <id>] [--aspect 9:16|1:1|4:5|16:9] [--clip <recording>] [--wide-clip <landscape recording>] [--device <id>] ${SAFE_ZONE_USAGE} [--out <scene.json>] [--overwrite]`,
    values: ["--theme", "--blueprint", "--aspect", "--clip", "--wide-clip", "--device", "--safe-zone", "--out"],
    choices: {
      "--theme": listThemePresets().map((theme) => theme.id),
      "--blueprint": listPacingBlueprints().map((blueprint) => blueprint.id),
      "--aspect": ["9:16", "1:1", "4:5", "16:9"],
      "--safe-zone": SAFE_ZONES,
    },
    switches: ["--overwrite"],
  },
  inspect: { usage: "inspect <media-file>", positionals: 1 },
  cutout: {
    usage: "cutout <recording> --rect <x,y,width,height> --out <card.png> [--time N] [--radius N] [--overwrite]",
    values: ["--rect", "--out", "--time", "--radius"],
    numbers: ["--time", "--radius"],
    switches: ["--overwrite"],
    positionals: 1,
  },
  "analyze-app": {
    usage: "analyze-app <recording> [--out <sheet.png>] [--max-events 20] [--cell-width N] [--overwrite]",
    values: ["--out", "--max-events", "--cell-width"],
    numbers: ["--max-events", "--cell-width"],
    switches: ["--overwrite"],
    positionals: 1,
  },
  moments: {
    usage: "moments <scene.json> [--out <sheet.png>] [--confirm --save <new-scene.json>] [--overwrite]",
    values: ["--out", "--save"],
    switches: ["--confirm", "--overwrite"],
    positionals: 1,
  },
  "swap-recording": {
    usage: "swap-recording <scene.json> --from <recording> --to <recording> --save <new-scene.json> [--out <sheet.png>] [--overwrite]",
    values: ["--from", "--to", "--save", "--out"],
    switches: ["--overwrite"],
    positionals: 1,
  },
  approve: {
    usage: "approve <scene.json> --save <approved.json> [--overwrite]",
    values: ["--save"],
    switches: ["--overwrite"],
    positionals: 1,
  },
  "analyze-ref": {
    usage: "analyze-ref <ref.mp4> [--out <storyboard.png>] [--threshold 12] [--min-shot N] [--max-scenes 16] [--cell-width N] [--overwrite]",
    values: ["--out", "--threshold", "--min-shot", "--max-scenes", "--cell-width"],
    numbers: ["--threshold", "--min-shot", "--max-scenes", "--cell-width"],
    switches: ["--overwrite"],
    positionals: 1,
  },
  compare: {
    usage: "compare <a.mp4> <b.mp4> --out <grid.png> [--times 0.25,2.2] [--samples 6] [--cell-width N] [--left-label <text>] [--right-label <text>] [--diff-mask] [--overwrite]",
    values: ["--out", "--times", "--samples", "--cell-width", "--left-label", "--right-label"],
    numbers: ["--samples", "--cell-width"],
    switches: ["--diff-mask", "--overwrite"],
    positionals: 2,
  },
  probe: {
    usage: `probe --scene <scene.json> --out <probe.png> [--time 10.6 | --shot <id>] ${SAFE_ZONE_USAGE} [--no-grid] [--no-boxes] [--draft] [--overwrite]`,
    values: ["--scene", "--out", "--time", "--shot", "--safe-zone"],
    numbers: ["--time"],
    choices: { "--safe-zone": SAFE_ZONES },
    switches: ["--no-grid", "--no-boxes", "--draft", "--overwrite"],
  },
  "diff-scene": {
    usage: `diff-scene <before.json|approved.json> <after.json> [--allow <${APPROVAL_PARTS.join("|")},...>]`,
    values: ["--allow"],
    positionals: 2,
  },
  validate: {
    usage: `validate <scene.json> [--critique] ${SAFE_ZONE_USAGE} [--strict]`,
    values: ["--safe-zone"],
    choices: { "--safe-zone": SAFE_ZONES },
    switches: ["--critique", "--strict"],
    positionals: 1,
  },
  critique: {
    usage: `critique <scene.json> ${SAFE_ZONE_USAGE} [--strict]`,
    values: ["--safe-zone"],
    choices: { "--safe-zone": SAFE_ZONES },
    switches: ["--strict"],
    positionals: 1,
  },
  preview: {
    usage: `preview --scene <scene.json> --out <preview.png> [--progress 0.5 | --frame N] [--transparent [true|false]] [--draft] ${SAFE_ZONE_USAGE} [--overwrite]`,
    values: ["--scene", "--out", "--progress", "--frame", "--transparent", "--safe-zone"],
    numbers: ["--progress", "--frame"],
    choices: { "--transparent": ["true", "false"], "--safe-zone": SAFE_ZONES },
    bare: { "--transparent": "true" },
    switches: ["--draft", "--overwrite"],
  },
  "contact-sheet": {
    usage: `contact-sheet --scene <scene.json> --out <sheet.png> [--cols 3] [--rows 3] [--cell-width 360] ${SAFE_ZONE_USAGE} [--overwrite]`,
    values: ["--scene", "--out", "--cols", "--rows", "--cell-width", "--safe-zone"],
    numbers: ["--cols", "--rows", "--cell-width"],
    choices: { "--safe-zone": SAFE_ZONES },
    switches: ["--overwrite"],
  },
  render: {
    usage: "render --scene <scene.json> --out <output.mp4|.mov|.mkv> [--cache-dir <dir>] [--draft] [--approved <approved.json> [--allow <parts>]] [--overwrite] [--skip-critique]",
    values: ["--scene", "--out", "--cache-dir", "--approved", "--allow"],
    switches: ["--draft", "--overwrite", "--skip-critique"],
  },
  schema: { usage: "schema [scene|shot|overlay|audio]", positionals: 1 },
  bench: {
    usage: "bench [--v2] [--duration 2] [--fps N] [--width N] [--height N] [--clip-a <f>] [--clip-b <f>] [--out-dir <dir>] [--keep] [--aniso-ab]",
    values: ["--duration", "--fps", "--width", "--height", "--clip-a", "--clip-b", "--out-dir"],
    numbers: ["--duration", "--fps", "--width", "--height"],
    switches: ["--v2", "--keep", "--aniso-ab"],
  },
};

const usage = (command: string): string => `Usage: vita-mockup-3d ${COMMANDS[command]!.usage}`;

/**
 * Rejects unknown, repeated or incomplete options instead of ignoring them. Returns the arguments
 * with bare options completed, which is what the command handlers read.
 */
function checkArgs(command: string, args: string[]): string[] {
  const spec = COMMANDS[command]!;
  const known = [...(spec.values ?? []), ...(spec.switches ?? [])];
  const seen = new Set<string>();
  const checked: string[] = [];
  let positionals = 0;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (known.includes(arg)) {
      if (seen.has(arg)) throw new Error(`Option ${arg} is given twice.`);
      seen.add(arg);
      checked.push(arg);
      if (!spec.values?.includes(arg)) continue;
      const next = args[i + 1];
      const given = next !== undefined && next.trim() !== "" && !next.startsWith("--");
      let value = given ? next : spec.bare?.[arg];
      if (value === undefined) throw new Error(`Missing value for flag ${arg}: ${arg} needs a value.`);
      if (given) i++;
      const choices = spec.choices?.[arg];
      if (choices) {
        const match = choices.find((choice) => choice.toLowerCase() === value!.toLowerCase());
        if (match === undefined) throw new Error(describeUnknownName(`${arg} value`, value, choices));
        value = match;
      }
      if (spec.numbers?.includes(arg) && !Number.isFinite(Number(value))) {
        throw new Error(`${arg} must be a number, got "${value}".`);
      }
      checked.push(value);
    } else if (arg.startsWith("-")) {
      throw new Error(
        known.length ? describeUnknownName("option", arg, known) : `"${command}" takes no options; got ${arg}.`,
      );
    } else {
      if (++positionals > (spec.positionals ?? 0)) throw new Error(`Unexpected argument "${arg}".`);
      checked.push(arg);
    }
  }
  return checked;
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
        nextStep: "Run `vita-mockup-3d schema` for compact JSON fields, `analyze-ref <ref.mp4>` if matching a reference, or `compose` to scaffold a scene.",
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
  if (!target) throw new Error(usage("inspect"));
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
  if (!target) throw new Error(usage("critique"));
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
  if (!target) throw new Error(usage("validate"));
  const valid = await readAndValidateScene(target);
  if (rest.includes("--critique")) {
    const safeZone = parseSafeZoneFlag(rest);
    const critique = await critiqueScene({ scene: valid, ...(safeZone ? { safeZone } : {}) });
    console.log(JSON.stringify({ ok: critique.ok, schemaVersion: valid.schemaVersion, critique }, null, 2));
    if (!critique.ok || (rest.includes("--strict") && critique.warningCount > 0)) {
      process.exitCode = 1;
    }
    return;
  }
  console.log(JSON.stringify({ ok: true, schemaVersion: valid.schemaVersion, scene: valid }, null, 2));
}

async function handlePreview(rest: string[]): Promise<void> {
  const sceneFile = parseFlag(rest, "--scene");
  const outFile = parseFlag(rest, "--out");
  if (!sceneFile || !outFile) {
    throw new Error(
      usage("preview"),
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
    overwrite: rest.includes("--overwrite"),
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
      usage("contact-sheet"),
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
    overwrite: rest.includes("--overwrite"),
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

async function writeScene(file: string, scene: unknown, overwrite: boolean, inputs: string[]): Promise<void> {
  await publishOutput(file, overwrite, inputs, (tempPath) => writeFile(tempPath, JSON.stringify(scene, null, 2), "utf8"));
}

const allowedParts = (rest: string[]) => parseApprovalParts((parseFlag(rest, "--allow") ?? "").split(",").map((part) => part.trim()).filter(Boolean));

async function readApproval(file: string) {
  const value = JSON.parse(await readFile(file, "utf8")) as unknown;
  if (!isApproval(value)) throw new Error(`"${file}" is not an approval. Make one with approve <scene.json> --save <approved.json>.`);
  return value;
}

async function handleAnalyzeApp(rest: string[]): Promise<void> {
  const videoPath = rest[0];
  if (!videoPath || videoPath.startsWith("--")) throw new Error(usage("analyze-app"));
  const result = await analyzeRecording({
    videoPath, outputPath: parseFlag(rest, "--out"), maxEvents: parseFiniteNumberFlag(rest, "--max-events"),
    cellWidth: parseFiniteNumberFlag(rest, "--cell-width"), overwrite: rest.includes("--overwrite"),
  });
  console.log(JSON.stringify({
    ok: true, sha256: await hashRecording(videoPath), ...result,
    nextStep: "These are changes of the picture, not their meaning. Look at the sheet, then write the action and its result into recordings of the scene.",
  }, null, 2));
}

async function handleMoments(rest: string[]): Promise<void> {
  const sceneFile = rest[0];
  const saveFile = parseFlag(rest, "--save");
  if (!sceneFile || sceneFile.startsWith("--") || rest.includes("--confirm") !== (saveFile !== undefined)) throw new Error(usage("moments"));
  const given = await readAndValidateScene(sceneFile);
  const overwrite = rest.includes("--overwrite");
  const scene = saveFile ? await confirmRecordings(given) : given;
  const report = await reviewMoments({ scene, outputPath: parseFlag(rest, "--out"), overwrite });
  if (saveFile) await writeScene(saveFile, scene, overwrite, [sceneFile]);
  const ok = report.issues.length === 0;
  console.log(JSON.stringify({ ok, ...report, ...(saveFile ? { savedScene: saveFile } : {}) }, null, 2));
  if (!ok) process.exitCode = 1;
}

async function handleSwapRecording(rest: string[]): Promise<void> {
  const sceneFile = rest[0];
  const [fromPath, toPath, saveFile, outputPath] = ["--from", "--to", "--save", "--out"].map((flag) => parseFlag(rest, flag));
  if (!sceneFile || sceneFile.startsWith("--") || !fromPath || !toPath || !saveFile) throw new Error(usage("swap-recording"));
  const before = await readAndValidateScene(sceneFile);
  const overwrite = rest.includes("--overwrite");
  const { scene, ...result } = await swapRecording({ scene: before, fromPath, toPath });
  await writeScene(saveFile, scene, overwrite, [sceneFile]);
  const review = await reviewMoments({ scene, outputPath, previous: { scene: before, path: fromPath }, overwrite });
  const problems = review.issues.filter((issue) => issue.code !== "RECORDING_NOT_CONFIRMED");
  console.log(JSON.stringify({
    ok: result.openPoints.length === 0 && problems.length === 0, savedScene: saveFile, ...result, problems, ...(outputPath ? { outputPath } : {}),
    nextStep: `Look at the pictures of every moment. When they are right, run moments ${saveFile} --confirm --save <confirmed-scene.json>; a final render needs that.`,
  }, null, 2));
  if (result.openPoints.length > 0 || problems.length > 0) process.exitCode = 1;
}

async function handleApprove(rest: string[]): Promise<void> {
  const sceneFile = rest[0];
  const saveFile = parseFlag(rest, "--save");
  if (!sceneFile || sceneFile.startsWith("--") || !saveFile) throw new Error(usage("approve"));
  const approval = await approveScene(await readAndValidateScene(sceneFile));
  await writeScene(saveFile, approval, rest.includes("--overwrite"), [sceneFile]);
  console.log(JSON.stringify({ ok: true, savedApproval: saveFile, files: approval.files }, null, 2));
}

async function handleRender(rest: string[]): Promise<void> {
  const sceneFile = parseFlag(rest, "--scene");
  const outFile = parseFlag(rest, "--out");
  if (!sceneFile || !outFile) {
    throw new Error(usage("render"));
  }
  const scene = await readAndValidateScene(sceneFile);
  const isDraft = rest.includes("--draft");
  const approvedFile = parseFlag(rest, "--approved");
  if (rest.includes("--allow") && !approvedFile) throw new Error("--allow needs --approved.");
  if (approvedFile) {
    const approval = await compareWithApproval(await readApproval(approvedFile), scene, allowedParts(rest));
    if (!approval.ok) {
      console.log(JSON.stringify({ ok: false, blockedByApproval: true, approval, nextStep: "Undo the changes in notAllowed, or name their part in --allow if they are wanted." }, null, 2));
      process.exitCode = 1;
      return;
    }
  }
  let critiqueWarnings: CritiqueIssue[] = [];
  if (!isDraft && !rest.includes("--skip-critique")) {
    const critique = await critiqueScene({ scene });
    critiqueWarnings = critique.issues;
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
    overwrite: rest.includes("--overwrite"),
    draft: isDraft,
    allowContentProblems: rest.includes("--skip-critique"),
    ...(cacheDir ? { cacheDir } : {}),
  });
  console.log(
    JSON.stringify(
      {
        ...renderResult,
        ...(critiqueWarnings.length > 0 ? { critiqueWarnings } : {}),
        nextStep: "Verify final frames with `probe` or side-by-side `compare <a.mp4> <b.mp4> --out cmp.png --diff-mask` before finalizing.",
      },
      null,
      2,
    ),
  );
}

async function handleAnalyzeRef(rest: string[]): Promise<void> {
  const valueFlags = new Set(["--out", "--threshold", "--min-shot", "--max-scenes", "--cell-width"]);
  const videoPath = findPositionalArg(rest, valueFlags);
  if (!videoPath) {
    throw new Error(usage("analyze-ref"));
  }
  const outStoryboardPath = parseFlag(rest, "--out");
  const sceneThreshold = parseFiniteNumberFlag(rest, "--threshold");
  const minShotSec = parseFiniteNumberFlag(rest, "--min-shot");
  const maxScenes = parseFiniteNumberFlag(rest, "--max-scenes");
  const cellWidth = parseFiniteNumberFlag(rest, "--cell-width");
  const report = await analyzeReferenceVideo({
    videoPath,
    overwrite: rest.includes("--overwrite"),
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
    throw new Error(usage("compare"));
  }
  const timesRaw = parseFlag(rest, "--times");
  const timesSec = timesRaw?.split(",").map((s) => Number(s.trim()));
  if (timesSec && !timesSec.every((n) => Number.isFinite(n))) {
    throw new Error(`--times must be numbers separated by commas, got "${timesRaw}".`);
  }
  const sampleCount = parseFiniteNumberFlag(rest, "--samples");
  const cellWidth = parseFiniteNumberFlag(rest, "--cell-width");
  const leftLabel = parseFlag(rest, "--left-label");
  const rightLabel = parseFlag(rest, "--right-label");
  const report = await compareVideos({
    leftPath, rightPath, outputPath,
    overwrite: rest.includes("--overwrite"),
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
  const sceneFile = parseFlag(rest, "--scene");
  const outputPath = parseFlag(rest, "--out");
  if (!sceneFile || !outputPath) {
    throw new Error(usage("probe"));
  }
  const scene = await readAndValidateScene(sceneFile);
  const timeSec = parseFiniteNumberFlag(rest, "--time");
  const shotId = parseFlag(rest, "--shot");
  const safeZone = parseSafeZoneFlag(rest);
  const report = await probeSceneFrame({
    scene, outputPath,
    overwrite: rest.includes("--overwrite"),
    ...(timeSec !== undefined ? { timeSec } : {}),
    ...(shotId ? { shotId } : {}),
    grid: !rest.includes("--no-grid"),
    boxes: !rest.includes("--no-boxes"),
    ...(safeZone ? { safeZone } : {}),
    draft: rest.includes("--draft"),
  });
  console.log(JSON.stringify(report, null, 2));
}

async function handleDiffScene(rest: string[]): Promise<void> {
  const allowAt = rest.indexOf("--allow");
  const [beforeFile, afterFile] = rest.filter((_, i) => allowAt < 0 || (i !== allowAt && i !== allowAt + 1));
  if (!beforeFile || !afterFile) {
    throw new Error(usage("diff-scene"));
  }
  const before = JSON.parse(await readFile(beforeFile, "utf8")) as unknown;
  const beforeScene = validateSceneAny(isApproval(before) ? before.scene : before);
  const afterScene = await readAndValidateScene(afterFile);
  const report = diffScenes(beforeScene, afterScene);
  if (allowAt < 0 && !isApproval(before)) {
    console.log(JSON.stringify(report, null, 2));
    return;
  }
  const approval = await compareWithApproval(isApproval(before) ? before : await approveScene(beforeScene), afterScene, allowedParts(rest));
  console.log(JSON.stringify({ ...report, approval }, null, 2));
  if (!approval.ok) process.exitCode = 1;
}

async function handleCompose(rest: string[]): Promise<void> {
  const theme = (parseFlag(rest, "--theme") ?? "apple_light") as ThemePresetId;
  const blueprint = (parseFlag(rest, "--blueprint") ?? "kinetic_launch") as PacingBlueprintId;
  const aspectRatio = (parseFlag(rest, "--aspect") ?? "9:16") as AspectRatioId;
  const safeZone = parseSafeZoneFlag(rest);
  const outFile = parseFlag(rest, "--out");
  const deviceId = parseFlag(rest, "--device");
  const clipPath = parseFlag(rest, "--clip");
  const wideClipPath = parseFlag(rest, "--wide-clip");
  if (wideClipPath && !clipPath) throw new Error("--wide-clip needs --clip too, for the outer display and the other phones.");
  const recording = async (file: string) => ({ path: file, durationSec: (await inspectMedia(file)).durationSec });
  const clip = clipPath ? await recording(clipPath) : undefined;
  const wideClip = wideClipPath ? await recording(wideClipPath) : undefined;
  const scene = composeSceneBlueprint({
    theme, blueprint, aspectRatio, ...(safeZone ? { safeZone } : {}), ...(deviceId ? { deviceId } : {}), ...(clip ? { clip } : {}), ...(wideClip ? { wideClip } : {}),
  });
  if (outFile) {
    await writeScene(outFile, scene, rest.includes("--overwrite"), []);
    console.log(JSON.stringify({ ok: true, outputPath: outFile, theme, blueprint, aspectRatio, shots: scene.shots.length }, null, 2));
    return;
  }
  console.log(JSON.stringify(scene, null, 2));
}

async function handleCutOut(rest: string[]): Promise<void> {
  const clipPath = rest[0];
  const outputPath = parseFlag(rest, "--out");
  const rect = parseFlag(rest, "--rect")?.split(",").map(Number);
  if (!clipPath || clipPath.startsWith("--") || !outputPath || rect?.length !== 4 || rect.some((value) => !Number.isFinite(value))) {
    throw new Error(usage("cutout"));
  }
  const result = await cutOut({
    clipPath, outputPath, rect: rect as [number, number, number, number],
    timeSec: parseFiniteNumberFlag(rest, "--time"), radiusPx: parseFiniteNumberFlag(rest, "--radius"), overwrite: rest.includes("--overwrite"),
  });
  console.log(JSON.stringify({ ok: true, ...result }, null, 2));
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
  const [command, ...args] = process.argv.slice(2);
  const known = command !== undefined && Object.hasOwn(COMMANDS, command);
  if (known && args.some((arg) => arg === "--help" || arg === "-h")) {
    console.log(usage(command));
    return;
  }
  const rest = known ? checkArgs(command, args) : args;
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
    case "analyze-ref":
      return handleAnalyzeRef(rest);
    case "compare":
      return handleCompare(rest);
    case "probe":
      return handleProbe(rest);
    case "analyze-app":
      return handleAnalyzeApp(rest);
    case "moments":
      return handleMoments(rest);
    case "swap-recording":
      return handleSwapRecording(rest);
    case "approve":
      return handleApprove(rest);
    case "diff-scene":
      return handleDiffScene(rest);
    case "compose":
      return handleCompose(rest);
    case "cutout":
      return handleCutOut(rest);
    case "bench":
      return handleBench(rest);
    default:
      console.error(
        "Commands: preflight | schema [scene|shot|overlay|audio] | devices | guide [topic] [--json] | compose [--theme ...] [--blueprint ...] [--aspect ...] [--clip <f>] [--wide-clip <f>] [--device <id>] [--out <f>] | inspect <file> | cutout <file> --rect x,y,w,h --out <png> | analyze-app <recording> [--out <png>] | moments <scene.json> [--out <png>] [--confirm --save <f>] | swap-recording <scene.json> --from <f> --to <f> --save <f> [--out <png>] | approve <scene.json> --save <f> | analyze-ref <ref.mp4> [--out <png>] | compare <a.mp4> <b.mp4> --out <png> [--times ...] [--diff-mask] | probe --scene <f> --out <png> [--time N | --shot id] | diff-scene <v1.json> <v2.json> [--allow <parts>] | validate <scene.json> [--critique] | critique <scene.json> | preview --scene <f> --out <png> | contact-sheet --scene <f> --out <png> | render --scene <f> --out <mp4> [--draft] [--approved <f> --allow <parts>] [--skip-critique] | bench [--v2]",
      );
      process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
});
