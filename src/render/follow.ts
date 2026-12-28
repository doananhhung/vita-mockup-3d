/** Finds a region of a recording again while the recording scrolls. The matcher is the one of `showcase`. */
import { sourceIndexAt } from "../media/clip.js";
import { openSourceFrameReader } from "../media/ffmpeg.js";
import type { LayerClip } from "../media/screen.js";
import type { ResolvedEmphasis } from "../scene/schema.js";
import { locateRows } from "../showcase/tracker.mjs";

/** Columns kept of each picture. The matcher looks at 20 of them. */
const COLUMNS = 96;
const MAX_ROWS = 2400;
const MIN_ROWS = 800;
const MAX_BYTES = 160 * 1024 * 1024;

const WHY: Record<string, string> = {
  "Select a larger visible textured patch": "the followed patch is too small or outside `visible`; set follow.region to a larger patch that moves with it, such as its whole row (at least 11% of the width)",
  "Not enough distinct detail in anchor": "the followed patch has too little detail; set follow.region to a patch with text or icons",
  "Low detail": "the followed patch has too little detail; set follow.region to a patch with text or icons",
};

const known = new Map<string, Promise<Record<number, number>>>();

/**
 * The top of `region` in each source picture that the effect uses. A picture in which the patch is hidden,
 * or could be another one that looks alike, is left out.
 */
export function followRegion(clip: LayerClip, item: ResolvedEmphasis, usedFrames: readonly number[], where: string): Promise<Record<number, number>> {
  const key = JSON.stringify([clip.media.input, clip.segment.path, clip.probe.info, item.region, item.follow, Math.min(...usedFrames), Math.max(...usedFrames)]);
  let found = known.get(key);
  if (!found) {
    found = locate(clip, item, usedFrames, where);
    // A file can be replaced under the same name while a program runs; keep only what one render needs.
    if (known.size >= 32) known.clear();
    known.set(key, found);
    found.catch(() => known.delete(key));
  }
  return found;
}

async function locate(clip: LayerClip, item: ResolvedEmphasis, usedFrames: readonly number[], where: string): Promise<Record<number, number>> {
  const follow = item.follow!;
  const { timeline, framePts, info } = clip.probe;
  if (timeline.still) return Object.fromEntries(usedFrames.map((i) => [i, item.region[1]]));
  if (follow.atSec >= timeline.endSec) throw new Error(`${where}: follow.atSec (${follow.atSec}) is after the end of the recording (${timeline.endSec.toFixed(2)} s)`);
  const anchor = sourceIndexAt(timeline.frameTimesSec, follow.atSec);
  const first = Math.min(anchor, ...usedFrames);
  const count = Math.max(anchor, ...usedFrames) - first + 1;
  const rows = Math.min(MAX_ROWS, info.displayHeight, Math.floor(MAX_BYTES / (count * COLUMNS)));
  if (rows < Math.min(MIN_ROWS, info.displayHeight)) throw new Error(`${where}: following ${count} pictures of the recording takes too much memory; make the shot or the effect shorter, or give a track`);
  const height = Math.floor(rows / 2) * 2;
  const pictures = new Uint8Array(count * COLUMNS * height);
  const reader = openSourceFrameReader(clip.media.input, Array.from({ length: count }, (_, i) => first + i), [`scale=${COLUMNS}:${height}`], COLUMNS, height, framePts);
  try {
    for (let i = 0; i < count; i++) {
      const rgb = await reader.frame(first + i);
      for (let k = 0, at = i * COLUMNS * height; k < rgb.length; k += 3) pictures[at++] = (rgb[k]! * 77 + rgb[k + 1]! * 150 + rgb[k + 2]! * 29) >> 8;
    }
  } finally {
    await reader.close();
  }
  const patch = follow.region ?? item.region;
  const offset = item.region[1] - patch[1];
  try {
    const { points } = locateRows(pictures, COLUMNS, height, patch, follow.visible ?? [0, 1], anchor - first, 0, count - 1);
    return Object.fromEntries([...points].map(([i, top]) => [first + i, top + offset]).sort((a, b) => a[0]! - b[0]!));
  } catch (err) {
    const message = (err as Error).message;
    throw new Error(`${where}: cannot follow the region: ${WHY[message] ?? message}. Or give a track.`);
  }
}
