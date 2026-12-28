import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { LightingPresetId, TypographyPresetId } from "./presets.js";
import type { AmbientOrbConfig, BackgroundConfigV2, SafeZonePresetId, SceneConfigV2Input } from "./schema.js";

type BlueprintShotInput = SceneConfigV2Input["shots"][number];
type BlueprintOverlayInput = NonNullable<SceneConfigV2Input["overlays"]>[number];

export type ThemePresetId = "apple_light" | "midnight_dark" | "warm_editorial" | "neon_dynamic" | "fintech_ice";
export type PacingBlueprintId = "quick_3act" | "launch_multi_act" | "feature_macro_dof" | "duo_compare";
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

const ASPECT_RESOLUTIONS: Readonly<Record<AspectRatioId, { width: number; height: number }>> = {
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
    id: "midnight_dark", displayName: "Midnight Indigo Dark", lightingPreset: "dramatic_rim", typographyPreset: "minimal_keynote",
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
  { id: "quick_3act", displayName: "Quick 3-Act Ad", targetDurationSec: 8.0, summary: "Graphic hook -> Hero 3D showcase -> Brand endcard." },
  { id: "launch_multi_act", displayName: "Apple Launch Multi-Act", targetDurationSec: 14.0, summary: "Kinetic hook -> Hero sweep -> Macro -> DOF blur -> Trio fan -> Endcard." },
  { id: "feature_macro_dof", displayName: "Feature Macro + DOF", targetDurationSec: 10.0, summary: "Hero reveal -> Diagonal macro close-up -> DOF metric callout -> Endcard." },
  { id: "duo_compare", displayName: "Two-Device Comparison", targetDurationSec: 9.0, summary: "Graphic hook -> Side-by-side 2-device comparison -> Endcard." },
] as const;

function buildBlueprintShots(blueprint: PacingBlueprintId, isVertical: boolean): BlueprintShotInput[] {
  const heroVp = isVertical ? { centerX: 0.5, centerY: 0.585, heightRatio: 0.61 } : { centerX: 0.68, centerY: 0.50, heightRatio: 0.84 };
  const duoLeft = isVertical ? { centerX: 0.30, centerY: 0.60, heightRatio: 0.56 } : { centerX: 0.58, centerY: 0.52, heightRatio: 0.78 };
  const duoRight = isVertical ? { centerX: 0.70, centerY: 0.58, heightRatio: 0.60 } : { centerX: 0.80, centerY: 0.50, heightRatio: 0.82 };
  const dofVp = isVertical ? { centerX: 0.5, centerY: 0.56, heightRatio: 0.64 } : { centerX: 0.5, centerY: 0.52, heightRatio: 0.86 };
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
      { id: "macro", kind: "device", durationSec: 2.6, shadow: { mode: "none", opacity: 0 }, motion: { preset: "diagonal_macro_glide", easing: "ease_in_out_sine", floatAmplitude: 0 } },
      { id: "dof", kind: "device", durationSec: 2.6, viewport: dofVp, blurKeyframes: [{ timeSec: 0, value: 3, easing: "linear" }, { timeSec: 0.35, value: 16, easing: "ease_out_cubic" }], motion: { preset: "gentle_float", easing: "ease_in_out_sine", floatAmplitude: 0.001 } },
      { id: "endcard", kind: "graphic", durationSec: 2.2 },
    ];
  }
  const trioDevs = isVertical
    ? [
        { id: "left", zIndex: 0, viewport: { centerX: 0.25, centerY: 0.60, heightRatio: 0.56 }, motion: { preset: "tilt_settle" as const, easing: "ease_out_back" as const, yawStartDeg: 18, yawEndDeg: 10, floatAmplitude: 0.001 } },
        { id: "right", zIndex: 0, viewport: { centerX: 0.75, centerY: 0.60, heightRatio: 0.56 }, motion: { preset: "tilt_settle" as const, easing: "ease_out_back" as const, yawStartDeg: -18, yawEndDeg: -10, floatAmplitude: 0.001 } },
        { id: "center", zIndex: 1, viewport: { centerX: 0.50, centerY: 0.58, heightRatio: 0.62 }, motion: { preset: "rise_in" as const, easing: "ease_out_back" as const, yawStartDeg: -8, yawEndDeg: 0, floatAmplitude: 0.001 } },
      ]
    : [
        { id: "left", zIndex: 0, viewport: { centerX: 0.56, centerY: 0.54, heightRatio: 0.74 }, motion: { preset: "tilt_settle" as const, easing: "ease_out_back" as const, yawStartDeg: 18, yawEndDeg: 10, floatAmplitude: 0.001 } },
        { id: "right", zIndex: 0, viewport: { centerX: 0.84, centerY: 0.54, heightRatio: 0.74 }, motion: { preset: "tilt_settle" as const, easing: "ease_out_back" as const, yawStartDeg: -18, yawEndDeg: -10, floatAmplitude: 0.001 } },
        { id: "center", zIndex: 1, viewport: { centerX: 0.70, centerY: 0.50, heightRatio: 0.82 }, motion: { preset: "rise_in" as const, easing: "ease_out_back" as const, yawStartDeg: -8, yawEndDeg: 0, floatAmplitude: 0.001 } },
      ];
  return [
    { id: "hook", kind: "graphic", durationSec: 1.8 },
    { id: "hero", kind: "device", durationSec: 3.0, viewport: heroVp, blurKeyframes: [{ timeSec: 0, value: 14, easing: "linear" }, { timeSec: 0.35, value: 0, easing: "ease_out_cubic" }], motion: { preset: "rise_in", easing: "ease_out_back", floatAmplitude: 0.0015 } },
    { id: "macro", kind: "device", durationSec: 2.6, shadow: { mode: "none", opacity: 0 }, motion: { preset: "diagonal_macro_glide", easing: "ease_in_out_sine", floatAmplitude: 0 } },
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
    overlays.push({ id: "bp-hook", kind: "headline", slot: "center", shotId: "hook", text: "Mọi thao tác\n*nhanh gấp đôi.*", fontSizePx: 132, fontWeight: 800, colorRgb: [...theme.inkRgb], accentRgb: [...theme.accentRgb], enterAnimation: "word_stagger", exitAnimation: "none" });
  }
  if (hasShot("hero")) {
    overlays.push({ id: "bp-hero", kind: "headline", slot: textSlot, shotId: "hero", text: "Thiết kế cho\n*trải nghiệm mượt.*", fontSizePx: 104, fontWeight: 800, colorRgb: [...theme.inkRgb], accentRgb: [...theme.accentRgb], enterAnimation: "blur_in", exitAnimation: "none" });
  }
  if (hasShot("dof")) {
    overlays.push({ id: "bp-dof", kind: "counter", slot: "center", shotId: "dof", fontSizePx: 260, fontWeight: 800, colorRgb: [...theme.inkRgb], counter: { from: 0, to: 98, decimals: 0, suffix: "%", unit: "hài lòng", caption: "đo thực tế", locale: "vi-VN", staggerSec: 0.14 }, enterAnimation: "spring_pop", exitAnimation: "none" });
  }
  if (hasShot("duo")) {
    overlays.push({ id: "bp-duo", kind: "headline", slot: textSlot, shotId: "duo", text: "Trước và *sau.*", fontSizePx: 112, fontWeight: 800, colorRgb: [...theme.inkRgb], accentRgb: [...theme.accentRgb], enterAnimation: "blur_in", exitAnimation: "none" });
  }
  if (hasShot("trio")) {
    overlays.push({ id: "bp-trio", kind: "headline", slot: textSlot, shotId: "trio", text: "Mọi màn hình.\n*Một trải nghiệm.*", fontSizePx: 104, fontWeight: 800, colorRgb: [...theme.inkRgb], accentRgb: [...theme.accentRgb], enterAnimation: "fade_up", exitAnimation: "none" });
  }
  if (hasShot("endcard")) {
    overlays.push({ id: "bp-end-title", kind: "headline", slot: "center", shotId: "endcard", text: "Bắt đầu ngay", fontSizePx: 120, fontWeight: 800, colorRgb: [...theme.inkRgb], enterAnimation: "char_blur_in", exitAnimation: "none" });
    overlays.push({ id: "bp-end-cta", kind: "cta_pill", slot: "center", shotId: "endcard", text: "Tải miễn phí", fontSizePx: 42, fontWeight: 700, buttonShape: "pill", accentRgb: [...theme.ctaFillRgb], colorRgb: [...theme.ctaTextRgb], elevationShadow: true, enterAnimation: "spring_pop", exitAnimation: "none" });
  }
  return overlays;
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
 */
export function composeSceneBlueprint(options: {
  theme: ThemePresetId;
  blueprint: PacingBlueprintId;
  aspectRatio?: AspectRatioId;
  safeZone?: SafeZonePresetId;
}): SceneConfigV2Input {
  if (!Object.hasOwn(THEME_CATALOG, options.theme)) {
    throw new Error(`Unknown theme "${String(options.theme)}". Valid: ${Object.keys(THEME_CATALOG).join(", ")}`);
  }
  const theme = THEME_CATALOG[options.theme];
  const aspect: AspectRatioId = options.aspectRatio ?? "9:16";
  const resolution = ASPECT_RESOLUTIONS[aspect];
  const isVertical = resolution.height > resolution.width * 1.1;
  const shots = buildBlueprintShots(options.blueprint, isVertical);
  const overlays = buildBlueprintOverlays(theme, shots, isVertical);
  return {
    schemaVersion: "2.0",
    resolution: { ...resolution },
    fps: 30,
    safeZone: options.safeZone ?? "none",
    lighting: { preset: theme.lightingPreset },
    typographyPreset: theme.typographyPreset,
    background: structuredClone(theme.background),
    backgroundOrbs: theme.backgroundOrbs.map((o) => ({ ...o, colorRgb: [...o.colorRgb] as [number, number, number] })),
    edgeScrims: [{ position: "bottom", colorRgb: [...theme.scrimRgb], opacity: 0.82, heightRatio: 0.34 }],
    shots,
    overlays,
  };
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const GUIDES_DIR = path.resolve(__dirname, "..", "assets", "guides");

export type GuideTopicId =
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
  { id: "workflow", title: "Quy trình 3 bước & tương tác", summary: "Định tuyến 4 nhánh (kể cả v3.1 Track D compose-from-app/grammars), quản lý phiên bản và tái dùng bộ đệm." },
  { id: "storytelling-and-copy", title: "Kể chuyện, phân tích app & chống trùng lặp", summary: "Bóc tách clip bằng analyze-app --deep, ghép 4 trục Story Grammar (compose-from-app), viết copy tiếng Việt và chống lặp." },
  { id: "lighting", title: "Ánh sáng 3 điểm & bảo vệ OLED", summary: "6 mẫu đèn dựng sẵn, tọa độ cầu và cách tách máy đen khỏi nền tối." },
  { id: "camera-and-shots", title: "Cảnh quay, góc máy & 3 hồi", summary: "Hook-Demo-CTA, ghép framing theo tỷ lệ, giới hạn góc nghiêng và focusRect." },
  { id: "color-and-background", title: "Phối màu & dựng nền có điểm nhấn", summary: "Tách khối máy Black Titanium, nền sáng studio, spotlight halo và ảnh hậu cảnh." },
  { id: "typography", title: "Typography chống AI slop & safe-zone", summary: "4 bộ preset chữ, căn trục giữa 9:16, phông tiếng Việt Sandbox và vùng nút che." },
  { id: "audio-and-music", title: "Âm thanh 3 rãnh & prompt nhạc", summary: "Mức dB chuẩn, tự hạ nhạc sidechaincompress và công thức prompt Generate music." },
  { id: "recipes", title: "5 công thức dựng đồng bộ", summary: "Cấu hình khởi đầu chuẩn có điểm nhấn nền cho 5 nhóm sản phẩm phổ biến." },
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
  hookHeadline: string;
  hookSub: string;
  demoHeadline: string;
  ctaLabel: string;
}): SceneConfigV2Input {
  return {
    schemaVersion: "2.0",
    resolution: { width: 1080, height: 1920 },
    fps: 30,
    safeZone: "none",
    lighting: { preset: params.lightingPreset },
    typographyPreset: params.typographyPreset,
    beatSync: { bpm: params.bpm, offsetSec: 0, snapMode: "nearest" },
    shots: [
      { id: "hook", durationSec: 2.6, framing: "bottom_peek", motion: { preset: "rise_in" }, background: structuredClone(params.bgHook) },
      { id: "demo", durationSec: 3.4, framing: "bottom_peek", motion: { preset: "tilt_settle" }, transitionIn: { type: "cut" }, background: structuredClone(params.bgDemo) },
      { id: "cta", durationSec: 2.2, framing: "top_heavy", motion: { preset: "hero_outro" }, background: structuredClone(params.bgCta) },
    ],
    overlays: [
      { id: "headline-hook", kind: "headline", slot: "top_safe", shotId: "hook", text: params.hookHeadline, colorRgb: [...params.inkRgb], enterAnimation: "word_stagger" },
      { id: "sub-hook", kind: "subheadline", slot: "top_safe", shotId: "hook", text: params.hookSub, colorRgb: [...params.mutedRgb], enterAnimation: "fade_up" },
      { id: "headline-demo", kind: "headline", slot: "top_safe", shotId: "demo", text: params.demoHeadline, colorRgb: [...params.inkRgb], enterAnimation: "blur_in" },
      { id: "cta-main", kind: "cta_pill", slot: "bottom_safe", shotId: "cta", text: params.ctaLabel, accentRgb: [...params.ctaFillRgb], colorRgb: [...params.ctaTextRgb], enterAnimation: "spring_pop", exitAnimation: "none" },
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
      hookHeadline: "Gọn gàng hơn\ntrong từng thao tác", hookSub: "Ghi chú và lịch trình cùng một nơi.",
      demoHeadline: "Tìm lại ý tưởng\nchỉ bằng một chạm", ctaLabel: "Dùng thử miễn phí",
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
      hookHeadline: "Tự động hóa\nluồng việc phức tạp", hookSub: "Kết nối dữ liệu ngay trên di động.",
      demoHeadline: "Theo dõi tiến độ\ntheo thời gian thực", ctaLabel: "Khám phá ngay",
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
      hookHeadline: "Giữ trọn nhịp sống\nnhẹ nhàng mỗi ngày", hookSub: "Đặt bàn và lưu hành trình riêng.",
      demoHeadline: "Chọn lịch trình\nphù hợp tâm trạng", ctaLabel: "Bắt đầu hành trình",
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
      hookHeadline: "Bắt nhịp xu hướng\nngay trong tầm tay", hookSub: "Chỉnh nhanh, đăng liền không cần chờ.",
      demoHeadline: "Đổi phong cách\nchỉ sau một chạm", ctaLabel: "Tải ứng dụng ngay",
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
      hookHeadline: "Chuyển tiền quốc tế\ntrong ba giây", hookSub: "Phí minh bạch, tỷ giá thực từng phút.",
      demoHeadline: "Một chạm cho\nmọi hóa đơn", ctaLabel: "Mở tài khoản miễn phí",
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

export type SchemaSectionId = "all" | "scene" | "shot" | "overlay" | "audio";

const SCHEMA_SECTIONS: Readonly<Record<Exclude<SchemaSectionId, "all">, string>> = {
  scene: [
    "## Scene Root (schemaVersion: \"2.0\")",
    "- resolution: { width: 64..3840, height: 64..3840 } (default 1080x1920), fps: 1..60 (default 30)",
    "- deviceId: \"iphone-15-pro-max\", materialMode: \"realistic\"",
    "- safeZone: \"none\" | \"tiktok\" | \"reels\" | \"shorts\" (default \"none\")",
    "- transitionTimingMode?: \"overlap\" | \"preserve_total\" (default \"overlap\"; \"preserve_total\" keeps sum(shot.durationSec) exact)",
    "- lighting: { preset: \"studio_dark\"|\"studio_bright\"|\"dramatic_rim\"|\"soft_editorial\"|\"warm_golden\"|\"dual_color_accent\", envIntensity?, exposure?, lights?: SphericalLight[] }",
    "- typographyPreset: \"editorial_clean\" | \"minimal_keynote\" | \"editorial_serif\" | \"bold_campaign\"",
    "- background: { type: \"solid\", rgb } | { type: \"linear_gradient\", topRgb, bottomRgb } | { type: \"radial_gradient\", innerRgb, outerRgb, centerX, centerY, radius } | { type: \"mesh_gradient\", topLeftRgb, topRightRgb, bottomLeftRgb, bottomRightRgb } | { type: \"image\", path, blur?, dim?, vignette? }",
    "- backgroundOrbs?: [{ colorRgb, opacity: 0..1, centerX, centerY, radius: 0.05..2, driftX?, driftY? }] (max 6; override with [] per shot)",
    "- edgeScrims?: [{ position: \"top\"|\"bottom\", colorRgb, opacity: 0..0.85, heightRatio: 0.1..0.6 }] (max 2)",
    "- screenClip?: { path, startSec?, endSec?, playbackRate?, holdEndFrame?, keepAudio? }",
    "- beatSync?: { bpm: 60..200, offsetSec?, snapMode?: \"nearest\"|\"downbeat\" } | { beatTimesSec: number[] }",
    "- shots: Shot[] (1..32, total <= 60s), overlays?: Overlay[] (0..64), audio?: AudioV2",
  ].join("\n"),
  shot: [
    "## Shot & Multi-Device Layer (shots[])",
    "- id: string, kind: \"device\" | \"graphic\" | \"footage\" (default \"device\"; graphic & footage skip Step 1 in 0ms; footage cannot declare devices[])",
    "- footage?: { path, startSec?: 0, endSec?, playbackRate?: 0.25..4, fit?: \"cover\"|\"contain\", keepAudio?: true, holdEndFrame?: true, dim?: 0..1, vignette?: 0..1 }",
    "- durationSec: 0.1..60, transitionIn?: { type: \"cut\"|\"crossfade\"|\"slide_up\"|\"slide_down\"|\"smooth_left\"|\"smooth_right\"|\"zoom_in\"|\"shape_portal\"|\"circle_iris_out\"|\"circle_iris_in\"|\"whip_zoom\"|\"whip_pan\"|\"diagonal_wipe\"|\"split_curtain_h\"|\"split_curtain_v\"|\"light_sweep\"|\"parallax_push\", durationSec?: 0..2, shape?: \"shield\"|\"circle\"|\"squircle\"|\"pill\", svgPath?, colorRgb?, accentRgb?, centerX?: 0..1, centerY?: 0..1, direction?: \"left\"|\"right\"|\"up\"|\"down\", iconStyle?: \"none\"|\"check\"|\"sparkle_check\", angleDeg?, bandWidthPx?, seamWidthPx?, seamRgb?, lightColorRgb?, intensity?, recedeDim?, recedeScaleDelta? }",
    "- viewport?: { centerX: -0.5..1.5, centerY: -0.5..1.5, heightRatio: 0.15..1.5 } (vertical 9:16 bold presets: hero_large centerY 0.615, heightRatio 0.74 with top_safe; top_bleed_macro centerY 0.14, heightRatio 0.94 with bottom_safe; bottom_bleed_hero centerY 0.72, heightRatio 0.88)",
    "- framing?: \"center\" | \"left_third\" | \"right_third\" | \"bottom_peek\" | \"top_heavy\" | \"hero_large\" | \"top_bleed_macro\" | \"bottom_bleed_hero\"",
    "- motion: { preset: \"rise_in\"|\"orbit_showcase\"|\"focus_zoom\"|\"tilt_settle\"|\"side_dock\"|\"hero_outro\"|\"hero_three_quarter\"|\"low_angle_pitch_reveal\"|\"diagonal_macro_glide\"|\"whip_orbit_reveal\"|\"dolly_hotspot_zoom\"|\"flat_lay_glide\"|\"parallax_duo_stack\"|\"keyframes\"|..., easing: \"linear\"|\"ease_in_out_cubic\"|\"ease_out_cubic\"|\"ease_out_quint\"|\"ease_in_out_sine\"|\"ease_out_back\"|\"smooth_spline\", yawStartDeg?, yawEndDeg?, pitchDeg?, rollDeg?, floatAmplitude?, cameraDistance?, cameraFovDeg?, keyframes?: [{ timeSec, easing?, devicePosition:[x,y,z], deviceRotationDeg:[rx,ry,rz], deviceScale?, cameraPosition?, cameraTarget?, cameraFovDeg? }] }",
    "- glassReflectionIntensity?: 0..3 (Pass-2 screen glass sheen independent of Pass-1 body lights; use 1.2-1.6 on diagonal_macro_glide)",
    "- blurKeyframes?: [{ timeSec, value: 0..40, easing? }], opacityKeyframes?: [{ timeSec, value: 0..1, easing? }]",
    "- Pass-2 screen FX (Step-1 cache invariant, shot or devices[]): screenDimKeyframes?: [{ timeSec, value: 0..1, easing? }], screenBlurKeyframes?: [{ timeSec, value: 0..40, easing? }], screenRedactRects?: [{ u, v, w, h, radiusUv?: 0..0.5, rgb? }], screenPatchRects?: [{ u, v, w, h, mode?: \"edge_sample\"|\"solid\", rgb?, featherPx?: 2 }]",
    "- background?: BackgroundV2, backgroundOrbs?: AmbientOrb[] (pass [] to disable scene orbs), edgeScrims?: EdgeScrim[] (override scene scrims per shot; pass [] to clear), lighting?, shadow?: { mode: \"floating\"|\"floor\"|\"none\", opacity?: 0..1 }",
    "- devices?: DeviceLayer[] (1..4 devices sorted by zIndex; each has id, deviceId?, zIndex, viewport?, motion?, lighting?, shadow?, screenSegment?, focusRect?: [x,y,w,h], blurKeyframes?, opacityKeyframes?, screenDimKeyframes?, screenBlurKeyframes?, screenRedactRects?, screenPatchRects?)",
  ].join("\n"),
  overlay: [
    "## Overlay (overlays[], max 64; short-edge scaled by min(w,h)/1080)",
    "- id: string, kind: \"eyebrow\"|\"headline\"|\"subheadline\"|\"cta_pill\"|\"badge\"|\"logo\"|\"counter\"|\"callout\"|\"donut_chart\"|\"ui_popout\"|\"tap_ripple\"|\"shockwave_ring\"|\"motion_asset\"|\"callout_pointer\"|\"lens_magnifier\"|\"route_trace\"|\"pulse_beacon\"",
    "- timing: shotId? AND/OR startSec?, endSec? OR localStartSec?/localEndSec? (relative to shotId; cannot mix with startSec/endSec); wordTimingsSec?: number[] (relative seconds from overlay startSec; populate via `align-voice`)",
    "- placement: slot?: \"top_safe\"|\"bottom_safe\"|\"left_col\"|\"right_col\"|\"center\" OR anchor?: { xRatio: 0.05..0.95, yRatio: 0.05..0.95 } OR screenUv?: [u, v] (+ deviceId?), offsetXPx?, offsetYPx?, rotationDeg?: -180..180, zIndex?",
    "- text?: string (supports inline *accent* highlight), imagePath?, fontFamily?, fontPath?, fontSizePx?: 1..420, fontWeight?: 100..900, lineHeight?: 0.85..2.0 (uppercase Vietnamese auto-defaults to 1.24, or 1.28 with stacked diacritics), letterSpacingEm?: -0.04..0.25, uppercase?, align?: \"left\"|\"center\"|\"right\"",
    "- flat style fields (top-level on each overlay object, NOT nested under `style`): colorRgb, accentRgb, buttonShape?: \"pill\"|\"square\", paddingXPx?, paddingYPx?, maxWidthRatio?: 0.1..0.95, maxHeightPx?: 1..600, opacity?: 0..1, textShadow?, elevationShadow?, allowScreenOverlap?, glow?: { colorRgb, opacity, radiusPx }, backdrop?: { colorRgb, opacity, radiusPx, paddingPx }",
    "- animations: enterAnimation / exitAnimation: \"none\"|\"fade_up\"|\"slide_in\"|\"scale_pop\"|\"mask_reveal\"|\"blur_in\"|\"word_stagger\"|\"spring_pop\"|\"char_blur_in\"|\"line_stagger\"|\"scale_implode\"|\"highlight_sweep\"|\"split_curtain\", enterDurationSec?, exitDurationSec?, keyframes?: [{ timeSec, easing?, offsetXPx?, offsetYPx?, scale?, rotationDeg?, opacity?, blurPx? }]",
    "- highlightSweep?: { highlightRgb?, highlightTextRgb?, direction?: \"left_to_right\"|\"right_to_left\", padXPx?, padYPx?, radiusPx?, highlightOpacity?, staggerRatio? }; splitCurtain?: { direction?: \"center_h\"|\"center_v\"|\"baseline_up\", lineStaggerSec?, lineStaggerRatio?, slideDistancePx? }",
    "- counter?: { from, to, decimals?: 0..4, prefix?, suffix?, unit?, caption?, locale?, countDurationSec?, staggerSec?: 0..1, unitSizePx?, captionSizePx?, style?: \"standard\"|\"odometer_roll\", odometer?: { rollCycles?, digitHeightFactor?, staggerPerDigit? } }",
    "- callout?: { badgeText?, metaRightText?, subtitle?, iconPath?, cardFillRgb?, cardOpacity?, radiusPx?, minWidthRatio?: 0.1..0.95, paddingXPx?, paddingYPx?, iconSizePx? }",
    "- calloutPointer?: { title?, subtitle?, targetUv?: [u,v], cardAnchor?: { xRatio, yRatio }, lineStyle?: \"straight\"|\"elbow\", cardFillRgb?, titleColorRgb?, subtitleColorRgb?, accentRgb?, accentStripeSide?: \"left\"|\"top\"|\"none\", lineColorRgb?, anchorColorRgb?, elevationShadow? }",
    "- lensMagnifier?: { sourceUvRect: [u,v,w,h], anchor?: { xRatio, yRatio }, radiusPx?: 110, zoomFactor?: 2.0, shape?: \"circle\"|\"squircle\", rimColorRgb?, accentRgb?, showConnector?: true }",
    "- routeTrace?: { waypointsUv: [u,v][], lineStyle?: \"solid\"|\"dashed\", curveMode?: \"polyline\"|\"bezier\", colorRgb?, headColorRgb?, lineWidthPx?: 5, glowBlurPx?: 14, showWaypoints? }",
    "- pulseBeacon?: { coreRadiusPx?: 10, maxRadiusPx?: 72, ringCount?: 3, colorRgb?, coreColorRgb?, softGlow?, glowBlurPx? }",
    "- donut?: { sizePx: 80..900, thicknessRatio: 0.1..0.48, startAngleDeg?, sweepDurationSec?, gapDeg?, centerFillRgb?, slices: [{ value, colorRgb }], centerCounter?: CounterConfig }",
    "- uiPopout?: { sourceUvRect: [u,v,w,h], mode?: \"perspective_match\"|\"flatten_overflow\", style?: \"tactile_card\"|\"neon_frame\" (default \"tactile_card\" borderless), popScale?: 1.07, liftXPx?, liftYPx?, widthRatio?, radiusPx?, borderRgb?, borderWidthPx?, borderOpacity?, glowRgb?, glowOpacity?, glowBlurPx?, elevationShadow?: true, shadowStrength?: 1.0, shadowOffsetXPx?: 12, shadowOffsetYPx?: 28, shadowBlurPx?: 52, opacity?, anchorPx?: [x,y] }",
    "- tapRipple?: { radiusPx?: 64, colorRgb?, ringCount?: 1..8, lineWidthPx?, opacity?, followPopoutId?: string (tracks lifted ui_popout UV & draws above card) }; shockwave?: { startRadiusPx?: 16, endRadiusPx?: 180, colorRgb?, ringCount?: 1..8, lineWidthPx?, glowBlurPx?, opacity? }",
    "- motionAsset?: { kind: \"padlock\"|\"shield_check\"|\"external\", sizePx?, scale?, rotationDeg?, opacity?, colorRgb?, accentRgb?, glowRgb?, glowOpacity?, glowBlurPx?, bodyColorRgb?, shackleColorRgb?, bodyOpacity?, triggerProgress?: 0..1, openAngleDeg?, openLiftRatio?, iconGlyph?, emitShockwave?, shockwaveColorRgb?, shockwaveRadiusPx?, checkRgb?, sparkle?, imagePath?, framePaths?: string[] }",
  ].join("\n"),
  audio: [
    "## Audio (audio)",
    "- clipAudio?: { enabled?: true, volumeDb?: -60..12, fadeInSec?, fadeOutSec? }",
    "- bgm?: { path, startSec?, volumeDb?: -60..12, fadeInSec?, fadeOutSec?, loop?: true }",
    "- voiceover?: { path, startSec?, volumeDb?: -60..12, fadeInSec?, fadeOutSec? }, ducking?: { enabled?: true, thresholdDb?: -60..-6, ratio?: 1.5..20, attackMs?, releaseMs? }",
    "- sfx?: [{ path?, preset?: \"tap_soft\"|\"lock_click\"|\"whoosh_short\"|\"pop_elevate\"|\"shutter_close\"|\"brand_chime\", startSec: 0..60, volumeDb?: -60..12, fadeInSec?, fadeOutSec? }] (max 32; path or preset required)",
    "- normalizeLoudness?: boolean (default false)",
  ].join("\n"),
};

/**
 * Returns a concise, AI-readable JSON schema reference (`< 80` lines) so agents never need
 * to grep or sed `dist/schema.d.ts` to look up exact field names and ranges.
 */
export function getCompactSchemaReference(section: SchemaSectionId = "all"): string {
  if (section === "all") {
    return [SCHEMA_SECTIONS.scene, SCHEMA_SECTIONS.shot, SCHEMA_SECTIONS.overlay, SCHEMA_SECTIONS.audio].join("\n\n");
  }
  if (!Object.hasOwn(SCHEMA_SECTIONS, section)) {
    throw new Error(`Unknown schema section "${String(section)}". Valid: all, scene, shot, overlay, audio`);
  }
  return SCHEMA_SECTIONS[section];
}
