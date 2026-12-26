import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { randomUUID } from "node:crypto";
import { link, rm } from "node:fs/promises";
import path from "node:path";
import { renderFinal } from "../director/final.js";
import { critiqueScene } from "../director/critique.js";
import { preflight, renderPreview } from "../render/renderer.js";
import { normalizeScene, type SceneConfigV2Input } from "../scene/schema.js";
import type { Request, Receipt, Output } from "./contract.js";
import { deny } from "./plan.js";
import { exists, local, sha } from "./store.js";

export async function capabilities(needs: string[]) {
  const p = await preflight();
  const available = [
    ...(p.wasmLoaded && p.availableModels.length ? ["core"] : []),
    ...(p.canvasAvailable ? ["text"] : []),
    ...(p.ffmpegVersion && p.ffprobeVersion ? ["decode", "encode", "png"] : []),
  ];
  if (needs.some((k) => !available.includes(k))) deny("MISSING_DEPENDENCY", "needs", needs, available);
  return available;
}

export async function render(
  root: string,
  scene: SceneConfigV2Input,
  out: Output,
  q: Extract<Request, { action: "render" }>,
  warnings: string[],
  signal?: AbortSignal,
): Promise<Receipt> {
  const timeline = normalizeScene(scene);
  const png = q.quality === "preview" || out.kind === "png";
  const ext = png ? ".png" : ".mp4";
  const target = await local(root, q.outputPath);
  if (path.extname(target).toLowerCase() !== ext) deny("FORMAT_CONFLICT", "outputPath", ext, q.outputPath);
  if (await exists(target)) deny("DUPLICATE", "outputPath", "unused", q.outputPath);
  await capabilities(["core", "decode", png ? "png" : "encode", ...(timeline.overlays.length ? ["text"] : [])]);
  const tmp = path.join(path.dirname(target), randomUUID() + ext);
  signal?.throwIfAborted();
  try {
    if (png) {
      const frameIndex = q.quality === "preview" ? q.frame : out.kind === "png" ? out.frame : 0;
      if (frameIndex >= timeline.outputTotalFrames) deny("TIMING_CONFLICT", "frame", "inside timeline", frameIndex);
      if (q.quality === "final") {
        const critique = await critiqueScene({ scene });
        if (!critique.ok) deny("UI_HIDDEN", "critique", "pass", critique.issues);
        warnings.push(...critique.issues.map((x) => x.message));
      }
      await renderPreview({ scene, outputPath: tmp, frameIndex, transparent: out.kind === "png" && out.transparent });
    } else {
      const r = await renderFinal({
        scene,
        outputPath: tmp,
        draft: q.quality === "draft",
        ...(signal ? { signal } : {}),
      });
      if (!r.ok) deny("REVIEW_REQUIRED", r.blockedBy, "pass", r);
      if (q.quality === "final" && r.acceptance.status !== "verified")
        deny("REVIEW_REQUIRED", "acceptance", "verified", r.acceptance);
      warnings.push(...r.acceptance.reasons, ...r.critiqueWarnings.map((x) => x.message));
    }
    const { stdout } = await promisify(execFile)(
      "ffprobe",
      ["-v", "error", "-count_frames", "-show_streams", "-of", "json", tmp],
      { signal },
    );
    const streams = JSON.parse(stdout).streams as Array<Record<string, string | number>>;
    const video = streams.find((x) => x.codec_type === "video"),
      audio = streams.some((x) => x.codec_type === "audio");
    if (!video || ((png || q.quality === "final") && (video.width !== out.width || video.height !== out.height)))
      deny("FORMAT_CONFLICT", "dimensions", [out.width, out.height], video);
    if (png) {
      if (video.codec_name !== "png" || (out.kind === "png" && out.transparent && !String(video.pix_fmt).includes("a")))
        deny("FORMAT_CONFLICT", "png", out, video);
    } else if (out.kind === "mp4") {
      const [a, b] = String(video.avg_frame_rate).split("/").map(Number);
      if (Number(a) / Number(b) !== out.fps || Number(video.nb_read_frames) !== timeline.outputTotalFrames)
        deny("TIMING_CONFLICT", "encoded", timeline.outputTotalFrames, video);
      if (out.audio !== "any" && audio !== (out.audio === "required"))
        deny("FORMAT_CONFLICT", "audio", out.audio, audio);
    }
    const sha256 = await sha(tmp);
    signal?.throwIfAborted();
    await link(tmp, target);
    return { type: "artifact", version: q.version, path: q.outputPath, quality: q.quality, sha256 };
  } finally {
    await rm(tmp, { force: true });
  }
}
