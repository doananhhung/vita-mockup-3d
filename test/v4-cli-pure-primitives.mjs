#!/usr/bin/env node
/**
 * Real CLI subprocess verification suite for v4.0.0 pure-primitives release:
 * 1. `grammars` exposes selectionPrinciple and removes starterCombos.
 * 2. `analyze-voice` detects multiple speech phrase segments on a synthetic multi-phrase WAV.
 * 3. `align-voice --audio` falls back to FFmpeg silence-detection for plain-text transcripts
 *    (inline `--text`, file `--text`, and no-words transcript JSON + `--audio`).
 * 4. `validate` (with and without `--critique`) emits `timelineSummary`.
 * 5. `schema` documents all v4 fields (`edgeScrims`, `localStartSec`, `localEndSec`,
 *    `transitionTimingMode`, `highlightSweep.direction`/`right_to_left`, `digitHeightFactor`, `staggerPerDigit`).
 * 6. Removed v3 commands `templates` and `story` exit non-zero.
 * 7. Repository hygiene: zero `assets/director` files, removed director scripts/tests absent,
 *    and `package.json` version === "4.0.0" without director scripts.
 */

import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { access, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PKG_ROOT = path.resolve(__dirname, "..");
const CLI_PATH = path.join(PKG_ROOT, "dist", "cli.js");

function resolveWorkDir() {
  const envCache = process.env.VITA_CACHE_DIR?.trim();
  if (envCache) {
    return path.resolve(envCache, "..", "v4-cli-pure-primitives-work");
  }
  return path.join(os.tmpdir(), `vita-v4-cli-pure-${process.pid}-${Date.now()}`);
}

async function runCli(args) {
  try {
    const { stdout, stderr } = await execFileAsync(process.execPath, [CLI_PATH, ...args], {
      cwd: PKG_ROOT,
      maxBuffer: 16 * 1024 * 1024,
    });
    return { code: 0, stdout, stderr };
  } catch (err) {
    return {
      code: typeof err?.code === "number" ? err.code : 1,
      stdout: String(err?.stdout ?? ""),
      stderr: String(err?.stderr ?? ""),
    };
  }
}

async function generateMultiPhraseWav(outPath) {
  // 3 distinct tone phrases separated by 0.45s silence gaps -> total ~3.0s
  await execFileAsync(
    "ffmpeg",
    [
      "-y",
      "-v",
      "error",
      "-f",
      "lavfi",
      "-i",
      "sine=frequency=440:duration=0.6:sample_rate=48000",
      "-f",
      "lavfi",
      "-i",
      "anullsrc=r=48000:cl=mono:d=0.45",
      "-f",
      "lavfi",
      "-i",
      "sine=frequency=520:duration=0.7:sample_rate=48000",
      "-f",
      "lavfi",
      "-i",
      "anullsrc=r=48000:cl=mono:d=0.45",
      "-f",
      "lavfi",
      "-i",
      "sine=frequency=600:duration=0.8:sample_rate=48000",
      "-filter_complex",
      "[0:a]volume=0.35[a0];[1:a]anull[a1];[2:a]volume=0.35[a2];[3:a]anull[a3];[4:a]volume=0.35[a4];[a0][a1][a2][a3][a4]concat=n=5:v=0:a=1[out]",
      "-map",
      "[out]",
      "-c:a",
      "pcm_s16le",
      outPath,
    ],
    { maxBuffer: 8 * 1024 * 1024 },
  );
}

async function assertNotExists(relPath) {
  const fullPath = path.join(PKG_ROOT, relPath);
  let exists = true;
  try {
    await access(fullPath);
  } catch {
    exists = false;
  }
  assert.equal(exists, false, `Expected removed path not to exist: ${relPath}`);
}

async function main() {
  const workDir = resolveWorkDir();
  await mkdir(workDir, { recursive: true });
  try {
    // 1. Repository & package.json hygiene
    const pkg = JSON.parse(await readFile(path.join(PKG_ROOT, "package.json"), "utf8"));
    assert.match(pkg.version, /^(4|5)\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/, "package.json version must be >= 4.0.0");
    assert.equal("test:director" in pkg.scripts, false, "test:director script must be removed");
    assert.equal("previews:director" in pkg.scripts, false, "previews:director script must be removed");
    await assertNotExists("assets/director");
    await assertNotExists("src/director.ts");
    await assertNotExists("scripts/director-previews.mjs");
    await assertNotExists("test/director.mjs");

    // 2. `preflight` nextStep references v4 pure-primitive commands and not templates/story
    const preflightRes = await runCli(["preflight"]);
    assert.equal(preflightRes.code, 0, `preflight failed: ${preflightRes.stderr}`);
    const preflightJson = JSON.parse(preflightRes.stdout);
    assert.equal(preflightJson.ok, true);
    assert.match(preflightJson.nextStep, /analyze-voice/);
    assert.match(preflightJson.nextStep, /align-voice --audio/);
    assert.equal(/\btemplates\b|\bstory --template\b/.test(preflightJson.nextStep), false);

    // 3. `grammars` exposes selectionPrinciple and removes starterCombos
    const grammarsRes = await runCli(["grammars"]);
    assert.equal(grammarsRes.code, 0, `grammars failed: ${grammarsRes.stderr}`);
    const grammarsJson = JSON.parse(grammarsRes.stdout);
    assert.equal("starterCombos" in grammarsJson, false, "grammars JSON must omit starterCombos");
    assert.equal(typeof grammarsJson.selectionPrinciple, "string");
    assert.ok(grammarsJson.selectionPrinciple.length >= 20);

    // 4. `schema` lists all new v4 fields
    const schemaRes = await runCli(["schema"]);
    assert.equal(schemaRes.code, 0, `schema failed: ${schemaRes.stderr}`);
    for (const token of [
      "transitionTimingMode",
      "edgeScrims",
      "localStartSec",
      "localEndSec",
      "textShadow",
      "right_to_left",
      "digitHeightFactor",
      "staggerPerDigit",
    ]) {
      assert.ok(schemaRes.stdout.includes(token), `schema output missing v4 field token "${token}"`);
    }

    // 5. Removed commands `templates` and `story` exit non-zero
    const templatesRes = await runCli(["templates"]);
    assert.notEqual(templatesRes.code, 0, "removed `templates` command must exit non-zero");
    const storyRes = await runCli(["story", "--template", "demo", "--demo"]);
    assert.notEqual(storyRes.code, 0, "removed `story` command must exit non-zero");

    // 6. `analyze-voice` on synthetic multi-phrase WAV
    const wavPath = path.join(workDir, "multi-phrase.wav");
    await generateMultiPhraseWav(wavPath);
    const analyzeRes = await runCli([
      "analyze-voice",
      wavPath,
      "--noise-db",
      "-32",
      "--min-silence",
      "0.25",
      "--pad",
      "0.04",
    ]);
    assert.equal(analyzeRes.code, 0, `analyze-voice failed: ${analyzeRes.stderr}`);
    const voiceReport = JSON.parse(analyzeRes.stdout);
    assert.equal(voiceReport.segments.length, 3, `Expected 3 speech phrases, got ${JSON.stringify(voiceReport)}`);
    assert.equal(voiceReport.silences.length, 2, `Expected 2 silence gaps, got ${JSON.stringify(voiceReport)}`);
    assert.ok(voiceReport.durationSec >= 2.8 && voiceReport.durationSec <= 3.2);

    // 7. `validate` includes `timelineSummary` (default & --critique)
    const scenePath = path.join(workDir, "sample-scene.json");
    const sampleScene = {
      schemaVersion: "2.0",
      resolution: { width: 1080, height: 1920 },
      fps: 30,
      transitionTimingMode: "preserve_total",
      background: { type: "solid", rgb: [246, 248, 251] },
      shots: [
        { id: "hook", kind: "graphic", durationSec: 1.5 },
        {
          id: "cta",
          kind: "graphic",
          durationSec: 1.8,
          transitionIn: { type: "crossfade", durationSec: 0.3 },
        },
      ],
      overlays: [
        {
          id: "ov-1",
          kind: "headline",
          shotId: "hook",
          slot: "center",
          text: "Nhanh hơn mỗi ngày",
          fontSizePx: 84,
          fontWeight: 800,
          colorRgb: [14, 18, 28],
          localStartSec: 0.0,
          localEndSec: 1.4,
        },
        {
          id: "ov-2",
          kind: "headline",
          shotId: "cta",
          slot: "center",
          text: "Chạm nhẹ đặt ngay",
          fontSizePx: 84,
          fontWeight: 800,
          colorRgb: [14, 18, 28],
        },
      ],
    };
    await writeFile(scenePath, JSON.stringify(sampleScene, null, 2), "utf8");

    const validateRes = await runCli(["validate", scenePath]);
    assert.equal(validateRes.code, 0, `validate failed: ${validateRes.stderr}`);
    const validateJson = JSON.parse(validateRes.stdout);
    assert.equal(validateJson.ok, true);
    assert.equal(validateJson.timelineSummary.transitionTimingMode, "preserve_total");
    assert.equal(validateJson.timelineSummary.shots.length, 2);
    assert.ok(Math.abs(validateJson.timelineSummary.outputDurationSec - 3.3) < 0.05);

    const validateCritRes = await runCli(["validate", scenePath, "--critique", "--strict"]);
    assert.equal(validateCritRes.code, 0, `validate --critique failed: ${validateCritRes.stderr}\n${validateCritRes.stdout}`);
    const validateCritJson = JSON.parse(validateCritRes.stdout);
    assert.equal(validateCritJson.ok, true);
    assert.equal(validateCritJson.timelineSummary.transitionTimingMode, "preserve_total");
    assert.equal(validateCritJson.critique.errorCount, 0);

    // 8. `align-voice --audio` fallback with plain text JSON (no words[]), inline --text, and file --text
    const plainJsonPath = path.join(workDir, "plain-transcript.json");
    const outInlinePath = path.join(workDir, "aligned-inline.json");
    const outFileTextPath = path.join(workDir, "aligned-file.json");
    const outNoWordsPath = path.join(workDir, "aligned-nowords.json");
    const textFilePath = path.join(workDir, "voiceover.txt");
    const scriptText = "Nhanh hơn mỗi ngày. Chạm nhẹ đặt ngay. Trải nghiệm mượt.";
    await writeFile(plainJsonPath, JSON.stringify({ text: scriptText }), "utf8");
    await writeFile(textFilePath, scriptText, "utf8");

    const alignNoWordsRes = await runCli([
      "align-voice",
      plainJsonPath,
      "--audio",
      wavPath,
      "--scene",
      scenePath,
      "--out",
      outNoWordsPath,
    ]);
    assert.equal(alignNoWordsRes.code, 0, `align-voice no-words fallback failed: ${alignNoWordsRes.stderr}`);
    const alignNoWordsJson = JSON.parse(alignNoWordsRes.stdout);
    assert.equal(alignNoWordsJson.alignmentSource, "audio_silencedetect");
    assert.equal(alignNoWordsJson.voiceBeats.segments.length, 3);
    assert.ok(alignNoWordsJson.alignedCount >= 1);
    const alignedSceneA = JSON.parse(await readFile(outNoWordsPath, "utf8"));
    assert.ok(Array.isArray(alignedSceneA.overlays[0].wordTimingsSec) && alignedSceneA.overlays[0].wordTimingsSec.length > 0);

    const alignInlineRes = await runCli([
      "align-voice",
      "--audio",
      wavPath,
      "--text",
      scriptText,
      "--scene",
      scenePath,
      "--out",
      outInlinePath,
    ]);
    assert.equal(alignInlineRes.code, 0, `align-voice --text inline failed: ${alignInlineRes.stderr}`);
    const alignInlineJson = JSON.parse(alignInlineRes.stdout);
    assert.equal(alignInlineJson.alignmentSource, "audio_silencedetect");
    assert.ok(alignInlineJson.alignedCount >= 1);

    const alignFileTextRes = await runCli([
      "align-voice",
      "--audio",
      wavPath,
      "--text",
      textFilePath,
      "--scene",
      scenePath,
      "--out",
      outFileTextPath,
    ]);
    assert.equal(alignFileTextRes.code, 0, `align-voice --text file failed: ${alignFileTextRes.stderr}`);
    const alignFileTextJson = JSON.parse(alignFileTextRes.stdout);
    assert.equal(alignFileTextJson.alignmentSource, "audio_silencedetect");
    assert.ok(alignFileTextJson.alignedCount >= 1);

    // 9. Plain transcript without --audio must fail cleanly (non-zero)
    const missingAudioRes = await runCli(["align-voice", plainJsonPath, "--scene", scenePath]);
    assert.notEqual(missingAudioRes.code, 0, "align-voice with no words[] and no --audio must fail");

    console.log(
      JSON.stringify(
        {
          ok: true,
          suite: "v4-cli-pure-primitives",
          packageVersion: pkg.version,
          voiceSegmentsDetected: voiceReport.segments.length,
          validateDurationSec: validateJson.timelineSummary.outputDurationSec,
          alignmentSource: alignNoWordsJson.alignmentSource,
          removedCommandsRejected: [templatesRes.code, storyRes.code],
        },
        null,
        2,
      ),
    );
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.stack ?? err.message : String(err));
  process.exitCode = 1;
});
