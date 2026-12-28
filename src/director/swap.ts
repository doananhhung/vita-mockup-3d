/**
 * Moves a scene to another recording. The times and places in a scene belong to one recording; this looks
 * for the same pictures in the new one, proposes where they are, and leaves the last word to whoever looks
 * at them: the new scene is not confirmed, and a final render refuses it until it is.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { RuntimeConfig } from "../config.js";
import { readCutOrigin } from "../media/cutout.js";
import { readImageRgba } from "../render/overlay.js";
import { applyActions, checkMoments, renderPreview } from "../render/renderer.js";
import { normalizeScene, validateSceneAny, type AnySceneConfigInput, type MomentConfig, type RecordingConfig, type SceneConfigV2Input } from "../scene/schema.js";
import { hashRecording, type MomentIssue, type MomentSighting } from "./moments.js";
import { differs, openRecording, pictureCells, type OpenedRecording, type RecordingRect } from "./recording.js";
import { drawSheet, type SheetCell } from "./sheet.js";

/** Size at which the part of a moment is compared. */
const MATCH_WIDTH = 160;
/** Two pictures are the same when at most this share of what the moment changed still differs. */
const SAME_SHARE = 0.25;
/** Compression noise after another export. */
const NOISE_LEVEL = 40;
/** A moment that changes less than this share of its own rect cannot be recognised by its picture. */
const MIN_CHANGE = 0.004;
const SHORT_BREAK_SEC = 0.5;
/** Width of a whole frame when a moment has to be looked for in another place. */
const SEARCH_WIDTH = 180;
/** Width of a whole frame when the places it was found at are compared once more, with what is around them. */
const COMPARE_AGAIN_WIDTH = 540;
const MAX_PLACES = 8;
const PARALLEL_MATCHES = 4;
const SHEET_CELL_WIDTH = 230;

const samePath = (a: string, b: string): boolean => path.resolve(a) === path.resolve(b);
const round = (value: number): number => Number(value.toFixed(3));

export interface MomentMatch {
  momentId: string;
  /**
   * `same_place`: the same picture is at the same place. `moved`: it is at another place, given in `rect`.
   * `missing`: no such picture; the new recording may lack the moment or look different. `unclear`: the
   * picture hardly changes, so its time cannot be told.
   */
  result: "same_place" | "moved" | "missing" | "unclear";
  /** How much later the moment comes in the new recording. */
  shiftSec?: number;
  rect?: RecordingRect;
  /** Set when the picture is there more or fewer times than before, so it may be the wrong one. */
  appearances?: { before: number; after: number };
}

function shareDiffering(a: Uint8Array, b: Uint8Array): number {
  let count = 0;
  for (let i = 0; i < a.length; i += 3) if (differs(a, b, i, NOISE_LEVEL)) count++;
  return count / (a.length / 3);
}

/** `rect` of one recording in the pixels of another that shows the same layout at another size. */
function scaleRect([x, y, w, h]: readonly [number, number, number, number], from: OpenedRecording, to: OpenedRecording): RecordingRect {
  const [sx, sy] = [to.width / from.width, to.height / from.height];
  const left = Math.min(to.width - 1, Math.round(x * sx));
  const top = Math.min(to.height - 1, Math.round(y * sy));
  return [left, top, Math.max(1, Math.min(to.width - left, Math.round(w * sx))), Math.max(1, Math.min(to.height - top, Math.round(h * sy)))];
}

/**
 * Of several places that look alike in a small picture, such as two buttons that light up together, the one
 * that also fits in a larger one, together with what is around it.
 */
async function pickPlace(from: OpenedRecording, to: OpenedRecording, anchorIndex: number, index: number, rect: RecordingRect, places: Array<[number, number]>): Promise<[number, number]> {
  const scale = COMPARE_AGAIN_WIDTH / from.width;
  const [own, other] = [from, to].map((recording) => ({ width: COMPARE_AGAIN_WIDTH, height: Math.round((COMPARE_AGAIN_WIDTH * recording.height) / recording.width) }));
  const pictures: Buffer[] = [];
  await from.read([anchorIndex], own!, (_, rgb) => pictures.push(Buffer.from(rgb)));
  await to.read([index], other!, (_, rgb) => pictures.push(Buffer.from(rgb)));
  const [anchor, picture] = pictures as [Buffer, Buffer];
  const [left, top, width, height] = rect.map((n) => Math.round(n * scale)) as RecordingRect;
  const around = Math.round(Math.min(width, height) * 0.25);
  const reach = Math.ceil(COMPARE_AGAIN_WIDTH / SEARCH_WIDTH);
  const sizes = { own: own!, other: other! };
  let best = { misses: Infinity, place: places[0]! };
  for (const place of places) {
    const [px, py] = place.map((n) => Math.round((n * COMPARE_AGAIN_WIDTH) / to.width)) as [number, number];
    for (let sy = -reach; sy <= reach; sy++) {
      for (let sx = -reach; sx <= reach; sx++) {
        let [misses, count] = [0, 0];
        for (let dy = -around; dy < height + around; dy += 2) {
          for (let dx = -around; dx < width + around; dx += 2) {
            const [ax, ay, bx, by] = [left + dx, top + dy, px + sx + dx, py + sy + dy];
            if (ax < 0 || ay < 0 || ax >= sizes.own.width || ay >= sizes.own.height) continue;
            count++;
            if (bx < 0 || by < 0 || bx >= sizes.other.width || by >= sizes.other.height) { misses++; continue; }
            const [a, b] = [(ay * sizes.own.width + ax) * 3, (by * sizes.other.width + bx) * 3];
            if (Math.abs(anchor[a]! - picture[b]!) + Math.abs(anchor[a + 1]! - picture[b + 1]!) + Math.abs(anchor[a + 2]! - picture[b + 2]!) > 90) misses++;
          }
        }
        if (misses / Math.max(1, count) < best.misses) best = { misses: misses / Math.max(1, count), place: [((px + sx) * to.width) / COMPARE_AGAIN_WIDTH, ((py + sy) * to.width) / COMPARE_AGAIN_WIDTH] };
      }
    }
  }
  return best.place;
}

/** Looks for a picture anywhere in the frames. Small pictures, so this only finds what clearly stands out. */
async function findElsewhere(from: OpenedRecording, to: OpenedRecording, anchorIndex: number, beforeIndex: number, rect: RecordingRect): Promise<{ index: number; rect: RecordingRect } | null> {
  const size = { width: SEARCH_WIDTH, height: Math.round((SEARCH_WIDTH * from.height) / from.width) };
  const target = { width: SEARCH_WIDTH, height: Math.round((SEARCH_WIDTH * to.height) / to.width) };
  const kept = new Map<number, Buffer>();
  await from.read([...new Set([beforeIndex, anchorIndex])].sort((a, b) => a - b), size, (index, rgb) => kept.set(index, Buffer.from(rgb)));
  const [anchor, before] = [kept.get(anchorIndex)!, kept.get(beforeIndex)!];
  const scale = SEARCH_WIDTH / from.width;
  const [left, top] = [Math.round(rect[0] * scale), Math.round(rect[1] * scale)];
  const width = Math.min(size.width - left, Math.max(4, Math.round(rect[2] * scale)));
  const height = Math.min(size.height - top, Math.max(4, Math.round(rect[3] * scale)));
  // Only pixels the moment itself has drawn: its background is everywhere.
  const points: Array<{ dx: number; dy: number; at: number }> = [];
  for (let dy = 0; dy < height; dy++) {
    for (let dx = 0; dx < width; dx++) {
      const at = ((top + dy) * size.width + left + dx) * 3;
      if (differs(anchor, before, at)) points.push({ dx, dy, at });
    }
  }
  if (points.length < 24) return null;
  const allowed = points.length * SAME_SHARE;
  let found: { index: number; places: Array<[number, number]> } | undefined;
  let previous: Buffer | undefined;
  await to.read(to.probe.timeline.frameTimesSec.map((_, i) => i), target, (index, rgb) => {
    if (found || previous?.equals(rgb)) return;
    previous = Buffer.from(rgb);
    const near: Array<{ misses: number; x: number; y: number }> = [];
    for (let y = 0; y + height <= target.height; y++) {
      for (let x = 0; x + width <= target.width; x++) {
        let misses = 0;
        for (const { dx, dy, at } of points) {
          const there = ((y + dy) * target.width + x + dx) * 3;
          if (Math.abs(rgb[there]! - anchor[at]!) + Math.abs(rgb[there + 1]! - anchor[at + 1]!) + Math.abs(rgb[there + 2]! - anchor[at + 2]!) > 90 && ++misses >= allowed) break;
        }
        if (misses < allowed) near.push({ misses, x, y });
      }
    }
    if (near.length === 0) return;
    // The best of each neighbourhood.
    const apart: typeof near = [];
    for (const place of near.sort((a, b) => a.misses - b.misses)) {
      if (apart.length < MAX_PLACES && apart.every(({ x, y }) => Math.abs(x - place.x) > width / 3 || Math.abs(y - place.y) > height / 3)) apart.push(place);
    }
    const back = to.width / SEARCH_WIDTH;
    found = { index, places: apart.map(({ x, y }) => [x * back, y * back]) };
  });
  if (!found) return null;
  const { index, places } = found as { index: number; places: Array<[number, number]> };
  const [x, y] = await pickPlace(from, to, anchorIndex, index, rect, places);
  const [w, h] = [Math.min(to.width, rect[2] * (to.width / from.width)), Math.min(to.height, rect[3] * (to.width / from.width))];
  return { index, rect: [Math.round(Math.max(0, Math.min(to.width - w, x))), Math.round(Math.max(0, Math.min(to.height - h, y))), Math.floor(w), Math.floor(h)] };
}

/** The first frame of every time a picture is there. A short break, such as a notification, does not end it. */
function appearances(frames: Array<{ index: number; same: boolean }>, times: readonly number[]): number[] {
  const starts: number[] = [];
  let last = -Infinity;
  for (const { index, same } of frames) {
    if (!same) continue;
    if (times[index]! - last > SHORT_BREAK_SEC) starts.push(index);
    last = times[index]!;
  }
  return starts;
}

/** Finds one moment of `from` in `to` by what its place looks like once it has happened. */
async function matchMoment(moment: MomentConfig, from: OpenedRecording, to: OpenedRecording): Promise<MomentMatch> {
  const times = { from: from.probe.timeline.frameTimesSec, to: to.probe.timeline.frameTimesSec };
  const rect = (moment.rect?.map(Math.round) ?? [0, 0, from.width, from.height]) as RecordingRect;
  const anchorIndex = from.indexAt(moment.kind === "action" ? moment.endSec! : moment.startSec);
  const beforeIndex = from.indexAt(moment.kind === "action" ? moment.startSec : Math.max(0, moment.startSec - 1));
  const size = { width: Math.min(MATCH_WIDTH, rect[2]), height: Math.max(1, Math.round((Math.min(MATCH_WIDTH, rect[2]) * rect[3]) / rect[2])) };
  const own = new Map<number, Buffer>();
  await from.read(times.from.map((_, i) => i), size, (index, rgb) => own.set(index, Buffer.from(rgb)), rect);
  const anchor = own.get(anchorIndex)!;
  const change = shareDiffering(own.get(beforeIndex)!, anchor);
  if (change < MIN_CHANGE) return { momentId: moment.id, result: "unclear" };
  const isSame = (rgb: Uint8Array) => shareDiffering(rgb, anchor) <= change * SAME_SHARE;
  const allOwn = [...own].map(([index, rgb]) => ({ index, same: isSame(rgb) }));
  const ownFrames = allOwn.filter(({ index }) => index <= anchorIndex);
  const newFrames: Array<{ index: number; same: boolean }> = [];
  await to.read(times.to.map((_, i) => i), size, (index, rgb) => { newFrames.push({ index, same: isSame(rgb) }); }, scaleRect(rect, from, to));
  // A screen may come back, such as a list before and after a detail: the same turn counts in both.
  const ownStarts = appearances(ownFrames, times.from);
  const newStarts = appearances(newFrames, times.to);
  const later = appearances(allOwn, times.from).length - ownStarts.length;
  const ownStart = times.from[ownStarts.at(-1)!]!;
  const found = newStarts[Math.min(ownStarts.length, newStarts.length) - 1];
  if (found !== undefined) {
    const uncertain = newStarts.length !== ownStarts.length + later;
    return { momentId: moment.id, result: "same_place", shiftSec: round(times.to[found]! - ownStart), ...(uncertain ? { appearances: { before: ownStarts.length + later, after: newStarts.length } } : {}) };
  }
  const elsewhere = moment.rect ? await findElsewhere(from, to, anchorIndex, beforeIndex, rect) : null;
  if (elsewhere) return { momentId: moment.id, result: "moved", shiftSec: round(times.to[elsewhere.index]! - ownStart), rect: elsewhere.rect };
  return { momentId: moment.id, result: "missing" };
}

/** Written into the scene, so that it cannot be confirmed before someone has dealt with it. */
const UNRESOLVED: Partial<Record<MomentMatch["result"], string>> = {
  missing: "Not found in the new recording. Set the time and rect it has there, or use a recording that shows it.",
  unclear: "Changes too little to be recognised in the new recording. Check its time there.",
};

type Segment = { path: string; startSec?: number | undefined; endSec?: number | undefined };
type ShotInput = SceneConfigV2Input["shots"][number];

export interface SwapRecordingOptions {
  scene: AnySceneConfigInput;
  /** The recording the scene was made for. */
  fromPath: string;
  toPath: string;
}

export interface SwapRecordingResult {
  /** A new scene. The given one is not changed. */
  scene: SceneConfigV2Input;
  matches: MomentMatch[];
  /** What was changed in each shot, in seconds of the recording. */
  shots: Array<{ shotId: string; shiftSec: number; startSec: { before: number; after: number } }>;
  /** What a person or agent has to decide. */
  openPoints: string[];
  /** Pictures over the video that `cutout` did not make: a logo is fine, a piece of the old recording is not. */
  imagesToCheck: string[];
}

/**
 * Puts another recording into a scene. Each shot starts the recording earlier or later by as much as its
 * moments have moved, so camera, texts and cuts keep their times in the video.
 */
export async function swapRecording(options: SwapRecordingOptions): Promise<SwapRecordingResult> {
  const checked = validateSceneAny(options.scene);
  if (checked.schemaVersion !== "2.0") throw new Error("swap-recording needs a version 2.0 scene.");
  const scene = structuredClone(options.scene) as SceneConfigV2Input;
  const listed = scene.recordings?.find((recording) => samePath(recording.path, options.fromPath));
  if (!listed?.moments?.length) {
    throw new Error(`The scene lists no moments of "${options.fromPath}" in recordings, so there is nothing to look for in the new recording. Add its action and result moments first (analyze-app shows the times).`);
  }
  if (listed.sha256 && listed.sha256.toLowerCase() !== (await hashRecording(options.fromPath))) {
    throw new Error(`"${options.fromPath}" is not the recording this scene was confirmed with; its file has been replaced. Give the original file, or read the times again from the new one.`);
  }
  const [from, to] = await Promise.all([openRecording(options.fromPath), openRecording(options.toPath)]);
  const newEnd = to.probe.timeline.endSec;
  const lastFrameSec = to.probe.timeline.frameTimesSec.at(-1)!;
  const moments = checked.recordings!.find((recording) => samePath(recording.path, options.fromPath))!.moments;
  const matches: MomentMatch[] = [];
  // Each one reads both recordings, so a few at a time.
  for (let i = 0; i < moments.length; i += PARALLEL_MATCHES) {
    matches.push(...(await Promise.all(moments.slice(i, i + PARALLEL_MATCHES).map((moment) => matchMoment(moment, from, to)))));
  }
  const matchOf = new Map(matches.map((match) => [match.momentId, match]));
  const openPoints: string[] = [];

  const { timeline } = await applyActions(normalizeScene(options.scene));
  const { sightings } = await checkMoments(timeline);
  const known = matches.filter((match) => match.shiftSec !== undefined);
  const nearestShift = (timeSec: number): number => {
    const distance = (match: MomentMatch) => Math.abs(moments.find((moment) => moment.id === match.momentId)!.startSec - timeSec);
    return [...known].sort((a, b) => distance(a) - distance(b))[0]?.shiftSec ?? 0;
  };
  /** The shift of the moments a shot shows, or of the nearest one before or after what it plays. */
  const shiftFor = (shotId: string, startSec: number): number => {
    const shown = sightings.filter((s) => s.shots.some((shot) => shot.shotId === shotId)).map((s) => matchOf.get(s.momentId)).filter((match) => match?.shiftSec !== undefined);
    const shifts = [...new Set(shown.map((match) => match!.shiftSec!))];
    if (shifts.length > 1 && Math.max(...shifts) - Math.min(...shifts) > 0.1) {
      openPoints.push(`Shot "${shotId}" shows moments that moved by different amounts (${shifts.map((s) => `${s} s`).join(", ")}). It follows the first; split it or change its length for the others.`);
    }
    if (shown[0]) return shown[0].shiftSec!;
    return nearestShift(startSec);
  };

  const shots: SwapRecordingResult["shots"] = [];
  const move = <T extends Segment>(segment: T, shiftSec: number, shotId: string): T => {
    const before = segment.startSec ?? 0;
    const wanted = before + shiftSec;
    const after = round(Math.max(0, Math.min(wanted, lastFrameSec)));
    if (Math.abs(after - wanted) > 0.02) openPoints.push(`Shot "${shotId}" would have to start the recording at ${round(wanted)} s, which it does not have. It starts at ${after} s, so its action comes at another time in the video.`);
    const { endSec, ...rest } = segment;
    const end = endSec === undefined ? undefined : round(endSec + shiftSec);
    if (!shots.some((shot) => shot.shotId === shotId)) shots.push({ shotId, shiftSec: round(after - before), startSec: { before, after } });
    return { ...rest, path: options.toPath, ...(after > 0 || segment.startSec !== undefined ? { startSec: after } : {}), ...(end !== undefined && end > after && end <= newEnd ? { endSec: end } : {}) } as T;
  };
  const isFrom = (segment: Segment | undefined): segment is Segment => segment !== undefined && samePath(segment.path, options.fromPath);
  const shared = isFrom(scene.screenClip) ? scene.screenClip : undefined;
  for (const shot of scene.shots as ShotInput[]) {
    if (shot.kind === "graphic") continue;
    const own = [shot, ...(shot.devices ?? [])];
    const usesShared = shared && !shot.screenSegment && (!shot.devices || shot.devices.some((device) => !device.screenSegment));
    const first = own.map((holder) => holder.screenSegment).find(isFrom) ?? (usesShared ? shared : undefined);
    if (!first && !own.some((holder) => isFrom(holder.coverScreenSegment))) continue;
    const shiftSec = shiftFor(shot.id, first?.startSec ?? 0);
    if (usesShared) shot.screenSegment = move(shared, shiftSec, shot.id);
    for (const holder of own) {
      if (isFrom(holder.screenSegment)) holder.screenSegment = move(holder.screenSegment, shiftSec, shot.id);
      if (isFrom(holder.coverScreenSegment)) holder.coverScreenSegment = move(holder.coverScreenSegment, shiftSec, shot.id);
    }
    if (shot.action && first) {
      const { action } = shot;
      const shown = matches.find((match) => match.rect && moments.some((moment) => moment.id === match.momentId && moment.kind === "action") && sightings.some((s) => s.momentId === match.momentId && s.shots.some((entry) => entry.shotId === shot.id)));
      const place = scaleRect(action.rect, from, to);
      if (shown) {
        // The close-up may frame more or less than the moment, so it moves by as much and keeps its size.
        const old = scaleRect(moments.find((moment) => moment.id === shown.momentId)!.rect!, from, to);
        place[0] = Math.max(0, Math.min(to.width - place[2], place[0] + shown.rect![0] - old[0]));
        place[1] = Math.max(0, Math.min(to.height - place[3], place[1] + shown.rect![1] - old[1]));
      }
      shot.action = {
        ...action, startSec: round(Math.max(0, action.startSec + shiftSec)), endSec: round(action.endSec + shiftSec),
        rect: place, ...(action.textPx ? { textPx: round((action.textPx * to.width) / from.width) } : {}),
      };
      if (shot.action.endSec > newEnd) openPoints.push(`Shot "${shot.id}" zooms to ${shot.action.startSec} to ${shot.action.endSec} s, but the new recording is only ${round(newEnd)} s long.`);
    }
  }
  for (const shot of scene.shots as ShotInput[]) {
    for (const item of shot.emphasis ?? []) {
      const holder = shot.devices ? (item.device ? shot.devices.find((device) => device.id === item.device) : shot.devices[0]) : shot;
      const change = shots.find((entry) => entry.shotId === shot.id);
      const plays = holder?.screenSegment ?? shot.screenSegment;
      if (!change || !plays || !samePath(plays.path, options.toPath)) continue;
      // A part inside a moment that was found again moves with it.
      const [x, y, w, h] = item.region;
      const [px, py] = [(x + w / 2) * from.width, (y + h / 2) * from.height];
      const near = matches.find((match) => {
        const rect = match.rect && moments.find((moment) => moment.id === match.momentId)!.rect;
        return rect && px >= rect[0] && px <= rect[0] + rect[2] && py >= rect[1] && py <= rect[1] + rect[3];
      });
      const old = near && scaleRect(moments.find((moment) => moment.id === near.momentId)!.rect!, from, to);
      const carry = (region: readonly number[]): [number, number, number, number] => {
        const rect = scaleRect([region[0]! * from.width, region[1]! * from.height, region[2]! * from.width, region[3]! * from.height], from, to);
        const size = [Math.min(1, rect[2] / to.width), Math.min(1, rect[3] / to.height)] as const;
        const at = [(rect[0] + (old ? near!.rect![0] - old[0] : 0)) / to.width, (rect[1] + (old ? near!.rect![1] - old[1] : 0)) / to.height] as const;
        const place = (value: number) => Number(value.toFixed(5));
        return [place(Math.max(0, Math.min(1 - size[0], at[0]))), place(Math.max(0, Math.min(1 - size[1], at[1]))), Math.floor(size[0] * 1e5) / 1e5, Math.floor(size[1] * 1e5) / 1e5];
      };
      item.region = carry(item.region);
      if (item.follow) item.follow = { ...item.follow, atSec: round(Math.max(0, item.follow.atSec + change.shiftSec)), ...(item.follow.region ? { region: carry(item.follow.region) } : {}) };
      if (item.track) item.track = item.track.map((point) => ({ atSec: round(Math.max(0, point.atSec + change.shiftSec)), region: carry(point.region) }));
      openPoints.push(`Shot "${shot.id}": the ${item.type} "${item.id}" was carried over to ${JSON.stringify(item.region)}${near ? `, with the moment "${near.momentId}"` : ", at the same place as before"}. Look at a preview: it must still point at the same control.`);
    }
  }
  if (shared) scene.screenClip = { ...shared, path: options.toPath };

  scene.recordings = scene.recordings!.map((recording): RecordingConfig | (typeof recording) => {
    if (recording !== listed) return recording;
    return {
      path: options.toPath,
      moments: moments.map((moment) => {
        const match = matchOf.get(moment.id)!;
        // One that was not found moves with its neighbours, so that it is looked for where it should be.
        const shift = match.shiftSec ?? nearestShift(moment.startSec);
        const rect = match.rect ?? (moment.rect && scaleRect(moment.rect, from, to));
        return { ...moment, startSec: round(Math.max(0, moment.startSec + shift)), ...(moment.endSec !== undefined ? { endSec: round(moment.endSec + shift) } : {}), ...(rect ? { rect } : {}), ...(UNRESOLVED[match.result] ? { check: UNRESOLVED[match.result] } : {}) };
      }),
    };
  });
  for (const { momentId, result, appearances: count } of matches) {
    const { kind, expect } = moments.find((moment) => moment.id === momentId)!;
    const name = `The ${kind} "${momentId}"${expect ? ` (${expect})` : ""}`;
    if (result === "missing") openPoints.push(`${name} was not found in the new recording. If the recording lacks it, use one that has it, or remove the moment and the shot about it. If it only looks different, for example in another language, set its times and rect by hand.`);
    if (result === "unclear") openPoints.push(`${name} changes too little to be recognised; check its time by hand.`);
    if (result === "moved") openPoints.push(`${name} is at another place in the new recording; check its time and rect.`);
    if (count) openPoints.push(`${name}: this picture is there ${count.after} times in the new recording and was there ${count.before} times before. Check that the time is the right one.`);
  }
  const order = (shift: boolean) => known.map((match) => ({ id: match.momentId, at: moments.find((moment) => moment.id === match.momentId)!.startSec + (shift ? match.shiftSec! : 0) })).sort((a, b) => a.at - b.at).map(({ id }) => id).join(", ");
  if (order(false) !== order(true)) openPoints.push(`The moments come in another order in the new recording: ${order(true)}. The shots keep their order; check that the story still fits.`);
  const imagesToCheck: string[] = [];
  for (const { id, imagePath } of scene.overlays ?? []) {
    if (!imagePath) continue;
    const origin = await readCutOrigin(imagePath);
    if (!origin) imagesToCheck.push(imagePath);
    else if (samePath(origin.clipPath, options.fromPath)) {
      const at = round(Math.max(0, Math.min(lastFrameSec, origin.timeSec + nearestShift(origin.timeSec))));
      openPoints.push(`"${id}" shows a piece of the old recording. Cut it again: cutout ${options.toPath} --time ${at} --rect ${scaleRect(origin.rect, from, to).join(",")}${origin.radiusPx ? ` --radius ${round((origin.radiusPx * to.width) / from.width)}` : ""} --out <new.png>, and set imagePath to it.`);
    }
  }
  validateSceneAny(scene);
  return { scene, matches, shots, openPoints, imagesToCheck };
}

export interface ReviewMomentsOptions {
  scene: AnySceneConfigInput;
  outputPath?: string | undefined;
  /** The recording and scene used before, to show next to the new ones. */
  previous?: { scene: AnySceneConfigInput; path: string } | undefined;
  overwrite?: boolean | undefined;
  runtime?: Partial<RuntimeConfig>;
}

export interface ReviewMomentsResult {
  issues: MomentIssue[];
  sightings: MomentSighting[];
  outputPath?: string;
}

/** Checks the moments of a scene and draws each one: in the recording, and in the finished video. */
export async function reviewMoments(options: ReviewMomentsOptions): Promise<ReviewMomentsResult> {
  const { timeline } = await applyActions(normalizeScene(options.scene));
  const report = await checkMoments(timeline, options.runtime);
  if (!options.outputPath) return report;
  if (timeline.recordings.every((recording) => recording.moments.length === 0)) throw new Error("The scene names no moments in recordings.");
  const folder = await mkdtemp(path.join(tmpdir(), "vita-moments-"));
  try {
    const previousMoments = options.previous ? normalizeScene(options.previous.scene).recordings.flatMap((recording) => recording.moments) : [];
    const previous = options.previous ? await openRecording(options.previous.path) : undefined;
    const rows: Array<{ title: string; cells: SheetCell[] }> = [];
    for (const recording of timeline.recordings) {
      const opened = await openRecording(recording.path);
      const { endSec } = opened.probe.timeline;
      for (const moment of recording.moments) {
        const cells: SheetCell[] = [];
        const before = previousMoments.find((other) => other.id === moment.id);
        if (previous && before) cells.push(...(await pictureCells(previous, [{ timeSec: before.kind === "action" ? before.endSec! : before.startSec, label: "previous recording", rect: before.rect }], SHEET_CELL_WIDTH)));
        const wanted = moment.kind === "action" ? [["start", moment.startSec], ["end", moment.endSec!]] as const : [["result", moment.startSec]] as const;
        cells.push(...(await pictureCells(opened, wanted.map(([word, timeSec]) => ({ timeSec, label: timeSec < endSec ? `recording, ${word} ${timeSec.toFixed(2)}s` : `${timeSec.toFixed(2)}s is past the end`, rect: moment.rect })), SHEET_CELL_WIDTH)));
        const seen = report.sightings.find((sighting) => sighting.momentId === moment.id)!;
        const shot = seen.shots[0];
        if (shot) {
          // The times of a sighting are rounded, so frames are counted from them, not cut off.
          const [first, end] = [Math.round(shot.fromSec * timeline.fps), Math.round(shot.toSec * timeline.fps)];
          const frame = Math.max(first, moment.kind === "action" ? end - 1 : Math.floor((first + end) / 2));
          cells.push(await videoCell(options, timeline.resolution, frame, `video ${(frame / timeline.fps).toFixed(2)}s, ${shot.shotId}`, folder));
        }
        const problem = report.issues.find((issue) => issue.momentId === moment.id);
        rows.push({ title: `${moment.kind} "${moment.id}"${moment.expect ? `: ${moment.expect}` : ""} | ${problem ? problem.code : `${seen.readableSec.toFixed(1)} s in view`}`, cells });
      }
    }
    await drawSheet({ rows, outputPath: options.outputPath, overwrite: options.overwrite, inputs: timeline.recordings.map((recording) => recording.path) });
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
  return { ...report, outputPath: options.outputPath };
}

async function videoCell(options: ReviewMomentsOptions, resolution: { width: number; height: number }, frameIndex: number, label: string, folder: string): Promise<SheetCell> {
  const outputPath = path.join(folder, `${frameIndex}-${Math.random().toString(36).slice(2)}.png`);
  await renderPreview({ scene: options.scene, outputPath, frameIndex, transparent: false, draft: true, ...(options.runtime ? { runtime: options.runtime } : {}) });
  const image = await readImageRgba(outputPath);
  const width = SHEET_CELL_WIDTH;
  const height = Math.round((width * resolution.height) / resolution.width);
  const rgb = new Uint8Array(width * height * 3);
  for (let y = 0; y < height; y++) {
    const y0 = Math.floor((y * image.height) / height);
    const y1 = Math.max(y0 + 1, Math.floor(((y + 1) * image.height) / height));
    for (let x = 0; x < width; x++) {
      const x0 = Math.floor((x * image.width) / width);
      const x1 = Math.max(x0 + 1, Math.floor(((x + 1) * image.width) / width));
      for (let c = 0; c < 3; c++) {
        let sum = 0;
        for (let sy = y0; sy < y1; sy++) for (let sx = x0; sx < x1; sx++) sum += image.data[(sy * image.width + sx) * 4 + c]!;
        rgb[(y * width + x) * 3 + c] = Math.round(sum / ((y1 - y0) * (x1 - x0)));
      }
    }
  }
  return { label, width, height, rgb };
}

/** Copy of a scene whose recordings carry the hash of their present files: their times have been looked at. */
export async function confirmRecordings(input: AnySceneConfigInput): Promise<SceneConfigV2Input> {
  const scene = structuredClone(input) as SceneConfigV2Input;
  if (!scene.recordings?.length) throw new Error("The scene lists no recordings to confirm.");
  const open = scene.recordings.flatMap(({ moments = [] }) => moments).filter((moment) => moment.check);
  if (open.length > 0) {
    throw new Error(`These moments still have to be settled:\n${open.map((moment) => `- "${moment.id}": ${moment.check}`).join("\n")}\nThen take the "check" field out of each.`);
  }
  for (const recording of scene.recordings) recording.sha256 = await hashRecording(recording.path);
  validateSceneAny(scene);
  return scene;
}
