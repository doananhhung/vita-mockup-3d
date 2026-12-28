import { z } from "zod";
import {
  DEFAULT_DEVICE_ID,
  backgroundV2Schema,
  framingPresetSchema,
  lightingV2Schema,
  overlaySchema,
  rgbTupleSchema,
  shotMotionV2Schema,
  viewportPlacementSchema,
} from "../scene/schema.js";

const time = z.number().nonnegative();
const unit = z.number().min(0).max(1);
const path = z.string().min(1);
const range = {
  path,
  startSec: time.default(0),
  endSec: time.optional(),
  playbackRate: z.number().min(0.25).max(4).default(1),
  keepAudio: z.boolean().default(false),
  padRgb: rgbTupleSchema.default([0, 0, 0]),
  matrix: z.enum(["auto", "bt601", "bt709"]).default("auto"),
};
const cut = { id: z.string().trim().min(1), durationSec: z.number().positive().max(60) };
const line = z
  .string()
  .trim()
  .min(1)
  .max(256)
  .regex(/^[^\r\n]+$/);
const colour = z.string().regex(/^#[a-fA-F0-9]{6}$/);
const composition = {
  holdSec: z.number().positive().max(30).optional(),
  band: z
    .strictObject({
      edge: z.enum(["top", "bottom"]),
      size: z.number().min(0.1).max(0.45),
      text: line,
      detail: line.optional(),
      font: z.number().int().positive().max(1024),
      fg: colour,
      bg: colour.optional(),
      /** `full`: the background fills the frame and the phone moves into the room beside the text; `bg` is then an optional soft shade behind the text. Without it the finished cut is made smaller, as before 3.0.0-rc.8, which leaves an edge where the background is not one plain colour. */
      layout: z.enum(["full"]).optional(),
      evidence: z.tuple([time, time]).optional(),
    })
    .optional(),
};
const popout = z.strictObject({
  rect: z.tuple([unit, unit, unit, unit]),
  startSec: time,
  endSec: time,
  scale: z.number().min(1).max(4).default(1.35),
  destination: z.tuple([unit, unit]).optional(),
  shadow: z.enum(["standard", "layered"]).optional(),
  tap: z
    .strictObject({
      anchor: z.enum(["screen", "card"]),
      point: z.tuple([unit, unit]),
      timeSec: time,
    })
    .optional(),
  lift: z.number().min(-0.5).max(0.5).default(0.04),
  easeSec: time.default(0.2),
});
const background = backgroundV2Schema.optional();
const device = z.strictObject({
  ...cut,
  ...composition,
  kind: z.literal("device"),
  deviceId: path.optional(),
  background,
  motion: shotMotionV2Schema.optional(),
  framing: framingPresetSchema.optional(),
  lighting: lightingV2Schema.optional(),
  viewport: viewportPlacementSchema.optional(),
  glassReflectionIntensity: unit.optional(),
  screenSegment: z.strictObject({ ...range, fit: z.enum(["contain", "cover", "safe"]).default("contain") }),
  popout: popout.optional(),
});
const footage = z.strictObject({
  ...cut,
  ...composition,
  kind: z.literal("footage"),
  footage: z.strictObject({ ...range, fit: z.enum(["contain", "cover"]).default("contain") }),
});
const graphic = z.strictObject({
  ...cut,
  kind: z.literal("graphic"),
  background,
  overlays: z.array(overlaySchema).max(64).default([]),
});
const side = z.number().int().min(64).max(3840).multipleOf(2);
export const sequenceSchema = z
  .strictObject({
    schemaVersion: z.literal("sequence/v1"),
    deviceId: path.default(DEFAULT_DEVICE_ID),
    fps: z.number().int().min(1).max(60),
    resolution: z.strictObject({ width: side, height: side }),
    background: backgroundV2Schema.default({ type: "solid", rgb: [255, 255, 255] }),
    shots: z
      .array(z.discriminatedUnion("kind", [device, footage, graphic]))
      .min(1)
      .max(32),
  })
  .superRefine(({ shots, fps }, ctx) => {
    const seen = new Set<string>();
    let duration = 0;
    for (const [i, s] of shots.entries()) {
      const issue = (message: string) => ctx.addIssue({ code: "custom", path: ["shots", i], message });
      if (seen.has(s.id)) issue("Duplicate id: " + s.id);
      seen.add(s.id);
      duration += s.durationSec;
      const frames = s.durationSec * fps;
      if (Math.round(frames) < 1 || Math.abs(frames - Math.round(frames)) > 1e-6)
        issue("Align duration to whole frames");
      if (s.kind !== "graphic" && s.band) {
        if (s.band.layout !== "full" && !s.band.bg) issue("band.bg is needed unless band.layout is \"full\"");
        if (s.band.layout === "full" && s.kind === "footage") issue("band.layout \"full\" needs a phone; footage has no phone to move");
      }
      if (s.kind === "graphic") {
        if (s.overlays.some((o) => o.shotId && o.shotId !== s.id)) issue("Overlay must belong to its own cut");
        continue;
      }
      if (s.holdSec !== undefined) {
        duration += s.holdSec;
        const extra = s.holdSec * fps;
        if (Math.round(extra) < 1 || Math.abs(extra - Math.round(extra)) > 1e-6) issue("Align holdSec to whole frames");
        if (
          shots.some((c) =>
            c.kind === "device" ? c.screenSegment.keepAudio : c.kind === "footage" && c.footage.keepAudio,
          )
        )
          issue("holdSec requires a silent sequence");
      }
      const m = s.kind === "device" ? s.screenSegment : s.footage;
      const evidence = s.band?.evidence;
      if (
        evidence &&
        (m.startSec < evidence[0] - 1e-6 || m.startSec + s.durationSec * m.playbackRate > evidence[1] + 1e-6)
      )
        issue("Band evidence must cover the source interval");
      if (m.endSec !== undefined && Math.abs(m.endSec - m.startSec - s.durationSec * m.playbackRate) > 0.001)
        issue("Trim and playback rate must match duration");
      if (s.kind === "device" && s.popout) {
        const {
          rect: [x, y, w, h],
          startSec,
          endSec,
        } = s.popout;
        const tap = s.popout.tap;
        if (
          tap &&
          (tap.timeSec < startSec ||
            tap.timeSec >= endSec ||
            tap.point[0] < x ||
            tap.point[0] > x + w ||
            tap.point[1] < y ||
            tap.point[1] > y + h)
        )
          issue("Tap must fall inside the popout rectangle and time range");
        if (
          !w ||
          !h ||
          x + w > 1 ||
          y + h > 1 ||
          endSec > s.durationSec ||
          Math.ceil(endSec * fps) <= Math.ceil(startSec * fps)
        )
          issue("Popout requires a visible source rectangle and a nonempty in-shot range");
      }
    }
    if (duration > 60.000001) ctx.addIssue({ code: "custom", message: "Sequence exceeds 60 seconds" });
  });
export type SequenceInput = z.input<typeof sequenceSchema>;
export type Sequence = z.output<typeof sequenceSchema>;
export type Cut = Sequence["shots"][number];
export type Popout = z.output<typeof popout>;

export function heldFrames(c: Cut, fps: number) {
  return c.kind === "graphic" ? 0 : Math.round((c.holdSec ?? 0) * fps);
}
export function outputFrames(c: Cut, fps: number) {
  return Math.round(c.durationSec * fps) + heldFrames(c, fps);
}
