import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { buildAudioFilterGraph, type AudioFilterGraphResult } from "../media/audio.js";
import type { RuntimeConfig } from "../config.js";
import { BT709_FILTER, encodeStallMs, runFfmpeg, type VideoEncoderPipe } from "../media/ffmpeg.js";
import { blendRgbaOverRgb24, createOverlaySession, type OverlaySession } from "./overlay.js";
import type { NormalizedTimeline, ShotTransitionType } from "../scene/schema.js";

function mapTransitionToFfmpegXfade(type: ShotTransitionType): string {
  switch (type) {
    case "slide_up":
      return "slideup";
    case "slide_down":
      return "slidedown";
    case "smooth_left":
      return "smoothleft";
    case "smooth_right":
      return "smoothright";
    case "zoom_in":
      return "zoomin";
    default:
      return "fade";
  }
}

export interface Step3FromFileParams {
  /** One file with all shots, or one file for each shot in order. */
  step2VideoPath: string | string[];
  outputPath: string;
  timeline: NormalizedTimeline;
  clipAudioSource?: { path: string; startSec: number };
  runtime: Pick<RuntimeConfig, "videoCrf" | "videoPreset">;
  /** Frame of the whole video at which this part starts. Text keeps the time of the whole video. */
  firstFrame?: number;
}

export interface Step3RunResult {
  step3Applied: boolean;
  step3Ms: number;
}

export interface InlineStep3Compositor {
  pushShotFrame(shotIndex: number, localFrameIndex: number, rgb24: Uint8Array): Promise<void>;
  readonly outputFramesWritten: number;
}

export function hasStep3Work(timeline: NormalizedTimeline): boolean {
  if (timeline.overlays.length > 0 || timeline.edgeScrims.length > 0) return true;
  if (timeline.audio !== undefined) return true;
  return timeline.shots.some((shot) => shot.transitionIn.type !== "cut" && shot.transitionIn.overlapFrames > 0);
}

/**
 * Pure FFmpeg filter builder applying multi-shot `trim` + `xfade` transitions
 * (`fade`, `slideup`, `slidedown`, `smoothleft`, `smoothright`, `zoomin`) on top of Step 2 video.
 */
export function buildShotTransitionFilter(
  timeline: NormalizedTimeline,
  inputLabel: string,
): { filterParts: string[]; videoOutLabel: string; hasCrossfade: boolean } {
  const hasCrossfade = timeline.shots.some(
    (shot) => shot.transitionIn.type !== "cut" && shot.transitionIn.overlapFrames > 0,
  );
  if (!hasCrossfade || timeline.shots.length <= 1) {
    return { filterParts: [], videoOutLabel: inputLabel, hasCrossfade: false };
  }
  const filterParts: string[] = [];
  const splitLabels = timeline.shots.map((_, idx) => `[s_in_${idx}]`);
  filterParts.push(`${inputLabel}split=${timeline.shots.length}${splitLabels.join("")}`);
  for (const shot of timeline.shots) {
    const endFrame = shot.startFrame + shot.frameCount;
    // `fps` comes after `setpts`: FFmpeg 7.1's `setpts` drops the frame rate, and `xfade` refuses an input without one.
    filterParts.push(
      `[s_in_${shot.shotIndex}]trim=start_frame=${shot.startFrame}:end_frame=${endFrame},setpts=PTS-STARTPTS,fps=${timeline.fps},settb=AVTB[s_seg_${shot.shotIndex}]`,
    );
  }
  let currentLabel = "[s_seg_0]";
  let currentDurSec = timeline.shots[0]!.frameCount / timeline.fps;
  for (let i = 1; i < timeline.shots.length; i++) {
    const shot = timeline.shots[i]!;
    const outLabel = i === timeline.shots.length - 1 ? "[v_trans]" : `[v_xf_${i}]`;
    const overlapSec = shot.transitionIn.overlapFrames / timeline.fps;
    if (shot.transitionIn.type !== "cut" && shot.transitionIn.overlapFrames > 0) {
      const offsetSec = Math.max(0, currentDurSec - overlapSec);
      const xfadeName = mapTransitionToFfmpegXfade(shot.transitionIn.type);
      filterParts.push(
        `${currentLabel}[s_seg_${i}]xfade=transition=${xfadeName}:duration=${overlapSec.toFixed(6)}:offset=${offsetSec.toFixed(6)},fps=${timeline.fps},settb=AVTB${outLabel}`,
      );
      currentDurSec = offsetSec + shot.frameCount / timeline.fps;
    } else {
      filterParts.push(`${currentLabel}[s_seg_${i}]concat=n=2:v=1:a=0,fps=${timeline.fps},settb=AVTB${outLabel}`);
      currentDurSec += shot.frameCount / timeline.fps;
    }
    currentLabel = outLabel;
  }
  return { filterParts, videoOutLabel: currentLabel, hasCrossfade: true };
}

/** Input arguments for one video, or for several that are read as one after another. */
export async function withJoinedVideos<T>(paths: string | string[], use: (inputArgs: string[]) => Promise<T>): Promise<T> {
  const files = typeof paths === "string" ? [paths] : paths;
  if (files.length === 1) return use(["-i", files[0]!]);
  const dir = await mkdtemp(path.join(tmpdir(), "vita-join-"));
  try {
    const list = path.join(dir, "list.txt");
    await writeFile(list, files.map((file) => `file '${path.resolve(file).replaceAll("\\", "/").replaceAll("'", "'\\''")}'\n`).join(""));
    return await use(["-f", "concat", "-safe", "0", "-i", list]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function runAudioOnlyCopyStep3(
  videoInput: string[],
  outputPath: string,
  audioGraph: AudioFilterGraphResult,
): Promise<void> {
  const args: string[] = ["-y", "-v", "error", ...videoInput, ...audioGraph.inputArgs];
  if (audioGraph.filterParts.length > 0) {
    args.push("-filter_complex", audioGraph.filterParts.join(";"));
  }
  args.push("-map", "0:v:0", "-c:v", "copy");
  if (audioGraph.mapAudioLabel) {
    args.push("-map", audioGraph.mapAudioLabel, "-c:a", "aac", "-b:a", "192k");
  }
  args.push("-movflags", "+faststart", outputPath);
  await runFfmpeg(args, "Step 3 audio mix");
}

function buildStep3FullArgs(params: {
  videoInput: string[];
  outputPath: string;
  timeline: NormalizedTimeline;
  hasOverlays: boolean;
  runtime: Pick<RuntimeConfig, "videoCrf" | "videoPreset">;
  audioGraph: AudioFilterGraphResult;
}): string[] {
  const { width, height } = params.timeline.resolution;
  const args: string[] = ["-y", "-v", "error", ...params.videoInput];
  if (params.hasOverlays) {
    args.push("-f", "rawvideo", "-pix_fmt", "rgba", "-s", `${width}x${height}`, "-r", String(params.timeline.fps), "-i", "pipe:0");
  }
  args.push(...params.audioGraph.inputArgs);
  const trans = buildShotTransitionFilter(params.timeline, "[0:v]");
  const filters: string[] = [...trans.filterParts];
  let finalVideoLabel = trans.videoOutLabel;
  if (params.hasOverlays) {
    // Text is blended in RGB, and the result goes back to BT.709 like the Step 2 video. Without accurate
    // rounding, FFmpeg's fast path on ARM darkens the picture.
    filters.push(
      `${finalVideoLabel}scale=in_color_matrix=bt709:in_range=tv:flags=accurate_rnd+full_chroma_int,format=gbrp[v_rgb]`,
      `[v_rgb][1:v]overlay=0:0:shortest=1:format=gbrp,${BT709_FILTER}[v_out]`,
    );
  } else {
    // Already BT.709; transitions can drop the tags.
    filters.push(`${finalVideoLabel}format=yuv420p,setparams=colorspace=bt709:color_primaries=bt709:color_trc=bt709:range=tv[v_out]`);
  }
  finalVideoLabel = "[v_out]";
  filters.push(...params.audioGraph.filterParts);
  args.push(
    "-filter_complex", filters.join(";"),
    "-map", finalVideoLabel,
    "-c:v", "libx264", "-preset", params.runtime.videoPreset, "-crf", String(params.runtime.videoCrf),
    "-pix_fmt", "yuv420p", "-movflags", "+faststart",
  );
  if (params.audioGraph.mapAudioLabel) {
    args.push("-map", params.audioGraph.mapAudioLabel, "-c:a", "aac", "-b:a", "192k");
  }
  args.push(params.outputPath);
  return args;
}

function* overlayFrames(timeline: NormalizedTimeline, overlaySession: OverlaySession, firstFrame: number): Generator<Uint8Array> {
  const emptyFrame = Buffer.alloc(timeline.resolution.width * timeline.resolution.height * 4);
  for (let f = 0; f < timeline.outputTotalFrames; f++) {
    yield overlaySession.renderFrameRgba((firstFrame + f) / timeline.fps) ?? emptyFrame;
  }
}

/**
 * Runs Step 3 in a single FFmpeg pass directly on top of a Step 2 MP4 file:
 * - Fast path (`-c:v copy`) when only audio mixing/remuxing is needed
 * - Full single-pass `xfade` + live RGBA overlay pipe + 3-track audio mix with zero temp PNGs
 */
export async function runStep3FromStep2File(params: Step3FromFileParams): Promise<Step3RunResult> {
  const t0 = performance.now();
  const hasOverlays = params.timeline.overlays.length > 0 || params.timeline.edgeScrims.length > 0;
  const hasCrossfade = params.timeline.shots.some(
    (shot) => shot.transitionIn.type !== "cut" && shot.transitionIn.overlapFrames > 0,
  );
  const baseAudioIdx = hasOverlays ? 2 : 1;
  const audioGraph = buildAudioFilterGraph({
    outputDurationSec: params.timeline.outputDurationSec,
    ...(params.clipAudioSource ? { clipAudioSource: params.clipAudioSource } : {}),
    ...(params.timeline.audio ? { audioConfig: params.timeline.audio } : {}),
    baseInputIndex: baseAudioIdx,
  });
  if (!hasOverlays && !hasCrossfade) {
    await withJoinedVideos(params.step2VideoPath, (input) => runAudioOnlyCopyStep3(input, params.outputPath, audioGraph));
    return { step3Applied: hasStep3Work(params.timeline), step3Ms: performance.now() - t0 };
  }
  const overlaySession = hasOverlays
    ? await createOverlaySession({
        width: params.timeline.resolution.width,
        height: params.timeline.resolution.height,
        overlays: params.timeline.overlays,
        edgeScrims: params.timeline.edgeScrims,
        layoutSafeZone: params.timeline.safeZone,
      })
    : null;
  await withJoinedVideos(params.step2VideoPath, async (videoInput) => {
  const args = buildStep3FullArgs({
    videoInput,
    outputPath: params.outputPath,
    timeline: params.timeline,
    hasOverlays,
    runtime: params.runtime,
    audioGraph,
  });
  const { width, height } = params.timeline.resolution;
  await runFfmpeg(args, "Step 3", {
    ...(overlaySession ? { frames: overlayFrames(params.timeline, overlaySession, params.firstFrame ?? 0) } : {}),
    stallMs: encodeStallMs(width, height),
  });
  });
  return { step3Applied: true, step3Ms: performance.now() - t0 };
}

function blendRgb24Linear(fromFrame: Uint8Array, toFrame: Uint8Array, weightTo: number): Uint8Array {
  const out = new Uint8Array(fromFrame.byteLength);
  const weightFrom = 1 - weightTo;
  for (let i = 0; i < fromFrame.byteLength; i++) {
    out[i] = Math.round(fromFrame[i]! * weightFrom + toFrame[i]! * weightTo);
  }
  return out;
}

function applyInlineCrossfadeAndOverlay(
  shotIndex: number,
  localFrameIndex: number,
  rgb24: Uint8Array,
  inOverlap: number,
  tailBuffers: Map<number, Uint8Array[]>,
  overlaySession: OverlaySession | null,
  timeSec: number,
): Uint8Array {
  let frameRgb = rgb24;
  if (inOverlap > 0 && localFrameIndex < inOverlap) {
    const prevTail = tailBuffers.get(shotIndex - 1)?.[localFrameIndex];
    if (prevTail) frameRgb = blendRgb24Linear(prevTail, rgb24, (localFrameIndex + 1) / (inOverlap + 1));
    if (localFrameIndex === inOverlap - 1) tailBuffers.delete(shotIndex - 1);
  }
  const overlayRgba = overlaySession?.renderFrameRgba(timeSec);
  if (overlayRgba) {
    if (frameRgb === rgb24) frameRgb = Uint8Array.from(rgb24);
    blendRgbaOverRgb24(frameRgb, overlayRgba);
  }
  return frameRgb;
}

/**
 * In-memory Step 3 compositor used when `enableStep2Cache === false`:
 * handles crossfade tail buffering and live Canvas RGBA alpha blending before piping to FFmpeg.
 */
export async function createInlineStep3Compositor(params: {
  timeline: NormalizedTimeline;
  encoder: VideoEncoderPipe;
}): Promise<InlineStep3Compositor> {
  const overlaySession = params.timeline.overlays.length > 0 || params.timeline.edgeScrims.length > 0
    ? await createOverlaySession({ width: params.timeline.resolution.width, height: params.timeline.resolution.height, overlays: params.timeline.overlays, edgeScrims: params.timeline.edgeScrims, layoutSafeZone: params.timeline.safeZone })
    : null;
  const tailBuffers = new Map<number, Uint8Array[]>();
  let outputFramesWritten = 0;
  return {
    get outputFramesWritten(): number {
      return outputFramesWritten;
    },
    async pushShotFrame(shotIndex: number, localFrameIndex: number, rgb24: Uint8Array): Promise<void> {
      const shot = params.timeline.shots[shotIndex]!;
      const nextOverlap = params.timeline.shots[shotIndex + 1]?.transitionIn.type !== "cut" ? (params.timeline.shots[shotIndex + 1]?.transitionIn.overlapFrames ?? 0) : 0;
      if (nextOverlap > 0 && localFrameIndex >= shot.frameCount - nextOverlap) {
        const list = tailBuffers.get(shotIndex) ?? [];
        list.push(Uint8Array.from(rgb24));
        tailBuffers.set(shotIndex, list);
        return;
      }
      const inOverlap = shot.transitionIn.type !== "cut" ? shot.transitionIn.overlapFrames : 0;
      const frameRgb = applyInlineCrossfadeAndOverlay(shotIndex, localFrameIndex, rgb24, inOverlap, tailBuffers, overlaySession, outputFramesWritten / params.timeline.fps);
      await params.encoder.writeFrame(frameRgb);
      outputFramesWritten += 1;
    },
  };
}
