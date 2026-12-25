import type { AmbientOrbConfig, BackgroundConfigV2, EasingId, ScalarKeyframe } from "./schema.js";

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
      dst[outIdx] = Math.round(sr * inv);
      dst[outIdx + 1] = Math.round(sg * inv);
      dst[outIdx + 2] = Math.round(sb * inv);
      dst[outIdx + 3] = Math.round(sa * inv);
      const lIdx = rowOff + Math.max(0, x - radius) * 4;
      const rIdx = rowOff + Math.min(width - 1, x + radius + 1) * 4;
      sr += src[rIdx]! - src[lIdx]!;
      sg += src[rIdx + 1]! - src[lIdx + 1]!;
      sb += src[rIdx + 2]! - src[lIdx + 2]!;
      sa += src[rIdx + 3]! - src[lIdx + 3]!;
    }
  }
}

function boxBlurVerticalAll4(
  src: Uint8Array,
  dst: Uint8Array,
  width: number,
  height: number,
  radius: number,
): void {
  const inv = 1 / (radius * 2 + 1);
  const stride = width * 4;
  for (let x = 0; x < width; x++) {
    const colOff = x * 4;
    let sr = 0;
    let sg = 0;
    let sb = 0;
    let sa = 0;
    for (let dy = -radius; dy <= radius; dy++) {
      const idx = Math.max(0, Math.min(height - 1, dy)) * stride + colOff;
      sr += src[idx]!;
      sg += src[idx + 1]!;
      sb += src[idx + 2]!;
      sa += src[idx + 3]!;
    }
    for (let y = 0; y < height; y++) {
      const outIdx = y * stride + colOff;
      dst[outIdx] = Math.round(sr * inv);
      dst[outIdx + 1] = Math.round(sg * inv);
      dst[outIdx + 2] = Math.round(sb * inv);
      dst[outIdx + 3] = Math.round(sa * inv);
      const tIdx = Math.max(0, y - radius) * stride + colOff;
      const bIdx = Math.min(height - 1, y + radius + 1) * stride + colOff;
      sr += src[bIdx]! - src[tIdx]!;
      sg += src[bIdx + 1]! - src[tIdx + 1]!;
      sb += src[bIdx + 2]! - src[tIdx + 2]!;
      sa += src[bIdx + 3]! - src[tIdx + 3]!;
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

export interface PixelBbox {
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * Premultiplied 4-channel separable optical bokeh blur on a straight-RGBA buffer.
 * Softens silhouettes without dark fringe halos; validates finite radius and exact buffer size.
 * When `bbox` is supplied, blurs only the padded dirty rectangle covering the device.
 */
export function applyOpticalBlurRgba(
  src: Uint8Array,
  width: number,
  height: number,
  radiusPx: number,
  bbox?: PixelBbox,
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
  const r = Math.min(40, Math.round(radiusPx));
  if (r <= 0 || width <= 1 || height <= 1) return Uint8Array.from(src);
  const r2 = Math.max(1, Math.round(r * 0.7));
  if (bbox) {
    if (bbox.w <= 0 || bbox.h <= 0) return new Uint8Array(src.byteLength);
    const pad = r + r2 + 2;
    const x0 = Math.max(0, Math.floor(bbox.x - pad));
    const y0 = Math.max(0, Math.floor(bbox.y - pad));
    const x1 = Math.min(width, Math.ceil(bbox.x + bbox.w + pad));
    const y1 = Math.min(height, Math.ceil(bbox.y + bbox.h + pad));
    const cw = x1 - x0;
    const ch = y1 - y0;
    if (cw <= 0 || ch <= 0) return new Uint8Array(src.byteLength);
    if (cw * ch < width * height * 0.85) {
      const crop = new Uint8Array(cw * ch * 4);
      const srcStride = width * 4;
      const cropStride = cw * 4;
      for (let y = 0; y < ch; y++) {
        const sOff = (y0 + y) * srcStride + x0 * 4;
        crop.set(src.subarray(sOff, sOff + cropStride), y * cropStride);
      }
      const premulCrop = premultiplyRgba(crop);
      const scratchCrop = new Uint8Array(crop.byteLength);
      const blurredCrop = new Uint8Array(crop.byteLength);
      boxBlurHorizontalAll4(premulCrop, scratchCrop, cw, ch, r);
      boxBlurVerticalAll4(scratchCrop, blurredCrop, cw, ch, r);
      boxBlurHorizontalAll4(blurredCrop, scratchCrop, cw, ch, r2);
      boxBlurVerticalAll4(scratchCrop, blurredCrop, cw, ch, r2);
      unpremultiplyRgbaInPlace(blurredCrop);
      const out = new Uint8Array(src.byteLength);
      for (let y = 0; y < ch; y++) {
        const dOff = (y0 + y) * srcStride + x0 * 4;
        out.set(blurredCrop.subarray(y * cropStride, (y + 1) * cropStride), dOff);
      }
      return out;
    }
  }
  const premul = premultiplyRgba(src);
  const scratch = new Uint8Array(src.byteLength);
  const blurred = new Uint8Array(src.byteLength);
  boxBlurHorizontalAll4(premul, scratch, width, height, r);
  boxBlurVerticalAll4(scratch, blurred, width, height, r);
  boxBlurHorizontalAll4(blurred, scratch, width, height, r2);
  boxBlurVerticalAll4(scratch, blurred, width, height, r2);
  unpremultiplyRgbaInPlace(blurred);
  return blurred;
}

function writeSolidRgb24(out: Uint8Array, rgb: [number, number, number]): void {
  const [r, g, b] = rgb;
  for (let i = 0; i < out.byteLength; i += 3) {
    out[i] = r;
    out[i + 1] = g;
    out[i + 2] = b;
  }
}

// 4x4 Bayer ordered dither matrix normalized to [-0.46875, +0.46875] to suppress
// 8-bit dark-gradient banding in H.264 yuv420p without altering solid fills.
const BAYER_4X4 = (() => {
  const raw = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];
  const out = new Float32Array(16);
  for (let i = 0; i < 16; i++) {
    out[i] = ((raw[i]! + 0.5) / 16 - 0.5) * 0.95;
  }
  return out;
})();

function writeLinearGradientRgb24(
  out: Uint8Array,
  width: number,
  height: number,
  topRgb: [number, number, number],
  bottomRgb: [number, number, number],
): void {
  const denom = Math.max(1, height - 1);
  for (let y = 0; y < height; y++) {
    const t = y / denom;
    const baseR = topRgb[0] + (bottomRgb[0] - topRgb[0]) * t;
    const baseG = topRgb[1] + (bottomRgb[1] - topRgb[1]) * t;
    const baseB = topRgb[2] + (bottomRgb[2] - topRgb[2]) * t;
    const bayerRow = (y & 3) << 2;
    const rowOff = y * width * 3;
    for (let x = 0; x < width; x++) {
      const dither = BAYER_4X4[bayerRow | (x & 3)]!;
      const idx = rowOff + x * 3;
      out[idx] = clampByte(baseR + dither);
      out[idx + 1] = clampByte(baseG + dither);
      out[idx + 2] = clampByte(baseB + dither);
    }
  }
}

function writeRadialGradientRgb24(
  out: Uint8Array,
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
    const bayerRow = (y & 3) << 2;
    const rowOff = y * width * 3;
    for (let x = 0; x < width; x++) {
      const dx = x * invW - bg.centerX;
      const dist = Math.min(1, Math.hypot(dx, dy) * invRad);
      const t = dist * dist * (3 - 2 * dist);
      const dither = BAYER_4X4[bayerRow | (x & 3)]!;
      const idx = rowOff + x * 3;
      out[idx] = clampByte(bg.innerRgb[0] + (bg.outerRgb[0] - bg.innerRgb[0]) * t + dither);
      out[idx + 1] = clampByte(bg.innerRgb[1] + (bg.outerRgb[1] - bg.innerRgb[1]) * t + dither);
      out[idx + 2] = clampByte(bg.innerRgb[2] + (bg.outerRgb[2] - bg.innerRgb[2]) * t + dither);
    }
  }
}

function writeMeshGradientRgb24(
  out: Uint8Array,
  width: number,
  height: number,
  bg: Extract<BackgroundConfigV2, { type: "mesh_gradient" }>,
): void {
  const invW = 1 / Math.max(1, width - 1);
  const invH = 1 / Math.max(1, height - 1);
  for (let y = 0; y < height; y++) {
    const v = y * invH;
    const bayerRow = (y & 3) << 2;
    const rowOff = y * width * 3;
    for (let x = 0; x < width; x++) {
      const u = x * invW;
      const dither = BAYER_4X4[bayerRow | (x & 3)]!;
      const idx = rowOff + x * 3;
      for (let c = 0; c < 3; c++) {
        const top = bg.topLeftRgb[c]! + (bg.topRightRgb[c]! - bg.topLeftRgb[c]!) * u;
        const bot = bg.bottomLeftRgb[c]! + (bg.bottomRightRgb[c]! - bg.bottomLeftRgb[c]!) * u;
        out[idx + c] = clampByte(top + (bot - top) * v + dither);
      }
    }
  }
}

function writeImageBgRgb24(
  out: Uint8Array,
  width: number,
  height: number,
  src: Buffer,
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

/**
 * Renders a static v2 background directly to an RGB24 buffer for `graphic` shots
 * without invoking the 3D Rust/WASM Step 1 pipeline.
 */
export function renderGraphicBackgroundRgb24(
  bg: BackgroundConfigV2,
  width: number,
  height: number,
  decodedImageRgb?: Buffer,
): Uint8Array {
  assertValidGraphicDimensions(width, height);
  const out = new Uint8Array(width * height * 3);
  switch (bg.type) {
    case "transparent":
      return out;
    case "solid":
      writeSolidRgb24(out, bg.rgb);
      return out;
    case "linear_gradient":
      writeLinearGradientRgb24(out, width, height, bg.topRgb, bg.bottomRgb);
      return out;
    case "radial_gradient":
      writeRadialGradientRgb24(out, width, height, bg);
      return out;
    case "mesh_gradient":
      writeMeshGradientRgb24(out, width, height, bg);
      return out;
    case "image":
      if (!decodedImageRgb || decodedImageRgb.byteLength !== out.byteLength) {
        throw new Error(`Graphic shot image background "${bg.path}" requires decoded RGB24 buffer (${out.byteLength} bytes)`);
      }
      writeImageBgRgb24(out, width, height, decodedImageRgb, bg.dim, bg.vignette);
      return out;
  }
}

/**
 * Renders a static v2 background directly to an opaque RGBA32 buffer for preview & contact sheets.
 */
export function renderGraphicBackgroundRgba(
  bg: BackgroundConfigV2,
  width: number,
  height: number,
  decodedImageRgb?: Buffer,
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

const ORB_LUT_SIZE = 1024;
const ORB_SMOOTHSTEP_LUT = (() => {
  const lut = new Float32Array(ORB_LUT_SIZE);
  for (let k = 0; k < ORB_LUT_SIZE; k++) {
    const f = 1 - Math.sqrt(k / ORB_LUT_SIZE);
    lut[k] = f * f * (3 - 2 * f);
  }
  return lut;
})();

function blendSingleOrbRgb24(
  dstRgb24: Uint8Array,
  width: number,
  height: number,
  orb: AmbientOrbConfig,
  timeSec: number,
): void {
  const maxDim = Math.max(1, Math.max(width, height));
  const radPx = Math.max(1, orb.radius * maxDim);
  const radPxSq = radPx * radPx;
  const invRadSqScale = ORB_LUT_SIZE / radPxSq;
  const cx = (orb.centerX + (orb.driftX !== 0 ? Math.sin(timeSec * 0.9) * orb.driftX : 0)) * width;
  const cy = (orb.centerY + (orb.driftY !== 0 ? Math.sin(timeSec * 0.75) * orb.driftY : 0)) * height;
  const y0 = Math.max(0, Math.floor(cy - radPx));
  const y1 = Math.min(height - 1, Math.ceil(cy + radPx));
  const [or, og, ob] = orb.colorRgb;
  const opacity = orb.opacity;
  const rowStride = width * 3;
  for (let y = y0; y <= y1; y++) {
    const dy = y - cy;
    const dy2 = dy * dy;
    if (dy2 >= radPxSq) continue;
    const maxDx = Math.sqrt(radPxSq - dy2);
    const rx0 = Math.max(0, Math.ceil(cx - maxDx));
    const rx1 = Math.min(width - 1, Math.floor(cx + maxDx));
    const rowOff = y * rowStride;
    for (let x = rx0; x <= rx1; x++) {
      const dx = x - cx;
      const d2 = dx * dx + dy2;
      const k = (d2 * invRadSqScale) | 0;
      if (k >= ORB_LUT_SIZE) continue;
      const alpha = opacity * ORB_SMOOTHSTEP_LUT[k]!;
      const invA = 1 - alpha;
      const idx = rowOff + x * 3;
      dstRgb24[idx] = (dstRgb24[idx]! * invA + or * alpha + 0.5) | 0;
      dstRgb24[idx + 1] = (dstRgb24[idx + 1]! * invA + og * alpha + 0.5) | 0;
      dstRgb24[idx + 2] = (dstRgb24[idx + 2]! * invA + ob * alpha + 0.5) | 0;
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
  for (const orb of orbs) {
    if (orb.opacity <= 0) continue;
    blendSingleOrbRgb24(dstRgb24, width, height, orb, timeSec);
  }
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
  decodedImageRgb?: Buffer,
): Uint8Array {
  const rgb = renderGraphicBackgroundRgb24(bg, width, height, decodedImageRgb);
  if (orbs.length > 0 && bg.type !== "transparent") {
    applyAmbientOrbsRgb24(rgb, width, height, orbs, timeSec);
  }
  return rgb;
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
  decodedImageRgb?: Buffer,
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
 * Clones a pre-rendered base RGB24 background and composites drifting ambient orbs at `timeSec`,
 * avoiding recomputing static gradients or image dim/vignette every frame.
 */
export function renderBackgroundFromBaseRgb24(
  baseRgb24: Uint8Array,
  width: number,
  height: number,
  orbs: readonly AmbientOrbConfig[],
  timeSec: number,
): Uint8Array {
  const rgb = Uint8Array.from(baseRgb24);
  if (orbs.length > 0) {
    applyAmbientOrbsRgb24(rgb, width, height, orbs, timeSec);
  }
  return rgb;
}

/**
 * Alpha-blends a straight-RGBA foreground layer scaled by `layerOpacity` over RGB24 in-place.
 * When `width` and `bbox` are supplied, blends only pixels inside the clamped bounding box.
 */
export function blendRgbaWithOpacityOverRgb24(
  dstRgb24: Uint8Array,
  srcRgba: Uint8Array,
  layerOpacity: number,
  width?: number,
  bbox?: PixelBbox,
): void {
  if (!Number.isFinite(layerOpacity) || layerOpacity < 0 || layerOpacity > 1) {
    throw new Error(`Invalid layerOpacity (${String(layerOpacity)}): must be in [0, 1]`);
  }
  if (dstRgb24.byteLength % 3 !== 0 || srcRgba.byteLength % 4 !== 0 || dstRgb24.byteLength * 4 !== srcRgba.byteLength * 3) {
    throw new Error(`Blend buffer size mismatch: rgb=${dstRgb24.byteLength}, rgba=${srcRgba.byteLength}`);
  }
  if (layerOpacity <= 1e-4) return;
  if (width !== undefined && width > 0 && bbox !== undefined) {
    if (bbox.w <= 0 || bbox.h <= 0) return;
    const height = Math.floor(dstRgb24.byteLength / (width * 3));
    const x0 = Math.max(0, Math.floor(bbox.x));
    const y0 = Math.max(0, Math.floor(bbox.y));
    const x1 = Math.min(width, Math.ceil(bbox.x + bbox.w));
    const y1 = Math.min(height, Math.ceil(bbox.y + bbox.h));
    if (x0 >= x1 || y0 >= y1) return;
    const scaleA = layerOpacity / 255;
    for (let y = y0; y < y1; y++) {
      let i = (y * width + x0) * 3;
      let j = (y * width + x0) * 4;
      for (let x = x0; x < x1; x++, i += 3, j += 4) {
        const aByte = srcRgba[j + 3]!;
        if (aByte === 0) continue;
        const a = aByte * scaleA;
        const inv = 1 - a;
        dstRgb24[i] = (dstRgb24[i]! * inv + srcRgba[j]! * a + 0.5) | 0;
        dstRgb24[i + 1] = (dstRgb24[i + 1]! * inv + srcRgba[j + 1]! * a + 0.5) | 0;
        dstRgb24[i + 2] = (dstRgb24[i + 2]! * inv + srcRgba[j + 2]! * a + 0.5) | 0;
      }
    }
    return;
  }
  const scaleA = layerOpacity / 255;
  for (let i = 0, j = 0; i < dstRgb24.byteLength; i += 3, j += 4) {
    const aByte = srcRgba[j + 3]!;
    if (aByte === 0) continue;
    const a = aByte * scaleA;
    const inv = 1 - a;
    dstRgb24[i] = (dstRgb24[i]! * inv + srcRgba[j]! * a + 0.5) | 0;
    dstRgb24[i + 1] = (dstRgb24[i + 1]! * inv + srcRgba[j + 1]! * a + 0.5) | 0;
    dstRgb24[i + 2] = (dstRgb24[i + 2]! * inv + srcRgba[j + 2]! * a + 0.5) | 0;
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
