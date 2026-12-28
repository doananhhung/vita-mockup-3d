import type { ExtraMotionPresetId } from "./camera-motions.js";

/**
 * Calibrated v2 Stage 2A creative presets:
 * - 6 studio lighting rigs mapped to spherical lights + HDRI environment
 * - 5 framing presets reserving negative space for overlays
 * - Commercial shot motion presets + focusRect zoom helpers
 */

export type LightingPresetId =
  | "studio_dark"
  | "studio_bright"
  | "dramatic_rim"
  | "soft_editorial"
  | "warm_golden"
  | "dual_color_accent";

export type FramingPresetId =
  | "center"
  | "left_third"
  | "right_third"
  | "bottom_peek"
  | "top_heavy"
  | "hero_large"
  | "top_bleed_macro"
  | "bottom_bleed_hero";

export type TypographyPresetId =
  | "editorial_clean"
  | "minimal_keynote"
  | "editorial_serif"
  | "bold_campaign";

export interface TypographyRoleDefaults {
  fontSizePx: number;
  fontWeight: number;
  lineHeight: number;
  letterSpacingEm: number;
}

export interface TypographyPresetDefinition {
  id: TypographyPresetId;
  displayName: string;
  displayFontFamily: string;
  bodyFontFamily: string;
  defaultAlign: "left" | "center";
  ctaShape: "pill" | "square";
  ctaFillRgb: [number, number, number];
  ctaTextRgb: [number, number, number];
  roles: {
    eyebrow: TypographyRoleDefaults;
    headline: TypographyRoleDefaults;
    subheadline: TypographyRoleDefaults;
    cta_pill: TypographyRoleDefaults;
    badge: TypographyRoleDefaults;
    logo: TypographyRoleDefaults;
    counter: TypographyRoleDefaults;
    callout: TypographyRoleDefaults;
    donut_chart: TypographyRoleDefaults;
  };
}

export const TYPOGRAPHY_PRESETS: Readonly<Record<TypographyPresetId, TypographyPresetDefinition>> = {
  editorial_clean: {
    id: "editorial_clean",
    displayName: "Editorial Clean (Left-aligned Sans)",
    displayFontFamily: "Be Vietnam Pro",
    bodyFontFamily: "Be Vietnam Pro",
    defaultAlign: "left",
    ctaShape: "square",
    ctaFillRgb: [248, 250, 252],
    ctaTextRgb: [12, 15, 22],
    roles: {
      eyebrow: { fontSizePx: 24, fontWeight: 500, lineHeight: 1.25, letterSpacingEm: 0.02 },
      headline: { fontSizePx: 78, fontWeight: 600, lineHeight: 1.08, letterSpacingEm: -0.028 },
      subheadline: { fontSizePx: 30, fontWeight: 400, lineHeight: 1.38, letterSpacingEm: -0.005 },
      cta_pill: { fontSizePx: 28, fontWeight: 600, lineHeight: 1.1, letterSpacingEm: -0.005 },
      badge: { fontSizePx: 22, fontWeight: 500, lineHeight: 1.15, letterSpacingEm: 0 },
      logo: { fontSizePx: 28, fontWeight: 600, lineHeight: 1.1, letterSpacingEm: -0.01 },
      counter: { fontSizePx: 112, fontWeight: 700, lineHeight: 1.0, letterSpacingEm: -0.035 },
      callout: { fontSizePx: 26, fontWeight: 600, lineHeight: 1.25, letterSpacingEm: -0.01 },
      donut_chart: { fontSizePx: 54, fontWeight: 700, lineHeight: 1.05, letterSpacingEm: -0.025 },
    },
  },
  minimal_keynote: {
    id: "minimal_keynote",
    displayName: "Minimal Keynote (Centered Display)",
    displayFontFamily: "Be Vietnam Pro",
    bodyFontFamily: "Inter",
    defaultAlign: "center",
    ctaShape: "pill",
    ctaFillRgb: [250, 250, 252],
    ctaTextRgb: [10, 12, 18],
    roles: {
      eyebrow: { fontSizePx: 24, fontWeight: 500, lineHeight: 1.25, letterSpacingEm: 0.02 },
      headline: { fontSizePx: 82, fontWeight: 600, lineHeight: 1.06, letterSpacingEm: -0.03 },
      subheadline: { fontSizePx: 31, fontWeight: 400, lineHeight: 1.36, letterSpacingEm: -0.004 },
      cta_pill: { fontSizePx: 28, fontWeight: 600, lineHeight: 1.1, letterSpacingEm: -0.004 },
      badge: { fontSizePx: 22, fontWeight: 500, lineHeight: 1.15, letterSpacingEm: 0 },
      logo: { fontSizePx: 28, fontWeight: 600, lineHeight: 1.1, letterSpacingEm: -0.01 },
      counter: { fontSizePx: 118, fontWeight: 700, lineHeight: 1.0, letterSpacingEm: -0.038 },
      callout: { fontSizePx: 26, fontWeight: 600, lineHeight: 1.25, letterSpacingEm: -0.01 },
      donut_chart: { fontSizePx: 56, fontWeight: 700, lineHeight: 1.05, letterSpacingEm: -0.028 },
    },
  },
  editorial_serif: {
    id: "editorial_serif",
    displayName: "Editorial Serif (Serif Display + Clean Sans)",
    displayFontFamily: "Playfair Display",
    bodyFontFamily: "Be Vietnam Pro",
    defaultAlign: "left",
    ctaShape: "square",
    ctaFillRgb: [248, 246, 242],
    ctaTextRgb: [18, 18, 20],
    roles: {
      eyebrow: { fontSizePx: 23, fontWeight: 500, lineHeight: 1.25, letterSpacingEm: 0.02 },
      headline: { fontSizePx: 84, fontWeight: 500, lineHeight: 1.06, letterSpacingEm: -0.02 },
      subheadline: { fontSizePx: 30, fontWeight: 400, lineHeight: 1.4, letterSpacingEm: 0 },
      cta_pill: { fontSizePx: 27, fontWeight: 600, lineHeight: 1.1, letterSpacingEm: 0 },
      badge: { fontSizePx: 22, fontWeight: 500, lineHeight: 1.15, letterSpacingEm: 0 },
      logo: { fontSizePx: 28, fontWeight: 600, lineHeight: 1.1, letterSpacingEm: 0 },
      counter: { fontSizePx: 110, fontWeight: 600, lineHeight: 1.02, letterSpacingEm: -0.025 },
      callout: { fontSizePx: 25, fontWeight: 600, lineHeight: 1.26, letterSpacingEm: 0 },
      donut_chart: { fontSizePx: 54, fontWeight: 600, lineHeight: 1.05, letterSpacingEm: -0.02 },
    },
  },
  bold_campaign: {
    id: "bold_campaign",
    displayName: "Bold Campaign (High-Impact Social)",
    displayFontFamily: "Be Vietnam Pro",
    bodyFontFamily: "Be Vietnam Pro",
    defaultAlign: "left",
    ctaShape: "pill",
    ctaFillRgb: [255, 255, 255],
    ctaTextRgb: [10, 12, 16],
    roles: {
      eyebrow: { fontSizePx: 25, fontWeight: 600, lineHeight: 1.2, letterSpacingEm: 0.01 },
      headline: { fontSizePx: 88, fontWeight: 700, lineHeight: 1.04, letterSpacingEm: -0.032 },
      subheadline: { fontSizePx: 32, fontWeight: 400, lineHeight: 1.35, letterSpacingEm: -0.005 },
      cta_pill: { fontSizePx: 30, fontWeight: 700, lineHeight: 1.1, letterSpacingEm: -0.006 },
      badge: { fontSizePx: 23, fontWeight: 600, lineHeight: 1.15, letterSpacingEm: 0 },
      logo: { fontSizePx: 28, fontWeight: 700, lineHeight: 1.1, letterSpacingEm: -0.01 },
      counter: { fontSizePx: 124, fontWeight: 700, lineHeight: 1.0, letterSpacingEm: -0.04 },
      callout: { fontSizePx: 27, fontWeight: 600, lineHeight: 1.24, letterSpacingEm: -0.01 },
      donut_chart: { fontSizePx: 58, fontWeight: 700, lineHeight: 1.04, letterSpacingEm: -0.03 },
    },
  },
};

export type ShotMotionPresetId =
  | "rise_in"
  | "orbit_showcase"
  | "focus_zoom"
  | "tilt_settle"
  | "side_dock"
  | "hero_outro"
  | "hero_three_quarter"
  | "low_angle_pitch_reveal"
  | "diagonal_macro_glide"
  | ExtraMotionPresetId
  | "hero_reveal"
  | "gentle_float"
  | "turntable_360"
  | "closeup_hold"
  | "keyframes";

export interface SphericalLightSpec {
  role: "key" | "fill" | "rim";
  kind: "spot" | "directional" | "point";
  azimuthDeg: number;
  elevationDeg: number;
  distance: number;
  colorRgb: [number, number, number];
  intensity: number;
  angleDeg?: number;
  softness?: number;
}

export interface LightingPresetDefinition {
  id: LightingPresetId;
  displayName: string;
  envPreset: "studio" | "studio_bright";
  envIntensity: number;
  envRotationDeg: number;
  exposure: number;
  toneMapping: "aces" | "neutral" | "linear";
  lights: SphericalLightSpec[];
}

export const LIGHTING_PRESETS: Readonly<Record<LightingPresetId, LightingPresetDefinition>> = {
  studio_dark: {
    id: "studio_dark",
    displayName: "Studio Dark (Low-key Black Titanium)",
    envPreset: "studio",
    envIntensity: 1.0,
    envRotationDeg: 0,
    exposure: 1.0,
    toneMapping: "aces",
    lights: [
      {
        role: "key",
        kind: "spot",
        azimuthDeg: -8,
        elevationDeg: 10,
        distance: 0.37,
        colorRgb: [250, 252, 255],
        intensity: 0.32,
        angleDeg: 15,
        softness: 0.96,
      },
      {
        role: "rim",
        kind: "directional",
        azimuthDeg: 47,
        elevationDeg: -18,
        distance: 1.0,
        colorRgb: [242, 245, 255],
        intensity: 0.07,
      },
    ],
  },
  studio_bright: {
    id: "studio_bright",
    displayName: "Studio Bright (Clean Keynote)",
    envPreset: "studio_bright",
    envIntensity: 1.0,
    envRotationDeg: 0,
    exposure: 1.0,
    toneMapping: "aces",
    lights: [
      {
        role: "key",
        kind: "spot",
        azimuthDeg: -10,
        elevationDeg: 14,
        distance: 0.42,
        colorRgb: [255, 255, 255],
        intensity: 0.12,
        angleDeg: 22,
        softness: 0.96,
      },
      {
        role: "fill",
        kind: "directional",
        azimuthDeg: 45,
        elevationDeg: 10,
        distance: 1.0,
        colorRgb: [245, 248, 255],
        intensity: 0.08,
      },
    ],
  },
  dramatic_rim: {
    id: "dramatic_rim",
    displayName: "Dramatic Rim (Dark Background Separation)",
    envPreset: "studio",
    envIntensity: 0.95,
    envRotationDeg: 12,
    exposure: 1.02,
    toneMapping: "aces",
    lights: [
      {
        role: "key",
        kind: "spot",
        azimuthDeg: -18,
        elevationDeg: 16,
        distance: 0.38,
        colorRgb: [248, 250, 255],
        intensity: 0.24,
        angleDeg: 14,
        softness: 0.92,
      },
      {
        role: "rim",
        kind: "directional",
        azimuthDeg: -125,
        elevationDeg: 20,
        distance: 1.0,
        colorRgb: [215, 230, 255],
        intensity: 0.48,
      },
      {
        role: "rim",
        kind: "directional",
        azimuthDeg: 125,
        elevationDeg: 16,
        distance: 1.0,
        colorRgb: [235, 242, 255],
        intensity: 0.42,
      },
    ],
  },
  soft_editorial: {
    id: "soft_editorial",
    displayName: "Soft Editorial (Low-Contrast Diffused)",
    envPreset: "studio_bright",
    envIntensity: 0.9,
    envRotationDeg: -15,
    exposure: 1.0,
    toneMapping: "aces",
    lights: [
      {
        role: "key",
        kind: "spot",
        azimuthDeg: -24,
        elevationDeg: 22,
        distance: 0.48,
        colorRgb: [255, 252, 248],
        intensity: 0.26,
        angleDeg: 28,
        softness: 0.98,
      },
      {
        role: "fill",
        kind: "directional",
        azimuthDeg: 52,
        elevationDeg: 12,
        distance: 1.0,
        colorRgb: [238, 244, 252],
        intensity: 0.16,
      },
      {
        role: "rim",
        kind: "directional",
        azimuthDeg: 135,
        elevationDeg: 25,
        distance: 1.0,
        colorRgb: [255, 250, 244],
        intensity: 0.18,
      },
    ],
  },
  warm_golden: {
    id: "warm_golden",
    displayName: "Warm Golden (Lifestyle & Hospitality)",
    envPreset: "studio",
    envIntensity: 1.05,
    envRotationDeg: -22,
    exposure: 1.04,
    toneMapping: "aces",
    lights: [
      {
        role: "key",
        kind: "spot",
        azimuthDeg: -26,
        elevationDeg: 18,
        distance: 0.42,
        colorRgb: [255, 224, 182],
        intensity: 0.38,
        angleDeg: 20,
        softness: 0.94,
      },
      {
        role: "fill",
        kind: "directional",
        azimuthDeg: 58,
        elevationDeg: 8,
        distance: 1.0,
        colorRgb: [210, 228, 255],
        intensity: 0.12,
      },
      {
        role: "rim",
        kind: "directional",
        azimuthDeg: 132,
        elevationDeg: 22,
        distance: 1.0,
        colorRgb: [255, 204, 150],
        intensity: 0.32,
      },
    ],
  },
  dual_color_accent: {
    id: "dual_color_accent",
    displayName: "Dual Color Accent (Cyber / GenZ Rim)",
    envPreset: "studio",
    envIntensity: 0.9,
    envRotationDeg: 0,
    exposure: 1.05,
    toneMapping: "aces",
    lights: [
      {
        role: "key",
        kind: "spot",
        azimuthDeg: -6,
        elevationDeg: 12,
        distance: 0.4,
        colorRgb: [246, 248, 255],
        intensity: 0.22,
        angleDeg: 16,
        softness: 0.95,
      },
      {
        role: "rim",
        kind: "directional",
        azimuthDeg: -118,
        elevationDeg: 14,
        distance: 1.0,
        colorRgb: [76, 178, 255],
        intensity: 0.52,
      },
      {
        role: "rim",
        kind: "directional",
        azimuthDeg: 118,
        elevationDeg: 14,
        distance: 1.0,
        colorRgb: [255, 96, 196],
        intensity: 0.48,
      },
    ],
  },
};

const EXTRA_SHOT_MOTION_PRESETS: readonly ExtraMotionPresetId[] = [
  "whip_orbit_reveal",
  "dolly_hotspot_zoom",
  "flat_lay_glide",
  "parallax_duo_stack",
] as const;

export const SHOT_MOTION_PRESETS: readonly ShotMotionPresetId[] = [
  "rise_in",
  "orbit_showcase",
  "focus_zoom",
  "tilt_settle",
  "side_dock",
  "hero_outro",
  "hero_three_quarter",
  "low_angle_pitch_reveal",
  "diagonal_macro_glide",
  ...EXTRA_SHOT_MOTION_PRESETS,
  "hero_reveal",
  "gentle_float",
  "turntable_360",
  "closeup_hold",
  "keyframes",
] as const;

function cloneLightSpec(light: SphericalLightSpec): SphericalLightSpec {
  return {
    role: light.role,
    kind: light.kind,
    azimuthDeg: light.azimuthDeg,
    elevationDeg: light.elevationDeg,
    distance: light.distance,
    colorRgb: [light.colorRgb[0], light.colorRgb[1], light.colorRgb[2]],
    intensity: light.intensity,
    ...(light.angleDeg !== undefined ? { angleDeg: light.angleDeg } : {}),
    ...(light.softness !== undefined ? { softness: light.softness } : {}),
  };
}

function cloneLightingPreset(preset: LightingPresetDefinition): LightingPresetDefinition {
  return {
    ...preset,
    lights: preset.lights.map(cloneLightSpec),
  };
}

export function listLightingPresets(): LightingPresetDefinition[] {
  return Object.values(LIGHTING_PRESETS).map(cloneLightingPreset);
}

export function getLightingPreset(id: LightingPresetId): LightingPresetDefinition {
  return cloneLightingPreset(LIGHTING_PRESETS[id]);
}

export function listMotionPresets(): ShotMotionPresetId[] {
  return [...SHOT_MOTION_PRESETS];
}

function cloneTypographyPreset(preset: TypographyPresetDefinition): TypographyPresetDefinition {
  return {
    ...preset,
    ctaFillRgb: [preset.ctaFillRgb[0], preset.ctaFillRgb[1], preset.ctaFillRgb[2]],
    ctaTextRgb: [preset.ctaTextRgb[0], preset.ctaTextRgb[1], preset.ctaTextRgb[2]],
    roles: {
      eyebrow: { ...preset.roles.eyebrow },
      headline: { ...preset.roles.headline },
      subheadline: { ...preset.roles.subheadline },
      cta_pill: { ...preset.roles.cta_pill },
      badge: { ...preset.roles.badge },
      logo: { ...preset.roles.logo },
      counter: { ...preset.roles.counter },
      callout: { ...preset.roles.callout },
      donut_chart: { ...preset.roles.donut_chart },
    },
  };
}

export function listTypographyPresets(): TypographyPresetDefinition[] {
  return Object.values(TYPOGRAPHY_PRESETS).map(cloneTypographyPreset);
}

export function getTypographyPreset(id: TypographyPresetId): TypographyPresetDefinition {
  return cloneTypographyPreset(TYPOGRAPHY_PRESETS[id]);
}

/**
 * Computes aspect-ratio-safe UI reference scale from the output short edge (`min(w, h) / 1080`),
 * preventing 16:9 landscape renders from inflating typography, padding, and blur by `1.78x`.
 */
export function computeReferenceScale(width: number, height: number): number {
  if (!Number.isFinite(width) || width <= 0 || !Number.isFinite(height) || height <= 0) {
    throw new Error(`Invalid dimensions (${String(width)}x${String(height)}) for computeReferenceScale`);
  }
  return Math.min(width, height) / 1080;
}

/**
 * Maps legacy `framing` presets onto normalized `viewport` coordinates for multi-device
 * and aspect-ratio-independent composition.
 */
export function resolveFramingViewport(
  framing: FramingPresetId,
  aspectRatio: number,
): { centerX: number; centerY: number; heightRatio: number } {
  const isVertical = aspectRatio < 0.85;
  switch (framing) {
    case "center":
      return { centerX: 0.5, centerY: 0.5, heightRatio: isVertical ? 0.72 : 0.78 };
    case "left_third":
      return { centerX: isVertical ? 0.36 : 0.30, centerY: 0.5, heightRatio: isVertical ? 0.66 : 0.76 };
    case "right_third":
      return { centerX: isVertical ? 0.64 : 0.70, centerY: 0.5, heightRatio: isVertical ? 0.66 : 0.76 };
    case "bottom_peek":
      return { centerX: 0.5, centerY: isVertical ? 0.60 : 0.64, heightRatio: isVertical ? 0.72 : 0.74 };
    case "top_heavy":
      return { centerX: 0.5, centerY: isVertical ? 0.34 : 0.38, heightRatio: isVertical ? 0.68 : 0.76 };
    case "hero_large":
      return { centerX: 0.5, centerY: isVertical ? 0.615 : 0.50, heightRatio: isVertical ? 0.74 : 0.84 };
    case "top_bleed_macro":
      return { centerX: 0.5, centerY: isVertical ? 0.14 : 0.24, heightRatio: isVertical ? 0.94 : 1.04 };
    case "bottom_bleed_hero":
      return { centerX: 0.5, centerY: isVertical ? 0.72 : 0.68, heightRatio: isVertical ? 0.88 : 1.04 };
  }
}

/**
 * Computes world-space device & camera target offsets (in meters) to reserve negative space
 * for typography/CTA according to the chosen `framing` preset, aspect ratio, and real device height.
 */
export function resolveFramingOffset(
  framing: FramingPresetId,
  aspectRatio: number,
  deviceHeightMeters = 0.1599,
): { deviceOffset: [number, number, number]; targetOffset: [number, number, number] } {
  const hScale = Number.isFinite(deviceHeightMeters) && deviceHeightMeters > 0 ? deviceHeightMeters / 0.1599 : 1;
  const wideScale = (aspectRatio >= 1.2 ? 1.55 : aspectRatio >= 0.85 ? 1.15 : 0.72) * hScale;
  const isVertical = aspectRatio < 0.85;
  switch (framing) {
    case "center":
      return { deviceOffset: [0, 0, 0], targetOffset: [0, 0, 0] };
    case "left_third":
      return {
        deviceOffset: [-0.042 * wideScale, 0, 0],
        targetOffset: [0, 0, 0],
      };
    case "right_third":
      return {
        deviceOffset: [0.042 * wideScale, 0, 0],
        targetOffset: [0, 0, 0],
      };
    case "bottom_peek":
      return isVertical
        ? { deviceOffset: [0, -0.020 * hScale, 0], targetOffset: [0, 0.004 * hScale, 0] }
        : { deviceOffset: [0, -0.036 * hScale, 0], targetOffset: [0, 0.006 * hScale, 0] };
    case "top_heavy":
      return isVertical
        ? { deviceOffset: [0, 0.044 * hScale, 0], targetOffset: [0, -0.008 * hScale, 0] }
        : { deviceOffset: [0, 0.036 * hScale, 0], targetOffset: [0, -0.006 * hScale, 0] };
    case "hero_large":
      return isVertical
        ? { deviceOffset: [0, -0.026 * hScale, 0], targetOffset: [0, 0.005 * hScale, 0] }
        : { deviceOffset: [0, 0, 0], targetOffset: [0, 0, 0] };
    case "top_bleed_macro":
      return isVertical
        ? { deviceOffset: [0, 0.068 * hScale, 0], targetOffset: [0, -0.012 * hScale, 0] }
        : { deviceOffset: [0, 0.056 * hScale, 0], targetOffset: [0, -0.01 * hScale, 0] };
    case "bottom_bleed_hero":
      return isVertical
        ? { deviceOffset: [0, -0.048 * hScale, 0], targetOffset: [0, 0.009 * hScale, 0] }
        : { deviceOffset: [0, -0.04 * hScale, 0], targetOffset: [0, 0.008 * hScale, 0] };
  }
}

/**
 * Converts a normalized screen `focusRect` (`[x, y, w, h]` in `0..1`, top-left origin)
 * into a world-space camera look-at target on the active device's display plane
 * and recommended zoom camera distance.
 */
export function resolveFocusZoomTarget(
  focusRect: [number, number, number, number] | undefined,
  baseDistance: number,
  screenSizeMeters: { widthMeters: number; heightMeters: number } = { widthMeters: 0.071438, heightMeters: 0.154374 },
): { targetOffset: [number, number, number]; zoomDistance: number } {
  const screenW = Number.isFinite(screenSizeMeters.widthMeters) && screenSizeMeters.widthMeters > 0 ? screenSizeMeters.widthMeters : 0.071438;
  const screenH = Number.isFinite(screenSizeMeters.heightMeters) && screenSizeMeters.heightMeters > 0 ? screenSizeMeters.heightMeters : 0.154374;
  if (!focusRect) {
    return {
      targetOffset: [0, 0.004 * (screenH / 0.154374), 0],
      zoomDistance: Math.max(0.17, baseDistance * 0.68),
    };
  }
  const [x, y, w, h] = focusRect;
  const cx = x + w * 0.5;
  const cy = y + h * 0.5;
  const worldX = (cx - 0.5) * screenW;
  const worldY = (0.5 - cy) * screenH;
  const areaSpan = Math.max(w, h);
  const zoomFactor = Math.max(0.42, Math.min(0.84, 0.40 + areaSpan * 0.42));
  return {
    targetOffset: [worldX, worldY, 0],
    zoomDistance: Math.max(0.17, baseDistance * zoomFactor),
  };
}

/**
 * Computes exact world-space camera distance and device offset from normalized viewport
 * placement (`centerX`, `centerY`, `heightRatio`), real device height (meters), vertical
 * FOV (degrees), and output aspect ratio.
 */
export function resolveViewportTransform(params: {
  viewport: { centerX: number; centerY: number; heightRatio: number };
  deviceHeightMeters: number;
  cameraFovDeg: number;
  aspectRatio: number;
}): {
  cameraDistance: number;
  deviceOffset: [number, number, number];
  targetOffset: [number, number, number];
} {
  const { viewport, deviceHeightMeters, cameraFovDeg, aspectRatio } = params;
  if (!Number.isFinite(deviceHeightMeters) || deviceHeightMeters <= 0) {
    throw new Error(`Invalid deviceHeightMeters (${String(deviceHeightMeters)}): must be > 0`);
  }
  if (!Number.isFinite(cameraFovDeg) || cameraFovDeg <= 1 || cameraFovDeg >= 175) {
    throw new Error(`Invalid cameraFovDeg (${String(cameraFovDeg)}): must be in (1, 175)`);
  }
  if (!Number.isFinite(aspectRatio) || aspectRatio <= 0) {
    throw new Error(`Invalid aspectRatio (${String(aspectRatio)}): must be > 0`);
  }
  if (!Number.isFinite(viewport.heightRatio) || viewport.heightRatio <= 0) {
    throw new Error(`Invalid viewport.heightRatio (${String(viewport.heightRatio)}): must be > 0`);
  }
  if (!Number.isFinite(viewport.centerX) || !Number.isFinite(viewport.centerY)) {
    throw new Error(`Invalid viewport center (${String(viewport.centerX)}, ${String(viewport.centerY)}): must be finite`);
  }
  const halfTan = Math.tan(((cameraFovDeg * Math.PI) / 180) * 0.5);
  const cameraDistance = deviceHeightMeters / (2 * viewport.heightRatio * halfTan);
  const visibleHeight = 2 * cameraDistance * halfTan;
  const visibleWidth = visibleHeight * aspectRatio;
  const offsetX = (viewport.centerX - 0.5) * visibleWidth;
  const offsetY = (0.5 - viewport.centerY) * visibleHeight;
  return {
    cameraDistance,
    deviceOffset: [offsetX, offsetY, 0],
    targetOffset: [0, 0, 0],
  };
}
