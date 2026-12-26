import { z } from "zod";
import { safeZonePresetSchema, sceneConfigV2Schema, shotSchema } from "../scene/schema.js";
import { adBriefSchema } from "../director/direct.js";
import { parseApprovalParts } from "../director/approved.js";
import type { Command } from "./contract.js";

const obj = z.strictObject;
export const id = z.string().regex(/^[A-Za-z0-9_-]{1,80}$/);
const text = z.string().trim().min(1).max(8192);
const file = z.string().min(1).max(512);
const frame = z.int().nonnegative();
const count = z.int().positive();
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const target = { width: count.max(3840), height: count.max(3840), safeZone: safeZonePresetSchema.optional() };
const timing = z.union([obj({ exactFrames: count }), obj({ maxFrames: count })]);
export const rulesSchema = obj({
  output: z.discriminatedUnion("kind", [
    obj({
      ...target,
      kind: z.literal("mp4"),
      fps: z.literal(30),
      timing,
      audio: z.enum(["any", "silent", "required"]),
    }).refine((o) => !(o.width % 2 || o.height % 2), "MP4 needs even dimensions"),
    obj({ ...target, kind: z.literal("png"), frame, transparent: z.boolean() }),
  ]),
  deviceId: id.optional(),
  cta: obj({ overlayId: id, text: z.string().min(1) }).optional(),
  moments: z
    .array(obj({ momentId: id, shotId: id, labelId: id.optional(), minVisibleFrames: count }))
    .max(128)
    .optional(),
  windows: z
    .array(obj({ shotId: id, start: frame, endExclusive: count }).refine((w) => w.start < w.endExclusive))
    .max(32)
    .optional(),
}).superRefine((r, ctx) => {
  for (const keys of [r.windows?.map((w) => w.shotId), r.moments?.map((m) => m.shotId + "/" + m.momentId)])
    if (keys && new Set(keys).size !== keys.length) ctx.addIssue({ code: "custom", message: "Duplicate rule" });
});
const plan = z.discriminatedUnion("mode", [
  obj({ mode: z.literal("brief"), brief: adBriefSchema }),
  obj({ mode: z.literal("scene"), scene: sceneConfigV2Schema }),
]);
const change = z.discriminatedUnion("op", [
  obj({ op: z.literal("copy"), overlayId: id, text: z.string().min(1) }),
  obj({ op: z.literal("shot"), shotId: id, value: shotSchema }),
  obj({ op: z.literal("scene"), value: sceneConfigV2Schema }),
]);
const render = { action: z.literal("render"), version: id, outputPath: file };
const schema = obj({
  api: z.literal("project/v1"),
  project: id,
  requestId: id,
  request: z.union([
    obj({ action: z.literal("check"), needs: z.array(z.enum(["core", "decode", "text", "encode", "png"])).min(1) }),
    obj({ action: z.literal("concept"), version: id, idea: text, plan, rules: rulesSchema }),
    obj({
      action: z.literal("derive"),
      parent: id,
      version: id,
      kind: z.enum(["variant", "revision"]),
      allow: z.array(text).max(128),
      changes: z.array(change).min(1).max(128),
      rules: rulesSchema.optional(),
    }),
    obj({ action: z.literal("inspect"), version: id }),
    obj({ action: z.literal("approve"), version: id, sceneHash: hash }),
    obj({ action: z.literal("confirm"), version: id, reviewHash: hash }),
    obj({ ...render, quality: z.literal("preview"), frame }),
    obj({ ...render, quality: z.enum(["draft", "final"]) }),
    obj({ action: z.literal("bundle"), version: id, directory: file }),
    obj({ action: z.literal("restore"), directory: file }),
  ]),
});

export function parseCommand(input: unknown): Command {
  // Validate without injecting schema defaults into the user's original patch.
  const parsed = schema.parse(input);
  if (parsed.request.action === "derive") parseApprovalParts(parsed.request.allow);
  return structuredClone(input) as Command;
}
