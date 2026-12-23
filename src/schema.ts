import { z } from "zod";

export const rgbTupleSchema = z.tuple([
  z.number().int().min(0).max(255),
  z.number().int().min(0).max(255),
  z.number().int().min(0).max(255),
]);

export const vec3Schema = z.tuple([
  z.number().finite(),
  z.number().finite(),
  z.number().finite(),
]);

export const aspectPresetSchema = z.enum(["9:16", "1:1", "4:5", "16:9"]);

export const backgroundSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("transparent") }),
  z.object({ type: z.literal("solid"), rgb: rgbTupleSchema }),
  z.object({
    type: z.literal("linear_gradient"),
    topRgb: rgbTupleSchema,
    bottomRgb: rgbTupleSchema,
  }),
]);

export const motionArchetypeSchema = z.enum([
  "hero_reveal",
  "gentle_float",
  "turntable_360",
  "closeup_hold",
  "keyframes",
]);

export const easingSchema = z.enum([
  "linear",
  "ease_in_out_cubic",
  "ease_out_cubic",
  "ease_out_quint",
  "ease_in_out_sine",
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
  glassReflectionIntensity: z.number().min(0).max(1).optional(),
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

export const deviceMetaSchema = z.object({
  deviceId: z.string().min(1),
  displayName: z.string().min(1),
  version: z.string().min(1),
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
