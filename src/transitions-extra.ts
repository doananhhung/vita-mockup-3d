/**
 * Brand-agnostic extra commercial transition primitives operating directly on RGB24 frame buffers.
 *
 * Exports:
 * - `EXTRA_TRANSITION_TYPES`: 5 non-MoMo commercial visual transition styles
 * - `isExtraTransitionType`: strict runtime type guard
 * - `blendExtraTransitionRgb24`: deterministic RGB24 frame blender with exact boundary fidelity
 * - `renderExtraTransitionFrame`: object-parameter convenience wrapper matching `src/transitions.ts`
 */

export const EXTRA_TRANSITION_TYPES = [
  "diagonal_wipe",
  "split_curtain_h",
  "split_curtain_v",
  "light_sweep",
  "parallax_push",
] as const;

export type ExtraTransitionType = (typeof EXTRA_TRANSITION_TYPES)[number];
export type ExtraTransitionDirection = "left" | "right" | "up" | "down";
export type ExtraRgbTuple = readonly [number, number, number];

export interface ExtraTransitionConfig {
  type: ExtraTransitionType;
  /** Wipe or sweep angle in degrees (`diagonal_wipe` defaults to 24; `light_sweep` defaults to 18). */
  angleDeg?: number;
  /** Primary brand ribbon / seam / bloom tint RGB (brand-agnostic neutral defaults when omitted). */
  colorRgb?: ExtraRgbTuple;
  /** Secondary brand ribbon / core highlight accent RGB. */
  accentRgb?: ExtraRgbTuple;
  /** Leading-edge dual-tone ribbon width in px for `diagonal_wipe` (default ~4.8% of short edge). */
  bandWidthPx?: number;
  /** Optional seam width in px for `split_curtain_h` / `split_curtain_v`. */
  seamWidthPx?: number;
  /** Anti-aliasing edge feather width in px (default 1.6). */
  featherPx?: number;
  /** Travel direction for `parallax_push`, `diagonal_wipe`, or `light_sweep` (default `"left"`). */
  direction?: ExtraTransitionDirection;
  /** Peak additive bloom intensity for `light_sweep` in [0, 2] (default 0.85). */
  bloomIntensity?: number;
  /** Normalized soft-bloom band width ratio for `light_sweep` in [0.1, 0.9] (default 0.34). */
  sweepWidthRatio?: number;
  /** Receding dim factor for frame A in `parallax_push` in [0, 0.9] (default 0.36). */
  recedeDim?: number;
  /** Receding scale-down delta for frame A in `parallax_push` in [0, 0.3] (default 0.08). */
  recedeScaleDelta?: number;
}

const DEFAULT_PRIMARY_RIBBON_RGB: ExtraRgbTuple = [240, 244, 250];
const DEFAULT_ACCENT_RIBBON_RGB: ExtraRgbTuple = [196, 208, 224];
const DEFAULT_BLOOM_HALO_RGB: ExtraRgbTuple = [235, 245, 255];
const DEFAULT_WHITE_RGB: ExtraRgbTuple = [255, 255, 255];

export function isExtraTransitionType(value: unknown): value is ExtraTransitionType {
  return (
    typeof value === "string" &&
    (EXTRA_TRANSITION_TYPES as readonly string[]).includes(value)
  );
}

function clamp01(value: number): number {
  if (value <= 0) return 0;
  if (value >= 1) return 1;
  return value;
}

function clampRange(value: number, min: number, max: number): number {
  if (value <= min) return min;
  if (value >= max) return max;
  return value;
}

function clampByte(value: number): number {
  if (!Number.isFinite(value)) return 0;
  if (value <= 0) return 0;
  if (value >= 255) return 255;
  return Math.round(value);
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  if (edge0 === edge1) return x < edge0 ? 0 : 1;
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

function easeOutCubic(t: number): number {
  const u = clamp01(t);
  const inv = 1 - u;
  return 1 - inv * inv * inv;
}

function easeInOutCubic(t: number): number {
  const u = clamp01(t);
  return u < 0.5 ? 4 * u * u * u : 1 - Math.pow(-2 * u + 2, 3) / 2;
}

function lerpRgb(a: ExtraRgbTuple, b: ExtraRgbTuple, t: number): [number, number, number] {
  const u = clamp01(t);
  return [
    a[0] + (b[0] - a[0]) * u,
    a[1] + (b[1] - a[1]) * u,
    a[2] + (b[2] - a[2]) * u,
  ];
}

function assertOptionalFinite(
  value: number | undefined,
  field: string,
  min?: number,
  max?: number,
): void {
  if (value === undefined) return;
  if (!Number.isFinite(value)) {
    throw new Error(`Invalid extra transition ${field}: ${String(value)} (must be finite).`);
  }
  if (min !== undefined && value < min) {
    throw new Error(`Invalid extra transition ${field}: ${value} (must be >= ${min}).`);
  }
  if (max !== undefined && value > max) {
    throw new Error(`Invalid extra transition ${field}: ${value} (must be <= ${max}).`);
  }
}

function assertOptionalRgb(rgb: ExtraRgbTuple | undefined, field: string): void {
  if (rgb === undefined) return;
  if (
    rgb.length !== 3 ||
    !Number.isFinite(rgb[0]) ||
    !Number.isFinite(rgb[1]) ||
    !Number.isFinite(rgb[2])
  ) {
    throw new Error(`Invalid extra transition ${field}: expected finite [r, g, b] tuple.`);
  }
}

function validateDirection(direction: ExtraTransitionDirection | undefined): ExtraTransitionDirection {
  if (direction === undefined) return "left";
  if (
    direction !== "left" &&
    direction !== "right" &&
    direction !== "up" &&
    direction !== "down"
  ) {
    throw new Error(
      `Invalid extra transition direction "${String(direction)}". Valid directions: left, right, up, down.`,
    );
  }
  return direction;
}

function sampleRgb24Bilinear(
  buf: Uint8Array,
  width: number,
  height: number,
  fx: number,
  fy: number,
): [number, number, number] {
  const maxX = width - 1;
  const maxY = height - 1;
  const cx = fx <= 0 ? 0 : fx >= maxX ? maxX : fx;
  const cy = fy <= 0 ? 0 : fy >= maxY ? maxY : fy;

  const x0 = Math.floor(cx);
  const y0 = Math.floor(cy);
  const x1 = x0 < maxX ? x0 + 1 : maxX;
  const y1 = y0 < maxY ? y0 + 1 : maxY;
  const tx = cx - x0;
  const ty = cy - y0;
  const itx = 1 - tx;
  const ity = 1 - ty;

  const w00 = itx * ity;
  const w10 = tx * ity;
  const w01 = itx * ty;
  const w11 = tx * ty;

  const i00 = (y0 * width + x0) * 3;
  const i10 = (y0 * width + x1) * 3;
  const i01 = (y1 * width + x0) * 3;
  const i11 = (y1 * width + x1) * 3;

  return [
    buf[i00]! * w00 + buf[i10]! * w10 + buf[i01]! * w01 + buf[i11]! * w11,
    buf[i00 + 1]! * w00 + buf[i10 + 1]! * w10 + buf[i01 + 1]! * w01 + buf[i11 + 1]! * w11,
    buf[i00 + 2]! * w00 + buf[i10 + 2]! * w10 + buf[i01 + 2]! * w01 + buf[i11 + 2]! * w11,
  ];
}

function sampleRowLinear(
  buf: Uint8Array,
  width: number,
  y: number,
  fx: number,
): [number, number, number] {
  const maxX = width - 1;
  const cx = fx <= 0 ? 0 : fx >= maxX ? maxX : fx;
  const x0 = Math.floor(cx);
  const x1 = x0 < maxX ? x0 + 1 : maxX;
  const frac = cx - x0;
  const inv = 1 - frac;
  const rowBase = y * width;
  const i0 = (rowBase + x0) * 3;
  const i1 = (rowBase + x1) * 3;
  return [
    buf[i0]! * inv + buf[i1]! * frac,
    buf[i0 + 1]! * inv + buf[i1 + 1]! * frac,
    buf[i0 + 2]! * inv + buf[i1 + 2]! * frac,
  ];
}

function sampleColLinear(
  buf: Uint8Array,
  width: number,
  height: number,
  x: number,
  fy: number,
): [number, number, number] {
  const maxY = height - 1;
  const cy = fy <= 0 ? 0 : fy >= maxY ? maxY : fy;
  const y0 = Math.floor(cy);
  const y1 = y0 < maxY ? y0 + 1 : maxY;
  const frac = cy - y0;
  const inv = 1 - frac;
  const i0 = (y0 * width + x) * 3;
  const i1 = (y1 * width + x) * 3;
  return [
    buf[i0]! * inv + buf[i1]! * frac,
    buf[i0 + 1]! * inv + buf[i1 + 1]! * frac,
    buf[i0 + 2]! * inv + buf[i1 + 2]! * frac,
  ];
}

function computeCornerProjectionRange(
  width: number,
  height: number,
  nx: number,
  ny: number,
): { minProj: number; maxProj: number } {
  const p0 = 0;
  const p1 = nx * width;
  const p2 = ny * height;
  const p3 = nx * width + ny * height;
  return {
    minProj: Math.min(p0, p1, p2, p3),
    maxProj: Math.max(p0, p1, p2, p3),
  };
}

function renderDiagonalWipe(
  frameA: Uint8Array,
  frameB: Uint8Array,
  width: number,
  height: number,
  progress: number,
  config: ExtraTransitionConfig,
): Uint8Array {
  const angleDeg = config.angleDeg ?? 24;
  const direction = validateDirection(config.direction);
  const rad = (angleDeg * Math.PI) / 180;
  let nx = Math.cos(rad);
  let ny = Math.sin(rad);
  if (direction === "right") {
    nx = -nx;
    ny = -ny;
  } else if (direction === "up") {
    nx = Math.sin(rad);
    ny = -Math.cos(rad);
  } else if (direction === "down") {
    nx = -Math.sin(rad);
    ny = Math.cos(rad);
  }

  const shortEdge = Math.min(width, height);
  const bandWidthPx = config.bandWidthPx ?? Math.max(8, Math.round(shortEdge * 0.048));
  const aaPx = Math.max(0.5, config.featherPx ?? 1.6);
  const halfAa = aaPx * 0.5;
  const halfBand = bandWidthPx * 0.5;

  const primaryRgb: ExtraRgbTuple = config.colorRgb ?? DEFAULT_PRIMARY_RIBBON_RGB;
  const accentRgb: ExtraRgbTuple =
    config.accentRgb ??
    (config.colorRgb !== undefined
      ? lerpRgb(config.colorRgb, DEFAULT_WHITE_RGB, 0.45)
      : DEFAULT_ACCENT_RIBBON_RGB);

  const { minProj, maxProj } = computeCornerProjectionRange(width, height, nx, ny);
  const startEdge = minProj - halfBand - aaPx;
  const endEdge = maxProj + halfBand + aaPx;
  const eased = easeInOutCubic(progress);
  const edgePos = startEdge + (endEdge - startEdge) * eased;

  // Ribbon enters and exits smoothly at boundaries so endpoints never pop abruptly.
  const ribbonFade =
    bandWidthPx > 0
      ? smoothstep(0, 0.06, progress) * (1 - smoothstep(0.94, 1.0, progress))
      : 0;
  // Split dual-tone slash: trailing 62% primary colorRgb (B side), leading 38% accentRgb (A side).
  const splitOffset = halfBand * 0.24;

  const out = new Uint8Array(width * height * 3);

  for (let y = 0; y < height; y++) {
    const py = y + 0.5;
    const nyY = ny * py;
    const rowOff = y * width;
    for (let x = 0; x < width; x++) {
      const proj = nx * (x + 0.5) + nyY;
      const d = proj - edgePos; // d < 0 => behind slash (B), d > 0 => ahead of slash (A)

      const toWeight = clamp01((-d + halfAa) / aaPx);
      const fromWeight = 1 - toWeight;

      const p3 = (rowOff + x) * 3;
      let r = frameA[p3]! * fromWeight + frameB[p3]! * toWeight;
      let g = frameA[p3 + 1]! * fromWeight + frameB[p3 + 1]! * toWeight;
      let b = frameA[p3 + 2]! * fromWeight + frameB[p3 + 2]! * toWeight;

      if (ribbonFade > 1e-4) {
        const ribbonDist = Math.abs(d) - halfBand;
        if (ribbonDist < halfAa) {
          const ribbonCov = clamp01((halfAa - ribbonDist) / aaPx) * ribbonFade;
          if (ribbonCov > 0) {
            const accentMix = clamp01((d - splitOffset + halfAa) / aaPx);
            const invAccent = 1 - accentMix;
            const rr = primaryRgb[0] * invAccent + accentRgb[0] * accentMix;
            const rg = primaryRgb[1] * invAccent + accentRgb[1] * accentMix;
            const rb = primaryRgb[2] * invAccent + accentRgb[2] * accentMix;
            const invCov = 1 - ribbonCov;
            r = r * invCov + rr * ribbonCov;
            g = g * invCov + rg * ribbonCov;
            b = b * invCov + rb * ribbonCov;
          }
        }
      }

      out[p3] = clampByte(r);
      out[p3 + 1] = clampByte(g);
      out[p3 + 2] = clampByte(b);
    }
  }

  return out;
}

function renderSplitCurtain(
  frameA: Uint8Array,
  frameB: Uint8Array,
  width: number,
  height: number,
  progress: number,
  config: ExtraTransitionConfig,
  axis: "h" | "v",
): Uint8Array {
  const shortEdge = Math.min(width, height);
  const aaPx = Math.max(0.5, config.featherPx ?? 1.6);
  const halfAa = aaPx * 0.5;
  const eased = easeInOutCubic(progress);

  const hasExplicitSeam =
    config.seamWidthPx !== undefined
      ? config.seamWidthPx > 0
      : config.colorRgb !== undefined || config.accentRgb !== undefined;
  const seamWidthPx = hasExplicitSeam
    ? (config.seamWidthPx ?? Math.max(2, shortEdge * 0.008))
    : 0;
  const seamHalf = seamWidthPx * 0.5;
  const seamColor: ExtraRgbTuple =
    config.accentRgb ?? config.colorRgb ?? DEFAULT_WHITE_RGB;
  const seamFade =
    seamWidthPx > 0
      ? smoothstep(0, 0.06, progress) * (1 - smoothstep(0.94, 1.0, progress)) * 0.92
      : 0;

  const out = new Uint8Array(width * height * 3);

  if (axis === "h") {
    const halfW = width * 0.5;
    const openHalf = eased * halfW;
    const shadowBand = Math.min(10, openHalf * 0.25);
    const shadowStrength =
      shadowBand > 0.5 ? 0.18 * (1 - smoothstep(0.86, 1.0, progress)) : 0;

    for (let y = 0; y < height; y++) {
      const rowOff = y * width;
      for (let x = 0; x < width; x++) {
        const px = x + 0.5;
        const offsetFromCenter = px - halfW;
        const absFromCenter = Math.abs(offsetFromCenter);
        const distIntoCurtain = absFromCenter - openHalf;
        const curtainCov = clamp01((distIntoCurtain + halfAa) / aaPx);

        const p3 = (rowOff + x) * 3;
        let br = frameB[p3]!;
        let bg = frameB[p3 + 1]!;
        let bb = frameB[p3 + 2]!;

        if (shadowStrength > 1e-4 && distIntoCurtain < 0 && -distIntoCurtain < shadowBand) {
          const tShadow = 1 - -distIntoCurtain / shadowBand;
          const dim = 1 - shadowStrength * tShadow * tShadow;
          br *= dim;
          bg *= dim;
          bb *= dim;
        }

        let r = br;
        let g = bg;
        let b = bb;

        if (curtainCov > 0) {
          // Left half slides left (sample further right toward original center);
          // right half slides right (sample further left toward original center).
          const srcX = offsetFromCenter < 0 ? x + openHalf : x - openHalf;
          const [ar, ag, ab] = sampleRowLinear(frameA, width, y, srcX);
          if (curtainCov >= 1) {
            r = ar;
            g = ag;
            b = ab;
          } else {
            const inv = 1 - curtainCov;
            r = br * inv + ar * curtainCov;
            g = bg * inv + ag * curtainCov;
            b = bb * inv + ab * curtainCov;
          }
        }

        if (seamFade > 1e-4) {
          const seamDist = Math.abs(distIntoCurtain) - seamHalf;
          if (seamDist < halfAa) {
            const seamCov = clamp01((halfAa - seamDist) / aaPx) * seamFade;
            const invS = 1 - seamCov;
            r = r * invS + seamColor[0] * seamCov;
            g = g * invS + seamColor[1] * seamCov;
            b = b * invS + seamColor[2] * seamCov;
          }
        }

        out[p3] = clampByte(r);
        out[p3 + 1] = clampByte(g);
        out[p3 + 2] = clampByte(b);
      }
    }
    return out;
  }

  // axis === "v"
  const halfH = height * 0.5;
  const openHalf = eased * halfH;
  const shadowBand = Math.min(10, openHalf * 0.25);
  const shadowStrength =
    shadowBand > 0.5 ? 0.18 * (1 - smoothstep(0.86, 1.0, progress)) : 0;

  for (let y = 0; y < height; y++) {
    const py = y + 0.5;
    const offsetFromCenter = py - halfH;
    const absFromCenter = Math.abs(offsetFromCenter);
    const distIntoCurtain = absFromCenter - openHalf;
    const curtainCov = clamp01((distIntoCurtain + halfAa) / aaPx);
    const srcY = offsetFromCenter < 0 ? y + openHalf : y - openHalf;

    let rowDim = 1;
    if (shadowStrength > 1e-4 && distIntoCurtain < 0 && -distIntoCurtain < shadowBand) {
      const tShadow = 1 - -distIntoCurtain / shadowBand;
      rowDim = 1 - shadowStrength * tShadow * tShadow;
    }

    let rowSeamCov = 0;
    if (seamFade > 1e-4) {
      const seamDist = Math.abs(distIntoCurtain) - seamHalf;
      if (seamDist < halfAa) {
        rowSeamCov = clamp01((halfAa - seamDist) / aaPx) * seamFade;
      }
    }

    const rowOff = y * width;
    for (let x = 0; x < width; x++) {
      const p3 = (rowOff + x) * 3;
      const br = frameB[p3]! * rowDim;
      const bg = frameB[p3 + 1]! * rowDim;
      const bb = frameB[p3 + 2]! * rowDim;

      let r = br;
      let g = bg;
      let b = bb;

      if (curtainCov > 0) {
        const [ar, ag, ab] = sampleColLinear(frameA, width, height, x, srcY);
        if (curtainCov >= 1) {
          r = ar;
          g = ag;
          b = ab;
        } else {
          const inv = 1 - curtainCov;
          r = br * inv + ar * curtainCov;
          g = bg * inv + ag * curtainCov;
          b = bb * inv + ab * curtainCov;
        }
      }

      if (rowSeamCov > 0) {
        const invS = 1 - rowSeamCov;
        r = r * invS + seamColor[0] * rowSeamCov;
        g = g * invS + seamColor[1] * rowSeamCov;
        b = b * invS + seamColor[2] * rowSeamCov;
      }

      out[p3] = clampByte(r);
      out[p3 + 1] = clampByte(g);
      out[p3 + 2] = clampByte(b);
    }
  }

  return out;
}

function renderLightSweep(
  frameA: Uint8Array,
  frameB: Uint8Array,
  width: number,
  height: number,
  progress: number,
  config: ExtraTransitionConfig,
): Uint8Array {
  const direction = validateDirection(config.direction);
  let nx: number;
  let ny: number;
  if (config.angleDeg !== undefined) {
    const rad = (config.angleDeg * Math.PI) / 180;
    nx = Math.cos(rad);
    ny = Math.sin(rad);
  } else {
    const defaultRad = (18 * Math.PI) / 180;
    switch (direction) {
      case "right":
        nx = -Math.cos(defaultRad);
        ny = Math.sin(defaultRad);
        break;
      case "up":
        nx = Math.sin(defaultRad);
        ny = -Math.cos(defaultRad);
        break;
      case "down":
        nx = -Math.sin(defaultRad);
        ny = Math.cos(defaultRad);
        break;
      case "left":
      default:
        nx = Math.cos(defaultRad);
        ny = Math.sin(defaultRad);
        break;
    }
  }

  const { minProj, maxProj } = computeCornerProjectionRange(width, height, nx, ny);
  const invSpan = 1 / Math.max(1e-6, maxProj - minProj);

  const sweepWidth = clampRange(config.sweepWidthRatio ?? 0.34, 0.1, 0.9);
  const halfWipe = sweepWidth * 0.55;
  const bloomIntensity = clampRange(config.bloomIntensity ?? 0.85, 0, 2);

  // Beam sweeps cleanly from before frame start to past frame end, centered at u = 0.5 at progress = 0.5.
  const margin = halfWipe + 0.18;
  const eased = easeInOutCubic(progress);
  const beamCenter = -margin + (1 + 2 * margin) * eased;

  // Smooth additive highlight envelope peaking around midpoint (0.45..0.55).
  const timeBell = Math.pow(Math.sin(Math.PI * progress), 1.35);
  const haloRgb: ExtraRgbTuple = config.colorRgb ?? DEFAULT_BLOOM_HALO_RGB;
  const coreRgb: ExtraRgbTuple = config.accentRgb ?? DEFAULT_WHITE_RGB;
  const invBloomSigma = 1 / Math.max(0.08, halfWipe);

  const out = new Uint8Array(width * height * 3);

  for (let y = 0; y < height; y++) {
    const nyY = ny * (y + 0.5);
    const rowOff = y * width;
    for (let x = 0; x < width; x++) {
      const u = (nx * (x + 0.5) + nyY - minProj) * invSpan;
      const toWeight = 1 - smoothstep(beamCenter - halfWipe, beamCenter + halfWipe, u);
      const fromWeight = 1 - toWeight;

      const p3 = (rowOff + x) * 3;
      let r = frameA[p3]! * fromWeight + frameB[p3]! * toWeight;
      let g = frameA[p3 + 1]! * fromWeight + frameB[p3 + 1]! * toWeight;
      let b = frameA[p3 + 2]! * fromWeight + frameB[p3 + 2]! * toWeight;

      if (bloomIntensity > 0 && timeBell > 1e-4) {
        const dist = (u - beamCenter) * invBloomSigma;
        const dist2 = dist * dist;
        if (dist2 < 12) {
          const halo = Math.exp(-dist2 * 1.05);
          const core = Math.exp(-dist2 * 6.0);
          const haloAdd = bloomIntensity * timeBell * halo * 0.62;
          const coreAdd = bloomIntensity * timeBell * core * 0.58;
          r += haloRgb[0] * haloAdd + coreRgb[0] * coreAdd;
          g += haloRgb[1] * haloAdd + coreRgb[1] * coreAdd;
          b += haloRgb[2] * haloAdd + coreRgb[2] * coreAdd;
        }
      }

      out[p3] = clampByte(r);
      out[p3 + 1] = clampByte(g);
      out[p3 + 2] = clampByte(b);
    }
  }

  return out;
}

function renderParallaxPush(
  frameA: Uint8Array,
  frameB: Uint8Array,
  width: number,
  height: number,
  progress: number,
  config: ExtraTransitionConfig,
): Uint8Array {
  const direction = validateDirection(config.direction);
  const isHorizontal = direction === "left" || direction === "right";
  const span = isHorizontal ? width : height;
  const aaPx = Math.max(0.5, config.featherPx ?? 1.5);
  const halfAa = aaPx * 0.5;

  // Frame B enters decisively faster than A recedes, creating depth parallax.
  const bEased = 0.35 * easeOutCubic(progress) + 0.65 * easeInOutCubic(progress);
  const aEased = easeInOutCubic(progress);

  const recedeDim = clampRange(config.recedeDim ?? 0.36, 0, 0.9);
  const recedeScaleDelta = clampRange(config.recedeScaleDelta ?? 0.08, 0, 0.3);
  const scaleA = 1 - recedeScaleDelta * aEased;
  const invScaleA = 1 / scaleA;
  const dimFactorA = 1 - recedeDim * aEased;

  const cx = (width - 1) * 0.5;
  const cy = (height - 1) * 0.5;
  const driftSpan = span * 0.18 * aEased;
  const driftX =
    direction === "left" ? driftSpan : direction === "right" ? -driftSpan : 0;
  const driftY =
    direction === "up" ? driftSpan : direction === "down" ? -driftSpan : 0;

  // Subtle leading-edge directional motion smear on incoming B.
  const smearEnv = Math.sin(Math.PI * progress);
  const maxSmearPx = Math.max(2, span * 0.032) * smearEnv;
  const edgeSmearBandPx = Math.max(8, span * 0.14);
  const tapCount = maxSmearPx >= 0.6 ? 7 : 1;
  const tapNormOffsets: number[] = [];
  const tapWeights: number[] = [];
  let weightSum = 0;
  for (let k = 0; k < tapCount; k++) {
    const u = tapCount === 1 ? 0 : k / (tapCount - 1); // [0, 1] trailing into B
    const w = Math.exp(-u * u * 2.2);
    tapNormOffsets.push(u);
    tapWeights.push(w);
    weightSum += w;
  }
  const invWeightSum = 1 / weightSum;

  // Subtle edge drop shadow cast by incoming B onto receding A.
  const shadowWidth = Math.min(18, Math.max(4, span * 0.035));
  const shadowStrength = 0.22 * smearEnv;

  const boundary =
    direction === "left" || direction === "up" ? span * (1 - bEased) : span * bEased;
  const out = new Uint8Array(width * height * 3);

  for (let y = 0; y < height; y++) {
    const rowOff = y * width;
    const srcAy = cy + (y - cy + driftY) * invScaleA;
    for (let x = 0; x < width; x++) {
      const coord = isHorizontal ? x + 0.5 : y + 0.5;
      const distIntoB =
        direction === "left" || direction === "up" ? coord - boundary : boundary - coord;
      const bCov = clamp01((distIntoB + halfAa) / aaPx);

      let ar = 0;
      let ag = 0;
      let ab = 0;
      if (bCov < 1) {
        const srcAx = cx + (x - cx + driftX) * invScaleA;
        const [sr, sg, sb] = sampleRgb24Bilinear(frameA, width, height, srcAx, srcAy);
        let dim = dimFactorA;
        if (shadowStrength > 1e-4 && distIntoB < 0 && -distIntoB < shadowWidth) {
          const ts = 1 - -distIntoB / shadowWidth;
          dim *= 1 - shadowStrength * ts * ts;
        }
        ar = sr * dim;
        ag = sg * dim;
        ab = sb * dim;
      }

      let br = 0;
      let bg = 0;
      let bb = 0;
      if (bCov > 0) {
        const edgeDist = Math.max(0, distIntoB);
        const edgeProximity = edgeDist < edgeSmearBandPx ? 1 - edgeDist / edgeSmearBandPx : 0;
        const localSmear = maxSmearPx * edgeProximity * edgeProximity;

        if (isHorizontal) {
          const baseBx =
            direction === "left" ? x - boundary : x + (width - boundary);
          if (localSmear >= 0.45 && tapCount > 1) {
            const smearSign = direction === "left" ? 1 : -1;
            let srSum = 0;
            let sgSum = 0;
            let sbSum = 0;
            for (let k = 0; k < tapCount; k++) {
              const sampleX = baseBx + smearSign * tapNormOffsets[k]! * localSmear;
              const [tr, tg, tb] = sampleRowLinear(frameB, width, y, sampleX);
              const w = tapWeights[k]!;
              srSum += tr * w;
              sgSum += tg * w;
              sbSum += tb * w;
            }
            br = srSum * invWeightSum;
            bg = sgSum * invWeightSum;
            bb = sbSum * invWeightSum;
          } else {
            const [tr, tg, tb] = sampleRowLinear(frameB, width, y, baseBx);
            br = tr;
            bg = tg;
            bb = tb;
          }
        } else {
          const baseBy =
            direction === "up" ? y - boundary : y + (height - boundary);
          if (localSmear >= 0.45 && tapCount > 1) {
            const smearSign = direction === "up" ? 1 : -1;
            let srSum = 0;
            let sgSum = 0;
            let sbSum = 0;
            for (let k = 0; k < tapCount; k++) {
              const sampleY = baseBy + smearSign * tapNormOffsets[k]! * localSmear;
              const [tr, tg, tb] = sampleColLinear(frameB, width, height, x, sampleY);
              const w = tapWeights[k]!;
              srSum += tr * w;
              sgSum += tg * w;
              sbSum += tb * w;
            }
            br = srSum * invWeightSum;
            bg = sgSum * invWeightSum;
            bb = sbSum * invWeightSum;
          } else {
            const [tr, tg, tb] = sampleColLinear(frameB, width, height, x, baseBy);
            br = tr;
            bg = tg;
            bb = tb;
          }
        }
      }

      const p3 = (rowOff + x) * 3;
      if (bCov <= 0) {
        out[p3] = clampByte(ar);
        out[p3 + 1] = clampByte(ag);
        out[p3 + 2] = clampByte(ab);
      } else if (bCov >= 1) {
        out[p3] = clampByte(br);
        out[p3 + 1] = clampByte(bg);
        out[p3 + 2] = clampByte(bb);
      } else {
        const inv = 1 - bCov;
        out[p3] = clampByte(ar * inv + br * bCov);
        out[p3 + 1] = clampByte(ag * inv + bg * bCov);
        out[p3 + 2] = clampByte(ab * inv + bb * bCov);
      }
    }
  }

  return out;
}

/**
 * Blends two RGB24 frames using one of the 5 extra commercial transitions.
 * Exact boundary continuity is guaranteed: `progress <= 0` returns an exact copy
 * of `frameA`, and `progress >= 1` returns an exact copy of `frameB`.
 */
export function blendExtraTransitionRgb24(
  frameA: Uint8Array,
  frameB: Uint8Array,
  width: number,
  height: number,
  progress: number,
  config: ExtraTransitionConfig,
): Uint8Array {
  if (!Number.isInteger(width) || width <= 0 || !Number.isInteger(height) || height <= 0) {
    throw new Error(
      `Invalid transition dimensions: width=${String(width)}, height=${String(height)} (must be positive integers).`,
    );
  }
  if (!Number.isFinite(progress)) {
    throw new Error(`Invalid transition progress: ${String(progress)} (must be finite).`);
  }
  if (!isExtraTransitionType(config.type)) {
    throw new Error(
      `Invalid extra transition type "${String(config.type)}". Valid types: ${EXTRA_TRANSITION_TYPES.join(", ")}`,
    );
  }

  const expectedBytes = width * height * 3;
  if (frameA.byteLength !== expectedBytes) {
    throw new Error(
      `frameA length mismatch: expected ${expectedBytes} bytes (${width}x${height}x3), got ${frameA.byteLength}.`,
    );
  }
  if (frameB.byteLength !== expectedBytes) {
    throw new Error(
      `frameB length mismatch: expected ${expectedBytes} bytes (${width}x${height}x3), got ${frameB.byteLength}.`,
    );
  }

  assertOptionalFinite(config.angleDeg, "angleDeg");
  assertOptionalFinite(config.bandWidthPx, "bandWidthPx", 0);
  assertOptionalFinite(config.seamWidthPx, "seamWidthPx", 0);
  assertOptionalFinite(config.featherPx, "featherPx", 0.5);
  assertOptionalFinite(config.bloomIntensity, "bloomIntensity", 0, 2);
  assertOptionalFinite(config.sweepWidthRatio, "sweepWidthRatio", 0.1, 0.9);
  assertOptionalFinite(config.recedeDim, "recedeDim", 0, 0.9);
  assertOptionalFinite(config.recedeScaleDelta, "recedeScaleDelta", 0, 0.3);
  assertOptionalRgb(config.colorRgb, "colorRgb");
  assertOptionalRgb(config.accentRgb, "accentRgb");
  validateDirection(config.direction);

  // Exact boundary continuity: fresh copies with zero pixel delta.
  if (progress <= 0) {
    return new Uint8Array(frameA);
  }
  if (progress >= 1) {
    return new Uint8Array(frameB);
  }

  switch (config.type) {
    case "diagonal_wipe":
      return renderDiagonalWipe(frameA, frameB, width, height, progress, config);
    case "split_curtain_h":
      return renderSplitCurtain(frameA, frameB, width, height, progress, config, "h");
    case "split_curtain_v":
      return renderSplitCurtain(frameA, frameB, width, height, progress, config, "v");
    case "light_sweep":
      return renderLightSweep(frameA, frameB, width, height, progress, config);
    case "parallax_push":
      return renderParallaxPush(frameA, frameB, width, height, progress, config);
  }
}

/**
 * Convenience wrapper matching `src/transitions.ts` (`renderCustomTransitionFrame`) object signature.
 */
export function renderExtraTransitionFrame(params: {
  fromRgb24: Uint8Array;
  toRgb24: Uint8Array;
  width: number;
  height: number;
  progress: number;
  config: ExtraTransitionConfig;
}): Uint8Array {
  return blendExtraTransitionRgb24(
    params.fromRgb24,
    params.toRgb24,
    params.width,
    params.height,
    params.progress,
    params.config,
  );
}
