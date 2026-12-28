import { z } from "zod";
import { describeUnknownName } from "./suggest.js";
import {
  getLightingPreset,
  getTypographyPreset,
  rotateLikePhone,
  type FramingPresetId,
  type LightingPresetId,
  type ShotMotionPresetId,
  type SphericalLightSpec,
  type TypographyPresetId,
} from "./presets.js";
import { assertActionAllowed } from "../director/action.js";

/** Every place in a scene where `key` is valid, for keys written at the wrong level. */
function placesOfKey(version: 1 | 2, key: string): string[] {
  const places: string[] = [];
  const walk = (schema: unknown, prefix: string): void => {
    if (schema instanceof z.ZodObject) {
      for (const [name, child] of Object.entries(schema.shape)) {
        if (name === key && prefix) places.push(prefix + name);
        walk(child, `${prefix}${name}.`);
      }
    } else if (schema instanceof z.ZodOptional) walk(schema.unwrap(), prefix);
    else if (schema instanceof z.ZodDefault || schema instanceof z.ZodPrefault) walk(schema.unwrap(), prefix);
    else if (schema instanceof z.ZodArray) walk(schema.element, `${prefix.slice(0, -1)}[].`);
    else if (schema instanceof z.ZodDiscriminatedUnion)
      for (const option of schema.options) walk(option, prefix);
  };
  walk(version === 2 ? sceneConfigV2Schema : sceneConfigSchema, "");
  return [...new Set(places)];
}

/** `z.object` that rejects unknown keys and suggests the closest valid one. */
function strictObject<T extends z.ZodRawShape>(shape: T, version: 1 | 2 = 1) {
  const keys = Object.keys(shape);
  return z.strictObject(shape, {
    error: (issue) =>
      issue.code === "unrecognized_keys"
        ? issue.keys.map((key) => describeUnknownName("key", key, keys, placesOfKey(version, key))).join(" ")
        : undefined,
  });
}

/** `strictObject` for version 2.0 scenes, whose "belongs at" hints name version 2.0 places. */
function strictV2<T extends z.ZodRawShape>(shape: T) {
  return strictObject(shape, 2);
}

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

export const viewportPlacementSchema = strictV2({
  centerX: z.number().min(-0.5).max(1.5).default(0.5),
  centerY: z.number().min(-0.5).max(1.5).default(0.5),
  heightRatio: z.number().min(0.15).max(1.5).default(0.72),
});
export type ViewportPlacementConfig = z.infer<typeof viewportPlacementSchema>;

export const scalarKeyframeSchema = strictV2({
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

/** How far a foldable phone is shut: 0 is open and 1 is shut. */
export const foldKeyframeSchema = scalarKeyframeSchema.extend({
  value: z.number().min(0).max(1),
});

export const ambientOrbSchema = strictV2({
  colorRgb: rgbTupleSchema,
  opacity: z.number().min(0).max(1).default(0.18),
  centerX: z.number().min(-0.5).max(1.5),
  centerY: z.number().min(-0.5).max(1.5),
  radius: z.number().min(0.05).max(2.0).default(0.42),
  driftX: z.number().min(-0.25).max(0.25).default(0),
  driftY: z.number().min(-0.25).max(0.25).default(0),
});
export type AmbientOrbConfig = z.infer<typeof ambientOrbSchema>;

export const overlayGlowSchema = strictV2({
  colorRgb: rgbTupleSchema,
  opacity: z.number().min(0).max(1).default(0.35),
  radiusPx: z.number().positive().max(240).default(48),
});
export type OverlayGlowConfig = z.infer<typeof overlayGlowSchema>;

export const overlayKeyframe2DSchema = strictV2({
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

export const edgeScrimSchema = strictV2({
  position: z.enum(["top", "bottom"]),
  colorRgb: rgbTupleSchema.default([8, 10, 16]),
  opacity: z.number().min(0).max(0.85).default(0.55),
  heightRatio: z.number().min(0.1).max(0.6).default(0.32),
});
export type EdgeScrimConfig = z.infer<typeof edgeScrimSchema>;

export const shotKindSchema = z.enum(["device", "graphic"]);
export type ShotKind = z.infer<typeof shotKindSchema>;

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
  "whip",
  "flash",
  "circle_open",
]);
export type ShotTransitionType = z.infer<typeof shotTransitionTypeSchema>;

export const shotTransitionSchema = strictV2({
  type: shotTransitionTypeSchema.default("cut"),
  durationSec: z.number().min(0).max(2).optional(),
});

export const counterConfigSchema = strictV2({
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
});
export type CounterConfig = z.infer<typeof counterConfigSchema>;

export const donutSliceSchema = strictV2({
  value: z.number().finite().positive(),
  colorRgb: rgbTupleSchema,
});
export type DonutSliceConfig = z.infer<typeof donutSliceSchema>;

export const donutChartConfigSchema = strictV2({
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

export const calloutConfigSchema = strictV2({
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

export const overlayAnchorSchema = strictV2({
  xRatio: z.number().min(0.05).max(0.95),
  yRatio: z.number().min(0.05).max(0.95),
});
export type OverlayAnchorConfig = z.infer<typeof overlayAnchorSchema>;

export const sfxTrackSchema = strictV2({
  path: z.string().min(1),
  startSec: z.number().min(0).max(60),
  volumeDb: z.number().min(-60).max(12).default(-6),
  fadeInSec: z.number().min(0).max(2).default(0.01),
  fadeOutSec: z.number().min(0).max(2).default(0.04),
});
export type SfxTrackConfig = z.infer<typeof sfxTrackSchema>;

export const overlayBackdropSchema = strictV2({
  colorRgb: rgbTupleSchema.default([10, 14, 24]),
  opacity: z.number().min(0).max(1).default(0.55),
  radiusPx: z.number().min(0).max(64).default(16),
  paddingPx: z.number().min(0).max(48).default(18),
});

export const overlaySchema = strictV2({
    id: z.string().min(1),
    kind: overlayKindSchema,
    slot: overlaySlotSchema.default("top_safe"),
    shotId: z.string().min(1).optional(),
    startSec: z.number().min(0).optional(),
    endSec: z.number().positive().optional(),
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
    glow: overlayGlowSchema.optional(),
    keyframes: z.array(overlayKeyframe2DSchema).min(2).max(32).optional(),
    elevationShadow: z.boolean().default(false),
    allowScreenOverlap: z.boolean().default(false),
    counter: counterConfigSchema.optional(),
    callout: calloutConfigSchema.optional(),
    donut: donutChartConfigSchema.optional(),
    backdrop: overlayBackdropSchema.optional(),
    enterAnimation: overlayAnimationSchema.default("fade_up"),
    /** Default "fade_up", or "none" for an overlay that stays until the video ends. */
    exitAnimation: overlayAnimationSchema.optional(),
    enterDurationSec: z.number().min(0).max(2).default(0.35),
    exitDurationSec: z.number().min(0).max(2).default(0.25),
  })
  .superRefine((item, ctx) => {
    if (item.kind === "logo") {
      if (!item.imagePath || item.imagePath.trim() === "") {
        ctx.addIssue({ code: "custom", message: `Overlay "${item.id}" (logo) requires non-empty imagePath`, path: ["imagePath"] });
      }
    } else if (item.kind === "counter") {
      if (!item.counter) {
        ctx.addIssue({ code: "custom", message: `Overlay "${item.id}" (counter) requires counter config`, path: ["counter"] });
      }
    } else if (item.kind === "donut_chart") {
      if (!item.donut) {
        ctx.addIssue({ code: "custom", message: `Overlay "${item.id}" (donut_chart) requires donut config`, path: ["donut"] });
      }
    } else if (item.kind === "callout") {
      const hasText = Boolean(item.text && item.text.trim() !== "");
      const hasImg = Boolean(item.imagePath && item.imagePath.trim() !== "");
      if (!hasText && !hasImg) {
        ctx.addIssue({ code: "custom", message: `Overlay "${item.id}" (callout) requires text or imagePath`, path: ["text"] });
      }
    } else if (!item.text || item.text.trim() === "") {
      ctx.addIssue({ code: "custom", message: `Overlay "${item.id}" (${item.kind}) requires non-empty text`, path: ["text"] });
    }
    if (item.startSec !== undefined && item.endSec !== undefined && item.endSec <= item.startSec) {
      ctx.addIssue({ code: "custom", message: `Overlay "${item.id}" endSec must be strictly greater than startSec`, path: ["endSec"] });
    }
  });

export type OverlayConfig = z.infer<typeof overlaySchema>;

export const audioV2Schema = strictV2({
  clipAudio: strictV2({
      enabled: z.boolean().default(true),
      volumeDb: z.number().min(-60).max(12).default(0),
      fadeInSec: z.number().min(0).max(10).default(0),
      fadeOutSec: z.number().min(0).max(10).default(0),
    })
    .optional(),
  bgm: strictV2({
      path: z.string().min(1),
      startSec: z.number().min(0).max(3600).default(0),
      volumeDb: z.number().min(-60).max(12).default(-14),
      fadeInSec: z.number().min(0).max(10).default(0.5),
      fadeOutSec: z.number().min(0).max(10).default(1.0),
      loop: z.boolean().default(true),
    })
    .optional(),
  voiceover: strictV2({
      path: z.string().min(1),
      startSec: z.number().min(0).max(60).default(0),
      volumeDb: z.number().min(-60).max(12).default(0),
      fadeInSec: z.number().min(0).max(10).default(0.05),
      fadeOutSec: z.number().min(0).max(10).default(0.1),
    })
    .optional(),
  ducking: strictV2({
      enabled: z.boolean().default(true),
      thresholdDb: z.number().min(-60).max(-6).default(-26),
      ratio: z.number().min(1.5).max(20).default(6),
      attackMs: z.number().min(5).max(500).default(25),
      releaseMs: z.number().min(50).max(2000).default(280),
    })
    .optional(),
  sfx: z.array(sfxTrackSchema).max(32).optional(),
  /** Left out, the mix is normalized when it has music or a voice. */
  normalizeLoudness: z.boolean().optional(),
});

export type AudioConfigV2 = z.infer<typeof audioV2Schema>;

export const beatSyncSchema = strictV2({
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
  strictObject({ type: z.literal("transparent") }),
  strictObject({ type: z.literal("solid"), rgb: rgbTupleSchema }),
  strictObject({
    type: z.literal("linear_gradient"),
    topRgb: rgbTupleSchema,
    bottomRgb: rgbTupleSchema,
  }),
]);

export const backgroundV2Schema = z.discriminatedUnion("type", [
  strictV2({ type: z.literal("transparent") }),
  strictV2({ type: z.literal("solid"), rgb: rgbTupleSchema }),
  strictV2({
    type: z.literal("linear_gradient"),
    topRgb: rgbTupleSchema,
    bottomRgb: rgbTupleSchema,
  }),
  strictV2({
    type: z.literal("radial_gradient"),
    innerRgb: rgbTupleSchema,
    outerRgb: rgbTupleSchema,
    centerX: z.number().min(0).max(1).default(0.5),
    centerY: z.number().min(0).max(1).default(0.5),
    radius: z.number().positive().max(3).default(0.85),
  }),
  strictV2({
    type: z.literal("mesh_gradient"),
    topLeftRgb: rgbTupleSchema,
    topRightRgb: rgbTupleSchema,
    bottomLeftRgb: rgbTupleSchema,
    bottomRightRgb: rgbTupleSchema,
  }),
  strictV2({
    type: z.literal("image"),
    path: z.string().min(1),
    blur: z.number().min(0).max(60).default(0),
    dim: z.number().min(0).max(1).default(0.25),
    vignette: z.number().min(0).max(1).default(0.2),
  }),
  /** A moving picture that fills the frame. Its sound is not used. */
  strictV2({
    type: z.literal("video"),
    path: z.string().min(1),
    startSec: z.number().min(0).default(0),
    playbackRate: z.number().min(0.25).max(4).default(1),
    /** Starts again from `startSec` when the file ends; without it the last picture stays. */
    loop: z.boolean().default(true),
    blur: z.number().min(0).max(60).default(0),
    dim: z.number().min(0).max(1).default(0),
    vignette: z.number().min(0).max(1).default(0),
  }),
]);

export type BackgroundConfigV2 = z.infer<typeof backgroundV2Schema>;

export const lightingPresetIdSchema = z.enum([
  "studio_m",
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
  "hero_reveal",
  "gentle_float",
  "turntable_360",
  "closeup_hold",
  "dive_in",
  "keyframes",
]);

export const sphericalLightSchema = strictV2({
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

export const screenSegmentSchema = strictV2({
    matrix: z.enum(["auto","bt601","bt709"]).optional(),
    path: z.string().min(1),
    startSec: z.number().min(0).default(0),
    endSec: z.number().positive().optional(),
    /** Seconds into the shot at which the range starts playing; its first frame is held before that. */
    playAtSec: z.number().finite().min(0).optional(),
    playbackRate: z.number().min(0.25).max(4.0).default(1.0),
    holdEndFrame: z.boolean().default(true),
    keepAudio: z.boolean().default(true),
    /** `contain` shows the whole clip and pads; `cover` fills the screen and crops centrally. */
    fit: z.enum(["contain", "cover", "safe"]).default("contain"),
    padRgb: rgbTupleSchema.default([0, 0, 0]),
  })
  .refine((seg) => seg.endSec === undefined || seg.endSec > seg.startSec, {
    message: "screenSegment.endSec must be strictly greater than startSec",
  });

export type ScreenSegmentConfig = z.infer<typeof screenSegmentSchema>;

/** A segment after normalization. The extra field comes from the clip of a version 1.0 scene. */
export type ResolvedScreenSegment = ScreenSegmentConfig & {
  endBehavior?: "hold" | "error";
};

export const motionArchetypeSchema = z.enum([
  "hero_reveal",
  "gentle_float",
  "turntable_360",
  "closeup_hold",
  "keyframes",
]);

/** 60 seconds at 60 fps. More keyframes than frames cannot be shown, and a list without a limit can use up the memory. */
const MAX_SCENE_FRAMES = 3600;

export const motionKeyframeSchema = strictObject({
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

// The same shapes as in version 1.0, with hints that name version 2.0 places.
const motionKeyframeV2Schema = strictV2(motionKeyframeSchema.shape);

export const DEFAULT_DEVICE_ID = "iphone-18-pro-max";

export const sceneConfigSchema = strictObject({
  schemaVersion: z.literal("1.0").default("1.0"),
  deviceId: z.string().min(1).default(DEFAULT_DEVICE_ID),
  /** Use the bundled materials of each model. */
  materialMode: z.literal("realistic").default("realistic"),
  resolution: strictObject({
    width: z.number().int().min(64).max(3840),
    height: z.number().int().min(64).max(3840),
  }).prefault({ width: 1080, height: 1920 }),
  fps: z.number().int().min(1).max(60).default(30),
  durationSec: z.number().positive().max(60),
  motion: strictObject({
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
    keyframes: z.array(motionKeyframeSchema).max(MAX_SCENE_FRAMES).optional(),
  }),
  lighting: strictObject({
    envPreset: z.string().min(1).default("studio"),
    envIntensity: z.number().min(0).max(5).default(1.0),
    envRotationDeg: z.number().finite().default(0),
    exposure: z.number().min(0.1).max(4).default(1.0),
    toneMapping: z.enum(["aces", "neutral", "linear"]).default("aces"),
    /** Finite-distance soft spotlight pool intensity (default: 0.32 for `studio`, 0.10 for `studio_bright`). */
    spotIntensity: z.number().min(0).max(5).optional(),
  }).prefault({
    envPreset: "studio",
    envIntensity: 1.0,
    envRotationDeg: 0,
    exposure: 1.0,
    toneMapping: "aces",
  }),
  shadow: strictObject({
    mode: z.enum(["floating", "floor", "none"]).default("floating"),
    opacity: z.number().min(0).max(1).default(0.52),
    offsetY: z.number().finite().optional(),
  }).prefault({
    mode: "floating",
    opacity: 0.52,
  }),
  glassReflectionIntensity: z.number().min(0).max(1).optional(),
  background: backgroundSchema.prefault({
    type: "linear_gradient",
    topRgb: [244, 246, 250],
    bottomRgb: [222, 228, 238],
  }),
  screenClip: strictObject({
    path: z.string().min(1),
    keepAudio: z.boolean().default(true),
    /** `contain` shows the whole clip and pads; `cover` fills the screen and crops centrally. */
    fit: z.enum(["contain", "cover"]).default("contain"),
    padRgb: rgbTupleSchema.default([0, 0, 0]),
    /** Source range to use; `sourceEndSec` is exclusive and defaults to the end of the clip. */
    sourceStartSec: z.number().finite().min(0).default(0),
    sourceEndSec: z.number().finite().positive().optional(),
    /** Output time at which the range starts; its first frame is held before that. */
    playAtSec: z.number().finite().min(0).default(0),
    /** When the range ends before the video: hold its last frame (with a warning) or fail. */
    endBehavior: z.enum(["hold", "error"]).default("hold"),
  })
    .superRefine((clip, context) => {
      if (clip.sourceEndSec !== undefined && clip.sourceEndSec <= clip.sourceStartSec) {
        context.addIssue({
          code: "custom",
          path: ["sourceEndSec"],
          message: `sourceEndSec (${clip.sourceEndSec}) must be greater than sourceStartSec (${clip.sourceStartSec}).`,
        });
      }
    })
    .optional(),
});

export type SceneConfig = z.infer<typeof sceneConfigSchema>;
export type SceneConfigInput = z.input<typeof sceneConfigSchema>;

const shadowV2Schema = strictV2(sceneConfigSchema.shape.shadow.unwrap().shape);

const studioEffectsSchema = strictV2({
  finish: z.boolean().optional(),
  lens: z.boolean().optional(),
  glass: z.boolean().optional(),
  softShadow: z.boolean().optional(),
});

export const lightingV2Schema = strictV2({
  effects: studioEffectsSchema.optional(),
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

export const shotMotionV2Schema = strictV2({
  preset: shotMotionPresetSchema.default("rise_in"),
  easing: easingSchema.default("ease_in_out_cubic"),
  yawStartDeg: z.number().finite().optional(),
  yawEndDeg: z.number().finite().optional(),
  pitchDeg: z.number().finite().optional(),
  rollDeg: z.number().finite().optional(),
  floatAmplitude: z.number().finite().default(0.003),
  cameraDistance: z.number().positive().default(0.42),
  cameraFovDeg: z.number().min(15).max(80).default(34),
  keyframes: z.array(motionKeyframeV2Schema).max(MAX_SCENE_FRAMES).optional(),
});

export const deviceLayerSchema = strictV2({
  id: z.string().min(1),
  deviceId: z.string().min(1).optional(),
  zIndex: z.number().finite().default(0),
  /** Without its own, the only phone of a shot takes `framing`, `viewport` and `focusRect` from the shot. */
  framing: framingPresetSchema.optional(),
  viewport: viewportPlacementSchema.optional(),
  /** Default: the motion of the shot. */
  motion: shotMotionV2Schema.optional(),
  lighting: lightingV2Schema.optional(),
  shadow: shadowV2Schema.optional(),
  glassReflectionIntensity: z.number().min(0).max(1).optional(),
  screenSegment: screenSegmentSchema.optional(),
  focusRect: focusRectSchema.optional(),
  blurPx: z.number().min(0).max(40).default(0),
  blurStartSec: z.number().min(0).default(0),
  blurKeyframes: z.array(blurKeyframeSchema).min(1).max(32).optional(),
  opacityKeyframes: z.array(opacityKeyframeSchema).min(1).max(32).optional(),
  foldKeyframes: z.array(foldKeyframeSchema).min(1).max(32).optional(),
  coverScreenSegment: screenSegmentSchema.optional(),
});
export type DeviceLayerConfig = z.infer<typeof deviceLayerSchema>;

/** "Something happens in this part of the recording": the camera is computed to show it. */
export const actionSchema = strictV2({
  /** Source seconds of the recording, like the segment's `startSec` and `endSec`. */
  startSec: z.number().finite().min(0),
  endSec: z.number().finite().positive(),
  /** [x, y, width, height] in pixels of the recording. */
  rect: z.tuple([z.number().min(0), z.number().min(0), z.number().positive(), z.number().positive()]),
  /** Letter height in pixels of the recording. */
  textPx: z.number().positive().optional(),
  /** Which way the phone leans in the close-up; "none" keeps it upright and flat. */
  tilt: z.enum(["left", "right", "none"]).default("left"),
});
export type ActionConfig = z.infer<typeof actionSchema>;

/** An open shutter: phones that move fast smear like on film. */
export const motionBlurSchema = strictV2({
  /** How much of the time between two frames the shutter is open: 180 is the look of film. */
  shutterDeg: z.number().min(10).max(360).default(180),
  /** The most poses drawn for one frame. Slow movement takes fewer. */
  maxSamples: z.number().int().min(3).max(15).default(9),
});
export type MotionBlurConfig = z.infer<typeof motionBlurSchema>;

/** Sharp at one point of the display, soft in front of it and behind. Shows on a tilted phone. */
export const depthOfFieldSchema = strictV2({
  focusX: z.number().min(0).max(1).default(0.5),
  focusY: z.number().min(0).max(1).default(0.5),
  /** The strongest blur, in pixels at 1080. */
  blurPx: z.number().min(0).max(40).default(10),
  /** How much nearer or farther than the focus gets the strongest blur, as a share of the distance. */
  range: z.number().min(0.02).max(1).default(0.18),
});
export type DepthOfFieldConfig = z.infer<typeof depthOfFieldSchema>;

/** A piece of the recording that leaves the display and floats in the frame. */
export const uiCardSchema = strictV2({
  /** The phone it belongs to. Needed when the shot has several. */
  deviceId: z.string().min(1).optional(),
  /** [left, top, width, height] as shares of the upright recording. */
  rect: z.tuple([z.number().min(0).max(1), z.number().min(0).max(1), z.number().min(0.02).max(1), z.number().min(0.01).max(1)])
    .refine(([x, y, w, h]) => x + w <= 1.0001 && y + h <= 1.0001, { message: "rect must lie inside the recording" }),
  /** Seconds of the shot. */
  startSec: z.number().min(0).max(60),
  endSec: z.number().positive().max(60),
  /** Its centre in the frame, and its width as a share of the frame. */
  toX: z.number().min(-0.2).max(1.2),
  toY: z.number().min(-0.2).max(1.2),
  widthRatio: z.number().min(0.05).max(1.2),
  rollDeg: z.number().min(-45).max(45).default(0),
  easeSec: z.number().min(0).max(3).default(0.6),
  /** How the card leaves: back to its place on the display, or it fades out. */
  exit: z.enum(["return", "fade"]).default("return"),
  /** Corner radius as a share of its shorter side. */
  radius: z.number().min(0).max(0.5).default(0.16),
  shadow: z.number().min(0).max(1).default(0.35),
  /** How far it floats up and down, as a share of the frame height. */
  bob: z.number().min(0).max(0.05).default(0.004),
}).refine((card) => card.endSec > card.startSec, { message: "endSec must be greater than startSec", path: ["endSec"] });
export type UiCardConfig = z.infer<typeof uiCardSchema>;

/** A fingertip that taps. On a phone its place is in the recording; in a graphic shot, in the frame. */
export const touchSchema = strictV2({
  deviceId: z.string().min(1).optional(),
  /** Seconds of the shot at which it presses. */
  timeSec: z.number().min(0).max(60),
  x: z.number().min(0).max(1),
  y: z.number().min(0).max(1),
  /** Where it comes from. Default: from the lower right. */
  fromX: z.number().min(-0.5).max(1.5).optional(),
  fromY: z.number().min(-0.5).max(1.5).optional(),
  approachSec: z.number().min(0).max(5).default(0.6),
  holdSec: z.number().min(0).max(10).default(0.35),
  /** Radius as a share of the shorter side of the display. */
  size: z.number().min(0.01).max(0.2).default(0.05),
  colorRgb: rgbTupleSchema.default([255, 255, 255]),
});
export type TouchConfig = z.infer<typeof touchSchema>;

/** The ids of the phones of a grid, row by row. */
export function gridDeviceIds(grid: { columns: number; rows: number }): string[] {
  return Array.from({ length: grid.columns * grid.rows }, (_, i) => `r${Math.floor(i / grid.columns)}c${i % grid.columns}`);
}

/** The most phones of one shot, listed or in a grid. */
export const MAX_SHOT_DEVICES = 12;

/** A wall of phones in one space. The camera starts wide and flies to one of them. */
export const deviceGridSchema = strictV2({
  columns: z.number().int().min(1).max(6),
  rows: z.number().int().min(1).max(6),
  /** The recordings, handed out row by row and from the start again. */
  clips: z.array(screenSegmentSchema).min(1).max(MAX_SHOT_DEVICES),
  /** Between phones, as a share of the width of one. */
  gap: z.number().min(0).max(2).default(0.18),
  /** How far every other column is shifted, as a share of the height of a phone. */
  stagger: z.number().min(0).max(1).default(0.5),
  /** Turn of the whole wall. */
  pitchDeg: z.number().min(-70).max(70).default(-24),
  yawDeg: z.number().min(-70).max(70).default(10),
  rollDeg: z.number().min(-90).max(90).default(8),
  /** The phone the camera flies to, counted from 0. Default: the middle. */
  focusColumn: z.number().int().min(0).max(5).optional(),
  focusRow: z.number().int().min(0).max(5).optional(),
  /** Distance of the camera in meters, at the start and at the end. */
  fromDistance: z.number().min(0.12).max(3).default(0.75),
  toDistance: z.number().min(0.12).max(3).default(0.3),
}).superRefine((grid, ctx) => {
  if (grid.columns * grid.rows > MAX_SHOT_DEVICES) ctx.addIssue({ code: "custom", message: `A grid can have up to ${MAX_SHOT_DEVICES} phones`, path: ["columns"] });
  if ((grid.focusColumn ?? 0) >= grid.columns) ctx.addIssue({ code: "custom", message: "focusColumn must be less than columns", path: ["focusColumn"] });
  if ((grid.focusRow ?? 0) >= grid.rows) ctx.addIssue({ code: "custom", message: "focusRow must be less than rows", path: ["focusRow"] });
});
export type DeviceGridConfig = z.infer<typeof deviceGridSchema>;

export const shotSchema = strictV2({
    id: z.string().min(1),
    kind: shotKindSchema.default("device"),
    durationSec: z.number().positive().max(60),
    framing: framingPresetSchema.default("center"),
    viewport: viewportPlacementSchema.optional(),
    deviceBlurPx: z.number().min(0).max(40).default(0),
    deviceBlurStartSec: z.number().min(0).default(0),
    blurKeyframes: z.array(blurKeyframeSchema).min(1).max(32).optional(),
    opacityKeyframes: z.array(opacityKeyframeSchema).min(1).max(32).optional(),
    /** For foldable phones, here or on a device of the shot. */
    foldKeyframes: z.array(foldKeyframeSchema).min(1).max(32).optional(),
    /** The recording on the outer display of a foldable phone. Default: the same as `screenSegment`. */
    coverScreenSegment: screenSegmentSchema.optional(),
    motion: shotMotionV2Schema.prefault({
      preset: "rise_in",
      easing: "ease_in_out_cubic",
      floatAmplitude: 0.003,
      cameraDistance: 0.42,
      cameraFovDeg: 34,
    }),
    lighting: lightingV2Schema.optional(),
    shadow: shadowV2Schema.optional(),
    background: backgroundV2Schema.optional(),
    backgroundOrbs: z.array(ambientOrbSchema).max(6).optional(),
    glassReflectionIntensity: z.number().min(0).max(1).optional(),
    screenSegment: screenSegmentSchema.optional(),
    focusRect: focusRectSchema.optional(),
    devices: z.array(deviceLayerSchema).min(1).max(MAX_SHOT_DEVICES).optional(),
    grid: deviceGridSchema.optional(),
    uiCards: z.array(uiCardSchema).max(8).optional(),
    touches: z.array(touchSchema).max(16).optional(),
    motionBlur: motionBlurSchema.optional(),
    depthOfField: depthOfFieldSchema.optional(),
    action: actionSchema.optional(),
    transitionIn: shotTransitionSchema.optional(),
  })
  .superRefine((shot, ctx) => {
    if (shot.kind === "graphic" && shot.devices && shot.devices.length > 0) {
      ctx.addIssue({ code: "custom", message: `Graphic shot "${shot.id}" cannot declare devices[]`, path: ["devices"] });
    }
    if (shot.grid) {
      const clash = shot.kind === "graphic" ? "kind graphic" : (["devices", "action", "screenSegment", "viewport", "focusRect", "foldKeyframes"] as const).find((key) => shot[key] !== undefined);
      if (clash) ctx.addIssue({ code: "custom", message: `Shot "${shot.id}" has a grid, which cannot be combined with ${clash}`, path: ["grid"] });
    }
    if (shot.kind === "graphic") {
      for (const key of ["uiCards", "motionBlur", "depthOfField"] as const) {
        if (shot[key]) ctx.addIssue({ code: "custom", message: `${key} needs a phone, which graphic shot "${shot.id}" does not have`, path: [key] });
      }
    }
    const ids = shot.grid ? gridDeviceIds(shot.grid) : (shot.devices?.map((dev) => dev.id) ?? ["primary"]);
    for (const key of ["uiCards", "touches"] as const) {
      shot[key]?.forEach((item, index) => {
        if (item.deviceId !== undefined && (shot.kind === "graphic" || !ids.includes(item.deviceId))) {
          ctx.addIssue({ code: "custom", message: `Shot "${shot.id}" has no device "${item.deviceId}"${shot.kind === "graphic" ? "" : `; it has ${ids.join(", ")}`}`, path: [key, index, "deviceId"] });
        }
        if (item.deviceId === undefined && shot.kind !== "graphic" && ids.length > 1) {
          ctx.addIssue({ code: "custom", message: `Say which phone it belongs to: ${ids.join(", ")}`, path: [key, index, "deviceId"] });
        }
        const time = "timeSec" in item ? item.timeSec : item.startSec;
        if (time >= shot.durationSec) ctx.addIssue({ code: "custom", message: `It starts at ${time}s, after the end of shot "${shot.id}" (${shot.durationSec}s)`, path: [key, index] });
      });
    }
    if (shot.devices) {
      const seen = new Set<string>();
      for (const dev of shot.devices) {
        if (seen.has(dev.id)) {
          ctx.addIssue({ code: "custom", message: `Duplicate device id "${dev.id}" in shot "${shot.id}"`, path: ["devices"] });
        }
        seen.add(dev.id);
      }
    }
  });

export type ShotConfig = z.infer<typeof shotSchema>;

/**
 * What a video is for, which decides what it has to show. `feature_demo`: what the app does, so its result.
 * `tutorial`: how to do it, so the action and its result. `brand`, `device` and `mood` promise nothing about the app.
 */
export const purposeSchema = z.enum(["feature_demo", "tutorial", "brand", "device", "mood"]);
export type VideoPurpose = z.infer<typeof purposeSchema>;

/** A viewer needs this long to take in a result. A scene can ask for more, not for less. */
export const MIN_RESULT_SEC = 1;

/** Something in a recording that the video must show. */
export const momentSchema = strictV2({
  id: z.string().min(1),
  /** `action`: something is done from start to end. `result`: what it led to, visible from its start on. */
  kind: z.enum(["action", "result"]),
  /** Seconds of the recording. A result without an end lasts until the recording ends. */
  startSec: z.number().finite().min(0),
  endSec: z.number().finite().positive().optional(),
  /** [x, y, width, height] in pixels of the recording. Without it only the time is checked. */
  rect: z.tuple([z.number().min(0), z.number().min(0), z.number().positive(), z.number().positive()]).optional(),
  /** What a viewer should see, in words, for whoever looks at the pictures. */
  expect: z.string().max(200).optional(),
  /** Something open about this moment, written by `swap-recording`. A final video is refused while it is there. */
  check: z.string().max(300).optional(),
  /** How long a result must stay on screen (default and least: 1). */
  minVisibleSec: z.number().max(30).min(MIN_RESULT_SEC, {
    message: `A viewer needs at least ${MIN_RESULT_SEC} s to take in a result; leave minVisibleSec out. If the result stays in the picture, leave out its endSec too; the held last frame counts. If it passes sooner, end the screenSegment of a shot while it shows, which holds the picture`,
  }).optional(),
})
  .refine((moment) => moment.kind === "result" || moment.endSec !== undefined, { path: ["endSec"], message: "An action needs endSec" })
  .refine((moment) => moment.endSec === undefined || moment.endSec > moment.startSec, { path: ["endSec"], message: "endSec must be greater than startSec" })
  .refine((moment) => moment.kind === "result" || moment.minVisibleSec === undefined, { path: ["minVisibleSec"], message: "minVisibleSec is for results; an action is on screen while it lasts" });
export type MomentConfig = z.infer<typeof momentSchema>;

/** A recording the scene was made for. All times and places taken from it are only right for this file. */
export const recordingSchema = strictV2({
  path: z.string().min(1),
  /** SHA-256 of the file the times were read from. Left out until someone has confirmed them. */
  sha256: z.string().regex(/^[0-9a-f]{64}$/i, "sha256 has 64 hexadecimal digits").optional(),
  moments: z.array(momentSchema).max(32).default([]),
});
export type RecordingConfig = z.infer<typeof recordingSchema>;

export const sceneConfigV2Schema = strictV2({
    schemaVersion: z.literal("2.0"),
    /** Without it, a scene that lists `recordings` counts as a feature demo. */
    purpose: purposeSchema.optional(),
    deviceId: z.string().min(1).default(DEFAULT_DEVICE_ID),
    /** Device-specific physically based finish. */
    materialMode: z.literal("realistic").default("realistic"),
    resolution: strictV2({
        width: z.number().int().min(64).max(3840),
        height: z.number().int().min(64).max(3840),
      })
      .prefault({ width: 1080, height: 1920 }),
    fps: z.number().int().min(1).max(60).default(30),
    lighting: lightingV2Schema.prefault({ preset: "studio_m" }),
    shadow: shadowV2Schema.prefault({ mode: "floating", opacity: 0.52 }),
    glassReflectionIntensity: z.number().min(0).max(1).optional(),
    background: backgroundV2Schema.prefault({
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
    recordings: z.array(recordingSchema).max(8).optional(),
  })
  .refine(
    (s) => s.shots.reduce((acc, shot) => acc + shot.durationSec, 0) <= 60.001,
    { message: "Total duration across all shots cannot exceed 60 seconds" },
  )
  .superRefine((scene, ctx) => {
    const momentIds = (scene.recordings ?? []).flatMap((recording) => recording.moments.map((moment) => moment.id));
    const repeated = momentIds.find((id, i) => momentIds.indexOf(id) !== i);
    if (repeated !== undefined) ctx.addIssue({ code: "custom", path: ["recordings"], message: `Duplicate moment id "${repeated}"` });
    scene.shots.forEach((shot, index) => {
      if (!shot.action) return;
      try {
        assertActionAllowed(shot, scene.screenClip !== undefined);
      } catch (error) {
        ctx.addIssue({ code: "custom", path: ["shots", index], message: (error as Error).message });
      }
    });
  });

export type SceneConfigV2 = z.infer<typeof sceneConfigV2Schema>;
export type SceneConfigV2Input = z.input<typeof sceneConfigV2Schema>;

export const anySceneConfigSchema = z.union([sceneConfigSchema, sceneConfigV2Schema]);

export type AnySceneConfig = SceneConfig | SceneConfigV2;
export type AnySceneConfigInput = SceneConfigInput | SceneConfigV2Input;

export interface ResolvedLightingConfig {
  effects?: LightingConfigV2["effects"];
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
}

export interface ResolvedOverlay {
  id: string;
  kind: OverlayKind;
  slot: OverlaySlotId;
  shotId?: string;
  startSec: number;
  endSec: number;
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
  colorRgb: [number, number, number];
  accentRgb: [number, number, number];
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
  glow?: OverlayGlowConfig;
  keyframes?: OverlayKeyframe2D[];
  elevationShadow: boolean;
  allowScreenOverlap: boolean;
  counter?: CounterConfig;
  callout?: CalloutConfig;
  donut?: DonutChartConfig;
  backdrop?: {
    colorRgb: [number, number, number];
    opacity: number;
    radiusPx: number;
    paddingPx: number;
  };
  enterAnimation: OverlayAnimationId;
  exitAnimation: OverlayAnimationId;
  enterDurationSec: number;
  exitDurationSec: number;
}

export interface ResolvedDeviceLayer {
  /** Set by a computed close-up: its target in pixels of the frame, and when the shot holds it (seconds of the shot). */
  actionTarget?: { x: number; y: number; width: number; height: number; fromSec: number; toSec: number };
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
  screenSegment?: ResolvedScreenSegment;
  focusRect?: [number, number, number, number];
  blurKeyframes: ScalarKeyframe[];
  opacityKeyframes: ScalarKeyframe[];
  foldKeyframes?: ScalarKeyframe[];
  coverScreenSegment?: ResolvedScreenSegment;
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
  motionPreset: ShotMotionPresetId;
  motion: ResolvedDeviceLayer["motion"];
  lighting: ResolvedLightingConfig;
  shadow: SceneConfig["shadow"];
  background: BackgroundConfigV2;
  backgroundOrbs: AmbientOrbConfig[];
  glassReflectionIntensity?: number;
  screenSegment?: ScreenSegmentConfig;
  focusRect?: [number, number, number, number];
  devices: ResolvedDeviceLayer[];
  uiCards?: UiCardConfig[];
  touches?: TouchConfig[];
  motionBlur?: MotionBlurConfig;
  depthOfField?: DepthOfFieldConfig;
  action?: ActionConfig;
  transitionIn: ResolvedTransition;
  outputStartFrame: number;
}

export interface NormalizedTimeline {
  schemaVersion: "1.0" | "2.0";
  purpose?: VideoPurpose;
  deviceId: string;
  materialMode: "realistic";
  resolution: { width: number; height: number };
  fps: number;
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
  recordings: RecordingConfig[];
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
      /** Centre of the visible screen surface from the model origin. */
      centreMeters: vec3Schema.optional(),
      aspectRatio: z.number().positive(),
      recommendedResolutionPx: z.tuple([z.number().int().positive(), z.number().int().positive()]),
      cutoutNode: z.string().optional(),
    }),
  ),
  /** The hinge of a foldable phone, as `FoldRig` in `core/src/fold.rs`. Its second screen is the outer display. */
  fold: z
    .object({
      screenNode: z.string().min(1),
      panelNodes: z.array(z.string().min(1)).length(2),
      hingeNode: z.string().min(1).optional(),
      coverNode: z.string().min(1),
      coverMaterial: z.string().min(1),
      pivotZ: z.number(),
      bendHalfWidth: z.number().positive(),
      hingeRise: z.number(),
      spine: z.object({ radius: z.number().positive(), halfLength: z.number().positive(), material: z.string().min(1) }).optional(),
    })
    .optional(),
});

export type DeviceMeta = z.infer<typeof deviceMetaSchema>;

/** A scene that does not fit the schema. The message names each field in plain words. */
export class SceneValidationError extends Error {
  constructor(readonly issues: readonly z.core.$ZodIssue[]) {
    super(`Invalid scene:\n${issues.map((issue) => `  ${formatPath(issue.path)}: ${issue.message}`).join("\n")}`);
    this.name = "SceneValidationError";
  }
}

function formatPath(segments: readonly PropertyKey[]): string {
  const path = segments.reduce<string>(
    (text, segment) =>
      typeof segment === "number" ? `${text}[${segment}]` : text ? `${text}.${String(segment)}` : String(segment),
    "",
  );
  return path || "scene";
}

export function validateScene(input: unknown): SceneConfig {
  return parseScene(sceneConfigSchema, input);
}

function parseScene<T extends z.ZodTypeAny>(schema: T, input: unknown): z.output<T> {
  const result = schema.safeParse(input);
  if (result.success) return result.data;
  const issues = result.error.issues.map((issue) => {
    let value: unknown = input;
    for (const segment of issue.path) value = (value as Record<PropertyKey, unknown> | undefined)?.[segment];
    if (value === undefined && issue.code !== "custom") return { ...issue, message: "Required" };
    // Range errors do not say what was given; add it.
    const ranged = issue.code === "too_small" || issue.code === "too_big";
    return ranged && typeof value !== "object"
      ? { ...issue, message: `${issue.message} (got ${JSON.stringify(value)})` }
      : issue;
  });
  throw new SceneValidationError(issues);
}

export function validateSceneAny(input: unknown): AnySceneConfig {
  if (
    typeof input === "object" &&
    input !== null &&
    "schemaVersion" in input &&
    (input as { schemaVersion?: unknown }).schemaVersion === "2.0"
  ) {
    return parseScene(sceneConfigV2Schema, input);
  }
  return validateScene(input);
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
  const presetId: LightingPresetId = shotOverride?.preset ?? sceneDefault.preset ?? "studio_m";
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
    // The material controls follow the device even if a shot switches light rigs.
    effects: {
      finish: true, lens: true, glass: true, softShadow: true,
      ...sceneDefault.effects, ...shotOverride?.effects,
    },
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
): { startSec: number; endSec: number } {
  let defaultStart = 0;
  let defaultEnd = outputDurationSec;
  if (item.shotId !== undefined) {
    const anchoredShot = shotsById.get(item.shotId);
    if (!anchoredShot) {
      throw new Error(`Overlay "${item.id}" references unknown shotId "${item.shotId}"`);
    }
    const nextShot = shots[anchoredShot.shotIndex + 1];
    defaultStart = anchoredShot.outputStartFrame / fps;
    const rawEnd = (anchoredShot.outputStartFrame + anchoredShot.frameCount) / fps;
    const cappedEnd = nextShot && nextShot.transitionIn.overlapFrames > 0
      ? Math.max(defaultStart + 1 / fps, nextShot.outputStartFrame / fps)
      : rawEnd;
    defaultEnd = Math.min(outputDurationSec, cappedEnd);
  }
  const startSec = item.startSec ?? defaultStart;
  const endSec = item.endSec ?? defaultEnd;
  if (endSec <= startSec) {
    throw new Error(`Overlay "${item.id}" resolved endSec (${endSec}) must exceed startSec (${startSec})`);
  }
  return { startSec, endSec };
}

/** Vietnamese letters with marks above or below, which need more room between lines of capitals. */
export function hasVietnameseMarks(text: string): boolean {
  return /[À-ỹĐđ]/.test(text.normalize("NFC"));
}

/** Capitals with two marks on top of each other, like Ế and Ố. A dot below or the horn of Ơ and Ư takes no room above. */
export function hasStackedMarks(text: string): boolean {
  return /[\u0302\u0306][\u0300\u0301\u0303\u0309]/.test(text.normalize("NFD").replaceAll("\u0323", ""));
}

export function isAllCapsText(text: string): boolean {
  return text.length >= 4 && text === text.toUpperCase() && text !== text.toLowerCase();
}

function defaultLineHeight(item: OverlayConfig, roleLineHeight: number): number {
  const plain = (item.text ?? "").replaceAll("*", "").trim();
  if (!item.uppercase && !isAllCapsText(plain)) return roleLineHeight;
  // Be Vietnam Pro capitals with stacked marks reach 1.25 above the line before.
  if (hasStackedMarks(plain)) return Math.max(roleLineHeight, 1.28);
  if (hasVietnameseMarks(plain)) return Math.max(roleLineHeight, 1.22);
  return item.uppercase ? Math.max(roleLineHeight, 1.16) : roleLineHeight;
}

function resolveOverlayStyleDefaults(
  item: OverlayConfig,
  presetId: TypographyPresetId,
  isVertical: boolean,
): Pick<ResolvedOverlay, "fontFamily" | "fontSizePx" | "fontWeight" | "lineHeight" | "letterSpacingEm" | "buttonShape" | "colorRgb" | "accentRgb" | "align"> {
  const preset = getTypographyPreset(presetId);
  const roleDef = preset.roles[item.kind];
  const defaultFont = item.kind === "headline" || item.kind === "counter" ? preset.displayFontFamily : preset.bodyFontFamily;
  const defaultColor: [number, number, number] =
    item.kind === "cta_pill" ? preset.ctaTextRgb : item.kind === "callout" ? [15, 23, 42] : [248, 250, 252];
  const defaultAccent: [number, number, number] = item.kind === "cta_pill" ? preset.ctaFillRgb : [34, 197, 94];
  return {
    fontFamily: item.fontFamily ?? defaultFont,
    fontSizePx: item.fontSizePx ?? roleDef.fontSizePx,
    fontWeight: item.fontWeight ?? roleDef.fontWeight,
    lineHeight: item.lineHeight ?? defaultLineHeight(item, roleDef.lineHeight),
    letterSpacingEm: item.letterSpacingEm ?? roleDef.letterSpacingEm,
    buttonShape: item.buttonShape ?? preset.ctaShape,
    colorRgb: item.colorRgb ? [item.colorRgb[0], item.colorRgb[1], item.colorRgb[2]] : defaultColor,
    accentRgb: item.accentRgb ? [item.accentRgb[0], item.accentRgb[1], item.accentRgb[2]] : defaultAccent,
    align: item.align ?? defaultAlignForSlot(item.slot, preset.defaultAlign, isVertical),
  };
}

function cloneOverlayDonut(donut: OverlayConfig["donut"]): ResolvedOverlay["donut"] {
  if (!donut) return undefined;
  return {
    ...donut,
    centerFillRgb: [...donut.centerFillRgb] as [number, number, number],
    slices: donut.slices.map((s) => ({ value: s.value, colorRgb: [...s.colorRgb] as [number, number, number] })),
    ...(donut.centerCounter ? { centerCounter: { ...donut.centerCounter } } : {}),
  };
}

function toResolvedOverlay(
  item: OverlayConfig,
  window: { startSec: number; endSec: number },
  videoEndSec: number,
  presetId: TypographyPresetId,
  isVertical: boolean,
): ResolvedOverlay {
  const style = resolveOverlayStyleDefaults(item, presetId, isVertical);
  const normalizedText = item.text !== undefined && item.text.trim() !== "" ? item.text : undefined;
  const donut = cloneOverlayDonut(item.donut);
  return {
    id: item.id, kind: item.kind, slot: item.slot,
    ...(item.shotId !== undefined ? { shotId: item.shotId } : {}),
    startSec: window.startSec, endSec: window.endSec,
    ...(normalizedText !== undefined ? { text: normalizedText } : {}),
    ...(item.imagePath !== undefined ? { imagePath: item.imagePath } : {}),
    ...(item.fontPath !== undefined ? { fontPath: item.fontPath } : {}),
    ...style, uppercase: item.uppercase, textShadow: item.textShadow,
    ...(item.maxWidthRatio !== undefined ? { maxWidthRatio: item.maxWidthRatio } : {}),
    ...(item.maxHeightPx !== undefined ? { maxHeightPx: item.maxHeightPx } : {}),
    ...(item.paddingXPx !== undefined ? { paddingXPx: item.paddingXPx } : {}),
    ...(item.paddingYPx !== undefined ? { paddingYPx: item.paddingYPx } : {}),
    opacity: item.opacity, offsetXPx: item.offsetXPx, offsetYPx: item.offsetYPx,
    rotationDeg: item.rotationDeg, zIndex: item.zIndex,
    ...(item.anchor ? { anchor: { ...item.anchor } } : {}),
    ...(item.glow ? { glow: { ...item.glow, colorRgb: [...item.glow.colorRgb] as [number, number, number] } } : {}),
    ...(item.keyframes ? { keyframes: item.keyframes.map((kf) => ({ ...kf })) } : {}),
    elevationShadow: item.elevationShadow, allowScreenOverlap: item.allowScreenOverlap,
    ...(item.counter ? { counter: { ...item.counter } } : {}),
    ...(item.callout ? { callout: { ...item.callout, cardFillRgb: [...item.callout.cardFillRgb] as [number, number, number] } } : {}),
    ...(donut ? { donut } : {}),
    ...(item.backdrop ? { backdrop: { ...item.backdrop, colorRgb: [...item.backdrop.colorRgb] as [number, number, number] } } : {}),
    enterAnimation: item.enterAnimation, exitAnimation: item.exitAnimation ?? (window.endSec >= videoEndSec - 1e-3 ? "none" : "fade_up"),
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
  return overlays.map((item) => toResolvedOverlay(item, resolveOverlayWindow(item, shots, shotsById, fps, outputDurationSec), outputDurationSec, presetId, isVertical));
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
  const clip = parsed.screenClip;
  const screenSeg: ResolvedScreenSegment | undefined = clip
    ? {
        path: clip.path,
        startSec: clip.sourceStartSec,
        ...(clip.sourceEndSec !== undefined ? { endSec: clip.sourceEndSec } : {}),
        playAtSec: clip.playAtSec,
        endBehavior: clip.endBehavior,
        playbackRate: 1.0,
        holdEndFrame: true,
        keepAudio: clip.keepAudio,
        fit: clip.fit,
        padRgb: clip.padRgb,
      }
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
  };
  return {
    id: "shot-1", kind: "device", shotIndex: 0, startFrame: 0, frameCount: totalFrames, durationSec: parsed.durationSec,
    framing: "center", deviceBlurPx: 0, deviceBlurStartSec: 0, blurKeyframes: [], opacityKeyframes: [],
    motionPreset: parsed.motion.archetype, motion: resolvedMotion, lighting: resolvedLighting,
    shadow: parsed.shadow, background: parsed.background, backgroundOrbs: [],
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
    totalFrames,
    totalDurationSec: parsed.durationSec,
    outputTotalFrames: totalFrames,
    outputDurationSec: totalFrames / parsed.fps,
    recordings: [],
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
  return { type: raw.type, durationSec: overlapFrames / fps, overlapFrames };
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

function resolveFold(
  foldKeyframes: ScalarKeyframe[] | undefined,
  coverScreenSegment: ScreenSegmentConfig | undefined,
): Pick<ResolvedDeviceLayer, "foldKeyframes" | "coverScreenSegment"> {
  return {
    ...(foldKeyframes ? { foldKeyframes: [...foldKeyframes].sort((a, b) => a.timeSec - b.timeSec) } : {}),
    ...(coverScreenSegment ? { coverScreenSegment } : {}),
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
): ResolvedDeviceLayer {
  const devGlass = dev.glassReflectionIntensity ?? shotGlassRef;
  const devScreen = dev.screenSegment ?? shot.screenSegment ?? parsed.screenClip;
  const devBlur = dev.blurKeyframes || dev.blurPx > 0
    ? buildBlurKeyframesFromLegacy(dev.blurKeyframes, dev.blurPx, dev.blurStartSec)
    : shotBlurKeyframes.map((k) => ({ ...k }));
  const devOpacity = dev.opacityKeyframes
    ? dev.opacityKeyframes.map((k) => ({ ...k })).sort((a, b) => a.timeSec - b.timeSec)
    : shotOpacityKeyframes.map((k) => ({ ...k }));
  // Several phones placed like the shot would stand inside each other.
  const placement = shot.devices?.length === 1 ? shot : undefined;
  // A phone with its own framing is not moved by the viewport of the shot, which would win over it.
  const viewport = dev.viewport ?? (dev.framing ? undefined : placement?.viewport);
  const focusRect = dev.focusRect ?? placement?.focusRect;
  const motion = dev.motion ?? shot.motion;
  return {
    id: dev.id, deviceId: dev.deviceId ?? parsed.deviceId, zIndex: dev.zIndex, framing: dev.framing ?? placement?.framing ?? "center",
    ...(viewport ? { viewport: { ...viewport } } : {}),
    motionPreset: motion.preset, motion: resolveShotMotionV2(motion),
    lighting: dev.lighting ? resolveLightingV2(shotLighting, dev.lighting) : shotLighting,
    shadow: dev.shadow ?? shot.shadow ?? parsed.shadow,
    ...(devGlass !== undefined ? { glassReflectionIntensity: devGlass } : {}),
    ...(devScreen ? { screenSegment: devScreen } : {}),
    ...(focusRect ? { focusRect } : {}),
    blurKeyframes: devBlur, opacityKeyframes: devOpacity,
    ...resolveFold(dev.foldKeyframes ?? shot.foldKeyframes, dev.coverScreenSegment ?? shot.coverScreenSegment),
  };
}

/** Width and height of a phone in meters, near enough to lay out a wall. */
const GRID_PHONE = { width: 0.0792, height: 0.1634 };

/** The phones of a grid, standing in one space that one camera flies through. */
function gridDevices(grid: DeviceGridConfig, shot: ShotConfig, parsed: SceneConfigV2): DeviceLayerConfig[] {
  const turn: [number, number, number] = [grid.pitchDeg, grid.yawDeg, grid.rollDeg];
  const stepX = GRID_PHONE.width * (1 + grid.gap);
  const stepY = GRID_PHONE.height + GRID_PHONE.width * grid.gap;
  const place = (column: number, row: number): [number, number, number] =>
    rotateLikePhone([(column - (grid.columns - 1) / 2) * stepX, ((grid.rows - 1) / 2 - row) * stepY + (column % 2 === 1 ? grid.stagger * stepY : 0), 0], turn);
  const focus = place(grid.focusColumn ?? Math.floor((grid.columns - 1) / 2), grid.focusRow ?? Math.floor((grid.rows - 1) / 2));
  const key = (timeSec: number, at: [number, number, number], target: [number, number, number], distance: number) => ({
    timeSec, easing: "ease_in_out_cubic" as const, devicePosition: at, deviceRotationDeg: turn,
    cameraPosition: [target[0], target[1], target[2] + distance] as [number, number, number], cameraTarget: target, cameraFovDeg: shot.motion.cameraFovDeg,
  });
  return gridDeviceIds(grid).map((id, index) => {
    const at = place(index % grid.columns, Math.floor(index / grid.columns));
    return deviceLayerSchema.parse({
      id,
      screenSegment: grid.clips[index % grid.clips.length],
      motion: {
        preset: "keyframes", floatAmplitude: 0, cameraFovDeg: shot.motion.cameraFovDeg,
        keyframes: [key(0, at, [0, 0, 0], grid.fromDistance), key(shot.durationSec, at, focus, grid.toDistance)],
      },
      // Shadows would fall on the phones beside them.
      shadow: shot.shadow ?? { ...parsed.shadow, mode: "none" },
    });
  });
}

function resolveDeviceLayersForShot(
  parsed: SceneConfigV2,
  shot: ShotConfig,
  shotLighting: ResolvedLightingConfig,
  shotGlassRef: number | undefined,
  shotBlurKeyframes: ScalarKeyframe[],
  shotOpacityKeyframes: ScalarKeyframe[],
): ResolvedDeviceLayer[] {
  if (shot.kind === "graphic") return [];
  if (shot.grid) {
    return gridDevices(shot.grid, shot, parsed).map((dev) => resolveSingleDeviceLayer(parsed, shot, dev, shotLighting, shotGlassRef, shotBlurKeyframes, shotOpacityKeyframes));
  }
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
      ...resolveFold(shot.foldKeyframes, shot.coverScreenSegment),
    }];
  }
  return shot.devices
    .map((dev, order) => ({ order, layer: resolveSingleDeviceLayer(parsed, shot, dev, shotLighting, shotGlassRef, shotBlurKeyframes, shotOpacityKeyframes) }))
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
  const devices = resolveDeviceLayersForShot(parsed, shot, shotLighting, glassRef, blurKeyframes, opacityKeyframes);
  const primary = devices[0];
  const rawOrbs = shot.backgroundOrbs ?? parsed.backgroundOrbs ?? [];
  const backgroundOrbs = rawOrbs.map((o) => ({ ...o, colorRgb: [...o.colorRgb] as [number, number, number] }));
  const screenSeg = shot.kind === "graphic" ? undefined : (primary?.screenSegment ?? shot.screenSegment ?? parsed.screenClip);
  return {
    id: shot.id, kind: shot.kind, shotIndex, startFrame, frameCount, durationSec: frameCount / parsed.fps,
    framing: primary?.framing ?? shot.framing,
    ...(primary?.viewport ? { viewport: { ...primary.viewport } } : shot.viewport ? { viewport: { ...shot.viewport } } : {}),
    deviceBlurPx: shot.deviceBlurPx, deviceBlurStartSec: shot.deviceBlurStartSec, blurKeyframes, opacityKeyframes,
    motionPreset: primary?.motionPreset ?? shot.motion.preset,
    motion: primary?.motion ?? resolveShotMotionV2(shot.motion),
    lighting: primary?.lighting ?? shotLighting, shadow: primary?.shadow ?? shot.shadow ?? parsed.shadow,
    background: shot.background ?? parsed.background, backgroundOrbs,
    ...(glassRef !== undefined ? { glassReflectionIntensity: glassRef } : {}),
    ...(screenSeg ? { screenSegment: screenSeg } : {}),
    ...(primary?.focusRect ? { focusRect: primary.focusRect } : shot.focusRect ? { focusRect: shot.focusRect } : {}),
    ...(shot.uiCards?.length ? { uiCards: shot.uiCards } : {}),
    ...(shot.touches?.length ? { touches: shot.touches } : {}),
    ...(shot.motionBlur ? { motionBlur: shot.motionBlur } : {}),
    ...(shot.depthOfField ? { depthOfField: shot.depthOfField } : {}),
    ...(shot.action ? { action: shot.action } : {}),
    devices, transitionIn, outputStartFrame,
  };
}

function normalizeV2Scene(parsed: SceneConfigV2): NormalizedTimeline {
  const rawFrameCounts = parsed.shots.map((shot) => Math.max(1, Math.round(shot.durationSec * parsed.fps)));
  const beatResult = parsed.beatSync
    ? applyBeatSyncToShotFrames(rawFrameCounts, parsed.fps, parsed.beatSync)
    : { frameCounts: rawFrameCounts, snappedBoundariesSec: [] };
  let step2Cursor = 0;
  let outputCursor = 0;
  let prevFrameCount = 0;
  const resolvedShots: ResolvedShot[] = parsed.shots.map((shot, idx) => {
    const frameCount = beatResult.frameCounts[idx]!;
    const transitionIn = resolveShotTransition(shot.transitionIn, idx, prevFrameCount, frameCount, parsed.fps);
    const outputStartFrame = idx === 0 ? 0 : outputCursor - transitionIn.overlapFrames;
    const resolved = resolveShotV2(parsed, shot, idx, step2Cursor, frameCount, transitionIn, outputStartFrame);
    step2Cursor += frameCount;
    outputCursor = outputStartFrame + frameCount;
    prevFrameCount = frameCount;
    return resolved;
  });
  const outputDurationSec = outputCursor / parsed.fps;
  const isVertical = parsed.resolution.height > parsed.resolution.width * 1.2;
  const overlays = resolveOverlaysV2(parsed.overlays, resolvedShots, parsed.fps, outputDurationSec, parsed.typographyPreset, isVertical);
  const backgroundOrbs = (parsed.backgroundOrbs ?? []).map((o) => ({ ...o, colorRgb: [...o.colorRgb] as [number, number, number] }));
  return {
    schemaVersion: "2.0", ...(parsed.purpose ? { purpose: parsed.purpose } : {}), deviceId: parsed.deviceId, materialMode: parsed.materialMode, resolution: parsed.resolution, fps: parsed.fps,
    totalFrames: step2Cursor, totalDurationSec: step2Cursor / parsed.fps, outputTotalFrames: outputCursor, outputDurationSec,
    beatSnappedBoundariesSec: beatResult.snappedBoundariesSec, safeZone: parsed.safeZone, typographyPreset: parsed.typographyPreset,
    backgroundOrbs, edgeScrims: parsed.edgeScrims ?? [], overlays, ...(parsed.audio ? { audio: parsed.audio } : {}), shots: resolvedShots,
    recordings: parsed.recordings ?? [],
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
