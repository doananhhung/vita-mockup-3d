/**
 * The frames of a video worth looking at: where a text, an effect, the app or the shot changes. Frames at even
 * distances miss a title that names one thing while the ring is still on another.
 */
import type { NormalizedTimeline, ResolvedShot } from "../scene/schema.js";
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

const MAX_MOMENTS = 30;
/** Changes closer than this are one look. */
const SAME_LOOK_SEC = 0.12;
const CHANGES_PER_SHOT = 3;

/** Lower comes first when there is no room for all. */
type Rank = 0 | 1 | 2;

/** `events` are the changes of each recording, by its path as the shots name it. */
export function findKeyMoments(timeline: NormalizedTimeline, events: ReadonlyMap<string, readonly RecordingEvent[]>): { moments: KeyMoment[]; leftOut: number } {
  const { fps, shots, overlays } = timeline;
  const last = timeline.outputTotalFrames - 1;
  const found: Array<{ frame: number; why: string; rank: Rank }> = [];
  const add = (frame: number, why: string, rank: Rank) => found.push({ frame: Math.max(0, Math.min(last, Math.round(frame))), why, rank });

  add(0, "start", 0);
  add(last, "end", 0);
  shots.forEach((shot, i) => {
    const start = shot.outputStartFrame;
    const overlap = shot.transitionIn.overlapFrames;
    if (i > 0) {
      add(start - 1, `before ${shot.id}`, 0);
      // Slides and zooms are not drawn in stills, so only their two sides are shown.
      if (overlap > 0 && shot.transitionIn.type === "crossfade") add(start + overlap / 2, `crossfade to ${shot.id}`, 0);
      add(start + overlap, `${shot.id} starts`, 0);
    }
    for (const item of shot.emphasis ?? []) {
      const [from, to] = [item.startSec + item.easeSec, item.endSec - item.easeSec];
      const middle = (item.startSec + item.endSec) / 2;
      const at = (sec: number) => start + Math.min(shot.frameCount - 1, sec * fps);
      if (to - from < SAME_LOOK_SEC) add(at(middle), `${item.type} ${item.id}`, 1);
      else {
        add(at(from), `${item.type} ${item.id} drawn`, 1);
        add(at(to) - 1, `${item.type} ${item.id} leaves`, 1);
      }
    }
    for (const { frame, id } of changesIn(shot, events, fps)) add(start + frame, `app: ${id}`, 2);
  });
  for (const overlay of overlays) {
    const from = overlay.startSec + overlay.enterDurationSec;
    const to = overlay.endSec - (overlay.exitAnimation === "none" ? 0 : overlay.exitDurationSec);
    if (to - from < SAME_LOOK_SEC) add(((overlay.startSec + overlay.endSec) / 2) * fps, `text ${overlay.id}`, 1);
    else {
      add(from * fps, `text ${overlay.id} in`, 1);
      add(to * fps - 1, `text ${overlay.id} leaves`, 1);
    }
  }

  const shotAt = (frame: number): ResolvedShot => shots.filter((shot) => frame >= shot.outputStartFrame).at(-1) ?? shots[0]!;
  const looks: Array<{ frame: number; why: string[]; rank: Rank }> = [];
  for (const one of found.sort((a, b) => a.rank - b.rank || a.frame - b.frame)) {
    const same = looks.find((look) => Math.abs(look.frame - one.frame) <= SAME_LOOK_SEC * fps && shotAt(look.frame) === shotAt(one.frame) && (look.rank > 0 || one.rank > 0 || look.frame === one.frame));
    if (!same) looks.push({ frame: one.frame, why: [one.why], rank: one.rank });
    else if (!same.why.includes(one.why)) same.why.push(one.why);
  }
  const kept = looks.slice(0, MAX_MOMENTS).sort((a, b) => a.frame - b.frame);
  return {
    leftOut: looks.length - kept.length,
    moments: kept.map(({ frame, why }) => {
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

/** The largest changes that play in a shot, at the frame in which each has settled. */
function changesIn(shot: ResolvedShot, events: ReadonlyMap<string, readonly RecordingEvent[]>, fps: number): Array<{ frame: number; id: string }> {
  return shot.devices.flatMap(({ screenSegment }) => (screenSegment ? (events.get(screenSegment.path) ?? []).flatMap((event) => {
    const frame = Math.ceil(((screenSegment.playAtSec ?? 0) + (event.endSec - (screenSegment.startSec ?? 0)) / (screenSegment.playbackRate ?? 1)) * fps) + 1;
    const plays = frame >= 0 && frame < shot.frameCount && (screenSegment.endSec === undefined || event.endSec <= screenSegment.endSec);
    return plays ? [{ frame, id: event.id, size: event.rect[2] * event.rect[3] }] : [];
  }) : [])).sort((a, b) => b.size - a.size).slice(0, CHANGES_PER_SHOT);
}
