/**
 * Effects of a version 2.0 shot that need the pose of the phone: cards that leave the screen, a pointer that
 * taps, blur by depth and blur by motion. They work on the pictures of Pass 1 and 2, so the 3D core stays as it is.
 */
import type { ScreenFit } from "../media/clip.js";
import type { ScreenPicture } from "../media/screen.js";
import type { DepthOfFieldConfig, MotionBlurConfig, ResolvedShot, TouchConfig, UiCardConfig } from "../scene/schema.js";
import { rotateLikePhone } from "../scene/presets.js";
import { applyOpticalBlurRgba, blurredArea, type LayerArea } from "./blur.js";

type Matrix = [number, number, number, number, number, number, number, number, number];
type Point = [number, number];
interface Face {
  screen_id: number;
  visible: boolean;
  homography_px_to_uv: Matrix;
  u_range: [number, number];
}

/** A picture that effects draw on: RGB for videos, straight-alpha RGBA for stills. */
export interface Canvas {
  data: Uint8Array;
  width: number;
  height: number;
  channels: 3 | 4;
}

/** What an effect knows of the phone it belongs to. */
export interface ScreenPlane {
  metaJson: string;
  picture?: ScreenPicture | undefined;
  fit?: ScreenFit | undefined;
}

function inverse([a, b, c, d, e, f, g, h, i]: Matrix): Matrix | null {
  const A = e * i - f * h;
  const B = f * g - d * i;
  const C = d * h - e * g;
  const det = a * A + b * B + c * C;
  if (!Number.isFinite(det) || Math.abs(det) < 1e-18) return null;
  return [A, c * h - b * i, b * f - c * e, B, a * i - c * g, c * d - a * f, C, b * g - a * h, a * e - b * d].map((v) => v / det) as Matrix;
}

function project(m: Matrix, x: number, y: number): Point {
  const z = m[6] * x + m[7] * y + m[8];
  return [(m[0] * x + m[1] * y + m[2]) / z, (m[3] * x + m[4] * y + m[5]) / z];
}

/** The transform from the unit square to a quad given clockwise from the top left (Heckbert). */
export function squareToQuad([[x0, y0], [x1, y1], [x2, y2], [x3, y3]]: [Point, Point, Point, Point]): Matrix | null {
  const sx = x0 - x1 + x2 - x3;
  const sy = y0 - y1 + y2 - y3;
  const dx1 = x1 - x2;
  const dx2 = x3 - x2;
  const dy1 = y1 - y2;
  const dy2 = y3 - y2;
  const det = dx1 * dy2 - dx2 * dy1;
  if (Math.abs(det) < 1e-9) return null;
  const g = (sx * dy2 - dx2 * sy) / det;
  const h = (dx1 * sy - sx * dy1) / det;
  return [x1 - x0 + g * x1, x3 - x0 + h * x3, x0, y1 - y0 + g * y1, y3 - y0 + h * y3, y0, g, h, 1];
}

const clamp01 = (v: number): number => Math.max(0, Math.min(1, v));
const smooth = (v: number): number => {
  const t = clamp01(v);
  return t * t * (3 - 2 * t);
};
const mix = (a: number, b: number, t: number): number => a + (b - a) * t;

function paint(canvas: Canvas, x: number, y: number, r: number, g: number, b: number, alpha: number): void {
  const { data, channels } = canvas;
  const i = (y * canvas.width + x) * channels;
  if (channels === 3) {
    data[i] = Math.round(mix(data[i]!, r, alpha));
    data[i + 1] = Math.round(mix(data[i + 1]!, g, alpha));
    data[i + 2] = Math.round(mix(data[i + 2]!, b, alpha));
    return;
  }
  const under = (data[i + 3]! / 255) * (1 - alpha);
  const out = alpha + under;
  if (out <= 1e-5) return;
  data[i] = Math.round((r * alpha + data[i]! * under) / out);
  data[i + 1] = Math.round((g * alpha + data[i + 1]! * under) / out);
  data[i + 2] = Math.round((b * alpha + data[i + 2]! * under) / out);
  data[i + 3] = Math.round(out * 255);
}

/** From shares of the upright recording to shares of the picture on the display. */
function toDisplay(fit: ScreenFit, x: number, y: number): Point {
  const { source, visibleSource: v, screenRect: r, texture } = fit;
  return [(r.x + ((x * source.width - v.x) * r.width) / v.width) / texture.width, (r.y + ((y * source.height - v.y) * r.height) / v.height) / texture.height];
}

function visibleFace(metaJson: string, u: number): Face | undefined {
  const faces = (JSON.parse(metaJson) as { screens: Face[] }).screens.filter((face) => face.screen_id === 0 && face.visible);
  return faces.find((face) => u >= face.u_range[0] && u <= face.u_range[1]) ?? faces[0];
}

function fraction(t: number, from: number, length: number): number {
  return length <= 0 ? (t >= from ? 1 : 0) : clamp01((t - from) / length);
}

/** How far a card is out: 0 on the display, 1 at its place in the frame. */
export function cardProgress(card: UiCardConfig, timeSec: number): { out: number; opacity: number } | null {
  if (timeSec < card.startSec || timeSec >= card.endSec) return null;
  const enter = 1 - (1 - fraction(timeSec, card.startSec, card.easeSec)) ** 3;
  const left = card.easeSec <= 0 ? 1 : clamp01((card.endSec - timeSec) / card.easeSec);
  return card.exit === "fade" ? { out: enter, opacity: smooth(left) } : { out: Math.min(enter, smooth(left)), opacity: 1 };
}

/**
 * Lifts a piece of the recording off the display and flies it to its place in the frame. It starts exactly where
 * the display shows it, in the perspective of the phone, and shows the live recording all the way.
 */
export function drawUiCard(canvas: Canvas, card: UiCardConfig, plane: ScreenPlane, timeSec: number, label: string): void {
  const progress = cardProgress(card, timeSec);
  if (!progress || progress.opacity <= 0) return;
  const { picture, fit } = plane;
  if (!picture || !fit) throw new Error(`${label} needs a phone that plays a recording at ${timeSec.toFixed(2)}s of the shot.`);
  const { width, height } = canvas;
  const [x, y, w, h] = card.rect;
  const [left, top] = toDisplay(fit, x, y);
  const [right, bottom] = toDisplay(fit, x + w, y + h);
  if (left < -1e-3 || top < -1e-3 || right > 1.001 || bottom > 1.001) {
    throw new Error(`${label}: its rect is cut off by the display. Use fit "contain" or "safe", or a rect inside the part that shows.`);
  }

  const cardW = card.widthRatio * width;
  const cardH = (cardW * (h * fit.source.height)) / (w * fit.source.width);
  const bob = Math.sin((timeSec - card.startSec) * 1.9 + card.toX * 7) * card.bob * height;
  const angle = (card.rollDeg * Math.PI) / 180;
  const place = (px: number, py: number): Point => [
    card.toX * width + px * cardW * Math.cos(angle) - py * cardH * Math.sin(angle),
    card.toY * height + bob + px * cardW * Math.sin(angle) + py * cardH * Math.cos(angle),
  ];
  let quad: [Point, Point, Point, Point] = [place(-0.5, -0.5), place(0.5, -0.5), place(0.5, 0.5), place(-0.5, 0.5)];
  if (progress.out < 1) {
    const face = visibleFace(plane.metaJson, (left + right) / 2);
    const toFrame = face ? inverse(face.homography_px_to_uv) : null;
    if (!toFrame) throw new Error(`${label}: the display faces away at ${timeSec.toFixed(2)}s of the shot, so the card has nowhere to leave from.`);
    const home = [project(toFrame, left, top), project(toFrame, right, top), project(toFrame, right, bottom), project(toFrame, left, bottom)];
    quad = quad.map(([qx, qy], i) => [mix(home[i]![0], qx, progress.out), mix(home[i]![1], qy, progress.out)]) as typeof quad;
  }
  const back = squareToQuad(quad);
  const toCard = back ? inverse(back) : null;
  if (!toCard) return;

  const side = ([ax, ay]: Point, [bx, by]: Point): number => Math.hypot(ax - bx, ay - by);
  const wide = Math.max(1, (side(quad[0], quad[1]) + side(quad[3], quad[2])) / 2);
  const tall = Math.max(1, (side(quad[0], quad[3]) + side(quad[1], quad[2])) / 2);
  const radius = card.radius * Math.min(wide, tall);
  const soft = Math.max(1, height * 0.022 * progress.out);
  const drop = height * 0.012 * progress.out;
  const reach = Math.ceil(soft + drop) + 1;
  const xs = quad.map(([px]) => px);
  const ys = quad.map(([, py]) => py);
  const x0 = Math.max(0, Math.floor(Math.min(...xs)) - reach);
  const x1 = Math.min(width, Math.ceil(Math.max(...xs)) + reach);
  const y0 = Math.max(0, Math.floor(Math.min(...ys)) - reach);
  const y1 = Math.min(height, Math.ceil(Math.max(...ys)) + reach);
  /** Pixels from the rounded edge; negative inside. */
  const edge = (a: number, b: number): number => {
    const dx = Math.abs(a - 0.5) * wide - wide / 2 + radius;
    const dy = Math.abs(b - 0.5) * tall - tall / 2 + radius;
    return Math.hypot(Math.max(dx, 0), Math.max(dy, 0)) + Math.min(Math.max(dx, dy), 0) - radius;
  };
  const taps = Math.max(1, Math.min(4, Math.round(((right - left) * picture.width) / wide)));
  const rgb: [number, number, number] = [0, 0, 0];
  for (let py = y0; py < y1; py++) {
    for (let px = x0; px < x1; px++) {
      const [a, b] = project(toCard, px + 0.5, py + 0.5);
      const distance = edge(a, b);
      const cover = clamp01(0.5 - distance);
      if (cover < 1 && card.shadow > 0) {
        const [sa, sb] = project(toCard, px + 0.5, py + 0.5 - drop);
        const shade = card.shadow * progress.out * progress.opacity * (1 - smooth((edge(sa, sb) + soft) / (2 * soft)));
        if (shade > 0.002) paint(canvas, px, py, 0, 0, 0, shade);
      }
      if (cover <= 0) continue;
      rgb.fill(0);
      for (let ty = 0; ty < taps; ty++) {
        for (let tx = 0; tx < taps; tx++) {
          const [ta, tb] = taps === 1 ? [a, b] : project(toCard, px + (tx + 0.5) / taps, py + (ty + 0.5) / taps);
          addSample(rgb, picture, mix(left, right, clamp01(ta)), mix(top, bottom, clamp01(tb)));
        }
      }
      const n = taps * taps;
      paint(canvas, px, py, rgb[0] / n, rgb[1] / n, rgb[2] / n, cover * progress.opacity);
    }
  }
}

function addSample(sum: [number, number, number], { buffer, width, height }: ScreenPicture, u: number, v: number): void {
  const x = Math.max(0, Math.min(width - 1, u * width - 0.5));
  const y = Math.max(0, Math.min(height - 1, v * height - 0.5));
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const right = ix + 1 < width ? 3 : 0;
  const top = (iy * width + ix) * 3;
  const low = iy + 1 < height ? top + width * 3 : top;
  for (let k = 0; k < 3; k++) {
    sum[k as 0 | 1 | 2] += mix(mix(buffer[top + k]!, buffer[top + right + k]!, fx), mix(buffer[low + k]!, buffer[low + right + k]!, fx), fy);
  }
}

/** Seconds that the ring of a tap spreads. */
const RIPPLE_SEC = 0.5;

/** A fingertip that glides in, presses and leaves a ring. On a phone it lies on the glass and turns with it. */
export function drawTouch(canvas: Canvas, touch: TouchConfig, plane: ScreenPlane | undefined, timeSec: number, label: string): void {
  const start = touch.timeSec - touch.approachSec;
  const end = touch.timeSec + touch.holdSec;
  if (timeSec < start || timeSec > Math.max(end + 0.2, touch.timeSec + RIPPLE_SEC)) return;
  const glide = smooth(fraction(timeSec, start, touch.approachSec * 0.8));
  const fromX = touch.fromX ?? touch.x + 0.16;
  const fromY = touch.fromY ?? touch.y + 0.12;
  const spot = (x: number, y: number): Point => (plane?.fit ? toDisplay(plane.fit, x, y) : [x, y]);
  const pointer = spot(mix(fromX, touch.x, glide), mix(fromY, touch.y, glide));
  const target = spot(touch.x, touch.y);

  let toUv: Matrix = [1 / canvas.width, 0, 0, 0, 1 / canvas.height, 0, 0, 0, 1];
  let shape: Point = [canvas.width, canvas.height];
  if (plane) {
    const face = visibleFace(plane.metaJson, pointer[0]);
    // The finger is behind the phone.
    if (!face) return;
    toUv = face.homography_px_to_uv;
    if (!plane.picture) throw new Error(`${label} needs a phone that plays a recording at ${timeSec.toFixed(2)}s of the shot.`);
    shape = [plane.picture.width, plane.picture.height];
  }
  const toFrame = inverse(toUv);
  if (!toFrame) return;
  const unit = touch.size * Math.min(shape[0], shape[1]);
  const fade = smooth(fraction(timeSec, start, Math.min(0.2, touch.approachSec))) * (1 - smooth(fraction(timeSec, end, 0.2)));
  const press = smooth(1 - Math.abs(timeSec - touch.timeSec) / 0.14);
  const ring = fraction(timeSec, touch.timeSec, RIPPLE_SEC);
  const [r, g, b] = touch.colorRgb;

  const disc = (centre: Point, reach: number, alphaAt: (distance: number, pixel: number) => { light: number; dark: number }): void => {
    const corners = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([dx, dy]) => project(toFrame, centre[0] + (dx! * reach) / shape[0], centre[1] + (dy! * reach) / shape[1]));
    if (!corners.flat().every(Number.isFinite)) return;
    const xs = corners.map(([x]) => x);
    const ys = corners.map(([, y]) => y);
    const pixel = (2 * reach) / Math.max(1, Math.max(...xs) - Math.min(...xs));
    for (let y = Math.max(0, Math.floor(Math.min(...ys))); y < Math.min(canvas.height, Math.ceil(Math.max(...ys))); y++) {
      for (let x = Math.max(0, Math.floor(Math.min(...xs))); x < Math.min(canvas.width, Math.ceil(Math.max(...xs))); x++) {
        const [u, v] = project(toUv, x + 0.5, y + 0.5);
        const { light, dark } = alphaAt(Math.hypot((u - centre[0]) * shape[0], (v - centre[1]) * shape[1]), pixel);
        if (dark > 0.003) paint(canvas, x, y, 0, 0, 0, dark);
        if (light > 0.003) paint(canvas, x, y, r, g, b, light);
      }
    }
  };

  if (ring > 0 && ring < 1) {
    const size = unit * mix(1, 3.1, 1 - (1 - ring) ** 3);
    const thick = unit * 0.2;
    disc(target, size + thick + 1, (distance, pixel) => ({ light: 0.75 * (1 - ring) * clamp01((thick - Math.abs(distance - size)) / pixel + 0.5), dark: 0 }));
  }
  if (fade > 0) {
    const size = unit * (1 - 0.22 * press);
    disc(pointer, unit * 1.7, (distance, pixel) => ({
      light: fade * (0.82 + 0.13 * press) * clamp01((size - distance) / pixel + 0.5),
      dark: fade * 0.3 * (1 - smooth((distance - size * 0.7) / (unit * 0.9))),
    }));
  }
}

/** Blurred copies between sharp and softest. */
const DEPTH_STEPS = 3;

/**
 * Blurs a phone by how far each part of it is in front of or behind the point in focus. The distance comes from
 * the plane of the display, which a phone hardly leaves. Straight-alpha RGBA in and out.
 */
export function applyDepthOfField(
  rgba: Uint8Array,
  width: number,
  height: number,
  metaJson: string,
  options: DepthOfFieldConfig,
  area: LayerArea,
): { rgba: Uint8Array; area: LayerArea } {
  const strongest = (options.blurPx * Math.min(width, height)) / 1080;
  const plane = visibleFace(metaJson, options.focusX)?.homography_px_to_uv;
  const toFrame = plane ? inverse(plane) : null;
  if (!plane || !toFrame || strongest < 0.4 || area.w === 0) return { rgba, area };
  const nearness = (x: number, y: number): number => plane[6] * x + plane[7] * y + plane[8];
  const [fx, fy] = project(toFrame, options.focusX, options.focusY);
  const focus = nearness(fx, fy);
  if (!(focus > 0)) return { rgba, area };
  const steps = [rgba, ...Array.from({ length: DEPTH_STEPS }, (_, i) => applyOpticalBlurRgba(rgba, width, height, (strongest * (i + 1)) / DEPTH_STEPS, area))];
  const grown = blurredArea(area, strongest, width, height);
  const out = new Uint8Array(rgba.byteLength);
  for (let y = grown.y; y < grown.y + grown.h; y++) {
    for (let x = grown.x; x < grown.x + grown.w; x++) {
      const near = nearness(x + 0.5, y + 0.5);
      const off = near > 0 ? Math.abs(focus / near - 1) / options.range : 1;
      const level = smooth(off) * DEPTH_STEPS;
      const lower = Math.min(DEPTH_STEPS - 1, Math.floor(level));
      const t = level - lower;
      const i = (y * width + x) * 4;
      const a = steps[lower]!;
      const b = steps[lower + 1]!;
      const wa = a[i + 3]! * (1 - t);
      const wb = b[i + 3]! * t;
      const alpha = wa + wb;
      if (alpha <= 0) continue;
      out[i] = Math.round((a[i]! * wa + b[i]! * wb) / alpha);
      out[i + 1] = Math.round((a[i + 1]! * wa + b[i + 1]! * wb) / alpha);
      out[i + 2] = Math.round((a[i + 2]! * wa + b[i + 2]! * wb) / alpha);
      out[i + 3] = Math.round(alpha);
    }
  }
  return { rgba: out, area: grown };
}

/** The part of the frame that holds both. */
export function joinAreas(a: LayerArea, b: LayerArea): LayerArea {
  if (a.w === 0 || a.h === 0) return b;
  if (b.w === 0 || b.h === 0) return a;
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return { x, y, w: Math.max(a.x + a.w, b.x + b.w) - x, h: Math.max(a.y + a.h, b.y + b.h) - y };
}

/** Averages several poses of one phone, as an open shutter does. */
export function createExposure(width: number, height: number) {
  const sum = new Float32Array(width * height * 4);
  let count = 0;
  let area: LayerArea = { x: 0, y: 0, w: 0, h: 0 };
  return {
    add(rgba: Uint8Array, part: LayerArea): void {
      count += 1;
      area = joinAreas(area, part);
      for (let y = part.y; y < part.y + part.h; y++) {
        for (let i = (y * width + part.x) * 4, end = i + part.w * 4; i < end; i += 4) {
          const a = rgba[i + 3]!;
          if (a === 0) continue;
          sum[i] = sum[i]! + rgba[i]! * a;
          sum[i + 1] = sum[i + 1]! + rgba[i + 1]! * a;
          sum[i + 2] = sum[i + 2]! + rgba[i + 2]! * a;
          sum[i + 3] = sum[i + 3]! + a;
        }
      }
    },
    finish(): { rgba: Uint8Array; area: LayerArea } {
      const rgba = new Uint8Array(sum.length);
      for (let y = area.y; y < area.y + area.h; y++) {
        for (let i = (y * width + area.x) * 4, end = i + area.w * 4; i < end; i += 4) {
          const a = sum[i + 3]!;
          if (a <= 0) continue;
          rgba[i] = Math.round(sum[i]! / a);
          rgba[i + 1] = Math.round(sum[i + 1]! / a);
          rgba[i + 2] = Math.round(sum[i + 2]! / a);
          rgba[i + 3] = Math.round(a / count);
        }
      }
      return { rgba, area };
    },
  };
}

export interface CornerPose {
  devicePosition: [number, number, number];
  deviceRotationDeg: [number, number, number];
  deviceScale: number;
  cameraPosition: [number, number, number];
  cameraTarget: [number, number, number];
  cameraFovDeg: number;
}

type Vec = [number, number, number];
const cross = (a: Vec, b: Vec): Vec => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a: Vec, b: Vec): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const unit = (a: Vec): Vec => {
  const length = Math.hypot(...a) || 1;
  return [a[0] / length, a[1] / length, a[2] / length];
};

/** Where the corners of the phone are in the frame. */
export function phoneCorners(pose: CornerPose, size: { width: number; height: number }, frame: { width: number; height: number }): Array<Point | null> {
  const forward = unit([0, 1, 2].map((k) => pose.cameraTarget[k]! - pose.cameraPosition[k]!) as Vec);
  const right = unit(cross(forward, [0, 1, 0]));
  const up = cross(right, forward);
  const focal = frame.height / 2 / Math.tan((pose.cameraFovDeg * Math.PI) / 360);
  return [[-1, 1], [1, 1], [1, -1], [-1, -1]].map(([sx, sy]) => {
    const turned = rotateLikePhone([(sx! * size.width * pose.deviceScale) / 2, (sy! * size.height * pose.deviceScale) / 2, 0], pose.deviceRotationDeg);
    const at = turned.map((v, k) => v + pose.devicePosition[k]! - pose.cameraPosition[k]!) as Vec;
    const depth = dot(at, forward);
    return depth > 0.01 ? [frame.width / 2 + (dot(at, right) / depth) * focal, frame.height / 2 - (dot(at, up) / depth) * focal] : null;
  });
}

/** One picture for about this many pixels of movement; more cannot be told apart from fewer. */
const PIXELS_PER_SAMPLE = 4;

/** How many poses a frame needs so that its blur has no steps: 1 for a phone that hardly moves, else odd, with the frame's own pose in the middle. */
export function motionSamples(before: Array<Point | null>, after: Array<Point | null>, options: MotionBlurConfig): number {
  let moved = 0;
  for (const [i, from] of before.entries()) {
    const to = after[i];
    if (from && to) moved = Math.max(moved, Math.hypot(to[0] - from[0], to[1] - from[1]));
  }
  if (moved < 1.5) return 1;
  const wanted = Math.max(3, Math.min(options.maxSamples, Math.ceil(moved / PIXELS_PER_SAMPLE) + 1));
  return wanted % 2 === 1 ? wanted : wanted - 1;
}

/** Draws the cards and the taps of a shot over its phones. `planes` follow `shot.devices`; empty in a graphic shot. */
export function drawShotEffects(canvas: Canvas, shot: ResolvedShot, planes: ReadonlyArray<ScreenPlane | undefined>, timeSec: number): void {
  const planeOf = (deviceId: string | undefined): ScreenPlane | undefined => planes[deviceId === undefined ? 0 : shot.devices.findIndex((device) => device.id === deviceId)];
  for (const [index, card] of (shot.uiCards ?? []).entries()) {
    const plane = planeOf(card.deviceId);
    if (plane) drawUiCard(canvas, card, plane, timeSec, `uiCards[${index}] of shot "${shot.id}"`);
  }
  for (const [index, touch] of (shot.touches ?? []).entries()) {
    const plane = planeOf(touch.deviceId);
    if (plane || shot.devices.length === 0) drawTouch(canvas, touch, plane, timeSec, `touches[${index}] of shot "${shot.id}"`);
  }
}

export function shotHasEffects(shot: ResolvedShot): boolean {
  return Boolean(shot.uiCards || shot.touches);
}
