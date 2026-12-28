import { execFile, spawn, type ChildProcess } from "node:child_process";
import path from "node:path";
import { promisify } from "node:util";
import {
  buildAudioFilterGraph,
  measureAudioLoudnormPass1,
  type AudioFilterGraphResult,
  type FootageAudioSource,
} from "./audio.js";
import type { Step2ContextSidecar } from "./cache.js";
import type { RuntimeConfig } from "./config.js";
import {
  openRawVideoReadPipe,
  openScreenDecodePipe,
  openVideoEncodePipe,
  type DecodedFrameStream,
  type MediaInfo,
  type VideoEncoderPipe,
} from "./media.js";
import {
  blendRgbaOverRgb24,
  createOverlaySession,
  type OverlaySession,
  type ShotDeviceBoundsWindow,
  type ShotEdgeScrimWindow,
} from "./overlay.js";
import type { OverlayScreenContext } from "./popout.js";
import type { NormalizedTimeline, ResolvedTransition, ScreenPatchRectConfig, ShotTransitionType } from "./schema.js";
import {
  blendExtraTransitionRgb24,
  isCustomTransitionType,
  isExtraTransitionType,
  renderCustomTransitionFrame,
  type CustomTransitionConfig,
  type ExtraTransitionConfig,
} from "./transitions.js";

type ScreenAwareOverlayRenderFn = (
  timeSec: number,
  screenContexts?: readonly OverlayScreenContext[],
) => Uint8Array | null;

function bindScreenAwareOverlayRender(session: OverlaySession | null): ScreenAwareOverlayRenderFn | null {
  if (!session) return null;
  const renderFn: ScreenAwareOverlayRenderFn = session.renderFrameRgba.bind(session);
  return renderFn;
}

function toCustomTransitionConfig(transition: ResolvedTransition): CustomTransitionConfig | null {
  if (!isCustomTransitionType(transition.type)) return null;
  return {
    type: transition.type,
    ...(transition.shape !== undefined ? { shape: transition.shape } : {}),
    ...(transition.svgPath !== undefined ? { svgPath: transition.svgPath } : {}),
    ...(transition.colorRgb !== undefined ? { colorRgb: transition.colorRgb } : {}),
    ...(transition.accentRgb !== undefined ? { accentRgb: transition.accentRgb } : {}),
    ...(transition.centerX !== undefined ? { centerX: transition.centerX } : {}),
    ...(transition.centerY !== undefined ? { centerY: transition.centerY } : {}),
    ...(transition.direction !== undefined ? { direction: transition.direction } : {}),
    ...(transition.iconStyle !== undefined ? { iconStyle: transition.iconStyle } : {}),
    ...(transition.portalStyle !== undefined ? { portalStyle: transition.portalStyle } : {}),
    ...(transition.ringWidthPx !== undefined ? { ringWidthPx: transition.ringWidthPx } : {}),
  };
}

function toExtraTransitionConfig(transition: ResolvedTransition): ExtraTransitionConfig | null {
  if (!isExtraTransitionType(transition.type)) return null;
  const resolvedColorRgb =
    transition.type === "split_curtain_h" || transition.type === "split_curtain_v"
      ? (transition.seamRgb ?? transition.colorRgb)
      : transition.type === "light_sweep"
        ? (transition.lightColorRgb ?? transition.colorRgb)
        : (transition.colorRgb ?? transition.seamRgb ?? transition.lightColorRgb);
  const resolvedBloomIntensity = transition.intensity ?? transition.bloomIntensity;
  const resolvedSweepWidth = transition.smearRatio ?? transition.sweepWidthRatio;
  const resolvedRecedeDim = transition.dimStrength ?? transition.recedeDim;
  const resolvedRecedeScaleDelta = transition.pushScale ?? transition.recedeScaleDelta;
  return {
    type: transition.type,
    ...(transition.angleDeg !== undefined ? { angleDeg: transition.angleDeg } : {}),
    ...(resolvedColorRgb !== undefined ? { colorRgb: resolvedColorRgb } : {}),
    ...(transition.accentRgb !== undefined ? { accentRgb: transition.accentRgb } : {}),
    ...(transition.bandWidthPx !== undefined ? { bandWidthPx: transition.bandWidthPx } : {}),
    ...(transition.seamWidthPx !== undefined ? { seamWidthPx: transition.seamWidthPx } : {}),
    ...(transition.featherPx !== undefined ? { featherPx: transition.featherPx } : {}),
    ...(transition.direction !== undefined ? { direction: transition.direction } : {}),
    ...(resolvedBloomIntensity !== undefined ? { bloomIntensity: resolvedBloomIntensity } : {}),
    ...(resolvedSweepWidth !== undefined ? { sweepWidthRatio: resolvedSweepWidth } : {}),
    ...(resolvedRecedeDim !== undefined ? { recedeDim: resolvedRecedeDim } : {}),
    ...(resolvedRecedeScaleDelta !== undefined ? { recedeScaleDelta: resolvedRecedeScaleDelta } : {}),
  };
}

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

const execFileAsync = promisify(execFile);

export interface Step3FromFileParams {
  step2VideoPath: string;
  outputPath: string;
  timeline: NormalizedTimeline;
  clipAudioSource?: { path: string; startSec: number };
  footageAudioSources?: FootageAudioSource[];
  runtime: Pick<RuntimeConfig, "videoCrf" | "videoPreset">;
  screenContextSidecar?: Step2ContextSidecar;
  mediaInfoByPath?: Map<string, MediaInfo>;
  applyScreenPatchRects?: (
    rgb24: Buffer,
    width: number,
    height: number,
    rects: readonly ScreenPatchRectConfig[],
  ) => Buffer;
  onWarning?: (message: string) => void;
}

export interface Step3RunResult {
  step3Applied: boolean;
  step3Ms: number;
}

export interface InlineStep3Compositor {
  pushShotFrame(
    shotIndex: number,
    localFrameIndex: number,
    rgb24: Uint8Array,
    screenContexts?: readonly OverlayScreenContext[],
    mutableRgb24?: boolean,
  ): Promise<void>;
  readonly outputFramesWritten: number;
}

function step3HasScreenAwareOverlays(timeline: NormalizedTimeline): boolean {
  return timeline.overlays.some(
    (overlay) =>
      overlay.kind === "ui_popout" ||
      overlay.kind === "lens_magnifier" ||
      overlay.kind === "route_trace" ||
      (overlay.kind === "callout_pointer" && overlay.calloutPointer?.targetUv !== undefined) ||
      overlay.screenUv !== undefined,
  );
}

function shotNeedsLiveScreenRgb(timeline: NormalizedTimeline, shotId: string): boolean {
  return timeline.overlays.some(
    (overlay) =>
      (overlay.shotId === undefined || overlay.shotId === shotId) &&
      (overlay.kind === "ui_popout" || overlay.kind === "lens_magnifier"),
  );
}

function timelineHasEdgeScrims(timeline: NormalizedTimeline): boolean {
  return timeline.edgeScrims.length > 0 || timeline.shots.some((shot) => shot.edgeScrims.length > 0);
}

export function buildShotEdgeScrimWindows(timeline: NormalizedTimeline): ShotEdgeScrimWindow[] {
  const safeFps = Math.max(1, timeline.fps);
  return timeline.shots.map((shot, idx) => {
    const nextShot = timeline.shots[idx + 1];
    return {
      startSec: shot.outputStartFrame / safeFps,
      endSec: nextShot ? nextShot.outputStartFrame / safeFps : timeline.outputDurationSec,
      edgeScrims: shot.edgeScrims,
    };
  });
}

export function hasStep3Work(timeline: NormalizedTimeline): boolean {
  if (timeline.overlays.length > 0 || timelineHasEdgeScrims(timeline)) return true;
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
  const tbAndFps = `settb=1/${timeline.fps},fps=${timeline.fps}`;
  for (const shot of timeline.shots) {
    const endFrame = shot.startFrame + shot.frameCount;
    filterParts.push(
      `[s_in_${shot.shotIndex}]trim=start_frame=${shot.startFrame}:end_frame=${endFrame},setpts=PTS-STARTPTS,${tbAndFps}[s_seg_${shot.shotIndex}]`,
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
        `${currentLabel}[s_seg_${i}]xfade=transition=${xfadeName}:duration=${overlapSec.toFixed(6)}:offset=${offsetSec.toFixed(6)},${tbAndFps}${outLabel}`,
      );
      currentDurSec = offsetSec + shot.frameCount / timeline.fps;
    } else {
      filterParts.push(`${currentLabel}[s_seg_${i}]concat=n=2:v=1:a=0,${tbAndFps}${outLabel}`);
      currentDurSec += shot.frameCount / timeline.fps;
    }
    currentLabel = outLabel;
  }
  return { filterParts, videoOutLabel: currentLabel, hasCrossfade: true };
}

async function runAudioOnlyCopyStep3(
  step2VideoPath: string,
  outputPath: string,
  audioGraph: AudioFilterGraphResult,
): Promise<void> {
  const args: string[] = ["-y", "-v", "error", "-i", step2VideoPath, ...audioGraph.inputArgs];
  if (audioGraph.filterParts.length > 0) {
    args.push("-filter_complex", audioGraph.filterParts.join(";"));
  }
  args.push("-map", "0:v:0", "-c:v", "copy");
  if (audioGraph.mapAudioLabel) {
    args.push("-map", audioGraph.mapAudioLabel, "-c:a", "aac", "-b:a", "192k", "-shortest");
  }
  args.push("-movflags", "+faststart", outputPath);
  await execFileAsync("ffmpeg", args, { maxBuffer: 8 * 1024 * 1024 });
}

function buildStep3FullArgs(params: {
  step2VideoPath: string;
  outputPath: string;
  timeline: NormalizedTimeline;
  hasOverlays: boolean;
  runtime: Pick<RuntimeConfig, "videoCrf" | "videoPreset">;
  audioGraph: AudioFilterGraphResult;
}): string[] {
  const { width, height } = params.timeline.resolution;
  const args: string[] = ["-y", "-v", "error", "-i", params.step2VideoPath];
  if (params.hasOverlays) {
    args.push("-f", "rawvideo", "-pix_fmt", "rgba", "-s", `${width}x${height}`, "-r", String(params.timeline.fps), "-i", "pipe:0");
  }
  args.push(...params.audioGraph.inputArgs);
  const trans = buildShotTransitionFilter(params.timeline, "[0:v]");
  const filters: string[] = [...trans.filterParts];
  let finalVideoLabel = trans.videoOutLabel;
  if (params.hasOverlays) {
    filters.push(`${finalVideoLabel}[1:v]overlay=0:0:shortest=1,format=yuv420p[v_out]`);
    finalVideoLabel = "[v_out]";
  } else {
    filters.push(`${finalVideoLabel}format=yuv420p[v_out]`);
    finalVideoLabel = "[v_out]";
  }
  filters.push(...params.audioGraph.filterParts);
  args.push(
    "-filter_complex", filters.join(";"),
    "-map", finalVideoLabel,
    "-c:v", "libx264", "-preset", params.runtime.videoPreset, "-crf", String(params.runtime.videoCrf),
    "-pix_fmt", "yuv420p", "-movflags", "+faststart",
  );
  if (params.audioGraph.mapAudioLabel) {
    args.push("-map", params.audioGraph.mapAudioLabel, "-c:a", "aac", "-b:a", "192k", "-shortest");
  }
  args.push(params.outputPath);
  return args;
}

async function waitPipeDrain(proc: ChildProcess, getErr: () => Error | null): Promise<void> {
  const stdin = proc.stdin;
  if (!stdin) throw new Error("Step 3 FFmpeg stdin unavailable");
  await new Promise<void>((resolve, reject) => {
    const onDrain = (): void => {
      cleanup();
      resolve();
    };
    const onFail = (err?: Error): void => {
      cleanup();
      reject(err ?? getErr() ?? new Error("Step 3 FFmpeg exited before draining overlay pipe"));
    };
    const onClose = (): void => onFail();
    const cleanup = (): void => {
      stdin.off("drain", onDrain);
      stdin.off("error", onFail);
      proc.off("close", onClose);
    };
    stdin.once("drain", onDrain);
    stdin.once("error", onFail);
    proc.once("close", onClose);
  });
}

function spawnStep3Process(args: string[], hasPipe: boolean): {
  proc: ChildProcess;
  getError: () => Error | null;
  markAborted: () => void;
  done: Promise<void>;
} {
  const proc = spawn("ffmpeg", args, { stdio: [hasPipe ? "pipe" : "ignore", "ignore", "pipe"] });
  let stderrBuf = "";
  let procError: Error | null = null;
  let aborted = false;
  proc.stderr?.on("data", (chunk: Buffer) => {
    stderrBuf += chunk.toString("utf8");
  });
  proc.stdin?.on("error", (err) => {
    if (!aborted) procError = err;
  });
  const done = new Promise<void>((resolve, reject) => {
    proc.on("error", (err) => {
      procError = err;
      if (aborted) resolve();
      else reject(err);
    });
    proc.on("close", (code) => {
      if (aborted || code === 0) resolve();
      else reject(new Error(`Step 3 FFmpeg failed (code ${code}): ${stderrBuf.trim()}`));
    });
  });
  return { proc, getError: () => procError, markAborted: () => { aborted = true; }, done };
}

async function streamOverlaysToStep3Process(
  args: string[],
  timeline: NormalizedTimeline,
  overlaySession: OverlaySession | null,
): Promise<void> {
  const { proc, getError, markAborted, done } = spawnStep3Process(args, Boolean(overlaySession));
  if (!overlaySession) {
    await done;
    return;
  }
  const emptyFrame = Buffer.alloc(timeline.resolution.width * timeline.resolution.height * 4);
  try {
    for (let f = 0; f < timeline.outputTotalFrames; f++) {
      if (getError()) throw getError();
      const rgba = overlaySession.renderFrameRgba(f / timeline.fps) ?? emptyFrame;
      if (proc.stdin && !proc.stdin.write(rgba)) {
        await waitPipeDrain(proc, getError);
      }
    }
    proc.stdin?.end();
    await done;
  } catch (err) {
    markAborted();
    proc.stdin?.destroy();
    proc.kill();
    await done;
    throw err;
  }
}

function buildShotDeviceBoundsFromSidecar(
  timeline: NormalizedTimeline,
  sidecar: Step2ContextSidecar | undefined,
): ShotDeviceBoundsWindow[] | undefined {
  if (!sidecar || sidecar.shots.length === 0) return undefined;
  const safeFps = Math.max(1, timeline.fps);
  const windows: ShotDeviceBoundsWindow[] = [];
  for (const s of sidecar.shots) {
    if (!s.deviceBbox) continue;
    const shot = timeline.shots[s.shotIndex];
    if (!shot) continue;
    const nextShot = timeline.shots[s.shotIndex + 1];
    windows.push({
      startSec: shot.outputStartFrame / safeFps,
      endSec: nextShot ? nextShot.outputStartFrame / safeFps : timeline.outputDurationSec,
      deviceBbox: s.deviceBbox,
      ...(s.screenBbox ? { screenBbox: s.screenBbox } : {}),
    });
  }
  return windows.length > 0 ? windows : undefined;
}

async function runStep3StreamingCustomTransitions(params: {
  step2VideoPath: string;
  outputPath: string;
  timeline: NormalizedTimeline;
  runtime: Pick<RuntimeConfig, "videoCrf" | "videoPreset">;
  audioGraph: AudioFilterGraphResult;
  screenContextSidecar?: Step2ContextSidecar;
  shotDeviceBounds?: readonly ShotDeviceBoundsWindow[];
  mediaInfoByPath?: Map<string, MediaInfo>;
  applyScreenPatchRects?: (
    rgb24: Buffer,
    width: number,
    height: number,
    rects: readonly ScreenPatchRectConfig[],
  ) => Buffer;
}): Promise<void> {
  const { width, height } = params.timeline.resolution;
  const decoder = openRawVideoReadPipe(params.step2VideoPath, width, height, params.timeline.fps, {
    skipScale: true,
  });
  const encoder = openVideoEncodePipe({
    outputPath: params.outputPath,
    width,
    height,
    fps: params.timeline.fps,
    crf: params.runtime.videoCrf,
    preset: params.runtime.videoPreset,
    ...(params.audioGraph.mapAudioLabel
      ? {
          extraAudioInputArgs: params.audioGraph.inputArgs,
          audioFilterParts: params.audioGraph.filterParts,
          audioMapLabel: params.audioGraph.mapAudioLabel,
        }
      : {}),
  });
  const sidecarByShot = new Map(
    (params.screenContextSidecar?.shots ?? []).map((s) => [s.shotIndex, s.devices]),
  );
  try {
    const resolvedBounds =
      params.shotDeviceBounds ?? buildShotDeviceBoundsFromSidecar(params.timeline, params.screenContextSidecar);
    const compositor = await createInlineStep3Compositor({
      timeline: params.timeline,
      encoder,
      ...(resolvedBounds ? { shotDeviceBounds: resolvedBounds } : {}),
    });
    for (const shot of params.timeline.shots) {
      const sidecarDevices = sidecarByShot.get(shot.shotIndex);
      const needsLiveRgb = Boolean(sidecarDevices) && shotNeedsLiveScreenRgb(params.timeline, shot.id);
      const liveDecoders: Array<{
        decoder: DecodedFrameStream | null;
        lastFrame?: Buffer | undefined;
        holdEndFrame: boolean;
        isStaticImage: boolean;
        patchRects: readonly ScreenPatchRectConfig[];
        w: number;
        h: number;
      }> = [];
      if (sidecarDevices && needsLiveRgb) {
        for (let dIdx = 0; dIdx < shot.devices.length; dIdx++) {
          const dev = shot.devices[dIdx]!;
          const scDev = sidecarDevices[dIdx];
          if (dev.screenSegment && scDev && scDev.screenDecodeW > 0 && scDev.screenDecodeH > 0) {
            const mediaInfo = params.mediaInfoByPath?.get(path.resolve(dev.screenSegment.path));
            const isStaticImage = Boolean(mediaInfo?.isImage);
            const dec = openScreenDecodePipe(
              dev.screenSegment.path,
              params.timeline.fps,
              scDev.screenDecodeW,
              scDev.screenDecodeH,
              isStaticImage
                ? { startSec: 0, playbackRate: 1 }
                : {
                    startSec: dev.screenSegment.startSec,
                    ...(dev.screenSegment.endSec !== undefined ? { endSec: dev.screenSegment.endSec } : {}),
                    playbackRate: dev.screenSegment.playbackRate,
                  },
            );
            if (isStaticImage) {
              try {
                const rawImg = await dec.nextFrame();
                const patchedImg =
                  rawImg && dev.screenPatchRects.length > 0 && params.applyScreenPatchRects
                    ? params.applyScreenPatchRects(rawImg, scDev.screenDecodeW, scDev.screenDecodeH, dev.screenPatchRects)
                    : rawImg ?? undefined;
                liveDecoders.push({
                  decoder: null,
                  lastFrame: patchedImg,
                  holdEndFrame: true,
                  isStaticImage: true,
                  patchRects: dev.screenPatchRects,
                  w: scDev.screenDecodeW,
                  h: scDev.screenDecodeH,
                });
              } finally {
                await dec.close();
              }
            } else {
              liveDecoders.push({
                decoder: dec,
                holdEndFrame: dev.screenSegment.holdEndFrame !== false,
                isStaticImage: false,
                patchRects: dev.screenPatchRects,
                w: scDev.screenDecodeW,
                h: scDev.screenDecodeH,
              });
            }
          } else {
            liveDecoders.push({
              decoder: null,
              holdEndFrame: true,
              isStaticImage: false,
              patchRects: [],
              w: 0,
              h: 0,
            });
          }
        }
      }
      try {
        for (let lf = 0; lf < shot.frameCount; lf++) {
          const frameRgb = await decoder.nextFrame();
          if (!frameRgb) {
            throw new Error(
              `Step 2 video "${params.step2VideoPath}" ended early at shot "${shot.id}" frame ${lf}/${shot.frameCount}`,
            );
          }
          let screenContexts: OverlayScreenContext[] | undefined;
          if (sidecarDevices && sidecarDevices.length > 0) {
            screenContexts = [];
            for (let dIdx = 0; dIdx < sidecarDevices.length; dIdx++) {
              const scDev = sidecarDevices[dIdx]!;
              const meta = scDev.frames[lf];
              let screenRgb: Uint8Array | undefined;
              let screenW = 0;
              let screenH = 0;
              const live = liveDecoders[dIdx];
              if (live?.decoder) {
                const nextRaw = await live.decoder.nextFrame();
                if (nextRaw) {
                  live.lastFrame =
                    live.patchRects.length > 0 && params.applyScreenPatchRects
                      ? params.applyScreenPatchRects(nextRaw, live.w, live.h, live.patchRects)
                      : nextRaw;
                } else if (!live.holdEndFrame) {
                  live.lastFrame = undefined;
                }
              }
              if (live?.lastFrame) {
                screenRgb = live.lastFrame;
                screenW = live.w;
                screenH = live.h;
              }
              screenContexts.push({
                deviceId: scDev.deviceId,
                homographyPxToUv: meta?.h ?? [],
                visible: Boolean(meta?.visible),
                ...(Array.isArray(meta?.m) && meta.m.length === 9 ? { screenToPxClip: meta.m } : {}),
                ...(Array.isArray(meta?.n) && meta.n.length === 3 ? { normalPxClip: meta.n } : {}),
                ...(screenRgb ? { screenRgb } : {}),
                screenWidth: screenW,
                screenHeight: screenH,
              });
            }
          }
          await compositor.pushShotFrame(shot.shotIndex, lf, frameRgb, screenContexts, true);
        }
      } finally {
        for (const live of liveDecoders) {
          if (live.decoder) await live.decoder.close();
        }
      }
    }
    if (compositor.outputFramesWritten !== params.timeline.outputTotalFrames) {
      throw new Error(
        `Step 3 custom transition output frame count mismatch: wrote ${compositor.outputFramesWritten}, expected ${params.timeline.outputTotalFrames}`,
      );
    }
    await encoder.finish();
  } catch (err) {
    await encoder.abort();
    throw err;
  } finally {
    await decoder.close();
  }
}

/**
 * Runs Step 3 in a single pass directly on top of a Step 2 MP4 file:
 * - Fast path (`-c:v copy`) when only audio mixing/remuxing is needed
 * - Native FFmpeg `xfade` + live RGBA overlay pipe when no custom transitions are configured
 * - Streaming in-memory RGB24 custom transition + overlay compositor when any shot uses a
 *   custom v3 transition (`shape_portal`, `circle_iris_out`, `circle_iris_in`, `whip_zoom`, `whip_pan`)
 * with zero temporary PNGs written to disk.
 */
export async function runStep3FromStep2File(params: Step3FromFileParams): Promise<Step3RunResult> {
  const t0 = performance.now();
  const hasOverlays = params.timeline.overlays.length > 0 || timelineHasEdgeScrims(params.timeline);
  const hasTransitions = params.timeline.shots.some(
    (shot) => shot.transitionIn.type !== "cut" && shot.transitionIn.overlapFrames > 0,
  );
  const hasCustomTransitions = params.timeline.shots.some(
    (shot) =>
      (isCustomTransitionType(shot.transitionIn.type) || isExtraTransitionType(shot.transitionIn.type)) &&
      shot.transitionIn.overlapFrames > 0,
  );
  const hasPreTransitionOverlays = params.timeline.overlays.some(
    (overlay) => overlay.clipToShotTransition === true && overlay.shotId !== undefined,
  );
  const hasScreenAware = step3HasScreenAwareOverlays(params.timeline);
  const footageAudioOpt =
    params.footageAudioSources && params.footageAudioSources.length > 0
      ? { footageAudioSources: params.footageAudioSources }
      : {};
  const loudnormMeasured = params.timeline.audio?.normalizeLoudness
    ? await measureAudioLoudnormPass1({
        outputDurationSec: params.timeline.outputDurationSec,
        ...(params.clipAudioSource ? { clipAudioSource: params.clipAudioSource } : {}),
        ...(params.timeline.audio ? { audioConfig: params.timeline.audio } : {}),
        ...footageAudioOpt,
        ...(params.onWarning ? { onWarning: params.onWarning } : {}),
      })
    : null;
  const loudnormOpt = loudnormMeasured ? { loudnormMeasured } : {};
  const shotDeviceBounds = buildShotDeviceBoundsFromSidecar(params.timeline, params.screenContextSidecar);

  if (!hasOverlays && !hasTransitions) {
    const audioGraph = buildAudioFilterGraph({
      outputDurationSec: params.timeline.outputDurationSec,
      ...(params.clipAudioSource ? { clipAudioSource: params.clipAudioSource } : {}),
      ...(params.timeline.audio ? { audioConfig: params.timeline.audio } : {}),
      ...footageAudioOpt,
      ...loudnormOpt,
      baseInputIndex: 1,
    });
    await runAudioOnlyCopyStep3(params.step2VideoPath, params.outputPath, audioGraph);
    return {
      step3Applied: hasStep3Work(params.timeline) || audioGraph.activeTracks.length > 0,
      step3Ms: performance.now() - t0,
    };
  }

  if (hasCustomTransitions || (hasTransitions && hasPreTransitionOverlays) || hasScreenAware) {
    const audioGraph = buildAudioFilterGraph({
      outputDurationSec: params.timeline.outputDurationSec,
      ...(params.clipAudioSource ? { clipAudioSource: params.clipAudioSource } : {}),
      ...(params.timeline.audio ? { audioConfig: params.timeline.audio } : {}),
      ...footageAudioOpt,
      ...loudnormOpt,
      baseInputIndex: 1,
    });
    await runStep3StreamingCustomTransitions({
      step2VideoPath: params.step2VideoPath,
      outputPath: params.outputPath,
      timeline: params.timeline,
      runtime: params.runtime,
      audioGraph,
      ...(params.screenContextSidecar ? { screenContextSidecar: params.screenContextSidecar } : {}),
      ...(shotDeviceBounds ? { shotDeviceBounds } : {}),
      ...(params.mediaInfoByPath ? { mediaInfoByPath: params.mediaInfoByPath } : {}),
      ...(params.applyScreenPatchRects ? { applyScreenPatchRects: params.applyScreenPatchRects } : {}),
    });
    return { step3Applied: true, step3Ms: performance.now() - t0 };
  }

  const baseAudioIdx = hasOverlays ? 2 : 1;
  const audioGraph = buildAudioFilterGraph({
    outputDurationSec: params.timeline.outputDurationSec,
    ...(params.clipAudioSource ? { clipAudioSource: params.clipAudioSource } : {}),
    ...(params.timeline.audio ? { audioConfig: params.timeline.audio } : {}),
    ...footageAudioOpt,
    ...loudnormOpt,
    baseInputIndex: baseAudioIdx,
  });
  const overlaySession = hasOverlays
    ? await createOverlaySession({
        width: params.timeline.resolution.width,
        height: params.timeline.resolution.height,
        overlays: params.timeline.overlays,
        edgeScrims: params.timeline.edgeScrims,
        shotEdgeScrims: buildShotEdgeScrimWindows(params.timeline),
        ...(shotDeviceBounds ? { shotDeviceBounds } : {}),
        layoutSafeZone: params.timeline.safeZone,
      })
    : null;
  const args = buildStep3FullArgs({
    step2VideoPath: params.step2VideoPath,
    outputPath: params.outputPath,
    timeline: params.timeline,
    hasOverlays,
    runtime: params.runtime,
    audioGraph,
  });
  await streamOverlaysToStep3Process(args, params.timeline, overlaySession);
  return { step3Applied: true, step3Ms: performance.now() - t0 };
}

function clamp01(value: number): number {
  return value <= 0 ? 0 : value >= 1 ? 1 : value;
}

function blendRgb24Linear(fromFrame: Uint8Array, toFrame: Uint8Array, weightTo: number): Uint8Array {
  const out = new Uint8Array(fromFrame.byteLength);
  const weightFrom = 1 - weightTo;
  for (let i = 0; i < fromFrame.byteLength; i++) {
    out[i] = Math.round(fromFrame[i]! * weightFrom + toFrame[i]! * weightTo);
  }
  return out;
}

function renderBuiltinInMemoryTransition(
  fromFrame: Uint8Array,
  toFrame: Uint8Array,
  width: number,
  height: number,
  progress: number,
  type: ShotTransitionType,
): Uint8Array {
  const p = clamp01(progress);
  if (type === "crossfade") {
    return blendRgb24Linear(fromFrame, toFrame, p);
  }
  const out = new Uint8Array(fromFrame.byteLength);
  const rowBytes = width * 3;
  if (type === "slide_up") {
    const splitY = Math.max(0, Math.min(height, Math.round((1 - p) * height)));
    for (let y = 0; y < height; y++) {
      const dstOff = y * rowBytes;
      if (y < splitY) {
        out.set(fromFrame.subarray(dstOff, dstOff + rowBytes), dstOff);
      } else {
        const srcOff = (y - splitY) * rowBytes;
        out.set(toFrame.subarray(srcOff, srcOff + rowBytes), dstOff);
      }
    }
    return out;
  }
  if (type === "slide_down") {
    const splitY = Math.max(0, Math.min(height, Math.round(p * height)));
    for (let y = 0; y < height; y++) {
      const dstOff = y * rowBytes;
      if (y < splitY) {
        const srcOff = (height - splitY + y) * rowBytes;
        out.set(toFrame.subarray(srcOff, srcOff + rowBytes), dstOff);
      } else {
        out.set(fromFrame.subarray(dstOff, dstOff + rowBytes), dstOff);
      }
    }
    return out;
  }
  if (type === "smooth_left" || type === "smooth_right") {
    const fw = Math.max(4, Math.round(width * 0.12));
    const edgeX = type === "smooth_left" ? (1 - p) * (width + fw) - fw : p * (width + fw);
    const invFw = 1 / fw;
    for (let y = 0; y < height; y++) {
      const rowOff = y * rowBytes;
      for (let x = 0; x < width; x++) {
        const wTo = type === "smooth_left" ? clamp01((x - edgeX) * invFw) : clamp01((edgeX - x) * invFw);
        const wFrom = 1 - wTo;
        const off = rowOff + x * 3;
        out[off] = Math.round(fromFrame[off]! * wFrom + toFrame[off]! * wTo);
        out[off + 1] = Math.round(fromFrame[off + 1]! * wFrom + toFrame[off + 1]! * wTo);
        out[off + 2] = Math.round(fromFrame[off + 2]! * wFrom + toFrame[off + 2]! * wTo);
      }
    }
    return out;
  }
  if (type === "zoom_in") {
    const invZoom = 1 / (1 + 0.5 * p);
    const cx = (width - 1) * 0.5;
    const cy = (height - 1) * 0.5;
    const wFrom = 1 - p;
    for (let y = 0; y < height; y++) {
      const sy = Math.max(0, Math.min(height - 1, Math.round(cy + (y - cy) * invZoom)));
      const srcRow = sy * rowBytes;
      const dstRow = y * rowBytes;
      for (let x = 0; x < width; x++) {
        const sx = Math.max(0, Math.min(width - 1, Math.round(cx + (x - cx) * invZoom)));
        const sOff = srcRow + sx * 3;
        const dOff = dstRow + x * 3;
        out[dOff] = Math.round(fromFrame[sOff]! * wFrom + toFrame[dOff]! * p);
        out[dOff + 1] = Math.round(fromFrame[sOff + 1]! * wFrom + toFrame[dOff + 1]! * p);
        out[dOff + 2] = Math.round(fromFrame[sOff + 2]! * wFrom + toFrame[dOff + 2]! * p);
      }
    }
    return out;
  }
  return blendRgb24Linear(fromFrame, toFrame, p);
}

interface BufferedTailFrame {
  rgb24: Uint8Array;
  screenContexts?: readonly OverlayScreenContext[];
}

function renderInMemoryTransitionFrame(params: {
  fromRgb24: Uint8Array;
  toRgb24: Uint8Array;
  width: number;
  height: number;
  progress: number;
  transition: ResolvedTransition;
}): Uint8Array {
  const customCfg = toCustomTransitionConfig(params.transition);
  if (customCfg) {
    return renderCustomTransitionFrame({
      fromRgb24: params.fromRgb24,
      toRgb24: params.toRgb24,
      width: params.width,
      height: params.height,
      progress: params.progress,
      config: customCfg,
    });
  }
  const extraCfg = toExtraTransitionConfig(params.transition);
  if (extraCfg) {
    return blendExtraTransitionRgb24(
      params.fromRgb24,
      params.toRgb24,
      params.width,
      params.height,
      params.progress,
      extraCfg,
    );
  }
  return renderBuiltinInMemoryTransition(
    params.fromRgb24,
    params.toRgb24,
    params.width,
    params.height,
    params.progress,
    params.transition.type,
  );
}

function applyInlineTransitionAndOverlay(params: {
  shotIndex: number;
  localFrameIndex: number;
  rgb24: Uint8Array;
  width: number;
  height: number;
  transition: ResolvedTransition;
  inOverlap: number;
  tailBuffers: Map<number, BufferedTailFrame[]>;
  renderOverlay: ScreenAwareOverlayRenderFn | null;
  timeSec: number;
  screenContexts?: readonly OverlayScreenContext[];
  mutableRgb24?: boolean;
}): Uint8Array {
  let frameRgb = params.rgb24;
  let effectiveContexts = params.screenContexts;
  if (params.inOverlap > 0 && params.localFrameIndex < params.inOverlap) {
    const prevTail = params.tailBuffers.get(params.shotIndex - 1)?.[params.localFrameIndex];
    if (prevTail) {
      const progress = (params.localFrameIndex + 1) / (params.inOverlap + 1);
      frameRgb = renderInMemoryTransitionFrame({
        fromRgb24: prevTail.rgb24,
        toRgb24: params.rgb24,
        width: params.width,
        height: params.height,
        progress,
        transition: params.transition,
      });
      if ((!effectiveContexts || effectiveContexts.length === 0) && prevTail.screenContexts) {
        effectiveContexts = prevTail.screenContexts;
      }
    }
    if (params.localFrameIndex === params.inOverlap - 1) {
      params.tailBuffers.delete(params.shotIndex - 1);
    }
  }
  if (params.renderOverlay) {
    const overlayRgba =
      effectiveContexts && effectiveContexts.length > 0
        ? params.renderOverlay(params.timeSec, effectiveContexts)
        : params.renderOverlay(params.timeSec);
    if (overlayRgba) {
      if (frameRgb === params.rgb24 && !params.mutableRgb24) {
        frameRgb = Uint8Array.from(params.rgb24);
      }
      blendRgbaOverRgb24(frameRgb, overlayRgba);
    }
  }
  return frameRgb;
}

/**
 * In-memory Step 3 compositor used when `enableStep2Cache === false`, when screen-aware overlays
 * (`ui_popout` / `screenUv`) need per-frame homography + unblurred screen RGB, or when streaming
 * Step 2 frames through custom v3 transitions:
 * handles tail buffering, custom/built-in transitions, and live Canvas RGBA alpha blending
 * before piping directly to FFmpeg with zero temp PNGs on disk.
 */
export async function createInlineStep3Compositor(params: {
  timeline: NormalizedTimeline;
  encoder: VideoEncoderPipe;
  overlaySession?: OverlaySession;
  shotDeviceBounds?: readonly ShotDeviceBoundsWindow[];
}): Promise<InlineStep3Compositor> {
  const { width, height } = params.timeline.resolution;
  const preTransitionShotIds = new Set<string>();
  for (const overlay of params.timeline.overlays) {
    if (overlay.clipToShotTransition === true && overlay.shotId !== undefined) {
      preTransitionShotIds.add(overlay.shotId);
    }
  }
  const hasPreTransitionOverlays = preTransitionShotIds.size > 0;
  const preTransitionRenders = new Map<string, ScreenAwareOverlayRenderFn>();
  if (hasPreTransitionOverlays) {
    for (const targetShotId of preTransitionShotIds) {
      const preSession = await createOverlaySession({
        width,
        height,
        overlays: params.timeline.overlays,
        edgeScrims: [],
        ...(params.shotDeviceBounds ? { shotDeviceBounds: params.shotDeviceBounds } : {}),
        layoutSafeZone: params.timeline.safeZone,
        filter: (o) => o.clipToShotTransition === true && o.shotId === targetShotId,
      });
      const preRender = bindScreenAwareOverlayRender(preSession);
      if (preRender) {
        preTransitionRenders.set(targetShotId, preRender);
      }
    }
  }
  const hasPostOverlays = hasPreTransitionOverlays
    ? params.timeline.overlays.some((o) => !(o.clipToShotTransition === true && o.shotId !== undefined))
    : params.timeline.overlays.length > 0;
  const overlaySession =
    params.overlaySession ??
    (hasPostOverlays || timelineHasEdgeScrims(params.timeline)
      ? await createOverlaySession({
          width,
          height,
          overlays: params.timeline.overlays,
          edgeScrims: params.timeline.edgeScrims,
          shotEdgeScrims: buildShotEdgeScrimWindows(params.timeline),
          ...(params.shotDeviceBounds ? { shotDeviceBounds: params.shotDeviceBounds } : {}),
          layoutSafeZone: params.timeline.safeZone,
          ...(hasPreTransitionOverlays
            ? { filter: (o) => !(o.clipToShotTransition === true && o.shotId !== undefined) }
            : {}),
        })
      : null);
  const renderOverlay = bindScreenAwareOverlayRender(overlaySession);
  const tailBuffers = new Map<number, BufferedTailFrame[]>();
  let outputFramesWritten = 0;
  return {
    get outputFramesWritten(): number {
      return outputFramesWritten;
    },
    async pushShotFrame(
      shotIndex: number,
      localFrameIndex: number,
      rgb24: Uint8Array,
      screenContexts?: readonly OverlayScreenContext[],
      mutableRgb24?: boolean,
    ): Promise<void> {
      const shot = params.timeline.shots[shotIndex]!;
      let shotRgb = rgb24;
      const preRender = preTransitionRenders.get(shot.id);
      if (preRender) {
        const shotOutputTimeSec = (shot.outputStartFrame + localFrameIndex) / params.timeline.fps;
        const preRgba =
          screenContexts && screenContexts.length > 0
            ? preRender(shotOutputTimeSec, screenContexts)
            : preRender(shotOutputTimeSec);
        if (preRgba) {
          if (!mutableRgb24) {
            shotRgb = Uint8Array.from(rgb24);
          }
          blendRgbaOverRgb24(shotRgb, preRgba);
        }
      }
      const nextShot = params.timeline.shots[shotIndex + 1];
      const nextOverlap =
        nextShot && nextShot.transitionIn.type !== "cut" && nextShot.transitionIn.overlapFrames > 0
          ? nextShot.transitionIn.overlapFrames
          : 0;
      if (nextOverlap > 0 && localFrameIndex >= shot.frameCount - nextOverlap) {
        const list = tailBuffers.get(shotIndex) ?? [];
        list.push({
          rgb24: shotRgb === rgb24 ? Uint8Array.from(rgb24) : shotRgb,
          ...(screenContexts && screenContexts.length > 0 ? { screenContexts } : {}),
        });
        tailBuffers.set(shotIndex, list);
        return;
      }
      const inOverlap =
        shot.transitionIn.type !== "cut" && shot.transitionIn.overlapFrames > 0
          ? shot.transitionIn.overlapFrames
          : 0;
      const frameRgb = applyInlineTransitionAndOverlay({
        shotIndex,
        localFrameIndex,
        rgb24: shotRgb,
        width,
        height,
        transition: shot.transitionIn,
        inOverlap,
        tailBuffers,
        renderOverlay,
        timeSec: outputFramesWritten / params.timeline.fps,
        ...(screenContexts && screenContexts.length > 0 ? { screenContexts } : {}),
        ...(mutableRgb24 ? { mutableRgb24: true } : {}),
      });
      await params.encoder.writeFrame(frameRgb);
      outputFramesWritten += 1;
    },
  };
}
