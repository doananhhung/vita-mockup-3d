import type { ScreenFit } from "../media/clip.js";
import type { ScreenPicture } from "../media/screen.js";
import type { CachedPass1Frame } from "../render/cache.js";
import type { Popout } from "./schema.js";

export type Box = [number, number, number, number];
export interface LiveCard {
  rows?: Record<number, number>;
  device: string;
  effect: Popout;
  width: number;
  safe: Box;
  track?: { time: number; rect: Box }[];
}
function atTime(l: LiveCard, t: number): Box {
  const points = l.track;
  if (!points?.length) return l.effect.rect;
  const i = points.findIndex((p) => p.time >= t);
  if (i < 0) return points.at(-1)!.rect;
  if (i === 0) return points[0]!.rect;
  const a = points[i - 1]!,
    b = points[i]!,
    f = (t - a.time) / (b.time - a.time);
  return a.rect.map((v, k) => v + (b.rect[k]! - v) * f) as Box;
}
export interface ProjectedCard {
  /** Names the shot in errors. */
  shot?: string;
  live?: LiveCard;
  clock?: number[];
  indices?: number[];
  index?: number;
  effect: Popout;
  fit: ScreenFit;
}
export type Matrix = [
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
];
interface Face {
  screen_id: number;
  visible: boolean;
  homography_px_to_uv: Matrix;
  u_range: [number, number];
}
function inverse([a, b, c, d, e, f, g, h, i]: Matrix): Matrix | null {
  const A = e * i - f * h,
    B = f * g - d * i,
    C = d * h - e * g,
    det = a * A + b * B + c * C;
  if (!(det > 0)) return null;
  return [
    A,
    c * h - b * i,
    b * f - c * e,
    B,
    a * i - c * g,
    c * d - a * f,
    C,
    b * g - a * h,
    a * e - b * d,
  ].map((v) => v / det) as Matrix;
}
export function project(m: Matrix, x: number, y: number) {
  const z = m[6] * x + m[7] * y + m[8];
  return [
    (m[0] * x + m[1] * y + m[2]) / z,
    (m[3] * x + m[4] * y + m[5]) / z,
  ] as const;
}

/** Why a card cannot be drawn. The check and the renderer report the same reasons. */
export type CardReason =
  | "NO_PICTURE"
  | "OUTSIDE_PICTURE"
  | "NO_FLAT_FACE"
  | "TOO_WIDE"
  | "NO_ROOM"
  | "OFF_OUTPUT"
  | "CORNER_HIDDEN";
export interface CardMiss {
  state: "miss";
  reason: CardReason;
  /** Which edge or corner of the region is concerned. */
  at?: string;
  measured?: number;
  limit?: number;
}
/** Where the displays of a phone are in the output, and how much of a pixel shows the glass (0-255). */
export interface CardSurface {
  screens: Face[];
  /** Undefined if a coarse measurement cannot tell. */
  coverage(x: number, y: number): number | undefined;
}
const CORNER_COVERAGE = 128;

export function describeMiss({ reason, at, measured, limit }: CardMiss): string {
  const n = (v = 0) => String(Number(v.toFixed(3)));
  switch (reason) {
    case "NO_PICTURE":
      return "the recording has no picture at this time";
    case "OUTSIDE_PICTURE":
      return "the " + at + " edge of the region is outside the picture on the glass (at " + n(measured) + ", limit " + n(limit) + ")";
    case "NO_FLAT_FACE":
      return "no single flat part of the display faces the camera and holds the whole region";
    case "TOO_WIDE":
      return "the region already covers " + n(measured) + " of the output width, more than the card width " + n(limit);
    case "NO_ROOM":
      return "the region needs " + n(measured) + " of the output " + at + ", but the safe area has " + n(limit);
    case "OFF_OUTPUT":
      return "the card would leave the output or shrink below 4 pixels";
    case "CORNER_HIDDEN":
      return (
        "the " + at + " corner of the region is not on visible glass (coverage " + n(measured) + ", needs " + n(limit) +
        " of 255), for example at a rounded display corner, a camera cutout or outside the frame"
      );
  }
}
export function surfaceOf(body: CachedPass1Frame): CardSurface {
  const meta = JSON.parse(body.metaJson) as {
    screens: Face[];
    bboxX: number;
    bboxY: number;
    bboxW: number;
    bboxH: number;
  };
  return {
    screens: meta.screens,
    coverage(x, y) {
      const i = x - meta.bboxX,
        j = y - meta.bboxY;
      return i < 0 || j < 0 || i >= meta.bboxW || j >= meta.bboxH ? 0 : (body.screenAlpha[j * meta.bboxW + i] ?? 0);
    },
  };
}

/** The region in one frame of the shot. A followed region that was not found is `undefined`, never guessed. */
export function regionAt({ effect, live, clock, indices }: ProjectedCard, localFrame: number): Box | undefined {
  if (live?.rows) {
    const top = live.rows[indices![localFrame]!];
    return top === undefined ? undefined : [effect.rect[0], top, effect.rect[2], effect.rect[3]];
  }
  return live ? atTime(live, clock![localFrame]!) : effect.rect;
}
/** From fractions of the recording to fractions of the glass. */
export function glassMap({ source, visibleSource: v, screenRect: r, texture }: ScreenFit) {
  return {
    u: (a: number) => (r.x + ((a * source.width - v.x) * r.width) / v.width) / texture.width,
    b: (a: number) => (r.y + ((a * source.height - v.y) * r.height) / v.height) / texture.height,
  };
}
/** The flat part of the main display that faces the camera and holds this stretch of its width. */
export function flatFace(surface: CardSurface, left: number, right: number) {
  const face = surface.screens.find((f) => f.screen_id === 0 && f.visible && f.u_range[0] <= left && f.u_range[1] >= right);
  const inv = face && inverse(face.homography_px_to_uv);
  return face && inv ? { matrix: face.homography_px_to_uv, inv } : undefined;
}
/** Mixes a colour over a pixel of an RGB picture, or of an RGBA one that may be transparent. */
export function mixPixel(out: Uint8Array, at: number, stride: number, r: number, g: number, b: number, alpha: number) {
  const under = stride === 4 ? out[at + 3]! / 255 : 1;
  const total = alpha + under * (1 - alpha);
  if (!(total > 0)) return;
  const over = under === 1 ? alpha : alpha / total;
  out[at] = Math.round(out[at]! * (1 - over) + r * over);
  out[at + 1] = Math.round(out[at + 1]! * (1 - over) + g * over);
  out[at + 2] = Math.round(out[at + 2]! * (1 - over) + b * over);
  if (under !== 1) out[at + 3] = Math.round(total * 255);
}

/** Places a card in one frame, without drawing. The renderer and the check share this decision. */
export function placePopout(
  { effect, fit, live, clock, indices }: ProjectedCard,
  t: number,
  surface: CardSurface,
  hasPicture: boolean,
  width: number,
  height: number,
  localFrame = 0,
) {
  if (t < effect.startSec || t >= effect.endSec) return { state: "idle" as const };
  const miss = (reason: CardReason, detail: Omit<CardMiss, "state" | "reason"> = {}): CardMiss => ({
    state: "miss",
    reason,
    ...detail,
  });
  if (!hasPicture) return miss("NO_PICTURE");
  const box = regionAt({ effect, fit, ...(live ? { live } : {}), ...(clock ? { clock } : {}), ...(indices ? { indices } : {}) }, localFrame);
  if (!box) return { state: "idle" as const };
  const [x, y, w, h] = box,
    { u, b } = glassMap(fit);
  const left = u(x),
    right = u(x + w),
    top = b(y),
    bottom = b(y + h);
  for (const [at, measured, limit] of [
    ["left", left, 0],
    ["top", top, 0],
    ["right", right, 1],
    ["bottom", bottom, 1],
  ] as const)
    if (limit ? measured > 1 : measured < 0) return miss("OUTSIDE_PICTURE", { at, measured, limit });
  const flat = flatFace(surface, left, right);
  if (!flat) return miss("NO_FLAT_FACE");
  const { matrix, inv } = flat;
  const corners = [
    [left, top],
    [right, top],
    [right, bottom],
    [left, bottom],
  ].map(([a, b]) => project(inv, a!, b!));
  const [cx, cy] = project(inv, (left + right) / 2, (top + bottom) / 2);
  const phase = effect.easeSec
    ? Math.min(
        1,
        (t - effect.startSec) / effect.easeSec,
        (effect.endSec - t) / effect.easeSec,
      )
    : 1;
  const f = phase * phase * (3 - 2 * phase);
  if (!f) return { state: "idle" as const };
  if (!Number.isFinite(cx + cy)) return miss("NO_FLAT_FACE");
  let desired = effect.scale;
  if (live) {
    const [sx, sy, sw, sh] = live.safe;
    const X = corners.map((p) => p[0]),
      Y = corners.map((p) => p[1]);
    const l = cx - Math.min(...X),
      r = Math.max(...X) - cx,
      u = cy - Math.min(...Y),
      d = Math.max(...Y) - cy;
    desired = Math.min(
      4,
      (live.width * width) / (l + r),
      (sw * width) / (l + r),
      (sh * height) / (u + d),
    );
    if (!(desired >= 1)) {
      const wide = (l + r) / width,
        tall = (u + d) / height;
      if (wide > sw) return miss("NO_ROOM", { at: "width", measured: wide, limit: sw });
      if (tall > sh) return miss("NO_ROOM", { at: "height", measured: tall, limit: sh });
      return miss("TOO_WIDE", { measured: wide, limit: live.width });
    }
    const tx = Math.min(
      (sx + sw) * width - r * desired,
      Math.max(sx * width + l * desired, cx),
    );
    const ty = Math.min(
      (sy + sh) * height - d * desired,
      Math.max(sy * height + u * desired, cy),
    );
    effect = { ...effect, destination: [tx / width, ty / height] };
  }
  const scale = 1 + (desired - 1) * f,
    dx = effect.destination ? (effect.destination[0] * width - cx) * f : 0,
    dy = effect.destination
      ? (effect.destination[1] * height - cy) * f
      : -height * effect.lift * f;
  const xs = corners.map(([x]) => cx + (x - cx) * scale + dx),
    ys = corners.map(([, y]) => cy + (y - cy) * scale + dy);
  const l = Math.floor(Math.min(...xs)),
    a = Math.floor(Math.min(...ys)),
    endX = Math.ceil(Math.max(...xs)),
    endY = Math.ceil(Math.max(...ys));
  if (!(
    l >= 0 &&
    a >= 0 &&
    endX <= width &&
    endY <= height &&
    endX - l >= 4 &&
    endY - a >= 4
  ))
    return miss("OFF_OUTPUT");
  for (const [i, [px, py]] of corners.entries()) {
    const measured = surface.coverage(Math.floor(px), Math.floor(py));
    if (measured === undefined) return { state: "unsure" as const };
    if (measured < CORNER_COVERAGE)
      return miss("CORNER_HIDDEN", {
        at: ["top left", "top right", "bottom right", "bottom left"][i]!,
        measured,
        limit: CORNER_COVERAGE,
      });
  }
  return { state: "shown" as const, effect, u, b, left, right, top, bottom, matrix, inv, cx, cy, f, scale, dx, dy, l, a, endX, endY };
}

/** Sample the very same decoded texture as the glass, using the current pose, never a guessed screen box. */
export function drawPopout(
  card: ProjectedCard,
  t: number,
  body: CachedPass1Frame,
  pic: ScreenPicture | undefined,
  out: Uint8Array,
  width: number,
  height: number,
  stride = 3,
  localFrame = 0,
) {
  const place = placePopout(card, t, surfaceOf(body), !!pic, width, height, localFrame);
  if (place.state === "idle") return undefined;
  if (place.state !== "shown" || !pic) {
    if (card.live && place.state === "miss")
      throw Error(
        "Card cannot be drawn: " + (card.shot === undefined ? "" : 'shot "' + card.shot + '", ') +
          "frame " + localFrame + ": " + describeMiss(place) + " [" + place.reason + "]",
      );
    return false;
  }
  const live = card.live;
  const { effect, u, b, left, right, top, bottom, matrix, inv, cx, cy, f, scale, dx, dy, l, a, endX, endY } = place;
  const shade = Math.max(1, Math.round(height * 0.007 * f));
  const radius =
    Math.min(right - left, ((bottom - top) * pic.height) / pic.width) *
    pic.width *
    0.07;
  const mask = (u: number, v: number) => {
    const x = radius - Math.min(u - left, right - u) * pic.width;
    const y = radius - Math.min(v - top, bottom - v) * pic.height;
    return (
      radius -
      Math.hypot(Math.max(x, 0), Math.max(y, 0)) -
      Math.min(Math.max(x, y), 0)
    );
  };
  // Optional diffuse shadow behind the contact shadow, independent of texture sampling.
  if (effect.shadow === "layered") {
    const spread = Math.max(2, shade * 3);
    for (
      let y = Math.max(0, a - spread);
      y < Math.min(height, endY + 2 * spread);
      y++
    )
      for (
        let x = Math.max(0, l - spread);
        x < Math.min(width, endX + spread);
        x++
      ) {
        const [u, v] = project(
          matrix,
          cx + (x + 0.5 - cx - dx) / scale,
          cy + (y + 0.5 - cy - dy - spread * 0.6) / scale,
        );
        const alpha =
          0.19 *
          f *
          Math.max(0, Math.min(1, 0.5 + mask(u, v) / Math.max(radius * 2, 1)));
        if (alpha > 0) mixPixel(out, (y * width + x) * stride, stride, 0, 0, 0, alpha);
      }
  }
  for (let j = a; j < Math.min(height, endY + shade); j++)
    for (let i = l; i < endX; i++) {
      const px = cx + (i + 0.5 - cx - dx) / scale,
        py = cy + (j + 0.5 - cy - dy) / scale;
      const [u, v] = project(matrix, px, py),
        idx = (j * width + i) * stride;
      const edge = mask(u, v);
      if (!(edge >= 0)) {
        const [su, sv] = project(matrix, px, py - shade / scale);
        const shadow = Math.max(
          0,
          Math.min(1, 0.5 + mask(su, sv) / Math.max(1, radius)),
        );
        if (shadow > 0) mixPixel(out, idx, stride, 0, 0, 0, 0.22 * f * shadow);
        continue;
      }
      const tx = Math.max(0, Math.min(pic.width - 1, u * pic.width - 0.5)),
        ty = Math.max(0, Math.min(pic.height - 1, v * pic.height - 0.5));
      const ix = Math.floor(tx),
        iy = Math.floor(ty),
        fx = tx - ix,
        fy = ty - iy;
      const colour = (k: number) => {
        const line = (row: number) =>
          pic.buffer[3 * (row * pic.width + ix) + k]! * (1 - fx) +
          pic.buffer[
            3 * (row * pic.width + Math.min(ix + 1, pic.width - 1)) + k
          ]! *
            fx;
        return line(iy) * (1 - fy) + line(Math.min(iy + 1, pic.height - 1)) * fy;
      };
      mixPixel(out, idx, stride, colour(0), colour(1), colour(2), (live ? 1 : f) * Math.min(1, edge));
    }
  // Both anchors originate in the recording, including fit and crop.
  const tap = effect.tap;
  if (tap && t >= tap.timeSec && t < tap.timeSec + 0.4) {
    const [sx, sy] = project(inv, u(tap.point[0]), b(tap.point[1]));
    const tx = tap.anchor === "card" ? cx + (sx - cx) * scale + dx : sx;
    const ty = tap.anchor === "card" ? cy + (sy - cy) * scale + dy : sy;
    const progress = (t - tap.timeSec) / 0.4,
      unit = Math.min(width, height);
    const radius = unit * (0.016 + progress * 0.047),
      thickness = Math.max(1, unit * 0.005);
    const extent = radius + thickness + 1;
    for (
      let j = Math.max(0, Math.floor(ty - extent));
      j < Math.min(height, ty + extent);
      j++
    )
      for (
        let i = Math.max(0, Math.floor(tx - extent));
        i < Math.min(width, tx + extent);
        i++
      ) {
        const d = Math.hypot(i + 0.5 - tx, j + 0.5 - ty);
        const alpha =
          (1 - progress) *
          Math.max(0, Math.min(1, thickness + 0.5 - Math.abs(d - radius)));
        mixPixel(out, (j * width + i) * stride, stride, 255, 255, 255, alpha);
      }
  }
  return true;
}
