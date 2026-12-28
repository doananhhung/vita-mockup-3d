import { z } from "zod";
import {
  getLightingPreset,
  getTypographyPreset,
  type FramingPresetId,
  type LightingPresetId,
  type ShotMotionPresetId,
  type SphericalLightSpec,
  type TypographyPresetId,
  type TypographyRoleDefaults,
} from "./presets.js";
import { EXTRA_MOTION_PRESETS } from "./camera-motions.js";
import type { MotionAssetKind, PadlockShackleMotion } from "./micro-fx.js";
import type { LensMagnifierShape, RouteTraceCurveMode, RouteTraceStyle } from "./micro-fx-extra.js";
import type { UiPopoutMode, UiPopoutStyle } from "./popout.js";
import { SFX_PRESET_IDS } from "./sfx-presets.js";
import type { CalloutAccentStripeSide, CalloutLineStyle, SplitCurtainDirection } from "./text-fx.js";
import { CUSTOM_TRANSITION_TYPES, EXTRA_TRANSITION_TYPES } from "./transitions.js";

export const rgbTupleSchema = z.tuple([
  z.number().int().min(0).max(255),
  z.number().int().min(0).max(255),
  z.number().int().min(0).max(255),
]);

export const easingSchema = z.enum([
  "linear",
  "ease_in_out_cubic",
  "ease_out_cubic",
  "ease_out_quint",
  "ease_in_out_sine",
  "ease_out_back",
  "smooth_spline",
]);
export type EasingId = z.infer<typeof easingSchema>;

export const viewportPlacementSchema = z.object({
  centerX: z.number().min(-0.5).max(1.5).default(0.5),
  centerY: z.number().min(-0.5).max(1.5).default(0.5),
  heightRatio: z.number().min(0.15).max(1.5).default(0.72),
});
export type ViewportPlacementConfig = z.infer<typeof viewportPlacementSchema>;

export const scalarKeyframeSchema = z.object({
  timeSec: z.number().min(0).max(60),
  value: z.number().finite(),
  easing: easingSchema.default("ease_out_cubic"),
});
export type ScalarKeyframe = z.infer<typeof scalarKeyframeSchema>;

export const blurKeyframeSchema = scalarKeyframeSchema.extend({
  value: z.number().min(0).max(40),
});

export const opacityKeyframeSchema = scalarKeyframeSchema.extend({
  value: z.number().min(0).max(1),
});

export const screenDimKeyframeSchema = scalarKeyframeSchema.extend({
  value: z.number().min(0).max(1),
});

export const screenScrimKeyframeSchema = opacityKeyframeSchema;

export const screenRedactRectSchema = z
  .object({
    u: z.number().min(0).max(1),
    v: z.number().min(0).max(1),
    w: z.number().positive().max(1),
    h: z.number().positive().max(1),
    radiusUv: z.number().min(0).max(0.5).default(0),
    rgb: rgbTupleSchema.default([224, 230, 238]),
  })
  .refine((r) => r.u + r.w <= 1.0001 && r.v + r.h <= 1.0001, {
    message: "screenRedactRect [u, v, w, h] must fit inside [0, 1] x [0, 1]",
  });
export type ScreenRedactRectConfig = z.infer<typeof screenRedactRectSchema>;

export const screenPatchModeSchema = z.enum(["edge_sample", "solid"]);
export type ScreenPatchMode = z.infer<typeof screenPatchModeSchema>;

export const screenPatchRectSchema = z
  .object({
    u: z.number().min(0).max(1),
    v: z.number().min(0).max(1),
    w: z.number().positive().max(1),
    h: z.number().positive().max(1),
    mode: screenPatchModeSchema.default("edge_sample"),
    rgb: rgbTupleSchema.optional(),
    featherPx: z.number().min(0).max(64).default(2),
  })
  .refine((r) => r.u + r.w <= 1.0001 && r.v + r.h <= 1.0001, {
    message: "screenPatchRect [u, v, w, h] must fit inside [0, 1] x [0, 1]",
  })
  .refine((r) => r.mode !== "solid" || r.rgb !== undefined, {
    message: 'screenPatchRect with mode "solid" requires rgb',
  });
export interface ScreenPatchRectConfig {
  u: number;
  v: number;
  w: number;
  h: number;
  mode: ScreenPatchMode;
  rgb?: [number, number, number];
  featherPx: number;
}

export const ambientOrbSchema = z.object({
  colorRgb: rgbTupleSchema,
  opacity: z.number().min(0).max(1).default(0.18),
  centerX: z.number().min(-0.5).max(1.5),
  centerY: z.number().min(-0.5).max(1.5),
  radius: z.number().min(0.05).max(2.0).default(0.42),
  driftX: z.number().min(-0.25).max(0.25).default(0),
  driftY: z.number().min(-0.25).max(0.25).default(0),
});
export type AmbientOrbConfig = z.infer<typeof ambientOrbSchema>;

export const overlayGlowSchema = z.object({
  colorRgb: rgbTupleSchema,
  opacity: z.number().min(0).max(1).default(0.35),
  radiusPx: z.number().positive().max(240).default(48),
});
export type OverlayGlowConfig = z.infer<typeof overlayGlowSchema>;

export const overlayKeyframe2DSchema = z.object({
  timeSec: z.number().min(0).max(60),
  easing: easingSchema.default("ease_out_cubic"),
  offsetXPx: z.number().finite().optional(),
  offsetYPx: z.number().finite().optional(),
  scale: z.number().positive().max(4).optional(),
  rotationDeg: z.number().min(-180).max(180).optional(),
  opacity: z.number().min(0).max(1).optional(),
  blurPx: z.number().min(0).max(40).optional(),
});
export type OverlayKeyframe2D = z.infer<typeof overlayKeyframe2DSchema>;

export const vec3Schema = z.tuple([
  z.number().finite(),
  z.number().finite(),
  z.number().finite(),
]);

export const aspectPresetSchema = z.enum(["9:16", "1:1", "4:5", "16:9"]);
export const safeZonePresetSchema = z.enum(["none", "tiktok", "reels", "shorts"]);
export type SafeZonePresetId = z.infer<typeof safeZonePresetSchema>;

export const typographyPresetIdSchema = z.enum([
  "editorial_clean",
  "minimal_keynote",
  "editorial_serif",
  "bold_campaign",
]);

export const overlayButtonShapeSchema = z.enum(["pill", "square"]);
export type OverlayButtonShape = z.infer<typeof overlayButtonShapeSchema>;

export const edgeScrimSchema = z.object({
  position: z.enum(["top", "bottom"]),
  colorRgb: rgbTupleSchema.default([8, 10, 16]),
  opacity: z.number().min(0).max(0.85).default(0.55),
  heightRatio: z.number().min(0.1).max(0.6).default(0.32),
});
export type EdgeScrimConfig = z.infer<typeof edgeScrimSchema>;

export const shotKindSchema = z.enum(["device", "graphic", "footage"]);
export type ShotKind = z.infer<typeof shotKindSchema>;

export const footageSourceKindSchema = z.enum(["diffusion", "live_action", "still_motion"]);
export type FootageSourceKind = z.infer<typeof footageSourceKindSchema>;

export const footageGradeSchema = z.object({
  contrast: z.number().min(0.5).max(1.8).optional(),
  saturation: z.number().min(0).max(2.0).optional(),
  brightness: z.number().min(-0.3).max(0.3).optional(),
  warmth: z.number().min(-0.3).max(0.3).optional(),
});
export interface FootageGradeConfig {
  contrast?: number;
  saturation?: number;
  brightness?: number;
  warmth?: number;
}

export const footageSchema = z
  .object({
    path: z.string().min(1),
    startSec: z.number().min(0).default(0),
    endSec: z.number().positive().optional(),
    playbackRate: z.number().min(0.25).max(4.0).default(1.0),
    fit: z.enum(["cover", "contain"]).default("cover"),
    keepAudio: z.boolean().default(true),
    holdEndFrame: z.boolean().default(true),
    dim: z.number().min(0).max(1).default(0),
    vignette: z.number().min(0).max(1).default(0),
    sourceKind: footageSourceKindSchema.optional(),
    grade: footageGradeSchema.optional(),
  })
  .refine((cfg) => cfg.endSec === undefined || cfg.endSec > cfg.startSec, {
    message: "footage.endSec must be strictly greater than startSec",
  });
export interface FootageConfig {
  path: string;
  startSec: number;
  endSec?: number;
  playbackRate: number;
  fit: "cover" | "contain";
  keepAudio: boolean;
  holdEndFrame: boolean;
  dim: number;
  vignette: number;
  sourceKind?: FootageSourceKind;
  grade?: FootageGradeConfig;
}

export const overlayKindSchema = z.enum([
  "eyebrow",
  "headline",
  "subheadline",
  "cta_pill",
  "badge",
  "logo",
  "counter",
  "callout",
  "donut_chart",
  "ui_popout",
  "tap_ripple",
  "shockwave_ring",
  "motion_asset",
  "callout_pointer",
  "lens_magnifier",
  "route_trace",
  "pulse_beacon",
]);
export type OverlayKind = z.infer<typeof overlayKindSchema>;

export const overlaySlotSchema = z.enum(["top_safe", "bottom_safe", "left_col", "right_col", "center"]);
export type OverlaySlotId = z.infer<typeof overlaySlotSchema>;

export const overlayAnimationSchema = z.enum([
  "none",
  "fade_up",
  "slide_in",
  "scale_pop",
  "mask_reveal",
  "blur_in",
  "word_stagger",
  "spring_pop",
  "char_blur_in",
  "line_stagger",
  "scale_implode",
  "highlight_sweep",
  "split_curtain",
]);
export type OverlayAnimationId = z.infer<typeof overlayAnimationSchema>;

export const shotTransitionTypeSchema = z.enum([
  "cut",
  "crossfade",
  "slide_up",
  "slide_down",
  "smooth_left",
  "smooth_right",
  "zoom_in",
  ...CUSTOM_TRANSITION_TYPES,
  ...EXTRA_TRANSITION_TYPES,
]);
export type ShotTransitionType = z.infer<typeof shotTransitionTypeSchema>;

export const transitionShapeSchema = z.enum(["shield", "circle", "squircle", "pill"]);
export type TransitionShape = z.infer<typeof transitionShapeSchema>;

export const transitionDirectionSchema = z.enum(["left", "right", "up", "down"]);
export type TransitionDirection = z.infer<typeof transitionDirectionSchema>;

export const transitionIconStyleSchema = z.enum(["none", "check", "sparkle_check"]);
export type TransitionIconStyle = z.infer<typeof transitionIconStyleSchema>;

export const transitionPortalStyleSchema = z.enum(["clean_cutout", "framed"]);
export type TransitionPortalStyle = z.infer<typeof transitionPortalStyleSchema>;

export const shotTransitionSchema = z.object({
  type: shotTransitionTypeSchema.default("cut"),
  durationSec: z.number().min(0).max(2).optional(),
  shape: transitionShapeSchema.optional(),
  svgPath: z.string().trim().min(1).max(4096).optional(),
  colorRgb: rgbTupleSchema.optional(),
  accentRgb: rgbTupleSchema.optional(),
  centerX: z.number().min(0).max(1).optional(),
  centerY: z.number().min(0).max(1).optional(),
  direction: transitionDirectionSchema.optional(),
  iconStyle: transitionIconStyleSchema.optional(),
  portalStyle: transitionPortalStyleSchema.optional(),
  ringWidthPx: z.number().min(0).max(200).optional(),
  angleDeg: z.number().min(-180).max(180).optional(),
  bandWidthPx: z.number().min(0).max(600).optional(),
  seamWidthPx: z.number().min(0).max(200).optional(),
  seamRgb: rgbTupleSchema.optional(),
  lightColorRgb: rgbTupleSchema.optional(),
  intensity: z.number().min(0).max(2).optional(),
  pushScale: z.number().min(0).max(0.3).optional(),
  dimStrength: z.number().min(0).max(0.9).optional(),
  smearRatio: z.number().min(0.1).max(0.9).optional(),
  featherPx: z.number().min(0.5).max(120).optional(),
  bloomIntensity: z.number().min(0).max(2).optional(),
  sweepWidthRatio: z.number().min(0.1).max(0.9).optional(),
  recedeDim: z.number().min(0).max(0.9).optional(),
  recedeScaleDelta: z.number().min(0).max(0.3).optional(),
});
export type ShotTransitionConfig = z.infer<typeof shotTransitionSchema>;

export const counterStyleSchema = z.enum(["standard", "odometer_roll"]);
export type CounterStyle = z.infer<typeof counterStyleSchema>;

export const counterOdometerConfigSchema = z.object({
  rollCycles: z.number().int().min(0).max(5).optional(),
  digitHeightFactor: z.number().min(0.8).max(2.0).optional(),
  staggerPerDigit: z.number().min(0).max(0.5).optional(),
});
export type CounterOdometerConfig = z.infer<typeof counterOdometerConfigSchema>;

export const counterConfigSchema = z.object({
  from: z.number().finite(),
  to: z.number().finite(),
  decimals: z.number().int().min(0).max(4).default(0),
  prefix: z.string().max(16).optional(),
  suffix: z.string().max(24).optional(),
  unit: z.string().max(32).optional(),
  caption: z.string().max(80).optional(),
  locale: z
    .string()
    .min(2)
    .max(16)
    .default("en-US")
    .refine(
      (val) => {
        try {
          new Intl.NumberFormat(val);
          return true;
        } catch {
          return false;
        }
      },
      { message: 'counter.locale must be a valid BCP 47 language tag (e.g. "en-US", "vi-VN")' },
    ),
  countDurationSec: z.number().positive().max(10).optional(),
  staggerSec: z.number().min(0).max(1).default(0),
  unitSizePx: z.number().positive().max(240).optional(),
  captionSizePx: z.number().positive().max(180).optional(),
  style: counterStyleSchema.optional(),
  odometer: counterOdometerConfigSchema.optional(),
});
export type CounterConfig = z.infer<typeof counterConfigSchema>;

export const donutSliceSchema = z.object({
  value: z.number().finite().positive(),
  colorRgb: rgbTupleSchema,
});
export type DonutSliceConfig = z.infer<typeof donutSliceSchema>;

export const donutChartConfigSchema = z
  .object({
    sizePx: z.number().min(80).max(900).default(440),
    thicknessRatio: z.number().min(0.1).max(0.48).default(0.24),
    startAngleDeg: z.number().finite().default(-90),
    sweepDurationSec: z.number().min(0).max(10).default(0.9),
    gapDeg: z.number().min(0).max(8).default(2),
    centerFillRgb: rgbTupleSchema.default([255, 255, 255]),
    slices: z.array(donutSliceSchema).min(1).max(12),
    centerCounter: counterConfigSchema.optional(),
  })
  .refine((cfg) => cfg.slices.reduce((acc, s) => acc + s.value, 0) > 0, {
    message: "donut_chart slices must have total value > 0",
  });
export type DonutChartConfig = z.infer<typeof donutChartConfigSchema>;

export const calloutConfigSchema = z.object({
  subtitle: z.string().max(120).optional(),
  badgeText: z.string().max(40).optional(),
  metaRightText: z.string().max(32).optional(),
  iconPath: z.string().min(1).optional(),
  cardFillRgb: rgbTupleSchema.default([255, 255, 255]),
  cardOpacity: z.number().min(0.1).max(1).default(0.96),
  radiusPx: z.number().min(0).max(96).default(24),
  minWidthRatio: z.number().min(0.1).max(0.95).optional(),
  paddingXPx: z.number().min(4).max(120).optional(),
  paddingYPx: z.number().min(4).max(120).optional(),
  iconSizePx: z.number().positive().max(200).optional(),
});
export type CalloutConfig = z.infer<typeof calloutConfigSchema>;

export const overlayAnchorSchema = z.object({
  xRatio: z.number().min(0.05).max(0.95),
  yRatio: z.number().min(0.05).max(0.95),
});
export type OverlayAnchorConfig = z.infer<typeof overlayAnchorSchema>;

export const anchorOriginXSchema = z.enum(["left", "center", "right"]);
export type AnchorOriginX = z.infer<typeof anchorOriginXSchema>;

export const anchorOriginYSchema = z.enum(["top", "center", "bottom"]);
export type AnchorOriginY = z.infer<typeof anchorOriginYSchema>;

export const sfxPresetIdSchema = z.enum(SFX_PRESET_IDS);

export const sfxTrackSchema = z
  .object({
    path: z.string().min(1).optional(),
    preset: sfxPresetIdSchema.optional(),
    startSec: z.number().min(0).max(60),
    volumeDb: z.number().min(-60).max(12).default(-6),
    fadeInSec: z.number().min(0).max(2).default(0.01),
    fadeOutSec: z.number().min(0).max(2).default(0.04),
  })
  .refine((track) => track.path !== undefined || track.preset !== undefined, {
    message: "SFX track requires either path or preset",
  });
export type SfxTrackConfig = z.infer<typeof sfxTrackSchema>;

export const uiPopoutModeSchema = z.enum(["perspective_match", "flatten_overflow"]);
export const uiPopoutStyleSchema = z.enum(["tactile_card", "neon_frame"]);

const uvRectSchema = z
  .tuple([
    z.number().min(0).max(1),
    z.number().min(0).max(1),
    z.number().positive().max(1),
    z.number().positive().max(1),
  ])
  .refine(([u, v, w, h]) => u + w <= 1.0001 && v + h <= 1.0001, {
    message: "sourceUvRect [u, v, w, h] must fit inside [0, 1] x [0, 1]",
  });

export const uiPopoutConfigSchema = z.object({
  sourceUvRect: uvRectSchema,
  mode: uiPopoutModeSchema.default("perspective_match"),
  style: uiPopoutStyleSchema.default("tactile_card"),
  popScale: z.number().positive().max(4).default(1.07),
  liftXPx: z.number().finite().default(0),
  liftYPx: z.number().finite().default(0),
  zLiftMeters: z.number().min(0).max(0.15).default(0.012),
  thicknessMeters: z.number().min(0).max(0.02).default(0.0022),
  sideEdgeRgb: rgbTupleSchema.optional(),
  autoScreenDim: z.number().min(0).max(0.85).default(0),
  sheenOpacity: z.number().min(0).max(0.5).default(0),
  widthRatio: z.number().min(0.05).max(1.2).optional(),
  radiusPx: z.number().min(0).max(128).default(16),
  borderRgb: rgbTupleSchema.optional(),
  borderWidthPx: z.number().min(0).max(32).default(2),
  borderOpacity: z.number().min(0).max(1).default(0.9),
  glowRgb: rgbTupleSchema.optional(),
  glowOpacity: z.number().min(0).max(1).default(0.35),
  glowBlurPx: z.number().min(0).max(240).default(28),
  elevationShadow: z.boolean().default(true),
  shadowStrength: z.number().min(0).max(2).default(1.0),
  shadowOffsetXPx: z.number().finite().default(12),
  shadowOffsetYPx: z.number().finite().default(28),
  shadowBlurPx: z.number().min(0).max(240).default(52),
  opacity: z.number().min(0).max(1).optional(),
  anchorPx: z.tuple([z.number().finite(), z.number().finite()]).optional(),
});
export interface UiPopoutOverlayConfig {
  sourceUvRect: [number, number, number, number];
  mode: UiPopoutMode;
  style: UiPopoutStyle;
  popScale: number;
  liftXPx: number;
  liftYPx: number;
  zLiftMeters?: number;
  thicknessMeters?: number;
  sideEdgeRgb?: [number, number, number];
  autoScreenDim?: number;
  sheenOpacity?: number;
  widthRatio?: number;
  radiusPx: number;
  borderRgb?: [number, number, number];
  borderWidthPx: number;
  borderOpacity: number;
  glowRgb?: [number, number, number];
  glowOpacity: number;
  glowBlurPx: number;
  elevationShadow: boolean;
  shadowStrength: number;
  shadowOffsetXPx: number;
  shadowOffsetYPx: number;
  shadowBlurPx: number;
  opacity?: number;
  anchorPx?: [number, number];
}

export const tapRippleConfigSchema = z.object({
  radiusPx: z.number().positive().max(600).default(64),
  colorRgb: rgbTupleSchema.optional(),
  ringCount: z.number().int().min(1).max(8).default(2),
  lineWidthPx: z.number().positive().max(32).optional(),
  opacity: z.number().min(0).max(1).default(0.9),
  followPopoutId: z.string().min(1).optional(),
});
export interface TapRippleConfig {
  radiusPx: number;
  colorRgb?: [number, number, number];
  ringCount: number;
  lineWidthPx?: number;
  opacity: number;
  followPopoutId?: string;
}

export const shockwaveConfigSchema = z.object({
  startRadiusPx: z.number().min(0).max(600).default(16),
  endRadiusPx: z.number().positive().max(1600).default(180),
  colorRgb: rgbTupleSchema.optional(),
  ringCount: z.number().int().min(1).max(8).default(2),
  lineWidthPx: z.number().positive().max(48).default(4),
  glowBlurPx: z.number().min(0).max(160).default(16),
  opacity: z.number().min(0).max(1).default(0.95),
});
export interface ShockwaveConfig {
  startRadiusPx: number;
  endRadiusPx: number;
  colorRgb?: [number, number, number];
  ringCount: number;
  lineWidthPx: number;
  glowBlurPx: number;
  opacity: number;
}

export const motionAssetKindSchema = z.enum(["padlock", "shield_check", "external"]);

export const padlockShackleMotionSchema = z.enum(["swing", "slide_down"]);

export const motionAssetConfigSchema = z.object({
  kind: motionAssetKindSchema,
  sizePx: z.number().positive().max(1200).optional(),
  scale: z.number().positive().max(4).default(1),
  rotationDeg: z.number().min(-180).max(180).default(0),
  opacity: z.number().min(0).max(1).default(1),
  colorRgb: rgbTupleSchema.optional(),
  accentRgb: rgbTupleSchema.optional(),
  glowRgb: rgbTupleSchema.optional(),
  glowOpacity: z.number().min(0).max(1).optional(),
  glowBlurPx: z.number().min(0).max(240).optional(),
  bodyColorRgb: rgbTupleSchema.optional(),
  shackleColorRgb: rgbTupleSchema.optional(),
  bodyOpacity: z.number().min(0).max(1).optional(),
  showKeyhole: z.boolean().optional(),
  shackleMotion: padlockShackleMotionSchema.optional(),
  shackleWidthRatio: z.number().min(0.25).max(1.2).optional(),
  glassWashOpacity: z.number().min(0).max(1).optional(),
  triggerProgress: z.number().min(0).max(1).optional(),
  openAngleDeg: z.number().min(0).max(90).optional(),
  openLiftRatio: z.number().min(0).max(1).optional(),
  iconGlyph: z.string().max(16).optional(),
  emitShockwave: z.boolean().optional(),
  shockwaveColorRgb: rgbTupleSchema.optional(),
  shockwaveRadiusPx: z.number().positive().max(1200).optional(),
  checkRgb: rgbTupleSchema.optional(),
  sparkle: z.boolean().optional(),
  imagePath: z.string().min(1).optional(),
  framePaths: z.array(z.string().min(1)).min(1).max(240).optional(),
});
export interface MotionAssetConfig {
  kind: MotionAssetKind;
  sizePx?: number;
  scale: number;
  rotationDeg: number;
  opacity: number;
  colorRgb?: [number, number, number];
  accentRgb?: [number, number, number];
  glowRgb?: [number, number, number];
  glowOpacity?: number;
  glowBlurPx?: number;
  bodyColorRgb?: [number, number, number];
  shackleColorRgb?: [number, number, number];
  bodyOpacity?: number;
  showKeyhole?: boolean;
  shackleMotion?: PadlockShackleMotion;
  shackleWidthRatio?: number;
  glassWashOpacity?: number;
  triggerProgress?: number;
  openAngleDeg?: number;
  openLiftRatio?: number;
  iconGlyph?: string;
  emitShockwave?: boolean;
  shockwaveColorRgb?: [number, number, number];
  shockwaveRadiusPx?: number;
  checkRgb?: [number, number, number];
  sparkle?: boolean;
  imagePath?: string;
  framePaths?: string[];
}

export const highlightSweepDirectionSchema = z.enum(["left_to_right", "right_to_left"]);
export type HighlightSweepDirection = z.infer<typeof highlightSweepDirectionSchema>;

export const highlightSweepConfigSchema = z.object({
  highlightRgb: rgbTupleSchema.optional(),
  highlightTextRgb: rgbTupleSchema.optional(),
  direction: highlightSweepDirectionSchema.default("left_to_right"),
  padXPx: z.number().min(0).max(80).optional(),
  padYPx: z.number().min(0).max(80).optional(),
  radiusPx: z.number().min(0).max(64).optional(),
  highlightOpacity: z.number().min(0).max(1).optional(),
  staggerRatio: z.number().min(0).max(0.72).optional(),
});
export interface HighlightSweepConfig {
  highlightRgb?: [number, number, number];
  highlightTextRgb?: [number, number, number];
  direction: HighlightSweepDirection;
  padXPx?: number;
  padYPx?: number;
  radiusPx?: number;
  highlightOpacity?: number;
  staggerRatio?: number;
}

export const splitCurtainDirectionSchema = z.enum(["center_h", "center_v", "baseline_up"]);

export const splitCurtainConfigSchema = z.object({
  direction: splitCurtainDirectionSchema.default("center_h"),
  lineStaggerSec: z.number().min(0).max(2).optional(),
  lineStaggerRatio: z.number().min(0).max(0.72).optional(),
  slideDistancePx: z.number().min(0).max(300).optional(),
});
export interface SplitCurtainConfig {
  direction: SplitCurtainDirection;
  lineStaggerSec?: number;
  lineStaggerRatio?: number;
  slideDistancePx?: number;
}

export const calloutLineStyleSchema = z.enum(["straight", "elbow"]);
export const calloutAccentStripeSideSchema = z.enum(["left", "top", "none"]);

const uvPointSchema = z.tuple([z.number().min(0).max(1), z.number().min(0).max(1)]);

export const calloutPointerConfigSchema = z.object({
  title: z.string().min(1).max(120).optional(),
  subtitle: z.string().max(160).optional(),
  targetUv: uvPointSchema.optional(),
  targetPx: z.tuple([z.number().finite(), z.number().finite()]).optional(),
  targetAnchor: overlayAnchorSchema.optional(),
  cardPx: z.tuple([z.number().finite(), z.number().finite()]).optional(),
  cardAnchor: overlayAnchorSchema.optional(),
  cardOffsetXPx: z.number().finite().optional(),
  cardOffsetYPx: z.number().finite().optional(),
  lineStyle: calloutLineStyleSchema.default("elbow"),
  cardOriginX: anchorOriginXSchema.default("center"),
  cardOriginY: anchorOriginYSchema.default("center"),
  maxCardWidthPx: z.number().positive().max(1200).optional(),
  titleFontSizePx: z.number().positive().max(240).optional(),
  subtitleFontSizePx: z.number().positive().max(180).optional(),
  cardFillRgb: rgbTupleSchema.default([255, 255, 255]),
  cardOpacity: z.number().min(0.1).max(1).default(0.96),
  cardRadiusPx: z.number().min(0).max(96).default(16),
  cardPadXPx: z.number().min(4).max(120).optional(),
  cardPadYPx: z.number().min(4).max(120).optional(),
  borderRgb: rgbTupleSchema.optional(),
  borderOpacity: z.number().min(0).max(1).optional(),
  borderWidthPx: z.number().min(0).max(16).optional(),
  accentRgb: rgbTupleSchema.optional(),
  accentStripeSide: calloutAccentStripeSideSchema.default("left"),
  accentStripeWidthPx: z.number().min(0).max(24).optional(),
  titleColorRgb: rgbTupleSchema.optional(),
  subtitleColorRgb: rgbTupleSchema.optional(),
  lineColorRgb: rgbTupleSchema.optional(),
  lineWidthPx: z.number().min(0.5).max(24).optional(),
  anchorColorRgb: rgbTupleSchema.optional(),
  anchorRadiusPx: z.number().min(1).max(48).optional(),
  elevationShadow: z.boolean().default(true),
  opacity: z.number().min(0).max(1).optional(),
});
export interface CalloutPointerOverlayConfig {
  title?: string;
  subtitle?: string;
  targetUv?: [number, number];
  targetPx?: [number, number];
  targetAnchor?: OverlayAnchorConfig;
  cardPx?: [number, number];
  cardAnchor?: OverlayAnchorConfig;
  cardOffsetXPx?: number;
  cardOffsetYPx?: number;
  lineStyle: CalloutLineStyle;
  cardOriginX: AnchorOriginX;
  cardOriginY: AnchorOriginY;
  maxCardWidthPx?: number;
  titleFontSizePx?: number;
  subtitleFontSizePx?: number;
  cardFillRgb: [number, number, number];
  cardOpacity: number;
  cardRadiusPx: number;
  cardPadXPx?: number;
  cardPadYPx?: number;
  borderRgb?: [number, number, number];
  borderOpacity?: number;
  borderWidthPx?: number;
  accentRgb?: [number, number, number];
  accentStripeSide: CalloutAccentStripeSide;
  accentStripeWidthPx?: number;
  titleColorRgb?: [number, number, number];
  subtitleColorRgb?: [number, number, number];
  lineColorRgb?: [number, number, number];
  lineWidthPx?: number;
  anchorColorRgb?: [number, number, number];
  anchorRadiusPx?: number;
  elevationShadow: boolean;
  opacity?: number;
}

export const lensMagnifierShapeSchema = z.enum(["circle", "squircle"]);

export const lensMagnifierConfigSchema = z.object({
  sourceUvRect: uvRectSchema,
  x: z.number().finite().optional(),
  y: z.number().finite().optional(),
  anchor: overlayAnchorSchema.optional(),
  offsetXPx: z.number().finite().default(0),
  offsetYPx: z.number().finite().default(0),
  radiusPx: z.number().positive().max(600).default(110),
  zoomFactor: z.number().min(1.0).max(4.0).default(2.0),
  shape: lensMagnifierShapeSchema.default("circle"),
  opacity: z.number().min(0).max(1).optional(),
  rimColorRgb: rgbTupleSchema.optional(),
  accentRgb: rgbTupleSchema.optional(),
  rimWidthPx: z.number().min(0).max(48).optional(),
  dropShadow: z.boolean().default(true),
  showConnector: z.boolean().optional(),
  connectorColorRgb: rgbTupleSchema.optional(),
  connectorWidthPx: z.number().min(0.5).max(24).optional(),
  connectorRingRadiusPx: z.number().min(2).max(120).optional(),
});
export interface LensMagnifierOverlayConfig {
  sourceUvRect: [number, number, number, number];
  x?: number;
  y?: number;
  anchor?: OverlayAnchorConfig;
  offsetXPx: number;
  offsetYPx: number;
  radiusPx: number;
  zoomFactor: number;
  shape: LensMagnifierShape;
  opacity?: number;
  rimColorRgb?: [number, number, number];
  accentRgb?: [number, number, number];
  rimWidthPx?: number;
  dropShadow: boolean;
  showConnector?: boolean;
  connectorColorRgb?: [number, number, number];
  connectorWidthPx?: number;
  connectorRingRadiusPx?: number;
}

export const routeTraceStyleSchema = z.enum(["solid", "dashed"]);
export const routeTraceCurveModeSchema = z.enum(["polyline", "bezier"]);

export const routeTraceConfigSchema = z.object({
  waypointsUv: z.array(uvPointSchema).min(2).max(64),
  lineStyle: routeTraceStyleSchema.default("solid"),
  curveMode: routeTraceCurveModeSchema.default("bezier"),
  colorRgb: rgbTupleSchema.optional(),
  headColorRgb: rgbTupleSchema.optional(),
  lineWidthPx: z.number().positive().max(48).default(5),
  glowBlurPx: z.number().min(0).max(160).default(14),
  dashPatternPx: z.tuple([z.number().positive().max(200), z.number().positive().max(200)]).optional(),
  headRadiusPx: z.number().positive().max(64).optional(),
  showWaypoints: z.boolean().default(false),
  opacity: z.number().min(0).max(1).default(1),
});
export interface RouteTraceOverlayConfig {
  waypointsUv: Array<[number, number]>;
  lineStyle: RouteTraceStyle;
  curveMode: RouteTraceCurveMode;
  colorRgb?: [number, number, number];
  headColorRgb?: [number, number, number];
  lineWidthPx: number;
  glowBlurPx: number;
  dashPatternPx?: [number, number];
  headRadiusPx?: number;
  showWaypoints: boolean;
  opacity: number;
}

export const pulseBeaconConfigSchema = z.object({
  coreRadiusPx: z.number().positive().max(120).default(10),
  maxRadiusPx: z.number().positive().max(600).default(72),
  ringCount: z.number().int().min(1).max(6).default(3),
  colorRgb: rgbTupleSchema.optional(),
  coreColorRgb: rgbTupleSchema.optional(),
  lineWidthPx: z.number().positive().max(32).optional(),
  softGlow: z.boolean().default(true),
  glowBlurPx: z.number().min(0).max(160).default(18),
  opacity: z.number().min(0).max(1).default(1),
});
export interface PulseBeaconOverlayConfig {
  coreRadiusPx: number;
  maxRadiusPx: number;
  ringCount: number;
  colorRgb?: [number, number, number];
  coreColorRgb?: [number, number, number];
  lineWidthPx?: number;
  softGlow: boolean;
  glowBlurPx: number;
  opacity: number;
}

export const overlayBackdropSchema = z.object({
  colorRgb: rgbTupleSchema.default([10, 14, 24]),
  opacity: z.number().min(0).max(1).default(0.55),
  radiusPx: z.number().min(0).max(64).default(16),
  paddingPx: z.number().min(0).max(48).default(18),
  borderRgb: rgbTupleSchema.optional(),
  borderWidthPx: z.number().min(0).max(12).default(0),
  borderOpacity: z.number().min(0).max(1).default(0.35),
});

export const overlayBadgeStyleSchema = z.enum(["soft", "glass_pill"]);
export type OverlayBadgeStyle = z.infer<typeof overlayBadgeStyleSchema>;

export const overlayTextGradientSchema = z.object({
  topRgb: rgbTupleSchema,
  bottomRgb: rgbTupleSchema,
});
export type OverlayTextGradient = z.infer<typeof overlayTextGradientSchema>;

export const overlaySchema = z
  .object({
    id: z.string().min(1),
    kind: overlayKindSchema,
    slot: overlaySlotSchema.default("top_safe"),
    shotId: z.string().min(1).optional(),
    startSec: z.number().min(0).optional(),
    endSec: z.number().positive().optional(),
    localStartSec: z.number().min(0).optional(),
    localEndSec: z.number().positive().optional(),
    text: z.string().optional(),
    imagePath: z.string().optional(),
    fontFamily: z.string().min(1).optional(),
    fontPath: z.string().min(1).optional(),
    fontSizePx: z.number().positive().max(420).optional(),
    fontWeight: z.number().int().min(100).max(900).optional(),
    lineHeight: z.number().min(0.85).max(2.0).optional(),
    letterSpacingEm: z.number().min(-0.04).max(0.25).optional(),
    uppercase: z.boolean().default(false),
    textShadow: z.boolean().default(false),
    buttonShape: overlayButtonShapeSchema.optional(),
    badgeStyle: overlayBadgeStyleSchema.default("soft"),
    textGradient: overlayTextGradientSchema.optional(),
    colorRgb: rgbTupleSchema.optional(),
    accentRgb: rgbTupleSchema.optional(),
    align: z.enum(["left", "center", "right"]).optional(),
    maxWidthRatio: z.number().min(0.1).max(0.95).optional(),
    maxHeightPx: z.number().positive().max(600).optional(),
    paddingXPx: z.number().min(0).max(160).optional(),
    paddingYPx: z.number().min(0).max(160).optional(),
    opacity: z.number().min(0).max(1).default(1),
    offsetXPx: z.number().finite().default(0),
    offsetYPx: z.number().finite().default(0),
    rotationDeg: z.number().min(-180).max(180).default(0),
    zIndex: z.number().finite().default(0),
    anchor: overlayAnchorSchema.optional(),
    anchorOriginX: anchorOriginXSchema.default("center"),
    anchorOriginY: anchorOriginYSchema.default("center"),
    glow: overlayGlowSchema.optional(),
    keyframes: z.array(overlayKeyframe2DSchema).min(2).max(32).optional(),
    elevationShadow: z.boolean().default(false),
    allowScreenOverlap: z.boolean().default(false),
    counter: counterConfigSchema.optional(),
    callout: calloutConfigSchema.optional(),
    donut: donutChartConfigSchema.optional(),
    uiPopout: uiPopoutConfigSchema.optional(),
    tapRipple: tapRippleConfigSchema.optional(),
    shockwave: shockwaveConfigSchema.optional(),
    motionAsset: motionAssetConfigSchema.optional(),
    highlightSweep: highlightSweepConfigSchema.optional(),
    splitCurtain: splitCurtainConfigSchema.optional(),
    calloutPointer: calloutPointerConfigSchema.optional(),
    lensMagnifier: lensMagnifierConfigSchema.optional(),
    routeTrace: routeTraceConfigSchema.optional(),
    pulseBeacon: pulseBeaconConfigSchema.optional(),
    screenUv: z.tuple([z.number().min(0).max(1), z.number().min(0).max(1)]).optional(),
    deviceId: z.string().min(1).optional(),
    wordTimingsSec: z.array(z.number().min(0).max(120)).max(256).optional(),
    wordRevealDurationSec: z.number().min(0.01).max(1.5).default(0.16),
    clipToShotTransition: z.boolean().default(false),
    backdrop: overlayBackdropSchema.optional(),
    enterAnimation: overlayAnimationSchema.default("fade_up"),
    exitAnimation: overlayAnimationSchema.default("fade_up"),
    enterDurationSec: z.number().min(0).max(2).default(0.35),
    exitDurationSec: z.number().min(0).max(2).default(0.25),
  })
  .superRefine((item, ctx) => {
    if (item.kind === "logo") {
      if (!item.imagePath || item.imagePath.trim() === "") {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: `Overlay "${item.id}" (logo) requires non-empty imagePath`, path: ["imagePath"] });
      }
    } else if (item.kind === "counter") {
      if (!item.counter) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: `Overlay "${item.id}" (counter) requires counter config`, path: ["counter"] });
      }
    } else if (item.kind === "donut_chart") {
      if (!item.donut) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: `Overlay "${item.id}" (donut_chart) requires donut config`, path: ["donut"] });
      }
    } else if (item.kind === "callout") {
      const hasText = Boolean(item.text && item.text.trim() !== "");
      const hasImg = Boolean(item.imagePath && item.imagePath.trim() !== "");
      if (!hasText && !hasImg) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: `Overlay "${item.id}" (callout) requires text or imagePath`, path: ["text"] });
      }
    } else if (item.kind === "ui_popout") {
      if (!item.uiPopout) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: `Overlay "${item.id}" (ui_popout) requires uiPopout config`, path: ["uiPopout"] });
      }
    } else if (item.kind === "motion_asset") {
      if (!item.motionAsset) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: `Overlay "${item.id}" (motion_asset) requires motionAsset config`, path: ["motionAsset"] });
      } else if (item.motionAsset.kind === "external") {
        const hasAssetImg = Boolean(item.motionAsset.imagePath && item.motionAsset.imagePath.trim() !== "");
        const hasFrames = Boolean(item.motionAsset.framePaths && item.motionAsset.framePaths.length > 0);
        const hasOverlayImg = Boolean(item.imagePath && item.imagePath.trim() !== "");
        if (!hasAssetImg && !hasFrames && !hasOverlayImg) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: `Overlay "${item.id}" (motion_asset external) requires imagePath or non-empty framePaths`,
            path: ["motionAsset"],
          });
        }
      }
    } else if (item.kind === "callout_pointer") {
      if (!item.calloutPointer) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: `Overlay "${item.id}" (callout_pointer) requires calloutPointer config`, path: ["calloutPointer"] });
      } else {
        const hasTitle = Boolean(
          (item.calloutPointer.title && item.calloutPointer.title.trim() !== "") ||
          (item.text && item.text.trim() !== ""),
        );
        if (!hasTitle) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: `Overlay "${item.id}" (callout_pointer) requires non-empty calloutPointer.title or text`,
            path: ["calloutPointer"],
          });
        }
      }
    } else if (item.kind === "lens_magnifier") {
      if (!item.lensMagnifier) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: `Overlay "${item.id}" (lens_magnifier) requires lensMagnifier config`, path: ["lensMagnifier"] });
      }
    } else if (item.kind === "route_trace") {
      if (!item.routeTrace) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: `Overlay "${item.id}" (route_trace) requires routeTrace config`, path: ["routeTrace"] });
      }
    } else if (item.kind === "tap_ripple" || item.kind === "shockwave_ring" || item.kind === "pulse_beacon") {
      // Pure procedural micro-FX overlays do not require text or imagePath.
    } else if (!item.text || item.text.trim() === "") {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: `Overlay "${item.id}" (${item.kind}) requires non-empty text`, path: ["text"] });
    }
    if (item.startSec !== undefined && item.endSec !== undefined && item.endSec <= item.startSec) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: `Overlay "${item.id}" endSec must be strictly greater than startSec`, path: ["endSec"] });
    }
    if ((item.localStartSec !== undefined || item.localEndSec !== undefined) && item.shotId === undefined) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: `Overlay "${item.id}" localStartSec/localEndSec requires shotId`, path: ["shotId"] });
    }
    if (item.startSec !== undefined && item.localStartSec !== undefined) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: `Overlay "${item.id}" cannot mix startSec with localStartSec`, path: ["localStartSec"] });
    }
    if (item.endSec !== undefined && item.localEndSec !== undefined) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: `Overlay "${item.id}" cannot mix endSec with localEndSec`, path: ["localEndSec"] });
    }
    if (item.localStartSec !== undefined && item.localEndSec !== undefined && item.localEndSec <= item.localStartSec) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: `Overlay "${item.id}" localEndSec must be strictly greater than localStartSec`, path: ["localEndSec"] });
    }
  });

export type OverlayConfig = z.infer<typeof overlaySchema>;

export const audioV2Schema = z.object({
  clipAudio: z
    .object({
      enabled: z.boolean().default(true),
      volumeDb: z.number().min(-60).max(12).default(0),
      fadeInSec: z.number().min(0).max(10).default(0),
      fadeOutSec: z.number().min(0).max(10).default(0),
    })
    .optional(),
  bgm: z
    .object({
      path: z.string().min(1),
      startSec: z.number().min(0).max(3600).default(0),
      volumeDb: z.number().min(-60).max(12).default(-14),
      fadeInSec: z.number().min(0).max(10).default(0.5),
      fadeOutSec: z.number().min(0).max(10).default(1.0),
      loop: z.boolean().default(true),
    })
    .optional(),
  voiceover: z
    .object({
      path: z.string().min(1),
      startSec: z.number().min(0).max(60).default(0),
      volumeDb: z.number().min(-60).max(12).default(0),
      fadeInSec: z.number().min(0).max(10).default(0.05),
      fadeOutSec: z.number().min(0).max(10).default(0.1),
    })
    .optional(),
  ducking: z
    .object({
      enabled: z.boolean().default(true),
      thresholdDb: z.number().min(-60).max(-6).default(-26),
      ratio: z.number().min(1.5).max(20).default(6),
      attackMs: z.number().min(5).max(500).default(25),
      releaseMs: z.number().min(50).max(2000).default(280),
    })
    .optional(),
  sfx: z.array(sfxTrackSchema).max(32).optional(),
  normalizeLoudness: z.boolean().default(false),
});

export type AudioConfigV2 = z.infer<typeof audioV2Schema>;

export const beatSyncSchema = z
  .object({
    bpm: z.number().min(40).max(240).optional(),
    offsetSec: z.number().min(0).max(60).default(0),
    beatTimesSec: z.array(z.number().min(0).max(60)).min(1).max(256).optional(),
    snapMode: z.enum(["nearest", "floor", "ceil"]).default("nearest"),
  })
  .refine((cfg) => cfg.bpm !== undefined || (cfg.beatTimesSec !== undefined && cfg.beatTimesSec.length > 0), {
    message: "beatSync requires either bpm or non-empty beatTimesSec",
  });

export type BeatSyncConfig = z.infer<typeof beatSyncSchema>;

export const backgroundSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("transparent") }),
  z.object({ type: z.literal("solid"), rgb: rgbTupleSchema }),
  z.object({
    type: z.literal("linear_gradient"),
    topRgb: rgbTupleSchema,
    bottomRgb: rgbTupleSchema,
  }),
]);

export const backgroundV2Schema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("transparent") }),
  z.object({ type: z.literal("solid"), rgb: rgbTupleSchema }),
  z.object({
    type: z.literal("linear_gradient"),
    topRgb: rgbTupleSchema,
    bottomRgb: rgbTupleSchema,
  }),
  z.object({
    type: z.literal("radial_gradient"),
    innerRgb: rgbTupleSchema,
    outerRgb: rgbTupleSchema,
    centerX: z.number().min(0).max(1).default(0.5),
    centerY: z.number().min(0).max(1).default(0.5),
    radius: z.number().positive().max(3).default(0.85),
  }),
  z.object({
    type: z.literal("mesh_gradient"),
    topLeftRgb: rgbTupleSchema,
    topRightRgb: rgbTupleSchema,
    bottomLeftRgb: rgbTupleSchema,
    bottomRightRgb: rgbTupleSchema,
  }),
  z.object({
    type: z.literal("image"),
    path: z.string().min(1),
    blur: z.number().min(0).max(60).default(0),
    dim: z.number().min(0).max(1).default(0.25),
    vignette: z.number().min(0).max(1).default(0.2),
  }),
]);

export type BackgroundConfigV2 = z.infer<typeof backgroundV2Schema>;

export const lightingPresetIdSchema = z.enum([
  "studio_dark",
  "studio_bright",
  "dramatic_rim",
  "soft_editorial",
  "warm_golden",
  "dual_color_accent",
]);

export const framingPresetSchema = z.enum([
  "center",
  "left_third",
  "right_third",
  "bottom_peek",
  "top_heavy",
  "hero_large",
  "top_bleed_macro",
  "bottom_bleed_hero",
]);

export const shotMotionPresetSchema = z.enum([
  "rise_in",
  "orbit_showcase",
  "focus_zoom",
  "tilt_settle",
  "side_dock",
  "hero_outro",
  "hero_three_quarter",
  "low_angle_pitch_reveal",
  "diagonal_macro_glide",
  ...EXTRA_MOTION_PRESETS,
  "hero_reveal",
  "gentle_float",
  "turntable_360",
  "closeup_hold",
  "keyframes",
]);

export const sphericalLightSchema = z.object({
  role: z.enum(["key", "fill", "rim"]),
  kind: z.enum(["spot", "directional", "point"]).default("spot"),
  azimuthDeg: z.number().min(-180).max(180),
  elevationDeg: z.number().min(-90).max(90),
  distance: z.number().positive().max(20).default(0.42),
  colorRgb: rgbTupleSchema.default([255, 255, 255]),
  intensity: z.number().min(0).max(10),
  angleDeg: z.number().min(3).max(80).optional(),
  softness: z.number().min(0).max(1).optional(),
});

export const focusRectSchema = z
  .tuple([
    z.number().min(0).max(1),
    z.number().min(0).max(1),
    z.number().positive().max(1),
    z.number().positive().max(1),
  ])
  .refine(([x, y, w, h]) => x + w <= 1.0001 && y + h <= 1.0001, {
    message: "focusRect [x, y, w, h] must fit inside [0, 1] x [0, 1]",
  });

export const screenSegmentSchema = z
  .object({
    path: z.string().min(1),
    startSec: z.number().min(0).default(0),
    endSec: z.number().positive().optional(),
    playbackRate: z.number().min(0.25).max(4.0).default(1.0),
    holdEndFrame: z.boolean().default(true),
    keepAudio: z.boolean().default(true),
  })
  .refine((seg) => seg.endSec === undefined || seg.endSec > seg.startSec, {
    message: "screenSegment.endSec must be strictly greater than startSec",
  });

export type ScreenSegmentConfig = z.infer<typeof screenSegmentSchema>;

export const motionArchetypeSchema = z.enum([
  "hero_reveal",
  "gentle_float",
  "turntable_360",
  "closeup_hold",
  "keyframes",
]);

export const motionKeyframeSchema = z.object({
  /** Timestamp in seconds from the start of the video. */
  timeSec: z.number().min(0),
  /** Easing applied along the segment arriving at this keyframe. */
  easing: easingSchema.default("ease_in_out_cubic"),
  devicePosition: vec3Schema.default([0, 0, 0]),
  /** [pitchX, yawY, rollZ] in degrees. */
  deviceRotationDeg: vec3Schema.default([0, 0, 0]),
  deviceScale: z.number().positive().default(1),
  cameraPosition: vec3Schema.default([0, 0.035, 0.44]),
  cameraTarget: vec3Schema.default([0, -0.005, 0]),
  cameraFovDeg: z.number().min(15).max(80).default(34),
});

export type MotionKeyframe = z.infer<typeof motionKeyframeSchema>;

export const DEFAULT_DEVICE_ID = "iphone-15-pro-max";

export const sceneConfigSchema = z.object({
  schemaVersion: z.literal("1.0").default("1.0"),
  deviceId: z.string().min(1).default(DEFAULT_DEVICE_ID),
  /** v1 ships calibrated Black Titanium (`realistic`) finish only. */
  materialMode: z.literal("realistic").default("realistic"),
  resolution: z
    .object({
      width: z.number().int().min(64).max(3840),
      height: z.number().int().min(64).max(3840),
    })
    .default({ width: 1080, height: 1920 }),
  fps: z.number().int().min(1).max(60).default(30),
  durationSec: z.number().positive().max(60),
  motion: z.object({
    archetype: motionArchetypeSchema.default("hero_reveal"),
    easing: easingSchema.default("ease_in_out_cubic"),
    yawStartDeg: z.number().finite().default(-22),
    yawEndDeg: z.number().finite().default(18),
    pitchDeg: z.number().finite().default(6),
    rollDeg: z.number().finite().default(0),
    floatAmplitude: z.number().finite().default(0.004),
    cameraDistance: z.number().positive().default(0.42),
    cameraFovDeg: z.number().min(15).max(80).default(34),
    /** Multi-beat timeline keyframes (used when `archetype === "keyframes"` or >= 2 points provided). */
    keyframes: z.array(motionKeyframeSchema).optional(),
  }),
  lighting: z
    .object({
      envPreset: z.string().min(1).default("studio"),
      envIntensity: z.number().min(0).max(5).default(1.0),
      envRotationDeg: z.number().finite().default(0),
      exposure: z.number().min(0.1).max(4).default(1.0),
      toneMapping: z.enum(["aces", "neutral", "linear"]).default("aces"),
      /** Finite-distance soft spotlight pool intensity (default: 0.32 for `studio`, 0.10 for `studio_bright`). */
      spotIntensity: z.number().min(0).max(5).optional(),
    })
    .default({
      envPreset: "studio",
      envIntensity: 1.0,
      envRotationDeg: 0,
      exposure: 1.0,
      toneMapping: "aces",
    }),
  shadow: z
    .object({
      mode: z.enum(["floating", "floor", "none"]).default("floating"),
      opacity: z.number().min(0).max(1).default(0.52),
      offsetY: z.number().finite().optional(),
    })
    .default({
      mode: "floating",
      opacity: 0.52,
    }),
  glassReflectionIntensity: z.number().min(0).max(3).optional(),
  background: backgroundSchema.default({
    type: "linear_gradient",
    topRgb: [244, 246, 250],
    bottomRgb: [222, 228, 238],
  }),
  screenClip: z
    .object({
      path: z.string().min(1),
      keepAudio: z.boolean().default(true),
    })
    .optional(),
});

export type SceneConfig = z.infer<typeof sceneConfigSchema>;
export type SceneConfigInput = z.input<typeof sceneConfigSchema>;

export const lightingV2Schema = z.object({
  preset: lightingPresetIdSchema.optional(),
  envPreset: z.string().min(1).optional(),
  envIntensity: z.number().min(0).max(5).optional(),
  envRotationDeg: z.number().finite().optional(),
  exposure: z.number().min(0.1).max(4).optional(),
  toneMapping: z.enum(["aces", "neutral", "linear"]).optional(),
  spotIntensity: z.number().min(0).max(5).optional(),
  lights: z.array(sphericalLightSchema).min(1).max(8).optional(),
});

export type LightingConfigV2 = z.infer<typeof lightingV2Schema>;

export const shotMotionV2Schema = z.object({
  preset: shotMotionPresetSchema.default("rise_in"),
  easing: easingSchema.default("ease_in_out_cubic"),
  yawStartDeg: z.number().finite().optional(),
  yawEndDeg: z.number().finite().optional(),
  pitchDeg: z.number().finite().optional(),
  rollDeg: z.number().finite().optional(),
  floatAmplitude: z.number().finite().default(0.003),
  cameraDistance: z.number().positive().default(0.42),
  cameraFovDeg: z.number().min(15).max(80).default(34),
  keyframes: z.array(motionKeyframeSchema).optional(),
});

export const deviceLayerSchema = z.object({
  id: z.string().min(1),
  deviceId: z.string().min(1).optional(),
  zIndex: z.number().finite().default(0),
  framing: framingPresetSchema.optional(),
  viewport: viewportPlacementSchema.optional(),
  motion: shotMotionV2Schema.optional(),
  lighting: lightingV2Schema.optional(),
  shadow: sceneConfigSchema.shape.shadow.optional(),
  glassReflectionIntensity: z.number().min(0).max(3).optional(),
  screenSegment: screenSegmentSchema.optional(),
  focusRect: focusRectSchema.optional(),
  blurPx: z.number().min(0).max(40).default(0),
  blurStartSec: z.number().min(0).default(0),
  blurKeyframes: z.array(blurKeyframeSchema).min(1).max(32).optional(),
  opacityKeyframes: z.array(opacityKeyframeSchema).min(1).max(32).optional(),
  screenDimKeyframes: z.array(screenDimKeyframeSchema).min(1).max(32).optional(),
  screenBlurKeyframes: z.array(blurKeyframeSchema).min(1).max(32).optional(),
  screenRedactRects: z.array(screenRedactRectSchema).max(32).optional(),
  screenPatchRects: z.array(screenPatchRectSchema).max(32).optional(),
  screenScrimKeyframes: z.array(screenScrimKeyframeSchema).min(1).max(32).optional(),
  screenScrimRgb: rgbTupleSchema.optional(),
});
export type DeviceLayerConfig = z.infer<typeof deviceLayerSchema>;

export const shotSchema = z
  .object({
    id: z.string().min(1),
    kind: shotKindSchema.default("device"),
    durationSec: z.number().positive().max(60),
    framing: framingPresetSchema.default("center"),
    viewport: viewportPlacementSchema.optional(),
    deviceBlurPx: z.number().min(0).max(40).default(0),
    deviceBlurStartSec: z.number().min(0).default(0),
    blurKeyframes: z.array(blurKeyframeSchema).min(1).max(32).optional(),
    opacityKeyframes: z.array(opacityKeyframeSchema).min(1).max(32).optional(),
    screenDimKeyframes: z.array(screenDimKeyframeSchema).min(1).max(32).optional(),
    screenBlurKeyframes: z.array(blurKeyframeSchema).min(1).max(32).optional(),
    screenRedactRects: z.array(screenRedactRectSchema).max(32).optional(),
    screenPatchRects: z.array(screenPatchRectSchema).max(32).optional(),
    screenScrimKeyframes: z.array(screenScrimKeyframeSchema).min(1).max(32).optional(),
    screenScrimRgb: rgbTupleSchema.default([0, 0, 0]),
    footage: footageSchema.optional(),
    motion: shotMotionV2Schema.default({
      preset: "rise_in",
      easing: "ease_in_out_cubic",
      floatAmplitude: 0.003,
      cameraDistance: 0.42,
      cameraFovDeg: 34,
    }),
    lighting: lightingV2Schema.optional(),
    shadow: sceneConfigSchema.shape.shadow.optional(),
    background: backgroundV2Schema.optional(),
    backgroundOrbs: z.array(ambientOrbSchema).max(6).optional(),
    edgeScrims: z.array(edgeScrimSchema).max(2).optional(),
    glassReflectionIntensity: z.number().min(0).max(3).optional(),
    screenSegment: screenSegmentSchema.optional(),
    focusRect: focusRectSchema.optional(),
    devices: z.array(deviceLayerSchema).min(1).max(4).optional(),
    transitionIn: shotTransitionSchema.optional(),
  })
  .superRefine((shot, ctx) => {
    if (shot.kind === "graphic" && shot.devices && shot.devices.length > 0) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: `Graphic shot "${shot.id}" cannot declare devices[]`, path: ["devices"] });
    }
    if (shot.kind === "footage") {
      if (!shot.footage) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: `Footage shot "${shot.id}" requires footage config`, path: ["footage"] });
      }
      if (shot.devices && shot.devices.length > 0) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: `Footage shot "${shot.id}" cannot declare devices[]`, path: ["devices"] });
      }
    }
    if (shot.devices) {
      const seen = new Set<string>();
      for (const dev of shot.devices) {
        if (seen.has(dev.id)) {
          ctx.addIssue({ code: z.ZodIssueCode.custom, message: `Duplicate device id "${dev.id}" in shot "${shot.id}"`, path: ["devices"] });
        }
        seen.add(dev.id);
      }
    }
  });

export type ShotConfig = z.infer<typeof shotSchema>;

export const transitionTimingModeSchema = z.enum(["overlap", "preserve_total"]);
export type TransitionTimingMode = z.infer<typeof transitionTimingModeSchema>;

export const sceneConfigV2Schema = z
  .object({
    schemaVersion: z.literal("2.0"),
    deviceId: z.string().min(1).default(DEFAULT_DEVICE_ID),
    /** v2 keeps calibrated Black Titanium (`realistic`) finish only. */
    materialMode: z.literal("realistic").default("realistic"),
    resolution: z
      .object({
        width: z.number().int().min(64).max(3840),
        height: z.number().int().min(64).max(3840),
      })
      .default({ width: 1080, height: 1920 }),
    fps: z.number().int().min(1).max(60).default(30),
    transitionTimingMode: transitionTimingModeSchema.default("overlap"),
    lighting: lightingV2Schema.default({ preset: "studio_dark" }),
    shadow: sceneConfigSchema.shape.shadow.default({ mode: "floating", opacity: 0.52 }),
    glassReflectionIntensity: z.number().min(0).max(3).optional(),
    background: backgroundV2Schema.default({
      type: "linear_gradient",
      topRgb: [10, 14, 24],
      bottomRgb: [26, 34, 52],
    }),
    backgroundOrbs: z.array(ambientOrbSchema).max(6).optional(),
    screenClip: screenSegmentSchema.optional(),
    shots: z.array(shotSchema).min(1).max(32),
    beatSync: beatSyncSchema.optional(),
    safeZone: safeZonePresetSchema.default("none"),
    typographyPreset: typographyPresetIdSchema.default("editorial_clean"),
    edgeScrims: z.array(edgeScrimSchema).max(2).optional(),
    overlays: z.array(overlaySchema).max(64).optional(),
    audio: audioV2Schema.optional(),
  })
  .refine(
    (s) => s.shots.reduce((acc, shot) => acc + shot.durationSec, 0) <= 60.001,
    { message: "Total duration across all shots cannot exceed 60 seconds" },
  );

export type SceneConfigV2 = z.infer<typeof sceneConfigV2Schema>;
export type SceneConfigV2Input = z.input<typeof sceneConfigV2Schema>;

export const anySceneConfigSchema = z.union([sceneConfigSchema, sceneConfigV2Schema]);

export type AnySceneConfig = SceneConfig | SceneConfigV2;
export type AnySceneConfigInput = SceneConfigInput | SceneConfigV2Input;

export interface ResolvedLightingConfig {
  preset?: LightingPresetId;
  envPreset: string;
  envIntensity: number;
  envRotationDeg: number;
  exposure: number;
  toneMapping: "aces" | "neutral" | "linear";
  spotIntensity?: number;
  lights?: SphericalLightSpec[];
}

export interface ResolvedTransition {
  type: ShotTransitionType;
  durationSec: number;
  overlapFrames: number;
  shape?: TransitionShape;
  svgPath?: string;
  colorRgb?: [number, number, number];
  accentRgb?: [number, number, number];
  centerX?: number;
  centerY?: number;
  direction?: TransitionDirection;
  iconStyle?: TransitionIconStyle;
  portalStyle?: TransitionPortalStyle;
  ringWidthPx?: number;
  angleDeg?: number;
  bandWidthPx?: number;
  seamWidthPx?: number;
  seamRgb?: [number, number, number];
  lightColorRgb?: [number, number, number];
  intensity?: number;
  pushScale?: number;
  dimStrength?: number;
  smearRatio?: number;
  featherPx?: number;
  bloomIntensity?: number;
  sweepWidthRatio?: number;
  recedeDim?: number;
  recedeScaleDelta?: number;
}

export interface ResolvedOverlay {
  id: string;
  kind: OverlayKind;
  slot: OverlaySlotId;
  shotId?: string;
  startSec: number;
  endSec: number;
  hasExplicitAbsoluteWindow: boolean;
  text?: string;
  imagePath?: string;
  fontFamily: string;
  fontPath?: string;
  fontSizePx: number;
  fontWeight: number;
  lineHeight: number;
  letterSpacingEm: number;
  uppercase: boolean;
  textShadow: boolean;
  buttonShape: OverlayButtonShape;
  badgeStyle: OverlayBadgeStyle;
  textGradient?: OverlayTextGradient;
  colorRgb: [number, number, number];
  accentRgb: [number, number, number];
  hasExplicitAccentRgb?: boolean;
  align: "left" | "center" | "right";
  maxWidthRatio?: number;
  maxHeightPx?: number;
  paddingXPx?: number;
  paddingYPx?: number;
  opacity: number;
  offsetXPx: number;
  offsetYPx: number;
  rotationDeg: number;
  zIndex: number;
  anchor?: OverlayAnchorConfig;
  anchorOriginX: AnchorOriginX;
  anchorOriginY: AnchorOriginY;
  glow?: OverlayGlowConfig;
  keyframes?: OverlayKeyframe2D[];
  elevationShadow: boolean;
  allowScreenOverlap: boolean;
  counter?: CounterConfig;
  callout?: CalloutConfig;
  donut?: DonutChartConfig;
  uiPopout?: UiPopoutOverlayConfig;
  tapRipple?: TapRippleConfig;
  shockwave?: ShockwaveConfig;
  motionAsset?: MotionAssetConfig;
  highlightSweep?: HighlightSweepConfig;
  splitCurtain?: SplitCurtainConfig;
  calloutPointer?: CalloutPointerOverlayConfig;
  lensMagnifier?: LensMagnifierOverlayConfig;
  routeTrace?: RouteTraceOverlayConfig;
  pulseBeacon?: PulseBeaconOverlayConfig;
  screenUv?: [number, number];
  deviceId?: string;
  wordTimingsSec?: number[];
  wordRevealDurationSec: number;
  clipToShotTransition: boolean;
  backdrop?: {
    colorRgb: [number, number, number];
    opacity: number;
    radiusPx: number;
    paddingPx: number;
    borderRgb?: [number, number, number];
    borderWidthPx: number;
    borderOpacity: number;
  };
  enterAnimation: OverlayAnimationId;
  exitAnimation: OverlayAnimationId;
  enterDurationSec: number;
  exitDurationSec: number;
}

export interface ResolvedDeviceLayer {
  id: string;
  deviceId: string;
  zIndex: number;
  framing: FramingPresetId;
  viewport?: ViewportPlacementConfig;
  motionPreset: ShotMotionPresetId;
  motion: {
    archetype: ShotMotionPresetId;
    easing: EasingId;
    yawStartDeg: number;
    yawEndDeg: number;
    pitchDeg: number;
    rollDeg: number;
    floatAmplitude: number;
    cameraDistance: number;
    cameraFovDeg: number;
    keyframes?: MotionKeyframe[];
  };
  lighting: ResolvedLightingConfig;
  shadow: SceneConfig["shadow"];
  glassReflectionIntensity?: number;
  screenSegment?: ScreenSegmentConfig;
  focusRect?: [number, number, number, number];
  blurKeyframes: ScalarKeyframe[];
  opacityKeyframes: ScalarKeyframe[];
  screenDimKeyframes: ScalarKeyframe[];
  screenBlurKeyframes: ScalarKeyframe[];
  screenRedactRects: ScreenRedactRectConfig[];
  screenPatchRects: ScreenPatchRectConfig[];
  screenScrimKeyframes: ScalarKeyframe[];
  screenScrimRgb: [number, number, number];
}

export interface ResolvedShot {
  id: string;
  kind: ShotKind;
  shotIndex: number;
  startFrame: number;
  frameCount: number;
  durationSec: number;
  framing: FramingPresetId;
  viewport?: ViewportPlacementConfig;
  deviceBlurPx: number;
  deviceBlurStartSec: number;
  blurKeyframes: ScalarKeyframe[];
  opacityKeyframes: ScalarKeyframe[];
  screenDimKeyframes: ScalarKeyframe[];
  screenBlurKeyframes: ScalarKeyframe[];
  screenRedactRects: ScreenRedactRectConfig[];
  screenPatchRects: ScreenPatchRectConfig[];
  screenScrimKeyframes: ScalarKeyframe[];
  screenScrimRgb: [number, number, number];
  footage?: FootageConfig;
  motionPreset: ShotMotionPresetId;
  motion: ResolvedDeviceLayer["motion"];
  lighting: ResolvedLightingConfig;
  shadow: SceneConfig["shadow"];
  background: BackgroundConfigV2;
  backgroundOrbs: AmbientOrbConfig[];
  edgeScrims: EdgeScrimConfig[];
  glassReflectionIntensity?: number;
  screenSegment?: ScreenSegmentConfig;
  focusRect?: [number, number, number, number];
  devices: ResolvedDeviceLayer[];
  transitionIn: ResolvedTransition;
  outputStartFrame: number;
}

export interface NormalizedTimeline {
  schemaVersion: "1.0" | "2.0";
  deviceId: string;
  materialMode: "realistic";
  resolution: { width: number; height: number };
  fps: number;
  transitionTimingMode: TransitionTimingMode;
  totalFrames: number;
  totalDurationSec: number;
  outputTotalFrames: number;
  outputDurationSec: number;
  beatSnappedBoundariesSec: number[];
  safeZone: SafeZonePresetId;
  typographyPreset: TypographyPresetId;
  backgroundOrbs: AmbientOrbConfig[];
  edgeScrims: EdgeScrimConfig[];
  overlays: ResolvedOverlay[];
  audio?: AudioConfigV2;
  shots: ResolvedShot[];
}

export const deviceMetaSchema = z.object({
  deviceId: z.string().min(1),
  displayName: z.string().min(1),
  version: z.string().min(1),
  bodyLuminance: z.number().min(0).max(1).default(0.03),
  dimensionsMeters: z.object({
    width: z.number().positive(),
    height: z.number().positive(),
    depth: z.number().positive(),
  }),
  triangleCount: z.number().int().positive(),
  glbSizeBytes: z.number().int().positive(),
  dracoCompressed: z.boolean(),
  screens: z.array(
    z.object({
      id: z.number().int().min(0),
      nodeName: z.string().min(1),
      materialName: z.string().min(1),
      widthMeters: z.number().positive(),
      heightMeters: z.number().positive(),
      aspectRatio: z.number().positive(),
      recommendedResolutionPx: z.tuple([z.number().int().positive(), z.number().int().positive()]),
      cutoutNode: z.string().optional(),
    }),
  ),
});

export type DeviceMeta = z.infer<typeof deviceMetaSchema>;

export function validateScene(input: unknown): SceneConfig {
  return sceneConfigSchema.parse(input);
}

export function validateSceneAny(input: unknown): AnySceneConfig {
  if (
    typeof input === "object" &&
    input !== null &&
    "schemaVersion" in input &&
    (input as { schemaVersion?: unknown }).schemaVersion === "2.0"
  ) {
    return sceneConfigV2Schema.parse(input);
  }
  return sceneConfigSchema.parse(input);
}

function cloneSphericalLights(
  customLights: LightingConfigV2["lights"],
  fallbackLights: SphericalLightSpec[],
  spotIntensity: number | undefined,
): SphericalLightSpec[] {
  const lights: SphericalLightSpec[] = customLights
    ? customLights.map((light) => ({
        role: light.role,
        kind: light.kind,
        azimuthDeg: light.azimuthDeg,
        elevationDeg: light.elevationDeg,
        distance: light.distance,
        colorRgb: [light.colorRgb[0], light.colorRgb[1], light.colorRgb[2]],
        intensity: light.intensity,
        ...(light.angleDeg !== undefined ? { angleDeg: light.angleDeg } : {}),
        ...(light.softness !== undefined ? { softness: light.softness } : {}),
      }))
    : fallbackLights.map((light) => ({
        ...light,
        colorRgb: [light.colorRgb[0], light.colorRgb[1], light.colorRgb[2]],
      }));
  if (spotIntensity !== undefined) {
    const keySpot = lights.find((light) => light.role === "key" && light.kind === "spot");
    if (keySpot) keySpot.intensity = spotIntensity;
  }
  return lights;
}

function resolveLightingV2(
  sceneDefault: LightingConfigV2,
  shotOverride?: LightingConfigV2,
): ResolvedLightingConfig {
  const switchedPreset =
    shotOverride?.preset !== undefined && shotOverride.preset !== sceneDefault.preset;
  const inherited: LightingConfigV2 = switchedPreset ? {} : sceneDefault;
  const presetId: LightingPresetId = shotOverride?.preset ?? sceneDefault.preset ?? "studio_dark";
  const presetDef = getLightingPreset(presetId);

  const customLights = shotOverride?.lights ?? inherited.lights;
  const effectiveSpotIntensity =
    shotOverride?.spotIntensity !== undefined
      ? shotOverride.spotIntensity
      : shotOverride?.lights !== undefined
        ? undefined
        : inherited.spotIntensity;
  const lights = cloneSphericalLights(customLights, presetDef.lights, effectiveSpotIntensity);
  return {
    preset: presetId,
    envPreset: shotOverride?.envPreset ?? inherited.envPreset ?? presetDef.envPreset,
    envIntensity: shotOverride?.envIntensity ?? inherited.envIntensity ?? presetDef.envIntensity,
    envRotationDeg: shotOverride?.envRotationDeg ?? inherited.envRotationDeg ?? presetDef.envRotationDeg,
    exposure: shotOverride?.exposure ?? inherited.exposure ?? presetDef.exposure,
    toneMapping: shotOverride?.toneMapping ?? inherited.toneMapping ?? presetDef.toneMapping,
    ...(effectiveSpotIntensity !== undefined ? { spotIntensity: effectiveSpotIntensity } : {}),
    lights,
  };
}

function buildBeatGrid(beatSync: BeatSyncConfig, maxTimeSec: number): number[] {
  if (beatSync.beatTimesSec && beatSync.beatTimesSec.length > 0) {
    return [...beatSync.beatTimesSec].sort((a, b) => a - b);
  }
  const periodSec = 60 / (beatSync.bpm ?? 120);
  const grid: number[] = [];
  for (let t = beatSync.offsetSec; t <= maxTimeSec + periodSec; t += periodSec) {
    grid.push(Number(t.toFixed(6)));
  }
  return grid;
}

function snapTimeToGrid(targetSec: number, grid: number[], snapMode: BeatSyncConfig["snapMode"]): number {
  if (grid.length === 0) return targetSec;
  if (snapMode === "floor") {
    let best = grid[0]!;
    for (const beat of grid) {
      if (beat <= targetSec + 1e-6) best = beat;
    }
    return best;
  }
  if (snapMode === "ceil") {
    for (const beat of grid) {
      if (beat >= targetSec - 1e-6) return beat;
    }
    return grid[grid.length - 1]!;
  }
  let closest = grid[0]!;
  let minDiff = Math.abs(targetSec - closest);
  for (const beat of grid) {
    const diff = Math.abs(targetSec - beat);
    if (diff < minDiff) {
      minDiff = diff;
      closest = beat;
    }
  }
  return closest;
}

/**
 * Pure helper snapping multi-shot frame counts to beat boundaries while enforcing
 * minimum frames per shot and the 60s total timeline cap.
 */
export function applyBeatSyncToShotFrames(
  rawFrameCounts: number[],
  fps: number,
  beatSync: BeatSyncConfig,
): { frameCounts: number[]; snappedBoundariesSec: number[] } {
  if (rawFrameCounts.length <= 1) {
    return { frameCounts: [...rawFrameCounts], snappedBoundariesSec: [] };
  }
  const totalRawFrames = rawFrameCounts.reduce((acc, count) => acc + count, 0);
  const maxTotalFrames = Math.min(Math.round(60 * fps), totalRawFrames + Math.round(2 * fps));
  const minShotFrames = Math.max(2, Math.round(0.2 * fps));
  const grid = buildBeatGrid(beatSync, maxTotalFrames / fps);
  const boundaries: number[] = [];
  let runningRaw = 0;
  let prevFrame = 0;
  for (let i = 0; i < rawFrameCounts.length - 1; i++) {
    runningRaw += rawFrameCounts[i]!;
    const remainingShots = rawFrameCounts.length - 1 - i;
    const minBoundary = prevFrame + minShotFrames;
    const maxBoundary = Math.max(minBoundary, maxTotalFrames - remainingShots * minShotFrames);
    const snappedSec = snapTimeToGrid(runningRaw / fps, grid, beatSync.snapMode);
    const clampedFrame = Math.max(minBoundary, Math.min(maxBoundary, Math.round(snappedSec * fps)));
    boundaries.push(clampedFrame);
    prevFrame = clampedFrame;
  }
  const finalEndFrame = Math.max(prevFrame + minShotFrames, Math.min(maxTotalFrames, totalRawFrames));
  const frameCounts: number[] = [];
  let start = 0;
  for (const bound of boundaries) {
    frameCounts.push(bound - start);
    start = bound;
  }
  frameCounts.push(finalEndFrame - start);
  return { frameCounts, snappedBoundariesSec: boundaries.map((frame) => frame / fps) };
}

function defaultAlignForSlot(
  slot: OverlaySlotId,
  presetAlign: "left" | "center",
  isVertical: boolean,
): "left" | "center" | "right" {
  if (slot === "left_col") return "left";
  if (slot === "right_col") return "right";
  if (slot === "center" || isVertical) return "center";
  return presetAlign;
}

function resolveOverlayWindow(
  item: OverlayConfig,
  shots: ResolvedShot[],
  shotsById: Map<string, ResolvedShot>,
  fps: number,
  outputDurationSec: number,
): { startSec: number; endSec: number; hasExplicitAbsoluteWindow: boolean } {
  let defaultStart = 0;
  let defaultEnd = outputDurationSec;
  let shotStartSec = 0;
  if (item.shotId !== undefined) {
    const anchoredShot = shotsById.get(item.shotId);
    if (!anchoredShot) {
      throw new Error(`Overlay "${item.id}" references unknown shotId "${item.shotId}"`);
    }
    const nextShot = shots[anchoredShot.shotIndex + 1];
    shotStartSec = anchoredShot.outputStartFrame / fps;
    defaultStart = shotStartSec;
    const rawEnd = (anchoredShot.outputStartFrame + anchoredShot.frameCount) / fps;
    const cappedEnd =
      !item.clipToShotTransition && nextShot && nextShot.transitionIn.overlapFrames > 0
        ? Math.max(defaultStart + 1 / fps, nextShot.outputStartFrame / fps)
        : rawEnd;
    defaultEnd = Math.min(outputDurationSec, cappedEnd);
  }
  const startSec =
    item.localStartSec !== undefined
      ? shotStartSec + item.localStartSec
      : (item.startSec ?? defaultStart);
  const endSec =
    item.localEndSec !== undefined
      ? shotStartSec + item.localEndSec
      : (item.endSec ?? defaultEnd);
  if (endSec <= startSec) {
    throw new Error(`Overlay "${item.id}" resolved endSec (${endSec}) must exceed startSec (${startSec})`);
  }
  const hasExplicitAbsoluteWindow =
    item.shotId !== undefined && (item.startSec !== undefined || item.endSec !== undefined);
  return { startSec, endSec, hasExplicitAbsoluteWindow };
}

const VIETNAMESE_DIACRITIC_RE = /[ÀÁÂÃÈÉÊÌÍÒÓÔÕÙÚĂĐĨŨƠƯẠẢẤẦẨẪẬẮẰẲẴẶẸẺẼẾỀỂỄỆỈỊỌỎỐỒỔỖỘỚỜỞỠỢỤỦỨỪỬỮỰỲỴÝỶỸàáâãèéêìíòóôõùúăđĩũơưạảấầẩẫậắằẳẵặẹẻẽếềểễệỉịọỏốồổỗộớờởỡợụủứừửữựỳỵýỷỹ]/;
const VIETNAMESE_STACKED_DIACRITIC_RE = /[ẤẦẨẪẬẮẰẲẴẶẾỀỂỄỆỐỒỔỖỘỚỜỞỠỢỨỪỬỮỰấầẩẫậắằẳẵặếềểễệốồổỗộớờởỡợứừửữự]/;

function getTypographyRoleDefaults(
  preset: ReturnType<typeof getTypographyPreset>,
  kind: OverlayKind,
): TypographyRoleDefaults {
  switch (kind) {
    case "eyebrow":
    case "headline":
    case "subheadline":
    case "cta_pill":
    case "badge":
    case "logo":
    case "counter":
    case "callout":
    case "donut_chart":
      return preset.roles[kind];
    case "callout_pointer":
      return preset.roles.callout;
    case "ui_popout":
    case "tap_ripple":
    case "shockwave_ring":
    case "motion_asset":
    case "lens_magnifier":
    case "route_trace":
    case "pulse_beacon":
      return preset.roles.logo;
  }
}

function resolveOverlayStyleDefaults(
  item: OverlayConfig,
  presetId: TypographyPresetId,
  isVertical: boolean,
): Pick<ResolvedOverlay, "fontFamily" | "fontSizePx" | "fontWeight" | "lineHeight" | "letterSpacingEm" | "buttonShape" | "colorRgb" | "accentRgb" | "align"> {
  const preset = getTypographyPreset(presetId);
  const roleDef = getTypographyRoleDefaults(preset, item.kind);
  const defaultFont = item.kind === "headline" || item.kind === "counter" ? preset.displayFontFamily : preset.bodyFontFamily;
  const defaultColor: [number, number, number] =
    item.kind === "cta_pill"
      ? preset.ctaTextRgb
      : item.kind === "callout" || item.kind === "callout_pointer"
        ? [15, 23, 42]
        : [248, 250, 252];
  const defaultAccent: [number, number, number] =
    item.kind === "cta_pill"
      ? preset.ctaFillRgb
      : item.kind === "badge"
        ? (item.colorRgb ? [item.colorRgb[0], item.colorRgb[1], item.colorRgb[2]] : defaultColor)
        : [34, 197, 94];
  const plainText = (item.text ?? "").replace(/\*/g, "").trim();
  const isAllCapsText = item.uppercase || (plainText.length >= 4 && plainText === plainText.toUpperCase() && plainText !== plainText.toLowerCase());
  const isAllCapsVietnamese = isAllCapsText && VIETNAMESE_DIACRITIC_RE.test(plainText);
  const hasStackedVietnamese = isAllCapsVietnamese && VIETNAMESE_STACKED_DIACRITIC_RE.test(plainText);
  const defaultLineHeight = hasStackedVietnamese
    ? Math.max(roleDef.lineHeight, 1.28)
    : isAllCapsVietnamese
      ? Math.max(roleDef.lineHeight, 1.24)
      : item.uppercase
        ? Math.max(roleDef.lineHeight, 1.16)
        : roleDef.lineHeight;
  return {
    fontFamily: item.fontFamily ?? defaultFont,
    fontSizePx: item.fontSizePx ?? roleDef.fontSizePx,
    fontWeight: item.fontWeight ?? roleDef.fontWeight,
    lineHeight: item.lineHeight ?? defaultLineHeight,
    letterSpacingEm: item.letterSpacingEm ?? roleDef.letterSpacingEm,
    buttonShape: item.buttonShape ?? preset.ctaShape,
    colorRgb: item.colorRgb ? [item.colorRgb[0], item.colorRgb[1], item.colorRgb[2]] : defaultColor,
    accentRgb: item.accentRgb ? [item.accentRgb[0], item.accentRgb[1], item.accentRgb[2]] : defaultAccent,
    align: item.align ?? defaultAlignForSlot(item.slot, preset.defaultAlign, isVertical),
  };
}

function cloneRgbTuple(rgb: readonly [number, number, number]): [number, number, number] {
  return [rgb[0], rgb[1], rgb[2]];
}

function cloneOverlayDonut(donut: OverlayConfig["donut"]): ResolvedOverlay["donut"] {
  if (!donut) return undefined;
  return {
    ...donut,
    centerFillRgb: cloneRgbTuple(donut.centerFillRgb),
    slices: donut.slices.map((s) => ({ value: s.value, colorRgb: cloneRgbTuple(s.colorRgb) })),
    ...(donut.centerCounter ? { centerCounter: { ...donut.centerCounter } } : {}),
  };
}

function cloneOverlayUiPopout(cfg: OverlayConfig["uiPopout"]): UiPopoutOverlayConfig | undefined {
  if (!cfg) return undefined;
  return {
    sourceUvRect: [cfg.sourceUvRect[0], cfg.sourceUvRect[1], cfg.sourceUvRect[2], cfg.sourceUvRect[3]],
    mode: cfg.mode,
    style: cfg.style,
    popScale: cfg.popScale,
    liftXPx: cfg.liftXPx,
    liftYPx: cfg.liftYPx,
    ...(cfg.zLiftMeters !== undefined ? { zLiftMeters: cfg.zLiftMeters } : {}),
    ...(cfg.thicknessMeters !== undefined ? { thicknessMeters: cfg.thicknessMeters } : {}),
    ...(cfg.sideEdgeRgb !== undefined ? { sideEdgeRgb: cloneRgbTuple(cfg.sideEdgeRgb) } : {}),
    ...(cfg.autoScreenDim !== undefined ? { autoScreenDim: cfg.autoScreenDim } : {}),
    ...(cfg.sheenOpacity !== undefined ? { sheenOpacity: cfg.sheenOpacity } : {}),
    ...(cfg.widthRatio !== undefined ? { widthRatio: cfg.widthRatio } : {}),
    radiusPx: cfg.radiusPx,
    ...(cfg.borderRgb !== undefined ? { borderRgb: cloneRgbTuple(cfg.borderRgb) } : {}),
    borderWidthPx: cfg.borderWidthPx,
    borderOpacity: cfg.borderOpacity,
    ...(cfg.glowRgb !== undefined ? { glowRgb: cloneRgbTuple(cfg.glowRgb) } : {}),
    glowOpacity: cfg.glowOpacity,
    glowBlurPx: cfg.glowBlurPx,
    elevationShadow: cfg.elevationShadow,
    shadowStrength: cfg.shadowStrength,
    shadowOffsetXPx: cfg.shadowOffsetXPx,
    shadowOffsetYPx: cfg.shadowOffsetYPx,
    shadowBlurPx: cfg.shadowBlurPx,
    ...(cfg.opacity !== undefined ? { opacity: cfg.opacity } : {}),
    ...(cfg.anchorPx !== undefined ? { anchorPx: [cfg.anchorPx[0], cfg.anchorPx[1]] as [number, number] } : {}),
  };
}

function cloneOverlayTapRipple(cfg: OverlayConfig["tapRipple"]): TapRippleConfig | undefined {
  if (!cfg) return undefined;
  return {
    radiusPx: cfg.radiusPx,
    ...(cfg.colorRgb !== undefined ? { colorRgb: cloneRgbTuple(cfg.colorRgb) } : {}),
    ringCount: cfg.ringCount,
    ...(cfg.lineWidthPx !== undefined ? { lineWidthPx: cfg.lineWidthPx } : {}),
    opacity: cfg.opacity,
    ...(cfg.followPopoutId !== undefined ? { followPopoutId: cfg.followPopoutId } : {}),
  };
}

function cloneOverlayShockwave(cfg: OverlayConfig["shockwave"]): ShockwaveConfig | undefined {
  if (!cfg) return undefined;
  return {
    startRadiusPx: cfg.startRadiusPx,
    endRadiusPx: cfg.endRadiusPx,
    ...(cfg.colorRgb !== undefined ? { colorRgb: cloneRgbTuple(cfg.colorRgb) } : {}),
    ringCount: cfg.ringCount,
    lineWidthPx: cfg.lineWidthPx,
    glowBlurPx: cfg.glowBlurPx,
    opacity: cfg.opacity,
  };
}

function cloneOverlayMotionAsset(cfg: OverlayConfig["motionAsset"]): MotionAssetConfig | undefined {
  if (!cfg) return undefined;
  return {
    kind: cfg.kind,
    ...(cfg.sizePx !== undefined ? { sizePx: cfg.sizePx } : {}),
    scale: cfg.scale,
    rotationDeg: cfg.rotationDeg,
    opacity: cfg.opacity,
    ...(cfg.colorRgb !== undefined ? { colorRgb: cloneRgbTuple(cfg.colorRgb) } : {}),
    ...(cfg.accentRgb !== undefined ? { accentRgb: cloneRgbTuple(cfg.accentRgb) } : {}),
    ...(cfg.glowRgb !== undefined ? { glowRgb: cloneRgbTuple(cfg.glowRgb) } : {}),
    ...(cfg.glowOpacity !== undefined ? { glowOpacity: cfg.glowOpacity } : {}),
    ...(cfg.glowBlurPx !== undefined ? { glowBlurPx: cfg.glowBlurPx } : {}),
    ...(cfg.bodyColorRgb !== undefined ? { bodyColorRgb: cloneRgbTuple(cfg.bodyColorRgb) } : {}),
    ...(cfg.shackleColorRgb !== undefined ? { shackleColorRgb: cloneRgbTuple(cfg.shackleColorRgb) } : {}),
    ...(cfg.bodyOpacity !== undefined ? { bodyOpacity: cfg.bodyOpacity } : {}),
    ...(cfg.showKeyhole !== undefined ? { showKeyhole: cfg.showKeyhole } : {}),
    ...(cfg.shackleMotion !== undefined ? { shackleMotion: cfg.shackleMotion } : {}),
    ...(cfg.shackleWidthRatio !== undefined ? { shackleWidthRatio: cfg.shackleWidthRatio } : {}),
    ...(cfg.glassWashOpacity !== undefined ? { glassWashOpacity: cfg.glassWashOpacity } : {}),
    ...(cfg.triggerProgress !== undefined ? { triggerProgress: cfg.triggerProgress } : {}),
    ...(cfg.openAngleDeg !== undefined ? { openAngleDeg: cfg.openAngleDeg } : {}),
    ...(cfg.openLiftRatio !== undefined ? { openLiftRatio: cfg.openLiftRatio } : {}),
    ...(cfg.iconGlyph !== undefined ? { iconGlyph: cfg.iconGlyph } : {}),
    ...(cfg.emitShockwave !== undefined ? { emitShockwave: cfg.emitShockwave } : {}),
    ...(cfg.shockwaveColorRgb !== undefined ? { shockwaveColorRgb: cloneRgbTuple(cfg.shockwaveColorRgb) } : {}),
    ...(cfg.shockwaveRadiusPx !== undefined ? { shockwaveRadiusPx: cfg.shockwaveRadiusPx } : {}),
    ...(cfg.checkRgb !== undefined ? { checkRgb: cloneRgbTuple(cfg.checkRgb) } : {}),
    ...(cfg.sparkle !== undefined ? { sparkle: cfg.sparkle } : {}),
    ...(cfg.imagePath !== undefined ? { imagePath: cfg.imagePath } : {}),
    ...(cfg.framePaths !== undefined ? { framePaths: [...cfg.framePaths] } : {}),
  };
}

function cloneFootageConfig(cfg: ShotConfig["footage"]): FootageConfig | undefined {
  if (!cfg) return undefined;
  const grade = cfg.grade
    ? {
        ...(cfg.grade.contrast !== undefined ? { contrast: cfg.grade.contrast } : {}),
        ...(cfg.grade.saturation !== undefined ? { saturation: cfg.grade.saturation } : {}),
        ...(cfg.grade.brightness !== undefined ? { brightness: cfg.grade.brightness } : {}),
        ...(cfg.grade.warmth !== undefined ? { warmth: cfg.grade.warmth } : {}),
      }
    : undefined;
  return {
    path: cfg.path,
    startSec: cfg.startSec,
    ...(cfg.endSec !== undefined ? { endSec: cfg.endSec } : {}),
    playbackRate: cfg.playbackRate,
    fit: cfg.fit,
    keepAudio: cfg.keepAudio,
    holdEndFrame: cfg.holdEndFrame,
    dim: cfg.dim,
    vignette: cfg.vignette,
    sourceKind: cfg.sourceKind ?? "diffusion",
    ...(grade && Object.keys(grade).length > 0 ? { grade } : {}),
  };
}

function cloneScreenRedactRects(rects: readonly ScreenRedactRectConfig[] | undefined): ScreenRedactRectConfig[] {
  if (!rects || rects.length === 0) return [];
  return rects.map((r) => ({
    u: r.u,
    v: r.v,
    w: r.w,
    h: r.h,
    radiusUv: r.radiusUv,
    rgb: cloneRgbTuple(r.rgb),
  }));
}

function cloneScreenPatchRects(
  rects: readonly (ScreenPatchRectConfig | z.infer<typeof screenPatchRectSchema>)[] | undefined,
): ScreenPatchRectConfig[] {
  if (!rects || rects.length === 0) return [];
  return rects.map((r) => ({
    u: r.u,
    v: r.v,
    w: r.w,
    h: r.h,
    mode: r.mode,
    ...(r.rgb !== undefined ? { rgb: cloneRgbTuple(r.rgb) } : {}),
    featherPx: r.featherPx,
  }));
}

function cloneHighlightSweep(cfg: OverlayConfig["highlightSweep"]): HighlightSweepConfig | undefined {
  if (!cfg) return undefined;
  return {
    ...(cfg.highlightRgb !== undefined ? { highlightRgb: cloneRgbTuple(cfg.highlightRgb) } : {}),
    ...(cfg.highlightTextRgb !== undefined ? { highlightTextRgb: cloneRgbTuple(cfg.highlightTextRgb) } : {}),
    direction: cfg.direction,
    ...(cfg.padXPx !== undefined ? { padXPx: cfg.padXPx } : {}),
    ...(cfg.padYPx !== undefined ? { padYPx: cfg.padYPx } : {}),
    ...(cfg.radiusPx !== undefined ? { radiusPx: cfg.radiusPx } : {}),
    ...(cfg.highlightOpacity !== undefined ? { highlightOpacity: cfg.highlightOpacity } : {}),
    ...(cfg.staggerRatio !== undefined ? { staggerRatio: cfg.staggerRatio } : {}),
  };
}

function cloneSplitCurtain(cfg: OverlayConfig["splitCurtain"]): SplitCurtainConfig | undefined {
  if (!cfg) return undefined;
  return {
    direction: cfg.direction,
    ...(cfg.lineStaggerSec !== undefined ? { lineStaggerSec: cfg.lineStaggerSec } : {}),
    ...(cfg.lineStaggerRatio !== undefined ? { lineStaggerRatio: cfg.lineStaggerRatio } : {}),
    ...(cfg.slideDistancePx !== undefined ? { slideDistancePx: cfg.slideDistancePx } : {}),
  };
}

function cloneCalloutPointer(cfg: OverlayConfig["calloutPointer"]): CalloutPointerOverlayConfig | undefined {
  if (!cfg) return undefined;
  return {
    ...(cfg.title !== undefined ? { title: cfg.title } : {}),
    ...(cfg.subtitle !== undefined ? { subtitle: cfg.subtitle } : {}),
    ...(cfg.targetUv !== undefined ? { targetUv: [cfg.targetUv[0], cfg.targetUv[1]] as [number, number] } : {}),
    ...(cfg.targetPx !== undefined ? { targetPx: [cfg.targetPx[0], cfg.targetPx[1]] as [number, number] } : {}),
    ...(cfg.targetAnchor !== undefined ? { targetAnchor: { ...cfg.targetAnchor } } : {}),
    ...(cfg.cardPx !== undefined ? { cardPx: [cfg.cardPx[0], cfg.cardPx[1]] as [number, number] } : {}),
    ...(cfg.cardAnchor !== undefined ? { cardAnchor: { ...cfg.cardAnchor } } : {}),
    ...(cfg.cardOffsetXPx !== undefined ? { cardOffsetXPx: cfg.cardOffsetXPx } : {}),
    ...(cfg.cardOffsetYPx !== undefined ? { cardOffsetYPx: cfg.cardOffsetYPx } : {}),
    lineStyle: cfg.lineStyle,
    cardOriginX: cfg.cardOriginX,
    cardOriginY: cfg.cardOriginY,
    ...(cfg.maxCardWidthPx !== undefined ? { maxCardWidthPx: cfg.maxCardWidthPx } : {}),
    ...(cfg.titleFontSizePx !== undefined ? { titleFontSizePx: cfg.titleFontSizePx } : {}),
    ...(cfg.subtitleFontSizePx !== undefined ? { subtitleFontSizePx: cfg.subtitleFontSizePx } : {}),
    cardFillRgb: cloneRgbTuple(cfg.cardFillRgb),
    cardOpacity: cfg.cardOpacity,
    cardRadiusPx: cfg.cardRadiusPx,
    ...(cfg.cardPadXPx !== undefined ? { cardPadXPx: cfg.cardPadXPx } : {}),
    ...(cfg.cardPadYPx !== undefined ? { cardPadYPx: cfg.cardPadYPx } : {}),
    ...(cfg.borderRgb !== undefined ? { borderRgb: cloneRgbTuple(cfg.borderRgb) } : {}),
    ...(cfg.borderOpacity !== undefined ? { borderOpacity: cfg.borderOpacity } : {}),
    ...(cfg.borderWidthPx !== undefined ? { borderWidthPx: cfg.borderWidthPx } : {}),
    ...(cfg.accentRgb !== undefined ? { accentRgb: cloneRgbTuple(cfg.accentRgb) } : {}),
    accentStripeSide: cfg.accentStripeSide,
    ...(cfg.accentStripeWidthPx !== undefined ? { accentStripeWidthPx: cfg.accentStripeWidthPx } : {}),
    ...(cfg.titleColorRgb !== undefined ? { titleColorRgb: cloneRgbTuple(cfg.titleColorRgb) } : {}),
    ...(cfg.subtitleColorRgb !== undefined ? { subtitleColorRgb: cloneRgbTuple(cfg.subtitleColorRgb) } : {}),
    ...(cfg.lineColorRgb !== undefined ? { lineColorRgb: cloneRgbTuple(cfg.lineColorRgb) } : {}),
    ...(cfg.lineWidthPx !== undefined ? { lineWidthPx: cfg.lineWidthPx } : {}),
    ...(cfg.anchorColorRgb !== undefined ? { anchorColorRgb: cloneRgbTuple(cfg.anchorColorRgb) } : {}),
    ...(cfg.anchorRadiusPx !== undefined ? { anchorRadiusPx: cfg.anchorRadiusPx } : {}),
    elevationShadow: cfg.elevationShadow,
    ...(cfg.opacity !== undefined ? { opacity: cfg.opacity } : {}),
  };
}

function cloneLensMagnifier(cfg: OverlayConfig["lensMagnifier"]): LensMagnifierOverlayConfig | undefined {
  if (!cfg) return undefined;
  return {
    sourceUvRect: [cfg.sourceUvRect[0], cfg.sourceUvRect[1], cfg.sourceUvRect[2], cfg.sourceUvRect[3]],
    ...(cfg.x !== undefined ? { x: cfg.x } : {}),
    ...(cfg.y !== undefined ? { y: cfg.y } : {}),
    ...(cfg.anchor !== undefined ? { anchor: { ...cfg.anchor } } : {}),
    offsetXPx: cfg.offsetXPx,
    offsetYPx: cfg.offsetYPx,
    radiusPx: cfg.radiusPx,
    zoomFactor: cfg.zoomFactor,
    shape: cfg.shape,
    ...(cfg.opacity !== undefined ? { opacity: cfg.opacity } : {}),
    ...(cfg.rimColorRgb !== undefined ? { rimColorRgb: cloneRgbTuple(cfg.rimColorRgb) } : {}),
    ...(cfg.accentRgb !== undefined ? { accentRgb: cloneRgbTuple(cfg.accentRgb) } : {}),
    ...(cfg.rimWidthPx !== undefined ? { rimWidthPx: cfg.rimWidthPx } : {}),
    dropShadow: cfg.dropShadow,
    ...(cfg.showConnector !== undefined ? { showConnector: cfg.showConnector } : {}),
    ...(cfg.connectorColorRgb !== undefined ? { connectorColorRgb: cloneRgbTuple(cfg.connectorColorRgb) } : {}),
    ...(cfg.connectorWidthPx !== undefined ? { connectorWidthPx: cfg.connectorWidthPx } : {}),
    ...(cfg.connectorRingRadiusPx !== undefined ? { connectorRingRadiusPx: cfg.connectorRingRadiusPx } : {}),
  };
}

function cloneRouteTrace(cfg: OverlayConfig["routeTrace"]): RouteTraceOverlayConfig | undefined {
  if (!cfg) return undefined;
  return {
    waypointsUv: cfg.waypointsUv.map(([u, v]) => [u, v] as [number, number]),
    lineStyle: cfg.lineStyle,
    curveMode: cfg.curveMode,
    ...(cfg.colorRgb !== undefined ? { colorRgb: cloneRgbTuple(cfg.colorRgb) } : {}),
    ...(cfg.headColorRgb !== undefined ? { headColorRgb: cloneRgbTuple(cfg.headColorRgb) } : {}),
    lineWidthPx: cfg.lineWidthPx,
    glowBlurPx: cfg.glowBlurPx,
    ...(cfg.dashPatternPx !== undefined ? { dashPatternPx: [cfg.dashPatternPx[0], cfg.dashPatternPx[1]] as [number, number] } : {}),
    ...(cfg.headRadiusPx !== undefined ? { headRadiusPx: cfg.headRadiusPx } : {}),
    showWaypoints: cfg.showWaypoints,
    opacity: cfg.opacity,
  };
}

function clonePulseBeacon(cfg: OverlayConfig["pulseBeacon"]): PulseBeaconOverlayConfig | undefined {
  if (!cfg) return undefined;
  return {
    coreRadiusPx: cfg.coreRadiusPx,
    maxRadiusPx: cfg.maxRadiusPx,
    ringCount: cfg.ringCount,
    ...(cfg.colorRgb !== undefined ? { colorRgb: cloneRgbTuple(cfg.colorRgb) } : {}),
    ...(cfg.coreColorRgb !== undefined ? { coreColorRgb: cloneRgbTuple(cfg.coreColorRgb) } : {}),
    ...(cfg.lineWidthPx !== undefined ? { lineWidthPx: cfg.lineWidthPx } : {}),
    softGlow: cfg.softGlow,
    glowBlurPx: cfg.glowBlurPx,
    opacity: cfg.opacity,
  };
}

function cloneEdgeScrim(scrim: EdgeScrimConfig): EdgeScrimConfig {
  return {
    position: scrim.position,
    colorRgb: cloneRgbTuple(scrim.colorRgb),
    opacity: scrim.opacity,
    heightRatio: scrim.heightRatio,
  };
}

function toResolvedOverlay(
  item: OverlayConfig,
  window: { startSec: number; endSec: number; hasExplicitAbsoluteWindow: boolean },
  presetId: TypographyPresetId,
  isVertical: boolean,
): ResolvedOverlay {
  const style = resolveOverlayStyleDefaults(item, presetId, isVertical);
  const normalizedText = item.text !== undefined && item.text.trim() !== "" ? item.text : undefined;
  const donut = cloneOverlayDonut(item.donut);
  const uiPopout = cloneOverlayUiPopout(item.uiPopout);
  const tapRipple = cloneOverlayTapRipple(item.tapRipple);
  const shockwave = cloneOverlayShockwave(item.shockwave);
  const motionAsset = cloneOverlayMotionAsset(item.motionAsset);
  const highlightSweep = cloneHighlightSweep(item.highlightSweep);
  const splitCurtain = cloneSplitCurtain(item.splitCurtain);
  const calloutPointer = cloneCalloutPointer(item.calloutPointer);
  const lensMagnifier = cloneLensMagnifier(item.lensMagnifier);
  const routeTrace = cloneRouteTrace(item.routeTrace);
  const pulseBeacon = clonePulseBeacon(item.pulseBeacon);
  return {
    id: item.id, kind: item.kind, slot: item.slot,
    ...(item.shotId !== undefined ? { shotId: item.shotId } : {}),
    startSec: window.startSec, endSec: window.endSec,
    hasExplicitAbsoluteWindow: window.hasExplicitAbsoluteWindow,
    ...(normalizedText !== undefined ? { text: normalizedText } : {}),
    ...(item.imagePath !== undefined ? { imagePath: item.imagePath } : {}),
    ...(item.fontPath !== undefined ? { fontPath: item.fontPath } : {}),
    ...style,
    ...(item.accentRgb !== undefined ? { hasExplicitAccentRgb: true } : {}),
    badgeStyle: item.badgeStyle,
    ...(item.textGradient
      ? {
          textGradient: {
            topRgb: cloneRgbTuple(item.textGradient.topRgb),
            bottomRgb: cloneRgbTuple(item.textGradient.bottomRgb),
          },
        }
      : {}),
    uppercase: item.uppercase, textShadow: item.textShadow,
    ...(item.maxWidthRatio !== undefined ? { maxWidthRatio: item.maxWidthRatio } : {}),
    ...(item.maxHeightPx !== undefined ? { maxHeightPx: item.maxHeightPx } : {}),
    ...(item.paddingXPx !== undefined ? { paddingXPx: item.paddingXPx } : {}),
    ...(item.paddingYPx !== undefined ? { paddingYPx: item.paddingYPx } : {}),
    opacity: item.opacity, offsetXPx: item.offsetXPx, offsetYPx: item.offsetYPx,
    rotationDeg: item.rotationDeg, zIndex: item.zIndex,
    ...(item.anchor ? { anchor: { ...item.anchor } } : {}),
    anchorOriginX: item.anchorOriginX,
    anchorOriginY: item.anchorOriginY,
    ...(item.glow ? { glow: { ...item.glow, colorRgb: cloneRgbTuple(item.glow.colorRgb) } } : {}),
    ...(item.keyframes ? { keyframes: item.keyframes.map((kf) => ({ ...kf })) } : {}),
    elevationShadow: item.elevationShadow, allowScreenOverlap: item.allowScreenOverlap,
    ...(item.counter
      ? { counter: { ...item.counter, ...(item.counter.odometer ? { odometer: { ...item.counter.odometer } } : {}) } }
      : {}),
    ...(item.callout ? { callout: { ...item.callout, cardFillRgb: cloneRgbTuple(item.callout.cardFillRgb) } } : {}),
    ...(donut ? { donut } : {}),
    ...(uiPopout ? { uiPopout } : {}),
    ...(tapRipple ? { tapRipple } : {}),
    ...(shockwave ? { shockwave } : {}),
    ...(motionAsset ? { motionAsset } : {}),
    ...(highlightSweep ? { highlightSweep } : {}),
    ...(splitCurtain ? { splitCurtain } : {}),
    ...(calloutPointer ? { calloutPointer } : {}),
    ...(lensMagnifier ? { lensMagnifier } : {}),
    ...(routeTrace ? { routeTrace } : {}),
    ...(pulseBeacon ? { pulseBeacon } : {}),
    ...(item.screenUv !== undefined ? { screenUv: [item.screenUv[0], item.screenUv[1]] as [number, number] } : {}),
    ...(item.deviceId !== undefined ? { deviceId: item.deviceId } : {}),
    ...(item.wordTimingsSec !== undefined ? { wordTimingsSec: [...item.wordTimingsSec] } : {}),
    wordRevealDurationSec: item.wordRevealDurationSec,
    clipToShotTransition: item.clipToShotTransition,
    ...(item.backdrop
      ? {
          backdrop: {
            colorRgb: cloneRgbTuple(item.backdrop.colorRgb),
            opacity: item.backdrop.opacity,
            radiusPx: item.backdrop.radiusPx,
            paddingPx: item.backdrop.paddingPx,
            ...(item.backdrop.borderRgb !== undefined ? { borderRgb: cloneRgbTuple(item.backdrop.borderRgb) } : {}),
            borderWidthPx: item.backdrop.borderWidthPx,
            borderOpacity: item.backdrop.borderOpacity,
          },
        }
      : {}),
    enterAnimation: item.enterAnimation, exitAnimation: item.exitAnimation,
    enterDurationSec: item.enterDurationSec, exitDurationSec: item.exitDurationSec,
  };
}

function resolveOverlaysV2(
  overlays: OverlayConfig[] | undefined,
  shots: ResolvedShot[],
  fps: number,
  outputDurationSec: number,
  presetId: TypographyPresetId,
  isVertical: boolean,
): ResolvedOverlay[] {
  if (!overlays || overlays.length === 0) return [];
  const shotsById = new Map<string, ResolvedShot>(shots.map((shot) => [shot.id, shot]));
  return overlays.map((item) => toResolvedOverlay(item, resolveOverlayWindow(item, shots, shotsById, fps, outputDurationSec), presetId, isVertical));
}

function buildBlurKeyframesFromLegacy(
  explicit: ScalarKeyframe[] | undefined,
  blurPx: number,
  blurStartSec: number,
): ScalarKeyframe[] {
  if (explicit && explicit.length > 0) {
    return explicit.map((k) => ({ ...k })).sort((a, b) => a.timeSec - b.timeSec);
  }
  if (blurPx <= 0) return [];
  if (blurStartSec <= 1e-4) {
    return [{ timeSec: 0, value: blurPx, easing: "linear" }];
  }
  return [
    { timeSec: 0, value: 0, easing: "linear" },
    { timeSec: blurStartSec, value: 0, easing: "linear" },
    { timeSec: blurStartSec + 0.3, value: blurPx, easing: "ease_out_cubic" },
  ];
}

function buildV1Shot(parsed: SceneConfig, totalFrames: number): ResolvedShot {
  const { keyframes, ...motionBase } = parsed.motion;
  const resolvedMotion: ResolvedDeviceLayer["motion"] = { ...motionBase, ...(keyframes ? { keyframes } : {}) };
  const resolvedLighting: ResolvedLightingConfig = {
    envPreset: parsed.lighting.envPreset,
    envIntensity: parsed.lighting.envIntensity,
    envRotationDeg: parsed.lighting.envRotationDeg,
    exposure: parsed.lighting.exposure,
    toneMapping: parsed.lighting.toneMapping,
    ...(parsed.lighting.spotIntensity !== undefined ? { spotIntensity: parsed.lighting.spotIntensity } : {}),
  };
  const screenSeg = parsed.screenClip
    ? { path: parsed.screenClip.path, startSec: 0, playbackRate: 1.0, holdEndFrame: true, keepAudio: parsed.screenClip.keepAudio }
    : undefined;
  const primaryDevice: ResolvedDeviceLayer = {
    id: "primary",
    deviceId: parsed.deviceId,
    zIndex: 0,
    framing: "center",
    motionPreset: parsed.motion.archetype,
    motion: resolvedMotion,
    lighting: resolvedLighting,
    shadow: parsed.shadow,
    ...(parsed.glassReflectionIntensity !== undefined ? { glassReflectionIntensity: parsed.glassReflectionIntensity } : {}),
    ...(screenSeg ? { screenSegment: screenSeg } : {}),
    blurKeyframes: [],
    opacityKeyframes: [],
    screenDimKeyframes: [],
    screenBlurKeyframes: [],
    screenRedactRects: [],
    screenPatchRects: [],
    screenScrimKeyframes: [],
    screenScrimRgb: [0, 0, 0],
  };
  return {
    id: "shot-1", kind: "device", shotIndex: 0, startFrame: 0, frameCount: totalFrames, durationSec: parsed.durationSec,
    framing: "center", deviceBlurPx: 0, deviceBlurStartSec: 0, blurKeyframes: [], opacityKeyframes: [],
    screenDimKeyframes: [], screenBlurKeyframes: [], screenRedactRects: [], screenPatchRects: [], screenScrimKeyframes: [], screenScrimRgb: [0, 0, 0],
    motionPreset: parsed.motion.archetype, motion: resolvedMotion, lighting: resolvedLighting,
    shadow: parsed.shadow, background: parsed.background, backgroundOrbs: [], edgeScrims: [],
    ...(parsed.glassReflectionIntensity !== undefined ? { glassReflectionIntensity: parsed.glassReflectionIntensity } : {}),
    ...(screenSeg ? { screenSegment: screenSeg } : {}),
    devices: [primaryDevice], transitionIn: { type: "cut", durationSec: 0, overlapFrames: 0 }, outputStartFrame: 0,
  };
}

function normalizeV1Scene(parsed: SceneConfig): NormalizedTimeline {
  const totalFrames = Math.max(1, Math.round(parsed.durationSec * parsed.fps));
  return {
    schemaVersion: "1.0",
    deviceId: parsed.deviceId,
    materialMode: parsed.materialMode,
    resolution: parsed.resolution,
    fps: parsed.fps,
    transitionTimingMode: "overlap",
    totalFrames,
    totalDurationSec: parsed.durationSec,
    outputTotalFrames: totalFrames,
    outputDurationSec: totalFrames / parsed.fps,
    beatSnappedBoundariesSec: [],
    safeZone: "none",
    typographyPreset: "editorial_clean",
    backgroundOrbs: [],
    edgeScrims: [],
    overlays: [],
    shots: [buildV1Shot(parsed, totalFrames)],
  };
}

function resolveShotTransition(
  raw: ShotConfig["transitionIn"],
  shotIndex: number,
  prevFrameCount: number,
  currFrameCount: number,
  fps: number,
): ResolvedTransition {
  if (shotIndex === 0 || !raw || raw.type === "cut") {
    return { type: "cut", durationSec: 0, overlapFrames: 0 };
  }
  const maxOverlap = Math.floor(Math.min(prevFrameCount, currFrameCount) * 0.45);
  if (maxOverlap < 1) {
    return { type: "cut", durationSec: 0, overlapFrames: 0 };
  }
  const requestedDur = raw.durationSec ?? 0.3;
  const overlapFrames = Math.max(1, Math.min(maxOverlap, Math.round(requestedDur * fps)));
  return {
    type: raw.type,
    durationSec: overlapFrames / fps,
    overlapFrames,
    ...(raw.shape !== undefined ? { shape: raw.shape } : {}),
    ...(raw.svgPath !== undefined ? { svgPath: raw.svgPath } : {}),
    ...(raw.colorRgb !== undefined ? { colorRgb: cloneRgbTuple(raw.colorRgb) } : {}),
    ...(raw.accentRgb !== undefined ? { accentRgb: cloneRgbTuple(raw.accentRgb) } : {}),
    ...(raw.centerX !== undefined ? { centerX: raw.centerX } : {}),
    ...(raw.centerY !== undefined ? { centerY: raw.centerY } : {}),
    ...(raw.direction !== undefined ? { direction: raw.direction } : {}),
    ...(raw.iconStyle !== undefined ? { iconStyle: raw.iconStyle } : {}),
    ...(raw.portalStyle !== undefined ? { portalStyle: raw.portalStyle } : {}),
    ...(raw.ringWidthPx !== undefined ? { ringWidthPx: raw.ringWidthPx } : {}),
    ...(raw.angleDeg !== undefined ? { angleDeg: raw.angleDeg } : {}),
    ...(raw.bandWidthPx !== undefined ? { bandWidthPx: raw.bandWidthPx } : {}),
    ...(raw.seamWidthPx !== undefined ? { seamWidthPx: raw.seamWidthPx } : {}),
    ...(raw.seamRgb !== undefined ? { seamRgb: cloneRgbTuple(raw.seamRgb) } : {}),
    ...(raw.lightColorRgb !== undefined ? { lightColorRgb: cloneRgbTuple(raw.lightColorRgb) } : {}),
    ...(raw.intensity !== undefined ? { intensity: raw.intensity } : {}),
    ...(raw.pushScale !== undefined ? { pushScale: raw.pushScale } : {}),
    ...(raw.dimStrength !== undefined ? { dimStrength: raw.dimStrength } : {}),
    ...(raw.smearRatio !== undefined ? { smearRatio: raw.smearRatio } : {}),
    ...(raw.featherPx !== undefined ? { featherPx: raw.featherPx } : {}),
    ...(raw.bloomIntensity !== undefined ? { bloomIntensity: raw.bloomIntensity } : {}),
    ...(raw.sweepWidthRatio !== undefined ? { sweepWidthRatio: raw.sweepWidthRatio } : {}),
    ...(raw.recedeDim !== undefined ? { recedeDim: raw.recedeDim } : {}),
    ...(raw.recedeScaleDelta !== undefined ? { recedeScaleDelta: raw.recedeScaleDelta } : {}),
  };
}

function resolveShotMotionV2(m: ShotConfig["motion"]): ResolvedDeviceLayer["motion"] {
  return {
    archetype: m.preset, easing: m.easing,
    yawStartDeg: m.yawStartDeg ?? -22, yawEndDeg: m.yawEndDeg ?? 18,
    pitchDeg: m.pitchDeg ?? 6, rollDeg: m.rollDeg ?? 0,
    floatAmplitude: m.floatAmplitude, cameraDistance: m.cameraDistance, cameraFovDeg: m.cameraFovDeg,
    ...(m.keyframes ? { keyframes: m.keyframes } : {}),
  };
}

function resolveSingleDeviceLayer(
  parsed: SceneConfigV2,
  shot: ShotConfig,
  dev: DeviceLayerConfig,
  shotLighting: ResolvedLightingConfig,
  shotGlassRef: number | undefined,
  shotBlurKeyframes: ScalarKeyframe[],
  shotOpacityKeyframes: ScalarKeyframe[],
  shotScreenDimKeyframes: ScalarKeyframe[],
  shotScreenBlurKeyframes: ScalarKeyframe[],
  shotScreenRedactRects: ScreenRedactRectConfig[],
  shotScreenPatchRects: ScreenPatchRectConfig[],
  shotScreenScrimKeyframes: ScalarKeyframe[],
  shotScreenScrimRgb: [number, number, number],
): ResolvedDeviceLayer {
  const devGlass = dev.glassReflectionIntensity ?? shotGlassRef;
  const devScreen = dev.screenSegment ?? shot.screenSegment ?? parsed.screenClip;
  const devBlur = dev.blurKeyframes || dev.blurPx > 0
    ? buildBlurKeyframesFromLegacy(dev.blurKeyframes, dev.blurPx, dev.blurStartSec)
    : shotBlurKeyframes.map((k) => ({ ...k }));
  const devOpacity = dev.opacityKeyframes
    ? dev.opacityKeyframes.map((k) => ({ ...k })).sort((a, b) => a.timeSec - b.timeSec)
    : shotOpacityKeyframes.map((k) => ({ ...k }));
  const devScreenDim = dev.screenDimKeyframes
    ? dev.screenDimKeyframes.map((k) => ({ ...k })).sort((a, b) => a.timeSec - b.timeSec)
    : shotScreenDimKeyframes.map((k) => ({ ...k }));
  const devScreenBlur = dev.screenBlurKeyframes
    ? dev.screenBlurKeyframes.map((k) => ({ ...k })).sort((a, b) => a.timeSec - b.timeSec)
    : shotScreenBlurKeyframes.map((k) => ({ ...k }));
  const devScreenRedact = dev.screenRedactRects !== undefined
    ? cloneScreenRedactRects(dev.screenRedactRects)
    : cloneScreenRedactRects(shotScreenRedactRects);
  const devScreenPatch = dev.screenPatchRects !== undefined
    ? cloneScreenPatchRects(dev.screenPatchRects)
    : cloneScreenPatchRects(shotScreenPatchRects);
  const devScreenScrim = dev.screenScrimKeyframes
    ? dev.screenScrimKeyframes.map((k) => ({ ...k })).sort((a, b) => a.timeSec - b.timeSec)
    : shotScreenScrimKeyframes.map((k) => ({ ...k }));
  const devScreenScrimRgb = dev.screenScrimRgb
    ? cloneRgbTuple(dev.screenScrimRgb)
    : cloneRgbTuple(shotScreenScrimRgb);
  const isSingleDevice = (shot.devices?.length ?? 0) === 1;
  const resolvedFraming = dev.framing ?? (isSingleDevice ? shot.framing : "center");
  const resolvedViewport = dev.viewport ?? (isSingleDevice ? shot.viewport : undefined);
  const resolvedMotion = dev.motion ?? shot.motion;
  return {
    id: dev.id, deviceId: dev.deviceId ?? parsed.deviceId, zIndex: dev.zIndex, framing: resolvedFraming,
    ...(resolvedViewport ? { viewport: { ...resolvedViewport } } : {}),
    motionPreset: resolvedMotion.preset, motion: resolveShotMotionV2(resolvedMotion),
    lighting: dev.lighting ? resolveLightingV2(shotLighting, dev.lighting) : shotLighting,
    shadow: dev.shadow ?? shot.shadow ?? parsed.shadow,
    ...(devGlass !== undefined ? { glassReflectionIntensity: devGlass } : {}),
    ...(devScreen ? { screenSegment: devScreen } : {}),
    ...(dev.focusRect ? { focusRect: dev.focusRect } : {}),
    blurKeyframes: devBlur, opacityKeyframes: devOpacity,
    screenDimKeyframes: devScreenDim, screenBlurKeyframes: devScreenBlur, screenRedactRects: devScreenRedact,
    screenPatchRects: devScreenPatch,
    screenScrimKeyframes: devScreenScrim, screenScrimRgb: devScreenScrimRgb,
  };
}

function resolveDeviceLayersForShot(
  parsed: SceneConfigV2,
  shot: ShotConfig,
  shotLighting: ResolvedLightingConfig,
  shotGlassRef: number | undefined,
  shotBlurKeyframes: ScalarKeyframe[],
  shotOpacityKeyframes: ScalarKeyframe[],
  shotScreenDimKeyframes: ScalarKeyframe[],
  shotScreenBlurKeyframes: ScalarKeyframe[],
  shotScreenRedactRects: ScreenRedactRectConfig[],
  shotScreenPatchRects: ScreenPatchRectConfig[],
  shotScreenScrimKeyframes: ScalarKeyframe[],
  shotScreenScrimRgb: [number, number, number],
): ResolvedDeviceLayer[] {
  if (shot.kind === "graphic" || shot.kind === "footage") return [];
  if (!shot.devices || shot.devices.length === 0) {
    const screenSeg = shot.screenSegment ?? parsed.screenClip;
    return [{
      id: "primary", deviceId: parsed.deviceId, zIndex: 0, framing: shot.framing,
      ...(shot.viewport ? { viewport: { ...shot.viewport } } : {}),
      motionPreset: shot.motion.preset, motion: resolveShotMotionV2(shot.motion),
      lighting: shotLighting, shadow: shot.shadow ?? parsed.shadow,
      ...(shotGlassRef !== undefined ? { glassReflectionIntensity: shotGlassRef } : {}),
      ...(screenSeg ? { screenSegment: screenSeg } : {}),
      ...(shot.focusRect ? { focusRect: shot.focusRect } : {}),
      blurKeyframes: shotBlurKeyframes, opacityKeyframes: shotOpacityKeyframes,
      screenDimKeyframes: shotScreenDimKeyframes.map((k) => ({ ...k })),
      screenBlurKeyframes: shotScreenBlurKeyframes.map((k) => ({ ...k })),
      screenRedactRects: cloneScreenRedactRects(shotScreenRedactRects),
      screenPatchRects: cloneScreenPatchRects(shotScreenPatchRects),
      screenScrimKeyframes: shotScreenScrimKeyframes.map((k) => ({ ...k })),
      screenScrimRgb: cloneRgbTuple(shotScreenScrimRgb),
    }];
  }
  return shot.devices
    .map((dev, order) => ({
      order,
      layer: resolveSingleDeviceLayer(
        parsed, shot, dev, shotLighting, shotGlassRef,
        shotBlurKeyframes, shotOpacityKeyframes,
        shotScreenDimKeyframes, shotScreenBlurKeyframes, shotScreenRedactRects, shotScreenPatchRects,
        shotScreenScrimKeyframes, shotScreenScrimRgb,
      ),
    }))
    .sort((a, b) => (a.layer.zIndex !== b.layer.zIndex ? a.layer.zIndex - b.layer.zIndex : a.order - b.order))
    .map((entry) => entry.layer);
}

function resolveShotV2(
  parsed: SceneConfigV2,
  shot: ShotConfig,
  shotIndex: number,
  startFrame: number,
  frameCount: number,
  transitionIn: ResolvedTransition,
  outputStartFrame: number,
): ResolvedShot {
  const glassRef = shot.glassReflectionIntensity ?? parsed.glassReflectionIntensity;
  const shotLighting = resolveLightingV2(parsed.lighting, shot.lighting);
  const blurKeyframes = buildBlurKeyframesFromLegacy(shot.blurKeyframes, shot.deviceBlurPx, shot.deviceBlurStartSec);
  const opacityKeyframes = shot.opacityKeyframes
    ? shot.opacityKeyframes.map((k) => ({ ...k })).sort((a, b) => a.timeSec - b.timeSec)
    : [];
  const screenDimKeyframes = shot.screenDimKeyframes
    ? shot.screenDimKeyframes.map((k) => ({ ...k })).sort((a, b) => a.timeSec - b.timeSec)
    : [];
  const screenBlurKeyframes = shot.screenBlurKeyframes
    ? shot.screenBlurKeyframes.map((k) => ({ ...k })).sort((a, b) => a.timeSec - b.timeSec)
    : [];
  const screenRedactRects = cloneScreenRedactRects(shot.screenRedactRects);
  const screenPatchRects = cloneScreenPatchRects(shot.screenPatchRects);
  const screenScrimKeyframes = shot.screenScrimKeyframes
    ? shot.screenScrimKeyframes.map((k) => ({ ...k })).sort((a, b) => a.timeSec - b.timeSec)
    : [];
  const screenScrimRgb = cloneRgbTuple(shot.screenScrimRgb);
  const devices = resolveDeviceLayersForShot(
    parsed, shot, shotLighting, glassRef,
    blurKeyframes, opacityKeyframes,
    screenDimKeyframes, screenBlurKeyframes, screenRedactRects, screenPatchRects,
    screenScrimKeyframes, screenScrimRgb,
  );
  const primary = devices[0];
  const rawOrbs = shot.backgroundOrbs ?? parsed.backgroundOrbs ?? [];
  const backgroundOrbs = rawOrbs.map((o) => ({ ...o, colorRgb: cloneRgbTuple(o.colorRgb) }));
  const edgeScrims = shot.edgeScrims !== undefined
    ? shot.edgeScrims.map(cloneEdgeScrim)
    : (parsed.edgeScrims ?? []).map(cloneEdgeScrim);
  const screenSeg = shot.kind === "graphic" || shot.kind === "footage"
    ? undefined
    : (primary?.screenSegment ?? shot.screenSegment ?? parsed.screenClip);
  const footage = cloneFootageConfig(shot.footage);
  return {
    id: shot.id, kind: shot.kind, shotIndex, startFrame, frameCount, durationSec: frameCount / parsed.fps,
    framing: primary?.framing ?? shot.framing,
    ...(primary?.viewport ? { viewport: { ...primary.viewport } } : shot.viewport ? { viewport: { ...shot.viewport } } : {}),
    deviceBlurPx: shot.deviceBlurPx, deviceBlurStartSec: shot.deviceBlurStartSec, blurKeyframes, opacityKeyframes,
    screenDimKeyframes, screenBlurKeyframes, screenRedactRects, screenPatchRects, screenScrimKeyframes, screenScrimRgb,
    ...(footage ? { footage } : {}),
    motionPreset: primary?.motionPreset ?? shot.motion.preset,
    motion: primary?.motion ?? resolveShotMotionV2(shot.motion),
    lighting: primary?.lighting ?? shotLighting, shadow: primary?.shadow ?? shot.shadow ?? parsed.shadow,
    background: shot.background ?? parsed.background, backgroundOrbs, edgeScrims,
    ...(glassRef !== undefined ? { glassReflectionIntensity: glassRef } : {}),
    ...(screenSeg ? { screenSegment: screenSeg } : {}),
    ...(primary?.focusRect ? { focusRect: primary.focusRect } : shot.focusRect ? { focusRect: shot.focusRect } : {}),
    devices, transitionIn, outputStartFrame,
  };
}

function normalizeV2Scene(parsed: SceneConfigV2): NormalizedTimeline {
  const rawFrameCounts = parsed.shots.map((shot) => Math.max(1, Math.round(shot.durationSec * parsed.fps)));
  const beatResult = parsed.beatSync
    ? applyBeatSyncToShotFrames(rawFrameCounts, parsed.fps, parsed.beatSync)
    : { frameCounts: rawFrameCounts, snappedBoundariesSec: [] };
  const baseFrameCounts = beatResult.frameCounts;
  const preserveTotal = parsed.transitionTimingMode === "preserve_total";
  let step2Cursor = 0;
  let outputCursor = 0;
  let prevFrameCount = 0;
  let resolvedShots: ResolvedShot[];
  if (preserveTotal) {
    const baseTransitions = parsed.shots.map((shot, idx) =>
      resolveShotTransition(
        shot.transitionIn,
        idx,
        idx > 0 ? baseFrameCounts[idx - 1]! : 0,
        baseFrameCounts[idx]!,
        parsed.fps,
      ),
    );
    resolvedShots = parsed.shots.map((shot, idx) => {
      const nextOverlap = idx < parsed.shots.length - 1 ? baseTransitions[idx + 1]!.overlapFrames : 0;
      const frameCount = baseFrameCounts[idx]! + nextOverlap;
      const transitionIn = baseTransitions[idx]!;
      const outputStartFrame = idx === 0 ? 0 : outputCursor - transitionIn.overlapFrames;
      const resolved = resolveShotV2(parsed, shot, idx, step2Cursor, frameCount, transitionIn, outputStartFrame);
      step2Cursor += frameCount;
      outputCursor = outputStartFrame + frameCount;
      return resolved;
    });
  } else {
    resolvedShots = parsed.shots.map((shot, idx) => {
      const frameCount = baseFrameCounts[idx]!;
      const transitionIn = resolveShotTransition(shot.transitionIn, idx, prevFrameCount, frameCount, parsed.fps);
      const outputStartFrame = idx === 0 ? 0 : outputCursor - transitionIn.overlapFrames;
      const resolved = resolveShotV2(parsed, shot, idx, step2Cursor, frameCount, transitionIn, outputStartFrame);
      step2Cursor += frameCount;
      outputCursor = outputStartFrame + frameCount;
      prevFrameCount = frameCount;
      return resolved;
    });
  }
  const outputDurationSec = outputCursor / parsed.fps;
  const isVertical = parsed.resolution.height > parsed.resolution.width * 1.2;
  const overlays = resolveOverlaysV2(parsed.overlays, resolvedShots, parsed.fps, outputDurationSec, parsed.typographyPreset, isVertical);
  const backgroundOrbs = (parsed.backgroundOrbs ?? []).map((o) => ({ ...o, colorRgb: [...o.colorRgb] as [number, number, number] }));
  return {
    schemaVersion: "2.0", deviceId: parsed.deviceId, materialMode: parsed.materialMode, resolution: parsed.resolution, fps: parsed.fps,
    transitionTimingMode: parsed.transitionTimingMode,
    totalFrames: step2Cursor, totalDurationSec: step2Cursor / parsed.fps, outputTotalFrames: outputCursor, outputDurationSec,
    beatSnappedBoundariesSec: beatResult.snappedBoundariesSec, safeZone: parsed.safeZone, typographyPreset: parsed.typographyPreset,
    backgroundOrbs, edgeScrims: parsed.edgeScrims ?? [], overlays, ...(parsed.audio ? { audio: parsed.audio } : {}), shots: resolvedShots,
  };
}

export interface TimelineShotSummary {
  id: string;
  kind: ShotKind;
  outputStartSec: number;
  outputEndSec: number;
  durationSec: number;
  transitionInType: ShotTransitionType;
  transitionOverlapSec: number;
}

export interface TimelineSummary {
  transitionTimingMode: TransitionTimingMode;
  outputDurationSec: number;
  outputTotalFrames: number;
  shots: TimelineShotSummary[];
}

export function buildTimelineSummary(timeline: NormalizedTimeline): TimelineSummary {
  const safeFps = Math.max(1, timeline.fps);
  return {
    transitionTimingMode: timeline.transitionTimingMode,
    outputDurationSec: timeline.outputDurationSec,
    outputTotalFrames: timeline.outputTotalFrames,
    shots: timeline.shots.map((shot) => {
      const outputStartSec = shot.outputStartFrame / safeFps;
      const outputEndSec = (shot.outputStartFrame + shot.frameCount) / safeFps;
      return {
        id: shot.id,
        kind: shot.kind,
        outputStartSec,
        outputEndSec,
        durationSec: shot.durationSec,
        transitionInType: shot.transitionIn.type,
        transitionOverlapSec: shot.transitionIn.overlapFrames / safeFps,
      };
    }),
  };
}

/**
 * Normalizes either a `schemaVersion: "1.0"` single-shot scene or a `schemaVersion: "2.0"`
 * multi-shot storyboard into a uniform frame-indexed `NormalizedTimeline`.
 */
export function normalizeScene(input: AnySceneConfigInput): NormalizedTimeline {
  const parsed = validateSceneAny(input);
  return parsed.schemaVersion === "1.0" ? normalizeV1Scene(parsed) : normalizeV2Scene(parsed);
}
