import { computeShotFramePose } from "../render/renderer.js";
import { normalizeScene } from "../scene/schema.js";
import { placement, laidOut } from "./composition.js";
import { outputFrames, sequenceSchema, type SequenceInput } from "./schema.js";
import { probe, prepare, type Finding } from "./project.js";
import { ffprobe } from "../media/ffmpeg.js";
import { media } from "./project.js";
import { openCardCheck } from "../render/card-check.js";
import { describeMiss } from "./popout.js";
import { critiqueScene } from "../director/critique.js";
import { sceneConfigV2Schema } from "../scene/schema.js";
import { z } from "zod";
const briefSchema = z.strictObject({
  exactFrames: z.number().int().positive().optional(),
  maxFrames: z.number().int().positive().optional(),
  suppliedClips: z.number().int().nonnegative().optional(),
  requiredIds: z.array(z.string().min(1)).optional(),
  requiredCopy: z.array(z.string().min(1)).optional(),
  minShotSec: z.number().positive().optional(),
  maxDurationSec: z.number().positive().optional(),
  audio: z.boolean().optional(),
});

export interface AuditBrief {
  exactFrames?: number;
  maxFrames?: number;
  suppliedClips?: number;
  requiredIds?: string[];
  requiredCopy?: string[];
  minShotSec?: number;
  maxDurationSec?: number;
  audio?: boolean;
}
export function auditSequence(input: SequenceInput, brief: AuditBrief = {}) {
  briefSchema.parse(brief);
  const s = sequenceSchema.parse(input),
    issues: Finding[] = [];
  const ids = new Set(s.shots.map((x) => x.id));
  const copy = s.shots.flatMap((x) =>
    x.kind === "graphic"
      ? x.overlays.map((o) => o.text?.normalize())
      : [x.band?.text.normalize(), x.band?.detail?.normalize()],
  );
  for (const id of brief.requiredIds ?? [])
    if (!ids.has(id)) issues.push({ level: "error", code: "MISSING_CUT", shot: id, message: "Required cut missing" });
  for (const text of brief.requiredCopy ?? [])
    if (!copy.includes(text.normalize()))
      issues.push({ level: "error", code: "COPY_MISMATCH", message: "Missing exact graphic text: " + text });
  const sound = s.shots.some((x) => media(x)?.keepAudio);
  if (brief.audio !== undefined && brief.audio !== sound)
    issues.push({ level: "error", code: "AUDIO_MISMATCH", message: "Audio differs from brief" });
  let frames = 0;
  const review = s.shots.map((c) => {
    const n = outputFrames(c, s.fps),
      start = frames;
    frames += n;
    if (brief.minShotSec && n / s.fps < brief.minShotSec)
      issues.push({ level: "warning", code: "SHORT_CUT", shot: c.id, message: "Check reading time" });
    if (c.kind === "graphic")
      for (const o of c.overlays) {
        if ((o.startSec ?? 0) >= c.durationSec || (o.endSec ?? c.durationSec) <= (o.startSec ?? 0))
          issues.push({
            level: "error",
            code: "HIDDEN_OVERLAY",
            shot: c.id,
            message: o.id + " is outside the cut",
          });
        if (o.text && o.fontSizePx && o.fontSizePx < s.resolution.width * 0.02)
          issues.push({
            level: "warning",
            code: "SMALL_COPY",
            shot: c.id,
            message: o.id + " may be hard to read",
          });
      }
    const mid =
      c.kind === "device" && c.popout
        ? Math.floor((s.fps * (c.popout.startSec + c.popout.endSec)) / 2)
        : Math.floor(n / 2);
    return { id: c.id, first: start, last: frames - 1, inspect: start + mid };
  });
  if (brief.maxDurationSec !== undefined && frames / s.fps > brief.maxDurationSec)
    issues.push({ level: "error", code: "DURATION", message: "Longer than brief" });
  const clipsUsed = new Set(
    s.shots.flatMap((c) => {
      const clip = media(c);
      return clip ? [clip.path] : [];
    }),
  ).size;
  if (
    (brief.exactFrames !== undefined && brief.exactFrames !== frames) ||
    (brief.maxFrames !== undefined && frames > brief.maxFrames)
  )
    issues.push({ level: "error", code: "FRAME_BUDGET", message: "Frame count differs from brief" });
  if (brief.suppliedClips !== undefined && brief.suppliedClips !== clipsUsed)
    issues.push({ level: "warning", code: "CLIP_COUNT", message: "Check source selection against the brief" });
  // Relative perspective estimate for review, never a reason to reject a deliberate cut.
  let previous: ReturnType<typeof poseAt> | undefined;
  function poseAt(c: Extract<(typeof s.shots)[number], { kind: "device" }>, end: boolean) {
    const shot = normalizeScene(singleCutScene(s, c)).shots[0]!;
    const p = computeShotFramePose(
      shot,
      end ? shot.frameCount - 1 : 0,
      s.fps,
      s.resolution.width / s.resolution.height,
    );
    const box = placement(s, c);
    const k =
      box.scale /
      (2 * Math.max(0.001, p.cameraPosition[2] - p.devicePosition[2]) * Math.tan((p.cameraFovDeg * Math.PI) / 360));
    return {
      id: c.id,
      device: c.deviceId ?? s.deviceId,
      size: k * p.deviceScale,
      angles: p.deviceRotationDeg,
      x: ((p.devicePosition[0] - p.cameraTarget[0]) * k * s.resolution.height) / s.resolution.width,
      y: box.y / s.resolution.height + box.scale / 2 - (p.devicePosition[1] - p.cameraTarget[1]) * k,
    };
  }
  for (const c of s.shots) {
    if (c.kind !== "device") {
      previous = undefined;
      continue;
    }
    if (previous) {
      const a = previous,
        b = poseAt(c, false);
      const ratio = b.size / a.size,
        shift = Math.hypot(b.x - a.x, b.y - a.y);
      const angle = Math.max(...b.angles.map((v, i) => Math.abs(((((v - a.angles[i]!) % 360) + 540) % 360) - 180)));
      if (a.device === b.device && (Math.abs(Math.log(ratio)) > Math.log(1.12) || shift > 0.06 || angle > 15))
        issues.push({
          level: "warning",
          shot: c.id,
          code: "CAMERA_JUMP",
          message:
            a.id +
            " to " +
            c.id +
            ": estimated scale x" +
            ratio.toFixed(2) +
            ", shift " +
            shift.toFixed(2) +
            ", angle " +
            angle.toFixed(1) +
            " deg. Review cut.",
        });
    }
    previous = poseAt(c, true);
  }
  return { frames, sound, clipsUsed, issues, review };
}
/** What rendering would report about the popout of a cut, with its cause. */
export async function checkPopout(s: import("./schema.js").Sequence, cut: import("./schema.js").Cut): Promise<Finding[]> {
  if (cut.kind !== "device" || !cut.popout) return [];
  const checker = await openCardCheck(singleCutScene(s, cut));
  try {
    const { shown, missed, first } = checker.check(cut.popout);
    if (!first) return shown ? [] : [{ level: "error", shot: cut.id, code: "POPOUT_HIDDEN", message: cut.id + ": no visible popout. No frame falls inside its time range" }];
    const cause = "Frame " + first.frame + ": " + describeMiss(first.miss) + " [" + first.miss.reason + "].";
    const inset = checker.repair(cut.popout)?.inset;
    const [x, y, w, h] = cut.popout.rect;
    const round = (v: number) => Math.round(v * 1e4) / 1e4;
    let fix = " No checked change of the rectangle was found. Change the camera, viewport or time range.";
    if (inset) {
      const rect = [x + inset[0], y + inset[1], w - inset[0] - inset[2], h - inset[1] - inset[3]].map(round);
      // The rounded value has to pass as it will be written, including rules such as a tap inside the rectangle.
      const trial = sequenceSchema.safeParse({ ...s, shots: [{ ...cut, popout: { ...cut.popout, rect } }] });
      const changed = trial.success ? trial.data.shots[0]! : undefined;
      if (changed?.kind === "device" && changed.popout) {
        const again = checker.check(changed.popout);
        if (again.shown && !again.missed) fix = " Checked change: set popout.rect to " + JSON.stringify(rect) + ".";
      }
    }
    return [
      shown
        ? { level: "warning", shot: cut.id, code: "POPOUT_CLIPPED", message: missed + " popout frames would be skipped. " + cause + fix }
        : { level: "error", shot: cut.id, code: "POPOUT_HIDDEN", message: cut.id + ": no visible popout. " + cause + fix },
    ];
  } finally {
    checker.close();
  }
}
export async function validateSequence(input: SequenceInput, root = process.cwd(), brief?: AuditBrief, popouts = true) {
  const { s, issues } = await prepare(input, root);
  const report = auditSequence(s, brief);
  for (const cut of s.shots) {
    if (cut.kind === "footage") continue;
    const id = cut.id;
    if (popouts) issues.push(...(await checkPopout(s, cut)));
    const scene = singleCutScene(s, cut);
    const critique = await critiqueScene({ scene });
    for (const issue of critique.issues)
      issues.push({
        shot: id,
        level: "warning",
        code: issue.code,
        message: issue.message + " " + issue.suggestedFix,
      });
    for (const risk of critique.displayRisks ?? [])
      issues.push({ shot: id, level: "warning", code: "DISPLAY_CROP", message: risk.message });
  }
  report.issues.push(...issues);
  return report;
}
export async function auditRender(input: SequenceInput, file: string, brief?: AuditBrief) {
  const s = sequenceSchema.parse(input);
  const report = auditSequence(s, brief);
  const { v, a } = await probe(file, true);
  const mismatch = (code: string, message: string) => report.issues.push({ level: "error", code, message });
  if (
    v.codec_name !== "h264" ||
    v.pix_fmt !== "yuv420p" ||
    v.width !== s.resolution.width ||
    v.height !== s.resolution.height ||
    Number(v.nb_read_frames) !== report.frames
  )
    mismatch("VIDEO_MISMATCH", "Unexpected codec, dimensions or frame count");
  if (v.color_space !== "bt709" || v.color_range !== "tv") mismatch("COLOR_TAG", "Expected limited BT.709");
  if (
    Boolean(a) !== report.sound ||
    (a &&
      (a.codec_name !== "aac" ||
        Number(a.sample_rate) !== 48000 ||
        a.channels !== 2 ||
        Math.abs(Number(a.start_time)) > 0.001 ||
        !(Math.abs(Number(a.duration) - report.frames / s.fps) < 0.025)))
  )
    mismatch("AUDIO_TIMING", "Unexpected audio format or timing");
  const pts = (await ffprobe(["-select_streams", "v:0", "-show_entries", "frame=pts_time", file])) as {
    frames: { pts_time: string }[];
  };
  if (
    pts.frames.length !== report.frames ||
    pts.frames.some((p, i) => !(Math.abs(Number(p.pts_time) - i / s.fps) < 0.00011))
  )
    mismatch("FRAME_TIME", "Unexpected frame timestamps");
  return report;
}

export function singleCutScene(
  s: import("./schema.js").Sequence,
  cut: Exclude<import("./schema.js").Cut, { kind: "footage" }>,
) {
  const { id, kind, durationSec } = cut;
  const base = {
    schemaVersion: "2.0",
    purpose: "device",
    deviceId: cut.kind === "device" ? (cut.deviceId ?? s.deviceId) : s.deviceId,
    background: cut.background ?? s.background,
    fps: s.fps,
    resolution: s.resolution,
  };
  if (base.background.type === "transparent") throw Error("MP4 needs an opaque background");
  return cut.kind === "graphic"
    ? sceneConfigV2Schema.parse({ ...base, shots: [{ id, kind, durationSec }], overlays: cut.overlays })
    : (() => {
        const { deviceId, popout, band, holdSec, screenSegment, ...shot } = laidOut(s, cut);
        return sceneConfigV2Schema.parse({
          ...base,
          shots: [{ ...shot, screenSegment: { ...screenSegment, keepAudio: false } }],
        });
      })();
}
