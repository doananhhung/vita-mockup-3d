/**
 * Joins the finished shots of a video. Text and transitions are drawn part by part, a part being the shots
 * between two hard cuts, so changing the text of one part leaves the pictures of the others as they were.
 */
import { createHash } from "node:crypto";
import { rm } from "node:fs/promises";
import type { RuntimeConfig } from "../config.js";
import { getBuildInfo } from "../build-info.js";
import { remuxStep2Video } from "../media/ffmpeg.js";
import type { NormalizedTimeline, ResolvedShot } from "../scene/schema.js";
import type { Step2Cache } from "./cache.js";
import { hashContent } from "../media/identity.js";
import { hasStep3Work, runStep3FromStep2File } from "./step3.js";

const overlaps = (shot: ResolvedShot) => shot.transitionIn.type !== "cut" && shot.transitionIn.overlapFrames > 0;

export interface VideoPart {
  /** Places in the list of shots. */
  shots: number[];
  /** Frame of the finished video at which the part starts. */
  firstFrame: number;
  timeline: NormalizedTimeline;
}

/** Splits at hard cuts. Shots that blend into each other stay together. */
export function splitAtCuts(timeline: NormalizedTimeline): VideoPart[] {
  const groups: ResolvedShot[][] = [];
  for (const shot of timeline.shots) {
    if (groups.length > 0 && overlaps(shot)) groups.at(-1)!.push(shot);
    else groups.push([shot]);
  }
  return groups.map((group) => {
    const firstFrame = group[0]!.outputStartFrame;
    let start = 0;
    const shots = group.map((shot, index) => {
      const own = { ...shot, shotIndex: index, startFrame: start, outputStartFrame: shot.outputStartFrame - firstFrame };
      start += shot.frameCount;
      return own;
    });
    const last = shots.at(-1)!;
    const outputTotalFrames = last.outputStartFrame + last.frameCount;
    const { audio: _audio, ...silent } = timeline;
    return {
      shots: group.map((shot) => shot.shotIndex), firstFrame,
      timeline: {
        ...silent, shots, totalFrames: start, totalDurationSec: start / timeline.fps,
        outputTotalFrames, outputDurationSec: outputTotalFrames / timeline.fps,
      },
    };
  });
}

/** Everything that decides the pictures of a part. Text that is not on screen during it is not among it. */
async function partKey(part: VideoPart, shotKeys: string[], runtime: Pick<RuntimeConfig, "videoCrf" | "videoPreset">): Promise<string> {
  const { timeline, firstFrame } = part;
  const [from, to] = [firstFrame / timeline.fps, (firstFrame + timeline.outputTotalFrames) / timeline.fps];
  const overlays = timeline.overlays.filter((overlay) => overlay.startSec < to && overlay.endSec > from);
  const files = await Promise.all(overlays.flatMap((overlay) => [overlay.imagePath, overlay.fontPath, overlay.callout?.iconPath]).map(async (file) => {
    const found = file ? await hashContent(file).catch(() => undefined) : undefined;
    return found ? [file, found] : file;
  }));
  return createHash("sha256").update(JSON.stringify([
    "part", 1, (await getBuildInfo()).fingerprint, part.shots.map((index) => shotKeys[index]),
    timeline.shots.map((shot) => [shot.frameCount, shot.transitionIn]), firstFrame, timeline.fps, timeline.resolution, timeline.safeZone,
    timeline.edgeScrims, timeline.overlays.length > 0, overlays, files, runtime.videoCrf, runtime.videoPreset,
  ])).digest("hex").slice(0, 24);
}

export interface JoinResult {
  ms: number;
  step3Applied: boolean;
  /** Parts taken from the cache, and all parts. Both 0 when the video was not split. */
  reused: number;
  parts: number;
}

/** Writes the video from one file for each shot. With a \`store\`, finished parts are kept for the next edit. */
export async function joinShots(params: {
  files: string[];
  shotKeys: string[];
  timeline: NormalizedTimeline;
  outputPath: string;
  clipSound?: string;
  runtime: RuntimeConfig;
  store?: Step2Cache;
  /** Every cached file that was used is added, also when joining fails. */
  used?: Set<string>;
}): Promise<JoinResult> {
  const start = performance.now();
  const { files, timeline, outputPath, runtime, store } = params;
  const sound = params.clipSound ? { clipAudioSource: { path: params.clipSound, startSec: 0 } } : {};
  const done = (step3Applied: boolean, total = 0, reused = 0): JoinResult => ({ ms: performance.now() - start, step3Applied, reused, parts: total });
  if (!hasStep3Work(timeline) && files.length === 1) {
    await remuxStep2Video({ step2VideoPath: files[0]!, outputPath, ...(params.clipSound ? { audioSourcePath: params.clipSound } : {}) });
    return done(false);
  }
  const draws = timeline.overlays.length > 0 || timeline.edgeScrims.length > 0 || timeline.shots.some(overlaps);
  const parts = store && draws ? splitAtCuts(timeline) : [];
  if (!store || parts.length < 2) {
    const { step3Applied } = await runStep3FromStep2File({ step2VideoPath: files, outputPath, timeline, ...sound, runtime });
    return done(step3Applied);
  }
  await store.ensureDir();
  const finished: string[] = [];
  let reused = 0;
  for (const part of parts) {
    const key = await partKey(part, params.shotKeys, runtime);
    params.used?.add(key);
    let file = await store.get(key);
    if (file) reused++;
    else {
      const temp = store.tempPathFor(key);
      try {
        await runStep3FromStep2File({ step2VideoPath: part.shots.map((index) => files[index]!), outputPath: temp, timeline: part.timeline, runtime, firstFrame: part.firstFrame });
        file = await store.commitTemp(temp, key);
      } catch (err) {
        await rm(temp, { force: true });
        throw err;
      }
    }
    finished.push(file);
  }
  // All that is left is sound; the pictures are copied.
  const plain: NormalizedTimeline = {
    ...timeline, overlays: [], edgeScrims: [],
    shots: timeline.shots.map((shot) => ({ ...shot, transitionIn: { type: "cut", durationSec: 0, overlapFrames: 0 } })),
  };
  await runStep3FromStep2File({ step2VideoPath: finished, outputPath, timeline: plain, ...sound, runtime });
  return done(true, parts.length, reused);
}
