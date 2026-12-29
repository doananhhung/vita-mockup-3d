/**
 * The frames of a video worth looking at: where a text, an effect, the app or the shot changes. Frames at even
 * distances miss a title that names one thing while the ring is still on another.
 */
import type { NormalizedTimeline, ResolvedShot } from "../scene/schema.js";
import type { MomentSighting } from "./moments.js";
import type { RecordingEvent } from "./recording.js";

export interface KeyMoment {
  /** Frame of the finished video. */
  frame: number;
  timeSec: number;
  shotId: string;
  /** What changes here. */
  why: string[];
  /** Texts and effects on screen in this frame. Compare them with the picture. */
  texts: string[];
  effects: string[];
}

/** A moment that is not on the sheet. */
export interface LeftOutMoment {
  timeSec: number;
  shotId: string;
  why: string[];
  /** The scene names it in `recordings`, so it matters. */
  declared: boolean;
}

const MAX_MOMENTS = 30;
/** Changes closer than this are one look. */
const SAME_LOOK_SEC = 0.12;
const CHANGES_PER_SHOT = 3;

/**
 * Lower comes first when there is no room for all: what the author named in `recordings`, both sides of each
 * shot, texts and effects, the largest changes of the app. The other changes are only reported.
 */
const [DECLARED, EDGE, DETAIL, CHANGE, REPORTED] = [0, 1, 2, 3, 4];

/** `events` are the changes of each recording, by its path as the shots name it. `sightings` say when the declared moments are on screen. */
export function findKeyMoments(
  timeline: NormalizedTimeline, events: ReadonlyMap<string, readonly RecordingEvent[]>, sightings: readonly MomentSighting[] = [],
): { moments: KeyMoment[]; leftOut: LeftOutMoment[] } {
  const { fps, shots, overlays } = timeline;
  const last = timeline.outputTotalFrames - 1;
  const found: Array<{ frame: number; why: string; rank: number }> = [];
  const add = (frame: number, why: string, rank: number) => found.push({ frame: Math.max(0, Math.min(last, Math.round(frame))), why, rank });

  for (const { momentId, kind, shots: seen } of sightings) {
    // A result once it is there, an action once it is done. When it is on in several shots, the first counts.
    seen.forEach(({ fromSec, toSec }, i) => {
      const lastFrame = toSec * fps - 1;
      add(kind === "action" ? lastFrame : Math.min(lastFrame, fromSec * fps + 1), `${kind}: ${momentId}`, i === 0 ? DECLARED : DETAIL);
    });
  }
  add(0, "start", EDGE);
  add(last, "end", EDGE);
  shots.forEach((shot, i) => {
    const start = shot.outputStartFrame;
    const overlap = shot.transitionIn.overlapFrames;
    if (i > 0) {
      add(start - 1, `before ${shot.id}`, EDGE);
      // Slides and zooms are not drawn in stills, so only their two sides are shown.
      if (overlap > 0 && shot.transitionIn.type === "crossfade") add(start + overlap / 2, `crossfade to ${shot.id}`, EDGE);
      add(start + overlap, `${shot.id} starts`, EDGE);
    }
    for (const item of shot.emphasis ?? []) {
      const [from, to] = [item.startSec + item.easeSec, item.endSec - item.easeSec];
      const middle = (item.startSec + item.endSec) / 2;
      const at = (sec: number) => start + Math.min(shot.frameCount - 1, sec * fps);
      if (to - from < SAME_LOOK_SEC) add(at(middle), `${item.type} ${item.id}`, DETAIL);
      else {
        add(at(from), `${item.type} ${item.id} drawn`, DETAIL);
        add(at(to) - 1, `${item.type} ${item.id} leaves`, DETAIL);
      }
    }
    changesIn(shot, events, fps).forEach(({ frame, id }, i) => add(start + frame, `app: ${id}`, i < CHANGES_PER_SHOT ? CHANGE : REPORTED));
  });
  for (const overlay of overlays) {
    const from = overlay.startSec + overlay.enterDurationSec;
    const to = overlay.endSec - (overlay.exitAnimation === "none" ? 0 : overlay.exitDurationSec);
    if (to - from < SAME_LOOK_SEC) add(((overlay.startSec + overlay.endSec) / 2) * fps, `text ${overlay.id}`, DETAIL);
    else {
      add(from * fps, `text ${overlay.id} in`, DETAIL);
      add(to * fps - 1, `text ${overlay.id} leaves`, DETAIL);
    }
  }

  const shotAt = (frame: number): ResolvedShot => shots.filter((shot) => frame >= shot.outputStartFrame).at(-1) ?? shots[0]!;
  const looks: Array<{ frame: number; why: string[]; rank: number }> = [];
  for (const one of found.sort((a, b) => a.rank - b.rank || a.frame - b.frame)) {
    const same = looks.find((look) => Math.abs(look.frame - one.frame) <= SAME_LOOK_SEC * fps && shotAt(look.frame) === shotAt(one.frame) && (one.rank > EDGE || look.frame === one.frame));
    if (!same) looks.push({ frame: one.frame, why: [one.why], rank: one.rank });
    else if (!same.why.includes(one.why)) same.why.push(one.why);
  }
  const inOrder = (a: { frame: number }, b: { frame: number }) => a.frame - b.frame;
  const kept = looks.filter(({ rank }) => rank < REPORTED).slice(0, MAX_MOMENTS);
  const leftOut = looks.filter((look) => !kept.includes(look)).sort(inOrder);
  return {
    leftOut: leftOut.map(({ frame, why, rank }) => ({ timeSec: Number((frame / fps).toFixed(2)), shotId: shotAt(frame).id, why, declared: rank === DECLARED })),
    moments: kept.sort(inOrder).map(({ frame, why }) => {
      const shot = shotAt(frame);
      const sec = frame / fps;
      return {
        frame, timeSec: Number(sec.toFixed(2)), shotId: shot.id, why,
        texts: overlays.filter((overlay) => sec >= overlay.startSec && sec < overlay.endSec).map((overlay) => overlay.text?.replace(/\s*\n\s*/g, " ") || overlay.id),
        // Two shots are on screen while one fades into the other.
        effects: shots.flatMap(({ emphasis, outputStartFrame, frameCount }) => {
          const local = frame - outputStartFrame;
          return local < 0 || local >= frameCount ? [] : (emphasis ?? []).filter((item) => local / fps >= item.startSec && local / fps < item.endSec).map((item) => item.id);
        }),
      };
    }),
  };
}

/** The changes that play in a shot, the largest first, at the frame in which each has settled. */
function changesIn(shot: ResolvedShot, events: ReadonlyMap<string, readonly RecordingEvent[]>, fps: number): Array<{ frame: number; id: string }> {
  return shot.devices.flatMap(({ screenSegment }) => (screenSegment ? (events.get(screenSegment.path) ?? []).flatMap((event) => {
    const frame = Math.ceil(((screenSegment.playAtSec ?? 0) + (event.endSec - (screenSegment.startSec ?? 0)) / (screenSegment.playbackRate ?? 1)) * fps) + 1;
    const plays = frame >= 0 && frame < shot.frameCount && (screenSegment.endSec === undefined || event.endSec <= screenSegment.endSec);
    return plays ? [{ frame, id: event.id, size: event.rect[2] * event.rect[3] }] : [];
  }) : [])).sort((a, b) => b.size - a.size);
}
