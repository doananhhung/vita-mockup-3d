/**
 * What lies under a ring or card in the recording: whether a card cuts through letters or controls, and whether the part
 * an effect points at is still the same while it is on. It compares pictures; it does not read them.
 */
import { openSourceFrameReader } from "../media/ffmpeg.js";
import type { LayerClip } from "../media/screen.js";

export type Region = readonly [x: number, y: number, width: number, height: number];
export type Side = "left" | "top" | "right" | "bottom";
/** A picture in shades of grey. */
export interface Grey { width: number; height: number; light: Uint8Array }

/** Wide enough for the small print of an app to be several pixels high. */
const READ_WIDTH = 540;
/** Enough to tell one page from another. */
const COMPARE_WIDTH = 180;

/** Pictures of the recording, `indices` ascending and unique, in the size of the display. */
export async function readGrey(clip: LayerClip, indices: readonly number[], kind: "read" | "compare"): Promise<Map<number, Grey>> {
  const { info, framePts } = clip.probe;
  const width = Math.max(2, Math.round(Math.min(kind === "read" ? READ_WIDTH : COMPARE_WIDTH, info.displayWidth) / 2) * 2);
  const height = Math.max(2, Math.round((width * info.displayHeight) / info.displayWidth / 2) * 2);
  const found = new Map<number, Grey>();
  if (indices.length === 0) return found;
  const reader = openSourceFrameReader(clip.media.input, [...indices], [`scale=${width}:${height}`], width, height, framePts);
  try {
    for (const index of indices) {
      const rgb = await reader.frame(index);
      const light = new Uint8Array(width * height);
      for (let k = 0, at = 0; at < light.length; k += 3) light[at++] = (rgb[k]! * 77 + rgb[k + 1]! * 150 + rgb[k + 2]! * 29) >> 8;
      found.set(index, { width, height, light });
    }
  } finally {
    await reader.close();
  }
  return found;
}

/** A step in brightness between neighbours that belongs to a letter, an icon or an edge. */
const DETAIL_STEP = 22;
/** The same for a frame of a control, which is often faint in a dark app. */
const FAINT_STEP = 12;
/** Letters, icons, buttons and rows are lower than this, as a share of the width. Pictures and whole panels, which may be cropped, are larger. */
const REACH = 0.2;
/** What stands out less than this on one side of the edge is only touched. */
const MIN_PART = 0.005;
/** One lone shape narrower than this can be a speck of a photo. */
const LONE_WIDTH = 0.05;

/** Letters, icons and controls that lie on both sides of one edge of `region`: how far they reach out of it and into it, as shares of the picture. */
function cutAt(picture: Grey, region: Region, side: Side): { out: number; into: number } | undefined {
  const { width, height, light } = picture;
  const upright = side === "left" || side === "right";
  // `a` runs across the edge and grows outwards, `b` runs along it.
  const sign = side === "left" || side === "top" ? -1 : 1;
  const [length, across] = upright ? [height, width] : [width, height];
  const edge = Math.round((side === "left" ? region[0] : side === "right" ? region[0] + region[2] : side === "top" ? region[1] : region[1] + region[3]) * across);
  const [from, to] = upright ? [region[1] * height, (region[1] + region[3]) * height] : [region[0] * width, (region[0] + region[2]) * width];
  const [b0, b1] = [Math.max(0, Math.round(from)), Math.min(length, Math.round(to))];
  const reach = Math.round(REACH * width), least = Math.max(2, Math.round(MIN_PART * width));
  // Nothing is lost at the border of the recording.
  if (edge < least || edge > across - least || b1 - b0 < 4) return undefined;
  const pixel = (a: number, b: number): number => {
    const p = sign > 0 ? edge + a : edge - 1 - a;
    return p < 0 || p >= across ? -1 : light[upright ? b * width + p : p * width + b]!;
  };
  const rows = 2 * reach, columns = b1 - b0;
  const ink = new Uint8Array(rows * columns);
  for (let j = 0; j < rows; j++) for (let i = 0; i < columns; i++) {
    const here = pixel(j - reach, b0 + i);
    if (here < 0) continue;
    const next = i + 1 < columns ? pixel(j - reach, b0 + i + 1) : -1, below = j + 1 < rows ? pixel(j - reach + 1, b0 + i) : -1;
    if ((next >= 0 && Math.abs(next - here) > FAINT_STEP) || (below >= 0 && Math.abs(below - here) > FAINT_STEP)) ink[j * columns + i] = 1;
  }
  let shapes = 0, wide = false, out = 0, into = 0;
  for (let start = 0; start < ink.length; start++) {
    if (ink[start] !== 1) continue;
    ink[start] = 2;
    const queue = [start];
    let [low, high, left, right] = [rows, -1, columns, -1];
    for (let at = queue.pop(); at !== undefined; at = queue.pop()) {
      const j = Math.floor(at / columns), i = at % columns;
      [low, high, left, right] = [Math.min(low, j), Math.max(high, j), Math.min(left, i), Math.max(right, i)];
      for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
        const [nj, ni] = [j + dj, i + di];
        if (nj < 0 || ni < 0 || nj >= rows || ni >= columns || ink[nj * columns + ni] !== 1) continue;
        ink[nj * columns + ni] = 2;
        queue.push(nj * columns + ni);
      }
    }
    // Larger than a control: a picture, a panel, the frame of a list.
    if (low === 0 || high === rows - 1 || high - low + 1 > reach) continue;
    const [inside, outside] = [reach - low, high + 1 - reach];
    if (inside < least || outside < least) continue;
    // Straight lines across the edge are frames.
    if (right - left + 1 <= 2) continue;
    shapes++;
    if (right - left + 1 >= LONE_WIDTH * width) wide = true;
    out = Math.max(out, outside);
    into = Math.max(into, inside);
  }
  return shapes === 0 || (shapes === 1 && !wide && !upright) ? undefined : { out: (out + least) / across, into: (into + least) / across };
}

/** The sides of `region` that go through letters, icons or controls in most of the pictures. */
export function cutSides(pictures: readonly Grey[], region: Region): Side[] {
  return (["left", "top", "right", "bottom"] as const).filter((side) => {
    const cut = pictures.filter((picture) => cutAt(picture, region, side)).length;
    return cut > 0 && cut >= pictures.length / 2;
  });
}

const MAX_MOVE = 0.12;

/** The region with each cut side moved to the nearest free place, or nothing when there is none close by. */
export function uncutRegion(pictures: readonly Grey[], region: Region): Region | undefined {
  const move = ([x, y, w, h]: Region, side: Side, by: number): Region | undefined => {
    let [l, t, r, b] = [x, y, x + w, y + h];
    if (side === "left") l -= by; else if (side === "right") r += by; else if (side === "top") t -= by; else b += by;
    [l, t, r, b] = [Math.max(0, l), Math.max(0, t), Math.min(1, r), Math.min(1, b)];
    return r - l < w / 2 || b - t < h / 2 ? undefined : [l, t, r - l, b - t];
  };
  let now = region;
  for (const side of cutSides(pictures, region)) {
    let best: { by: number; region: Region } | undefined;
    for (const outwards of [true, false]) {
      let by = 0;
      // The next line of text may be cut then, so go on until nothing is.
      for (let i = 0; i < 6 && Math.abs(by) <= MAX_MOVE; i++) {
        const trial = move(now, side, by);
        if (!trial) break;
        const cuts = pictures.flatMap((picture) => cutAt(picture, trial, side) ?? []);
        if (cuts.length === 0) {
          // The whole line is better than none of it, unless it is much further away.
          if (!best || Math.abs(by) * 2 < Math.abs(best.by)) best = { by, region: trial };
          break;
        }
        by += outwards ? Math.max(...cuts.map((cut) => cut.out)) : -Math.max(...cuts.map((cut) => cut.into));
      }
    }
    if (!best) return undefined;
    now = best.region;
  }
  const rounded = now.map((value) => Number(value.toFixed(4))) as unknown as Region;
  return cutSides(pictures, rounded).length === 0 ? rounded : undefined;
}

/** A pixel must differ by more than this; compression noise stays below. */
const CHANGED = 28;
/** From this share of what is drawn there on, another thing is there. */
const REPLACED = 0.5;
/** Too little around it to say whether the page changed or only the control. */
const MAX_AREA = 0.5;

/** How much of what is drawn in a part of two pictures differs, 0 to 1. */
function changedShare(a: Grey, b: Grey, part: (x: number, y: number) => boolean, box: readonly number[]): number {
  let changed = 0, drawn = 0;
  const { width, light } = a, other = b.light;
  for (let y = box[1]!; y < box[3]!; y++) for (let x = box[0]!; x < box[2]!; x++) {
    if (!part(x, y)) continue;
    const i = y * width + x;
    const differs = Math.abs(light[i]! - other[i]!) > CHANGED;
    if (differs) changed++;
    const edge = (l: Uint8Array) => (x + 1 < width && Math.abs(l[i + 1]! - l[i]!) > DETAIL_STEP) || (i + width < l.length && Math.abs(l[i + width]! - l[i]!) > DETAIL_STEP);
    if (differs || edge(light) || edge(other)) drawn++;
  }
  return drawn < 6 ? 0 : changed / drawn;
}

/**
 * Whether the page under a region is another one. A tick, a switch or a number that changes on its own is what an
 * effect often waits for, so what lies around the region has to change as well.
 */
export function isReplaced(a: Grey, b: Grey, region: Region): boolean {
  const { width, height } = a;
  if (region[2] * region[3] > MAX_AREA) return false;
  const [l, t, r, d] = [region[0] * width, region[1] * height, (region[0] + region[2]) * width, (region[1] + region[3]) * height];
  const clamp = (value: number, max: number) => Math.max(0, Math.min(max, Math.round(value)));
  const inner = [clamp(l, width), clamp(t, height), clamp(r, width), clamp(d, height)];
  const around = Math.max(0.12 * width, d - t);
  const outer = [clamp(l - around, width), clamp(t - around, height), clamp(r + around, width), clamp(d + around, height)];
  const isInner = (x: number, y: number) => x >= inner[0]! && x < inner[2]! && y >= inner[1]! && y < inner[3]!;
  return changedShare(a, b, isInner, inner) >= REPLACED && changedShare(a, b, (x, y) => !isInner(x, y), outer) >= REPLACED;
}
