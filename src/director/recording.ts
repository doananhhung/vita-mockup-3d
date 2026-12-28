/**
 * Reads what happens in a screen recording: when something changes, where, and what the picture looks
 * like once it has settled. It measures; what a change means is for whoever looks at the pictures.
 */
import { screenFilters, type ScreenFit } from "../media/clip.js";
import { openSourceFrameReader, probeClip, resolveMediaSource, type ClipProbe, type MediaInfo } from "../media/ffmpeg.js";
import { drawSheet, type SheetCell } from "./sheet.js";

export type RecordingRect = [x: number, y: number, width: number, height: number];

export interface RecordingEvent {
  /** `change-1` is the first change of the recording. It does not depend on how many are listed. */
  id: string;
  /** The number in `id`. */
  index: number;
  /** `local`: one part of the picture changes, such as typing or a tap. `screen`: much of it does, such as a new page or scrolling. */
  kind: "local" | "screen";
  /** When the first changed picture appears, and when the last one does. Seconds of the recording. */
  startSec: number;
  endSec: number;
  /** The part that changes, in pixels of the recording. */
  rect: RecordingRect;
  /** The separate places inside `rect`, such as a switch and a price far from it, the largest first. Only for a `local` change with more than one. */
  regions?: RecordingRegion[];
  /** How long the picture then stays as it is. */
  stillSec: number;
  /** Largest share of the picture that differs between two frames. */
  changedShare: number;
}

export interface RecordingRegion {
  rect: RecordingRect;
  startSec: number;
  endSec: number;
}

/** A change that is not in `events`, short enough to read them all. */
export type OmittedEvent = Pick<RecordingEvent, "id" | "kind" | "startSec" | "endSec" | "rect" | "changedShare">;

export interface RecordingPalette {
  mood: "dark" | "mid" | "light";
  dominantRgb: Rgb;
  /** Strong colours of the interface, the most striking first. */
  accentRgb: Rgb[];
}

export interface AnalyzeRecordingOptions {
  videoPath: string;
  /** A picture of the recording before and after every event, with its first and last frame. */
  outputPath?: string | undefined;
  maxEvents?: number | undefined;
  /** Lists these changes and no others, by `id`. */
  eventIds?: string[] | undefined;
  cellWidth?: number | undefined;
  overwrite?: boolean | undefined;
}

export interface RecordingAnalysis {
  media: MediaInfo;
  /** From the first frame to the end of the last one. */
  durationSec: number;
  frameCount: number;
  lastFrameSec: number;
  events: RecordingEvent[];
  /** Events left out because there are more than `maxEvents`; the smallest go first. */
  omittedEvents: number;
  /** Those events. Small ones can matter most, such as a switch: ask for them with `eventIds`. */
  omitted?: OmittedEvent[];
  palette: RecordingPalette;
  outputPath?: string;
}

type Rgb = [number, number, number];

/** Frames are compared at this width: a letter is still several pixels. */
const COMPARE_WIDTH = 270;
/** A channel must differ by more than this; compression noise stays below. */
const CHANGED_LEVEL = 28;
/** Fewer changed pixels are a blinking cursor or noise. */
const MIN_CHANGED_PX = 14;
/** A pause longer than this ends an event. */
const PAUSE_SEC = 0.4;
/** A small change this long after a large one is an event of its own, not the end of the same animation. */
const SETTLE_SEC = 0.15;
/** A change concerns the screen, and not one part of it, from this share of its pixels and of its area on. */
const SCREEN_SHARE = 0.02;
const SCREEN_AREA = 0.3;
const DEFAULT_MAX_EVENTS = 20;

export interface OpenedRecording {
  path: string;
  probe: ClipProbe;
  width: number;
  height: number;
  /** Pictures at these frames (ascending, unique), or a part of them, scaled to `size`. */
  read(indices: number[], size: { width: number; height: number }, onFrame: (index: number, rgb: Buffer) => void, rect?: RecordingRect): Promise<void>;
  /** The frame on screen at a time. */
  indexAt(timeSec: number): number;
}

export async function openRecording(file: string): Promise<OpenedRecording> {
  const media = await resolveMediaSource(file, "recording");
  const probe = await probeClip(media);
  const source = { width: Math.round(probe.info.displayWidth), height: Math.round(probe.info.displayHeight) };
  const times = probe.timeline.frameTimesSec;
  return {
    path: file, probe, ...source,
    async read(indices, size, onFrame, rect) {
      const whole: ScreenFit = {
        fit: "cover", source, texture: size,
        visibleSource: { x: 0, y: 0, ...source }, screenRect: { x: 0, y: 0, ...size },
      };
      const filters = screenFilters(whole, [0, 0, 0], probe.assumeBt709 ? "bt709" : undefined);
      if (rect) {
        // Before the conversion to RGB, which would otherwise take most of the time. In shares of the picture, as rotated files need.
        const [x, y, w, h] = [rect[0] / source.width, rect[1] / source.height, rect[2] / source.width, rect[3] / source.height];
        filters.unshift(`crop=w=iw*${w}:h=ih*${h}:x=iw*${x}:y=ih*${y}:exact=1`);
      }
      const reader = openSourceFrameReader(media.input, indices, filters, size.width, size.height, probe.framePts);
      try {
        for (const index of indices) onFrame(index, await reader.frame(index));
      } finally {
        await reader.close();
      }
    },
    indexAt(timeSec) {
      const later = times.findIndex((time) => time > timeSec + 1e-3);
      return Math.max(0, (later < 0 ? times.length : later) - 1);
    },
  };
}

export const differs = (a: Uint8Array, b: Uint8Array, i: number, level = CHANGED_LEVEL): boolean =>
  Math.abs(a[i]! - b[i]!) > level || Math.abs(a[i + 1]! - b[i + 1]!) > level || Math.abs(a[i + 2]! - b[i + 2]!) > level;

interface Change {
  frame: number;
  share: number;
  box: { left: number; top: number; right: number; bottom: number };
  /** Changed cells of `CELL` pixels: how many pixels in each, by row and column. */
  cells: Map<number, number>;
}

const CELL = 5;
/** Cells this far apart belong to one place, so the letters of a word stay together. */
const NEAR_CELLS = 3;
const MAX_REGIONS = 8;
const CELL_ROW = 4096;

function compareFrames(before: Uint8Array, after: Uint8Array, width: number, frame: number): Change | null {
  const box = { left: Infinity, top: Infinity, right: -1, bottom: -1 };
  const cells = new Map<number, number>();
  let count = 0;
  for (let i = 0, px = 0; i < after.length; i += 3, px++) {
    if (!differs(before, after, i)) continue;
    count++;
    const x = px % width;
    const y = (px - x) / width;
    if (x < box.left) box.left = x;
    if (x > box.right) box.right = x;
    if (y < box.top) box.top = y;
    box.bottom = y;
    const cell = Math.floor(y / CELL) * CELL_ROW + Math.floor(x / CELL);
    cells.set(cell, (cells.get(cell) ?? 0) + 1);
  }
  return count < MIN_CHANGED_PX ? null : { frame, share: count / (after.length / 3), box, cells };
}

const round = (value: number): number => Number(value.toFixed(3));

/** The places that changed, apart from each other. */
function separatePlaces(group: Change[]): Array<{ box: Change["box"]; first: number; last: number }> {
  const all = new Map<number, { count: number; first: number; last: number }>();
  for (const { cells, frame } of group) for (const [cell, count] of cells) {
    const known = all.get(cell);
    if (known) { known.count += count; known.last = frame; } else all.set(cell, { count, first: frame, last: frame });
  }
  const places: Array<{ box: Change["box"]; first: number; last: number; count: number }> = [];
  const left = new Set(all.keys());
  for (const start of all.keys()) {
    if (!left.delete(start)) continue;
    const place = { box: { left: Infinity, top: Infinity, right: -1, bottom: -1 }, first: Infinity, last: -1, count: 0 };
    const queue = [start];
    for (let cell = queue.pop(); cell !== undefined; cell = queue.pop()) {
      const [x, y] = [cell % CELL_ROW, Math.floor(cell / CELL_ROW)];
      const { count, first, last } = all.get(cell)!;
      place.count += count;
      place.first = Math.min(place.first, first);
      place.last = Math.max(place.last, last);
      place.box = { left: Math.min(place.box.left, x * CELL), top: Math.min(place.box.top, y * CELL), right: Math.max(place.box.right, x * CELL + CELL - 1), bottom: Math.max(place.box.bottom, y * CELL + CELL - 1) };
      for (let dy = -NEAR_CELLS; dy <= NEAR_CELLS; dy++) for (let dx = -NEAR_CELLS; dx <= NEAR_CELLS; dx++) {
        const next = (y + dy) * CELL_ROW + x + dx;
        if (x + dx >= 0 && y + dy >= 0 && left.delete(next)) queue.push(next);
      }
    }
    if (place.count >= MIN_CHANGED_PX) places.push(place);
  }
  return places.sort((a, b) => b.count - a.count).slice(0, MAX_REGIONS);
}

function groupChanges(changes: Change[], times: readonly number[], endSec: number, scale: { x: number; y: number }, source: { width: number; height: number }): RecordingEvent[] {
  const groups: Change[][] = [];
  const area = (source.width / scale.x) * (source.height / scale.y);
  const isScreen = ({ share, box }: Change) => share >= SCREEN_SHARE && (box.right - box.left + 1) * (box.bottom - box.top + 1) >= SCREEN_AREA * area;
  for (const change of changes) {
    const group = groups.at(-1);
    const previous = group?.at(-1);
    const pause = previous ? times[change.frame]! - times[previous.frame]! : Infinity;
    // A tap and the page it opens are two events, although one follows the other at once.
    const same = group && isScreen(group[0]!) ? isScreen(change) || pause <= SETTLE_SEC : !isScreen(change);
    if (group && same && pause <= PAUSE_SEC) group.push(change);
    else groups.push([change]);
  }
  const inRecording = (box: Change["box"]): RecordingRect => {
    const left = Math.max(0, Math.floor((box.left - 2) * scale.x));
    const top = Math.max(0, Math.floor((box.top - 2) * scale.y));
    const right = Math.min(source.width, Math.ceil((box.right + 3) * scale.x));
    const bottom = Math.min(source.height, Math.ceil((box.bottom + 3) * scale.y));
    return [left, top, right - left, bottom - top];
  };
  return groups.map((group, i) => {
    const last = group.at(-1)!;
    const isLocal = !group.some(isScreen);
    const places = isLocal ? separatePlaces(group) : [];
    const next = groups[i + 1]?.[0];
    return {
      id: `change-${i + 1}`, index: i + 1, kind: isLocal ? "local" as const : "screen" as const,
      startSec: round(times[group[0]!.frame]!), endSec: round(times[last.frame]!),
      rect: inRecording({ left: Math.min(...group.map((c) => c.box.left)), top: Math.min(...group.map((c) => c.box.top)), right: Math.max(...group.map((c) => c.box.right)), bottom: Math.max(...group.map((c) => c.box.bottom)) }),
      ...(places.length > 1 ? { regions: places.map(({ box, first, last: end }) => ({ rect: inRecording(box), startSec: round(times[first]!), endSec: round(times[end]!) })) } : {}),
      stillSec: round((next ? times[next.frame]! : endSec) - times[last.frame]!),
      changedShare: Number(Math.max(...group.map((c) => c.share)).toFixed(4)),
    };
  });
}

/**
 * The colours of the interface. Weighing colours by saturation and area follows `analyze-app` of
 * v2.5.0 by Hùng Đoàn (466d55f).
 */
function readPalette(frames: Buffer[]): RecordingPalette {
  const buckets = new Map<number, { count: number; sum: Rgb }>();
  let luminance = 0;
  let pixels = 0;
  for (const rgb of frames) {
    for (let i = 0; i < rgb.length; i += 3) {
      const [r, g, b] = [rgb[i]!, rgb[i + 1]!, rgb[i + 2]!];
      luminance += (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
      pixels++;
      const key = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4);
      const bucket = buckets.get(key) ?? { count: 0, sum: [0, 0, 0] as Rgb };
      bucket.count++;
      bucket.sum[0] += r; bucket.sum[1] += g; bucket.sum[2] += b;
      buckets.set(key, bucket);
    }
  }
  const colours = [...buckets.values()].map(({ count, sum }) => {
    const rgb = sum.map((n) => Math.round(n / count)) as Rgb;
    const high = Math.max(...rgb);
    return { rgb, count, high, saturation: high === 0 ? 0 : (high - Math.min(...rgb)) / high };
  });
  const dominant = colours.reduce((a, b) => (b.count > a.count ? b : a));
  const accents: Rgb[] = [];
  const striking = colours
    .filter(({ count, high, saturation }) => count >= pixels * 0.0008 && high >= 80 && saturation >= 0.25)
    .sort((a, b) => b.saturation * Math.sqrt(b.count) - a.saturation * Math.sqrt(a.count));
  for (const { rgb } of striking) {
    if (accents.length < 4 && [...accents, dominant.rgb].every((known) => Math.hypot(...known.map((n, i) => n - rgb[i]!)) >= 52)) accents.push(rgb);
  }
  const average = luminance / Math.max(1, pixels);
  return { mood: average < 0.28 ? "dark" : average > 0.65 ? "light" : "mid", dominantRgb: dominant.rgb, accentRgb: accents };
}

/** Lists every change in a recording with its real time and place. */
export async function analyzeRecording(options: AnalyzeRecordingOptions): Promise<RecordingAnalysis> {
  const recording = await openRecording(options.videoPath);
  const { probe, width, height } = recording;
  const times = probe.timeline.frameTimesSec;
  const size = { width: COMPARE_WIDTH, height: Math.max(2, Math.round((COMPARE_WIDTH * height) / width)) };
  const changes: Change[] = [];
  let before: Buffer | undefined;
  await recording.read(times.map((_, i) => i), size, (index, rgb) => {
    const change = before && compareFrames(before, rgb, size.width, index);
    if (change) changes.push(change);
    before = Buffer.from(rgb);
  });
  const all = groupChanges(changes, times, probe.timeline.endSec, { x: width / size.width, y: height / size.height }, { width, height });
  const maxEvents = Math.max(1, Math.round(options.maxEvents ?? DEFAULT_MAX_EVENTS));
  const unknown = options.eventIds?.filter((id) => !all.some((event) => event.id === id)) ?? [];
  if (unknown.length > 0) throw new Error(`There is no ${unknown.join(", ")} in this recording. It has change-1 to change-${all.length}.`);
  const kept = options.eventIds ? new Set(all.filter((event) => options.eventIds!.includes(event.id))) : new Set([...all].sort((a, b) => b.changedShare * (b.endSec - b.startSec + 0.1) - a.changedShare * (a.endSec - a.startSec + 0.1)).slice(0, maxEvents));
  const events = all.filter((event) => kept.has(event));
  const omitted = all.filter((event) => !kept.has(event)).map(({ id, kind, startSec, endSec, rect, changedShare }) => ({ id, kind, startSec, endSec, rect, changedShare }));

  const lastFrame = times.length - 1;
  const settled = [...new Set([0, ...events.map((event) => recording.indexAt(event.endSec)), lastFrame])].sort((a, b) => a - b);
  const pictures: Buffer[] = [];
  await recording.read(settled, size, (_, rgb) => pictures.push(Buffer.from(rgb)));
  if (options.outputPath) await drawAnalysis(recording, events, { ...options, outputPath: options.outputPath });
  return {
    media: probe.info, durationSec: round(probe.timeline.endSec), frameCount: times.length, lastFrameSec: round(times[lastFrame]!),
    events, omittedEvents: omitted.length, ...(omitted.length > 0 ? { omitted } : {}), palette: readPalette(pictures),
    ...(options.outputPath ? { outputPath: options.outputPath } : {}),
  };
}

/** One picture of a recording for a sheet, with a frame around `rect`. */
export interface RecordingShot {
  timeSec: number;
  label: string;
  rect?: RecordingRect | undefined;
}

/** Cells for a sheet, in the order asked for. */
export async function pictureCells(recording: OpenedRecording, shots: RecordingShot[], cellWidth: number): Promise<SheetCell[]> {
  if (shots.length === 0) return [];
  const width = Math.max(80, Math.round(cellWidth / 2) * 2);
  const height = Math.max(2, Math.round((width * recording.height) / recording.width / 2) * 2);
  const wanted = shots.map((shot) => recording.indexAt(shot.timeSec));
  const pictures = new Map<number, Buffer>();
  await recording.read([...new Set(wanted)].sort((a, b) => a - b), { width, height }, (index, rgb) => pictures.set(index, Buffer.from(rgb)));
  const scale = width / recording.width;
  return shots.map((shot, i) => ({
    label: shot.label, width, height, rgb: pictures.get(wanted[i]!)!,
    ...(shot.rect ? { mark: { x: shot.rect[0] * scale, y: shot.rect[1] * scale, width: shot.rect[2] * scale, height: shot.rect[3] * scale } } : {}),
  }));
}

async function drawAnalysis(recording: OpenedRecording, events: RecordingEvent[], options: AnalyzeRecordingOptions & { outputPath: string }): Promise<void> {
  const times = recording.probe.timeline.frameTimesSec;
  const at = (timeSec: number) => `${timeSec.toFixed(2)}s`;
  const shots: RecordingShot[] = [
    { timeSec: 0, label: `first ${at(0)}` },
    ...events.map((event) => ({ timeSec: event.endSec, label: `#${event.index} ${event.kind} ${at(event.startSec)}-${at(event.endSec)}`, rect: event.rect })),
    { timeSec: times.at(-1)!, label: `last ${at(times.at(-1)!)}` },
  ];
  await drawSheet({ rows: [], cells: await pictureCells(recording, shots, options.cellWidth ?? 220), columns: 6, outputPath: options.outputPath, overwrite: options.overwrite, inputs: [options.videoPath] });
}
