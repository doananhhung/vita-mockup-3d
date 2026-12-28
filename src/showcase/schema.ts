import { z } from "zod";
const id = z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/);
const unit = z.number().min(0).max(1),
  sec = z.number().min(0).max(30),
  hex = z.string().regex(/^[a-f0-9]{6}$/i);
const gradient = z.tuple([hex, hex]),
  byte = z.int().min(0).max(255);
const rect = z
  .tuple([unit, unit, unit, unit])
  .refine(
    ([x, y, w, h]) => w > 0 && h > 0 && x + w <= 1 && y + h <= 1,
    "Expected normalized [x,y,width,height] inside the screen",
  );
const pose = z.tuple([
  unit,
  z.number(),
  z.number(),
  z.number(),
  z.number().positive().optional(),
]);
const phone = z.strictObject({
  id,
  start: sec,
  slot: z.int().nonnegative().optional(),
  rate: z.number().positive().optional(),
  poses: z
    .array(pose)
    .min(2)
    .max(120)
    .refine(
      (a) =>
        a[0]![0] === 0 &&
        a.at(-1)![0] === 1 &&
        a.every(([t], i) => !i || t > a[i - 1]![0]),
      "Order poses from 0 to 1",
    ),
});
const copy = z
  .strictObject({
    at: z.enum(["top", "bottom", "middle"]),
    kind: z.enum(["label", "center", "pill"]).optional(),
    value: z
      .string()
      .trim()
      .min(1)
      .max(256)
      .regex(/^[^\r\n]+$/),
    size: z.number().positive().max(300),
    color: hex,
    fill: hex.optional(),
    // Negative delay starts the entrance before the cut.
    delay: z.number().min(-30).max(30).optional(),
  })
  .refine((c) => c.kind !== "pill" || !!c.fill, "A pill needs fill for text");
const decor = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("star"),
    u: unit,
    v: unit,
    r: z.number().positive(),
    color: hex,
    delay: sec.default(0),
  }),
  z.strictObject({ kind: z.literal("underline"), color: hex }),
  z.strictObject({
    kind: z.literal("dots"),
    colors: z
      .array(z.string().regex(/^#[a-f0-9]{6}$/i))
      .min(1)
      .max(32),
    selected: z.int(),
  }),
]);
const card = z
  .strictObject({
    device: id,
    region: rect,
    safe: rect.optional(),
    width: unit.refine((x) => x > 0),
    begin: sec,
    end: sec,
    track: z
      .array(z.strictObject({ time: sec, rect }))
      .min(1)
      .max(1800)
      .optional(),
    follow: z
      .strictObject({ time: sec, visible: z.tuple([unit, unit]) })
      .optional(),
  })
  .refine((c) => !(c.track && c.follow), "Choose follow or track");
const shot = z
  .strictObject({
    id,
    frames: z.int().positive(),
    colors: gradient.optional(),
    framing: z.enum(["fit", "close"]).optional(),
    phones: z.array(phone).max(4),
    copy: z.array(copy).max(24).default([]),
    decor: z.array(decor).max(24).optional(),
    card: card.optional(),
  })
  .refine(
    (s) => new Set(s.phones.map((p) => p.id)).size === s.phones.length,
    "Duplicate phone id",
  );
const dimension = z.int().min(64).max(3840).multipleOf(2);
export const showcaseSchema = z
  .strictObject({
    width: dimension,
    height: dimension,
    fps: z.int().min(1).max(60),
    workers: z.union([z.literal(1), z.literal(2)]).optional(),
    source: z.string().min(1),
    sourceEnd: sec.refine((t) => t > 0),
    deviceId: id.optional(),
    pad: z.tuple([byte, byte, byte]),
    background: gradient,
    shots: z.array(shot).min(1).max(30),
  })
  .superRefine(({ shots, fps }, ctx) => {
    if (shots.reduce((a, s) => a + s.frames, 0) > 30 * fps)
      ctx.addIssue({ code: "custom", message: "Output exceeds 30 seconds" });
    shots.forEach((s, i) => {
      if (s.copy.some((c) => (c.delay ?? 0) >= s.frames / fps))
        ctx.addIssue({
          code: "custom",
          path: ["shots", i, "copy"],
          message: "Copy starts outside shot",
        });
    });
  });
export type ShowcaseInput = z.input<typeof showcaseSchema>;
export const optionsSchema = z.strictObject({
  mode: z.enum(["check", "preview", "render"]).default("check"),
  baseDir: z.string().optional(),
  outputDir: z.string().min(1),
  cacheDir: z.string().min(1).optional(),
  cacheMiB: z.int().min(0).max(65536).default(256),
});
export type ShowcaseOptions = z.input<typeof optionsSchema>;
