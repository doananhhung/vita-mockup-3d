/** Prepares a scene's screen recording once, so every render path maps it the same way. */
import {
  fitClip,
  isVariableFrameRate,
  planClip,
  screenFilters,
  screenTextureSize,
  type ClipFitMode,
  type ClipPlan,
  type ClipRangeOptions,
  type ScreenFit,
} from "./clip.js";
import type { RuntimeConfig } from "../config.js";
import {
  openSourceFrameReader,
  probeClip,
  resolveMediaSource,
  type ClipProbe,
  type MediaSource,
  type SourceFrameReader,
} from "./ffmpeg.js";
import type { DeviceMeta, ResolvedDeviceLayer, ResolvedScreenSegment, SceneConfig } from "../scene/schema.js";

const DEFAULT_SCREEN_ASPECT = 9 / 19.5;

export interface PreparedClip extends ClipPlan {
  probe: ClipProbe;
  fit: ScreenFit;
  /** Decodes the source frames needed by these output frames (any order, repeats allowed). */
  openReader(outputFrames: number[]): SourceFrameReader;
}

/** The clip of a version 1.0 scene, or `null` without one. */
export async function prepareScreenClip(
  scene: SceneConfig,
  meta: DeviceMeta,
  runtime: RuntimeConfig,
  totalFrames: number,
  media: MediaSource | null,
): Promise<PreparedClip | null> {
  if (!scene.screenClip || !media) return null;
  return prepareClip(scene.screenClip, scene.fps, meta, runtime, totalFrames, media, await probeClip(media));
}

export interface ScreenClipOptions extends ClipRangeOptions {
  matrix?: "auto" | "bt601" | "bt709" | undefined;
  fit: ClipFitMode;
  padRgb: readonly number[];
  endBehavior: "hold" | "error";
}

/** Maps a probed recording onto one device screen for `totalFrames` output frames. */
function prepareClip(
  clip: ScreenClipOptions,
  fps: number,
  meta: DeviceMeta,
  runtime: RuntimeConfig,
  totalFrames: number,
  media: MediaSource,
  probe: ClipProbe,
): PreparedClip {
  const { info, timeline } = probe;
  const aspect = meta.screens[0]?.aspectRatio ?? DEFAULT_SCREEN_ASPECT;
  const source = { width: info.displayWidth, height: info.displayHeight };
  // The limit is for the short side, so a wide inner display is as sharp as a phone screen.
  const texture = screenTextureSize(aspect, Math.round(runtime.maxScreenWidth * Math.max(1, aspect)), source.width);
  const fit = fitClip(source, aspect, texture, clip.fit);
  const plan = planClip({ options: clip, timeline, fit, outputFps: fps, totalFrames });
  // Judged from the frame times alone; the container's nominal rates are guesses for some files.
  if (!timeline.still && isVariableFrameRate(timeline.frameTimesSec)) {
    plan.warnings.push({
      code: "CLIP_VFR",
      message:
        `Input clip is VFR (r=${info.rFrameRate.toFixed(2)}, avg=${info.avgFrameRate.toFixed(2)}); ` +
        `each ${fps} fps output frame shows the source frame on screen at that time.`,
    });
  }
  const explicit = clip.matrix === "auto" ? undefined : clip.matrix;
  if (!explicit && probe.assumeBt709) {
    plan.warnings.push({
      code: "CLIP_COLOR_ASSUMED_BT709",
      message:
        "screenClip has no colour matrix tag, so this HD video is read as BT.709. If its colours look " +
        "shifted it was made as BT.601; tag it or re-encode it with a BT.709 matrix.",
    });
  }
  return {
    ...plan,
    probe,
    fit,
    openReader(outputFrames) {
      const indices = [...new Set(outputFrames.map((i) => plan.frames[i]!.sourceIndex))].sort((a, b) => a - b);
      return openSourceFrameReader(
        media.input,
        indices,
        screenFilters(fit, clip.padRgb, explicit ?? (probe.assumeBt709 ? "bt709" : undefined)),
        texture.width,
        texture.height,
        probe.framePts,
      );
    },
  };
}

/** The clip on one device of one shot of a multi-shot scene. Its frames count from the shot's start. */
export interface LayerClip extends PreparedClip {
  segment: ResolvedScreenSegment;
  media: MediaSource;
  /** The picture on the outer display of a foldable phone. */
  cover?: LayerClip;
}

/** Prepares the clips of a multi-shot scene, probing each file once. Warnings are added to `warnings`. */
export function createLayerClips(fps: number, runtime: RuntimeConfig, warnings: string[]) {
  const probes = new Map<string, Promise<{ media: MediaSource; probe: ClipProbe }>>();
  const probeOnce = (file: string) => {
    let found = probes.get(file);
    if (!found) {
      found = resolveMediaSource(file).then(async (media) => ({ media, probe: await probeClip(media) }));
      probes.set(file, found);
    }
    return found;
  };
  return async (
    segment: ResolvedScreenSegment,
    meta: DeviceMeta,
    totalFrames: number,
    where: string,
  ): Promise<LayerClip> => {
    const { media, probe } = await probeOnce(segment.path);
    const options: ScreenClipOptions = {
      matrix: segment.matrix, fit: segment.fit,
      padRgb: segment.padRgb,
      endBehavior: segment.endBehavior ?? "hold",
      keepAudio: segment.keepAudio,
      sourceStartSec: segment.startSec,
      sourceEndSec: segment.endSec,
      playAtSec: segment.playAtSec,
      playbackRate: segment.playbackRate,
    };
    let clip: PreparedClip;
    try {
      clip = prepareClip(options, fps, meta, runtime, totalFrames, media, probe);
    } catch (err) {
      // The shared checks name the fields of a version 1.0 `screenClip`.
      const message = (err as Error).message
        .replaceAll("screenClip.sourceStartSec", "startSec")
        .replaceAll("screenClip.sourceEndSec", "endSec")
        .replaceAll("screenClip.", "");
      throw new Error(`${where}: ${message}`);
    }
    for (const warning of clip.warnings) {
      if (warning.code === "CLIP_HELD_LAST_FRAME" && !segment.holdEndFrame) continue;
      const text = `${where}: ${warning.message}`;
      if (!warnings.includes(text)) warnings.push(text);
    }
    return { ...clip, segment, media };
  };
}

/** The clips of one device layer: on its screen, and on the outer display if the phone folds. */
export async function prepareDeviceClip(
  prepare: ReturnType<typeof createLayerClips>,
  device: Pick<ResolvedDeviceLayer, "screenSegment" | "coverScreenSegment">,
  meta: DeviceMeta,
  totalFrames: number,
  where: string,
): Promise<LayerClip | undefined> {
  if (!device.screenSegment) return undefined;
  const clip = await prepare(device.screenSegment, meta, totalFrames, where);
  const coverScreen = meta.screens[1];
  if (!meta.fold || !coverScreen) return clip;
  const segment = device.coverScreenSegment ?? { ...device.screenSegment, fit: "cover" as const };
  const cover = await prepare(segment, { ...meta, screens: [coverScreen] }, totalFrames, `${where} (outer display)`);
  return { ...clip, cover };
}

export interface ScreenPicture {
  buffer: Uint8Array;
  width: number;
  height: number;
}

/** What a device shows at one moment. A picture is missing once its range has ended and `holdEndFrame` is off. */
export interface DeviceScreens {
  main?: ScreenPicture;
  cover?: ScreenPicture;
}

/** Screen pictures of one layer. Frames must be asked for in ascending order, from `outputFrames`. */
export interface ScreenFrames {
  at(outputFrame: number): Promise<DeviceScreens>;
  close(): Promise<void>;
}

export function openScreenFrames(clip: LayerClip, outputFrames: number[]): ScreenFrames {
  const main = openPictures(clip, outputFrames);
  const cover = clip.cover ? openPictures(clip.cover, outputFrames) : undefined;
  return {
    async at(outputFrame) {
      const [mainPicture, coverPicture] = await Promise.all([main.at(outputFrame), cover?.at(outputFrame)]);
      return { ...(mainPicture ? { main: mainPicture } : {}), ...(coverPicture ? { cover: coverPicture } : {}) };
    },
    async close() {
      await Promise.all([main.close(), cover?.close()]);
    },
  };
}

function openPictures(clip: LayerClip, outputFrames: number[]) {
  const reader = clip.openReader(outputFrames);
  const { width, height } = clip.fit.texture;
  return {
    async at(outputFrame: number): Promise<ScreenPicture | undefined> {
      const choice = clip.frames[outputFrame]!;
      if (choice.hold === "after" && !clip.segment.holdEndFrame) return undefined;
      return { buffer: await reader.frame(choice.sourceIndex), width, height };
    },
    close: () => reader.close(),
  };
}
