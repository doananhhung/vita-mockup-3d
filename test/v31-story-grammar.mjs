#!/usr/bin/env node
/**
 * Comprehensive verification suite for v3.1 UI-Driven Composable Story Grammar (`src/story-grammar.ts`).
 *
 * Verifies on real `D:\programing\project\Vita Dream\greensm-assets\ui-recording.mp4`:
 * 1. `listStoryGrammars()` exposes all 4 orthogonal axes + starter combos; invalid inputs throw.
 * 2. All 4 completely distinct 4-axis combos pass `critiqueScene({ scene, strict: true })`
 *    with 0 errors AND 0 warnings.
 * 3. Every `screenSegment` strictly excludes trailing OS Control Center (`endSec <= cleanEndSec <= 41.75`)
 *    and every device shot/layer auto-includes `screenPatchRects` (`mode: "edge_sample"`) enclosing
 *    every detected status-bar recording pill.
 * 4. Every pair of the 4 combos achieves >= 70% structural/component divergence across motion presets,
 *    transitions, overlay enterAnimations, overlay kinds, lighting/background style, and typography presets.
 * 5. Bonus coverage: `editorial_warm`, multi-aspect (`16:9`, `4:5`, `1:1`), `safeZone: "tiktok"`,
 *    and optional media (`diffusionHookPath`, `voiceoverPath`, `bgmPath`, `logoPath`) all pass strict critique.
 * 6. Real CLI `grammars`, `compose-from-app`, and `critique --strict` execute cleanly (exit 0).
 */

import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const require = createRequire(import.meta.url);
const { createCanvas } = require("@napi-rs/canvas");

import {
  analyzeAppDeep,
  CAMERA_PACK_IDS,
  composeFromApp,
  critiqueScene,
  FX_PACK_IDS,
  listStoryGrammars,
  normalizeScene,
  resolveAdaptiveStoryAxes,
  STORY_STYLE_IDS,
  TEXT_PACK_IDS,
} from "../dist/index.js";

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PKG_ROOT = path.resolve(__dirname, "..");
const CLI_PATH = path.join(PKG_ROOT, "dist", "cli.js");

const ASSETS_DIR = "D:\\programing\\project\\Vita Dream\\greensm-assets";
const REAL_RECORDING_PATH = path.join(ASSETS_DIR, "ui-recording.mp4");
const DIFFUSION_HOOK_PATH = path.join(ASSETS_DIR, "diffusion-hook.mp4");
const VOICEOVER_PATH = path.join(ASSETS_DIR, "voiceover.mp3");
const BGM_PATH = path.join(ASSETS_DIR, "bgm.mp3");
const LOGO_PATH = path.join(ASSETS_DIR, "greensm-logo-ref.png");

function resolveWorkDir() {
  const envCache = process.env.VITA_CACHE_DIR?.trim();
  if (envCache) {
    return path.resolve(envCache, "..", "v31-story-grammar-work");
  }
  return path.join(os.tmpdir(), `vita-v31-story-grammar-${process.pid}-${Date.now()}`);
}

const FOUR_COMBOS = [
  {
    id: "combo1_kinetic_whip_highlight_loupe",
    style: "kinetic_mobility",
    cameraPack: "dynamic_whip",
    textPack: "highlight_editorial",
    fxPack: "diagonal_loupe",
  },
  {
    id: "combo2_swiss_dolly_minimal_beacon",
    style: "minimal_swiss",
    cameraPack: "precision_dolly",
    textPack: "minimal_kinetic",
    fxPack: "curtain_beacon",
  },
  {
    id: "combo3_neon_macro_split_trace",
    style: "dark_neon_pulse",
    cameraPack: "cinema_macro",
    textPack: "split_bold",
    fxPack: "light_trace",
  },
  {
    id: "combo4_loupe_iso_pointer_whip",
    style: "tactile_loupe",
    cameraPack: "isometric_editorial",
    textPack: "pointer_annotated",
    fxPack: "whip_clean",
  },
];

function jaccardDistance(setA, setB) {
  const union = new Set([...setA, ...setB]);
  if (union.size === 0) return 0;
  let inter = 0;
  for (const item of setA) {
    if (setB.has(item)) inter += 1;
  }
  return 1 - inter / union.size;
}

function extractStructuralFingerprint(scene) {
  const timeline = normalizeScene(scene);
  const motionPresets = new Set();
  const transitions = new Set();
  const overlayAnims = new Set();
  const overlayKinds = new Set();
  const styleTokens = new Set();
  const typographyPresets = new Set([timeline.typographyPreset]);

  const lightingPreset = scene.lighting?.preset ?? "custom";
  styleTokens.add(`lighting:${lightingPreset}`);
  styleTokens.add(`bg:${scene.background?.type ?? "default"}`);
  styleTokens.add(`orbs:${(scene.backgroundOrbs?.length ?? 0) > 0 ? "yes" : "no"}`);
  styleTokens.add(`shadow:${scene.shadow?.mode ?? "floating"}`);

  for (const shot of timeline.shots) {
    if (shot.shotIndex > 0) {
      transitions.add(shot.transitionIn.type);
    }
    for (const dev of shot.devices) {
      motionPresets.add(dev.motionPreset);
    }
  }
  for (const ov of timeline.overlays) {
    overlayKinds.add(ov.kind);
    if (ov.enterAnimation && ov.enterAnimation !== "none") {
      overlayAnims.add(ov.enterAnimation);
    }
  }

  const allTokens = new Set([
    ...[...motionPresets].map((m) => `motion:${m}`),
    ...[...transitions].map((t) => `transition:${t}`),
    ...[...overlayAnims].map((a) => `anim:${a}`),
    ...[...overlayKinds].map((k) => `kind:${k}`),
    ...styleTokens,
    ...[...typographyPresets].map((tp) => `typo:${tp}`),
  ]);

  return {
    motionPresets,
    transitions,
    overlayAnims,
    overlayKinds,
    styleTokens,
    typographyPresets,
    allTokens,
  };
}

function assertRectEncloses(outer, inner, label) {
  const [ou, ov, ow, oh] = [outer.u, outer.v, outer.w, outer.h];
  const [iu, iv, iw, ih] = inner;
  const eps = 0.002;
  assert.ok(ou <= iu + eps, `${label}: patch u (${ou}) must be <= pill u (${iu})`);
  assert.ok(ov <= iv + eps, `${label}: patch v (${ov}) must be <= pill v (${iv})`);
  assert.ok(ou + ow >= iu + iw - eps, `${label}: patch u+w (${ou + ow}) must be >= pill u+w (${iu + iw})`);
  assert.ok(ov + oh >= iv + ih - eps, `${label}: patch v+h (${ov + oh}) must be >= pill v+h (${iv + ih})`);
}

function assertSceneCleanTrimAndPatches(scene, uiMap, label) {
  const deviceShots = scene.shots.filter((s) => (s.kind ?? "device") === "device");
  assert.ok(deviceShots.length >= 3, `${label}: expected >= 3 device shots`);

  let checkedSegments = 0;
  let checkedLayers = 0;
  for (const shot of deviceShots) {
    const layers = shot.devices && shot.devices.length > 0 ? shot.devices : [shot];
    for (const layer of layers) {
      checkedLayers += 1;
      assert.ok(layer.screenSegment, `${label}/${shot.id}: device layer must have screenSegment`);
      assert.ok(
        layer.screenSegment.startSec >= uiMap.cleanStartSec - 0.001,
        `${label}/${shot.id}: startSec ${layer.screenSegment.startSec} < cleanStartSec ${uiMap.cleanStartSec}`,
      );
      assert.ok(
        layer.screenSegment.endSec <= uiMap.cleanEndSec + 0.001,
        `${label}/${shot.id}: endSec ${layer.screenSegment.endSec} > cleanEndSec ${uiMap.cleanEndSec}`,
      );
      assert.ok(
        layer.screenSegment.endSec <= 41.75,
        `${label}/${shot.id}: endSec ${layer.screenSegment.endSec} exceeds 41.75s Control Center cutoff`,
      );
      assert.ok(
        layer.screenSegment.endSec > layer.screenSegment.startSec,
        `${label}/${shot.id}: endSec must be > startSec`,
      );
      checkedSegments += 1;

      assert.ok(
        Array.isArray(layer.screenPatchRects) &&
          layer.screenPatchRects.length >= uiMap.detectedStatusBarArtifacts.length,
        `${label}/${shot.id}: missing auto screenPatchRects for detected status-bar artifacts`,
      );
      for (const pill of uiMap.detectedStatusBarArtifacts) {
        const covering = layer.screenPatchRects.find((p) => {
          if (p.mode !== "edge_sample") return false;
          const eps = 0.002;
          return (
            p.u <= pill.uvRect[0] + eps &&
            p.v <= pill.uvRect[1] + eps &&
            p.u + p.w >= pill.uvRect[0] + pill.uvRect[2] - eps &&
            p.v + p.h >= pill.uvRect[1] + pill.uvRect[3] - eps
          );
        });
        assert.ok(
          covering,
          `${label}/${shot.id}: no edge_sample screenPatchRect encloses pill ${JSON.stringify(pill.uvRect)}; patches=${JSON.stringify(layer.screenPatchRects)}`,
        );
        assertRectEncloses(covering, pill.uvRect, `${label}/${shot.id}`);
      }
    }
  }
  assert.ok(checkedSegments >= 4 && checkedLayers >= 4, `${label}: expected >= 4 checked device layers`);

  // Ensure zero hardcoded app-specific brand names in default scenes (ignoring input media file paths)
  const serializedWithoutPaths = JSON.stringify(scene, (k, v) => (k === "path" ? "<media>" : v));
  assert.equal(/green\s*sm|xanh\s*sm|momo/i.test(serializedWithoutPaths), false,
    `${label}: default generated scene must not contain hardcoded app/brand names`);
}

function buildSyntheticUiMap(baseMap, overrides) {
  return {
    ...baseMap,
    recommendedPalette: {
      ...baseMap.recommendedPalette,
      ...overrides.recommendedPalette,
    },
    segments: overrides.segments,
    events: overrides.segments.flatMap((s) => s.events),
  };
}

function makeSyntheticSegment(index, startSec, endSec, eventKind, avgLuminance, mood = "light", activityScore = 0.3, dominantRgb = [245, 245, 245]) {
  return {
    index,
    startSec,
    endSec,
    durationSec: endSec - startSec,
    midSec: (startSec + endSec) * 0.5,
    eventKind,
    isOsArtifact: false,
    isHeroMoment: index === 0,
    activityScore,
    avgLuminance,
    mood,
    dominantRgb,
    accentRgb: [100, 110, 120],
    hotspotUvRect: [0.25, 0.35, 0.5, 0.2],
    recommendedFocusUvRect: [0.2, 0.3, 0.6, 0.3],
    safeTextRegions: [],
    events: [
      {
        id: `ev-${index}`,
        timeSec: startSec + 0.1,
        startSec,
        endSec,
        durationSec: endSec - startSec,
        eventKind,
        confidence: 0.9,
        changedPixelRatio: 0.15,
        peakCellDelta: 30,
        hotspotUvRect: [0.25, 0.35, 0.5, 0.2],
        segmentIndex: index,
      },
    ],
    reason: "synthetic",
  };
}

function testGrammarCatalogAndValidation(uiMap) {
  const catalog = listStoryGrammars();
  assert.deepEqual(catalog.axes.style.map((x) => x.id), [...STORY_STYLE_IDS]);
  assert.deepEqual(catalog.axes.cameraPack.map((x) => x.id), [...CAMERA_PACK_IDS]);
  assert.deepEqual(catalog.axes.textPack.map((x) => x.id), [...TEXT_PACK_IDS]);
  assert.deepEqual(catalog.axes.fxPack.map((x) => x.id), [...FX_PACK_IDS]);
  assert.equal("starterCombos" in catalog, false, "v4.0.0 listStoryGrammars must remove starterCombos");
  assert.equal(typeof catalog.selectionPrinciple, "string", "selectionPrinciple must be a string");
  assert.ok(catalog.selectionPrinciple.length >= 20, "selectionPrinciple must explain pure orthogonal composition");

  // Adaptive axis resolution across diverse synthetic UI profiles
  const profiles = {
    darkModalApp: buildSyntheticUiMap(uiMap, {
      recommendedPalette: { mode: "dark", recommendedTheme: "midnight_dark", dominantRgb: [16, 20, 32], accentPalette: [[56, 189, 248]] },
      segments: [
        makeSyntheticSegment(0, 0.5, 2.5, "modal_popup", 0.12, "dark", 0.65, [16, 20, 32]),
        makeSyntheticSegment(1, 2.5, 4.5, "modal_popup", 0.14, "dark", 0.58, [18, 22, 34]),
        makeSyntheticSegment(2, 4.5, 6.5, "screen_transition", 0.15, "dark", 0.6, [18, 22, 34]),
        makeSyntheticSegment(3, 6.5, 8.5, "screen_transition", 0.16, "dark", 0.55, [18, 22, 34]),
      ],
    }),
    minimalSwissLight: buildSyntheticUiMap(uiMap, {
      recommendedPalette: { mode: "light", recommendedTheme: "apple_light", dominantRgb: [246, 246, 248], accentPalette: [[130, 134, 140]] },
      segments: [
        makeSyntheticSegment(0, 0.5, 2.5, "static_read", 0.9, "light", 0.2, [246, 246, 248]),
        makeSyntheticSegment(1, 2.5, 4.5, "tap_control", 0.88, "light", 0.28, [246, 246, 248]),
        makeSyntheticSegment(2, 4.5, 6.5, "static_read", 0.91, "light", 0.18, [246, 246, 248]),
        makeSyntheticSegment(3, 6.5, 8.5, "static_read", 0.9, "light", 0.2, [246, 246, 248]),
      ],
    }),
    warmFeedApp: buildSyntheticUiMap(uiMap, {
      recommendedPalette: { mode: "light", recommendedTheme: "apple_light", dominantRgb: [248, 224, 196], accentPalette: [[217, 119, 6]] },
      segments: [
        makeSyntheticSegment(0, 0.5, 2.5, "scroll_feed", 0.78, "light", 0.35, [248, 224, 196]),
        makeSyntheticSegment(1, 2.5, 4.5, "scroll_feed", 0.76, "light", 0.4, [248, 224, 196]),
        makeSyntheticSegment(2, 4.5, 6.5, "scroll_feed", 0.79, "light", 0.36, [248, 224, 196]),
        makeSyntheticSegment(3, 6.5, 8.5, "tap_control", 0.75, "light", 0.32, [248, 224, 196]),
      ],
    }),
    fintechCoolTapModal: buildSyntheticUiMap(uiMap, {
      recommendedPalette: { mode: "light", recommendedTheme: "fintech_ice", dominantRgb: [222, 236, 250], accentPalette: [[37, 99, 235]] },
      segments: [
        makeSyntheticSegment(0, 0.5, 2.5, "tap_control", 0.82, "light", 0.45, [222, 236, 250]),
        makeSyntheticSegment(1, 2.5, 4.5, "tap_control", 0.8, "light", 0.42, [222, 236, 250]),
        makeSyntheticSegment(2, 4.5, 6.5, "modal_popup", 0.79, "light", 0.48, [222, 236, 250]),
        makeSyntheticSegment(3, 6.5, 8.5, "tap_control", 0.81, "light", 0.46, [222, 236, 250]),
      ],
    }),
    vibrantTapApp: buildSyntheticUiMap(uiMap, {
      recommendedPalette: { mode: "light", recommendedTheme: "apple_light", dominantRgb: [242, 245, 243], accentPalette: [[0, 178, 120]] },
      segments: [
        makeSyntheticSegment(0, 0.5, 2.5, "tap_control", 0.72, "light", 0.58, [242, 245, 243]),
        makeSyntheticSegment(1, 2.5, 4.5, "tap_control", 0.7, "light", 0.62, [242, 245, 243]),
        makeSyntheticSegment(2, 4.5, 6.5, "tap_control", 0.74, "light", 0.55, [242, 245, 243]),
        makeSyntheticSegment(3, 6.5, 8.5, "static_read", 0.73, "light", 0.35, [242, 245, 243]),
      ],
    }),
  };

  const resolvedKeys = Object.entries(profiles).map(([name, prof]) => {
    const axes = resolveAdaptiveStoryAxes(prof);
    assert.ok(STORY_STYLE_IDS.includes(axes.style), `${name}: invalid style ${axes.style}`);
    assert.ok(CAMERA_PACK_IDS.includes(axes.cameraPack), `${name}: invalid cameraPack ${axes.cameraPack}`);
    assert.ok(TEXT_PACK_IDS.includes(axes.textPack), `${name}: invalid textPack ${axes.textPack}`);
    assert.ok(FX_PACK_IDS.includes(axes.fxPack), `${name}: invalid fxPack ${axes.fxPack}`);
    // Determinism check
    assert.deepEqual(resolveAdaptiveStoryAxes(prof), axes, `${name}: adaptive resolution must be deterministic`);
    return { name, axes, sig: `${axes.style}|${axes.cameraPack}|${axes.textPack}|${axes.fxPack}` };
  });
  const uniqueSigs = new Set(resolvedKeys.map((r) => r.sig));
  assert.equal(uniqueSigs.size, resolvedKeys.length, `Expected all synthetic profiles to yield distinct combos: ${JSON.stringify(resolvedKeys)}`);
  const seenStyles = new Set(resolvedKeys.map((r) => r.axes.style));
  assert.equal(seenStyles.size, STORY_STYLE_IDS.length, `Expected all 5 styles reachable, got: ${[...seenStyles].join(", ")}`);

  // Verify composeFromApp uses resolveAdaptiveStoryAxes when axes are omitted
  const omittedScene = composeFromApp({ uiMap: profiles.darkModalApp });
  assert.equal(omittedScene.lighting?.preset, "dual_color_accent", "omitted axes on darkModalApp must resolve to dark_neon_pulse");
  assert.equal(omittedScene.shots.find((s) => s.id === "hotspot_hero")?.motion?.preset, "diagonal_macro_glide");

  // Verify audio & transitionTimingMode contracts with/without voiceoverPath & bgmPath
  const noAudioScene = composeFromApp({ uiMap });
  assert.equal(noAudioScene.transitionTimingMode, "overlap");
  assert.equal(noAudioScene.audio?.normalizeLoudness, false);

  const bgmOnlyScene = composeFromApp({ uiMap, bgmPath: BGM_PATH });
  assert.equal(bgmOnlyScene.transitionTimingMode, "overlap");
  assert.equal(bgmOnlyScene.audio?.normalizeLoudness, true);

  const voScene = composeFromApp({ uiMap, voiceoverPath: VOICEOVER_PATH });
  assert.equal(voScene.transitionTimingMode, "preserve_total");
  assert.equal(voScene.audio?.normalizeLoudness, true);

  // Error validation checks
  assert.throws(() => composeFromApp({ uiMap, style: "nonexistent" }), /Unknown style/);
  assert.throws(() => composeFromApp({ uiMap, cameraPack: "nonexistent" }), /Unknown cameraPack/);
  assert.throws(() => composeFromApp({ uiMap, textPack: "nonexistent" }), /Unknown textPack/);
  assert.throws(() => composeFromApp({ uiMap, fxPack: "nonexistent" }), /Unknown fxPack/);
  assert.throws(() => composeFromApp({ uiMap, fps: 0 }), /Invalid fps/);
  assert.throws(() => composeFromApp({ uiMap, resolution: { width: 10, height: 10 } }), /Invalid resolution/);
}

async function testFourCombosAndDivergence(uiMap) {
  const generated = [];
  const fingerprints = [];

  for (const combo of FOUR_COMBOS) {
    const scene = composeFromApp({
      uiMap,
      style: combo.style,
      cameraPack: combo.cameraPack,
      textPack: combo.textPack,
      fxPack: combo.fxPack,
    });
    assertSceneCleanTrimAndPatches(scene, uiMap, combo.id);

    const critique = await critiqueScene({ scene, strict: true });
    assert.equal(
      critique.errorCount,
      0,
      `${combo.id} strict critique errors: ${JSON.stringify(critique.issues, null, 2)}`,
    );
    assert.equal(
      critique.warningCount,
      0,
      `${combo.id} strict critique warnings: ${JSON.stringify(critique.issues, null, 2)}`,
    );
    assert.equal(critique.ok, true, `${combo.id} must pass critiqueScene({ strict: true })`);

    // Assert measured hotspot binding on combo-specific primitives
    const hotspotShot = scene.shots.find((s) => s.id === "hotspot_hero");
    assert.ok(hotspotShot && Array.isArray(hotspotShot.focusRect), `${combo.id}: hotspot_hero must bind focusRect`);
    if (combo.fxPack === "diagonal_loupe") {
      const loupe = scene.overlays.find((o) => o.kind === "lens_magnifier");
      assert.ok(loupe && loupe.lensMagnifier.sourceUvRect.length === 4, `${combo.id}: missing lens_magnifier`);
    } else if (combo.fxPack === "curtain_beacon") {
      const beacon = scene.overlays.find((o) => o.kind === "pulse_beacon");
      assert.ok(beacon && beacon.screenUv.length === 2, `${combo.id}: missing pulse_beacon`);
    } else if (combo.fxPack === "light_trace") {
      const trace = scene.overlays.find((o) => o.kind === "route_trace");
      assert.ok(trace && trace.routeTrace.waypointsUv.length >= 2, `${combo.id}: missing route_trace`);
    }
    if (combo.textPack === "pointer_annotated") {
      const ptr = scene.overlays.find((o) => o.kind === "callout_pointer");
      assert.ok(ptr && ptr.calloutPointer.targetUv.length === 2, `${combo.id}: missing callout_pointer`);
    }

    generated.push({ combo, scene, critique });
    fingerprints.push({ id: combo.id, fp: extractStructuralFingerprint(scene) });
  }

  // Pairwise >= 70% structural/component divergence check across all 6 pairs
  const pairwise = [];
  for (let i = 0; i < fingerprints.length; i++) {
    for (let j = i + 1; j < fingerprints.length; j++) {
      const a = fingerprints[i];
      const b = fingerprints[j];
      const overallDivergence = jaccardDistance(a.fp.allTokens, b.fp.allTokens);
      const dimDivergences = {
        motion: jaccardDistance(a.fp.motionPresets, b.fp.motionPresets),
        transition: jaccardDistance(a.fp.transitions, b.fp.transitions),
        enterAnimation: jaccardDistance(a.fp.overlayAnims, b.fp.overlayAnims),
        overlayKind: jaccardDistance(a.fp.overlayKinds, b.fp.overlayKinds),
        styleAndLight: jaccardDistance(a.fp.styleTokens, b.fp.styleTokens),
        typography: jaccardDistance(a.fp.typographyPresets, b.fp.typographyPresets),
      };
      const meanDimDivergence =
        Object.values(dimDivergences).reduce((acc, v) => acc + v, 0) / Object.keys(dimDivergences).length;

      assert.ok(
        overallDivergence >= 0.7,
        `Pair (${a.id}, ${b.id}) overall structural divergence ${(overallDivergence * 100).toFixed(1)}% < 70%`,
      );
      assert.ok(
        meanDimDivergence >= 0.7,
        `Pair (${a.id}, ${b.id}) mean dimension divergence ${(meanDimDivergence * 100).toFixed(1)}% < 70%`,
      );

      pairwise.push({
        pair: `${a.id} vs ${b.id}`,
        overallPct: Number((overallDivergence * 100).toFixed(1)),
        meanDimPct: Number((meanDimDivergence * 100).toFixed(1)),
        dims: Object.fromEntries(
          Object.entries(dimDivergences).map(([k, v]) => [k, Number((v * 100).toFixed(1))]),
        ),
      });
    }
  }

  return { generated, pairwise };
}

async function prepareMatchingMediaFixtures(workDir) {
  const shortVoPath = path.join(workDir, "voiceover-4s.mp3");
  await execFileAsync(
    "ffmpeg",
    ["-y", "-v", "error", "-i", VOICEOVER_PATH, "-t", "4.0", "-c:a", "libmp3lame", "-b:a", "128k", shortVoPath],
    { maxBuffer: 8 * 1024 * 1024 },
  );
  const transparentLogoPath = path.join(workDir, "logo-transparent.png");
  const canvas = createCanvas(256, 96);
  const ctx = canvas.getContext("2d");
  ctx.clearRect(0, 0, 256, 96);
  ctx.fillStyle = "#1c1610";
  ctx.beginPath();
  ctx.arc(48, 48, 28, 0, Math.PI * 2);
  ctx.fill();
  ctx.font = "bold 36px sans-serif";
  ctx.textBaseline = "middle";
  ctx.fillText("VITA", 92, 50);
  await writeFile(transparentLogoPath, canvas.toBuffer("image/png"));
  const wideHookPath = path.join(workDir, "diffusion-hook-16x9.mp4");
  await execFileAsync(
    "ffmpeg",
    [
      "-y", "-v", "error", "-i", DIFFUSION_HOOK_PATH, "-t", "3.0",
      "-vf", "crop=iw:round(iw*9/16/2)*2:0:round((ih-iw*9/16)/2),scale=1280:720:flags=lanczos,format=yuv420p",
      "-c:v", "libx264", "-crf", "20", "-preset", "veryfast", wideHookPath,
    ],
    { maxBuffer: 8 * 1024 * 1024 },
  );
  return { shortVoPath, transparentLogoPath, wideHookPath };
}

async function testBonusAxesMediaAndAspects(uiMap, workDir) {
  const { shortVoPath, transparentLogoPath, wideHookPath } = await prepareMatchingMediaFixtures(workDir);
  const variants = [
    {
      name: "editorial_warm_16x9_full_media",
      opts: {
        uiMap,
        style: "editorial_warm",
        cameraPack: "isometric_editorial",
        textPack: "pointer_annotated",
        fxPack: "diagonal_loupe",
        aspectRatio: "16:9",
        diffusionHookPath: wideHookPath,
        voiceoverPath: shortVoPath,
        bgmPath: BGM_PATH,
        logoPath: transparentLogoPath,
        brand: "Ứng dụng mẫu",
        cta: "Trải nghiệm ngay",
      },
    },
    {
      name: "minimal_swiss_4x5_tiktok_safe",
      opts: {
        uiMap,
        style: "minimal_swiss",
        cameraPack: "precision_dolly",
        textPack: "highlight_editorial",
        fxPack: "curtain_beacon",
        aspectRatio: "4:5",
        safeZone: "tiktok",
      },
    },
    {
      name: "dark_neon_1x1_reels_safe",
      opts: {
        uiMap,
        style: "dark_neon_pulse",
        cameraPack: "dynamic_whip",
        textPack: "split_bold",
        fxPack: "light_trace",
        aspectRatio: "1:1",
        safeZone: "reels",
      },
    },
    {
      name: "kinetic_9x16_tiktok_safe",
      opts: {
        uiMap,
        style: "kinetic_mobility",
        cameraPack: "isometric_editorial",
        textPack: "pointer_annotated",
        fxPack: "whip_clean",
        aspectRatio: "9:16",
        safeZone: "tiktok",
      },
    },
  ];

  const summaries = [];
  for (const v of variants) {
    const scene = composeFromApp(v.opts);
    const critique = await critiqueScene({ scene, strict: true, safeZone: v.opts.safeZone ?? "none" });
    assert.equal(
      critique.errorCount,
      0,
      `${v.name} strict critique errors: ${JSON.stringify(critique.issues, null, 2)}`,
    );
    assert.equal(
      critique.warningCount,
      0,
      `${v.name} strict critique warnings: ${JSON.stringify(critique.issues, null, 2)}`,
    );
    if (v.opts.diffusionHookPath) {
      assert.equal(scene.shots[0].kind, "footage", `${v.name}: diffusionHookPath must create opening footage shot`);
      assert.deepEqual(
        scene.shots[0].edgeScrims,
        [{ position: "top", colorRgb: [10, 14, 24], opacity: 0.62, heightRatio: 0.36 }],
        `${v.name}: hook footage shot must attach per-shot top edgeScrim`,
      );
      for (const s of scene.shots.slice(1)) {
        assert.equal(s.edgeScrims, undefined, `${v.name}: non-hook shot "${s.id}" must not inherit hook edgeScrim`);
      }
      assert.equal(scene.edgeScrims?.length ?? 0, 0, `${v.name}: scene-level edgeScrims must stay empty on light styles`);
      const hookTextOverlays = scene.overlays.filter((o) => o.shotId === "hook");
      assert.ok(hookTextOverlays.length >= 1, `${v.name}: expected hook overlays`);
      for (const ov of hookTextOverlays) {
        assert.equal(ov.backdrop, undefined, `${v.name}/${ov.id}: diffusion hook overlay must be frameless (no backdrop)`);
        assert.equal(ov.textShadow, true, `${v.name}/${ov.id}: diffusion hook overlay must enable textShadow`);
        assert.equal(ov.slot, "top_safe", `${v.name}/${ov.id}: diffusion hook overlay must sit at top_safe`);
      }
      assert.equal(scene.transitionTimingMode, "preserve_total", `${v.name}: voiceoverPath must set preserve_total`);
      assert.equal(scene.audio?.normalizeLoudness, true, `${v.name}: voiceoverPath/bgmPath must enable normalizeLoudness`);
      assert.equal(scene.audio?.ducking?.enabled, true, `${v.name}: voiceover + bgm must enable ducking`);
      assert.ok(scene.overlays.some((o) => o.kind === "logo"), `${v.name}: logoPath must create logo overlay`);
    }
    summaries.push({ name: v.name, ok: critique.ok, errors: critique.errorCount, warnings: critique.warningCount });
  }

  // Verify frameless diffusion hook passes strict critique across ALL 4 text packs in 9:16
  for (const textPack of TEXT_PACK_IDS) {
    const hookScene = composeFromApp({
      uiMap,
      style: "kinetic_mobility",
      cameraPack: "dynamic_whip",
      textPack,
      fxPack: "diagonal_loupe",
      aspectRatio: "9:16",
      diffusionHookPath: DIFFUSION_HOOK_PATH,
    });
    assert.deepEqual(
      hookScene.shots[0].edgeScrims,
      [{ position: "top", colorRgb: [10, 14, 24], opacity: 0.62, heightRatio: 0.36 }],
    );
    for (const s of hookScene.shots.slice(1)) {
      assert.equal(s.edgeScrims, undefined);
    }
    for (const ov of hookScene.overlays.filter((o) => o.shotId === "hook")) {
      assert.equal(ov.backdrop, undefined, `diffusion_${textPack}/${ov.id}: must have no backdrop`);
      assert.equal(ov.textShadow, true, `diffusion_${textPack}/${ov.id}: must have textShadow: true`);
      assert.equal(ov.slot, "top_safe", `diffusion_${textPack}/${ov.id}: must sit at top_safe`);
    }
    const hookCritique = await critiqueScene({ scene: hookScene, strict: true });
    assert.equal(hookCritique.errorCount, 0, `diffusion_${textPack} errors: ${JSON.stringify(hookCritique.issues, null, 2)}`);
    assert.equal(hookCritique.warningCount, 0, `diffusion_${textPack} warnings: ${JSON.stringify(hookCritique.issues, null, 2)}`);
    summaries.push({ name: `diffusion_9x16_${textPack}`, ok: hookCritique.ok, errors: 0, warnings: 0 });
  }
  return summaries;
}

async function testCliCommands(workDir) {
  // 1. CLI `grammars`
  const { stdout: grammarsOut } = await execFileAsync(process.execPath, [CLI_PATH, "grammars"], {
    maxBuffer: 8 * 1024 * 1024,
  });
  const grammarsJson = JSON.parse(grammarsOut);
  assert.deepEqual(grammarsJson.axes.style.map((x) => x.id), [...STORY_STYLE_IDS]);
  assert.deepEqual(grammarsJson.axes.cameraPack.map((x) => x.id), [...CAMERA_PACK_IDS]);
  assert.deepEqual(grammarsJson.axes.textPack.map((x) => x.id), [...TEXT_PACK_IDS]);
  assert.deepEqual(grammarsJson.axes.fxPack.map((x) => x.id), [...FX_PACK_IDS]);

  // 2. CLI `compose-from-app` on real ui-recording.mp4 -> write scene.json
  const cliScenePath = path.join(workDir, "cli-composed-scene.json");
  const { stdout: composeOut } = await execFileAsync(
    process.execPath,
    [
      CLI_PATH,
      "compose-from-app",
      REAL_RECORDING_PATH,
      "--style",
      "dark_neon_pulse",
      "--camera-pack",
      "cinema_macro",
      "--text-pack",
      "split_bold",
      "--fx-pack",
      "light_trace",
      "--aspect",
      "9:16",
      "--brand",
      "App Demo",
      "--cta",
      "Khám phá ngay",
      "--out",
      cliScenePath,
    ],
    { maxBuffer: 16 * 1024 * 1024 },
  );
  const composeSummary = JSON.parse(composeOut);
  assert.equal(composeSummary.ok, true);
  assert.ok(composeSummary.cleanEndSec <= 41.75);
  assert.ok(composeSummary.statusBarPatches >= 1);

  const cliScene = JSON.parse(await readFile(cliScenePath, "utf8"));
  assert.equal(cliScene.schemaVersion, "2.0");

  // 3. CLI `critique --strict` on the CLI-generated scene (must exit 0 with 0 errors & 0 warnings!)
  const { stdout: critiqueOut } = await execFileAsync(
    process.execPath,
    [CLI_PATH, "critique", cliScenePath, "--strict"],
    { maxBuffer: 8 * 1024 * 1024 },
  );
  const critiqueJson = JSON.parse(critiqueOut);
  assert.equal(critiqueJson.ok, true);
  assert.equal(critiqueJson.errorCount, 0);
  assert.equal(critiqueJson.warningCount, 0);

  return { composeSummary, critiqueErrors: critiqueJson.errorCount, critiqueWarnings: critiqueJson.warningCount };
}

async function main() {
  const workDir = resolveWorkDir();
  await mkdir(workDir, { recursive: true });
  try {
    const uiMap = await analyzeAppDeep({ videoPath: REAL_RECORDING_PATH, sampleIntervalSec: 0.25 });
    assert.ok(uiMap.cleanEndSec <= 41.75, `Expected cleanEndSec <= 41.75, got ${uiMap.cleanEndSec}`);
    assert.ok(
      uiMap.detectedStatusBarArtifacts.length >= 1,
      "Expected red iOS recording pill in detectedStatusBarArtifacts",
    );

    testGrammarCatalogAndValidation(uiMap);
    const { pairwise } = await testFourCombosAndDivergence(uiMap);
    const bonusVariants = await testBonusAxesMediaAndAspects(uiMap, workDir);
    const cliReport = await testCliCommands(workDir);

    console.log(
      JSON.stringify(
        {
          ok: true,
          suite: "v31-story-grammar",
          cleanEndSec: uiMap.cleanEndSec,
          statusBarArtifacts: uiMap.detectedStatusBarArtifacts.length,
          combosVerified: FOUR_COMBOS.length,
          minPairwiseOverallPct: Math.min(...pairwise.map((p) => p.overallPct)),
          minPairwiseMeanDimPct: Math.min(...pairwise.map((p) => p.meanDimPct)),
          pairwise,
          bonusVariants,
          cliReport,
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
