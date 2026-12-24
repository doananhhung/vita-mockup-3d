/** Prepares a scene's screen recording once, so every render path maps it the same way. */
import {
  fitClip,
  isVariableFrameRate,
  planClip,
  screenFilters,
  screenTextureSize,
  type ClipPlan,
  type ScreenFit,
} from "./clip.js";
import type { RuntimeConfig } from "./config.js";
import { openSourceFrameReader, probeClip, type ClipProbe, type MediaSource, type SourceFrameReader } from "./media.js";
import type { DeviceMeta, SceneConfig } from "./schema.js";

const DEFAULT_SCREEN_ASPECT = 9 / 19.5;

export interface PreparedClip extends ClipPlan {
  probe: ClipProbe;
  fit: ScreenFit;
  /** Decodes the source frames needed by these output frames (any order, repeats allowed). */
  openReader(outputFrames: number[]): SourceFrameReader;
}

export async function prepareScreenClip(
  scene: SceneConfig,
  meta: DeviceMeta,
  runtime: RuntimeConfig,
  totalFrames: number,
  media: MediaSource | null,
): Promise<PreparedClip | null> {
  const clip = scene.screenClip;
  if (!clip || !media) return null;
  const probe = await probeClip(media);
  const { info, timeline } = probe;
  const aspect = meta.screens[0]?.aspectRatio ?? DEFAULT_SCREEN_ASPECT;
  const source = { width: info.displayWidth, height: info.displayHeight };
  const texture = screenTextureSize(aspect, runtime.maxScreenWidth, source.width);
  const fit = fitClip(source, aspect, texture, clip.fit);
  const plan = planClip({ options: clip, timeline, fit, outputFps: scene.fps, totalFrames });
  // Judged from the frame times alone; the container's nominal rates are guesses for some files.
  if (!timeline.still && isVariableFrameRate(timeline.frameTimesSec)) {
    plan.warnings.push({
      code: "CLIP_VFR",
      message:
        `Input clip is VFR (r=${info.rFrameRate.toFixed(2)}, avg=${info.avgFrameRate.toFixed(2)}); ` +
        `each ${scene.fps} fps output frame shows the source frame on screen at that time.`,
    });
  }
  if (probe.assumeBt709) {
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
        screenFilters(fit, clip.padRgb, probe.assumeBt709 ? "bt709" : undefined),
        texture.width,
        texture.height,
        probe.framePts,
      );
    },
  };
}
