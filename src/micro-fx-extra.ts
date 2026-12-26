/**
 * Brand-agnostic extra Canvas 2D commercial micro-FX primitives.
 *
 * Exports:
 * - `renderLensMagnifier`: circular or squircle optical glass loupe sampling live `screenRgb`
 *   around `sourceUvRect` at `zoomFactor` (1.4-2.6x recommended) with bilinear sampling,
 *   crisp specular rim, drop shadow, and optional connector ring/line back to projected source center.
 * - `renderRouteTrace`: animated glowing dashed/solid polyline/bezier path across normalized
 *   `waypointsUv` projected through `projectUvToPx`, with moving luminous head dot.
 * - `renderPulseBeacon`: clean radar/sonar beacon dot + expanding concentric pulse rings
 *   + optional soft glow at `(x, y)`.
 */

import {
  invertMat3RowMajor,
  projectUvToPx,
  type OffscreenCanvasLike,
  type OverlayScreenContext,
  type Point2D,
  type PopoutBounds,
  type PopoutImageDataLike,
  type PopoutPutImageDataLike,
  type UvRect,
} from "./popout.js";

export type MicroFxExtraRgbTuple = readonly [number, number, number];
export type LensMagnifierShape = "circle" | "squircle";
export type RouteTraceStyle = "solid" | "dashed";
export type RouteTraceCurveMode = "polyline" | "bezier";

export interface MicroFxExtraCanvasGradientLike {
  addColorStop(offset: number, color: string): void;
}

export interface MicroFxExtraDrawableLike {
  readonly width: number;
  readonly height: number;
}

/**
 * Narrow minimal Canvas 2D context surface matching `src/micro-fx.ts` and `src/popout.ts`
 * without runtime coupling to `@napi-rs/canvas`.
 */
export interface MicroFxExtraCanvasContext2DLike {
  fillStyle: string | MicroFxExtraCanvasGradientLike | object;
  strokeStyle: string | MicroFxExtraCanvasGradientLike | object;
  lineWidth: number;
  lineCap?: "butt" | "round" | "square";
  lineJoin?: "bevel" | "miter" | "round";
  globalAlpha: number;
  shadowColor: string;
  shadowBlur: number;
  shadowOffsetX: number;
  shadowOffsetY: number;
  save(): void;
  restore(): void;
  translate(x: number, y: number): void;
  rotate(angleRad: number): void;
  scale(x: number, y: number): void;
  beginPath(): void;
  arc(
    x: number,
    y: number,
    r: number,
    startAngle: number,
    endAngle: number,
    counterclockwise?: boolean,
  ): void;
  moveTo(x: number, y: number): void;
  lineTo(x: number, y: number): void;
  quadraticCurveTo(cpx: number, cpy: number, x: number, y: number): void;
  bezierCurveTo(
    cp1x: number,
    cp1y: number,
    cp2x: number,
    cp2y: number,
    x: number,
    y: number,
  ): void;
  closePath(): void;
  clip(): void;
  fill(): void;
  stroke(): void;
  setLineDash?(segments: number[]): void;
  createLinearGradient(
    x0: number,
    y0: number,
    x1: number,
    y1: number,
  ): MicroFxExtraCanvasGradientLike;
  createRadialGradient(
    x0: number,
    y0: number,
    r0: number,
    x1: number,
    y1: number,
    r1: number,
  ): MicroFxExtraCanvasGradientLike;
  drawImage(
    image: MicroFxExtraDrawableLike,
    dx: number,
    dy: number,
    dw: number,
    dh: number,
  ): void;
  getImageData?(sx: number, sy: number, sw: number, sh: number): PopoutImageDataLike;
  putImageData?(imgData: PopoutPutImageDataLike, dx: number, dy: number): void;
}

export interface LensMagnifierParams {
  screenContext: OverlayScreenContext;
  sourceUvRect: UvRect;
  frameWidth: number;
  frameHeight: number;
  /** Optional explicit lens center X in canvas pixels (defaults to projected source center + offsetXPx). */
  x?: number;
  /** Optional explicit lens center Y in canvas pixels (defaults to projected source center + offsetYPx). */
  y?: number;
  /** Optional pixel offset from projected source center when `x`/`y` are omitted. */
  offsetXPx?: number;
  offsetYPx?: number;
  /** Lens radius (half-width for squircle) in canvas pixels (default 110). */
  radiusPx?: number;
  /** Optical magnification factor; 1.4-2.6x recommended (default 2.0, validated in [1.0, 4.0]). */
  zoomFactor?: number;
  /** Lens shape silhouette: `"circle"` (default) or `"squircle"`. */
  shape?: LensMagnifierShape;
  /** Entrance progress in [0, 1] (default 1.0). */
  progress?: number;
  /** Overall opacity in [0, 1] (default 1.0). */
  opacity?: number;
  /** Specular outer rim color (default [255, 255, 255]). */
  rimColorRgb?: MicroFxExtraRgbTuple;
  /** Secondary rim / connector accent color (optional). */
  accentRgb?: MicroFxExtraRgbTuple;
  /** Rim thickness in px (default max(2.5, radiusPx * 0.036)). */
  rimWidthPx?: number;
  /** Render subtle elevation drop shadow beneath the glass loupe (default true). */
  dropShadow?: boolean;
  /** Render connector ring/line back to projected `sourceUvRect` center (defaults to true when displaced). */
  showConnector?: boolean;
  /** Connector color (defaults to accentRgb ?? rimColorRgb ?? [255, 255, 255]). */
  connectorColorRgb?: MicroFxExtraRgbTuple;
  /** Connector line thickness in px (default max(1.5, radiusPx * 0.02)). */
  connectorWidthPx?: number;
  /** Source marker ring radius in px (default max(8, radiusPx * 0.16)). */
  connectorRingRadiusPx?: number;
  /** Optional offscreen canvas factory for hardware/native drawImage compositing. */
  createOffscreenCanvas?: (width: number, height: number) => OffscreenCanvasLike;
}

export interface RouteTraceParams {
  /** Normalized screen UV waypoints (`[[u0, v0], ...]`, minimum 2 points). */
  waypointsUv: readonly Point2D[];
  /** Screen projection context whose `homographyPxToUv` will be inverted for `projectUvToPx`. */
  screenContext?: OverlayScreenContext;
  /** Optional pre-inverted UV->px 3x3 homography matrix (takes precedence if supplied). */
  invHomographyUvToPx?: readonly number[];
  /** Trace progress in [0, 1]. */
  progress: number;
  /** `"solid"` (default) or `"dashed"`. */
  lineStyle?: RouteTraceStyle;
  /** `"bezier"` (default smooth Catmull-Rom cubic bezier) or `"polyline"`. */
  curveMode?: RouteTraceCurveMode;
  /** Route line RGB (default neutral luminous sky-accent [56, 189, 248]). */
  colorRgb?: MicroFxExtraRgbTuple;
  /** Moving luminous head dot RGB (default brightened tint of colorRgb). */
  headColorRgb?: MicroFxExtraRgbTuple;
  /** Stroke thickness in px (default 5). */
  lineWidthPx?: number;
  /** Outer glow blur radius in px (default 14). */
  glowBlurPx?: number;
  /** Dash/gap pattern in px for `"dashed"` style (default [14, 10]). */
  dashPatternPx?: readonly [number, number];
  /** Luminous head dot core radius in px (default max(5, lineWidthPx * 1.45)). */
  headRadiusPx?: number;
  /** Draw small dots at reached intermediate waypoints (default false). */
  showWaypoints?: boolean;
  /** Overall opacity in [0, 1] (default 1.0). */
  opacity?: number;
}

export interface RouteTraceResult {
  headPx: [number, number];
  totalLengthPx: number;
  drawnLengthPx: number;
}

export interface PulseBeaconParams {
  x: number;
  y: number;
  /** Animation progress in [0, 1]. */
  progress: number;
  /** Core beacon dot radius in px (default 10). */
  coreRadiusPx?: number;
  /** Max expanding pulse ring radius in px (default 72). */
  maxRadiusPx?: number;
  /** Number of concentric staggered pulse rings (default 3, 1..6). */
  ringCount?: number;
  /** Primary beacon RGB (default neutral accent [56, 189, 248]). */
  colorRgb?: MicroFxExtraRgbTuple;
  /** Core highlight center RGB (default [255, 255, 255]). */
  coreColorRgb?: MicroFxExtraRgbTuple;
  /** Ring stroke thickness in px (default max(2, coreRadiusPx * 0.28)). */
  lineWidthPx?: number;
  /** Soft ambient glow around beacon and rings (default true). */
  softGlow?: boolean;
  /** Glow blur radius in px (default 18). */
  glowBlurPx?: number;
  /** Overall opacity in [0, 1] (default 1.0). */
  opacity?: number;
}

const WHITE_RGB: MicroFxExtraRgbTuple = [255, 255, 255];
const DEFAULT_ACCENT_RGB: MicroFxExtraRgbTuple = [56, 189, 248];
const SQUIRCLE_CORNER_RATIO = 0.54;

function clamp01(value: number): number {
  return value < 0 ? 0 : value > 1 ? 1 : value;
}

function clampRange(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

function easeOutCubic(t: number): number {
  const u = clamp01(t);
  const inv = 1 - u;
  return 1 - inv * inv * inv;
}

function easeSonarWave(t: number): number {
  const u = clamp01(t);
  const quadOut = 1 - (1 - u) * (1 - u);
  return 0.5 * u + 0.5 * quadOut;
}

function lerpRgb(
  a: MicroFxExtraRgbTuple,
  b: MicroFxExtraRgbTuple,
  t: number,
): [number, number, number] {
  const u = clamp01(t);
  const inv = 1 - u;
  return [
    Math.round(a[0] * inv + b[0] * u),
    Math.round(a[1] * inv + b[1] * u),
    Math.round(a[2] * inv + b[2] * u),
  ];
}

function rgbaCss(rgb: MicroFxExtraRgbTuple, alpha: number): string {
  const r = Math.round(clampRange(rgb[0], 0, 255));
  const g = Math.round(clampRange(rgb[1], 0, 255));
  const b = Math.round(clampRange(rgb[2], 0, 255));
  return `rgba(${r}, ${g}, ${b}, ${clamp01(alpha).toFixed(3)})`;
}

function assertOptionalFinite(
  value: number | undefined,
  field: string,
  label: string,
  min?: number,
  max?: number,
): void {
  if (value === undefined) return;
  if (!Number.isFinite(value)) {
    throw new Error(`${label} requires finite ${field}, got ${String(value)}`);
  }
  if (min !== undefined && value < min) {
    throw new Error(`${label} requires ${field} >= ${min}, got ${value}`);
  }
  if (max !== undefined && value > max) {
    throw new Error(`${label} requires ${field} <= ${max}, got ${value}`);
  }
}

function assertOptionalRgb(
  rgb: MicroFxExtraRgbTuple | undefined,
  field: string,
  label: string,
): void {
  if (rgb === undefined) return;
  if (
    rgb.length !== 3 ||
    !Number.isFinite(rgb[0]) ||
    !Number.isFinite(rgb[1]) ||
    !Number.isFinite(rgb[2])
  ) {
    throw new Error(`${label} requires finite [r, g, b] for ${field}`);
  }
}

function validateSourceUvRect(rect: UvRect): { u0: number; v0: number; uw: number; vh: number } {
  const [u0, v0, uw, vh] = rect;
  if (
    !Number.isFinite(u0) ||
    !Number.isFinite(v0) ||
    !Number.isFinite(uw) ||
    !Number.isFinite(vh)
  ) {
    throw new Error(
      `Invalid sourceUvRect: coordinates must be finite, got [${String(u0)}, ${String(v0)}, ${String(uw)}, ${String(vh)}]`,
    );
  }
  if (
    u0 < -1e-6 ||
    v0 < -1e-6 ||
    uw <= 0 ||
    vh <= 0 ||
    u0 + uw > 1 + 1e-6 ||
    v0 + vh > 1 + 1e-6
  ) {
    throw new Error(
      `Invalid sourceUvRect [${u0}, ${v0}, ${uw}, ${vh}]: must fit inside [0, 1] x [0, 1]`,
    );
  }
  const cu = clamp01(u0);
  const cv = clamp01(v0);
  return {
    u0: cu,
    v0: cv,
    uw: Math.min(1 - cu, uw),
    vh: Math.min(1 - cv, vh),
  };
}

function sampleScreenBilinearRgb(
  screenRgb: Uint8Array,
  screenW: number,
  screenH: number,
  su: number,
  sv: number,
): [number, number, number] {
  const tx = clampRange(su * screenW - 0.5, 0, screenW - 1);
  const ty = clampRange(sv * screenH - 0.5, 0, screenH - 1);
  const x0 = Math.floor(tx);
  const y0 = Math.floor(ty);
  const x1 = x0 + 1 < screenW ? x0 + 1 : screenW - 1;
  const y1 = y0 + 1 < screenH ? y0 + 1 : screenH - 1;
  const fx = tx - x0;
  const fy = ty - y0;
  const invFx = 1 - fx;
  const invFy = 1 - fy;

  const w00 = invFx * invFy;
  const w10 = fx * invFy;
  const w01 = invFx * fy;
  const w11 = fx * fy;

  const i00 = (y0 * screenW + x0) * 3;
  const i10 = (y0 * screenW + x1) * 3;
  const i01 = (y1 * screenW + x0) * 3;
  const i11 = (y1 * screenW + x1) * 3;

  return [
    screenRgb[i00]! * w00 +
      screenRgb[i10]! * w10 +
      screenRgb[i01]! * w01 +
      screenRgb[i11]! * w11,
    screenRgb[i00 + 1]! * w00 +
      screenRgb[i10 + 1]! * w10 +
      screenRgb[i01 + 1]! * w01 +
      screenRgb[i11 + 1]! * w11,
    screenRgb[i00 + 2]! * w00 +
      screenRgb[i10 + 2]! * w10 +
      screenRgb[i01 + 2]! * w01 +
      screenRgb[i11 + 2]! * w11,
  ];
}

function roundedSquareSdf(dx: number, dy: number, halfSize: number, cornerR: number): number {
  const qx = Math.abs(dx) - (halfSize - cornerR);
  const qy = Math.abs(dy) - (halfSize - cornerR);
  const outDist = Math.hypot(qx > 0 ? qx : 0, qy > 0 ? qy : 0);
  const inDist = Math.min(qx > qy ? qx : qy, 0);
  return outDist + inDist - cornerR;
}

function traceLensPath(
  ctx: MicroFxExtraCanvasContext2DLike,
  cx: number,
  cy: number,
  radius: number,
  shape: LensMagnifierShape,
): void {
  if (shape === "circle") {
    ctx.beginPath();
    ctx.arc(cx, cy, radius, 0, Math.PI * 2);
    ctx.closePath();
    return;
  }
  const x = cx - radius;
  const y = cy - radius;
  const size = radius * 2;
  const r = clampRange(radius * SQUIRCLE_CORNER_RATIO, 0, radius);
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + size - r, y);
  ctx.quadraticCurveTo(x + size, y, x + size, y + r);
  ctx.lineTo(x + size, y + size - r);
  ctx.quadraticCurveTo(x + size, y + size, x + size - r, y + size);
  ctx.lineTo(x + r, y + size);
  ctx.quadraticCurveTo(x, y + size, x, y + size - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

function resolveScreenPixelDensity(
  invH: readonly number[] | null,
  cu: number,
  cv: number,
  uw: number,
  vh: number,
  screenW: number,
  screenH: number,
): { pxPerUnitU: number; pxPerUnitV: number } {
  if (!invH) {
    return { pxPerUnitU: screenW, pxPerUnitV: screenH };
  }
  const du = Math.max(0.005, Math.min(0.05, uw * 0.45));
  const dv = Math.max(0.005, Math.min(0.05, vh * 0.45));
  const uLeft = clamp01(cu - du);
  const uRight = clamp01(cu + du);
  const vTop = clamp01(cv - dv);
  const vBot = clamp01(cv + dv);
  const spanU = uRight - uLeft;
  const spanV = vBot - vTop;
  if (spanU <= 1e-5 || spanV <= 1e-5) {
    return { pxPerUnitU: screenW, pxPerUnitV: screenH };
  }
  const pLeft = projectUvToPx(invH, uLeft, cv);
  const pRight = projectUvToPx(invH, uRight, cv);
  const pTop = projectUvToPx(invH, cu, vTop);
  const pBot = projectUvToPx(invH, cu, vBot);
  if (!pLeft || !pRight || !pTop || !pBot) {
    return { pxPerUnitU: screenW, pxPerUnitV: screenH };
  }
  const rawPxPerU = Math.hypot(pRight[0] - pLeft[0], pRight[1] - pLeft[1]) / spanU;
  const rawPxPerV = Math.hypot(pBot[0] - pTop[0], pBot[1] - pTop[1]) / spanV;
  if (!Number.isFinite(rawPxPerU) || !Number.isFinite(rawPxPerV) || rawPxPerU < 1 || rawPxPerV < 1) {
    return { pxPerUnitU: screenW, pxPerUnitV: screenH };
  }
  // Preserve native screen aspect ratio while matching projected frame pixel scale.
  const screenPxScale = 0.5 * (rawPxPerU / screenW + rawPxPerV / screenH);
  return {
    pxPerUnitU: screenPxScale * screenW,
    pxPerUnitV: screenPxScale * screenH,
  };
}

function compositeRgbaIntoContext(params: {
  ctx: MicroFxExtraCanvasContext2DLike;
  rgba: Uint8ClampedArray;
  bufW: number;
  bufH: number;
  dstX: number;
  dstY: number;
  frameWidth: number;
  frameHeight: number;
  opacity: number;
  dropShadow: boolean;
  lensCx: number;
  lensCy: number;
  radius: number;
  shape: LensMagnifierShape;
  createOffscreenCanvas?: (width: number, height: number) => OffscreenCanvasLike;
}): void {
  const {
    ctx,
    rgba,
    bufW,
    bufH,
    dstX,
    dstY,
    frameWidth,
    frameHeight,
    opacity,
    dropShadow,
    lensCx,
    lensCy,
    radius,
    shape,
  } = params;
  const shadowBlur = Math.max(8, Math.round(radius * 0.24));
  const shadowOffsetY = Math.max(4, Math.round(radius * 0.1));

  if (params.createOffscreenCanvas) {
    const off = params.createOffscreenCanvas(bufW, bufH);
    const offCtx = off.getContext("2d");
    const imgData = offCtx.createImageData(bufW, bufH);
    imgData.data.set(rgba);
    offCtx.putImageData(imgData, 0, 0);

    ctx.save();
    ctx.globalAlpha *= opacity;
    if (dropShadow) {
      ctx.shadowColor = "rgba(8, 15, 28, 0.32)";
      ctx.shadowBlur = shadowBlur;
      ctx.shadowOffsetX = 0;
      ctx.shadowOffsetY = shadowOffsetY;
    } else {
      ctx.shadowColor = "transparent";
      ctx.shadowBlur = 0;
      ctx.shadowOffsetX = 0;
      ctx.shadowOffsetY = 0;
    }
    ctx.drawImage(off, dstX, dstY, bufW, bufH);
    ctx.restore();
    return;
  }

  if (!ctx.getImageData || !ctx.putImageData) {
    throw new Error(
      "renderLensMagnifier requires either params.createOffscreenCanvas or a Canvas 2D context supporting getImageData/putImageData",
    );
  }

  if (dropShadow) {
    ctx.save();
    ctx.globalAlpha *= opacity;
    ctx.shadowColor = "rgba(8, 15, 28, 0.32)";
    ctx.shadowBlur = shadowBlur;
    ctx.shadowOffsetX = 0;
    ctx.shadowOffsetY = shadowOffsetY;
    ctx.fillStyle = "rgba(8, 15, 28, 0.24)";
    traceLensPath(ctx, lensCx, lensCy, radius, shape);
    ctx.fill();
    ctx.restore();
  }

  const ix0 = Math.max(0, Math.floor(dstX));
  const iy0 = Math.max(0, Math.floor(dstY));
  const ix1 = Math.min(frameWidth, Math.ceil(dstX + bufW));
  const iy1 = Math.min(frameHeight, Math.ceil(dstY + bufH));
  const cw = ix1 - ix0;
  const ch = iy1 - iy0;
  if (cw <= 0 || ch <= 0) return;

  const target = ctx.getImageData(ix0, iy0, cw, ch);
  const dst = target.data;
  const srcOffX = ix0 - Math.floor(dstX);
  const srcOffY = iy0 - Math.floor(dstY);

  for (let y = 0; y < ch; y++) {
    const sy = y + srcOffY;
    if (sy < 0 || sy >= bufH) continue;
    for (let x = 0; x < cw; x++) {
      const sx = x + srcOffX;
      if (sx < 0 || sx >= bufW) continue;
      const sOff = (sy * bufW + sx) * 4;
      const srcA = (rgba[sOff + 3]! / 255) * opacity;
      if (srcA <= 0) continue;
      const dOff = (y * cw + x) * 4;
      const dstA = dst[dOff + 3]! / 255;
      const outA = srcA + dstA * (1 - srcA);
      if (outA <= 1e-6) continue;
      const invOutA = 1 / outA;
      dst[dOff] = Math.round((rgba[sOff]! * srcA + dst[dOff]! * dstA * (1 - srcA)) * invOutA);
      dst[dOff + 1] = Math.round(
        (rgba[sOff + 1]! * srcA + dst[dOff + 1]! * dstA * (1 - srcA)) * invOutA,
      );
      dst[dOff + 2] = Math.round(
        (rgba[sOff + 2]! * srcA + dst[dOff + 2]! * dstA * (1 - srcA)) * invOutA,
      );
      dst[dOff + 3] = Math.round(clamp01(outA) * 255);
    }
  }
  ctx.putImageData(target, ix0, iy0);
}

/**
 * Renders a circular or squircle optical glass magnifying loupe sampling live `screenRgb`
 * around `sourceUvRect` at `zoomFactor` with bilinear interpolation, specular rim,
 * subtle drop shadow, and optional connector ring/line to the projected source center.
 */
export function renderLensMagnifier(
  ctx: MicroFxExtraCanvasContext2DLike,
  params: LensMagnifierParams,
): PopoutBounds | null {
  const uv = validateSourceUvRect(params.sourceUvRect);
  if (
    !Number.isFinite(params.frameWidth) ||
    params.frameWidth <= 0 ||
    !Number.isFinite(params.frameHeight) ||
    params.frameHeight <= 0
  ) {
    throw new Error(
      `renderLensMagnifier requires positive finite frameWidth/frameHeight, got ${String(params.frameWidth)}x${String(params.frameHeight)}`,
    );
  }
  assertOptionalFinite(params.x, "x", "renderLensMagnifier");
  assertOptionalFinite(params.y, "y", "renderLensMagnifier");
  assertOptionalFinite(params.offsetXPx, "offsetXPx", "renderLensMagnifier");
  assertOptionalFinite(params.offsetYPx, "offsetYPx", "renderLensMagnifier");
  assertOptionalFinite(params.radiusPx, "radiusPx", "renderLensMagnifier", 1);
  assertOptionalFinite(params.zoomFactor, "zoomFactor", "renderLensMagnifier", 1.0, 4.0);
  assertOptionalFinite(params.progress, "progress", "renderLensMagnifier");
  assertOptionalFinite(params.opacity, "opacity", "renderLensMagnifier");
  assertOptionalFinite(params.rimWidthPx, "rimWidthPx", "renderLensMagnifier", 0);
  assertOptionalFinite(params.connectorWidthPx, "connectorWidthPx", "renderLensMagnifier", 0);
  assertOptionalFinite(
    params.connectorRingRadiusPx,
    "connectorRingRadiusPx",
    "renderLensMagnifier",
    1,
  );
  assertOptionalRgb(params.rimColorRgb, "rimColorRgb", "renderLensMagnifier");
  assertOptionalRgb(params.accentRgb, "accentRgb", "renderLensMagnifier");
  assertOptionalRgb(params.connectorColorRgb, "connectorColorRgb", "renderLensMagnifier");

  const shape: LensMagnifierShape = params.shape ?? "circle";
  if (shape !== "circle" && shape !== "squircle") {
    throw new Error(
      `renderLensMagnifier invalid shape "${String(shape)}": expected "circle" or "squircle"`,
    );
  }

  const { screenContext } = params;
  if (!screenContext.visible || !screenContext.screenRgb) return null;
  const { screenWidth, screenHeight, screenRgb } = screenContext;
  if (screenWidth <= 0 || screenHeight <= 0) {
    throw new Error(
      `renderLensMagnifier invalid screen dimensions (${screenWidth}x${screenHeight})`,
    );
  }
  const expectedBytes = screenWidth * screenHeight * 3;
  if (screenRgb.byteLength !== expectedBytes) {
    throw new Error(
      `renderLensMagnifier screenRgb byteLength mismatch: got ${screenRgb.byteLength}, expected ${expectedBytes}`,
    );
  }

  const opacity = clamp01(params.opacity ?? 1);
  const progress = clamp01(params.progress ?? 1);
  if (opacity <= 0 || progress <= 0) return null;

  const cu = uv.u0 + uv.uw * 0.5;
  const cv = uv.v0 + uv.vh * 0.5;
  const invH = invertMat3RowMajor(screenContext.homographyPxToUv);
  const projectedSourceCenter = invH ? projectUvToPx(invH, cu, cv) : null;

  const baseX =
    params.x !== undefined
      ? params.x
      : projectedSourceCenter !== null
        ? projectedSourceCenter[0] + (params.offsetXPx ?? 0)
        : null;
  const baseY =
    params.y !== undefined
      ? params.y
      : projectedSourceCenter !== null
        ? projectedSourceCenter[1] + (params.offsetYPx ?? 0)
        : null;
  if (baseX === null || baseY === null) return null;

  const targetRadius = params.radiusPx ?? 110;
  const eased = easeOutCubic(progress);
  const radius = targetRadius * (0.3 + 0.7 * eased);
  if (radius < 1) return null;

  const zoomFactor = params.zoomFactor ?? 2.0;
  const rimRgb = params.rimColorRgb ?? WHITE_RGB;
  const accentRgb = params.accentRgb ?? lerpRgb(rimRgb, DEFAULT_ACCENT_RGB, 0.25);
  const rimWidth = params.rimWidthPx ?? Math.max(2.5, radius * 0.036);
  const dropShadow = params.dropShadow ?? true;

  // 1. Optional connector ring + bridge line from projected sourceUvRect center to lens rim.
  const connectorDist = projectedSourceCenter
    ? Math.hypot(baseX - projectedSourceCenter[0], baseY - projectedSourceCenter[1])
    : 0;
  const shouldDrawConnector =
    projectedSourceCenter !== null &&
    (params.showConnector !== undefined ? params.showConnector : connectorDist > radius * 0.35);

  if (shouldDrawConnector && projectedSourceCenter) {
    const connRgb = params.connectorColorRgb ?? params.accentRgb ?? rimRgb;
    const connWidth = params.connectorWidthPx ?? Math.max(1.5, radius * 0.02);
    const ringR = (params.connectorRingRadiusPx ?? Math.max(8, radius * 0.16)) * (0.5 + 0.5 * eased);
    const [sx, sy] = projectedSourceCenter;

    ctx.save();
    ctx.globalAlpha *= opacity * Math.min(1, eased * 1.15);
    ctx.lineCap = "round";

    // Target marker ring at sourceUvRect center
    ctx.shadowColor = rgbaCss(connRgb, 0.45);
    ctx.shadowBlur = Math.max(4, connWidth * 2.5);
    ctx.shadowOffsetX = 0;
    ctx.shadowOffsetY = 0;
    ctx.beginPath();
    ctx.arc(sx, sy, ringR, 0, Math.PI * 2);
    ctx.strokeStyle = rgbaCss(connRgb, 0.92);
    ctx.lineWidth = connWidth;
    ctx.stroke();

    // Subtle inner reticle pip
    ctx.shadowBlur = 0;
    ctx.beginPath();
    ctx.arc(sx, sy, Math.max(2, connWidth * 0.95), 0, Math.PI * 2);
    ctx.fillStyle = rgbaCss(lerpRgb(connRgb, WHITE_RGB, 0.45), 0.95);
    ctx.fill();

    // Connector line terminating cleanly at the ring and lens perimeter
    if (connectorDist > ringR + radius + 2) {
      const ux = (baseX - sx) / connectorDist;
      const uy = (baseY - sy) / connectorDist;
      const xStart = sx + ux * (ringR + connWidth * 0.5);
      const yStart = sy + uy * (ringR + connWidth * 0.5);
      const xEndFull = baseX - ux * (radius + rimWidth * 0.4);
      const yEndFull = baseY - uy * (radius + rimWidth * 0.4);
      const xEnd = xStart + (xEndFull - xStart) * eased;
      const yEnd = yStart + (yEndFull - yStart) * eased;

      const lineGrad = ctx.createLinearGradient(xStart, yStart, xEndFull, yEndFull);
      lineGrad.addColorStop(0, rgbaCss(connRgb, 0.85));
      lineGrad.addColorStop(1, rgbaCss(rimRgb, 0.92));
      ctx.beginPath();
      ctx.moveTo(xStart, yStart);
      ctx.lineTo(xEnd, yEnd);
      ctx.strokeStyle = lineGrad;
      ctx.lineWidth = connWidth;
      ctx.stroke();
    }
    ctx.restore();
  }

  // 2. Rasterize bilinear-sampled magnified UI content inside lens SDF.
  const { pxPerUnitU, pxPerUnitV } = resolveScreenPixelDensity(
    invH,
    cu,
    cv,
    uv.uw,
    uv.vh,
    screenWidth,
    screenHeight,
  );
  const invScaleU = 1 / (pxPerUnitU * zoomFactor);
  const invScaleV = 1 / (pxPerUnitV * zoomFactor);

  const pad = 2;
  const minX = Math.max(0, Math.floor(baseX - radius) - pad);
  const minY = Math.max(0, Math.floor(baseY - radius) - pad);
  const maxX = Math.min(params.frameWidth, Math.ceil(baseX + radius) + pad);
  const maxY = Math.min(params.frameHeight, Math.ceil(baseY + radius) + pad);
  const bw = maxX - minX;
  const bh = maxY - minY;
  if (bw <= 0 || bh <= 0) return null;

  const rgba = new Uint8ClampedArray(bw * bh * 4);
  const cornerR = radius * SQUIRCLE_CORNER_RATIO;
  const aaWidth = 1.0;

  for (let ly = 0; ly < bh; ly++) {
    const dy = minY + ly + 0.5 - baseY;
    const sv = clamp01(cv + dy * invScaleV);
    const rowOff = ly * bw;
    for (let lx = 0; lx < bw; lx++) {
      const dx = minX + lx + 0.5 - baseX;
      const sdf =
        shape === "circle"
          ? Math.hypot(dx, dy) - radius
          : roundedSquareSdf(dx, dy, radius, cornerR);
      const coverage = clamp01(0.5 - sdf / aaWidth);
      if (coverage <= 0) continue;

      const su = clamp01(cu + dx * invScaleU);
      const [sr, sg, sb] = sampleScreenBilinearRgb(screenRgb, screenWidth, screenHeight, su, sv);
      const outIdx = (rowOff + lx) * 4;
      rgba[outIdx] = Math.round(clampRange(sr, 0, 255));
      rgba[outIdx + 1] = Math.round(clampRange(sg, 0, 255));
      rgba[outIdx + 2] = Math.round(clampRange(sb, 0, 255));
      rgba[outIdx + 3] = Math.round(coverage * 255);
    }
  }

  compositeRgbaIntoContext({
    ctx,
    rgba,
    bufW: bw,
    bufH: bh,
    dstX: minX,
    dstY: minY,
    frameWidth: params.frameWidth,
    frameHeight: params.frameHeight,
    opacity: opacity * Math.min(1, 0.25 + 0.75 * eased),
    dropShadow,
    lensCx: baseX,
    lensCy: baseY,
    radius,
    shape,
    ...(params.createOffscreenCanvas
      ? { createOffscreenCanvas: params.createOffscreenCanvas }
      : {}),
  });

  // 3. Subtle upper-left optical glass sheen + crisp specular rim.
  ctx.save();
  ctx.globalAlpha *= opacity * Math.min(1, 0.25 + 0.75 * eased);

  // Delicate curved glass sheen strictly near the top rim (leaves interior contrast faithful).
  ctx.save();
  traceLensPath(ctx, baseX, baseY, Math.max(1, radius - rimWidth * 0.5), shape);
  ctx.clip();
  const sheenGrad = ctx.createLinearGradient(
    baseX - radius * 0.75,
    baseY - radius,
    baseX + radius * 0.2,
    baseY - radius * 0.15,
  );
  sheenGrad.addColorStop(0, "rgba(255, 255, 255, 0.22)");
  sheenGrad.addColorStop(0.55, "rgba(255, 255, 255, 0.04)");
  sheenGrad.addColorStop(1, "rgba(255, 255, 255, 0)");
  ctx.beginPath();
  ctx.moveTo(baseX - radius, baseY - radius);
  ctx.lineTo(baseX + radius, baseY - radius);
  ctx.lineTo(baseX + radius, baseY - radius * 0.38);
  ctx.quadraticCurveTo(baseX, baseY - radius * 0.16, baseX - radius, baseY - radius * 0.3);
  ctx.closePath();
  ctx.fillStyle = sheenGrad;
  ctx.fill();
  ctx.restore();

  if (rimWidth > 0) {
    // Crisp hairline dark contrast outer edge for bright UI backgrounds
    traceLensPath(ctx, baseX, baseY, radius + rimWidth * 0.35, shape);
    ctx.strokeStyle = "rgba(8, 15, 28, 0.22)";
    ctx.lineWidth = Math.max(1, rimWidth * 0.32);
    ctx.stroke();

    // Specular beveled gradient rim
    const rimGrad = ctx.createLinearGradient(
      baseX - radius,
      baseY - radius,
      baseX + radius,
      baseY + radius,
    );
    rimGrad.addColorStop(0, rgbaCss(lerpRgb(rimRgb, WHITE_RGB, 0.65), 0.98));
    rimGrad.addColorStop(0.42, rgbaCss(rimRgb, 0.88));
    rimGrad.addColorStop(0.74, rgbaCss(accentRgb, 0.78));
    rimGrad.addColorStop(1, rgbaCss(lerpRgb(rimRgb, WHITE_RGB, 0.45), 0.94));
    traceLensPath(ctx, baseX, baseY, radius, shape);
    ctx.strokeStyle = rimGrad;
    ctx.lineWidth = rimWidth;
    ctx.stroke();

    // Inner bright specular highlight thread
    traceLensPath(ctx, baseX, baseY, Math.max(1, radius - rimWidth * 0.42), shape);
    ctx.strokeStyle = "rgba(255, 255, 255, 0.52)";
    ctx.lineWidth = Math.max(0.8, rimWidth * 0.22);
    ctx.stroke();
  }

  ctx.restore();

  return {
    x: Math.round(baseX - radius),
    y: Math.round(baseY - radius),
    width: Math.max(0, Math.round(radius * 2)),
    height: Math.max(0, Math.round(radius * 2)),
  };
}

interface CubicSegment {
  p0: [number, number];
  c1: [number, number];
  c2: [number, number];
  p3: [number, number];
  length: number;
  cumStart: number;
  samples: Array<{ u: number; dist: number; x: number; y: number }>;
}

function evalCubic(seg: CubicSegment, u: number): [number, number] {
  const inv = 1 - u;
  const inv2 = inv * inv;
  const u2 = u * u;
  const x =
    inv2 * inv * seg.p0[0] +
    3 * inv2 * u * seg.c1[0] +
    3 * inv * u2 * seg.c2[0] +
    u2 * u * seg.p3[0];
  const y =
    inv2 * inv * seg.p0[1] +
    3 * inv2 * u * seg.c1[1] +
    3 * inv * u2 * seg.c2[1] +
    u2 * u * seg.p3[1];
  return [x, y];
}

function splitCubicPrefix(
  seg: CubicSegment,
  u: number,
): { c1: [number, number]; c2: [number, number]; end: [number, number] } {
  const lerpPt = (a: [number, number], b: [number, number]): [number, number] => [
    a[0] + (b[0] - a[0]) * u,
    a[1] + (b[1] - a[1]) * u,
  ];
  const q0 = lerpPt(seg.p0, seg.c1);
  const q1 = lerpPt(seg.c1, seg.c2);
  const q2 = lerpPt(seg.c2, seg.p3);
  const r0 = lerpPt(q0, q1);
  const r1 = lerpPt(q1, q2);
  const s0 = lerpPt(r0, r1);
  return { c1: q0, c2: r0, end: s0 };
}

function buildRouteSegments(
  points: readonly [number, number][],
  curveMode: RouteTraceCurveMode,
): { segments: CubicSegment[]; totalLength: number } {
  const segments: CubicSegment[] = [];
  let cumDist = 0;
  const subSteps = curveMode === "bezier" ? 24 : 2;

  for (let i = 0; i < points.length - 1; i++) {
    const p0 = points[i]!;
    const p3 = points[i + 1]!;
    let c1: [number, number];
    let c2: [number, number];

    if (curveMode === "bezier" && points.length >= 3) {
      const pPrev = points[Math.max(0, i - 1)]!;
      const pNext = points[Math.min(points.length - 1, i + 2)]!;
      // Catmull-Rom to cubic Bezier conversion (tension 1/6)
      c1 = [p0[0] + (p3[0] - pPrev[0]) / 6, p0[1] + (p3[1] - pPrev[1]) / 6];
      c2 = [p3[0] - (pNext[0] - p0[0]) / 6, p3[1] - (pNext[1] - p0[1]) / 6];
    } else {
      c1 = [p0[0] + (p3[0] - p0[0]) / 3, p0[1] + (p3[1] - p0[1]) / 3];
      c2 = [p0[0] + ((p3[0] - p0[0]) * 2) / 3, p0[1] + ((p3[1] - p0[1]) * 2) / 3];
    }

    const seg: CubicSegment = {
      p0,
      c1,
      c2,
      p3,
      length: 0,
      cumStart: cumDist,
      samples: [],
    };

    let segLen = 0;
    let prevX = p0[0];
    let prevY = p0[1];
    seg.samples.push({ u: 0, dist: 0, x: prevX, y: prevY });
    for (let s = 1; s <= subSteps; s++) {
      const u = s / subSteps;
      const [sx, sy] = evalCubic(seg, u);
      segLen += Math.hypot(sx - prevX, sy - prevY);
      seg.samples.push({ u, dist: segLen, x: sx, y: sy });
      prevX = sx;
      prevY = sy;
    }
    seg.length = segLen;
    cumDist += segLen;
    segments.push(seg);
  }

  return { segments, totalLength: cumDist };
}

function findSegmentParamAtDistance(seg: CubicSegment, localDist: number): number {
  if (seg.length <= 1e-6 || localDist <= 0) return 0;
  if (localDist >= seg.length) return 1;
  const samples = seg.samples;
  for (let i = 1; i < samples.length; i++) {
    const curr = samples[i]!;
    if (curr.dist >= localDist) {
      const prev = samples[i - 1]!;
      const span = Math.max(1e-6, curr.dist - prev.dist);
      const frac = (localDist - prev.dist) / span;
      return prev.u + (curr.u - prev.u) * frac;
    }
  }
  return 1;
}

/**
 * Renders an animated glowing dashed or solid polyline/bezier route across normalized
 * `waypointsUv` projected through `projectUvToPx`, topped with a moving luminous head dot.
 */
export function renderRouteTrace(
  ctx: MicroFxExtraCanvasContext2DLike,
  params: RouteTraceParams,
): RouteTraceResult | null {
  if (!Number.isFinite(params.progress)) {
    throw new Error(`renderRouteTrace requires finite progress, got ${String(params.progress)}`);
  }
  if (!Array.isArray(params.waypointsUv) || params.waypointsUv.length < 2) {
    throw new Error("renderRouteTrace requires waypointsUv with at least 2 points");
  }
  for (let i = 0; i < params.waypointsUv.length; i++) {
    const pt = params.waypointsUv[i]!;
    if (!Number.isFinite(pt[0]) || !Number.isFinite(pt[1])) {
      throw new Error(`renderRouteTrace waypoint #${i} must contain finite UV coordinates`);
    }
  }

  assertOptionalFinite(params.lineWidthPx, "lineWidthPx", "renderRouteTrace", 0.5);
  assertOptionalFinite(params.glowBlurPx, "glowBlurPx", "renderRouteTrace", 0);
  assertOptionalFinite(params.headRadiusPx, "headRadiusPx", "renderRouteTrace", 0);
  assertOptionalFinite(params.opacity, "opacity", "renderRouteTrace");
  assertOptionalRgb(params.colorRgb, "colorRgb", "renderRouteTrace");
  assertOptionalRgb(params.headColorRgb, "headColorRgb", "renderRouteTrace");

  const lineStyle: RouteTraceStyle = params.lineStyle ?? "solid";
  if (lineStyle !== "solid" && lineStyle !== "dashed") {
    throw new Error(
      `renderRouteTrace invalid lineStyle "${String(lineStyle)}": expected "solid" or "dashed"`,
    );
  }
  const curveMode: RouteTraceCurveMode = params.curveMode ?? "bezier";
  if (curveMode !== "polyline" && curveMode !== "bezier") {
    throw new Error(
      `renderRouteTrace invalid curveMode "${String(curveMode)}": expected "polyline" or "bezier"`,
    );
  }
  if (params.dashPatternPx !== undefined) {
    if (
      params.dashPatternPx.length !== 2 ||
      !Number.isFinite(params.dashPatternPx[0]) ||
      !Number.isFinite(params.dashPatternPx[1]) ||
      params.dashPatternPx[0] <= 0 ||
      params.dashPatternPx[1] <= 0
    ) {
      throw new Error("renderRouteTrace dashPatternPx must be a positive finite [dash, gap] pair");
    }
  }

  let invH: readonly number[] | null = null;
  if (params.invHomographyUvToPx !== undefined) {
    if (
      params.invHomographyUvToPx.length !== 9 ||
      params.invHomographyUvToPx.some((v) => !Number.isFinite(v))
    ) {
      throw new Error("renderRouteTrace invHomographyUvToPx must be a 9-element finite matrix");
    }
    invH = params.invHomographyUvToPx;
  } else if (params.screenContext !== undefined) {
    if (!params.screenContext.visible) return null;
    invH = invertMat3RowMajor(params.screenContext.homographyPxToUv);
    if (!invH) return null;
  } else {
    throw new Error("renderRouteTrace requires either screenContext or invHomographyUvToPx");
  }

  const opacity = clamp01(params.opacity ?? 1);
  const progress = clamp01(params.progress);
  if (opacity <= 0 || progress <= 0) return null;

  const projected: [number, number][] = [];
  for (let i = 0; i < params.waypointsUv.length; i++) {
    const wp = params.waypointsUv[i]!;
    const px = projectUvToPx(invH, wp[0], wp[1]);
    if (!px) return null;
    projected.push(px);
  }

  const { segments, totalLength } = buildRouteSegments(projected, curveMode);
  if (totalLength <= 1e-4) return null;

  const targetDist = totalLength * progress;
  let headPx: [number, number] = projected[0]!;
  let activeSegIdx = 0;
  let activeSegParam = 0;

  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i]!;
    if (targetDist >= seg.cumStart + seg.length && i < segments.length - 1) {
      continue;
    }
    activeSegIdx = i;
    activeSegParam = findSegmentParamAtDistance(seg, targetDist - seg.cumStart);
    headPx = evalCubic(seg, activeSegParam);
    break;
  }

  const colorRgb = params.colorRgb ?? DEFAULT_ACCENT_RGB;
  const headRgb = params.headColorRgb ?? lerpRgb(colorRgb, WHITE_RGB, 0.65);
  const lineWidth = params.lineWidthPx ?? 5;
  const glowBlur = params.glowBlurPx ?? 14;
  const headRadius = params.headRadiusPx ?? Math.max(5, lineWidth * 1.45);
  const dashPattern: [number, number] = params.dashPatternPx
    ? [params.dashPatternPx[0], params.dashPatternPx[1]]
    : [Math.max(8, lineWidth * 2.8), Math.max(6, lineWidth * 2.0)];

  const traceActivePath = (): void => {
    ctx.beginPath();
    ctx.moveTo(projected[0]![0], projected[0]![1]);
    for (let i = 0; i <= activeSegIdx; i++) {
      const seg = segments[i]!;
      if (i < activeSegIdx) {
        if (curveMode === "bezier") {
          ctx.bezierCurveTo(
            seg.c1[0],
            seg.c1[1],
            seg.c2[0],
            seg.c2[1],
            seg.p3[0],
            seg.p3[1],
          );
        } else {
          ctx.lineTo(seg.p3[0], seg.p3[1]);
        }
      } else if (activeSegParam > 0) {
        if (curveMode === "bezier") {
          const split = splitCubicPrefix(seg, activeSegParam);
          ctx.bezierCurveTo(
            split.c1[0],
            split.c1[1],
            split.c2[0],
            split.c2[1],
            split.end[0],
            split.end[1],
          );
        } else {
          ctx.lineTo(headPx[0], headPx[1]);
        }
      }
    }
  };

  ctx.save();
  ctx.globalAlpha *= opacity;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";

  if (lineStyle === "dashed" && ctx.setLineDash) {
    ctx.setLineDash(dashPattern);
  }

  // 1. Soft outer luminous glow stroke
  if (glowBlur > 0) {
    ctx.save();
    ctx.shadowColor = rgbaCss(colorRgb, 0.88);
    ctx.shadowBlur = glowBlur;
    ctx.shadowOffsetX = 0;
    ctx.shadowOffsetY = 0;
    traceActivePath();
    ctx.strokeStyle = rgbaCss(colorRgb, 0.55);
    ctx.lineWidth = lineWidth * 1.35;
    ctx.stroke();
    ctx.restore();
  }

  // 2. Primary crisp route stroke
  traceActivePath();
  ctx.strokeStyle = rgbaCss(colorRgb, 0.96);
  ctx.lineWidth = lineWidth;
  ctx.stroke();

  // 3. Hot inner luminous filament
  traceActivePath();
  ctx.strokeStyle = rgbaCss(lerpRgb(colorRgb, WHITE_RGB, 0.55), 0.72);
  ctx.lineWidth = Math.max(1, lineWidth * 0.34);
  ctx.stroke();

  if (lineStyle === "dashed" && ctx.setLineDash) {
    ctx.setLineDash([]);
  }

  // 4. Optional subtle reached waypoint markers
  if (params.showWaypoints) {
    const wpR = Math.max(2.5, lineWidth * 0.7);
    for (let i = 0; i <= activeSegIdx; i++) {
      const wp = projected[i]!;
      ctx.beginPath();
      ctx.arc(wp[0], wp[1], wpR, 0, Math.PI * 2);
      ctx.fillStyle = rgbaCss(WHITE_RGB, 0.9);
      ctx.fill();
      ctx.strokeStyle = rgbaCss(colorRgb, 0.95);
      ctx.lineWidth = Math.max(1.5, lineWidth * 0.38);
      ctx.stroke();
    }
  }

  // 5. Moving luminous head dot
  if (headRadius > 0) {
    const haloR = headRadius * 2.8;
    const haloGrad = ctx.createRadialGradient(
      headPx[0],
      headPx[1],
      0,
      headPx[0],
      headPx[1],
      haloR,
    );
    haloGrad.addColorStop(0, rgbaCss(headRgb, 0.92));
    haloGrad.addColorStop(0.38, rgbaCss(colorRgb, 0.52));
    haloGrad.addColorStop(1, rgbaCss(colorRgb, 0));
    ctx.beginPath();
    ctx.arc(headPx[0], headPx[1], haloR, 0, Math.PI * 2);
    ctx.fillStyle = haloGrad;
    ctx.fill();

    ctx.beginPath();
    ctx.arc(headPx[0], headPx[1], headRadius, 0, Math.PI * 2);
    ctx.fillStyle = rgbaCss(colorRgb, 0.96);
    ctx.fill();

    ctx.beginPath();
    ctx.arc(headPx[0], headPx[1], headRadius * 0.62, 0, Math.PI * 2);
    ctx.fillStyle = rgbaCss(lerpRgb(headRgb, WHITE_RGB, 0.65), 0.98);
    ctx.fill();
  }

  ctx.restore();

  return {
    headPx,
    totalLengthPx: totalLength,
    drawnLengthPx: targetDist,
  };
}

/**
 * Renders a clean radar/sonar pulse beacon dot with staggered expanding concentric
 * pulse rings and optional soft ambient glow centered at `(x, y)`.
 */
export function renderPulseBeacon(
  ctx: MicroFxExtraCanvasContext2DLike,
  params: PulseBeaconParams,
): void {
  if (
    !Number.isFinite(params.x) ||
    !Number.isFinite(params.y) ||
    !Number.isFinite(params.progress)
  ) {
    throw new Error("renderPulseBeacon requires finite x, y, and progress values");
  }
  assertOptionalFinite(params.coreRadiusPx, "coreRadiusPx", "renderPulseBeacon", 0.5);
  assertOptionalFinite(params.maxRadiusPx, "maxRadiusPx", "renderPulseBeacon", 1);
  assertOptionalFinite(params.ringCount, "ringCount", "renderPulseBeacon", 1, 8);
  assertOptionalFinite(params.lineWidthPx, "lineWidthPx", "renderPulseBeacon", 0.5);
  assertOptionalFinite(params.glowBlurPx, "glowBlurPx", "renderPulseBeacon", 0);
  assertOptionalFinite(params.opacity, "opacity", "renderPulseBeacon");
  assertOptionalRgb(params.colorRgb, "colorRgb", "renderPulseBeacon");
  assertOptionalRgb(params.coreColorRgb, "coreColorRgb", "renderPulseBeacon");

  const opacity = clamp01(params.opacity ?? 1);
  if (opacity <= 0) return;

  const p = clamp01(params.progress);
  const coreRadiusPx = params.coreRadiusPx ?? 10;
  const maxRadiusPx = Math.max(coreRadiusPx + 2, params.maxRadiusPx ?? 72);
  const ringCount = Math.max(1, Math.min(6, Math.round(params.ringCount ?? 3)));
  const colorRgb = params.colorRgb ?? DEFAULT_ACCENT_RGB;
  const coreColorRgb = params.coreColorRgb ?? WHITE_RGB;
  const baseLineW = params.lineWidthPx ?? Math.max(2, coreRadiusPx * 0.28);
  const softGlow = params.softGlow ?? true;
  const glowBlurPx = params.glowBlurPx ?? 18;

  ctx.save();
  ctx.globalAlpha *= opacity;

  // 1. Optional soft radial ambient beacon glow
  if (softGlow) {
    const glowR = maxRadiusPx * (0.48 + 0.14 * Math.sin(p * Math.PI));
    const glowGrad = ctx.createRadialGradient(params.x, params.y, 0, params.x, params.y, glowR);
    glowGrad.addColorStop(0, rgbaCss(lerpRgb(colorRgb, WHITE_RGB, 0.3), 0.42));
    glowGrad.addColorStop(0.45, rgbaCss(colorRgb, 0.18));
    glowGrad.addColorStop(1, rgbaCss(colorRgb, 0));
    ctx.beginPath();
    ctx.arc(params.x, params.y, glowR, 0, Math.PI * 2);
    ctx.fillStyle = glowGrad;
    ctx.fill();
  }

  // 2. Staggered expanding concentric radar/sonar pulse rings
  for (let i = 0; i < ringCount; i++) {
    const stagger = ringCount > 1 ? (i / ringCount) * 0.54 : 0;
    if (p <= stagger && i > 0) continue;
    const rp = clamp01((p - stagger) / Math.max(0.1, 1 - stagger));
    const fadeIn = i === 0 ? 0.35 + 0.65 * Math.min(1, rp / 0.12) : Math.min(1, rp / 0.14);
    const fadeOut = 1 - Math.pow(rp, 1.6);
    const ringAlpha = fadeIn * fadeOut * Math.max(0.42, 1 - i * 0.16);
    if (ringAlpha <= 0.005) continue;

    const r = coreRadiusPx + (maxRadiusPx - coreRadiusPx) * easeSonarWave(rp);
    const lw = Math.max(1, baseLineW * (1 - 0.42 * rp) * Math.max(0.55, 1 - i * 0.15));

    // Faint translucent radar wash inside leading ring
    if (i === 0) {
      ctx.beginPath();
      ctx.arc(params.x, params.y, r, 0, Math.PI * 2);
      ctx.fillStyle = rgbaCss(colorRgb, ringAlpha * 0.08);
      ctx.fill();
    }

    ctx.save();
    if (softGlow && glowBlurPx > 0) {
      ctx.shadowColor = rgbaCss(colorRgb, ringAlpha * 0.85);
      ctx.shadowBlur = glowBlurPx * (1 - 0.35 * rp);
      ctx.shadowOffsetX = 0;
      ctx.shadowOffsetY = 0;
    }
    ctx.beginPath();
    ctx.arc(params.x, params.y, r, 0, Math.PI * 2);
    ctx.strokeStyle = rgbaCss(colorRgb, ringAlpha * 0.94);
    ctx.lineWidth = lw;
    ctx.stroke();

    // Crisp hot inner highlight filament
    ctx.shadowBlur = 0;
    ctx.beginPath();
    ctx.arc(params.x, params.y, r, 0, Math.PI * 2);
    ctx.strokeStyle = rgbaCss(lerpRgb(colorRgb, WHITE_RGB, 0.55), ringAlpha * 0.68);
    ctx.lineWidth = Math.max(0.75, lw * 0.32);
    ctx.stroke();
    ctx.restore();
  }

  // 3. Clean radar beacon core dot with crisp collar ring
  const pulseScale = 1 + 0.08 * Math.sin(p * Math.PI * 2);
  const rCore = coreRadiusPx * pulseScale;

  ctx.save();
  if (softGlow && glowBlurPx > 0) {
    ctx.shadowColor = rgbaCss(colorRgb, 0.72);
    ctx.shadowBlur = Math.max(4, glowBlurPx * 0.65);
    ctx.shadowOffsetX = 0;
    ctx.shadowOffsetY = 0;
  }
  // Crisp white outer collar for clean separation on maps/dark UIs
  ctx.beginPath();
  ctx.arc(params.x, params.y, rCore * 1.24, 0, Math.PI * 2);
  ctx.fillStyle = rgbaCss(coreColorRgb, 0.96);
  ctx.fill();

  // Primary colored beacon body
  ctx.shadowBlur = 0;
  ctx.beginPath();
  ctx.arc(params.x, params.y, rCore * 0.88, 0, Math.PI * 2);
  ctx.fillStyle = rgbaCss(colorRgb, 0.98);
  ctx.fill();

  // Specular highlight dot
  ctx.beginPath();
  ctx.arc(params.x - rCore * 0.22, params.y - rCore * 0.22, rCore * 0.3, 0, Math.PI * 2);
  ctx.fillStyle = rgbaCss(WHITE_RGB, 0.78);
  ctx.fill();
  ctx.restore();

  ctx.restore();
}
