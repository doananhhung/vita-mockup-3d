/**
 * Brand-agnostic Canvas 2D interactive micro-FX and procedural/external motion assets.
 *
 * Exports:
 * - `renderTapRipple`: dual concentric translucent touch rings + soft core touch pulse
 * - `renderShockwaveRing`: crisp luminous expanding shockwave ring(s) with smooth falloff
 * - `renderMotionAsset`: procedural `"padlock"`, procedural `"shield_check"`, and `"external"` image/sequence frames
 */

export type MicroFxRgbTuple = readonly [number, number, number];
export type MotionAssetKind = "padlock" | "shield_check" | "external";

export interface MicroFxCanvasGradientLike {
  addColorStop(offset: number, color: string): void;
}

export interface MicroFxImageLike {
  readonly width: number;
  readonly height: number;
}

/**
 * Narrow minimal Canvas 2D context surface compatible with `@napi-rs/canvas`
 * `SKRSContext2D` and standard HTML5 Canvas2D contexts without runtime coupling.
 */
export interface MicroFxCanvasContext2DLike {
  fillStyle: string | MicroFxCanvasGradientLike | object;
  strokeStyle: string | MicroFxCanvasGradientLike | object;
  lineWidth: number;
  lineCap?: "butt" | "round" | "square";
  lineJoin?: "bevel" | "miter" | "round";
  font?: string;
  textAlign?: "left" | "center" | "right" | "start" | "end";
  textBaseline?: "top" | "middle" | "alphabetic" | "bottom" | "hanging" | "ideographic";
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
  arc(x: number, y: number, r: number, startAngle: number, endAngle: number, counterclockwise?: boolean): void;
  moveTo(x: number, y: number): void;
  lineTo(x: number, y: number): void;
  quadraticCurveTo(cpx: number, cpy: number, x: number, y: number): void;
  bezierCurveTo(cp1x: number, cp1y: number, cp2x: number, cp2y: number, x: number, y: number): void;
  closePath(): void;
  clip(): void;
  fill(): void;
  stroke(): void;
  createLinearGradient(x0: number, y0: number, x1: number, y1: number): MicroFxCanvasGradientLike;
  createRadialGradient(
    x0: number,
    y0: number,
    r0: number,
    x1: number,
    y1: number,
    r1: number,
  ): MicroFxCanvasGradientLike;
  fillText?(text: string, x: number, y: number): void;
  drawImage(image: MicroFxImageLike, dx: number, dy: number, dw: number, dh: number): void;
}

export interface TapRippleParams {
  x: number;
  y: number;
  progress: number;
  radiusPx?: number;
  colorRgb?: MicroFxRgbTuple;
  ringCount?: number;
  lineWidthPx?: number;
  opacity?: number;
}

export interface ShockwaveRingParams {
  x: number;
  y: number;
  progress: number;
  startRadiusPx?: number;
  endRadiusPx?: number;
  colorRgb?: MicroFxRgbTuple;
  ringCount?: number;
  lineWidthPx?: number;
  glowBlurPx?: number;
  opacity?: number;
}

export interface MotionAssetBaseParams {
  kind: MotionAssetKind;
  x: number;
  y: number;
  progress: number;
  sizePx?: number;
  scale?: number;
  rotationDeg?: number;
  opacity?: number;
  glowRgb?: MicroFxRgbTuple;
  glowOpacity?: number;
  glowBlurPx?: number;
}

export interface PadlockMotionAssetParams extends MotionAssetBaseParams {
  kind: "padlock";
  colorRgb?: MicroFxRgbTuple;
  bodyColorRgb?: MicroFxRgbTuple;
  shackleColorRgb?: MicroFxRgbTuple;
  accentRgb?: MicroFxRgbTuple;
  bodyOpacity?: number;
  triggerProgress?: number;
  openAngleDeg?: number;
  openLiftRatio?: number;
  iconGlyph?: string;
  emitShockwave?: boolean;
  shockwaveColorRgb?: MicroFxRgbTuple;
  shockwaveRadiusPx?: number;
}

export interface ShieldCheckMotionAssetParams extends MotionAssetBaseParams {
  kind: "shield_check";
  colorRgb?: MicroFxRgbTuple;
  accentRgb?: MicroFxRgbTuple;
  checkRgb?: MicroFxRgbTuple;
  sparkle?: boolean;
}

export interface ExternalMotionAssetParams extends MotionAssetBaseParams {
  kind: "external";
  image?: MicroFxImageLike;
  images?: readonly MicroFxImageLike[];
}

export type MotionAssetRenderParams =
  | PadlockMotionAssetParams
  | ShieldCheckMotionAssetParams
  | ExternalMotionAssetParams;

const WHITE_RGB: MicroFxRgbTuple = [255, 255, 255];
const DEFAULT_GLASS_BODY_RGB: MicroFxRgbTuple = [244, 248, 255];
const DEFAULT_SHACKLE_RGB: MicroFxRgbTuple = [226, 232, 240];
const DEFAULT_SHIELD_RGB: MicroFxRgbTuple = [34, 197, 94];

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

function easeOutQuart(t: number): number {
  const u = clamp01(t);
  const inv = 1 - u;
  return 1 - inv * inv * inv * inv;
}

function easeOutBack(t: number): number {
  const u = clamp01(t);
  const c1 = 1.70158;
  const c3 = c1 + 1;
  return 1 + c3 * Math.pow(u - 1, 3) + c1 * Math.pow(u - 1, 2);
}

function easeInOutCubic(t: number): number {
  const u = clamp01(t);
  return u < 0.5 ? 4 * u * u * u : 1 - Math.pow(-2 * u + 2, 3) / 2;
}

function lerpRgb(a: MicroFxRgbTuple, b: MicroFxRgbTuple, t: number): [number, number, number] {
  const u = clamp01(t);
  const inv = 1 - u;
  return [
    Math.round(a[0] * inv + b[0] * u),
    Math.round(a[1] * inv + b[1] * u),
    Math.round(a[2] * inv + b[2] * u),
  ];
}

function rgbaCss(rgb: MicroFxRgbTuple, alpha: number): string {
  const r = Math.round(clampRange(rgb[0], 0, 255));
  const g = Math.round(clampRange(rgb[1], 0, 255));
  const b = Math.round(clampRange(rgb[2], 0, 255));
  return `rgba(${r}, ${g}, ${b}, ${clamp01(alpha).toFixed(3)})`;
}

function assertFiniteCoords(x: number, y: number, progress: number, label: string): void {
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(progress)) {
    throw new Error(`${label} requires finite x, y, and progress values`);
  }
}

function drawRoundedRectPath(
  ctx: MicroFxCanvasContext2DLike,
  x: number,
  y: number,
  w: number,
  h: number,
  radius: number,
): void {
  const r = clampRange(radius, 0, Math.min(w, h) * 0.5);
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

/**
 * Renders dual (or N) concentric translucent touch rings plus a soft core touch pulse
 * centered at `(x, y)` driven by `progress` in `[0, 1]`.
 */
export function renderTapRipple(ctx: MicroFxCanvasContext2DLike, params: TapRippleParams): void {
  assertFiniteCoords(params.x, params.y, params.progress, "renderTapRipple");
  const rawOpacity = params.opacity ?? 0.9;
  const radiusPx = params.radiusPx ?? 64;
  const rawRingCount = params.ringCount ?? 2;
  const rawLineW = params.lineWidthPx ?? Math.max(2, radiusPx * 0.048);
  if (
    !Number.isFinite(rawOpacity) ||
    !Number.isFinite(radiusPx) ||
    !Number.isFinite(rawRingCount) ||
    !Number.isFinite(rawLineW)
  ) {
    throw new Error("renderTapRipple requires finite opacity, radiusPx, ringCount, and lineWidthPx");
  }
  const opacity = clamp01(rawOpacity);
  if (opacity <= 0 || radiusPx <= 0) return;

  const p = clamp01(params.progress);
  const color = params.colorRgb ?? WHITE_RGB;
  const ringCount = Math.max(1, Math.min(8, Math.round(rawRingCount)));
  const lineWidthPx = Math.max(0.5, rawLineW);

  ctx.save();
  ctx.globalAlpha *= opacity;

  // 1. Soft core touch pulse (present at initial touch-down, peaking early, fading cleanly).
  const coreEnvelope = p < 0.18 ? 0.5 + 0.5 * (p / 0.18) : Math.max(0, 1 - (p - 0.18) / 0.72);
  if (coreEnvelope > 0.005) {
    const coreRadius = radiusPx * (0.16 + 0.18 * easeOutCubic(Math.min(1, p * 1.5)));
    const coreAlpha = coreEnvelope * 0.55;
    const coreGrad = ctx.createRadialGradient(
      params.x,
      params.y,
      0,
      params.x,
      params.y,
      coreRadius * 1.45,
    );
    coreGrad.addColorStop(0, rgbaCss(lerpRgb(color, WHITE_RGB, 0.35), coreAlpha));
    coreGrad.addColorStop(0.52, rgbaCss(color, coreAlpha * 0.38));
    coreGrad.addColorStop(1, rgbaCss(color, 0));
    ctx.beginPath();
    ctx.arc(params.x, params.y, coreRadius * 1.45, 0, Math.PI * 2);
    ctx.fillStyle = coreGrad;
    ctx.fill();

    // Crisp inner touch contact point
    ctx.beginPath();
    ctx.arc(params.x, params.y, coreRadius * 0.38, 0, Math.PI * 2);
    ctx.fillStyle = rgbaCss(lerpRgb(color, WHITE_RGB, 0.45), coreAlpha * 0.9);
    ctx.fill();
  }

  // 2. Concentric translucent expanding touch rings.
  for (let i = 0; i < ringCount; i++) {
    const stagger = ringCount > 1 ? (i / ringCount) * 0.24 : 0;
    const rp = clamp01((p - stagger) / Math.max(0.05, 1 - stagger));
    const fadeIn = i === 0 ? 0.35 + 0.65 * Math.min(1, rp / 0.12) : Math.min(1, rp / 0.12);
    const fadeOut = Math.pow(1 - rp, 1.35);
    const attenuation = Math.max(0.35, 1 - i * 0.18);
    const ringAlpha = fadeIn * fadeOut * attenuation;
    if (ringAlpha <= 0.004) continue;

    const minR = radiusPx * (0.18 + i * 0.04);
    const maxR = radiusPx * Math.max(0.5, 1 - i * 0.14);
    const r = minR + (maxR - minR) * easeOutCubic(rp);

    // Subtle translucent ring fill for tactile glass touch feel
    if (i === 0) {
      ctx.beginPath();
      ctx.arc(params.x, params.y, r, 0, Math.PI * 2);
      ctx.fillStyle = rgbaCss(color, ringAlpha * 0.12);
      ctx.fill();
    }

    ctx.beginPath();
    ctx.arc(params.x, params.y, r, 0, Math.PI * 2);
    ctx.strokeStyle = rgbaCss(color, ringAlpha * 0.92);
    ctx.lineWidth = Math.max(1, lineWidthPx * (1 - 0.38 * rp) * (1 - i * 0.16));
    ctx.stroke();
  }

  ctx.restore();
}

/**
 * Renders crisp luminous expanding shockwave ring(s) with smooth easing and alpha falloff.
 */
export function renderShockwaveRing(ctx: MicroFxCanvasContext2DLike, params: ShockwaveRingParams): void {
  assertFiniteCoords(params.x, params.y, params.progress, "renderShockwaveRing");
  const rawOpacity = params.opacity ?? 0.95;
  const rawStartR = params.startRadiusPx ?? 16;
  const endRadiusPx = params.endRadiusPx ?? 180;
  const rawRingCount = params.ringCount ?? 2;
  const rawLineW = params.lineWidthPx ?? 4;
  const rawGlowBlur = params.glowBlurPx ?? 16;
  if (
    !Number.isFinite(rawOpacity) ||
    !Number.isFinite(rawStartR) ||
    !Number.isFinite(endRadiusPx) ||
    !Number.isFinite(rawRingCount) ||
    !Number.isFinite(rawLineW) ||
    !Number.isFinite(rawGlowBlur)
  ) {
    throw new Error(
      "renderShockwaveRing requires finite opacity, startRadiusPx, endRadiusPx, ringCount, lineWidthPx, and glowBlurPx",
    );
  }
  const opacity = clamp01(rawOpacity);
  const startRadiusPx = Math.max(0, rawStartR);
  if (opacity <= 0 || endRadiusPx <= 0) return;

  const p = clamp01(params.progress);
  const color = params.colorRgb ?? WHITE_RGB;
  const ringCount = Math.max(1, Math.min(8, Math.round(rawRingCount)));
  const baseLineW = Math.max(0.5, rawLineW);
  const glowBlurPx = Math.max(0, rawGlowBlur);

  ctx.save();
  ctx.globalAlpha *= opacity;

  for (let i = 0; i < ringCount; i++) {
    const delay = ringCount > 1 ? (i / Math.max(1, ringCount - 1)) * 0.18 : 0;
    const rp = clamp01((p - delay) / Math.max(0.05, 1 - delay));
    const fadeIn = i === 0 ? 0.3 + 0.7 * Math.min(1, rp / 0.1) : Math.min(1, rp / 0.12);
    const fadeOut = Math.pow(1 - rp, 1.55);
    const ringAlpha = fadeIn * fadeOut * Math.max(0.35, 1 - i * 0.24);
    if (ringAlpha <= 0.004) continue;

    const r = startRadiusPx + (endRadiusPx - startRadiusPx) * easeOutQuart(rp);
    if (r <= 0.5) continue;

    const lw = Math.max(1, baseLineW * (1 - 0.52 * rp) * Math.max(0.45, 1 - i * 0.24));

    // Trailing luminous radial halo band on primary shockwave
    if (i === 0 && r > 4) {
      const innerR = Math.max(0, r * 0.76);
      const haloGrad = ctx.createRadialGradient(params.x, params.y, innerR, params.x, params.y, r);
      haloGrad.addColorStop(0, rgbaCss(color, 0));
      haloGrad.addColorStop(0.78, rgbaCss(color, ringAlpha * 0.16));
      haloGrad.addColorStop(1, rgbaCss(lerpRgb(color, WHITE_RGB, 0.4), ringAlpha * 0.28));
      ctx.beginPath();
      ctx.arc(params.x, params.y, r, 0, Math.PI * 2);
      ctx.fillStyle = haloGrad;
      ctx.fill();
    }

    // Outer luminous stroke with glow
    ctx.save();
    if (glowBlurPx > 0) {
      ctx.shadowColor = rgbaCss(color, ringAlpha * 0.95);
      ctx.shadowBlur = glowBlurPx * (1 - 0.3 * rp);
      ctx.shadowOffsetX = 0;
      ctx.shadowOffsetY = 0;
    }
    ctx.beginPath();
    ctx.arc(params.x, params.y, r, 0, Math.PI * 2);
    ctx.strokeStyle = rgbaCss(color, ringAlpha);
    ctx.lineWidth = lw;
    ctx.stroke();

    // Hot luminous inner filament highlight
    ctx.shadowBlur = 0;
    ctx.beginPath();
    ctx.arc(params.x, params.y, r, 0, Math.PI * 2);
    ctx.strokeStyle = rgbaCss(lerpRgb(color, WHITE_RGB, 0.6), ringAlpha * 0.8);
    ctx.lineWidth = Math.max(0.75, lw * 0.38);
    ctx.stroke();
    ctx.restore();
  }

  ctx.restore();
}

function drawFourPointSparkle(
  ctx: MicroFxCanvasContext2DLike,
  cx: number,
  cy: number,
  radius: number,
  colorRgb: MicroFxRgbTuple,
  alpha: number,
): void {
  if (radius <= 0.5 || alpha <= 0.005) return;
  const ctrl = radius * 0.14;
  ctx.save();
  ctx.beginPath();
  ctx.moveTo(cx, cy - radius);
  ctx.quadraticCurveTo(cx + ctrl, cy - ctrl, cx + radius, cy);
  ctx.quadraticCurveTo(cx + ctrl, cy + ctrl, cx, cy + radius);
  ctx.quadraticCurveTo(cx - ctrl, cy + ctrl, cx - radius, cy);
  ctx.quadraticCurveTo(cx - ctrl, cy - ctrl, cx, cy - radius);
  ctx.closePath();
  ctx.fillStyle = rgbaCss(colorRgb, alpha);
  ctx.fill();
  ctx.restore();
}

function renderPadlockAsset(ctx: MicroFxCanvasContext2DLike, params: PadlockMotionAssetParams): void {
  const s = Math.max(12, params.sizePx ?? 140);
  const p = clamp01(params.progress);
  const trigger = clampRange(params.triggerProgress ?? 0.5, 0.08, 0.92);
  const lockStart = Math.max(0, trigger - 0.22);
  const lockEnd = Math.min(1, trigger + 0.14);
  const rawCloseT =
    p <= lockStart ? 0 : p >= lockEnd ? 1 : (p - lockStart) / Math.max(1e-4, lockEnd - lockStart);
  const closeT = easeInOutCubic(rawCloseT);
  const openFactor = 1 - closeT;

  const bodyRgb = params.bodyColorRgb ?? params.colorRgb ?? DEFAULT_GLASS_BODY_RGB;
  const shackleRgb = params.shackleColorRgb ?? DEFAULT_SHACKLE_RGB;
  const accentRgb = params.accentRgb ?? params.glowRgb ?? WHITE_RGB;
  const bodyOpacity = clampRange(params.bodyOpacity ?? 0.42, 0.12, 1);
  const openAngleRad = ((params.openAngleDeg ?? 26) * Math.PI) / 180;
  const openLiftRatio = clampRange(params.openLiftRatio ?? 0.18, 0, 0.8);

  const bodyW = s * 0.68;
  const bodyH = s * 0.54;
  const bodyR = s * 0.14;
  const bodyX = -bodyW * 0.5;
  const bodyY = -bodyH * 0.16;
  const bodyCenterY = bodyY + bodyH * 0.5;

  // 1. Optional shockwave burst emitted right at lock closure.
  if (params.emitShockwave && p > lockEnd - 0.04) {
    const swP = clamp01((p - (lockEnd - 0.04)) / Math.max(0.12, 1 - (lockEnd - 0.04)));
    if (swP > 0 && swP < 1) {
      renderShockwaveRing(ctx, {
        x: 0,
        y: bodyCenterY,
        progress: swP,
        startRadiusPx: s * 0.36,
        endRadiusPx: params.shockwaveRadiusPx ?? s * 1.18,
        colorRgb: params.shockwaveColorRgb ?? params.glowRgb ?? accentRgb,
        ringCount: 2,
        lineWidthPx: Math.max(2, s * 0.032),
        glowBlurPx: params.glowBlurPx ?? s * 0.14,
        opacity: 0.9,
      });
    }
  }

  // 2. Optional ambient outer glow behind the frosted padlock.
  if (params.glowRgb) {
    const glowOp = clamp01(params.glowOpacity ?? 0.45) * (0.72 + 0.28 * closeT);
    const glowBlur = Math.max(4, params.glowBlurPx ?? s * 0.22);
    const glowR = s * 0.62 + glowBlur;
    const glowGrad = ctx.createRadialGradient(0, bodyCenterY, s * 0.08, 0, bodyCenterY, glowR);
    glowGrad.addColorStop(0, rgbaCss(params.glowRgb, glowOp));
    glowGrad.addColorStop(0.55, rgbaCss(params.glowRgb, glowOp * 0.35));
    glowGrad.addColorStop(1, rgbaCss(params.glowRgb, 0));
    ctx.beginPath();
    ctx.arc(0, bodyCenterY, glowR, 0, Math.PI * 2);
    ctx.fillStyle = glowGrad;
    ctx.fill();
  }

  // Subtle tactile settle scale when shackle snaps shut.
  let settleScale = 1;
  if (p > lockEnd && p < Math.min(1, lockEnd + 0.22)) {
    const settleT = (p - lockEnd) / 0.22;
    settleScale = 1 + 0.035 * Math.sin(settleT * Math.PI) * (1 - settleT);
  }
  ctx.save();
  if (settleScale !== 1) ctx.scale(settleScale, settleScale);

  // 3. Smooth metallic/glass shackle drawn behind body sockets.
  const shackleR = bodyW * 0.29;
  const shackleStroke = Math.max(3, s * 0.092);
  const shackleArcY = bodyY - s * 0.1;
  const hingeX = shackleR;
  const hingeY = bodyY + s * 0.03;

  ctx.save();
  ctx.translate(hingeX, hingeY - openFactor * bodyH * openLiftRatio);
  ctx.rotate(openFactor * openAngleRad);
  ctx.translate(-hingeX, -hingeY);

  const shackleGrad = ctx.createLinearGradient(-shackleR, shackleArcY - shackleR, shackleR, bodyY + s * 0.08);
  shackleGrad.addColorStop(0, rgbaCss(lerpRgb(shackleRgb, WHITE_RGB, 0.55), 0.96));
  shackleGrad.addColorStop(0.45, rgbaCss(shackleRgb, 0.92));
  shackleGrad.addColorStop(1, rgbaCss(lerpRgb(shackleRgb, [100, 116, 139], 0.35), 0.94));

  const traceShacklePath = (): void => {
    ctx.beginPath();
    ctx.moveTo(-shackleR, bodyY + s * 0.05);
    ctx.lineTo(-shackleR, shackleArcY);
    ctx.arc(0, shackleArcY, shackleR, Math.PI, 0, false);
    ctx.lineTo(shackleR, bodyY + s * 0.15);
  };

  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.shadowColor = "rgba(8, 15, 28, 0.24)";
  ctx.shadowBlur = Math.max(2, s * 0.05);
  ctx.shadowOffsetX = 0;
  ctx.shadowOffsetY = Math.max(1, s * 0.02);
  traceShacklePath();
  ctx.strokeStyle = shackleGrad;
  ctx.lineWidth = shackleStroke;
  ctx.stroke();

  // Specular metallic/glass highlight thread along shackle ridge
  ctx.shadowBlur = 0;
  ctx.shadowOffsetY = 0;
  traceShacklePath();
  ctx.strokeStyle = "rgba(255, 255, 255, 0.62)";
  ctx.lineWidth = Math.max(1, shackleStroke * 0.28);
  ctx.stroke();
  ctx.restore();

  // 4. Frosted translucent glassmorphic rounded padlock body.
  ctx.save();
  ctx.shadowColor = params.glowRgb
    ? rgbaCss(params.glowRgb, clamp01(params.glowOpacity ?? 0.35) * 0.75)
    : "rgba(8, 15, 28, 0.24)";
  ctx.shadowBlur = Math.max(4, params.glowBlurPx ?? s * 0.14);
  ctx.shadowOffsetX = 0;
  ctx.shadowOffsetY = Math.max(2, s * 0.04);

  drawRoundedRectPath(ctx, bodyX, bodyY, bodyW, bodyH, bodyR);
  const bodyGrad = ctx.createLinearGradient(bodyX, bodyY, bodyX + bodyW, bodyY + bodyH);
  bodyGrad.addColorStop(0, rgbaCss(lerpRgb(bodyRgb, WHITE_RGB, 0.45), Math.min(1, bodyOpacity + 0.18)));
  bodyGrad.addColorStop(0.55, rgbaCss(bodyRgb, bodyOpacity));
  bodyGrad.addColorStop(1, rgbaCss(lerpRgb(bodyRgb, [148, 163, 184], 0.25), Math.min(1, bodyOpacity + 0.08)));
  ctx.fillStyle = bodyGrad;
  ctx.fill();
  ctx.restore();

  // Frosted specular top-sheen inside clipped body
  ctx.save();
  drawRoundedRectPath(ctx, bodyX, bodyY, bodyW, bodyH, bodyR);
  ctx.clip();
  const sheenGrad = ctx.createLinearGradient(bodyX, bodyY, bodyX + bodyW * 0.65, bodyY + bodyH * 0.62);
  sheenGrad.addColorStop(0, "rgba(255, 255, 255, 0.42)");
  sheenGrad.addColorStop(0.45, "rgba(255, 255, 255, 0.12)");
  sheenGrad.addColorStop(1, "rgba(255, 255, 255, 0)");
  ctx.beginPath();
  ctx.moveTo(bodyX, bodyY);
  ctx.lineTo(bodyX + bodyW, bodyY);
  ctx.lineTo(bodyX + bodyW, bodyY + bodyH * 0.44);
  ctx.quadraticCurveTo(bodyX + bodyW * 0.5, bodyY + bodyH * 0.58, bodyX, bodyY + bodyH * 0.36);
  ctx.closePath();
  ctx.fillStyle = sheenGrad;
  ctx.fill();
  ctx.restore();

  // Glassmorphic beveled rim border
  const rimGrad = ctx.createLinearGradient(bodyX, bodyY, bodyX + bodyW, bodyY + bodyH);
  rimGrad.addColorStop(0, "rgba(255, 255, 255, 0.82)");
  rimGrad.addColorStop(0.5, rgbaCss(accentRgb, 0.42 + 0.25 * closeT));
  rimGrad.addColorStop(1, "rgba(255, 255, 255, 0.26)");
  drawRoundedRectPath(ctx, bodyX, bodyY, bodyW, bodyH, bodyR);
  ctx.strokeStyle = rimGrad;
  ctx.lineWidth = Math.max(1.5, s * 0.022);
  ctx.stroke();

  // 5. Optional centered icon glyph or clean geometric keyhole.
  if (params.iconGlyph && params.iconGlyph.trim() !== "" && ctx.fillText) {
    ctx.save();
    ctx.font = `700 ${Math.max(10, Math.round(bodyH * 0.46))}px "Inter", "Segoe UI", Arial, sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillStyle = rgbaCss(accentRgb, 0.94);
    ctx.fillText(params.iconGlyph, 0, bodyCenterY + s * 0.01);
    ctx.restore();
  } else {
    const holeR = s * 0.066;
    const holeY = bodyCenterY - s * 0.036;
    const slotTopW = holeR * 0.62;
    const slotBotW = holeR * 0.92;
    const slotBotY = bodyCenterY + s * 0.12;
    const keyholeFill = lerpRgb(accentRgb, [30, 41, 59], 0.35 * (1 - closeT));

    ctx.save();
    if (closeT > 0.5 && params.glowRgb) {
      ctx.shadowColor = rgbaCss(params.glowRgb, 0.75 * closeT);
      ctx.shadowBlur = Math.max(2, s * 0.08);
    }
    ctx.beginPath();
    ctx.arc(0, holeY, holeR, 0, Math.PI * 2);
    ctx.fillStyle = rgbaCss(keyholeFill, 0.9);
    ctx.fill();

    ctx.beginPath();
    ctx.moveTo(-slotTopW, holeY + holeR * 0.45);
    ctx.lineTo(slotTopW, holeY + holeR * 0.45);
    ctx.lineTo(slotBotW, slotBotY);
    ctx.quadraticCurveTo(0, slotBotY + s * 0.022, -slotBotW, slotBotY);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }

  ctx.restore();
}

function traceShieldPath(ctx: MicroFxCanvasContext2DLike, s: number): void {
  const w = s * 0.4;
  const yTop = -s * 0.46;
  const yShoulder = -s * 0.29;
  const yBot = s * 0.48;
  ctx.beginPath();
  ctx.moveTo(0, yTop);
  ctx.bezierCurveTo(w * 0.34, yTop, w * 0.74, yShoulder - s * 0.05, w, yShoulder);
  ctx.bezierCurveTo(w, s * 0.14, w * 0.58, s * 0.38, 0, yBot);
  ctx.bezierCurveTo(-w * 0.58, s * 0.38, -w, s * 0.14, -w, yShoulder);
  ctx.bezierCurveTo(-w * 0.74, yShoulder - s * 0.05, -w * 0.34, yTop, 0, yTop);
  ctx.closePath();
}

function renderShieldCheckAsset(ctx: MicroFxCanvasContext2DLike, params: ShieldCheckMotionAssetParams): void {
  const s = Math.max(12, params.sizePx ?? 140);
  const p = clamp01(params.progress);
  const baseRgb = params.colorRgb ?? DEFAULT_SHIELD_RGB;
  const accentRgb = params.accentRgb ?? lerpRgb(baseRgb, WHITE_RGB, 0.28);
  const checkRgb = params.checkRgb ?? WHITE_RGB;
  const sparkleEnabled = params.sparkle ?? false;

  const enterT = easeOutBack(clamp01(p / 0.42));
  const shieldScale = 0.68 + 0.32 * enterT;
  const checkT = easeOutCubic(clamp01((p - 0.2) / 0.48));

  // Optional outer glow
  if (params.glowRgb) {
    const glowOp = clamp01(params.glowOpacity ?? 0.4);
    const glowBlur = Math.max(4, params.glowBlurPx ?? s * 0.2);
    const glowR = s * 0.58 + glowBlur;
    const glowGrad = ctx.createRadialGradient(0, 0, s * 0.06, 0, 0, glowR);
    glowGrad.addColorStop(0, rgbaCss(params.glowRgb, glowOp));
    glowGrad.addColorStop(0.6, rgbaCss(params.glowRgb, glowOp * 0.3));
    glowGrad.addColorStop(1, rgbaCss(params.glowRgb, 0));
    ctx.beginPath();
    ctx.arc(0, 0, glowR, 0, Math.PI * 2);
    ctx.fillStyle = glowGrad;
    ctx.fill();
  }

  // 1. Gradient shield silhouette
  ctx.save();
  ctx.scale(shieldScale, shieldScale);

  const grad = ctx.createLinearGradient(-s * 0.38, -s * 0.46, s * 0.38, s * 0.48);
  grad.addColorStop(0, rgbaCss(accentRgb, 1));
  grad.addColorStop(0.55, rgbaCss(baseRgb, 1));
  grad.addColorStop(1, rgbaCss(lerpRgb(baseRgb, [15, 23, 42], 0.26), 1));

  ctx.save();
  ctx.shadowColor = params.glowRgb
    ? rgbaCss(params.glowRgb, clamp01(params.glowOpacity ?? 0.4))
    : "rgba(8, 15, 28, 0.24)";
  ctx.shadowBlur = Math.max(4, params.glowBlurPx ?? s * 0.14);
  ctx.shadowOffsetX = 0;
  ctx.shadowOffsetY = Math.max(2, s * 0.04);
  traceShieldPath(ctx, s);
  ctx.fillStyle = grad;
  ctx.fill();
  ctx.restore();

  // Inner specular bevel stroke
  ctx.save();
  ctx.scale(0.91, 0.91);
  traceShieldPath(ctx, s);
  ctx.strokeStyle = "rgba(255, 255, 255, 0.3)";
  ctx.lineWidth = Math.max(1, s * 0.018);
  ctx.stroke();
  ctx.restore();

  // Crisp outer rim
  traceShieldPath(ctx, s);
  ctx.strokeStyle = "rgba(255, 255, 255, 0.52)";
  ctx.lineWidth = Math.max(1.5, s * 0.022);
  ctx.stroke();

  // 2. Animated anti-aliased checkmark stroke
  if (checkT > 0.005) {
    const ax = -s * 0.175;
    const ay = s * 0.01;
    const bx = -s * 0.045;
    const by = s * 0.14;
    const cx = s * 0.195;
    const cy = -s * 0.125;
    const len1 = Math.hypot(bx - ax, by - ay);
    const len2 = Math.hypot(cx - bx, cy - by);
    const drawLen = checkT * (len1 + len2);

    ctx.save();
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.strokeStyle = rgbaCss(checkRgb, 1);
    ctx.lineWidth = Math.max(2.5, s * 0.088);
    ctx.shadowColor = "rgba(8, 15, 28, 0.18)";
    ctx.shadowBlur = Math.max(1, s * 0.03);
    ctx.shadowOffsetX = 0;
    ctx.shadowOffsetY = Math.max(1, s * 0.015);
    ctx.beginPath();
    ctx.moveTo(ax, ay);
    if (drawLen <= len1) {
      const segT = drawLen / len1;
      ctx.lineTo(ax + (bx - ax) * segT, ay + (by - ay) * segT);
    } else {
      ctx.lineTo(bx, by);
      const segT = clamp01((drawLen - len1) / len2);
      ctx.lineTo(bx + (cx - bx) * segT, by + (cy - by) * segT);
    }
    ctx.stroke();
    ctx.restore();
  }
  ctx.restore();

  // 3. Optional 4-point sparkle burst around the shield perimeter
  if (sparkleEnabled && p > 0.45) {
    const spT = clamp01((p - 0.45) / 0.55);
    const spEased = easeOutCubic(spT);
    const spAlpha = 0.85 * Math.min(1, spT * 2.2) * (1 - 0.15 * spT);
    const spSizeFactor = spT < 0.55 ? easeOutBack(spT / 0.55) : 1 - 0.12 * ((spT - 0.55) / 0.45);
    const sparkleColor = lerpRgb(accentRgb, WHITE_RGB, 0.72);
    const burstPoints: ReadonlyArray<readonly [number, number, number]> = [
      [0.44, -0.36, 0.125],
      [-0.45, -0.24, 0.095],
      [0.39, 0.31, 0.085],
      [-0.35, 0.34, 0.07],
    ];
    for (let i = 0; i < burstPoints.length; i++) {
      const [ox, oy, rFrac] = burstPoints[i]!;
      const drift = 0.78 + 0.28 * spEased;
      drawFourPointSparkle(
        ctx,
        ox * s * drift,
        oy * s * drift,
        Math.max(2, s * rFrac * spSizeFactor),
        sparkleColor,
        spAlpha,
      );
    }
  }
}

/**
 * Selects the deterministic frame index in `[0, frameCount - 1]` for an `"external"`
 * motion asset sequence using `Math.floor(clamp01(progress) * (frameCount - 1))`.
 */
export function selectMotionAssetFrameIndex(progress: number, frameCount: number): number {
  if (!Number.isFinite(frameCount) || frameCount <= 1) return 0;
  const maxIdx = Math.floor(frameCount) - 1;
  return Math.min(maxIdx, Math.max(0, Math.floor(clamp01(progress) * maxIdx)));
}

function renderExternalAsset(ctx: MicroFxCanvasContext2DLike, params: ExternalMotionAssetParams): boolean {
  let frame: MicroFxImageLike | undefined;
  if (params.images && params.images.length > 0) {
    const idx = selectMotionAssetFrameIndex(params.progress, params.images.length);
    frame = params.images[idx];
  } else {
    frame = params.image;
  }
  if (!frame || frame.width <= 0 || frame.height <= 0) return false;

  let drawW = frame.width;
  let drawH = frame.height;
  if (params.sizePx !== undefined) {
    if (!Number.isFinite(params.sizePx) || params.sizePx <= 0) return false;
    const aspect = frame.width / frame.height;
    if (aspect >= 1) {
      drawW = params.sizePx;
      drawH = params.sizePx / aspect;
    } else {
      drawH = params.sizePx;
      drawW = params.sizePx * aspect;
    }
  }

  ctx.save();
  if (params.glowRgb) {
    const glowBlur = Math.max(0, params.glowBlurPx ?? Math.max(drawW, drawH) * 0.16);
    if (glowBlur > 0) {
      ctx.shadowColor = rgbaCss(params.glowRgb, clamp01(params.glowOpacity ?? 0.65));
      ctx.shadowBlur = glowBlur;
      ctx.shadowOffsetX = 0;
      ctx.shadowOffsetY = 0;
    }
  }
  ctx.drawImage(frame, -drawW * 0.5, -drawH * 0.5, drawW, drawH);
  ctx.restore();
  return true;
}

/**
 * Renders a composable motion asset (`"padlock"`, `"shield_check"`, or `"external"`)
 * centered at `(x, y)` with scale, rotation, opacity, and optional glow.
 */
export function renderMotionAsset(ctx: MicroFxCanvasContext2DLike, params: MotionAssetRenderParams): boolean {
  assertFiniteCoords(params.x, params.y, params.progress, "renderMotionAsset");
  const rawOpacity = params.opacity ?? 1;
  const scale = params.scale ?? 1;
  const rotationDeg = params.rotationDeg ?? 0;
  if (!Number.isFinite(rawOpacity) || !Number.isFinite(scale) || !Number.isFinite(rotationDeg)) {
    throw new Error("renderMotionAsset requires finite opacity, scale, and rotationDeg");
  }
  if (params.sizePx !== undefined && !Number.isFinite(params.sizePx)) {
    throw new Error(`renderMotionAsset requires finite sizePx, got ${String(params.sizePx)}`);
  }
  const opacity = clamp01(rawOpacity);
  if (opacity <= 0 || scale <= 0 || (params.sizePx !== undefined && params.sizePx <= 0)) return false;

  ctx.save();
  ctx.globalAlpha *= opacity;
  ctx.translate(params.x, params.y);
  if (Math.abs(rotationDeg) > 1e-6) {
    ctx.rotate((rotationDeg * Math.PI) / 180);
  }
  if (Math.abs(scale - 1) > 1e-6) {
    ctx.scale(scale, scale);
  }

  let rendered = true;
  if (params.kind === "padlock") {
    renderPadlockAsset(ctx, params);
  } else if (params.kind === "shield_check") {
    renderShieldCheckAsset(ctx, params);
  } else {
    rendered = renderExternalAsset(ctx, params);
  }

  ctx.restore();
  return rendered;
}
