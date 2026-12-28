import type { ScreenFit } from "../media/clip.js";
import type { ScreenPicture } from "../media/screen.js";
import type { CachedPass1Frame } from "../render/cache.js";
import type { Popout } from "./schema.js";

export interface ProjectedCard {
  effect: Popout;
  fit: ScreenFit;
}
type Matrix = [number, number, number, number, number, number, number, number, number];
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
  return [A, c * h - b * i, b * f - c * e, B, a * i - c * g, c * d - a * f, C, b * g - a * h, a * e - b * d].map(
    (v) => v / det,
  ) as Matrix;
}
function project(m: Matrix, x: number, y: number) {
  const z = m[6] * x + m[7] * y + m[8];
  return [(m[0] * x + m[1] * y + m[2]) / z, (m[3] * x + m[4] * y + m[5]) / z] as const;
}

/** Sample the very same decoded texture as the glass, using the current pose, never a guessed screen box. */
export function drawPopout(
  { effect, fit }: ProjectedCard,
  t: number,
  body: CachedPass1Frame,
  pic: ScreenPicture | undefined,
  out: Uint8Array,
  width: number,
  height: number,
  stride = 3,
) {
  if (t < effect.startSec || t >= effect.endSec) return undefined;
  if (!pic) return false;
  const [x, y, w, h] = effect.rect,
    { source, visibleSource: v, screenRect: r, texture } = fit;
  const u = (a: number) => (r.x + ((a * source.width - v.x) * r.width) / v.width) / texture.width;
  const b = (a: number) => (r.y + ((a * source.height - v.y) * r.height) / v.height) / texture.height;
  const left = u(x),
    right = u(x + w),
    top = b(y),
    bottom = b(y + h);
  if (left < 0 || top < 0 || right > 1 || bottom > 1) return false;
  const meta = JSON.parse(body.metaJson) as {
    screens: Face[];
    bboxX: number;
    bboxY: number;
    bboxW: number;
    bboxH: number;
  };
  const face = meta.screens.find(
    (f) => f.screen_id === 0 && f.visible && f.u_range[0] <= left && f.u_range[1] >= right,
  );
  if (!face) return false;
  const matrix = face.homography_px_to_uv,
    inv = inverse(matrix);
  if (!inv) return false;
  const corners = [
    [left, top],
    [right, top],
    [right, bottom],
    [left, bottom],
  ].map(([a, b]) => project(inv, a!, b!));
  const [cx, cy] = project(inv, (left + right) / 2, (top + bottom) / 2);
  const phase = effect.easeSec
    ? Math.min(1, (t - effect.startSec) / effect.easeSec, (effect.endSec - t) / effect.easeSec)
    : 1;
  const f = phase * phase * (3 - 2 * phase);
  if (!f) return undefined;
  if (!Number.isFinite(cx + cy)) return false;
  const scale = 1 + (effect.scale - 1) * f,
    dy = -height * effect.lift * f;
  const xs = corners.map(([x]) => cx + (x - cx) * scale),
    ys = corners.map(([, y]) => cy + (y - cy) * scale + dy);
  const l = Math.floor(Math.min(...xs)),
    a = Math.floor(Math.min(...ys)),
    endX = Math.ceil(Math.max(...xs)),
    endY = Math.ceil(Math.max(...ys));
  if (!(l >= 0 && a >= 0 && endX <= width && endY <= height && endX - l >= 4 && endY - a >= 4)) return false;
  for (const [px, py] of corners) {
    const i = Math.floor(px) - meta.bboxX,
      j = Math.floor(py) - meta.bboxY;
    if (i < 0 || j < 0 || i >= meta.bboxW || j >= meta.bboxH || (body.screenAlpha[j * meta.bboxW + i] ?? 0) < 128)
      return false;
  }
  const mix = (i: number, c: number, alpha: number) => {
    out[i] = Math.round(out[i]! * (1 - alpha) + c * alpha);
  };
  const shade = Math.max(1, Math.round(height * 0.007 * f));
  const radius = Math.min(right - left, ((bottom - top) * pic.height) / pic.width) * pic.width * 0.07;
  const mask = (u: number, v: number) => {
    const x = radius - Math.min(u - left, right - u) * pic.width;
    const y = radius - Math.min(v - top, bottom - v) * pic.height;
    return radius - Math.hypot(Math.max(x, 0), Math.max(y, 0)) - Math.min(Math.max(x, y), 0);
  };
  for (let j = a; j < Math.min(height, endY + shade); j++)
    for (let i = l; i < endX; i++) {
      const px = cx + (i + 0.5 - cx) / scale,
        py = cy + (j + 0.5 - cy - dy) / scale;
      const [u, v] = project(matrix, px, py),
        idx = (j * width + i) * stride;
      const edge = mask(u, v);
      if (!(edge >= 0)) {
        const [su, sv] = project(matrix, px, py - shade / scale);
        const shadow = Math.max(0, Math.min(1, 0.5 + mask(su, sv) / Math.max(1, radius)));
        if (shadow > 0) for (let k = 0; k < 3; k++) mix(idx + k, 0, 0.22 * f * shadow);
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
          pic.buffer[3 * (row * pic.width + Math.min(ix + 1, pic.width - 1)) + k]! * fx;
        mix(idx + k, line(iy) * (1 - fy) + line(Math.min(iy + 1, pic.height - 1)) * fy, f * Math.min(1, edge));
      }
    }
  return true;
}
