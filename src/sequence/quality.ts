// Detection thresholds adapted from Hung Doan's v5 audit-render. Policy is per brief.
import { execFile } from "node:child_process";
import path from "node:path";
import { killOnCancel } from "../cancel.js";
import { sequenceSchema, type SequenceInput } from "./schema.js";
import { auditSequence } from "./audit.js";
import type { Finding } from "./project.js";
import { z } from "zod";

export const qualitySchema = z.strictObject({
  motionRequired: z.array(z.string()).optional(),
  allowDark: z.array(z.string()).optional(),
  loudness: z
    .strictObject({ minLUFS: z.number(), maxLUFS: z.number(), maxPeakDbTP: z.number() })
    .refine((x) => x.minLUFS <= x.maxLUFS)
    .optional(),
});
export type QualityPolicy = z.input<typeof qualitySchema>;
function scan(video: string, args: string[]) {
  return new Promise<string>((resolve, reject) => {
    killOnCancel(
      execFile(
        "ffmpeg",
        ["-nostdin", "-hide_banner", "-nostats", "-i", path.resolve(video), ...args, "-f", "null", "-"],
        { windowsHide: true, timeout: 180000, maxBuffer: 4 * 1024 * 1024 },
        (e, out, err) => (e ? reject(e) : resolve(err)),
      ),
    );
  });
}
export async function inspectOutput(scene: SequenceInput, video: string, rules: QualityPolicy = {}) {
  const s = sequenceSchema.parse(scene),
    policy = qualitySchema.parse(rules);
  const report = auditSequence(s),
    issues: Finding[] = [];
  for (const id of [...(policy.motionRequired ?? []), ...(policy.allowDark ?? [])])
    if (!s.shots.some((c) => c.id === id)) throw Error("Unknown quality shot " + id);
  const raw = await scan(video, ["-vf", "blackdetect=d=0.4:pix_th=0.10,freezedetect=n=-60dB:d=0.8", "-an"]);
  const spans: { code: string; start: number; end: number; shot: string; intentional: boolean }[] = [];
  function flag(code: string, start: number, end: number) {
    for (const [i, r] of report.review.entries()) {
      const from = Math.max(start, r.first / s.fps),
        to = Math.min(end, code === "STILL" ? r.first / s.fps + s.shots[i]!.durationSec : (r.last + 1) / s.fps);
      const dark = code === "DARK",
        threshold = dark ? 0.5 : 1.2;
      if (to - from + 1e-5 < threshold) continue;
      const required = !dark && policy.motionRequired?.includes(r.id);
      const intentional = !required && (s.shots[i]!.kind === "graphic" || !!(dark && policy.allowDark?.includes(r.id)));
      spans.push({ code, start: from, end: to, shot: r.id, intentional });
      if (!intentional)
        issues.push({
          level: required ? "error" : "warning",
          shot: r.id,
          code,
          message: "Inspect " + from.toFixed(2) + "–" + to.toFixed(2) + "s against the source.",
        });
    }
  }
  for (const m of raw.matchAll(/black_start:([\d.]+)\s+black_end:([\d.]+)/g)) flag("DARK", Number(m[1]), Number(m[2]));
  let start: number | undefined;
  for (const m of raw.matchAll(/lavfi\.freezedetect\.freeze_(start|end):\s*([\d.]+)/g)) {
    if (m[1] === "start") start = Number(m[2]);
    else if (start !== undefined) {
      flag("STILL", start, Number(m[2]));
      start = undefined;
    }
  }
  if (start !== undefined) flag("STILL", start, report.frames / s.fps);
  let audio;
  if (policy.loudness) {
    if (!report.sound) throw Error("A loudness target requires audio in the timeline");
    const log = await scan(video, ["-vn", "-af", "loudnorm=print_format=json"]);
    const lufs = Number(/"input_i"\s*:\s*"([^"]+)"/.exec(log)?.[1]),
      peak = Number(/"input_tp"\s*:\s*"([^"]+)"/.exec(log)?.[1]);
    const { minLUFS, maxLUFS, maxPeakDbTP } = policy.loudness;
    if (!Number.isFinite(lufs + peak) || lufs < minLUFS || lufs > maxLUFS || peak > maxPeakDbTP)
      issues.push({ level: "error", code: "LOUDNESS", message: "Check audio levels and target range." });
    audio = { lufs, peak };
  }
  return { issues, spans, audio };
}
