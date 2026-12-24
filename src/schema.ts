import { z } from "zod";
import { describeUnknownName } from "./suggest.js";

/** Every place in a scene where `key` is valid, for keys written at the wrong level. */
function placesOfKey(key: string): string[] {
  const places: string[] = [];
  const walk = (schema: z.ZodTypeAny, prefix: string): void => {
    if (schema instanceof z.ZodObject) {
      for (const [name, child] of Object.entries(schema.shape as z.ZodRawShape)) {
        if (name === key && prefix) places.push(prefix + name);
        walk(child, `${prefix}${name}.`);
      }
    } else if (schema instanceof z.ZodOptional) walk(schema.unwrap() as z.ZodTypeAny, prefix);
    else if (schema instanceof z.ZodDefault) walk(schema.removeDefault() as z.ZodTypeAny, prefix);
    else if (schema instanceof z.ZodEffects) walk(schema.innerType() as z.ZodTypeAny, prefix);
    else if (schema instanceof z.ZodArray) walk(schema.element as z.ZodTypeAny, `${prefix.slice(0, -1)}[].`);
  };
  walk(sceneConfigSchema, "");
  return places;
}

/** `z.object` that rejects unknown keys and suggests the closest valid one. */
function strictObject<T extends z.ZodRawShape>(shape: T) {
  const keys = Object.keys(shape);
  return z
    .object(shape, {
      errorMap: (issue, context) => ({
        message:
          issue.code === z.ZodIssueCode.unrecognized_keys
            ? issue.keys.map((key) => describeUnknownName("key", key, keys, placesOfKey(key))).join(" ")
            : context.defaultError,
      }),
    })
    .strict();
}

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
  strictObject({ type: z.literal("transparent") }),
  strictObject({ type: z.literal("solid"), rgb: rgbTupleSchema }),
  strictObject({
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

export const DEFAULT_DEVICE_ID = "iphone-15-pro-max";

export const sceneConfigSchema = strictObject({
  schemaVersion: z.literal("1.0").default("1.0"),
  deviceId: z.string().min(1).default(DEFAULT_DEVICE_ID),
  /** Use the bundled materials of each model. */
  materialMode: z.literal("realistic").default("realistic"),
  resolution: strictObject({
    width: z.number().int().min(64).max(3840),
    height: z.number().int().min(64).max(3840),
  }).default({ width: 1080, height: 1920 }),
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
    keyframes: z.array(motionKeyframeSchema).optional(),
  }),
  lighting: strictObject({
    envPreset: z.string().min(1).default("studio"),
    envIntensity: z.number().min(0).max(5).default(1.0),
    envRotationDeg: z.number().finite().default(0),
    exposure: z.number().min(0.1).max(4).default(1.0),
    toneMapping: z.enum(["aces", "neutral", "linear"]).default("aces"),
    /** Finite-distance soft spotlight pool intensity (default: 0.32 for `studio`, 0.10 for `studio_bright`). */
    spotIntensity: z.number().min(0).max(5).optional(),
  }).default({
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
  }).default({
    mode: "floating",
    opacity: 0.52,
  }),
  glassReflectionIntensity: z.number().min(0).max(1).optional(),
  background: backgroundSchema.default({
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
          code: z.ZodIssueCode.custom,
          path: ["sourceEndSec"],
          message: `sourceEndSec (${clip.sourceEndSec}) must be greater than sourceStartSec (${clip.sourceStartSec}).`,
        });
      }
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

/** A `ZodError` whose message names each field in plain words. */
export class SceneValidationError extends z.ZodError {
  override get message(): string {
    const lines = this.issues.map((issue) => `  ${formatPath(issue.path)}: ${issue.message}`);
    return `Invalid scene:\n${lines.join("\n")}`;
  }
}

function formatPath(segments: Array<string | number>): string {
  const path = segments.reduce<string>(
    (text, segment) =>
      typeof segment === "number" ? `${text}[${segment}]` : text ? `${text}.${segment}` : segment,
    "",
  );
  return path || "scene";
}

export function validateScene(input: unknown): SceneConfig {
  const result = sceneConfigSchema.safeParse(input);
  if (result.success) return result.data;
  const issues = result.error.issues.map((issue) => {
    let value: unknown = input;
    for (const segment of issue.path) value = (value as Record<string | number, unknown> | undefined)?.[segment];
    // Range errors do not say what was given; add it.
    const ranged = issue.code === z.ZodIssueCode.too_small || issue.code === z.ZodIssueCode.too_big;
    return ranged && typeof value !== "object"
      ? { ...issue, message: `${issue.message} (got ${JSON.stringify(value)})` }
      : issue;
  });
  throw new SceneValidationError(issues);
}
