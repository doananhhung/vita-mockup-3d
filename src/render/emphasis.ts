/** Rings and lifted cards that keep to a part of the recording. Video, stills, contact sheet and checks share this. */
import type { ScreenPicture } from "../media/screen.js";
import type { LayerClip } from "../media/screen.js";
import { computeReferenceScale } from "../scene/presets.js";
import type { ResolvedDeviceLayer, ResolvedEmphasis, ResolvedShot } from "../scene/schema.js";
import {
  drawPopout, flatFace, glassMap, mixPixel, placePopout, project, regionAt, surfaceOf,
  type CardMiss, type CardSurface, type ProjectedCard,
} from "../sequence/popout.js";
import type { CachedPass1Frame } from "./cache.js";
import { followRegion } from "./follow.js";

type Ring = Extract<ResolvedEmphasis, { type: "ring" }>;

/** An emphasis with the places its region has in the recording. Plain data, so it can go to a worker. */
export interface PlacedEmphasis {
  spec: ResolvedEmphasis;
  /** Which phone of the shot. */
  index: number;
  card: ProjectedCard;
}

export const EMPHASIS_VERSION = 1;

export async function placeEmphasis(shot: ResolvedShot, clips: ReadonlyMap<ResolvedDeviceLayer, LayerClip>, fps: number): Promise<PlacedEmphasis[]> {
  return Promise.all((shot.emphasis ?? []).map(async (spec) => {
    const where = `Shot "${shot.id}", emphasis "${spec.id}"`;
    const index = shot.devices.findIndex((device) => device.id === spec.device);
    const clip = index < 0 ? undefined : clips.get(shot.devices[index]!);
    if (!clip) throw new Error(`${where}: phone "${spec.device}" shows no recording; set its screenSegment`);
    const { frameTimesSec } = clip.probe.timeline;
    const indices = clip.frames.map((frame) => frame.sourceIndex);
    const used = indices.filter((_, frame) => frame / fps >= spec.startSec && frame / fps < spec.endSec);
    const rows = spec.follow && used.length > 0 ? await followRegion(clip, spec, used, where) : undefined;
    const card: ProjectedCard = {
      shot: shot.id, index, indices, clock: indices.map((i) => frameTimesSec[i] ?? 0), fit: clip.fit,
      effect: { rect: spec.region, startSec: spec.startSec, endSec: spec.endSec, easeSec: spec.easeSec, scale: 1, lift: 0, ...(spec.type === "card" ? { shadow: spec.shadow } : {}) },
      live: {
        device: spec.device, width: spec.type === "card" ? spec.width : 1, safe: spec.type === "card" ? spec.area : [0, 0, 1, 1],
        effect: { rect: spec.region, startSec: spec.startSec, endSec: spec.endSec, easeSec: spec.easeSec, scale: 1, lift: 0, ...(spec.type === "card" ? { shadow: spec.shadow } : {}) },
        ...(rows ? { rows } : {}),
        ...(spec.track ? { track: spec.track.map((point) => ({ time: point.atSec, rect: point.region })) } : {}),
      },
    };
    return { spec, index, card };
  }));
}

/** How far in and out the effect is, both 0 to 1, or nothing outside its time. */
function phases({ startSec, endSec, easeSec }: ResolvedEmphasis, t: number): { enter: number; leave: number } | undefined {
  if (t < startSec - 1e-9 || t >= endSec - 1e-9) return undefined;
  const ease = (x: number) => { const c = Math.max(0, Math.min(1, x)); return c * c * (3 - 2 * c); };
  return easeSec > 0 ? { enter: ease((t - startSec) / easeSec), leave: ease((endSec - t) / easeSec) } : { enter: 1, leave: 1 };
}

const PULSE_SEC = 1;
function pulse(spec: Ring, t: number): number {
  return spec.motion === "pulse" ? 0.5 - 0.5 * Math.cos((2 * Math.PI * Math.max(0, t - spec.startSec - spec.easeSec)) / PULSE_SEC) : 0;
}

/** Everything about the effects, except the phone and its picture, that decides what a frame looks like. */
export function emphasisLook(items: readonly PlacedEmphasis[], localFrame: number, fps: number): unknown[] {
  const t = localFrame / fps;
  return items.map(({ spec, card }) => {
    const phase = phases(spec, t);
    return phase ? [phase.enter, phase.leave, regionAt(card, localFrame) ?? null, spec.type === "ring" ? pulse(spec, t) : 0] : null;
  });
}

export interface PlacedRing {
  state: "shown";
  matrix: NonNullable<ReturnType<typeof flatFace>>["matrix"];
  inv: NonNullable<ReturnType<typeof flatFace>>["inv"];
  left: number; top: number; right: number; bottom: number;
  /** Corners of the region in the output. */
  corners: Array<readonly [number, number]>;
  /** Part of the region lies outside the output. */
  cut: boolean;
}

/** Where a ring goes in one frame. The renderer and the check share this decision. */
export function placeRing(card: ProjectedCard, localFrame: number, surface: CardSurface, hasPicture: boolean, width: number, height: number): PlacedRing | CardMiss | { state: "lost" } {
  if (!hasPicture) return { state: "miss", reason: "NO_PICTURE" };
  const box = regionAt(card, localFrame);
  if (!box) return { state: "lost" };
  const { u, b } = glassMap(card.fit);
  const [left, right, top, bottom] = [u(box[0]), u(box[0] + box[2]), b(box[1]), b(box[1] + box[3])];
  // The middle of the target decides; a target that is half cropped by the glass is still pointed at.
  const [mu, mv] = [(left + right) / 2, (top + bottom) / 2];
  for (const [at, measured, limit] of [["left", mu, 0], ["top", mv, 0], ["right", mu, 1], ["bottom", mv, 1]] as const) {
    if (limit ? measured > 1 : measured < 0) return { state: "miss", reason: "OUTSIDE_PICTURE", at, measured, limit };
  }
  const flat = flatFace(surface, Math.max(0, left), Math.min(1, right));
  if (!flat) return { state: "miss", reason: "NO_FLAT_FACE" };
  const corners = ([[left, top], [right, top], [right, bottom], [left, bottom]] as const).map(([x, y]) => project(flat.inv, x, y));
  const [cx, cy] = project(flat.inv, mu, mv);
  if (!(cx >= 0 && cy >= 0 && cx < width && cy < height)) return { state: "miss", reason: "OFF_OUTPUT" };
  const cut = corners.some(([x, y]) => x < 0 || y < 0 || x > width || y > height);
  return { state: "shown", ...flat, left, top, right, bottom, corners, cut };
}

function drawRing(spec: Ring, place: PlacedRing, card: ProjectedCard, t: number, out: Uint8Array, width: number, height: number, stride: number, deviceOpacity: number): void {
  const phase = phases(spec, t);
  if (!phase) return;
  const unit = computeReferenceScale(width, height);
  const stroke = Math.max(1, spec.widthPx * unit);
  const { enter, leave } = phase;
  const { matrix, corners } = place;
  const { texture } = card.fit;
  const long = (a: readonly [number, number], b: readonly [number, number]) => Math.hypot(a[0] - b[0], a[1] - b[1]);
  const [w, h] = [(place.right - place.left) * texture.width, (place.bottom - place.top) * texture.height];
  // Pixels of the recording's picture for one pixel of the output, across and down.
  const sx = w / Math.max(1e-6, (long(corners[0]!, corners[1]!) + long(corners[3]!, corners[2]!)) / 2);
  const sy = h / Math.max(1e-6, (long(corners[0]!, corners[3]!) + long(corners[1]!, corners[2]!)) / 2);
  const small = Math.min(w / sx, h / sy);
  let pad = spec.paddingPx * unit + stroke / 2 + pulse(spec, t) * Math.max(4 * unit, small * 0.06);
  if (spec.motion === "pop") pad += (1 - enter) * Math.max(24 * unit, small * 0.35);
  const [hw, hh] = [w / 2 + pad * sx, h / 2 + pad * sy];
  const [mx, my] = [((place.left + place.right) / 2) * texture.width, ((place.top + place.bottom) / 2) * texture.height];
  const radius = spec.roundness * Math.min(hw, hh);
  const alpha = spec.opacity * leave * (spec.motion === "draw" ? 1 : enter) * deviceOpacity;
  if (alpha <= 0) return;
  const field = (x: number, y: number): readonly [number, number, number] => {
    const [u, v] = project(matrix, x, y);
    const [px, py] = [u * texture.width - mx, v * texture.height - my];
    if (spec.shape === "ellipse") return [(Math.hypot(px / hw, py / hh) - 1) * Math.min(hw, hh), px / hw, py / hh];
    const [qx, qy] = [Math.abs(px) - hw + radius, Math.abs(py) - hh + radius];
    return [Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - radius, px / hw, py / hh];
  };
  const reach = stroke * (spec.glow > 0 ? 4 : 1) + pad + 2;
  const xs = corners.map((c) => c[0]), ys = corners.map((c) => c[1]);
  const x0 = Math.max(0, Math.floor(Math.min(...xs) - reach)), x1 = Math.min(width, Math.ceil(Math.max(...xs) + reach));
  const y0 = Math.max(0, Math.floor(Math.min(...ys) - reach)), y1 = Math.min(height, Math.ceil(Math.max(...ys) + reach));
  const [r, g, b] = spec.colorRgb;
  for (let j = y0; j < y1; j++) {
    for (let i = x0; i < x1; i++) {
      const [d, ax, ay] = field(i + 0.5, j + 0.5);
      // Dividing by the slope keeps the stroke equally wide where the phone turns away.
      const slope = Math.hypot(field(i + 1.5, j + 0.5)[0] - d, field(i + 0.5, j + 1.5)[0] - d);
      const away = Math.abs(d) / Math.max(slope, 1e-6);
      let a = Math.max(0, Math.min(1, stroke / 2 + 0.5 - away));
      if (spec.glow > 0) a = Math.max(a, spec.glow * 0.7 * Math.exp(-((away / (stroke * 1.6)) ** 2)));
      if (a <= 0.004) continue;
      // Drawn like a pen stroke, clockwise from the top.
      if (spec.motion === "draw" && enter < 1) {
        const turn = (Math.atan2(ax, -ay) / (2 * Math.PI) + 1) % 1;
        a *= Math.max(0, Math.min(1, (enter * 1.02 - turn) * 60));
        if (a <= 0.004) continue;
      }
      mixPixel(out, (j * width + i) * stride, stride, r, g, b, a * alpha);
    }
  }
}

function drawCard(card: ProjectedCard, t: number, body: CachedPass1Frame, picture: ScreenPicture | undefined, out: Uint8Array, width: number, height: number, stride: number, localFrame: number, opacity: number): void {
  if (opacity >= 1) {
    drawPopout(card, t, body, picture, out, width, height, stride, localFrame);
    return;
  }
  // Fades as one piece with its phone, so its shadow does not show through it.
  const before = Uint8Array.from(out);
  if (!drawPopout(card, t, body, picture, out, width, height, stride, localFrame)) return;
  for (let i = 0; i < out.length; i++) if (out[i] !== before[i]) out[i] = Math.round(before[i]! + (out[i]! - before[i]!) * opacity);
}

export interface EmphasisFrame {
  items: readonly PlacedEmphasis[];
  /** Which phone was just drawn. */
  index: number;
  localFrame: number;
  fps: number;
  body: CachedPass1Frame;
  picture: ScreenPicture | undefined;
  out: Uint8Array;
  width: number;
  height: number;
  stride: 3 | 4;
  opacity: number;
  /** Small pictures: leave out what does not fit instead of failing. The check at full size decides. */
  lenient?: boolean;
}

/** Draws the effects of one phone over everything drawn so far. */
export function drawEmphasis({ items, index, localFrame, fps, body, picture, out, width, height, stride, opacity, lenient }: EmphasisFrame): void {
  if (opacity <= 1e-4) return;
  const t = localFrame / fps;
  for (const { spec, index: on, card } of items) {
    if (on !== index || !phases(spec, t)) continue;
    const surface = surfaceOf(body);
    if (spec.type === "card") {
      if ((lenient || spec.whenHidden === "hide") && placePopout(card, t, surface, picture !== undefined, width, height, localFrame).state !== "shown") continue;
      drawCard(card, t, body, picture, out, width, height, stride, localFrame, opacity);
      continue;
    }
    const place = placeRing(card, localFrame, surface, picture !== undefined, width, height);
    if (place.state === "shown") drawRing(spec, place, card, t, out, width, height, stride, opacity);
  }
}
