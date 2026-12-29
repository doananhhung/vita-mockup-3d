import { readFile } from "node:fs/promises";
import path from "node:path";
import { PACKAGE_ROOT } from "../package-root.js";
import type { LightingPresetId, TypographyPresetId } from "../scene/presets.js";
import { evaluateScalarKeyframes } from "../render/blur.js";
import { buildStoryboard, FOLDABLE_DEVICE_ID, STORYBOARDS, type StoryboardId } from "./storyboards.js";
import type { AmbientOrbConfig, BackgroundConfigV2, SafeZonePresetId, SceneConfigV2Input } from "../scene/schema.js";

type BlueprintShotInput = SceneConfigV2Input["shots"][number];
type BlueprintOverlayInput = NonNullable<SceneConfigV2Input["overlays"]>[number];

export type ThemePresetId = "apple_light" | "midnight_dark" | "warm_editorial" | "neon_dynamic" | "fintech_ice";
export type PacingBlueprintId = StoryboardId | "quick_3act" | "launch_multi_act" | "feature_macro_dof" | "duo_compare";
export type AspectRatioId = "9:16" | "4:5" | "1:1" | "16:9";

export interface ThemePresetDefinition {
  id: ThemePresetId;
  displayName: string;
  lightingPreset: LightingPresetId;
  typographyPreset: TypographyPresetId;
  background: BackgroundConfigV2;
  backgroundOrbs: AmbientOrbConfig[];
  inkRgb: [number, number, number];
  mutedRgb: [number, number, number];
  accentRgb: [number, number, number];
  ctaFillRgb: [number, number, number];
  ctaTextRgb: [number, number, number];
  scrimRgb: [number, number, number];
}

export interface PacingBlueprintSummary {
  id: PacingBlueprintId;
  displayName: string;
  targetDurationSec: number;
  summary: string;
}

export const ASPECT_RESOLUTIONS: Readonly<Record<AspectRatioId, { width: number; height: number }>> = {
  "9:16": { width: 1080, height: 1920 },
  "4:5": { width: 1080, height: 1350 },
  "1:1": { width: 1080, height: 1080 },
  "16:9": { width: 1920, height: 1080 },
};

const THEME_CATALOG: Readonly<Record<ThemePresetId, ThemePresetDefinition>> = {
  apple_light: {
    id: "apple_light", displayName: "Apple Studio Light", lightingPreset: "studio_bright", typographyPreset: "minimal_keynote",
    background: { type: "solid", rgb: [246, 248, 251] },
    backgroundOrbs: [
      { colorRgb: [74, 222, 128], opacity: 0.15, centerX: 0.18, centerY: 0.14, radius: 0.38, driftX: 0.015, driftY: 0.012 },
      { colorRgb: [96, 165, 250], opacity: 0.14, centerX: 0.84, centerY: 0.82, radius: 0.42, driftX: -0.015, driftY: 0.012 },
    ],
    inkRgb: [10, 12, 16], mutedRgb: [71, 85, 105], accentRgb: [10, 126, 56], ctaFillRgb: [14, 16, 20], ctaTextRgb: [255, 255, 255], scrimRgb: [246, 248, 251],
  },
  midnight_dark: {
    id: "midnight_dark", displayName: "Midnight Indigo Dark", lightingPreset: "studio_m", typographyPreset: "minimal_keynote",
    background: { type: "radial_gradient", innerRgb: [52, 72, 118], outerRgb: [10, 14, 26], centerX: 0.5, centerY: 0.58, radius: 0.78 },
    backgroundOrbs: [
      { colorRgb: [56, 189, 248], opacity: 0.14, centerX: 0.16, centerY: 0.14, radius: 0.42, driftX: 0.015, driftY: 0.012 },
      { colorRgb: [245, 158, 11], opacity: 0.12, centerX: 0.86, centerY: 0.84, radius: 0.42, driftX: -0.015, driftY: 0.012 },
    ],
    inkRgb: [248, 250, 252], mutedRgb: [186, 204, 228], accentRgb: [94, 234, 212], ctaFillRgb: [94, 234, 212], ctaTextRgb: [10, 14, 26], scrimRgb: [10, 14, 26],
  },
  warm_editorial: {
    id: "warm_editorial", displayName: "Warm Sand Editorial", lightingPreset: "soft_editorial", typographyPreset: "editorial_serif",
    background: { type: "radial_gradient", innerRgb: [250, 244, 234], outerRgb: [224, 212, 196], centerX: 0.5, centerY: 0.58, radius: 0.84 },
    backgroundOrbs: [
      { colorRgb: [251, 191, 36], opacity: 0.12, centerX: 0.2, centerY: 0.16, radius: 0.44, driftX: 0.012, driftY: 0.01 },
    ],
    inkRgb: [30, 22, 16], mutedRgb: [84, 68, 56], accentRgb: [154, 52, 18], ctaFillRgb: [34, 24, 18], ctaTextRgb: [250, 245, 238], scrimRgb: [248, 242, 232],
  },
  neon_dynamic: {
    id: "neon_dynamic", displayName: "Dual-Rim Dynamic", lightingPreset: "dual_color_accent", typographyPreset: "bold_campaign",
    background: { type: "radial_gradient", innerRgb: [82, 54, 132], outerRgb: [16, 20, 44], centerX: 0.5, centerY: 0.56, radius: 0.78 },
    backgroundOrbs: [
      { colorRgb: [56, 189, 248], opacity: 0.16, centerX: 0.18, centerY: 0.18, radius: 0.44, driftX: 0.02, driftY: 0.01 },
      { colorRgb: [236, 72, 153], opacity: 0.14, centerX: 0.84, centerY: 0.80, radius: 0.44, driftX: -0.02, driftY: 0.01 },
    ],
    inkRgb: [255, 255, 255], mutedRgb: [216, 226, 244], accentRgb: [56, 189, 248], ctaFillRgb: [255, 255, 255], ctaTextRgb: [16, 20, 44], scrimRgb: [16, 20, 44],
  },
  fintech_ice: {
    id: "fintech_ice", displayName: "Fintech Platinum Ice", lightingPreset: "studio_bright", typographyPreset: "editorial_clean",
    background: { type: "radial_gradient", innerRgb: [244, 248, 255], outerRgb: [208, 220, 238], centerX: 0.5, centerY: 0.58, radius: 0.82 },
    backgroundOrbs: [
      { colorRgb: [37, 99, 235], opacity: 0.12, centerX: 0.82, centerY: 0.16, radius: 0.42, driftX: -0.012, driftY: 0.012 },
    ],
    inkRgb: [12, 20, 36], mutedRgb: [58, 72, 94], accentRgb: [15, 118, 110], ctaFillRgb: [12, 24, 48], ctaTextRgb: [248, 250, 252], scrimRgb: [240, 245, 252],
  },
};

const BLUEPRINT_CATALOG: readonly PacingBlueprintSummary[] = [
  ...STORYBOARDS,
  { id: "quick_3act", displayName: "Quick 3-Act Ad", targetDurationSec: 8.0, summary: "Graphic hook -> Hero 3D showcase -> Brand endcard." },
  { id: "launch_multi_act", displayName: "Apple Launch Multi-Act", targetDurationSec: 14.0, summary: "Kinetic hook -> Hero sweep -> Macro -> DOF blur -> Trio fan -> Endcard." },
  { id: "feature_macro_dof", displayName: "Feature Macro + DOF", targetDurationSec: 10.0, summary: "Hero reveal -> Diagonal macro close-up -> DOF fact card -> Endcard." },
  { id: "duo_compare", displayName: "Two-Device Comparison", targetDurationSec: 9.0, summary: "Graphic hook -> Side-by-side 2-device comparison -> Endcard." },
] as const;

function buildBlueprintShots(blueprint: PacingBlueprintId, isVertical: boolean, aspect: number): BlueprintShotInput[] {
  // In 4:5 a title takes a larger share of the height, so phones stand lower and smaller.
  const isShort = isVertical && aspect > 0.7;
  const heroVp = isVertical ? { centerX: 0.5, centerY: isShort ? 0.72 : 0.60, heightRatio: isShort ? 0.64 : 0.72 } : { centerX: 0.68, centerY: 0.50, heightRatio: 0.84 };
  const duoLeft = isVertical ? { centerX: 0.30, centerY: isShort ? 0.72 : 0.64, heightRatio: isShort ? 0.54 : 0.62 } : { centerX: 0.58, centerY: 0.52, heightRatio: 0.78 };
  const duoRight = isVertical ? { centerX: 0.70, centerY: isShort ? 0.71 : 0.61, heightRatio: isShort ? 0.57 : 0.66 } : { centerX: 0.80, centerY: 0.50, heightRatio: 0.82 };
  const dofVp = isVertical ? { centerX: 0.5, centerY: 0.62, heightRatio: 0.68 } : { centerX: 0.5, centerY: 0.52, heightRatio: 0.86 };
  if (blueprint === "quick_3act") {
    return [
      { id: "hook", kind: "graphic", durationSec: 1.8 },
      { id: "hero", kind: "device", durationSec: 4.0, viewport: heroVp, blurKeyframes: [{ timeSec: 0, value: 12, easing: "linear" }, { timeSec: 0.35, value: 0, easing: "ease_out_cubic" }], motion: { preset: "rise_in", easing: "ease_out_back", floatAmplitude: 0.002 } },
      { id: "endcard", kind: "graphic", durationSec: 2.2 },
    ];
  }
  if (blueprint === "duo_compare") {
    return [
      { id: "hook", kind: "graphic", durationSec: 1.8 },
      {
        id: "duo", kind: "device", durationSec: 4.8,
        devices: [
          { id: "left", zIndex: 0, viewport: duoLeft, motion: { preset: "tilt_settle", easing: "ease_out_back", yawStartDeg: 18, yawEndDeg: 10, floatAmplitude: 0.001 } },
          { id: "right", zIndex: 1, viewport: duoRight, motion: { preset: "rise_in", easing: "ease_out_back", yawStartDeg: -14, yawEndDeg: -8, floatAmplitude: 0.001 } },
        ],
      },
      { id: "endcard", kind: "graphic", durationSec: 2.4 },
    ];
  }
  if (blueprint === "feature_macro_dof") {
    return [
      { id: "hero", kind: "device", durationSec: 2.8, viewport: heroVp, motion: { preset: "rise_in", easing: "ease_out_back", floatAmplitude: 0.0015 } },
      { id: "macro", kind: "device", durationSec: 2.4, shadow: { mode: "none", opacity: 0 }, motion: { preset: "keyframes", easing: "ease_in_out_sine", floatAmplitude: 0, keyframes: [{ timeSec: 0, easing: "linear", devicePosition: [0, 0, 0], deviceRotationDeg: [5, -6, -12], deviceScale: 1, cameraPosition: [0, 0.012, 0.195], cameraTarget: [0, 0.012, 0], cameraFovDeg: 34 }, { timeSec: 2.4, easing: "ease_in_out_sine", devicePosition: [0, 0, 0], deviceRotationDeg: [3, -3, -8], deviceScale: 1, cameraPosition: [0, 0.008, 0.188], cameraTarget: [0, 0.008, 0], cameraFovDeg: 34 }] } },
      { id: "dof", kind: "device", durationSec: 2.6, viewport: dofVp, blurKeyframes: [{ timeSec: 0, value: 3, easing: "linear" }, { timeSec: 0.35, value: 16, easing: "ease_out_cubic" }], motion: { preset: "gentle_float", easing: "ease_in_out_sine", floatAmplitude: 0.001 } },
      { id: "endcard", kind: "graphic", durationSec: 2.2 },
    ];
  }
  const trioDevs = isVertical
    ? [
        { id: "left", zIndex: 0, viewport: { centerX: 0.25, centerY: 0.66, heightRatio: 0.60 }, motion: { preset: "tilt_settle" as const, easing: "ease_out_back" as const, yawStartDeg: 18, yawEndDeg: 10, floatAmplitude: 0.001 } },
        { id: "right", zIndex: 0, viewport: { centerX: 0.75, centerY: 0.66, heightRatio: 0.60 }, motion: { preset: "tilt_settle" as const, easing: "ease_out_back" as const, yawStartDeg: -18, yawEndDeg: -10, floatAmplitude: 0.001 } },
        { id: "center", zIndex: 1, viewport: { centerX: 0.50, centerY: isShort ? 0.73 : 0.64, heightRatio: isShort ? 0.58 : 0.68 }, motion: { preset: "rise_in" as const, easing: "ease_out_back" as const, yawStartDeg: -8, yawEndDeg: 0, floatAmplitude: 0.001 } },
      ]
    : [
        { id: "left", zIndex: 0, viewport: { centerX: 0.56, centerY: 0.54, heightRatio: 0.74 }, motion: { preset: "tilt_settle" as const, easing: "ease_out_back" as const, yawStartDeg: 18, yawEndDeg: 10, floatAmplitude: 0.001 } },
        { id: "right", zIndex: 0, viewport: { centerX: 0.84, centerY: 0.54, heightRatio: 0.74 }, motion: { preset: "tilt_settle" as const, easing: "ease_out_back" as const, yawStartDeg: -18, yawEndDeg: -10, floatAmplitude: 0.001 } },
        { id: "center", zIndex: 1, viewport: { centerX: 0.70, centerY: 0.50, heightRatio: 0.82 }, motion: { preset: "rise_in" as const, easing: "ease_out_back" as const, yawStartDeg: -8, yawEndDeg: 0, floatAmplitude: 0.001 } },
      ];
  return [
    { id: "hook", kind: "graphic", durationSec: 1.8 },
    { id: "hero", kind: "device", durationSec: 3.0, viewport: heroVp, blurKeyframes: [{ timeSec: 0, value: 14, easing: "linear" }, { timeSec: 0.35, value: 0, easing: "ease_out_cubic" }], motion: { preset: "rise_in", easing: "ease_out_back", floatAmplitude: 0.0015 } },
    { id: "macro", kind: "device", durationSec: 2.2, shadow: { mode: "none", opacity: 0 }, motion: { preset: "keyframes", easing: "ease_in_out_sine", floatAmplitude: 0, keyframes: [{ timeSec: 0, easing: "linear", devicePosition: [0, 0, 0], deviceRotationDeg: [5, -6, -12], deviceScale: 1, cameraPosition: [0, 0.012, 0.195], cameraTarget: [0, 0.012, 0], cameraFovDeg: 34 }, { timeSec: 2.2, easing: "ease_in_out_sine", devicePosition: [0, 0, 0], deviceRotationDeg: [3, -3, -8], deviceScale: 1, cameraPosition: [0, 0.008, 0.188], cameraTarget: [0, 0.008, 0], cameraFovDeg: 34 }] } },
    { id: "dof", kind: "device", durationSec: 2.4, viewport: dofVp, blurKeyframes: [{ timeSec: 0, value: 3, easing: "linear" }, { timeSec: 0.35, value: 16, easing: "ease_out_cubic" }], motion: { preset: "gentle_float", easing: "ease_in_out_sine", floatAmplitude: 0.001 } },
    { id: "trio", kind: "device", durationSec: 2.4, devices: trioDevs },
    { id: "endcard", kind: "graphic", durationSec: 2.2 },
  ];
}

function buildBlueprintOverlays(theme: ThemePresetDefinition, shots: BlueprintShotInput[], isVertical: boolean): BlueprintOverlayInput[] {
  const overlays: BlueprintOverlayInput[] = [];
  const textSlot = isVertical ? "top_safe" : "left_col";
  const hasShot = (id: string) => shots.some((s) => s.id === id);
  if (hasShot("hook")) {
    overlays.push({ id: "bp-hook", kind: "headline", slot: "center", shotId: "hook", text: "[Câu mở đầu:\n*lợi ích chính*]", fontSizePx: 132, fontWeight: 800, colorRgb: [...theme.inkRgb], accentRgb: [...theme.accentRgb], enterAnimation: "word_stagger", exitAnimation: "none" });
  }
  if (hasShot("hero")) {
    overlays.push({ id: "bp-hero", kind: "headline", slot: textSlot, shotId: "hero", text: "[Giới thiệu\n*ứng dụng*]", fontSizePx: 104, fontWeight: 800, colorRgb: [...theme.inkRgb], accentRgb: [...theme.accentRgb], enterAnimation: "blur_in", exitAnimation: "none" });
  }
  if (hasShot("macro")) {
    overlays.push({ id: "bp-macro", kind: "headline", slot: "bottom_safe", shotId: "macro", text: "[Thao tác *trong clip*]", fontSizePx: 108, fontWeight: 800, colorRgb: [...theme.inkRgb], accentRgb: [...theme.accentRgb], allowScreenOverlap: true, enterAnimation: "blur_in", exitAnimation: "none" });
  }
  if (hasShot("dof")) {
    // On a card, so that it stays readable over any recording.
    overlays.push({ id: "bp-dof", kind: "headline", slot: "center", shotId: "dof", text: "[Số liệu thật\n*do bạn cung cấp*]", fontSizePx: 92, fontWeight: 800, colorRgb: [...theme.inkRgb], accentRgb: [...theme.accentRgb], backdrop: { colorRgb: [...theme.scrimRgb], opacity: 0.92, radiusPx: 36, paddingPx: 44 }, allowScreenOverlap: true, enterAnimation: "spring_pop", exitAnimation: "none" });
  }
  if (hasShot("duo")) {
    overlays.push({ id: "bp-duo", kind: "headline", slot: textSlot, shotId: "duo", text: "[So sánh *hai máy*]", fontSizePx: 112, fontWeight: 800, colorRgb: [...theme.inkRgb], accentRgb: [...theme.accentRgb], enterAnimation: "blur_in", exitAnimation: "none" });
  }
  if (hasShot("trio")) {
    overlays.push({ id: "bp-trio", kind: "headline", slot: textSlot, shotId: "trio", text: "[Các màn hình\n*chính*]", fontSizePx: 104, fontWeight: 800, colorRgb: [...theme.inkRgb], accentRgb: [...theme.accentRgb], enterAnimation: "blur_in", exitAnimation: "none" });
  }
  if (hasShot("endcard")) {
    overlays.push({ id: "bp-end-title", kind: "headline", slot: "center", shotId: "endcard", text: "[Tên ứng dụng]", fontSizePx: 120, fontWeight: 800, colorRgb: [...theme.inkRgb], enterAnimation: "char_blur_in", exitAnimation: "none" });
    overlays.push({ id: "bp-end-cta", kind: "cta_pill", slot: "center", shotId: "endcard", text: "[Lời kêu gọi]", fontSizePx: 42, fontWeight: 700, buttonShape: "pill", accentRgb: [...theme.ctaFillRgb], colorRgb: [...theme.ctaTextRgb], elevationShadow: true, enterAnimation: "spring_pop", exitAnimation: "none" });
  }
  return overlays;
}

interface RecordingInput {
  path: string;
  durationSec: number;
}

/** How long a shot that begins on the back of the phone takes to turn the screen towards the camera. */
function turnedAwaySec(shot: BlueprintShotInput): number {
  const yaw = (shot.motion?.keyframes ?? []).map(({ timeSec, easing, deviceRotationDeg }) => ({ timeSec, value: deviceRotationDeg?.[1] ?? 0, easing: easing ?? "ease_in_out_cubic" as const }));
  const facing = (timeSec: number) => Math.cos((evaluateScalarKeyframes(yaw, timeSec, 0) * Math.PI) / 180);
  if (yaw.length === 0 || facing(0) >= 0) return 0;
  let timeSec = 0;
  while (timeSec < shot.durationSec && facing(timeSec) < Math.SQRT1_2) timeSec += 0.05;
  return Number(Math.min(timeSec, shot.durationSec).toFixed(2));
}

/** Gives each phone shot the next part of the recording. Shots after its end show the last picture. */
function playThroughShots(shots: BlueprintShotInput[], clip: RecordingInput, wideClip: RecordingInput | undefined): void {
  const part = (recording: RecordingInput, startSec: number) => ({
    path: recording.path, startSec: Number(Math.max(0, Math.min(startSec, recording.durationSec - 0.1)).toFixed(3)), fit: "safe" as const, padRgb: [255, 255, 255] as [number, number, number], keepAudio: false,
  });
  let startSec = 0;
  let wideStartSec = 0;
  for (const shot of shots) {
    if (shot.kind === "graphic") continue;
    const foldable = shot.devices?.filter((device) => device.deviceId === FOLDABLE_DEVICE_ID) ?? [];
    if (wideClip && foldable.length > 0) {
      for (const device of foldable) {
        device.screenSegment = part(wideClip, wideStartSec);
        device.coverScreenSegment = part(clip, 0);
      }
      wideStartSec += shot.durationSec;
      continue;
    }
    // The recording waits while the phone shows its back.
    const waitSec = turnedAwaySec(shot);
    shot.screenSegment = { ...part(clip, startSec), ...(waitSec > 0 && waitSec < shot.durationSec ? { playAtSec: waitSec } : {}) };
    startSec = Number((startSec + shot.durationSec - waitSec).toFixed(3));
  }
}

export function listThemePresets(): ThemePresetDefinition[] {
  return Object.values(THEME_CATALOG).map((t) => structuredClone(t));
}

export function listPacingBlueprints(): PacingBlueprintSummary[] {
  return BLUEPRINT_CATALOG.map((b) => ({ ...b }));
}

/**
 * Composes a valid `schemaVersion: "2.0"` scene from orthogonal `theme` x `blueprint` x `aspectRatio`
 * axes using `v2.2+` first-principles primitives (`viewport`, `graphic`, `backgroundOrbs`, `blurKeyframes`).
 * All copy is a placeholder in square brackets: a template must not make claims about a product.
 */
export function composeSceneBlueprint(options: {
  theme: ThemePresetId;
  blueprint: PacingBlueprintId;
  aspectRatio?: AspectRatioId;
  safeZone?: SafeZonePresetId;
  deviceId?: string;
  /** A recording to show on every phone. It plays on from shot to shot. */
  clip?: RecordingInput;
  /** A landscape recording of the same app, for the inner display of a foldable phone. */
  wideClip?: RecordingInput;
}): SceneConfigV2Input {
  if (!Object.hasOwn(THEME_CATALOG, options.theme)) {
    throw new Error(`Unknown theme "${String(options.theme)}". Valid: ${Object.keys(THEME_CATALOG).join(", ")}`);
  }
  const theme = THEME_CATALOG[options.theme];
  const aspect: AspectRatioId = options.aspectRatio ?? "9:16";
  const resolution = ASPECT_RESOLUTIONS[aspect];
  const isVertical = resolution.height > resolution.width * 1.1;
  const storyboard = STORYBOARDS.find((entry) => entry.id === options.blueprint);
  let shots: BlueprintShotInput[];
  let overlays: BlueprintOverlayInput[];
  if (storyboard) {
    ({ shots, overlays } = buildStoryboard(storyboard.id, { theme, ...resolution, deviceId: options.deviceId }));
  } else {
    shots = buildBlueprintShots(options.blueprint, isVertical, resolution.width / resolution.height);
    overlays = buildBlueprintOverlays(theme, shots, isVertical);
  }
  if (options.clip) playThroughShots(shots, options.clip, options.wideClip);
  return {
    schemaVersion: "2.0",
    ...(options.deviceId ? { deviceId: options.deviceId } : {}),
    resolution: { ...resolution },
    fps: 30,
    safeZone: options.safeZone ?? "none",
    lighting: { preset: theme.lightingPreset },
    typographyPreset: theme.typographyPreset,
    background: structuredClone(theme.background),
    backgroundOrbs: theme.backgroundOrbs.map((o) => ({ ...o, colorRgb: [...o.colorRgb] as [number, number, number] })),
    ...(storyboard ? {} : { edgeScrims: [{ position: "bottom", colorRgb: [...theme.scrimRgb], opacity: 0.82, heightRatio: 0.34 }] }),
    shots,
    overlays,
  };
}

const GUIDES_DIR = path.join(PACKAGE_ROOT, "assets", "guides");

export type GuideTopicId =
  | "creative-direction"
  | "scene"
  | "emphasis"
  | "editing"
  | "troubleshooting"
  | "workflow"
  | "storytelling-and-copy"
  | "lighting"
  | "camera-and-shots"
  | "color-and-background"
  | "typography"
  | "audio-and-music"
  | "recipes";

export type RecipeId =
  | "apple_minimal"
  | "tech_dark"
  | "warm_lifestyle"
  | "genz_dynamic"
  | "fintech_trust";

export interface GuideTopicSummary {
  id: GuideTopicId;
  title: string;
  summary: string;
}

export interface RecipeTemplateSummary {
  id: RecipeId;
  displayName: string;
  targetCategory: string;
  lightingPreset: LightingPresetId;
  typographyPreset: TypographyPresetId;
}

const GUIDE_CATALOG: readonly GuideTopicSummary[] = [
  { id: "creative-direction", title: "Nghĩ ý tưởng quảng cáo", summary: "Đọc trước khi tạo video mới: phân biệt tạo mới, biến thể, chỉnh sửa; chọn thông điệp và ý tưởng khác nhau." },
  { id: "scene", title: "Write a 2.0 scene", summary: "Shots, camera, one take over several shots, two-colour text, purpose." },
  { id: "emphasis", title: "Point at the real UI", summary: "Rings and lifted cards that stay on the UI, also while it scrolls." },
  { id: "editing", title: "Change a finished video", summary: "What an edit draws again, approvals, another recording, other shapes, handoff." },
  { id: "troubleshooting", title: "When a check or a render fails", summary: "What to do for each message, and when to stop repeating an edit." },
  { id: "workflow", title: "Quy trình 3 bước & tương tác", summary: "Bắt đầu từ yêu cầu, quản lý phiên bản và tái dùng bộ đệm." },
  { id: "lighting", title: "Ánh sáng 3 điểm & bảo vệ OLED", summary: "6 mẫu đèn dựng sẵn, tọa độ cầu và cách tách máy đen khỏi nền tối." },
  { id: "camera-and-shots", title: "Cảnh quay, góc máy & 3 hồi", summary: "Hook-Demo-CTA, ghép framing theo tỷ lệ, giới hạn góc nghiêng và focusRect." },
  { id: "color-and-background", title: "Phối màu & dựng nền có điểm nhấn", summary: "Tách khối thiết bị, nền sáng studio, spotlight halo và ảnh hậu cảnh." },
  { id: "typography", title: "Typography chống AI slop & safe-zone", summary: "4 bộ preset chữ, căn trục giữa 9:16, phông tiếng Việt Sandbox và vùng nút che." },
  { id: "audio-and-music", title: "Âm thanh 3 rãnh & prompt nhạc", summary: "Mức dB chuẩn, tự hạ nhạc sidechaincompress và công thức prompt Generate music." },
  { id: "storytelling-and-copy", title: "Kể chuyện và viết lời", summary: "Chọn điều để kể, viết lời cho từng phần của brief và ba câu tự hỏi trước khi render." },
  { id: "recipes", title: "Chọn kịch bản và công thức", summary: "3 kịch bản dựng sẵn tùy chọn và khi nào dùng, cùng 5 công thức màu theo ngành hàng." },
] as const;

interface RecipeEntry {
  meta: RecipeTemplateSummary;
  buildScene: () => SceneConfigV2Input;
}

function buildThreeActRecipe(params: {
  lightingPreset: LightingPresetId;
  typographyPreset: TypographyPresetId;
  bgHook: BackgroundConfigV2;
  bgDemo: BackgroundConfigV2;
  bgCta: BackgroundConfigV2;
  inkRgb: [number, number, number];
  mutedRgb: [number, number, number];
  ctaFillRgb: [number, number, number];
  ctaTextRgb: [number, number, number];
  bpm: number;
}): SceneConfigV2Input {
  return {
    schemaVersion: "2.0",
    resolution: { width: 1080, height: 1920 },
    fps: 30,
    safeZone: "tiktok",
    lighting: { preset: params.lightingPreset },
    typographyPreset: params.typographyPreset,
    beatSync: { bpm: params.bpm, offsetSec: 0, snapMode: "nearest" },
    shots: [
      { id: "hook", durationSec: 2.6, framing: "bottom_peek", motion: { preset: "rise_in" }, background: structuredClone(params.bgHook) },
      { id: "demo", durationSec: 3.4, framing: "bottom_peek", motion: { preset: "tilt_settle" }, transitionIn: { type: "crossfade", durationSec: 0.3 }, background: structuredClone(params.bgDemo) },
      { id: "cta", durationSec: 2.2, framing: "top_heavy", motion: { preset: "hero_outro" }, background: structuredClone(params.bgCta) },
    ],
    overlays: [
      { id: "headline-hook", kind: "headline", slot: "top_safe", shotId: "hook", text: "[Lợi ích chính\ncủa ứng dụng]", colorRgb: [...params.inkRgb], enterAnimation: "mask_reveal" },
      { id: "sub-hook", kind: "subheadline", slot: "top_safe", shotId: "hook", text: "[Một câu giải thích lợi ích]", colorRgb: [...params.mutedRgb], enterAnimation: "fade_up" },
      { id: "headline-demo", kind: "headline", slot: "top_safe", shotId: "demo", text: "[Tính năng thấy\ntrong bản quay]", colorRgb: [...params.inkRgb], enterAnimation: "fade_up" },
      { id: "cta-main", kind: "cta_pill", slot: "bottom_safe", shotId: "cta", text: "[Lời kêu gọi]", accentRgb: [...params.ctaFillRgb], colorRgb: [...params.ctaTextRgb], enterAnimation: "scale_pop", exitAnimation: "none" },
    ],
  };
}

const RECIPE_CATALOG: Readonly<Record<RecipeId, RecipeEntry>> = {
  apple_minimal: {
    meta: { id: "apple_minimal", displayName: "Tối giản kiểu Apple", targetCategory: "Ứng dụng năng suất, phần cứng", lightingPreset: "studio_bright", typographyPreset: "minimal_keynote" },
    buildScene: () => buildThreeActRecipe({
      lightingPreset: "studio_bright", typographyPreset: "minimal_keynote",
      bgHook: { type: "radial_gradient", innerRgb: [252, 253, 255], outerRgb: [222, 229, 240], centerX: 0.5, centerY: 0.62, radius: 0.85 },
      bgDemo: { type: "radial_gradient", innerRgb: [248, 251, 255], outerRgb: [212, 222, 238], centerX: 0.5, centerY: 0.62, radius: 0.85 },
      bgCta: { type: "radial_gradient", innerRgb: [252, 253, 255], outerRgb: [222, 229, 240], centerX: 0.5, centerY: 0.38, radius: 0.85 },
      inkRgb: [15, 23, 42], mutedRgb: [64, 78, 98],
      ctaFillRgb: [15, 23, 42], ctaTextRgb: [248, 250, 252], bpm: 118,
    }),
  },
  tech_dark: {
    meta: { id: "tech_dark", displayName: "Công nghệ nền tối có quầng sáng", targetCategory: "SaaS, AI, công cụ kỹ thuật", lightingPreset: "dramatic_rim", typographyPreset: "editorial_clean" },
    buildScene: () => buildThreeActRecipe({
      lightingPreset: "dramatic_rim", typographyPreset: "editorial_clean",
      bgHook: { type: "radial_gradient", innerRgb: [64, 88, 130], outerRgb: [14, 19, 30], centerX: 0.5, centerY: 0.62, radius: 0.72 },
      bgDemo: { type: "radial_gradient", innerRgb: [58, 96, 138], outerRgb: [14, 20, 32], centerX: 0.5, centerY: 0.62, radius: 0.76 },
      bgCta: { type: "radial_gradient", innerRgb: [64, 88, 130], outerRgb: [14, 19, 30], centerX: 0.5, centerY: 0.38, radius: 0.72 },
      inkRgb: [248, 250, 252], mutedRgb: [196, 208, 226],
      ctaFillRgb: [248, 250, 252], ctaTextRgb: [11, 14, 20], bpm: 120,
    }),
  },
  warm_lifestyle: {
    meta: { id: "warm_lifestyle", displayName: "Đời sống tông cát ấm", targetCategory: "Ẩm thực, du lịch, wellness", lightingPreset: "soft_editorial", typographyPreset: "editorial_serif" },
    buildScene: () => buildThreeActRecipe({
      lightingPreset: "soft_editorial", typographyPreset: "editorial_serif",
      bgHook: { type: "radial_gradient", innerRgb: [250, 244, 234], outerRgb: [224, 212, 196], centerX: 0.5, centerY: 0.62, radius: 0.84 },
      bgDemo: { type: "mesh_gradient", topLeftRgb: [244, 236, 224], topRightRgb: [230, 218, 202], bottomLeftRgb: [248, 241, 230], bottomRightRgb: [220, 206, 188] },
      bgCta: { type: "radial_gradient", innerRgb: [250, 244, 234], outerRgb: [224, 212, 196], centerX: 0.5, centerY: 0.38, radius: 0.84 },
      inkRgb: [30, 22, 16], mutedRgb: [84, 68, 56],
      ctaFillRgb: [34, 24, 18], ctaTextRgb: [250, 245, 238], bpm: 96,
    }),
  },
  genz_dynamic: {
    meta: { id: "genz_dynamic", displayName: "GenZ năng động", targetCategory: "Giải trí, mua sắm, mạng xã hội", lightingPreset: "dual_color_accent", typographyPreset: "bold_campaign" },
    buildScene: () => buildThreeActRecipe({
      lightingPreset: "dual_color_accent", typographyPreset: "bold_campaign",
      bgHook: { type: "mesh_gradient", topLeftRgb: [34, 48, 94], topRightRgb: [94, 42, 102], bottomLeftRgb: [26, 76, 122], bottomRightRgb: [64, 38, 94] },
      bgDemo: { type: "radial_gradient", innerRgb: [86, 58, 136], outerRgb: [20, 26, 54], centerX: 0.5, centerY: 0.62, radius: 0.78 },
      bgCta: { type: "mesh_gradient", topLeftRgb: [28, 68, 118], topRightRgb: [96, 44, 106], bottomLeftRgb: [30, 40, 82], bottomRightRgb: [56, 32, 86] },
      inkRgb: [255, 255, 255], mutedRgb: [216, 226, 244],
      ctaFillRgb: [255, 255, 255], ctaTextRgb: [18, 22, 42], bpm: 124,
    }),
  },
  fintech_trust: {
    meta: { id: "fintech_trust", displayName: "Tài chính bạch kim", targetCategory: "Ngân hàng số, ví điện tử, đầu tư", lightingPreset: "studio_bright", typographyPreset: "editorial_clean" },
    buildScene: () => buildThreeActRecipe({
      lightingPreset: "studio_bright", typographyPreset: "editorial_clean",
      bgHook: { type: "radial_gradient", innerRgb: [244, 248, 255], outerRgb: [204, 217, 236], centerX: 0.5, centerY: 0.62, radius: 0.82 },
      bgDemo: { type: "mesh_gradient", topLeftRgb: [232, 240, 252], topRightRgb: [214, 228, 246], bottomLeftRgb: [240, 245, 252], bottomRightRgb: [200, 216, 238] },
      bgCta: { type: "radial_gradient", innerRgb: [244, 248, 255], outerRgb: [204, 217, 236], centerX: 0.5, centerY: 0.38, radius: 0.82 },
      inkRgb: [12, 20, 36], mutedRgb: [58, 72, 94],
      ctaFillRgb: [12, 24, 48], ctaTextRgb: [248, 250, 252], bpm: 112,
    }),
  },
};

export function listGuideTopics(): GuideTopicSummary[] {
  return GUIDE_CATALOG.map((entry) => ({ ...entry }));
}

export async function readGuideTopic(
  topic: string,
): Promise<{ id: GuideTopicId; title: string; markdown: string }> {
  const normalized = topic.trim().toLowerCase();
  const matched = GUIDE_CATALOG.find((entry) => entry.id === normalized);
  if (!matched) {
    const valid = GUIDE_CATALOG.map((entry) => entry.id).join(", ");
    throw new Error(`Unknown guide topic "${topic}". Valid topics: ${valid}`);
  }
  const markdown = await readFile(path.join(GUIDES_DIR, `${matched.id}.md`), "utf8");
  return { id: matched.id, title: matched.title, markdown };
}

export function listRecipeTemplates(): RecipeTemplateSummary[] {
  return Object.values(RECIPE_CATALOG).map((entry) => ({ ...entry.meta }));
}

export function getRecipeTemplate(id: RecipeId): SceneConfigV2Input {
  if (!Object.hasOwn(RECIPE_CATALOG, id)) {
    const valid = Object.keys(RECIPE_CATALOG).join(", ");
    throw new Error(`Unknown recipe "${String(id)}". Valid recipes: ${valid}`);
  }
  return RECIPE_CATALOG[id].buildScene();
}

export type SchemaSectionId = "all" | "scene" | "shot" | "overlay" | "audio" | "brief";

// test/schema.test.mjs checks every field name, quoted value and a..b range here against the schema.
const SCHEMA_SECTIONS: Readonly<Record<Exclude<SchemaSectionId, "all">, string>> = {
  scene: [
    '## Scene root (schemaVersion: "2.0"). Unknown keys are errors.',
    '- resolution?: { width: 64..3840, height: 64..3840 } (default 1080x1920), fps?: 1..60 (default 30)',
    '- targetDurationSec?: number (<= 60; the length that was asked for. A crossfade or slide overlaps two shots, so the video is shorter than the sum of its shots. validate counts the frames, and render refuses another length)',
    '- deviceId?: string (default "iphone-18-pro-max"; the `devices` command lists all), materialMode?: "realistic"',
    '- safeZone?: "none" | "tiktok" | "reels" | "shorts" (default "none")',
    '- typographyPreset?: "editorial_clean" | "minimal_keynote" | "editorial_serif" | "bold_campaign"',
    '- lighting?: { preset?: "studio_m"|"studio_dark"|"studio_bright"|"dramatic_rim"|"soft_editorial"|"warm_golden"|"dual_color_accent", effects?: { finish?, lens?, glass?, softShadow? } (boolean flags, default true), envPreset?, envIntensity?: 0..5, envRotationDeg?, exposure?: 0.1..4, toneMapping?: "aces"|"neutral"|"linear", spotIntensity?: 0..5, lights?: SphericalLight[] }',
    '- SphericalLight: { role: "key"|"fill"|"rim", kind?: "spot"|"directional"|"point", azimuthDeg: -180..180, elevationDeg: -90..90, intensity: 0..10, distance?, colorRgb?, angleDeg?: 3..80, softness?: 0..1 }',
    '- shadow?: { mode?: "floating"|"floor"|"none", opacity?: 0..1, offsetY? }, glassReflectionIntensity?: 0..1',
    '- background?: { type: "transparent" } | { type: "solid", rgb } | { type: "linear_gradient", topRgb, bottomRgb } | { type: "radial_gradient", innerRgb, outerRgb, centerX?, centerY?, radius? } | { type: "mesh_gradient", topLeftRgb, topRightRgb, bottomLeftRgb, bottomRightRgb } | { type: "image", path, blur?: 0..60, dim?: 0..1, vignette?: 0..1 }',
    '- backgroundOrbs?: [{ colorRgb, centerX, centerY, opacity?: 0..1, radius?: 0.05..2, driftX?, driftY? }] (max 6; override with [] per shot)',
    '- edgeScrims?: [{ position: "top"|"bottom", colorRgb?, opacity?: 0..0.85, heightRatio?: 0.1..0.6 }] (max 2)',
    '- screenClip?: ScreenSegment (for shots without their own screenSegment)',
    '- ScreenSegment: { path, matrix?: "auto"|"bt601"|"bt709", startSec?, endSec?, playAtSec? (seconds into the shot; the first picture waits until then), playbackRate?: 0.25..4, holdEndFrame?, keepAudio?, fit?: "contain"|"cover"|"safe", padRgb? (use safe for UI near a camera or rounded corner, match padRgb to the app background) }',
    '- beatSync?: { bpm?: 40..240, beatTimesSec?: number[], offsetSec?, snapMode?: "nearest"|"floor"|"ceil" } (bpm or beatTimesSec)',
    '- shots: Shot[] (1..32, total <= 60s), overlays?: Overlay[] (max 64), audio?: Audio',
    '- purpose?: "feature_demo"|"tutorial"|"brand"|"device"|"mood" (what the video is for. feature_demo has to show a result, tutorial an action and its result, both with a rect in recordings; the others promise nothing about the app. A scene with recordings and no purpose counts as feature_demo; one that plays a recording and has neither is refused)',
    '- recordings?: [{ path, sha256?, moments?: [{ id, kind: "action"|"result", startSec, endSec?, rect?: [x,y,w,h], expect?, minVisibleSec?: 1..30, check? }] }] (max 8; what the video must show of each recording. Times in seconds and rect in pixels of the recording. An action needs endSec, a result must stay minVisibleSec, default 1. check is an open point that swap-recording writes: settle it, then remove it. Leave sha256 to the moments command)',
  ].join("\n"),
  shot: [
    '## Shot (shots[])',
    '- id, kind?: "device" | "graphic" (graphic has no phone), durationSec (<= 60)',
    '- transitionIn?: { type?: "cut"|"crossfade"|"slide_up"|"slide_down"|"smooth_left"|"smooth_right"|"zoom_in", durationSec?: 0..2 }',
    '- viewport?: { centerX?: -0.5..1.5, centerY?: -0.5..1.5, heightRatio?: 0.15..1.5 } (preferred over framing)',
    '- framing?: "center" | "left_third" | "right_third" | "bottom_peek" | "top_heavy"',
    '- motion?: { preset?: "rise_in"|"orbit_showcase"|"focus_zoom"|"tilt_settle"|"side_dock"|"hero_outro"|"hero_three_quarter"|"low_angle_pitch_reveal"|"diagonal_macro_glide"|"hero_reveal"|"gentle_float"|"turntable_360"|"closeup_hold"|"keyframes", easing?: "linear"|"ease_in_out_cubic"|"ease_out_cubic"|"ease_out_quint"|"ease_in_out_sine"|"ease_out_back"|"smooth_spline", yawStartDeg?, yawEndDeg?, pitchDeg?, rollDeg?, floatAmplitude? (metres, 0.003 by default; a phone is about 0.16 high), cameraDistance?, cameraFovDeg?: 15..80, keyframes?: [{ timeSec, easing?, devicePosition?, deviceRotationDeg?, deviceScale?, cameraPosition?, cameraTarget?, cameraFovDeg? }] }',
    '- screenSegment?: ScreenSegment, focusRect?: [x,y,w,h] as shares of the screen',
    '- action?: { startSec, endSec, rect: [x,y,w,h], textPx?, tilt?: "left"|"right"|"none" (default "left") } computes a readable close-up: times in seconds of the recording, rect and textPx in its pixels. Needs motion.preset "focus_zoom" and no devices, focusRect or keyframes',
    '- emphasis?: [Emphasis] (max 16; marks a part of the recording and stays on it; see `guide emphasis`)',
    '- Emphasis: { id, type: "ring"|"card", device? (with several phones), region: [x,y,w,h] (shares of the recording), startSec?, endSec? (seconds of the shot), easeSec?: 0..3, follow?: { atSec, region?, visible?: [y,y] (top and bottom of the part that scrolls) }, track?: [{ atSec, region }], whenHidden?: "error"|"hide" }',
    '- ring: { colorRgb?, widthPx?: 1..40, paddingPx?: 0..120, shape?: "rounded"|"ellipse", roundness?: 0..1, opacity?: 0.05..1, glow?: 0..1, motion?: "fade"|"draw"|"pop"|"pulse" }; card: { width?: 0.1..1, area?: [x,y,w,h] (shares of the frame), shadow?: "standard"|"layered", allowDuplicate? }',
    '- deviceBlurPx?: 0..40, deviceBlurStartSec?, blurKeyframes?: [{ timeSec, value, easing? }], opacityKeyframes?: [{ timeSec, value, easing? }]',
    '- foldKeyframes?: [{ timeSec, value: 0..1, easing? }] (foldable phones only; 0 open, 1 shut), coverScreenSegment?: ScreenSegment (outer display; default: screenSegment)',
    '- background?, backgroundOrbs?, lighting?, shadow?, glassReflectionIntensity?: as at the root',
    '- devices?: [{ id, deviceId?, zIndex?, framing?, viewport?, motion?, lighting?, shadow?, glassReflectionIntensity?, screenSegment?, focusRect?, blurPx?: 0..40, blurStartSec?, blurKeyframes?, opacityKeyframes?, foldKeyframes?, coverScreenSegment? }] (1..4; motion defaults to the shot, and so do framing, viewport and focusRect when there is one phone)',
  ].join("\n"),
  overlay: [
    '## Overlay (overlays[]; sizes scale with the short side / 1080). Every field below stands directly in the overlay; only counter, callout, donut, glow and backdrop are objects of their own.',
    '- id, kind: "eyebrow"|"headline"|"subheadline"|"cta_pill"|"badge"|"logo"|"counter"|"callout"|"donut_chart"',
    '- When: shotId?, startSec?, endSec? (shotId alone: that whole shot; startSec and endSec: seconds of the finished video, not of the shot; none of them: the whole video)',
    '- Where: slot?: "top_safe"|"bottom_safe"|"left_col"|"right_col"|"center", or anchor?: { xRatio: 0.05..0.95, yRatio: 0.05..0.95 }; offsetXPx?, offsetYPx?, rotationDeg?: -180..180, zIndex?',
    '- text?: (inline *accent* highlight), imagePath?, fontFamily?, fontPath?, fontSizePx? (<= 420), fontWeight?: 100..900, lineHeight?: 0.85..2 (leave out for uppercase Vietnamese), letterSpacingEm?: -0.04..0.25, uppercase?, textShadow?, align?: "left"|"center"|"right"',
    '- Look: colorRgb? (letters), accentRgb? (words between *stars*; the fill of a cta_pill, whose letters are colorRgb; the tint of a badge), buttonShape?: "pill"|"square", paddingXPx?: 0..160, paddingYPx?: 0..160, maxWidthRatio?: 0.1..0.95, maxHeightPx? (<= 600), opacity?: 0..1, elevationShadow?, allowScreenOverlap?, glow?: { colorRgb, opacity?, radiusPx? }, backdrop?: { colorRgb?, opacity?: 0..1, radiusPx?: 0..64, paddingPx?: 0..48 }',
    '- Movement: enterAnimation?, exitAnimation?: "none"|"fade_up"|"slide_in"|"scale_pop"|"mask_reveal"|"blur_in"|"word_stagger"|"spring_pop"|"char_blur_in", enterDurationSec?: 0..2, exitDurationSec?: 0..2, keyframes?: [{ timeSec, easing?, offsetXPx?, offsetYPx?, scale?, rotationDeg?, opacity?, blurPx?: 0..40 }]',
    '- counter?: { from, to, decimals?: 0..4, prefix?, suffix?, unit?, caption?, locale?, countDurationSec?, staggerSec?: 0..1, unitSizePx?, captionSizePx? }',
    '- callout?: { badgeText?, metaRightText?, subtitle?, iconPath?, cardFillRgb?, cardOpacity?: 0.1..1, radiusPx?: 0..96, minWidthRatio?: 0.1..0.95, paddingXPx?: 4..120, paddingYPx?: 4..120, iconSizePx? }',
    '- donut?: { slices: [{ value, colorRgb }], sizePx?: 80..900, thicknessRatio?: 0.1..0.48, startAngleDeg?, sweepDurationSec?: 0..10, gapDeg?: 0..8, centerFillRgb?, centerCounter? }',
  ].join("\n"),
  brief: [
    '## Brief (the input of `direct`, not a part of a scene). Unknown keys are errors.',
    '- purpose: "feature_demo"|"tutorial"|"brand"|"device"|"mood"',
    '- recording: { path, sha256?, moments?: [{ id, kind: "action"|"result", startSec, endSec?, rect?: [x,y,w,h], expect?, minVisibleSec?: 1..30, check? }] } (max 12; as in recordings of a scene. An action needs endSec; take check out once you have looked)',
    '- copy: { hook?: string[] (max 3), problem?, promise?, moments?: { [id of a moment]: caption, or "" for none }, facts?: string[] (max 3), factsTitle?, strengths?: string[] (max 2), overview?, name?, cta? } (up to 80 characters each; *accent* and line breaks work. promise, name, cta and a caption for each moment are asked for in missing; the others add a shot each)',
    '- aspect?: "9:16"|"4:5"|"1:1"|"16:9" (default "9:16"), safeZone?: "none"|"tiktok"|"reels"|"shorts" (default "tiktok" for 9:16, else "none")',
    '- theme?: "apple_light"|"midnight_dark"|"warm_editorial"|"neon_dynamic"|"fintech_ice" (default "apple_light"), brandRgb?: [r,g,b] (button, emphasis, word shots), deviceId?',
    '- pace?: "lively"|"calm" (default "lively"), maxDurationSec?: 5..60, music?: path, variant?: 0..1000 (other camera moves)',
    '- choices?: { [shotId]: a name from alternatives in decisions }, without?: string[] (shots to leave out)',
    '- Example: { "purpose": "feature_demo", "recording": { "path": "app.mp4", "moments": [{ "id": "pick", "kind": "action", "startSec": 2.1, "endSec": 2.6, "rect": [40,900,300,120] }, { "id": "done", "kind": "result", "startSec": 4, "rect": [40,300,800,500] }] }, "copy": { "hook": ["..."], "promise": "...", "moments": { "pick": "...", "done": "..." }, "name": "...", "cta": "..." } }',
  ].join("\n"),
  audio: [
    '## Audio (audio)',
    '- clipAudio?: { enabled?, volumeDb?: -60..12, fadeInSec?, fadeOutSec? } (every clip with keepAudio is heard)',
    '- bgm?: { path, startSec?, volumeDb?: -60..12, fadeInSec?, fadeOutSec?, loop? }',
    '- voiceover?: { path, startSec?, volumeDb?: -60..12, fadeInSec?, fadeOutSec? }',
    '- ducking?: { enabled?, thresholdDb?: -60..-6, ratio?: 1.5..20, attackMs?: 5..500, releaseMs?: 50..2000 }',
    '- sfx?: [{ path, startSec: 0..60, volumeDb?: -60..12, fadeInSec?, fadeOutSec? }] (max 32)',
    '- normalizeLoudness?: boolean (brings the mix to -14 LUFS, as loud as other ads; default true with music or a voiceover, false keeps your levels)',
  ].join("\n"),
};

/**
 * Returns a concise, AI-readable JSON schema reference (`< 80` lines) so agents never need
 * to grep or sed `dist/scene/schema.d.ts` to look up exact field names and ranges.
 */
export function getCompactSchemaReference(section: SchemaSectionId = "all"): string {
  if (section === "all") {
    return [SCHEMA_SECTIONS.scene, SCHEMA_SECTIONS.shot, SCHEMA_SECTIONS.overlay, SCHEMA_SECTIONS.audio].join("\n\n");
  }
  if (!Object.hasOwn(SCHEMA_SECTIONS, section)) {
    throw new Error(`Unknown schema section "${String(section)}". Valid: all, ${Object.keys(SCHEMA_SECTIONS).join(", ")}`);
  }
  return SCHEMA_SECTIONS[section];
}
