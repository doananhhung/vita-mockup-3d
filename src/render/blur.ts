import type { AmbientOrbConfig, BackgroundConfigV2, EasingId, ScalarKeyframe } from "../scene/schema.js";

function clampByte(value: number): number {
  return value < 0 ? 0 : value > 255 ? 255 : Math.round(value);
}

function applyScalarEasing(t: number, easing: EasingId): number {
  const u = Math.max(0, Math.min(1, t));
  switch (easing) {
    case "linear":
      return u;
    case "ease_out_cubic":
      return 1 - Math.pow(1 - u, 3);
    case "ease_out_quint":
      return 1 - Math.pow(1 - u, 5);
    case "ease_in_out_sine":
    case "smooth_spline":
      return -(Math.cos(Math.PI * u) - 1) * 0.5;
    case "ease_out_back": {
      const c1 = 1.70158;
      const c3 = c1 + 1;
      return 1 + c3 * Math.pow(u - 1, 3) + c1 * Math.pow(u - 1, 2);
    }
    default:
      return u < 0.5 ? 4 * u * u * u : 1 - Math.pow(-2 * u + 2, 3) * 0.5;
  }
}

/**
 * Evaluates a piecewise-eased scalar keyframe track at `localSec`.
 * Returns `defaultValue` when `keyframes` is empty.
 */
export function evaluateScalarKeyframes(
  keyframes: readonly ScalarKeyframe[],
  localSec: number,
  defaultValue: number,
): number {
  if (!Number.isFinite(localSec)) {
    throw new Error(`Invalid localSec (${String(localSec)}) for evaluateScalarKeyframes`);
  }
  if (!Number.isFinite(defaultValue)) {
    throw new Error(`Invalid defaultValue (${String(defaultValue)}) for evaluateScalarKeyframes`);
  }
  if (keyframes.length === 0) return defaultValue;
  const sorted = [...keyframes].sort((a, b) => a.timeSec - b.timeSec);
  const first = sorted[0]!;
  const last = sorted[sorted.length - 1]!;
  if (localSec <= first.timeSec) return first.value;
  if (localSec >= last.timeSec) return last.value;
  for (let i = 0; i < sorted.length - 1; i++) {
    const a = sorted[i]!;
    const b = sorted[i + 1]!;
    if (localSec >= a.timeSec && localSec <= b.timeSec) {
      const span = Math.max(1e-6, b.timeSec - a.timeSec);
      const t = applyScalarEasing((localSec - a.timeSec) / span, b.easing);
      return a.value + (b.value - a.value) * t;
    }
  }
  return last.value;
}

function boxBlurHorizontal(
  src: Uint8Array,
  dst: Uint8Array,
  width: number,
  height: number,
  channels: 3 | 4,
  radius: number,
): void {
  const win = radius * 2 + 1;
  const inv = 1 / win;
  for (let y = 0; y < height; y++) {
    const rowOff = y * width * channels;
    let sumR = 0;
    let sumG = 0;
    let sumB = 0;
    for (let dx = -radius; dx <= radius; dx++) {
      const cx = dx < 0 ? 0 : dx >= width ? width - 1 : dx;
      const idx = rowOff + cx * channels;
      sumR += src[idx]!;
      sumG += src[idx + 1]!;
      sumB += src[idx + 2]!;
    }
    for (let x = 0; x < width; x++) {
      const outIdx = rowOff + x * channels;
      dst[outIdx] = Math.round(sumR * inv);
      dst[outIdx + 1] = Math.round(sumG * inv);
      dst[outIdx + 2] = Math.round(sumB * inv);
      if (channels === 4) dst[outIdx + 3] = src[outIdx + 3]!;
      const leftX = x - radius < 0 ? 0 : x - radius;
      const rightX = x + radius + 1 >= width ? width - 1 : x + radius + 1;
      const lIdx = rowOff + leftX * channels;
      const rIdx = rowOff + rightX * channels;
      sumR += src[rIdx]! - src[lIdx]!;
      sumG += src[rIdx + 1]! - src[lIdx + 1]!;
      sumB += src[rIdx + 2]! - src[lIdx + 2]!;
    }
  }
}

function boxBlurVertical(
  src: Uint8Array,
  dst: Uint8Array,
  width: number,
  height: number,
  channels: 3 | 4,
  radius: number,
): void {
  const win = radius * 2 + 1;
  const inv = 1 / win;
  const stride = width * channels;
  for (let x = 0; x < width; x++) {
    const colOff = x * channels;
    let sumR = 0;
    let sumG = 0;
    let sumB = 0;
    for (let dy = -radius; dy <= radius; dy++) {
      const cy = dy < 0 ? 0 : dy >= height ? height - 1 : dy;
      const idx = cy * stride + colOff;
      sumR += src[idx]!;
      sumG += src[idx + 1]!;
      sumB += src[idx + 2]!;
    }
    for (let y = 0; y < height; y++) {
      const outIdx = y * stride + colOff;
      dst[outIdx] = Math.round(sumR * inv);
      dst[outIdx + 1] = Math.round(sumG * inv);
      dst[outIdx + 2] = Math.round(sumB * inv);
      if (channels === 4) dst[outIdx + 3] = src[outIdx + 3]!;
      const topY = y - radius < 0 ? 0 : y - radius;
      const botY = y + radius + 1 >= height ? height - 1 : y + radius + 1;
      const tIdx = topY * stride + colOff;
      const bIdx = botY * stride + colOff;
      sumR += src[bIdx]! - src[tIdx]!;
      sumG += src[bIdx + 1]! - src[tIdx + 1]!;
      sumB += src[bIdx + 2]! - src[tIdx + 2]!;
    }
  }
}

function runTwoPassSeparableBlur(
  src: Uint8Array,
  width: number,
  height: number,
  channels: 3 | 4,
  radiusPx: number,
): Uint8Array {
  if (!Number.isFinite(radiusPx) || radiusPx < 0) {
    throw new Error(`Invalid blur radiusPx (${String(radiusPx)}): must be a finite number >= 0`);
  }
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 0 || height < 0) {
    throw new Error(`Invalid blur dimensions (${String(width)}x${String(height)})`);
  }
  const expectedBytes = width * height * channels;
  if (src.byteLength !== expectedBytes) {
    throw new Error(`Blur buffer size mismatch: expected ${expectedBytes} bytes for ${width}x${height}x${channels}, got ${src.byteLength}`);
  }
  const r = Math.min(40, Math.round(radiusPx));
  if (r <= 0 || width <= 1 || height <= 1) return Uint8Array.from(src);
  const scratchBuf = new Uint8Array(src.byteLength);
  const blurredBuf = new Uint8Array(src.byteLength);
  // Two passes approximate Gaussian blur smoothly at O(1) ops/pixel.
  boxBlurHorizontal(src, scratchBuf, width, height, channels, r);
  boxBlurVertical(scratchBuf, blurredBuf, width, height, channels, r);
  boxBlurHorizontal(blurredBuf, scratchBuf, width, height, channels, Math.max(1, Math.round(r * 0.7)));
  boxBlurVertical(scratchBuf, blurredBuf, width, height, channels, Math.max(1, Math.round(r * 0.7)));
  return blurredBuf;
}

/**
 * Fast separable 2-pass box blur on an RGB24 frame (zero external dependencies).
 */
export function applyBoxBlurRgb24(
  src: Uint8Array,
  width: number,
  height: number,
  radiusPx: number,
): Uint8Array {
  return runTwoPassSeparableBlur(src, width, height, 3, radiusPx);
}

/**
 * Fast separable 2-pass box blur on an RGBA32 frame while preserving alpha.
 */
export function applyBoxBlurRgba(
  src: Uint8Array,
  width: number,
  height: number,
  radiusPx: number,
): Uint8Array {
  return runTwoPassSeparableBlur(src, width, height, 4, radiusPx);
}

// A sum over an odd number of pixels is never half way between two values, and a byte array cuts off
// the fraction, so adding 0.5 rounds like Math.round and is much faster.
function boxBlurHorizontalAll4(
  src: Uint8Array,
  dst: Uint8Array,
  width: number,
  height: number,
  radius: number,
): void {
  const inv = 1 / (radius * 2 + 1);
  for (let y = 0; y < height; y++) {
    const rowOff = y * width * 4;
    let sr = 0;
    let sg = 0;
    let sb = 0;
    let sa = 0;
    for (let dx = -radius; dx <= radius; dx++) {
      const idx = rowOff + Math.max(0, Math.min(width - 1, dx)) * 4;
      sr += src[idx]!;
      sg += src[idx + 1]!;
      sb += src[idx + 2]!;
      sa += src[idx + 3]!;
    }
    for (let x = 0; x < width; x++) {
      const outIdx = rowOff + x * 4;
      dst[outIdx] = sr * inv + 0.5;
      dst[outIdx + 1] = sg * inv + 0.5;
      dst[outIdx + 2] = sb * inv + 0.5;
      dst[outIdx + 3] = sa * inv + 0.5;
      const lIdx = rowOff + Math.max(0, x - radius) * 4;
      const rIdx = rowOff + Math.min(width - 1, x + radius + 1) * 4;
      sr += src[rIdx]! - src[lIdx]!;
      sg += src[rIdx + 1]! - src[lIdx + 1]!;
      sb += src[rIdx + 2]! - src[lIdx + 2]!;
      sa += src[rIdx + 3]! - src[lIdx + 3]!;
    }
  }
}

/** Keeps one running sum per column and goes row by row, which reads memory in order. */
function boxBlurVerticalAll4(
  src: Uint8Array,
  dst: Uint8Array,
  width: number,
  height: number,
  radius: number,
): void {
  const inv = 1 / (radius * 2 + 1);
  const stride = width * 4;
  const sums = new Int32Array(stride);
  for (let dy = -radius; dy <= radius; dy++) {
    const row = Math.max(0, Math.min(height - 1, dy)) * stride;
    for (let i = 0; i < stride; i++) sums[i] = sums[i]! + src[row + i]!;
  }
  for (let y = 0; y < height; y++) {
    const out = y * stride;
    const leaving = Math.max(0, y - radius) * stride;
    const entering = Math.min(height - 1, y + radius + 1) * stride;
    for (let i = 0; i < stride; i++) {
      const sum = sums[i]!;
      dst[out + i] = sum * inv + 0.5;
      sums[i] = sum + src[entering + i]! - src[leaving + i]!;
    }
  }
}

function premultiplyRgba(src: Uint8Array): Uint8Array {
  const out = new Uint8Array(src.byteLength);
  for (let i = 0; i < src.byteLength; i += 4) {
    const a = src[i + 3]! / 255;
    out[i] = Math.round(src[i]! * a);
    out[i + 1] = Math.round(src[i + 1]! * a);
    out[i + 2] = Math.round(src[i + 2]! * a);
    out[i + 3] = src[i + 3]!;
  }
  return out;
}

function unpremultiplyRgbaInPlace(buf: Uint8Array): void {
  for (let i = 0; i < buf.byteLength; i += 4) {
    const a = buf[i + 3]!;
    if (a === 0) {
      buf[i] = 0;
      buf[i + 1] = 0;
      buf[i + 2] = 0;
    } else if (a < 255) {
      const inv = 255 / a;
      buf[i] = clampByte(buf[i]! * inv);
      buf[i + 1] = clampByte(buf[i + 1]! * inv);
      buf[i + 2] = clampByte(buf[i + 2]! * inv);
    }
  }
}

/** The part of a layer that is not empty, in pixels. */
export interface LayerArea {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** `area` with `by` pixels more on each side, cut at the edges of the frame. */
export function growArea(area: LayerArea, by: number, width: number, height: number): LayerArea {
  const x = Math.max(0, area.x - by);
  const y = Math.max(0, area.y - by);
  return { x, y, w: Math.max(0, Math.min(width, area.x + area.w + by) - x), h: Math.max(0, Math.min(height, area.y + area.h + by) - y) };
}

/** The radii of the two passes of the optical blur. */
function blurRadii(radiusPx: number): [number, number] {
  const first = Math.min(40, Math.round(radiusPx));
  return first <= 0 ? [0, 0] : [first, Math.max(1, Math.round(first * 0.7))];
}

/** The area that `area` covers after `applyOpticalBlurRgba`. */
export function blurredArea(area: LayerArea, radiusPx: number, width: number, height: number): LayerArea {
  const [first, second] = blurRadii(radiusPx);
  return growArea(area, first + second, width, height);
}

/**
 * Premultiplied 4-channel separable optical bokeh blur on a straight-RGBA buffer.
 * Softens silhouettes without dark fringe halos; validates finite radius and exact buffer size.
 * Everything outside `area` must be empty; naming it saves time and does not change the result.
 */
export function applyOpticalBlurRgba(
  src: Uint8Array,
  width: number,
  height: number,
  radiusPx: number,
  area?: LayerArea,
): Uint8Array {
  if (!Number.isFinite(radiusPx) || radiusPx < 0) {
    throw new Error(`Invalid blur radiusPx (${String(radiusPx)}): must be a finite number >= 0`);
  }
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 0 || height < 0) {
    throw new Error(`Invalid blur dimensions (${String(width)}x${String(height)})`);
  }
  const expectedBytes = width * height * 4;
  if (src.byteLength !== expectedBytes) {
    throw new Error(`Blur buffer size mismatch: expected ${expectedBytes} bytes for ${width}x${height}x4, got ${src.byteLength}`);
  }
  const [first, second] = blurRadii(radiusPx);
  if (first <= 0 || width <= 1 || height <= 1) return Uint8Array.from(src);
  if (!area) return blurWholeRgba(src, width, height, first, second);
  const { x, y, w, h } = blurredArea(area, radiusPx, width, height);
  const out = new Uint8Array(src.byteLength);
  if (w === 0 || h === 0) return out;
  const part = new Uint8Array(w * h * 4);
  for (let row = 0; row < h; row++) {
    const start = ((y + row) * width + x) * 4;
    part.set(src.subarray(start, start + w * 4), row * w * 4);
  }
  const blurred = blurWholeRgba(part, w, h, first, second);
  for (let row = 0; row < h; row++) out.set(blurred.subarray(row * w * 4, (row + 1) * w * 4), ((y + row) * width + x) * 4);
  return out;
}

function blurWholeRgba(src: Uint8Array, width: number, height: number, first: number, second: number): Uint8Array {
  const blurred = premultiplyRgba(src);
  const scratch = new Uint8Array(src.byteLength);
  for (const radius of [first, second]) {
    boxBlurHorizontalAll4(blurred, scratch, width, height, radius);
    boxBlurVerticalAll4(scratch, blurred, width, height, radius);
  }
  unpremultiplyRgbaInPlace(blurred);
  return blurred;
}

// Soft gradients rounded straight to bytes show as rings after encoding, so they are computed unrounded
// and turned into bytes once, with a fixed 8x8 ordered dither. Whole numbers come through unchanged.
const DITHER = Float32Array.from(
  [
    0, 32, 8, 40, 2, 34, 10, 42, 48, 16, 56, 24, 50, 18, 58, 26, 12, 44, 4, 36, 14, 46, 6, 38, 60, 28, 52, 20, 62, 30, 54, 22,
    3, 35, 11, 43, 1, 33, 9, 41, 51, 19, 59, 27, 49, 17, 57, 25, 15, 47, 7, 39, 13, 45, 5, 37, 63, 31, 55, 23, 61, 29, 53, 21,
  ],
  (step) => (step + 0.5) / 64,
);

let unrounded = new Float32Array(0);

function ditherToRgb24(src: Float32Array, width: number): Uint8Array {
  const out = new Uint8Array(src.length);
  for (let y = 0, start = 0; start < src.length; y++, start += width * 3) {
    for (let x = 0, i = start; x < width; x++, i += 3) {
      // One threshold for all three channels, so the pattern is in brightness, which 4:2:0 keeps.
      const threshold = DITHER[((y & 7) << 3) | (x & 7)]!;
      out[i] = src[i]! + threshold;
      out[i + 1] = src[i + 1]! + threshold;
      out[i + 2] = src[i + 2]! + threshold;
    }
  }
  return out;
}

function writeSolidRgb24(out: Uint8Array, rgb: [number, number, number]): void {
  const [r, g, b] = rgb;
  for (let i = 0; i < out.byteLength; i += 3) {
    out[i] = r;
    out[i + 1] = g;
    out[i + 2] = b;
  }
}

function writeLinearGradientRgb24(
  out: Float32Array,
  width: number,
  height: number,
  topRgb: [number, number, number],
  bottomRgb: [number, number, number],
): void {
  const denom = Math.max(1, height - 1);
  for (let y = 0; y < height; y++) {
    const t = y / denom;
    const r = topRgb[0] + (bottomRgb[0] - topRgb[0]) * t;
    const g = topRgb[1] + (bottomRgb[1] - topRgb[1]) * t;
    const b = topRgb[2] + (bottomRgb[2] - topRgb[2]) * t;
    const rowOff = y * width * 3;
    for (let x = 0; x < width; x++) {
      const idx = rowOff + x * 3;
      out[idx] = r;
      out[idx + 1] = g;
      out[idx + 2] = b;
    }
  }
}

function writeRadialGradientRgb24(
  out: Float32Array,
  width: number,
  height: number,
  bg: Extract<BackgroundConfigV2, { type: "radial_gradient" }>,
): void {
  const invW = 1 / Math.max(1, width - 1);
  const invH = 1 / Math.max(1, height - 1);
  const invRad = 1 / Math.max(0.05, bg.radius);
  for (let y = 0; y < height; y++) {
    const ny = y * invH;
    const dy = ny - bg.centerY;
    const rowOff = y * width * 3;
    for (let x = 0; x < width; x++) {
      const dx = x * invW - bg.centerX;
      const dist = Math.min(1, Math.hypot(dx, dy) * invRad);
      const t = dist * dist * (3 - 2 * dist);
      const idx = rowOff + x * 3;
      out[idx] = bg.innerRgb[0] + (bg.outerRgb[0] - bg.innerRgb[0]) * t;
      out[idx + 1] = bg.innerRgb[1] + (bg.outerRgb[1] - bg.innerRgb[1]) * t;
      out[idx + 2] = bg.innerRgb[2] + (bg.outerRgb[2] - bg.innerRgb[2]) * t;
    }
  }
}

function writeMeshGradientRgb24(
  out: Float32Array,
  width: number,
  height: number,
  bg: Extract<BackgroundConfigV2, { type: "mesh_gradient" }>,
): void {
  const invW = 1 / Math.max(1, width - 1);
  const invH = 1 / Math.max(1, height - 1);
  for (let y = 0; y < height; y++) {
    const v = y * invH;
    const rowOff = y * width * 3;
    for (let x = 0; x < width; x++) {
      const u = x * invW;
      const idx = rowOff + x * 3;
      for (let c = 0; c < 3; c++) {
        const top = bg.topLeftRgb[c]! + (bg.topRightRgb[c]! - bg.topLeftRgb[c]!) * u;
        const bot = bg.bottomLeftRgb[c]! + (bg.bottomRightRgb[c]! - bg.bottomLeftRgb[c]!) * u;
        out[idx + c] = top + (bot - top) * v;
      }
    }
  }
}

function writeImageBgRgb24(
  out: Uint8Array,
  width: number,
  height: number,
  src: Uint8Array,
  dim: number,
  vignette: number,
): void {
  const keep = Math.max(0, 1 - dim);
  const invW = 1 / Math.max(1, width - 1);
  const invH = 1 / Math.max(1, height - 1);
  for (let y = 0; y < height; y++) {
    const dy = y * invH - 0.5;
    const rowOff = y * width * 3;
    for (let x = 0; x < width; x++) {
      const dx = x * invW - 0.5;
      const r2 = Math.min(1, (dx * dx + dy * dy) * 2);
      const gain = keep * (1 - vignette * r2);
      const idx = rowOff + x * 3;
      out[idx] = clampByte(src[idx]! * gain);
      out[idx + 1] = clampByte(src[idx + 1]! * gain);
      out[idx + 2] = clampByte(src[idx + 2]! * gain);
    }
  }
}

function assertValidGraphicDimensions(width: number, height: number): void {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 0 || height < 0) {
    throw new Error(`Invalid graphic background dimensions (${String(width)}x${String(height)}): must be non-negative integers`);
  }
}

/** Draws one background at different times. What does not move is computed once. */
export function createBackgroundPainter(
  bg: BackgroundConfigV2,
  width: number,
  height: number,
  orbs: readonly AmbientOrbConfig[],
  decodedImageRgb?: Uint8Array,
): (timeSec: number) => Uint8Array {
  assertValidGraphicDimensions(width, height);
  const length = width * height * 3;
  if (bg.type === "transparent") return () => new Uint8Array(length);
  const picture = bg.type === "image" || bg.type === "video";
  if (picture && decodedImageRgb?.byteLength !== length) {
    throw new Error(`Graphic shot ${bg.type} background "${bg.path}" requires decoded RGB24 buffer (${length} bytes)`);
  }
  const visible = orbs.filter((orb) => orb.opacity > 0);
  const gradient = bg.type !== "solid" && !picture;
  const flat = gradient ? null : new Uint8Array(length);
  if (bg.type === "solid") writeSolidRgb24(flat!, bg.rgb);
  if (picture) writeImageBgRgb24(flat!, width, height, decodedImageRgb!, bg.dim, bg.vignette);
  if (flat && visible.length === 0) return () => Uint8Array.from(flat);

  const base = flat ? Float32Array.from(flat) : new Float32Array(length);
  if (bg.type === "linear_gradient") writeLinearGradientRgb24(base, width, height, bg.topRgb, bg.bottomRgb);
  if (bg.type === "radial_gradient") writeRadialGradientRgb24(base, width, height, bg);
  if (bg.type === "mesh_gradient") writeMeshGradientRgb24(base, width, height, bg);
  if (visible.length === 0) return () => ditherToRgb24(base, width);
  return (timeSec) => {
    if (!Number.isFinite(timeSec)) throw new Error(`Invalid background time (${String(timeSec)})`);
    if (unrounded.length !== length) unrounded = new Float32Array(length);
    unrounded.set(base);
    for (const orb of visible) blendSingleOrbRgb24(unrounded, width, height, orb, timeSec);
    return ditherToRgb24(unrounded, width);
  };
}

/**
 * Renders a static v2 background directly to an RGB24 buffer for `graphic` shots
 * without invoking the 3D Rust/WASM Step 1 pipeline.
 */
export function renderGraphicBackgroundRgb24(
  bg: BackgroundConfigV2,
  width: number,
  height: number,
  decodedImageRgb?: Uint8Array,
): Uint8Array {
  return createBackgroundPainter(bg, width, height, [], decodedImageRgb)(0);
}

/**
 * Renders a static v2 background directly to an opaque RGBA32 buffer for preview & contact sheets.
 */
export function renderGraphicBackgroundRgba(
  bg: BackgroundConfigV2,
  width: number,
  height: number,
  decodedImageRgb?: Uint8Array,
): Uint8Array {
  assertValidGraphicDimensions(width, height);
  if (bg.type === "transparent") return new Uint8Array(width * height * 4);
  const rgb = renderGraphicBackgroundRgb24(bg, width, height, decodedImageRgb);
  const rgba = new Uint8Array(width * height * 4);
  for (let i = 0, j = 0; i < rgb.byteLength; i += 3, j += 4) {
    rgba[j] = rgb[i]!;
    rgba[j + 1] = rgb[i + 1]!;
    rgba[j + 2] = rgb[i + 2]!;
    rgba[j + 3] = 255;
  }
  return rgba;
}

function blendSingleOrbRgb24(
  dstRgb24: Float32Array,
  width: number,
  height: number,
  orb: AmbientOrbConfig,
  timeSec: number,
): void {
  const maxDim = Math.max(1, Math.max(width, height));
  const radPx = Math.max(1, orb.radius * maxDim);
  const invRad = 1 / radPx;
  const cx = (orb.centerX + (orb.driftX !== 0 ? Math.sin(timeSec * 0.9) * orb.driftX : 0)) * width;
  const cy = (orb.centerY + (orb.driftY !== 0 ? Math.sin(timeSec * 0.75) * orb.driftY : 0)) * height;
  const x0 = Math.max(0, Math.floor(cx - radPx));
  const x1 = Math.min(width - 1, Math.ceil(cx + radPx));
  const y0 = Math.max(0, Math.floor(cy - radPx));
  const y1 = Math.min(height - 1, Math.ceil(cy + radPx));
  const [or, og, ob] = orb.colorRgb;
  for (let y = y0; y <= y1; y++) {
    const dy = y - cy;
    const rowOff = y * width * 3;
    for (let x = x0; x <= x1; x++) {
      const dx = x - cx;
      const dist = Math.sqrt(dx * dx + dy * dy) * invRad; // much faster than Math.hypot
      if (dist >= 1) continue;
      const falloff = 1 - dist;
      const alpha = orb.opacity * falloff * falloff * (3 - 2 * falloff);
      const invA = 1 - alpha;
      const idx = rowOff + x * 3;
      dstRgb24[idx] = dstRgb24[idx]! * invA + or * alpha;
      dstRgb24[idx + 1] = dstRgb24[idx + 1]! * invA + og * alpha;
      dstRgb24[idx + 2] = dstRgb24[idx + 2]! * invA + ob * alpha;
    }
  }
}

/**
 * Composites soft radial pastel ambient orbs onto an RGB24 background buffer in-place.
 */
export function applyAmbientOrbsRgb24(
  dstRgb24: Uint8Array,
  width: number,
  height: number,
  orbs: readonly AmbientOrbConfig[],
  timeSec: number,
): void {
  assertValidGraphicDimensions(width, height);
  if (!Number.isFinite(timeSec)) {
    throw new Error(`Invalid timeSec (${String(timeSec)}) for applyAmbientOrbsRgb24`);
  }
  const expected = width * height * 3;
  if (dstRgb24.byteLength !== expected) {
    throw new Error(`Orb buffer size mismatch: expected ${expected} bytes, got ${dstRgb24.byteLength}`);
  }
  const blended = Float32Array.from(dstRgb24);
  for (const orb of orbs) {
    if (orb.opacity <= 0) continue;
    blendSingleOrbRgb24(blended, width, height, orb, timeSec);
  }
  for (let i = 0; i < expected; i++) dstRgb24[i] = Math.round(blended[i]!);
}

/**
 * Renders base background + optional ambient orbs to an RGB24 buffer at `timeSec`.
 */
export function renderBackgroundFrameRgb24(
  bg: BackgroundConfigV2,
  width: number,
  height: number,
  orbs: readonly AmbientOrbConfig[],
  timeSec: number,
  decodedImageRgb?: Uint8Array,
): Uint8Array {
  return createBackgroundPainter(bg, width, height, orbs, decodedImageRgb)(timeSec);
}

/**
 * Renders base background + optional ambient orbs to an RGBA32 buffer at `timeSec`.
 */
export function renderBackgroundFrameRgba(
  bg: BackgroundConfigV2,
  width: number,
  height: number,
  orbs: readonly AmbientOrbConfig[],
  timeSec: number,
  decodedImageRgb?: Uint8Array,
): Uint8Array {
  assertValidGraphicDimensions(width, height);
  if (bg.type === "transparent") return new Uint8Array(width * height * 4);
  const rgb = renderBackgroundFrameRgb24(bg, width, height, orbs, timeSec, decodedImageRgb);
  const rgba = new Uint8Array(width * height * 4);
  for (let i = 0, j = 0; i < rgb.byteLength; i += 3, j += 4) {
    rgba[j] = rgb[i]!;
    rgba[j + 1] = rgb[i + 1]!;
    rgba[j + 2] = rgb[i + 2]!;
    rgba[j + 3] = 255;
  }
  return rgba;
}

/**
 * Alpha-blends a straight-RGBA foreground layer scaled by `layerOpacity` over RGB24 in-place.
 * Only `area` of a frame `width` pixels wide is read when both are given; the rest must be empty.
 */
export function blendRgbaWithOpacityOverRgb24(
  dstRgb24: Uint8Array,
  srcRgba: Uint8Array,
  layerOpacity: number,
  width?: number,
  area?: LayerArea,
): void {
  if (!Number.isFinite(layerOpacity) || layerOpacity < 0 || layerOpacity > 1) {
    throw new Error(`Invalid layerOpacity (${String(layerOpacity)}): must be in [0, 1]`);
  }
  if (dstRgb24.byteLength % 3 !== 0 || srcRgba.byteLength % 4 !== 0 || dstRgb24.byteLength * 4 !== srcRgba.byteLength * 3) {
    throw new Error(`Blend buffer size mismatch: rgb=${dstRgb24.byteLength}, rgba=${srcRgba.byteLength}`);
  }
  if (layerOpacity <= 1e-4) return;
  const pixels = dstRgb24.byteLength / 3;
  const { x, y, w, h } = width && area ? area : { x: 0, y: 0, w: pixels, h: 1 };
  for (let row = 0; row < h; row++) {
    const first = (y + row) * (width ?? 0) + x;
    for (let i = first * 3, j = first * 4, end = (first + w) * 4; j < end; i += 3, j += 4) {
      const aByte = srcRgba[j + 3]!;
      if (aByte === 0) continue;
      const a = (aByte / 255) * layerOpacity;
      const inv = 1 - a;
      dstRgb24[i] = Math.round(dstRgb24[i]! * inv + srcRgba[j]! * a);
      dstRgb24[i + 1] = Math.round(dstRgb24[i + 1]! * inv + srcRgba[j + 1]! * a);
      dstRgb24[i + 2] = Math.round(dstRgb24[i + 2]! * inv + srcRgba[j + 2]! * a);
    }
  }
}

/**
 * Alpha-blends a straight-RGBA foreground layer scaled by `layerOpacity` over RGBA32 in-place.
 */
export function blendRgbaWithOpacityOverRgba(
  dstRgba: Uint8Array,
  srcRgba: Uint8Array,
  layerOpacity: number,
): void {
  if (!Number.isFinite(layerOpacity) || layerOpacity < 0 || layerOpacity > 1) {
    throw new Error(`Invalid layerOpacity (${String(layerOpacity)}): must be in [0, 1]`);
  }
  if (dstRgba.byteLength % 4 !== 0 || dstRgba.byteLength !== srcRgba.byteLength) {
    throw new Error(`Blend RGBA size mismatch or unaligned: dst=${dstRgba.byteLength}, src=${srcRgba.byteLength}`);
  }
  if (layerOpacity <= 1e-4) return;
  for (let i = 0; i < dstRgba.byteLength; i += 4) {
    const aByte = srcRgba[i + 3]!;
    if (aByte === 0) continue;
    const sa = (aByte / 255) * layerOpacity;
    const da = dstRgba[i + 3]! / 255;
    const outA = sa + da * (1 - sa);
    if (outA <= 1e-5) continue;
    const invOut = 1 / outA;
    dstRgba[i] = Math.round((srcRgba[i]! * sa + dstRgba[i]! * da * (1 - sa)) * invOut);
    dstRgba[i + 1] = Math.round((srcRgba[i + 1]! * sa + dstRgba[i + 1]! * da * (1 - sa)) * invOut);
    dstRgba[i + 2] = Math.round((srcRgba[i + 2]! * sa + dstRgba[i + 2]! * da * (1 - sa)) * invOut);
    dstRgba[i + 3] = clampByte(outA * 255);
  }
}
