import { bandOf, composeCut } from "./composition.js";
import { mkdtemp, rm } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { publishOutput } from "../media/publish.js";
import { runFfmpeg } from "../media/ffmpeg.js";
import { renderSequenceStill } from "../render/renderer.js";
import { assets, prepare } from "./project.js";
import { auditSequence, singleCutScene } from "./audit.js";
import { footageFilters } from "./render.js";
import type { SequenceInput } from "./schema.js";

export async function previewSequence(scene: SequenceInput, output: string, frames: number[], root = process.cwd()) {
  const { s, probes, issues } = await prepare(scene, root);
  const info = auditSequence(s);
  check(frames, info.frames, output);
  const dir = await mkdtemp(path.join(tmpdir(), "vita-preview-"));
  try {
    const inputs = assets(s).map((a) => a.path);
    return await publishOutput(output, false, inputs, async (file) => {
      for (const [i, f] of frames.entries()) {
        const shot = info.review.findIndex((c) => c.last >= f);
        const cut = s.shots[shot]!,
          local = Math.min(f - info.review[shot]!.first, Math.round(cut.durationSec * s.fps) - 1);
        const dest = frames.length === 1 ? file : path.join(dir, i + ".png");
        const target = bandOf(cut) ? path.join(dir, "base" + i + ".png") : dest;
        if (cut.kind === "footage") {
          const { width, height } = s.resolution;
          const vf = footageFilters(cut, width, height, s.fps, probes.get(cut.footage.path)!.v.color_range);
          await runFfmpeg(
            [
              "-v",
              "error",
              "-i",
              cut.footage.path,
              "-vf",
              vf + ",select=eq(n\\," + local + "),format=rgba",
              "-frames:v",
              "1",
              target,
            ],
            "preview footage",
          );
        } else {
          const res = await renderSequenceStill(
            { scene: singleCutScene(s, cut), frameIndex: local, transparent: false, outputPath: target },
            cut.kind === "device" ? cut.popout : undefined,
          );
          for (const message of res.warnings) issues.push({ level: "warning", code: "PREVIEW", shot: cut.id, message });
        }
        if (target !== dest) await composeCut(s, cut, target, dest, true);
      }
      if (frames.length > 1) await grid(path.join(dir, "%d.png"), file, frames.length, "");
      return { output, frames, issues };
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
function check(frames: number[], total: number, file: string) {
  if (
    !file.toLowerCase().endsWith(".png") ||
    frames.length < 1 ||
    frames.length > 32 ||
    frames.some((f) => !Number.isInteger(f) || f < 0 || f >= total)
  )
    throw Error("Use PNG and 1–32 valid zero-based frames");
}
async function grid(source: string, file: string, count: number, select: string) {
  const cols = Math.min(4, count);
  const vf =
    select +
    "scale=360:480:force_original_aspect_ratio=decrease,pad=360:480:(ow-iw)/2:(oh-ih)/2:0x25282b,tile=" +
    cols +
    "x" +
    Math.ceil(count / cols);
  await runFfmpeg(["-v", "error", "-i", path.resolve(source), "-vf", vf, "-frames:v", "1", file], "review grid");
}
export async function reviewVideo(scene: SequenceInput, video: string, output: string, requested?: number[]) {
  const info = auditSequence(scene);
  const frames = [...new Set(requested ?? info.review.map((c) => c.inspect))].sort((a, b) => a - b);
  check(frames, info.frames, output);
  await publishOutput(output, false, [video], (file) =>
    grid(video, file, frames.length, "select=" + frames.map((f) => "eq(n\\," + f + ")").join("+") + ","),
  );
  return { output, frames };
}
