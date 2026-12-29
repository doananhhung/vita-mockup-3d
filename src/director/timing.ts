/** How long the video becomes, in whole frames, and whether that is the length that was asked for. */
import type { NormalizedTimeline } from "../scene/schema.js";
import type { MomentIssue } from "./moments.js";

export interface SceneTiming {
  fps: number;
  outputFrames: number;
  outputDurationSec: number;
  /** Frames in which two shots are on screen. They make the video shorter than the sum of its shots. */
  transitionOverlapFrames: number;
  /** Only with `targetDurationSec`. A negative difference means that frames are missing. */
  targetFrames?: number;
  differenceFrames?: number;
}

const rounded = (sec: number): number => Number(sec.toFixed(3));

export function timingOf(timeline: NormalizedTimeline): SceneTiming {
  const { fps, outputTotalFrames, targetDurationSec } = timeline;
  const targetFrames = targetDurationSec === undefined ? undefined : Math.max(1, Math.round(targetDurationSec * fps));
  return {
    fps, outputFrames: outputTotalFrames, outputDurationSec: rounded(outputTotalFrames / fps),
    transitionOverlapFrames: timeline.totalFrames - outputTotalFrames,
    ...(targetFrames === undefined ? {} : { targetFrames, differenceFrames: outputTotalFrames - targetFrames }),
  };
}

/** A video of another length would have to be rendered again, or cut and compressed a second time. */
export function findWrongDuration(timeline: NormalizedTimeline): MomentIssue[] {
  const { fps, outputFrames, outputDurationSec, transitionOverlapFrames, targetFrames, differenceFrames } = timingOf(timeline);
  if (!targetFrames || !differenceFrames) return [];
  const count = Math.abs(differenceFrames);
  const frames = `${count} ${count === 1 ? "frame" : "frames"} (${rounded(count / fps)} s)`;
  const why = differenceFrames < 0 && transitionOverlapFrames > 0 ? ` Transitions overlap ${transitionOverlapFrames} frames of the shots.` : "";
  return [{
    code: "DURATION_MISMATCH", measuredValue: `${outputFrames} frames (${outputDurationSec} s)`, threshold: `${targetFrames} frames (${rounded(targetFrames / fps)} s)`,
    message: `The video becomes ${frames} too ${differenceFrames < 0 ? "short" : "long"}.${why}`,
    suggestedFix: `${differenceFrames < 0 ? "Add" : "Take"} ${frames} ${differenceFrames < 0 ? "to" : "from"} durationSec of the shots that have ${differenceFrames < 0 ? "something left to show" : "time to spare"}, in all. ` +
      `Move startSec and endSec of texts in later shots by the same amount${timeline.beatSnappedBoundariesSec.length > 0 ? "; beatSync moves the cuts, so check again" : ""}.`,
  }];
}
