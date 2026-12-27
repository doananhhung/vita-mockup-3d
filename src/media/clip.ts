/**
 * Pure mapping from a screen recording to the render: which source frame each output frame shows,
 * and where the picture sits on the device screen. Video, preview and contact sheet all use it.
 */

export type ClipFitMode = "contain" | "cover" | "safe";

/** Conservative centred content box. Keep full-bleed and legacy scenes unchanged. */
export const SAFE_SCREEN_SCALE = 0.86;

export type RenderWarningCode =
  | "CLIP_PADDED"
  | "CLIP_CROPPED"
  | "CLIP_SOURCE_TRUNCATED"
  | "CLIP_HELD_LAST_FRAME"
  | "CLIP_VFR"
  | "CLIP_COLOR_ASSUMED_BT709"
  | "SCREEN_SMALL"
  | "ACTION_TEXT_TOO_SMALL"
  | "RECORDING_TOO_SMALL";

export interface RenderWarning {
  /** Stable identifier for programs; `message` is for people and may change. */
  code: RenderWarningCode;
  message: string;
}

export interface ClipTimeline {
  /** Presentation time of every source frame in seconds from the first one, ascending. */
  frameTimesSec: readonly number[];
  /** Time at which the last frame stops being shown. */
  endSec: number;
  /** End of the whole recording, when sound or the container runs past the last frame. */
  mediaEndSec?: number | undefined;
  /** A still image: one frame and no time axis. */
  still: boolean;
}

export interface ClipRangeOptions {
  sourceStartSec?: number | undefined;
  sourceEndSec?: number | undefined;
  playAtSec?: number | undefined;
  /** `false` when the clip's sound is not used (default `true`). */
  keepAudio?: boolean | undefined;
  /** Source seconds shown per output second (default 1). */
  playbackRate?: number | undefined;
}

export interface ClipRange {
  sourceStartSec: number;
  /** Exclusive: the frame that starts here is not part of the range. */
  sourceEndSec: number;
  /** Output time at which the range starts playing. */
  playAtSec: number;
  playbackRate: number;
}

export interface ClipFrameChoice {
  /** Index into the source frames in presentation order. */
  sourceIndex: number;
  /** Source time shown, in seconds from the first source frame. */
  sourceTimeSec: number;
  /** `before`: waiting for `playAtSec`. `after`: the range has ended and its last frame is held. */
  hold: "before" | "after" | null;
}

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface Size {
  width: number;
  height: number;
}

export interface ScreenFit {
  fit: ClipFitMode;
  /** Display-oriented source size: after rotation metadata, with the sample aspect ratio applied. */
  source: Size;
  /** Screen texture the clip is decoded into. */
  texture: Size;
  /** Visible part of the source, in display-oriented source pixels. */
  visibleSource: Rect;
  /** Part of the screen texture showing it. Divide by the texture size for screen UV. */
  screenRect: Rect;
}

/** Absorbs timestamp rounding, such as the 1 ms time base of WebM. */
export const TIME_TOLERANCE_SEC = 0.001;

/** Containers and audio codecs often run a few milliseconds past the picture; that is not content. */
const AUDIO_OVERHANG_SEC = 0.1;

const seconds = (value: number): string => `${value.toFixed(3)}s`;

/** Where a range ends by default: the last frame, or later if sound carries on over it. */
function contentEndSec(timeline: ClipTimeline, keepAudio: boolean): number {
  const mediaEnd = timeline.mediaEndSec ?? timeline.endSec;
  return keepAudio && mediaEnd - timeline.endSec >= AUDIO_OVERHANG_SEC ? mediaEnd : timeline.endSec;
}

/** Index of the frame on screen at `timeSec`: the last one that has started. */
export function sourceIndexAt(frameTimesSec: readonly number[], timeSec: number): number {
  let low = 0;
  let high = frameTimesSec.length - 1;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (frameTimesSec[middle]! <= timeSec + TIME_TOLERANCE_SEC) low = middle;
    else high = middle - 1;
  }
  return low;
}

/** Applies defaults and rejects ranges that cannot play, naming the field, value and fix. */
export function resolveClipRange(
  options: ClipRangeOptions,
  timeline: ClipTimeline,
  outputDurationSec: number,
): ClipRange {
  const sourceStartSec = options.sourceStartSec ?? 0;
  const playAtSec = options.playAtSec ?? 0;
  if (timeline.still) {
    if (sourceStartSec !== 0 || options.sourceEndSec !== undefined || playAtSec !== 0) {
      throw new Error(
        "screenClip.sourceStartSec, sourceEndSec and playAtSec do not apply to a still image; remove them.",
      );
    }
    return { sourceStartSec: 0, sourceEndSec: 0, playAtSec: 0, playbackRate: 1 };
  }
  const defaultEnd = contentEndSec(timeline, options.keepAudio !== false);
  // An explicit end may reach anything the file reports.
  const clipEnd = Math.max(timeline.endSec, timeline.mediaEndSec ?? 0);
  const startLimit = options.sourceEndSec === undefined ? defaultEnd : clipEnd;
  if (playAtSec >= outputDurationSec - TIME_TOLERANCE_SEC) {
    throw new Error(
      `screenClip.playAtSec (${playAtSec}) is at or past the end of the video (${seconds(outputDurationSec)}), ` +
        `so the clip would never play. Use a value below ${outputDurationSec.toFixed(3)}.`,
    );
  }
  if (sourceStartSec >= startLimit - TIME_TOLERANCE_SEC) {
    throw new Error(
      `screenClip.sourceStartSec (${sourceStartSec}) is at or past the end of the clip (${seconds(startLimit)}). ` +
        `Use a value below ${startLimit.toFixed(3)}.`,
    );
  }
  const sourceEndSec = options.sourceEndSec ?? defaultEnd;
  if (sourceEndSec > clipEnd + TIME_TOLERANCE_SEC) {
    throw new Error(
      `screenClip.sourceEndSec (${sourceEndSec}) is past the end of the clip (${seconds(clipEnd)}). ` +
        `Use at most ${clipEnd.toFixed(3)}, or omit it.`,
    );
  }
  if (sourceEndSec <= sourceStartSec) {
    throw new Error(
      `screenClip.sourceEndSec (${sourceEndSec}) must be greater than sourceStartSec (${sourceStartSec}).`,
    );
  }
  return { sourceStartSec, sourceEndSec, playAtSec, playbackRate: options.playbackRate ?? 1 };
}

/** The single rule for "which source frame does output frame `outputIndex` show". */
export function mapOutputFrame(
  outputIndex: number,
  outputFps: number,
  timeline: ClipTimeline,
  range: ClipRange,
): ClipFrameChoice {
  if (timeline.still) return { sourceIndex: 0, sourceTimeSec: 0, hold: null };
  const times = timeline.frameTimesSec;
  const first = sourceIndexAt(times, range.sourceStartSec);
  // A range may outlast the picture, for sound over the last frame.
  const pictureEnd = Math.min(range.sourceEndSec, timeline.endSec);
  // The last frame that starts before the exclusive end of the range.
  const last = Math.max(first, sourceIndexAt(times, pictureEnd - 2 * TIME_TOLERANCE_SEC));
  const outputTime = outputIndex / outputFps;
  if (outputTime < range.playAtSec - TIME_TOLERANCE_SEC) {
    return { sourceIndex: first, sourceTimeSec: range.sourceStartSec, hold: "before" };
  }
  const sourceTimeSec = range.sourceStartSec + Math.max(0, outputTime - range.playAtSec) * range.playbackRate;
  if (sourceTimeSec > pictureEnd - TIME_TOLERANCE_SEC) {
    return { sourceIndex: last, sourceTimeSec: pictureEnd, hold: "after" };
  }
  const sourceIndex = Math.max(first, Math.min(last, sourceIndexAt(times, sourceTimeSec)));
  return { sourceIndex, sourceTimeSec, hold: null };
}

/** True when frame intervals differ by more than timestamp rounding explains. */
export function isVariableFrameRate(frameTimesSec: readonly number[]): boolean {
  if (frameTimesSec.length < 3) return false;
  const gaps = frameTimesSec.slice(1).map((time, i) => time - frameTimesSec[i]!);
  const median = [...gaps].sort((a, b) => a - b)[gaps.length >> 1]!;
  const allowed = Math.max(0.0015, median * 0.1);
  return gaps.some((gap) => Math.abs(gap - median) > allowed);
}

/** Decode size of the screen texture. Its pixel aspect may differ from `screenAspect` by rounding. */
export function screenTextureSize(screenAspect: number, maxScreenWidth: number, sourceWidth: number): Size {
  const width = Math.min(maxScreenWidth, Math.max(360, Math.round(sourceWidth))) & ~1;
  return { width, height: Math.max(2, Math.round(width / screenAspect) & ~1) };
}

/** Bars up to this width per side are cropped away instead: a rounding difference, not a choice. */
const HAIRLINE_PX = 2;

/**
 * Places the clip on the screen without stretching. `screenAspect` is the physical width/height of
 * the device screen. `contain` shows the whole clip and pads; `cover` fills and crops centrally.
 */
export function fitClip(
  source: Size,
  screenAspect: number,
  texture: Size,
  fit: ClipFitMode,
): ScreenFit {
  // Above 1 the clip is wider than the screen.
  const ratio = source.width / source.height / screenAspect;
  const visibleSource = { x: 0, y: 0, width: source.width, height: source.height };
  const screenRect = { x: 0, y: 0, width: texture.width, height: texture.height };
  if (fit === "safe") {
    screenRect.width = Math.max(1, Math.floor(texture.width * SAFE_SCREEN_SCALE * Math.min(1, ratio)));
    screenRect.height = Math.max(1, Math.floor(texture.height * SAFE_SCREEN_SCALE / Math.max(1, ratio)));
    screenRect.x = Math.floor((texture.width - screenRect.width) / 2);
    screenRect.y = Math.floor((texture.height - screenRect.height) / 2);
    return { fit, source, texture, visibleSource, screenRect };
  }
  const bars =
    ratio > 1 ? texture.height - Math.round(texture.height / ratio) : texture.width - Math.round(texture.width * ratio);
  if (fit === "cover" || bars <= 2 * HAIRLINE_PX) {
    if (ratio > 1) visibleSource.width = source.width / ratio;
    else visibleSource.height = source.height * ratio;
    visibleSource.x = (source.width - visibleSource.width) / 2;
    visibleSource.y = (source.height - visibleSource.height) / 2;
  } else {
    if (ratio > 1) screenRect.height = Math.max(1, Math.round(texture.height / ratio));
    else screenRect.width = Math.max(1, Math.round(texture.width * ratio));
    screenRect.x = Math.floor((texture.width - screenRect.width) / 2);
    screenRect.y = Math.floor((texture.height - screenRect.height) / 2);
  }
  return { fit, source, texture, visibleSource, screenRect };
}

/** FFmpeg filters that turn a decoded (already auto-rotated) frame into the screen texture. */
export function screenFilters(fit: ScreenFit, padRgb: readonly number[], inputMatrix?: "bt709" | "bt601"): string[] {
  const { source, texture, visibleSource, screenRect } = fit;
  const filters: string[] = [];
  if (visibleSource.width < source.width || visibleSource.height < source.height) {
    // Fractions of the input, so rotation and non-square pixels need no special case.
    filters.push(
      `crop=w=iw*${visibleSource.width / source.width}:h=ih*${visibleSource.height / source.height}` +
        ":x=(iw-ow)/2:y=(ih-oh)/2:exact=1",
    );
  }
  // accurate_rnd and full_chroma_int keep flat colours within one level through the YUV to RGB step.
  filters.push(
    `scale=${screenRect.width}:${screenRect.height}:flags=lanczos+accurate_rnd+full_chroma_int` +
      (inputMatrix ? `:in_color_matrix=${inputMatrix}` : ""),
    "format=rgb24",
  );
  if (screenRect.width < texture.width || screenRect.height < texture.height) {
    const colour = padRgb.map((value) => value.toString(16).padStart(2, "0")).join("");
    filters.push(`pad=${texture.width}:${texture.height}:${screenRect.x}:${screenRect.y}:color=0x${colour}`);
  }
  return filters;
}

function fitWarnings({ fit, source, texture, visibleSource, screenRect }: ScreenFit): RenderWarning[] {
  const size = (s: Size): string => `${Math.round(s.width)}x${Math.round(s.height)}`;
  if (fit === "safe") return [];
  if (fit === "contain") {
    const vertical = texture.height - screenRect.height;
    const horizontal = texture.width - screenRect.width;
    if (vertical + horizontal < 1) return [];
    const bars =
      vertical > 0
        ? `${screenRect.y} px top and ${vertical - screenRect.y} px bottom (${((100 * vertical) / texture.height).toFixed(1)}% of its height)`
        : `${screenRect.x} px left and ${horizontal - screenRect.x} px right (${((100 * horizontal) / texture.width).toFixed(1)}% of its width)`;
    return [
      {
        code: "CLIP_PADDED",
        message:
          `screenClip fit "contain" pads the ${size(source)} clip on the ${size(texture)} screen texture: ${bars}. ` +
          'Use fit "cover" to fill the screen.',
      },
    ];
  }
  const sides = source.width - visibleSource.width;
  const ends = source.height - visibleSource.height;
  // Ignore crops thinner than one screen texture pixel.
  const hidden = (sides * texture.width) / visibleSource.width + (ends * texture.height) / visibleSource.height;
  if (hidden < 1) return [];
  const cut =
    sides > 0
      ? `${Math.round(sides / 2)} px on the left and right (${((100 * sides) / source.width).toFixed(1)}% of its width)`
      : `${Math.round(ends / 2)} px on the top and bottom (${((100 * ends) / source.height).toFixed(1)}% of its height)`;
  return [
    {
      code: "CLIP_CROPPED",
      message: `screenClip fit "cover" crops the ${size(source)} clip by ${cut}.`,
    },
  ];
}

export interface ClipPlan {
  range: ClipRange;
  /** One choice per output frame, with non-decreasing `sourceIndex`. */
  frames: ClipFrameChoice[];
  warnings: RenderWarning[];
}

/** Maps every output frame and collects warnings; throws for `endBehavior: "error"` before any rendering. */
export function planClip(params: {
  options: ClipRangeOptions & { endBehavior: "hold" | "error" };
  timeline: ClipTimeline;
  fit: ScreenFit;
  outputFps: number;
  totalFrames: number;
}): ClipPlan {
  const { options, timeline, fit, outputFps, totalFrames } = params;
  const videoSec = totalFrames / outputFps;
  const range = resolveClipRange(options, timeline, videoSec);
  const frames = Array.from({ length: totalFrames }, (_, i) => mapOutputFrame(i, outputFps, timeline, range));
  const warnings = fitWarnings(fit);
  // Overhang too short to count as content does not count as lost either.
  const contentEnd = contentEndSec(timeline, options.keepAudio !== false);
  const rangeSec = Math.min(range.sourceEndSec, contentEnd) - range.sourceStartSec;
  const pictureSec = Math.max(0, Math.min(range.sourceEndSec, timeline.endSec) - range.sourceStartSec);
  // Source seconds the rest of the video has room for.
  const slotSec = (videoSec - range.playAtSec) * range.playbackRate;
  if (!timeline.still && rangeSec - slotSec > (0.5 / outputFps) * range.playbackRate) {
    warnings.push({
      code: "CLIP_SOURCE_TRUNCATED",
      message:
        `screenClip source range is ${seconds(rangeSec)} but only ${seconds(slotSec)} of video follows ` +
        `playAtSec; the last ${seconds(rangeSec - slotSec)} are not shown.`,
    });
  }
  const held = frames.filter((frame) => frame.hold === "after").length;
  if (held > 0) {
    const fromSec = (totalFrames - held) / outputFps;
    if (options.endBehavior === "error") {
      throw new Error(
        `screenClip.endBehavior is "error" and the picture in the source range (${seconds(pictureSec)}) ends before the video: ` +
          `${held} of ${totalFrames} output frames from ${seconds(fromSec)} would repeat its last frame. ` +
          `Set durationSec to at most ${fromSec.toFixed(3)}, move playAtSec, or use "hold".`,
      );
    }
    warnings.push({
      code: "CLIP_HELD_LAST_FRAME",
      message: `screenClip picture ends before the video: its last frame is held for ${held} of ${totalFrames} output frames, from ${seconds(fromSec)}.`,
    });
  }
  return { range, frames, warnings };
}
