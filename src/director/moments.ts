/**
 * Checks that a finished video really shows what its author says it shows. A scene can name the moments
 * of a recording that matter: an action such as typing, and the result it leads to. Times and places
 * belong to one recording, so they are tied to the content of its file and not to its name.
 */
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import path from "node:path";
import { TIME_TOLERANCE_SEC } from "../media/clip.js";
import type { LayerClip } from "../media/screen.js";
import type { MeasuredOverlayPlacement } from "../render/overlay.js";
import { analyzeRecording, type RecordingAnalysis, type RecordingRect } from "./recording.js";
import { MIN_RESULT_SEC, type MomentConfig, type NormalizedTimeline, type RecordingConfig, type ResolvedOverlay, type ResolvedShot, type VideoPurpose } from "../scene/schema.js";

export type MomentIssueCode = "PLACEHOLDER_TEXT" | "RECORDING_CHANGED" | "RECORDING_NOT_CONFIRMED" | "MOMENT_NOT_SHOWN" | "MOMENT_HIDDEN" | "MOMENT_MISSING" | "MOMENT_UNRESOLVED" | "MOMENT_WITHOUT_PLACE" | "PURPOSE_NOT_STATED" | "MOMENT_LOOKS_WRONG" | "REPEATED_PART" | "TEXT_CROSSES_PHONE";

/** The change that `suggestedFix` describes, for a program: values for the overlay, or seconds to add to the shot. */
export interface IssueFix {
  startSec?: number;
  endSec?: number;
  offsetYPx?: number;
  addSec?: number;
  /** Where in the recording the shot should start to play. */
  playFromSec?: number;
  /** Or: where the earlier shot should stop to play, so that the change comes only once. */
  stopEarlier?: { shotId: string; endSec: number };
}

export interface MomentIssue {
  code: MomentIssueCode;
  shotId?: string;
  overlayId?: string;
  momentId?: string;
  timeSec?: number;
  measuredValue: string;
  threshold: string;
  message: string;
  suggestedFix: string;
  fix?: IssueFix;
}

/** Where one moment can be seen in the finished video. */
export interface MomentSighting {
  recording: string;
  momentId: string;
  kind: MomentConfig["kind"];
  /** Seconds of the finished video during which the moment is on, in one shot. */
  shots: Array<{ shotId: string; deviceId: string; fromSec: number; toSec: number }>;
  /** How long it is on screen, and how much of that a viewer can see. Of a result, the longest time without a break. */
  shownSec: number;
  readableSec: number;
  /** Height of ordinary letters of the recording when it is seen best, in pixels of a frame whose short side is 1080. */
  letterPx?: number;
}

/** A display in one frame: takes a point of the frame in pixels to its place on the display, both 0 to 1 inside. */
export type ScreenLocator = (x: number, y: number) => [u: number, v: number] | null;

export interface FrameView {
  /** From a place on the display to the frame; `null` behind the camera or when the display faces away. */
  toFrame(u: number, v: number): [x: number, y: number] | null;
  /** Whether the phone lies there in the frame, seen from any side. */
  covers(x: number, y: number): boolean;
  /** Phones drawn later, which cover this one, in the same way. */
  inFront: Array<(x: number, y: number) => boolean>;
  blurPx: number;
  opacity: number;
}

/** What the checks need from the renderer. */
export interface MomentScene {
  timeline: NormalizedTimeline;
  /** The recordings of one phone, prepared as for rendering. */
  clipsOf(shot: ResolvedShot, deviceIndex: number): Promise<LayerClip | undefined>;
  viewAt(shot: ResolvedShot, deviceIndex: number, localFrame: number, display: "main" | "cover"): FrameView;
  overlaysAt(timeSec: number): MeasuredOverlayPlacement[];
}

/** Share of an action that has to be played. The rest may fall to rounding and to cuts between keystrokes. */
const MIN_ACTION_SHARE = 0.9;
/** Share of the area of a moment that has to be in view, and share of its time during which it is. */
const MIN_AREA_IN_VIEW = 0.85;
const MIN_ACTION_READABLE_SHARE = 0.6;
/** A longer action that is over sooner in the video, because it plays faster, cannot be followed. */
const MIN_ACTION_SEC = 0.6;
/** Ordinary letters of an app are about this share of its width high. */
const LETTER_SHARE = 0.03;
/** Below this height, in pixels of a frame whose short side is 1080, letters are a grey line: too small, or seen from the side. */
const MIN_LETTER_PX = 8;
/** Views are checked this often, up to this many per phone and moment. */
const VIEW_STEP_SEC = 0.2;
const MAX_VIEWS = 24;
/** The area of a moment is checked at this many points per side. */
const GRID = 8;
/** On a frame whose short side is 1080. */
const MAX_READABLE_BLUR_PX = 4;

const seconds = (value: number): string => `${Number(value.toFixed(2))} s`;
const samePath = (a: string, b: string): boolean => path.resolve(a) === path.resolve(b);

const hashes = new Map<string, Promise<string>>();

/** SHA-256 of a file's content, read again only when the file has changed. */
export async function hashRecording(file: string): Promise<string> {
  const { size, mtimeMs, ctimeMs } = await stat(file);
  const key = `${path.resolve(file)}|${size}|${mtimeMs}|${ctimeMs}`;
  let found = hashes.get(key);
  if (!found) {
    found = (async () => {
      const hash = createHash("sha256");
      for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer);
      return hash.digest("hex");
    })();
    hashes.set(key, found);
    found.catch(() => hashes.delete(key));
  }
  return found;
}

/** Copy of a template that nobody has replaced: the whole text stands in square brackets. */
export function findPlaceholders(overlays: ResolvedOverlay[]): MomentIssue[] {
  const isPlaceholder = (text: string | undefined): text is string => text !== undefined && /^\s*\[[^[\]]*\]\s*$/.test(text);
  return overlays.flatMap((overlay) => {
    const text = [overlay.text, overlay.callout?.subtitle, overlay.callout?.badgeText, overlay.counter?.caption].find(isPlaceholder);
    if (text === undefined) return [];
    return [{
      code: "PLACEHOLDER_TEXT" as const, overlayId: overlay.id, timeSec: Number(overlay.startSec.toFixed(2)),
      measuredValue: text, threshold: "no text in square brackets",
      message: `Overlay "${overlay.id}" still shows the template text ${JSON.stringify(text)}.`,
      suggestedFix: `Write the real text of "${overlay.id}", or remove the overlay.`,
    }];
  });
}

async function findRecordingProblem(recording: RecordingConfig): Promise<MomentIssue | null> {
  const actual = await hashRecording(recording.path).catch(() => null);
  if (actual === null) {
    return {
      code: "RECORDING_CHANGED", measuredValue: "file not found", threshold: "a readable file",
      message: `recordings lists "${recording.path}", which cannot be read.`,
      suggestedFix: "Give the path of the recording the shots play.",
    };
  }
  const confirm = "Look at the moments in it (moments <scene.json> --out moments.png), correct their times and rects, then run moments <scene.json> --confirm --save <new-scene.json>.";
  if (recording.sha256 === undefined) {
    return {
      code: "RECORDING_NOT_CONFIRMED", measuredValue: "no sha256", threshold: "sha256 of the recording the times were read from",
      message: `Nobody has confirmed that the times and places in this scene fit the recording "${recording.path}".`, suggestedFix: confirm,
    };
  }
  if (recording.sha256.toLowerCase() === actual) return null;
  return {
    code: "RECORDING_CHANGED", measuredValue: actual, threshold: recording.sha256,
    message: `The content of "${recording.path}" is not the recording this scene was made for, so its times and places may be wrong.`,
    suggestedFix: `If it was replaced on purpose, use swap-recording. Otherwise: ${confirm}`,
  };
}

interface Showing {
  shot: ResolvedShot;
  deviceIndex: number;
  display: "main" | "cover";
  clip: LayerClip;
}

async function findShowings(scene: MomentScene): Promise<Showing[]> {
  const showings: Showing[] = [];
  for (const shot of scene.timeline.shots) {
    for (let deviceIndex = 0; deviceIndex < shot.devices.length; deviceIndex++) {
      const clip = await scene.clipsOf(shot, deviceIndex);
      if (!clip) continue;
      showings.push({ shot, deviceIndex, display: "main", clip });
      if (clip.cover) showings.push({ shot, deviceIndex, display: "cover", clip: clip.cover });
    }
  }
  return showings;
}

/** Frames of the shot that show the moment on their own, without a crossfade. */
function framesShowing(showing: Showing, moment: MomentConfig, timeline: NormalizedTimeline): number[] {
  const { shot, clip } = showing;
  const next = timeline.shots[shot.shotIndex + 1];
  const first = shot.transitionIn.overlapFrames;
  const last = shot.frameCount - (next?.transitionIn.overlapFrames ?? 0);
  const times = clip.probe.timeline.frameTimesSec;
  const frames: number[] = [];
  for (let i = first; i < last; i++) {
    const choice = clip.frames[i]!;
    if (choice.hold === "after" && !clip.segment.holdEndFrame) continue;
    // The picture on screen decides, not the clock: a held last frame goes on showing what is in it.
    const from = times[choice.sourceIndex]!;
    const until = times[choice.sourceIndex + 1] ?? clip.probe.timeline.endSec;
    if (from < (moment.endSec ?? Number.POSITIVE_INFINITY) - TIME_TOLERANCE_SEC && until > moment.startSec + TIME_TOLERANCE_SEC) frames.push(i);
  }
  return frames;
}

/** Seconds of the recording between the start and end of the moment that are played, in any shot. */
function playedSec(played: Array<{ showing: Showing; frames: number[] }>, moment: { startSec: number; endSec: number }, fps: number): number {
  const parts = played.flatMap(({ showing: { clip }, frames }) =>
    frames.filter((i) => clip.frames[i]!.hold === null).map((i) => {
      const from = clip.frames[i]!.sourceTimeSec;
      return [Math.max(moment.startSec, from), Math.min(moment.endSec, from + clip.range.playbackRate / fps)] as const;
    }),
  ).sort((a, b) => a[0] - b[0]);
  let total = 0;
  let reached = moment.startSec;
  for (const [from, to] of parts) {
    if (to <= reached) continue;
    total += to - Math.max(from, reached);
    reached = to;
  }
  return total;
}

const TURNED_AWAY = "turned away from the camera";
type Obstacle = "outside the frame" | typeof TURNED_AWAY | "too small or too much from the side to make out" | "blurred" | "faded out" | "behind another phone" | `behind the overlay "${string}"`;

/** Why most of the area cannot be seen, or `null` when it can. */
function findObstacle(area: Rect01, view: FrameView, placements: MeasuredOverlayPlacement[], frame: { width: number; height: number }): Obstacle | null {
  if (view.opacity < 0.5) return "faded out";
  if (view.blurPx > (MAX_READABLE_BLUR_PX * Math.min(frame.width, frame.height)) / 1080) return "blurred";
  const lost = new Map<Obstacle, number>();
  for (let row = 0; row < GRID; row++) {
    for (let col = 0; col < GRID; col++) {
      const at = view.toFrame(area.x + (area.width * (col + 0.5)) / GRID, area.y + (area.height * (row + 0.5)) / GRID);
      let obstacle: Obstacle | undefined;
      if (!at) obstacle = TURNED_AWAY;
      else if (at[0] < 0 || at[1] < 0 || at[0] > frame.width || at[1] > frame.height) obstacle = "outside the frame";
      else if (view.inFront.some((covers) => covers(...at))) obstacle = "behind another phone";
      else {
        const covering = placements.find(({ rect }) => at[0] >= rect.x && at[0] <= rect.x + rect.width && at[1] >= rect.y && at[1] <= rect.y + rect.height);
        if (covering) obstacle = `behind the overlay "${covering.overlay.id}"`;
      }
      if (obstacle) lost.set(obstacle, (lost.get(obstacle) ?? 0) + 1);
    }
  }
  const total = [...lost.values()].reduce((sum, n) => sum + n, 0);
  if (total <= (1 - MIN_AREA_IN_VIEW) * GRID * GRID) return null;
  return [...lost].reduce((most, entry) => (entry[1] > most[1] ? entry : most))[0];
}

/**
 * Height of ordinary letters of the recording in the frame, across the direction in which they are squeezed
 * the most. So a phone that is far away and one seen from the side are judged alike.
 */
function letterHeight(area: Rect01, clip: LayerClip, view: FrameView, frame: { width: number; height: number }): number | null {
  const { visibleSource, screenRect, texture, source } = clip.fit;
  const [u, v] = [area.x + area.width / 2, area.y + area.height / 2];
  const step = 0.01;
  const [left, right, top, bottom] = [view.toFrame(u - step, v), view.toFrame(u + step, v), view.toFrame(u, v - step), view.toFrame(u, v + step)];
  if (!left || !right || !top || !bottom) return null;
  // Pixels of the recording that one step covers.
  const [stepX, stepY] = [(2 * step * visibleSource.width * texture.width) / screenRect.width, (2 * step * visibleSource.height * texture.height) / screenRect.height];
  const [a, b, c, d] = [(right[0] - left[0]) / stepX, (bottom[0] - top[0]) / stepY, (right[1] - left[1]) / stepX, (bottom[1] - top[1]) / stepY];
  const [sum, det] = [a * a + b * b + c * c + d * d, a * d - b * c];
  const smallest = Math.sqrt(Math.max(0, (sum - Math.sqrt(Math.max(0, sum * sum - 4 * det * det))) / 2));
  return (smallest * LETTER_SHARE * source.width * 1080) / Math.min(frame.width, frame.height);
}

interface Rect01 { x: number; y: number; width: number; height: number }

/** The area of the moment as shares of the display, or what `fit: "cover"` leaves of it. */
function areaOnDisplay(clip: LayerClip, rect: MomentConfig["rect"]): { area: Rect01; share: number } {
  const { visibleSource, screenRect, texture, source } = clip.fit;
  const [x, y, w, h] = rect ?? [0, 0, source.width, source.height];
  const left = Math.max(x, visibleSource.x);
  const top = Math.max(y, visibleSource.y);
  const width = Math.max(0, Math.min(x + w, visibleSource.x + visibleSource.width) - left);
  const height = Math.max(0, Math.min(y + h, visibleSource.y + visibleSource.height) - top);
  const scaleX = screenRect.width / visibleSource.width / texture.width;
  const scaleY = screenRect.height / visibleSource.height / texture.height;
  return {
    area: { x: screenRect.x / texture.width + (left - visibleSource.x) * scaleX, y: screenRect.y / texture.height + (top - visibleSource.y) * scaleY, width: width * scaleX, height: height * scaleY },
    share: (width * height) / (w * h),
  };
}

function readableFrames(scene: MomentScene, showing: Showing, frames: number[], moment: MomentConfig): { frames: number[]; letterPx?: number; obstacle?: { what: string; timeSec: number } } {
  if (!moment.rect) return { frames };
  const { timeline } = scene;
  const { shot, deviceIndex, display, clip } = showing;
  const { area, share } = areaOnDisplay(clip, moment.rect);
  const timeAt = (frame: number) => (shot.outputStartFrame + frame) / timeline.fps;
  if (share < MIN_AREA_IN_VIEW) return { frames: [], obstacle: { what: 'cropped by fit "cover"', timeSec: timeAt(frames[0]!) } };
  const step = Math.max(1, Math.round(VIEW_STEP_SEC * timeline.fps), Math.ceil(frames.length / MAX_VIEWS));
  const readable: number[] = [];
  let obstacle: { what: string; timeSec: number } | undefined;
  let letterPx: number | undefined;
  for (let i = 0; i < frames.length; i += step) {
    const group = Math.min(step, frames.length - i);
    const frame = frames[i + (group >> 1)]!;
    const view = scene.viewAt(shot, deviceIndex, frame, display);
    let what = findObstacle(area, view, scene.overlaysAt(timeAt(frame)), timeline.resolution);
    if (what === null) {
      const height = letterHeight(area, clip, view, timeline.resolution);
      if (height !== null && height < MIN_LETTER_PX) what = "too small or too much from the side to make out";
      if (height !== null) letterPx = Math.max(letterPx ?? 0, height);
    }
    if (what === null) readable.push(...frames.slice(i, i + group));
    else obstacle ??= { what, timeSec: timeAt(frame) };
  }
  return { frames: readable, ...(letterPx !== undefined ? { letterPx: Number(letterPx.toFixed(1)) } : {}), ...(obstacle ? { obstacle } : {}) };
}

/**
 * Longest time during which one of these is on, in seconds of the video. Two phones or two shots that show it
 * at the same time count once, and a cut between two that show it is no break. A crossfade between them is no
 * break either, but its frames do not count.
 */
function longestRunSec(shown: Array<{ showing: Showing; frames: number[] }>, timeline: NormalizedTimeline): number {
  const on = new Set(shown.flatMap(({ showing: { shot }, frames }) => frames.map((frame) => shot.outputStartFrame + frame)));
  const fades = timeline.shots.flatMap(({ outputStartFrame, transitionIn }) => Array.from({ length: transitionIn.overlapFrames }, (_, i) => outputStartFrame + i));
  const faded = new Set(fades);
  let [longest, run, last] = [0, 0, -1];
  for (const frame of [...on].sort((a, b) => a - b)) {
    let next = last + 1;
    while (next < frame && faded.has(next)) next++;
    run = next === frame ? run + 1 : 1;
    longest = Math.max(longest, run);
    last = frame;
  }
  return longest / timeline.fps;
}

/** What to change so that the recording reaches the moment. */
function adviseTiming(showings: Showing[], moment: MomentConfig, needSec: number, fps: number): { suggestedFix: string; shotId?: string; fix?: IssueFix } {
  const words = (suggestedFix: string) => ({ suggestedFix });
  if (showings.length === 0) return words("No shot plays this recording: set its path in a screenSegment, or remove it from recordings.");
  const reach = ({ clip, shot }: Showing) => clip.range.sourceStartSec + (shot.frameCount / fps - clip.range.playAtSec) * clip.range.playbackRate;
  const startsBefore = showings.filter(({ clip }) => clip.range.sourceStartSec <= moment.startSec + TIME_TOLERANCE_SEC);
  const nearest = (startsBefore.length ? startsBefore : showings).reduce((a, b) => (reach(b) > reach(a) ? b : a));
  const { shot, clip } = nearest;
  const { sourceStartSec, sourceEndSec, playbackRate, playAtSec } = clip.range;
  if (sourceStartSec > moment.startSec + TIME_TOLERANCE_SEC) return words(`Shot "${shot.id}" starts the recording at ${seconds(sourceStartSec)}; set its startSec to ${seconds(moment.startSec)} or earlier.`);
  if (sourceEndSec <= moment.startSec + TIME_TOLERANCE_SEC) return words(`Shot "${shot.id}" ends the recording at ${seconds(sourceEndSec)}; set its endSec to more than ${seconds(moment.startSec)}, or leave it out.`);
  if (moment.kind === "result" && moment.endSec !== undefined && (moment.endSec - moment.startSec) / playbackRate < needSec - TIME_TOLERANCE_SEC) {
    return words(`Its endSec ends it after ${seconds(moment.endSec - moment.startSec)} of the recording. If the result stays in the picture, leave out endSec; the held last frame counts. If it really passes that soon, end the screenSegment of shot "${shot.id}" (endSec) while it shows, which holds the picture.`);
  }
  const needed = playAtSec + (moment.startSec - sourceStartSec) / playbackRate + needSec;
  const wantedSec = Math.ceil(needed * fps - 1e-6) / fps;
  const addSec = Math.ceil((wantedSec - shot.frameCount / fps) * 10 - 1e-6) / 10;
  return {
    suggestedFix: `Shot "${shot.id}" plays the recording from ${seconds(sourceStartSec)} to ${seconds(Math.min(sourceEndSec, reach(nearest)))}. ` +
      `Make it at least ${seconds(wantedSec)} long, or start the recording later. If the length of the video is fixed, take the time from another shot.`,
    ...(addSec > 0 ? { shotId: shot.id, fix: { addSec } } : {}),
  };
}

/** Times in the recording that do not exist in it. */
function findImpossibleTime(moment: MomentConfig, showings: Showing[]): string | null {
  const clip = showings[0]?.clip;
  if (!clip) return null;
  const { timeline, info } = clip.probe;
  if (!timeline.still && moment.startSec >= timeline.endSec - TIME_TOLERANCE_SEC) return `it starts at ${seconds(moment.startSec)}, but the recording is ${seconds(timeline.endSec)} long`;
  if (!timeline.still && moment.endSec !== undefined && moment.endSec > timeline.endSec + 0.05) return `it ends at ${seconds(moment.endSec)}, but the recording is ${seconds(timeline.endSec)} long`;
  if (!moment.rect) return null;
  const [x, y, w, h] = moment.rect;
  return x + w > info.displayWidth + 0.5 || y + h > info.displayHeight + 0.5
    ? `its rect [${moment.rect.join(", ")}] is not inside the ${Math.round(info.displayWidth)}x${Math.round(info.displayHeight)} recording`
    : null;
}

export interface MomentReport {
  issues: MomentIssue[];
  sightings: MomentSighting[];
}

/** A change counts as played when this much of it, with the moment before and after, is played. */
const MIN_REPEATED_SHARE = 0.6;
const AROUND_CHANGE_SEC = 0.05;
/** Share of the recording a change has to cover. A blinking cursor or the clock may play twice; a typed word may not. */
const MIN_NOTICED_AREA = 0.005;

const analyses = new Map<string, Promise<RecordingAnalysis>>();
const MAX_KEPT_ANALYSES = 8;

/** Every change of a recording. Several checks ask for it, and it takes about a second. */
async function changesOf(file: string): Promise<RecordingAnalysis> {
  const { size, mtimeMs } = await stat(file.replace(/^file:/i, ""));
  const key = `${path.resolve(file)}|${size}|${mtimeMs}`;
  const known = analyses.get(key);
  const analyze = () => analyzeRecording({ videoPath: file, maxEvents: Number.MAX_SAFE_INTEGER });
  // Another render may have started it and been stopped.
  if (known) return known.catch(analyze);
  const analysis = analyze();
  analyses.set(key, analysis);
  // One that failed or was stopped says nothing about the next attempt.
  analysis.catch(() => analyses.delete(key));
  if (analyses.size > MAX_KEPT_ANALYSES) analyses.delete(analyses.keys().next().value!);
  return analysis;
}

/** Changes of a recording that the viewer sees play in more than one shot, such as the same page opening twice. */
export async function findRepeatedParts(scene: MomentScene): Promise<MomentIssue[]> {
  const { timeline } = scene;
  const issues: MomentIssue[] = [];
  const byFile = new Map<string, Showing[]>();
  // A draft may name a recording that is not there yet. Rendering reports that; here there is nothing to compare.
  const readable: MomentScene = { ...scene, clipsOf: (shot, deviceIndex) => scene.clipsOf(shot, deviceIndex).catch(() => undefined) };
  for (const showing of await findShowings(readable)) {
    if (showing.clip.probe.timeline.still) continue;
    const file = path.resolve(showing.clip.segment.path);
    byFile.set(file, [...(byFile.get(file) ?? []), showing]);
  }
  for (const [file, showings] of byFile) {
    if (new Set(showings.map(({ shot }) => shot)).size < 2) continue;
    const { media, events } = await changesOf(file);
    for (const event of events) {
      if (event.rect[2] * event.rect[3] < MIN_NOTICED_AREA * media.displayWidth * media.displayHeight) continue;
      const part = { startSec: Math.max(0, event.startSec - AROUND_CHANGE_SEC), endSec: event.endSec + AROUND_CHANGE_SEC };
      const playing = showings.flatMap((showing) => {
        const step = showing.clip.range.playbackRate / timeline.fps;
        const frames = showing.clip.frames.flatMap(({ hold, sourceTimeSec }, i) =>
          i < showing.shot.frameCount && hold === null && sourceTimeSec + step > part.startSec && sourceTimeSec < part.endSec ? [i] : []);
        return playedSec([{ showing, frames }], part, timeline.fps) >= (part.endSec - part.startSec) * MIN_REPEATED_SHARE ? [{ showing, frame: frames[frames.length >> 1]! }] : [];
      });
      // Where the phone is takes far longer to find out than what it plays.
      if (new Set(playing.map(({ showing }) => showing.shot)).size < 2) continue;
      const shots = [...new Set(playing.filter(({ showing, frame }) => isCentreInView(scene, showing, frame, event.rect)).map(({ showing }) => showing.shot))];
      const again = shots[1];
      if (!again || issues.some((issue) => issue.shotId === again.id)) continue;
      issues.push({
        code: "REPEATED_PART", shotId: again.id, timeSec: Number((again.outputStartFrame / timeline.fps).toFixed(2)),
        measuredValue: `${seconds(event.startSec)} to ${seconds(event.endSec)} of the recording plays in ${shots.map(({ id }) => id).join(", ")}`,
        threshold: "each change of the recording plays once",
        message: `Shot "${again.id}" plays a change that the viewer has just seen in "${shots[0]!.id}".`,
        suggestedFix: `Start the recording in "${again.id}" after ${seconds(event.endSec)}, when the picture has settled, or show another part.`,
        fix: { playFromSec: Number((event.endSec + AROUND_CHANGE_SEC).toFixed(2)), stopEarlier: { shotId: shots[0]!.id, endSec: Number(part.startSec.toFixed(2)) } },
      });
    }
  }
  return issues;
}

/** Changes this long before the time given for a result can still be what it is the result of. */
const EARLY_SEC = 0.3;

/**
 * Compares what the author says about a recording with what happens in it. Nobody but the author knows what
 * a change means, but where nothing changes there is no action, and no result of one.
 */
export async function findDoubtfulMoments(timeline: NormalizedTimeline): Promise<MomentIssue[]> {
  const issues: MomentIssue[] = [];
  for (const { path: file, moments } of timeline.recordings) {
    const known = moments.filter((moment) => moment.rect);
    if (known.length === 0) continue;
    const analysis = await changesOf(file).catch(() => null);
    // A picture does not change, so there is nothing to compare.
    if (!analysis || analysis.frameCount < 2) continue;
    const { events } = analysis;
    const touches = (a: RecordingRect, b: RecordingRect) => a[0] < b[0] + b[2] && b[0] < a[0] + a[2] && a[1] < b[1] + b[3] && b[1] < a[1] + a[3];
    for (const moment of known) {
      const here = events.filter((event) => touches(event.rect, moment.rect as RecordingRect));
      const found = moment.kind === "action"
        ? here.some((event) => event.startSec <= moment.endSec! + EARLY_SEC && event.endSec >= moment.startSec - EARLY_SEC)
        : here.some((event) => event.startSec <= moment.startSec + EARLY_SEC);
      if (found) continue;
      const next = here.find((event) => event.startSec > moment.startSec);
      issues.push({
        code: "MOMENT_LOOKS_WRONG", momentId: moment.id,
        measuredValue: moment.kind === "action" ? `nothing changes there from ${seconds(moment.startSec)} to ${seconds(moment.endSec!)}` : `nothing has changed there by ${seconds(moment.startSec)}`,
        threshold: moment.kind === "action" ? "something happens during an action" : "a result differs from what was there before",
        message: `The ${moment.kind} "${moment.id}"${moment.expect ? ` (${moment.expect})` : ""} may have a wrong time or place: ${moment.kind === "action" ? "nothing happens in its rect meanwhile" : "its rect looks the same from the start of the recording on"}.`,
        suggestedFix: next
          ? `The place changes from ${seconds(next.startSec)} to ${seconds(next.endSec)}. If that is it, set startSec to ${seconds(moment.kind === "action" ? next.startSec : next.endSec)}${moment.kind === "action" ? ` and endSec to ${seconds(next.endSec)}` : ""}.`
          : "Run analyze-app on the recording and compare its list of changes with the rect. If the recording starts with the result already there, use one that also shows how it comes about.",
      });
    }
    // What the recording goes on to do, and nobody mentions or shows, may be the result the video is about.
    const lastResult = Math.max(...moments.filter(({ kind }) => kind === "result").map(({ startSec }) => startSec));
    const later = events.filter((event) => event.kind === "screen" && event.startSec > lastResult + EARLY_SEC && event.stillSec >= 0.5).at(-1);
    const id = moments.find(({ kind, startSec }) => kind === "result" && startSec === lastResult)?.id;
    // With a wrong time, everything that follows comes from that.
    if (id && later && !issues.some((issue) => issue.momentId === id)) {
      issues.push({
        code: "MOMENT_LOOKS_WRONG", momentId: id, measuredValue: `the screen changes again at ${seconds(later.startSec)}`, threshold: "the last result is what the recording ends with",
        message: `After the result "${id}" the recording goes on to another screen at ${seconds(later.startSec)}, which the scene does not name.`,
        suggestedFix: "Look at that screen (analyze-app). If it is what the app has done, name it as the result and show it. If it is another feature, leave this as it is.",
      });
    }
  }
  return issues;
}

function isCentreInView(scene: MomentScene, { shot, deviceIndex, display, clip }: Showing, frame: number, rect: RecordingRect): boolean {
  const view = scene.viewAt(shot, deviceIndex, frame, display);
  const { width, height } = scene.timeline.resolution;
  if (view.opacity < 0.5 || view.blurPx > (MAX_READABLE_BLUR_PX * Math.min(width, height)) / 1080) return false;
  const { area } = areaOnDisplay(clip, rect);
  const at = view.toFrame(area.x + area.width / 2, area.y + area.height / 2);
  return at !== null && at[0] >= 0 && at[0] < width && at[1] >= 0 && at[1] < height;
}

/** Texts are compared with the phones this often. */
const CROSSING_STEP_SEC = 0.1;
/** A text collides with a phone when this share of it lies on the phone for this long. Less is the empty space around its letters. */
const CROSSING_SHARE = 0.25;
const MIN_CROSSING_SEC = 0.2;

/**
 * Texts that stand free in part of a shot and lie on a phone in another part, because the phone moves. A
 * text that lies on the phone all the time was placed there; its contrast is checked elsewhere.
 */
export function findTextsCrossingPhones(scene: MomentScene): MomentIssue[] {
  const { timeline } = scene;
  const { fps } = timeline;
  const maxBlurPx = (MAX_READABLE_BLUR_PX * Math.min(timeline.resolution.width, timeline.resolution.height)) / 1080;
  const step = Math.max(1, Math.round(CROSSING_STEP_SEC * fps));
  const issues: MomentIssue[] = [];
  for (const shot of timeline.shots) {
    if (shot.kind !== "device") continue;
    const samples = new Map<string, Array<{ timeSec: number; crossing: boolean; free: boolean }>>();
    const sample = (frame: number): boolean => {
      let near = false;
      const timeSec = (shot.outputStartFrame + frame) / fps;
      const texts = scene.overlaysAt(timeSec).filter(({ overlay }) =>
        overlay.kind !== "logo" && overlay.kind !== "callout" && overlay.kind !== "donut_chart" && !overlay.allowScreenOverlap && !((overlay.backdrop?.opacity ?? 0) >= 0.35));
      if (texts.length === 0) return near;
      const views = shot.devices.map((_, deviceIndex) => scene.viewAt(shot, deviceIndex, frame, "main")).filter(({ opacity, blurPx }) => opacity >= 0.5 && blurPx <= maxBlurPx);
      for (const { overlay, rect } of texts) {
        let covered = 0;
        for (let row = 0; row < GRID; row++) {
          for (let col = 0; col < GRID; col++) {
            const [x, y] = [rect.x + (rect.width * (col + 0.5)) / GRID, rect.y + (rect.height * (row + 0.5)) / GRID];
            if (views.some((view) => view.covers(x, y))) covered++;
          }
        }
        samples.set(overlay.id, [...(samples.get(overlay.id) ?? []), { timeSec, crossing: covered >= CROSSING_SHARE * GRID * GRID, free: covered <= (CROSSING_SHARE * GRID * GRID) / 4 }]);
        near ||= covered > 0;
      }
      return near;
    };
    // Projecting a phone is slow. The steps between two samples that are free need no look.
    const near = new Map<number, boolean>();
    for (let frame = 0; frame < shot.frameCount; frame += 2 * step) near.set(frame, sample(frame));
    for (let frame = step; frame < shot.frameCount; frame += 2 * step) if (near.get(frame - step) || near.get(frame + step)) sample(frame);
    for (const [overlayId, unsorted] of samples) {
      const all = unsorted.sort((a, b) => a.timeSec - b.timeSec);
      const crossing = all.filter(({ crossing }) => crossing);
      // A phone that sways at the edge of a text does not pass under it.
      if (!all.some(({ free }) => free) || (crossing.length * step) / fps < MIN_CROSSING_SEC - 0.5 / fps) continue;
      const from = crossing[0]!.timeSec;
      const to = crossing.at(-1)!.timeSec + step / fps;
      const fix: IssueFix = all.at(-1)!.free ? { startSec: Math.ceil(to * 20 - 1e-6) / 20 } : all[0]!.free ? { endSec: Math.floor(from * 20 + 1e-6) / 20 } : {};
      const advice = all.at(-1)!.free
        ? `Start the text at ${seconds(to)} (startSec)`
        : all[0]!.free ? `End the text at ${seconds(from)} (endSec)` : "Move the text away from the path of the phone";
      issues.push({
        code: "TEXT_CROSSES_PHONE", shotId: shot.id, overlayId, timeSec: Number(from.toFixed(2)),
        measuredValue: `on the phone from ${seconds(from)} to ${seconds(to)}`, threshold: "free of the phone while it moves",
        message: `The phone passes under the text "${overlayId}", which stands free in the rest of shot "${shot.id}".`,
        suggestedFix: `${advice}, or change the camera of the shot so that the phone reaches its place sooner. If the text then has too little time, make the shot longer.`,
        fix,
      });
    }
  }
  return issues;
}

const NEEDED: Record<VideoPurpose, ReadonlyArray<MomentConfig["kind"]>> = { feature_demo: ["result"], tutorial: ["action", "result"], brand: [], device: [], mood: [] };

/** What the video is for. Whoever lists a recording and says nothing else means to show what is in it. */
export function purposeOf(timeline: NormalizedTimeline): VideoPurpose | undefined {
  return timeline.purpose ?? (timeline.recordings.length > 0 ? "feature_demo" : undefined);
}

/** Moments a video for this purpose cannot do without, and which its author has not named. */
function findMissingMoments(timeline: NormalizedTimeline): MomentIssue[] {
  const purpose = purposeOf(timeline);
  if (!purpose) return [];
  const moments = timeline.recordings.flatMap((recording) => recording.moments);
  const why = timeline.purpose ? `A video with purpose "${purpose}"` : "A video that lists its recording, and gives no other purpose,";
  return NEEDED[purpose].flatMap((kind): MomentIssue[] => {
    const named = moments.filter((moment) => moment.kind === kind);
    if (named.length === 0) {
      return [{
        code: "MOMENT_MISSING", measuredValue: `no ${kind} in recordings`, threshold: `a ${kind}`,
        message: `${why} has to show ${kind === "result" ? "what the app has done" : "what the user does"}, but the scene names no ${kind}.`,
        suggestedFix: `Find it in the recording (analyze-app <recording> --out events.png), add it to recordings[].moments with kind "${kind}", its time and rect, and let a shot show it. If the video promises nothing about the app, say so with purpose "brand", "device" or "mood"; that is for the creator to decide.`,
      }];
    }
    const placed = named.some((moment) => moment.rect);
    return placed ? [] : [{
      code: "MOMENT_WITHOUT_PLACE", momentId: named[0]!.id, measuredValue: "no rect", threshold: "the rect of the moment in the recording",
      message: `The ${kind} "${named[0]!.id}" does not say where it is, so nobody can check that a viewer sees it.`,
      suggestedFix: "Give it a rect: [x, y, width, height] in pixels of the recording. analyze-app lists the place of every change.",
    }];
  });
}

/** Nothing says what the video is for, although its phones play a recording. */
export function findUnstatedPurpose(timeline: NormalizedTimeline): MomentIssue[] {
  const isStill = (file: string) => /\.(png|jpe?g|webp|bmp|gif)$/i.test(file);
  const shot = purposeOf(timeline) ? undefined : timeline.shots.find((candidate) => candidate.devices.some(({ screenSegment }) => screenSegment && !isStill(screenSegment.path)));
  if (!shot) return [];
  return [{
    code: "PURPOSE_NOT_STATED", shotId: shot.id, measuredValue: "no purpose and no recordings in the scene", threshold: "a purpose",
    message: `Shot "${shot.id}" plays a recording, but the scene does not say what the video is for, so nothing checks that a viewer sees what the app does.`,
    suggestedFix: 'For a video about the app set purpose "feature_demo" (or "tutorial") and list the recording in recordings with its action and result moments. For one that promises nothing about the app set "brand", "device" or "mood".',
  }];
}

/** What is missing from the scene itself, without a look at any recording. */
export const findUnsaid = (timeline: NormalizedTimeline): MomentIssue[] => [
  ...findPlaceholders(timeline.overlays), ...findMissingMoments(timeline),
  ...timeline.recordings.flatMap(({ moments }) => moments.filter((moment) => moment.check).map((moment): MomentIssue => ({
    code: "MOMENT_UNRESOLVED", momentId: moment.id, measuredValue: moment.check!, threshold: "nothing left to check",
    message: `The ${moment.kind} "${moment.id}" is not settled: ${moment.check}`,
    suggestedFix: "Look at the recording (analyze-app), set startSec, endSec and rect, and then take the check field out.",
  }))),
];

/** Finds unreplaced template text, recordings that have changed, and moments a viewer does not get to see. */
export async function checkSceneMoments(scene: MomentScene): Promise<MomentReport> {
  const { timeline } = scene;
  const { fps } = timeline;
  const issues = findUnsaid(timeline);
  const sightings: MomentSighting[] = [];
  const allShowings = await findShowings(scene);
  for (const recording of timeline.recordings) {
    const problem = await findRecordingProblem(recording);
    if (problem) issues.push(problem);
    const showings = allShowings.filter(({ clip }) => samePath(clip.segment.path, recording.path));
    for (const moment of recording.moments) {
      const name = `The ${moment.kind} "${moment.id}"${moment.expect ? ` (${moment.expect})` : ""}`;
      const impossible = findImpossibleTime(moment, showings);
      const played = showings.map((showing) => ({ showing, frames: framesShowing(showing, moment, timeline) })).filter(({ frames }) => frames.length > 0);
      const views = played.map((entry) => ({ ...entry, view: readableFrames(scene, entry.showing, entry.frames, moment) }));
      const seen = views.map(({ showing, view }) => ({ showing, frames: view.frames }));
      const totalSec = (shown: typeof seen) => new Set(shown.flatMap(({ showing: { shot }, frames }) => frames.map((frame) => shot.outputStartFrame + frame))).size / fps;
      // A result has to stay for a while. An action may be cut between two keystrokes.
      const lengthOf = (shown: typeof seen) => (moment.kind === "result" ? longestRunSec(shown, timeline) : totalSec(shown));
      const shownSec = lengthOf(played);
      const readableSec = lengthOf(seen);
      const letterPx = Math.max(0, ...views.map(({ view }) => view.letterPx ?? 0));
      sightings.push({
        recording: recording.path, momentId: moment.id, kind: moment.kind, shownSec: Number(shownSec.toFixed(3)), readableSec: Number(readableSec.toFixed(3)),
        ...(letterPx > 0 ? { letterPx } : {}),
        shots: played.map(({ showing: { shot, deviceIndex }, frames }) => ({
          shotId: shot.id, deviceId: shot.devices[deviceIndex]!.id,
          fromSec: Number(((shot.outputStartFrame + frames[0]!) / fps).toFixed(3)), toSec: Number(((shot.outputStartFrame + frames[frames.length - 1]! + 1) / fps).toFixed(3)),
        })),
      });
      const at = played[0] ? { shotId: played[0].showing.shot.id } : {};
      if (impossible) {
        issues.push({
          code: "MOMENT_NOT_SHOWN", momentId: moment.id, ...at, measuredValue: impossible, threshold: "a time and place inside the recording",
          message: `${name} is not in "${recording.path}": ${impossible}.`,
          suggestedFix: "Read the time and place again from this recording. If it does not contain the moment, use a recording that does, or remove the moment and the shot about it.",
        });
        continue;
      }
      let needSec: number;
      let enough: boolean;
      let measured: string;
      if (moment.kind === "result") {
        needSec = moment.minVisibleSec ?? MIN_RESULT_SEC;
        enough = shownSec >= needSec - 0.5 / fps;
        measured = `${seconds(shownSec)} on screen`;
      } else {
        const endSec = moment.endSec!;
        const length = endSec - moment.startSec;
        const covered = playedSec(played, { startSec: moment.startSec, endSec }, fps);
        needSec = length;
        enough = played.length > 0 && covered >= length * MIN_ACTION_SHARE - 1 / fps;
        measured = `${seconds(covered)} of ${seconds(length)} played`;
      }
      if (!enough) {
        issues.push({
          code: "MOMENT_NOT_SHOWN", momentId: moment.id, ...at, measuredValue: measured,
          threshold: moment.kind === "result" ? `>= ${seconds(needSec)}` : `>= ${MIN_ACTION_SHARE * 100}% of the action`,
          message: `${name} is ${shownSec > 0 ? "cut short" : "never shown"}: ${measured}.`,
          ...adviseTiming(showings, moment, needSec, fps),
        });
        continue;
      }
      if (moment.kind === "action" && shownSec < Math.min(MIN_ACTION_SEC, needSec) - 1.5 / fps) {
        issues.push({
          code: "MOMENT_NOT_SHOWN", momentId: moment.id, ...at, measuredValue: `over in ${seconds(shownSec)}`, threshold: `>= ${seconds(Math.min(MIN_ACTION_SEC, needSec))}`,
          message: `${name} takes ${seconds(needSec)} in the recording and is over in ${seconds(shownSec)} of the video, too fast to follow.`,
          suggestedFix: `Lower playbackRate in shot "${played[0]!.showing.shot.id}".`,
        });
        continue;
      }
      // An action that also plays out of view somewhere is not worse for it: each part has to be seen once.
      const [seenSec, needSeenSec] = moment.kind === "result" ? [readableSec, needSec] : [
        playedSec(views.map(({ showing, view }) => ({ showing, frames: view.frames })), { startSec: moment.startSec, endSec: moment.endSec! }, fps),
        (moment.endSec! - moment.startSec) * MIN_ACTION_READABLE_SHARE,
      ];
      const obstructed = views.filter(({ view }) => view.obstacle);
      if (obstructed.length === 0 || seenSec >= needSeenSec - 0.5 / fps) continue;
      // The shot that shows the most of it is the one to correct.
      const hidden = obstructed.reduce((a, b) => (b.view.frames.length >= a.view.frames.length ? b : a));
      const { what, timeSec } = hidden.view.obstacle!;
      issues.push({
        code: "MOMENT_HIDDEN", momentId: moment.id, shotId: hidden.showing.shot.id, timeSec: Number(timeSec.toFixed(2)),
        measuredValue: `${seconds(seenSec)} in view of ${seconds(moment.kind === "result" ? shownSec : needSec)}`, threshold: `>= ${seconds(needSeenSec)} in view`,
        message: `${name} plays but cannot be seen for long enough: at ${seconds(timeSec)} it is ${what}.`,
        suggestedFix: what === TURNED_AWAY
          ? `Let it play while the display faces the camera: in shot "${hidden.showing.shot.id}" hold the recording until the turn is over (playAtSec) and let the next shot continue from where this one stops, or show it in the next shot only.`
          : `Look at the frame with probe --time ${timeSec.toFixed(2)}, then move the camera of shot "${hidden.showing.shot.id}" or what lies in front. A close-up made with action keeps its rect clear.`,
      });
    }
  }
  return { issues, sightings };
}

/** Homography from the renderer, row by row: pixel (x, y, 1) to (u w, v w, w). */
export function screenLocator(h: readonly number[]): ScreenLocator {
  return (x, y) => {
    const w = h[6]! * x + h[7]! * y + h[8]!;
    if (Math.abs(w) < 1e-12) return null;
    return [(h[0]! * x + h[1]! * y + h[2]!) / w, (h[3]! * x + h[4]! * y + h[5]!) / w];
  };
}
