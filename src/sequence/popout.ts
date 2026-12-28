import type { ScreenFit } from "../media/clip.js";
import type { ScreenPicture } from "../media/screen.js";
import type { CachedPass1Frame } from "../render/cache.js";
import type { Popout } from "./schema.js";

type Box = [number, number, number, number];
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
  live?: LiveCard;
  clock?: number[];
  indices?: number[];
  index?: number;
  effect: Popout;
  fit: ScreenFit;
}
type Matrix = [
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
function project(m: Matrix, x: number, y: number) {
  const z = m[6] * x + m[7] * y + m[8];
  return [
    (m[0] * x + m[1] * y + m[2]) / z,
    (m[3] * x + m[4] * y + m[5]) / z,
  ] as const;
}

/** Sample the very same decoded texture as the glass, using the current pose, never a guessed screen box. */
export function drawPopout(
  { effect, fit, live, clock, indices }: ProjectedCard,
  t: number,
  body: CachedPass1Frame,
  pic: ScreenPicture | undefined,
  out: Uint8Array,
  width: number,
  height: number,
  stride = 3,
  localFrame = 0,
) {
  if (t < effect.startSec || t >= effect.endSec) return undefined;
  function invalid(): false {
    if (live) throw Error("Card hidden or cropped at frame " + localFrame);
    return false;
  }
  if (!pic) return invalid();
  // A missing measurement must never interpolate through an occlusion.
  let box = effect.rect;
  if (live?.rows) {
    const top = live.rows[indices![localFrame]!];
    if (top === undefined) return undefined;
    box = [box[0], top, box[2], box[3]];
  } else if (live) box = atTime(live, clock![localFrame]!);
  const [x, y, w, h] = box,
    { source, visibleSource: v, screenRect: r, texture } = fit;
  const u = (a: number) =>
    (r.x + ((a * source.width - v.x) * r.width) / v.width) / texture.width;
  const b = (a: number) =>
    (r.y + ((a * source.height - v.y) * r.height) / v.height) / texture.height;
  const left = u(x),
    right = u(x + w),
    top = b(y),
    bottom = b(y + h);
  if (left < 0 || top < 0 || right > 1 || bottom > 1) return invalid();
  const meta = JSON.parse(body.metaJson) as {
    screens: Face[];
    bboxX: number;
    bboxY: number;
    bboxW: number;
    bboxH: number;
  };
  const face = meta.screens.find(
    (f) =>
      f.screen_id === 0 &&
      f.visible &&
      f.u_range[0] <= left &&
      f.u_range[1] >= right,
  );
  if (!face) return invalid();
  const matrix = face.homography_px_to_uv,
    inv = inverse(matrix);
  if (!inv) return invalid();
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
  if (!f) return undefined;
  if (!Number.isFinite(cx + cy)) return invalid();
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
    if (!(desired >= 1)) return invalid();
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
    return invalid();
  for (const [px, py] of corners) {
    const i = Math.floor(px) - meta.bboxX,
      j = Math.floor(py) - meta.bboxY;
    if (
      i < 0 ||
      j < 0 ||
      i >= meta.bboxW ||
      j >= meta.bboxH ||
      (body.screenAlpha[j * meta.bboxW + i] ?? 0) < 128
    )
      return invalid();
  }
  const mix = (i: number, c: number, alpha: number) => {
    out[i] = Math.round(out[i]! * (1 - alpha) + c * alpha);
  };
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
        if (alpha > 0)
          for (let ch = 0; ch < 3; ch++)
            mix((y * width + x) * stride + ch, 0, alpha);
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
        if (shadow > 0)
          for (let k = 0; k < 3; k++) mix(idx + k, 0, 0.22 * f * shadow);
        continue;
      }
      const tx = Math.max(0, Math.min(pic.width - 1, u * pic.width - 0.5)),
        ty = Math.max(0, Math.min(pic.height - 1, v * pic.height - 0.5));
      const ix = Math.floor(tx),
        iy = Math.floor(ty),
        fx = tx - ix,
        fy = ty - iy;
      for (let k = 0; k < 3; k++) {
        const line = (row: number) =>
          pic.buffer[3 * (row * pic.width + ix) + k]! * (1 - fx) +
          pic.buffer[
            3 * (row * pic.width + Math.min(ix + 1, pic.width - 1)) + k
          ]! *
            fx;
        mix(
          idx + k,
          line(iy) * (1 - fy) + line(Math.min(iy + 1, pic.height - 1)) * fy,
          (live ? 1 : f) * Math.min(1, edge),
        );
      }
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
        for (let ch = 0; ch < 3; ch++)
          mix((j * width + i) * stride + ch, 255, alpha);
      }
  }
  return true;
}
