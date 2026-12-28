import { createRequire } from "node:module";
import path from "node:path";
import {
  blendExtraTransitionRgb24,
  EXTRA_TRANSITION_TYPES,
  isExtraTransitionType,
  renderExtraTransitionFrame,
  type ExtraRgbTuple,
  type ExtraTransitionConfig,
  type ExtraTransitionDirection,
  type ExtraTransitionType,
} from "./transitions-extra.js";

export {
  blendExtraTransitionRgb24,
  EXTRA_TRANSITION_TYPES,
  isExtraTransitionType,
  renderExtraTransitionFrame,
  type ExtraRgbTuple,
  type ExtraTransitionConfig,
  type ExtraTransitionDirection,
  type ExtraTransitionType,
};

export const CUSTOM_TRANSITION_TYPES = [
  "shape_portal",
  "circle_iris_out",
  "circle_iris_in",
  "whip_zoom",
  "whip_pan",
] as const;

export type CustomTransitionType = (typeof CUSTOM_TRANSITION_TYPES)[number];

export interface CustomTransitionConfig {
  type: CustomTransitionType;
  shape?: "shield" | "circle" | "squircle" | "pill";
  svgPath?: string;
  colorRgb?: [number, number, number];
  accentRgb?: [number, number, number];
  centerX?: number;
  centerY?: number;
  direction?: "left" | "right" | "up" | "down";
  iconStyle?: "none" | "check" | "sparkle_check";
  portalStyle?: "clean_cutout" | "framed";
  ringWidthPx?: number;
}

interface CanvasGradientLike {
  addColorStop(offset: number, color: string): void;
}

interface CanvasContext2DLike {
  fillStyle: string | CanvasGradientLike;
  strokeStyle: string;
  lineWidth: number;
  lineCap: "butt" | "round" | "square";
  lineJoin: "miter" | "round" | "bevel";
  globalAlpha: number;
  globalCompositeOperation: string;
  createLinearGradient(x0: number, y0: number, x1: number, y1: number): CanvasGradientLike;
  clearRect(x: number, y: number, w: number, h: number): void;
  save(): void;
  restore(): void;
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
  bezierCurveTo(
    cp1x: number,
    cp1y: number,
    cp2x: number,
    cp2y: number,
    x: number,
    y: number,
  ): void;
  quadraticCurveTo(cpx: number, cpy: number, x: number, y: number): void;
  closePath(): void;
  fill(): void;
  stroke(): void;
  getImageData(sx: number, sy: number, sw: number, sh: number): { data: Uint8ClampedArray };
}

interface CanvasInstanceLike {
  getContext(kind: "2d"): CanvasContext2DLike;
}

interface CanvasModuleLike {
  createCanvas(width: number, height: number): CanvasInstanceLike;
}

interface CachedSurface {
  readonly width: number;
  readonly height: number;
  readonly maskCtx: CanvasContext2DLike;
  overlayCtx: CanvasContext2DLike | null;
}

const MAX_CACHED_SURFACES = 8;
const surfaceCache = new Map<string, CachedSurface>();
let cachedCanvasMod: CanvasModuleLike | null | undefined;

export function isCustomTransitionType(value: unknown): value is CustomTransitionType {
  return (
    typeof value === "string" &&
    (CUSTOM_TRANSITION_TYPES as readonly string[]).includes(value)
  );
}

function isCanvasModule(candidate: unknown): candidate is CanvasModuleLike {
  if (typeof candidate !== "object" || candidate === null) return false;
  const record = candidate as Record<string, unknown>;
  return typeof record.createCanvas === "function";
}

function tryRequireFromPaths(req: NodeRequire, dirs: string[]): CanvasModuleLike | null {
  for (const dir of dirs) {
    if (!dir) continue;
    try {
      const resolved = req.resolve("@napi-rs/canvas", { paths: [dir] });
      const loaded: unknown = req(resolved);
      if (isCanvasModule(loaded)) return loaded;
    } catch {
      // Try next search root.
    }
  }
  return null;
}

function requireCanvasModuleSync(): CanvasModuleLike {
  if (cachedCanvasMod !== undefined) {
    if (!cachedCanvasMod) {
      throw new Error(
        "@napi-rs/canvas is required for shape_portal custom transitions. Install @napi-rs/canvas or ensure NODE_PATH includes it.",
      );
    }
    return cachedCanvasMod;
  }
  const req = createRequire(import.meta.url);
  try {
    const direct: unknown = req("@napi-rs/canvas");
    if (isCanvasModule(direct)) {
      cachedCanvasMod = direct;
      return direct;
    }
  } catch {
    // Fall through to NODE_PATH / Sandbox global lookup.
  }
  const envPaths = (process.env.NODE_PATH ?? "").split(path.delimiter).filter(Boolean);
  const searchDirs = [...envPaths, "/usr/local/lib/node_modules", process.cwd()];
  const found = tryRequireFromPaths(req, searchDirs);
  cachedCanvasMod = found;
  if (!found) {
    throw new Error(
      "@napi-rs/canvas is required for shape_portal custom transitions. Install @napi-rs/canvas or ensure NODE_PATH includes it.",
    );
  }
  return found;
}

function getCachedSurface(width: number, height: number, needOverlay: boolean): CachedSurface {
  const mod = requireCanvasModuleSync();
  const key = `${width}x${height}`;
  let entry = surfaceCache.get(key);
  if (!entry) {
    if (surfaceCache.size >= MAX_CACHED_SURFACES) {
      const oldestKey = surfaceCache.keys().next().value;
      if (oldestKey !== undefined) surfaceCache.delete(oldestKey);
    }
    entry = {
      width,
      height,
      maskCtx: mod.createCanvas(width, height).getContext("2d"),
      overlayCtx: null,
    };
    surfaceCache.set(key, entry);
  }
  if (needOverlay && !entry.overlayCtx) {
    entry.overlayCtx = mod.createCanvas(width, height).getContext("2d");
  }
  return entry;
}

function clamp01(value: number): number {
  if (value <= 0) return 0;
  if (value >= 1) return 1;
  return value;
}

function clampByte(value: number): number {
  if (!Number.isFinite(value)) return 0;
  if (value <= 0) return 0;
  if (value >= 255) return 255;
  return Math.round(value);
}

function formatRgb(rgb: [number, number, number]): string {
  return `rgb(${clampByte(rgb[0])}, ${clampByte(rgb[1])}, ${clampByte(rgb[2])})`;
}

function lerpRgb(
  a: [number, number, number],
  b: [number, number, number],
  t: number,
): [number, number, number] {
  const c = clamp01(t);
  return [
    a[0] + (b[0] - a[0]) * c,
    a[1] + (b[1] - a[1]) * c,
    a[2] + (b[2] - a[2]) * c,
  ];
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  if (edge0 === edge1) return x < edge0 ? 0 : 1;
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

function easeOutCubic(t: number): number {
  const c = clamp01(t);
  return 1 - (1 - c) ** 3;
}

function easeInCubic(t: number): number {
  const c = clamp01(t);
  return c * c * c;
}

function easeInOutCubic(t: number): number {
  const c = clamp01(t);
  return c < 0.5 ? 4 * c * c * c : 1 - ((-2 * c + 2) ** 3) / 2;
}

function easeOutQuart(t: number): number {
  const c = clamp01(t);
  return 1 - (1 - c) ** 4;
}

function easeInOutQuart(t: number): number {
  const c = clamp01(t);
  return c < 0.5 ? 8 * c * c * c * c : 1 - 8 * (1 - c) ** 4;
}

function easeInOutQuartVelocityNorm(t: number): number {
  const c = clamp01(t);
  const rawDeriv = c < 0.5 ? 32 * c * c * c : 32 * (1 - c) ** 3;
  return clamp01(rawDeriv / 4);
}

/** Exponential zoom ramp in [0, 1] giving perceptually constant approach speed. */
function expZoomRamp(t: number, k: number): number {
  const c = clamp01(t);
  if (c <= 0) return 0;
  if (c >= 1) return 1;
  return (Math.exp(k * c) - 1) / (Math.exp(k) - 1);
}

type SvgToken =
  | { kind: "cmd"; value: string }
  | { kind: "num"; value: number };

const SVG_TOKEN_RE = /([MmLlHhVvCcSsQqTtZz])|([+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)/g;

function tokenizeSvgPath(svgPath: string): SvgToken[] {
  const tokens: SvgToken[] = [];
  const trimmed = svgPath.trim();
  if (trimmed.length === 0) {
    throw new Error("Invalid custom transition svgPath: path string is empty.");
  }
  let match: RegExpExecArray | null;
  let consumedUntil = 0;
  SVG_TOKEN_RE.lastIndex = 0;
  while ((match = SVG_TOKEN_RE.exec(trimmed)) !== null) {
    const gap = trimmed.slice(consumedUntil, match.index);
    if (!/^[\s,]*$/.test(gap)) {
      throw new Error(`Invalid token "${gap.trim()}" in custom transition svgPath.`);
    }
    consumedUntil = SVG_TOKEN_RE.lastIndex;
    const cmd = match[1];
    const numStr = match[2];
    if (cmd !== undefined) {
      tokens.push({ kind: "cmd", value: cmd });
    } else if (numStr !== undefined) {
      const parsed = Number(numStr);
      if (!Number.isFinite(parsed)) {
        throw new Error(`Invalid numeric value "${numStr}" in custom transition svgPath.`);
      }
      tokens.push({ kind: "num", value: parsed });
    }
  }
  const trailing = trimmed.slice(consumedUntil);
  if (!/^[\s,]*$/.test(trailing)) {
    throw new Error(`Unsupported or invalid token "${trailing.trim()}" in custom transition svgPath.`);
  }
  if (tokens.length === 0) {
    throw new Error("Invalid custom transition svgPath: no path commands found.");
  }
  return tokens;
}

/**
 * Deterministic SVG path runner mapping normalized 0..1 coordinates centered at `(cx, cy)`
 * scaled by `scale` into pixel coordinates on `ctx`.
 * Supports M/m, L/l, H/h, V/v, C/c, S/s, Q/q, T/t, Z/z.
 */
function traceNormalizedSvgPath(
  ctx: CanvasContext2DLike,
  svgPath: string,
  cx: number,
  cy: number,
  scale: number,
): void {
  const tokens = tokenizeSvgPath(svgPath);
  const mx = (nx: number): number => cx + (nx - 0.5) * scale;
  const my = (ny: number): number => cy + (ny - 0.5) * scale;

  let idx = 0;
  let curX = 0;
  let curY = 0;
  let startX = 0;
  let startY = 0;
  let lastCmd = "";
  let lastCtrlX = 0;
  let lastCtrlY = 0;

  const readNum = (cmdLabel: string): number => {
    const tok = tokens[idx];
    if (!tok || tok.kind !== "num") {
      throw new Error(`Expected numeric argument for SVG command "${cmdLabel}".`);
    }
    idx += 1;
    return tok.value;
  };

  const hasNum = (): boolean => {
    const tok = tokens[idx];
    return tok !== undefined && tok.kind === "num";
  };

  ctx.beginPath();

  while (idx < tokens.length) {
    const tok = tokens[idx]!;
    let cmd: string;
    if (tok.kind === "cmd") {
      cmd = tok.value;
      idx += 1;
    } else if (lastCmd !== "" && lastCmd !== "Z" && lastCmd !== "z") {
      cmd = lastCmd === "M" ? "L" : lastCmd === "m" ? "l" : lastCmd;
    } else if (lastCmd === "Z" || lastCmd === "z") {
      throw new Error(
        `Invalid custom transition svgPath: unexpected numeric argument after "${lastCmd}".`,
      );
    } else {
      throw new Error("Invalid custom transition svgPath: path must start with a command.");
    }

    const isRel = cmd >= "a" && cmd <= "z";
    const upper = cmd.toUpperCase();

    if (upper === "Z") {
      ctx.closePath();
      curX = startX;
      curY = startY;
      lastCtrlX = curX;
      lastCtrlY = curY;
      lastCmd = cmd;
      continue;
    }

    if (upper === "M") {
      let firstPair = true;
      do {
        const rawX = readNum(cmd);
        const rawY = readNum(cmd);
        const x = isRel ? curX + rawX : rawX;
        const y = isRel ? curY + rawY : rawY;
        if (firstPair) {
          ctx.moveTo(mx(x), my(y));
          startX = x;
          startY = y;
          firstPair = false;
        } else {
          ctx.lineTo(mx(x), my(y));
        }
        curX = x;
        curY = y;
        lastCtrlX = curX;
        lastCtrlY = curY;
      } while (hasNum());
      lastCmd = isRel ? "l" : "L";
      continue;
    }

    if (upper === "L") {
      do {
        const rawX = readNum(cmd);
        const rawY = readNum(cmd);
        curX = isRel ? curX + rawX : rawX;
        curY = isRel ? curY + rawY : rawY;
        ctx.lineTo(mx(curX), my(curY));
        lastCtrlX = curX;
        lastCtrlY = curY;
      } while (hasNum());
      lastCmd = cmd;
      continue;
    }

    if (upper === "H") {
      do {
        const rawX = readNum(cmd);
        curX = isRel ? curX + rawX : rawX;
        ctx.lineTo(mx(curX), my(curY));
        lastCtrlX = curX;
        lastCtrlY = curY;
      } while (hasNum());
      lastCmd = cmd;
      continue;
    }

    if (upper === "V") {
      do {
        const rawY = readNum(cmd);
        curY = isRel ? curY + rawY : rawY;
        ctx.lineTo(mx(curX), my(curY));
        lastCtrlX = curX;
        lastCtrlY = curY;
      } while (hasNum());
      lastCmd = cmd;
      continue;
    }

    if (upper === "C") {
      do {
        const x1 = readNum(cmd) + (isRel ? curX : 0);
        const y1 = readNum(cmd) + (isRel ? curY : 0);
        const x2 = readNum(cmd) + (isRel ? curX : 0);
        const y2 = readNum(cmd) + (isRel ? curY : 0);
        const x = readNum(cmd) + (isRel ? curX : 0);
        const y = readNum(cmd) + (isRel ? curY : 0);
        ctx.bezierCurveTo(mx(x1), my(y1), mx(x2), my(y2), mx(x), my(y));
        lastCtrlX = x2;
        lastCtrlY = y2;
        curX = x;
        curY = y;
      } while (hasNum());
      lastCmd = cmd;
      continue;
    }

    if (upper === "S") {
      do {
        const prevUpper = lastCmd.toUpperCase();
        const x1 = prevUpper === "C" || prevUpper === "S" ? 2 * curX - lastCtrlX : curX;
        const y1 = prevUpper === "C" || prevUpper === "S" ? 2 * curY - lastCtrlY : curY;
        const x2 = readNum(cmd) + (isRel ? curX : 0);
        const y2 = readNum(cmd) + (isRel ? curY : 0);
        const x = readNum(cmd) + (isRel ? curX : 0);
        const y = readNum(cmd) + (isRel ? curY : 0);
        ctx.bezierCurveTo(mx(x1), my(y1), mx(x2), my(y2), mx(x), my(y));
        lastCtrlX = x2;
        lastCtrlY = y2;
        curX = x;
        curY = y;
        lastCmd = cmd;
      } while (hasNum());
      continue;
    }

    if (upper === "Q") {
      do {
        const x1 = readNum(cmd) + (isRel ? curX : 0);
        const y1 = readNum(cmd) + (isRel ? curY : 0);
        const x = readNum(cmd) + (isRel ? curX : 0);
        const y = readNum(cmd) + (isRel ? curY : 0);
        ctx.quadraticCurveTo(mx(x1), my(y1), mx(x), my(y));
        lastCtrlX = x1;
        lastCtrlY = y1;
        curX = x;
        curY = y;
      } while (hasNum());
      lastCmd = cmd;
      continue;
    }

    if (upper === "T") {
      do {
        const prevUpper = lastCmd.toUpperCase();
        const x1 = prevUpper === "Q" || prevUpper === "T" ? 2 * curX - lastCtrlX : curX;
        const y1 = prevUpper === "Q" || prevUpper === "T" ? 2 * curY - lastCtrlY : curY;
        const x = readNum(cmd) + (isRel ? curX : 0);
        const y = readNum(cmd) + (isRel ? curY : 0);
        ctx.quadraticCurveTo(mx(x1), my(y1), mx(x), my(y));
        lastCtrlX = x1;
        lastCtrlY = y1;
        curX = x;
        curY = y;
        lastCmd = cmd;
      } while (hasNum());
      continue;
    }

    throw new Error(`Unsupported SVG path command "${cmd}" in custom transition svgPath.`);
  }
}

/** Traces one of the built-in portal shapes or a custom normalized `svgPath`. */
function tracePortalShape(
  ctx: CanvasContext2DLike,
  config: CustomTransitionConfig,
  cx: number,
  cy: number,
  scale: number,
): void {
  if (config.svgPath !== undefined) {
    traceNormalizedSvgPath(ctx, config.svgPath, cx, cy, scale);
    return;
  }

  const shape = config.shape ?? "shield";
  const mx = (nx: number): number => cx + (nx - 0.5) * scale;
  const my = (ny: number): number => cy + (ny - 0.5) * scale;

  ctx.beginPath();

  if (shape === "circle") {
    ctx.arc(cx, cy, Math.max(0, 0.5 * scale), 0, Math.PI * 2);
    ctx.closePath();
    return;
  }

  if (shape === "pill") {
    const halfW = 0.48 * scale;
    const halfH = 0.28 * scale;
    const r = halfH;
    const straightHalf = Math.max(0, halfW - r);
    ctx.moveTo(cx - straightHalf, cy - halfH);
    ctx.lineTo(cx + straightHalf, cy - halfH);
    ctx.arc(cx + straightHalf, cy, r, -Math.PI * 0.5, Math.PI * 0.5);
    ctx.lineTo(cx - straightHalf, cy + halfH);
    ctx.arc(cx - straightHalf, cy, r, Math.PI * 0.5, Math.PI * 1.5);
    ctx.closePath();
    return;
  }

  if (shape === "squircle") {
    // Smooth superellipse-inspired rounded square in [0.06, 0.94]
    const min = 0.06;
    const max = 0.94;
    const mid = 0.5;
    const k = 0.36; // continuous corner pull factor
    ctx.moveTo(mx(mid), my(min));
    ctx.bezierCurveTo(mx(mid + k), my(min), mx(max), my(mid - k), mx(max), my(mid));
    ctx.bezierCurveTo(mx(max), my(mid + k), mx(mid + k), my(max), mx(mid), my(max));
    ctx.bezierCurveTo(mx(mid - k), my(max), mx(min), my(mid + k), mx(min), my(mid));
    ctx.bezierCurveTo(mx(min), my(mid - k), mx(mid - k), my(min), mx(mid), my(min));
    ctx.closePath();
    return;
  }

  // Default: geometric shield crest centered around (0.5, 0.5)
  ctx.moveTo(mx(0.5), my(0.05));
  ctx.bezierCurveTo(mx(0.66), my(0.05), mx(0.79), my(0.11), mx(0.88), my(0.16));
  ctx.bezierCurveTo(mx(0.90), my(0.36), mx(0.87), my(0.55), mx(0.81), my(0.68));
  ctx.bezierCurveTo(mx(0.74), my(0.82), mx(0.62), my(0.91), mx(0.5), my(0.96));
  ctx.bezierCurveTo(mx(0.38), my(0.91), mx(0.26), my(0.82), mx(0.19), my(0.68));
  ctx.bezierCurveTo(mx(0.13), my(0.55), mx(0.10), my(0.36), mx(0.12), my(0.16));
  ctx.bezierCurveTo(mx(0.21), my(0.11), mx(0.34), my(0.05), mx(0.5), my(0.05));
  ctx.closePath();
}

function drawFourPointSparkle(
  ctx: CanvasContext2DLike,
  x: number,
  y: number,
  radius: number,
): void {
  const inner = radius * 0.24;
  ctx.beginPath();
  ctx.moveTo(x, y - radius);
  ctx.quadraticCurveTo(x + inner, y - inner, x + radius, y);
  ctx.quadraticCurveTo(x + inner, y + inner, x, y + radius);
  ctx.quadraticCurveTo(x - inner, y + inner, x - radius, y);
  ctx.quadraticCurveTo(x - inner, y - inner, x, y - radius);
  ctx.closePath();
  ctx.fill();
}

function drawPortalIcon(
  ctx: CanvasContext2DLike,
  iconStyle: "check" | "sparkle_check",
  cx: number,
  cy: number,
  size: number,
  alpha: number,
  accentRgb: [number, number, number] | undefined,
  singleSparkle: boolean,
): void {
  if (alpha <= 1e-3 || size <= 2) return;
  ctx.save();
  ctx.globalAlpha = clamp01(alpha);
  ctx.strokeStyle = "rgb(255, 255, 255)";
  ctx.lineWidth = Math.max(2, size * (singleSparkle ? 0.09 : 0.085));
  ctx.lineCap = "round";
  ctx.lineJoin = "round";

  ctx.beginPath();
  ctx.moveTo(cx - size * 0.17, cy + size * 0.01);
  ctx.lineTo(cx - size * 0.04, cy + size * 0.14);
  ctx.lineTo(cx + size * 0.19, cy - size * 0.13);
  ctx.stroke();

  if (iconStyle === "sparkle_check") {
    if (singleSparkle) {
      ctx.fillStyle = "rgb(255, 255, 255)";
      drawFourPointSparkle(ctx, cx + size * 0.26, cy - size * 0.23, size * 0.09);
    } else {
      ctx.fillStyle = accentRgb ? formatRgb(accentRgb) : "rgb(255, 255, 255)";
      drawFourPointSparkle(ctx, cx + size * 0.24, cy - size * 0.22, size * 0.085);
      drawFourPointSparkle(ctx, cx - size * 0.24, cy - size * 0.19, size * 0.055);
      drawFourPointSparkle(ctx, cx + size * 0.21, cy + size * 0.21, size * 0.05);
    }
  }
  ctx.restore();
}

function renderShapePortal(params: {
  fromRgb24: Uint8Array;
  toRgb24: Uint8Array;
  width: number;
  height: number;
  progress: number;
  config: CustomTransitionConfig;
}): Uint8Array {
  const { fromRgb24, toRgb24, width, height, progress, config } = params;
  const cx = clamp01(config.centerX ?? 0.5) * width;
  const cy = clamp01(config.centerY ?? 0.5) * height;
  const shortEdge = Math.min(width, height);
  const maxCornerDist = Math.hypot(Math.max(cx, width - cx), Math.max(cy, height - cy));
  const hasCustomSvg = config.svgPath !== undefined;
  const maxScale = maxCornerDist * (hasCustomSvg ? 5.2 : 3.8);

  const iconStyle = config.iconStyle ?? "none";
  const hasBadgeStage = config.colorRgb !== undefined || iconStyle !== "none";
  const portalStyle = config.portalStyle ?? "clean_cutout";
  const isCleanCutout = portalStyle === "clean_cutout";
  const surface = getCachedSurface(width, height, hasBadgeStage);
  const maskCtx = surface.maskCtx;

  let innerScale = 0;
  let outerScale = 0;
  let overlayAlpha = 0;
  let iconAlpha = 0;
  let iconScale = 0;
  let cutInnerFromOverlay = false;

  if (!hasBadgeStage) {
    const ramp = expZoomRamp(progress / 0.96, hasCustomSvg ? 3.5 : 3.2);
    innerScale = ramp * maxScale;
  } else if (isCleanCutout) {
    // Phase 1 (0.00..0.34): solid colored shape badge pops in cleanly centered on fromRgb24 (zero cutout).
    // Phase 2 (0.34..0.58): clean cutout opens directly revealing toRgb24 with ZERO outer colored frame,
    //                       while the badge + icon rapidly shrink straight inward to 0 and vanish.
    // Phase 3 (0.58..1.00): razor-sharp pure cutout expands smoothly (expZoomRamp) to 100% of frame.
    const badgeScale = shortEdge * 0.44;
    const popIn = easeOutCubic(progress / 0.18);
    const phase1End = 0.34;
    const shrinkEnd = 0.49;
    const openEnd = 0.96;

    if (progress <= phase1End) {
      innerScale = 0;
      outerScale = badgeScale * popIn;
      overlayAlpha = 1;
      if (iconStyle !== "none") {
        iconAlpha = smoothstep(0.02, 0.08, progress);
        iconScale = outerScale;
      }
    } else {
      const openT = clamp01((progress - phase1End) / (openEnd - phase1End));
      const ramp = expZoomRamp(openT, hasCustomSvg ? 3.2 : 2.9);
      innerScale = badgeScale + (maxScale - badgeScale) * ramp;

      if (progress < shrinkEnd) {
        const shrinkT = clamp01((progress - phase1End) / (shrinkEnd - phase1End));
        const shrinkScale = (1 - shrinkT) ** 1.4;
        const shrinkFade = 1 - smoothstep(0.65, 1.0, shrinkT);
        outerScale = badgeScale * shrinkScale;
        overlayAlpha = shrinkFade;
        if (iconStyle !== "none") {
          iconAlpha = shrinkFade;
          iconScale = outerScale;
        }
      }
    }
  } else {
    // Explicit "framed" mode: expanding colored border frame around the opening portal.
    const badgeScale = shortEdge * 0.44;
    const popIn = easeOutCubic(progress / 0.18);
    const openStart = 0.2;
    const openEnd = 0.96;
    if (progress > openStart) {
      const openT = clamp01((progress - openStart) / (openEnd - openStart));
      innerScale = expZoomRamp(openT, hasCustomSvg ? 3.5 : 3.2) * maxScale;
    }
    const rimThickness = shortEdge * 0.045 * popIn;
    outerScale = Math.max(badgeScale * popIn, innerScale * 1.18 + rimThickness);
    overlayAlpha = 1 - smoothstep(0.92, 0.98, progress);
    cutInnerFromOverlay = true;

    if (iconStyle !== "none") {
      const fadeIn = smoothstep(0.02, 0.08, progress);
      const collapse = 1 - smoothstep(0.16, 0.28, progress);
      iconAlpha = fadeIn * collapse;
      iconScale = badgeScale * popIn * (0.55 + 0.45 * collapse);
    }
  }

  // 1. Render anti-aliased portal mask (toRgb24 reveal) onto cached mask canvas.
  maskCtx.clearRect(0, 0, width, height);
  if (innerScale > 0.25) {
    maskCtx.fillStyle = "rgb(255, 255, 255)";
    tracePortalShape(maskCtx, config, cx, cy, innerScale);
    maskCtx.fill();
  }
  const maskData = maskCtx.getImageData(0, 0, width, height).data;

  // 2. Optionally render parameterized solid badge / portal rim + icon onto cached overlay canvas.
  let overlayData: Uint8ClampedArray | null = null;
  if (hasBadgeStage && surface.overlayCtx && outerScale > 0.25 && overlayAlpha > 1e-3) {
    const overlayCtx = surface.overlayCtx;
    overlayCtx.clearRect(0, 0, width, height);
    const badgeRgb: [number, number, number] =
      config.colorRgb ?? config.accentRgb ?? [236, 240, 246];
    overlayCtx.save();
    overlayCtx.globalCompositeOperation = "source-over";
    overlayCtx.globalAlpha = overlayAlpha;
    if (isCleanCutout) {
      const endRgb: [number, number, number] =
        config.accentRgb ?? lerpRgb(badgeRgb, [255, 255, 255], 0.16);
      const grad = overlayCtx.createLinearGradient(
        cx - outerScale * 0.38,
        cy - outerScale * 0.46,
        cx + outerScale * 0.38,
        cy + outerScale * 0.48,
      );
      grad.addColorStop(0, formatRgb(badgeRgb));
      grad.addColorStop(0.45, formatRgb(badgeRgb));
      grad.addColorStop(1, formatRgb(endRgb));
      overlayCtx.fillStyle = grad;
    } else {
      overlayCtx.fillStyle = formatRgb(badgeRgb);
    }
    tracePortalShape(overlayCtx, config, cx, cy, outerScale);
    overlayCtx.fill();

    if (iconStyle !== "none" && iconAlpha > 1e-3) {
      drawPortalIcon(
        overlayCtx,
        iconStyle,
        cx,
        cy,
        iconScale,
        iconAlpha * overlayAlpha,
        config.accentRgb,
        isCleanCutout,
      );
    }

    if (cutInnerFromOverlay && innerScale > 0.25) {
      overlayCtx.globalCompositeOperation = "destination-out";
      overlayCtx.globalAlpha = 1;
      overlayCtx.fillStyle = "rgb(255, 255, 255)";
      tracePortalShape(overlayCtx, config, cx, cy, innerScale);
      overlayCtx.fill();
    }
    overlayCtx.restore();
    overlayData = overlayCtx.getImageData(0, 0, width, height).data;
  }

  // 3. Composite fromRgb24 -> toRgb24 via mask, then straight-alpha badge/rim overlay on top.
  const pixelCount = width * height;
  const out = new Uint8Array(pixelCount * 3);
  const tailFloor = Math.round(smoothstep(0.95, 1.0, progress) * 255);

  for (let i = 0; i < pixelCount; i++) {
    const p3 = i * 3;
    const p4 = i * 4;
    const rawMask = maskData[p4 + 3]!;
    const maskA = rawMask >= tailFloor ? rawMask : tailFloor;

    let r: number;
    let g: number;
    let b: number;
    if (maskA === 0) {
      r = fromRgb24[p3]!;
      g = fromRgb24[p3 + 1]!;
      b = fromRgb24[p3 + 2]!;
    } else if (maskA === 255) {
      r = toRgb24[p3]!;
      g = toRgb24[p3 + 1]!;
      b = toRgb24[p3 + 2]!;
    } else {
      const inv = 255 - maskA;
      r = (fromRgb24[p3]! * inv + toRgb24[p3]! * maskA + 127) / 255;
      g = (fromRgb24[p3 + 1]! * inv + toRgb24[p3 + 1]! * maskA + 127) / 255;
      b = (fromRgb24[p3 + 2]! * inv + toRgb24[p3 + 2]! * maskA + 127) / 255;
    }

    if (overlayData) {
      const ovA = overlayData[p4 + 3]!;
      if (ovA === 255) {
        r = overlayData[p4]!;
        g = overlayData[p4 + 1]!;
        b = overlayData[p4 + 2]!;
      } else if (ovA > 0) {
        const inv = 255 - ovA;
        r = (overlayData[p4]! * ovA + r * inv) / 255;
        g = (overlayData[p4 + 1]! * ovA + g * inv) / 255;
        b = (overlayData[p4 + 2]! * ovA + b * inv) / 255;
      }
    }

    out[p3] = clampByte(r);
    out[p3 + 1] = clampByte(g);
    out[p3 + 2] = clampByte(b);
  }

  return out;
}

function renderCircleIris(params: {
  fromRgb24: Uint8Array;
  toRgb24: Uint8Array;
  width: number;
  height: number;
  progress: number;
  config: CustomTransitionConfig;
  mode: "out" | "in";
}): Uint8Array {
  const { fromRgb24, toRgb24, width, height, progress, config, mode } = params;
  const cx = clamp01(config.centerX ?? 0.5) * width;
  const cy = clamp01(config.centerY ?? 0.5) * height;
  const aaWidth = 1.6;
  const maxRadius =
    Math.hypot(Math.max(cx, width - cx), Math.max(cy, height - cy)) + aaWidth;

  // Snappy smooth curve: starts as a crisp small dot near t=0.08..0.15 and covers full corners by t=0.95.
  const u = clamp01(progress / 0.95);
  const eased = 0.08 * easeOutQuart(u) + 0.92 * easeInOutQuart(u);
  const radius = mode === "out" ? eased * maxRadius : (1 - eased) * maxRadius;

  const ringColor = config.colorRgb;
  const rawRingWidthPx = config.ringWidthPx;
  const effectiveRingWidthPx =
    rawRingWidthPx !== undefined
      ? Math.max(0, Number.isFinite(rawRingWidthPx) ? rawRingWidthPx : 0)
      : Math.max(2, Math.min(width, height) * 0.018);
  const ringEnabled = ringColor !== undefined && effectiveRingWidthPx > 0;
  const ringHalfWidth = effectiveRingWidthPx * 0.5;
  const ringPeak = ringEnabled ? Math.sin(Math.PI * progress) * 0.85 : 0;
  const ringR = ringColor ? clampByte(ringColor[0]) : 0;
  const ringG = ringColor ? clampByte(ringColor[1]) : 0;
  const ringB = ringColor ? clampByte(ringColor[2]) : 0;

  const out = new Uint8Array(width * height * 3);
  const halfAa = aaWidth * 0.5;
  const ringReach = ringHalfWidth + halfAa;
  const innerR = Math.max(0, radius - ringReach - halfAa);
  const outerR = radius + ringReach + halfAa;
  const innerR2 = innerR * innerR;
  const outerR2 = outerR * outerR;
  const rowBytes = width * 3;
  const insideSrc = mode === "out" ? toRgb24 : fromRgb24;
  const outsideSrc = mode === "out" ? fromRgb24 : toRgb24;

  for (let y = 0; y < height; y++) {
    const dy = y + 0.5 - cy;
    const dy2 = dy * dy;
    const rowOff = y * width;
    const rowByte = rowOff * 3;
    if (dy2 >= outerR2) {
      out.set(outsideSrc.subarray(rowByte, rowByte + rowBytes), rowByte);
      continue;
    }
    const maxOuterDx = Math.sqrt(outerR2 - dy2);
    const ox0 = Math.max(0, Math.min(width, Math.floor(cx - maxOuterDx - 0.5)));
    const ox1 = Math.max(ox0, Math.min(width, Math.ceil(cx + maxOuterDx + 0.5)));
    if (ox0 > 0) {
      out.set(outsideSrc.subarray(rowByte, rowByte + ox0 * 3), rowByte);
    }
    if (ox1 < width) {
      out.set(outsideSrc.subarray(rowByte + ox1 * 3, rowByte + rowBytes), rowByte + ox1 * 3);
    }

    let ix0 = ox1;
    let ix1 = ox1;
    if (innerR > 0 && dy2 < innerR2) {
      const maxInnerDx = Math.sqrt(innerR2 - dy2);
      ix0 = Math.max(ox0, Math.min(ox1, Math.ceil(cx - maxInnerDx + 0.5)));
      ix1 = Math.max(ix0, Math.min(ox1, Math.floor(cx + maxInnerDx - 0.5)));
      if (ix1 > ix0) {
        out.set(insideSrc.subarray(rowByte + ix0 * 3, rowByte + ix1 * 3), rowByte + ix0 * 3);
      }
    }

    const blendBand = (xStart: number, xEnd: number): void => {
      for (let x = xStart; x < xEnd; x++) {
        const dx = x + 0.5 - cx;
        const dist = Math.sqrt(dx * dx + dy2);

        const insideAlpha = clamp01((radius - dist + halfAa) / aaWidth);
        const toWeight = mode === "out" ? insideAlpha : 1 - insideAlpha;
        const fromWeight = 1 - toWeight;

        const p3 = (rowOff + x) * 3;
        let r = fromRgb24[p3]! * fromWeight + toRgb24[p3]! * toWeight;
        let g = fromRgb24[p3 + 1]! * fromWeight + toRgb24[p3 + 1]! * toWeight;
        let b = fromRgb24[p3 + 2]! * fromWeight + toRgb24[p3 + 2]! * toWeight;

        if (ringPeak > 1e-4) {
          const ringDist = Math.abs(dist - radius);
          if (ringDist < ringReach) {
            const ringCov = clamp01((ringReach - ringDist) / aaWidth);
            const ringAlpha = ringPeak * ringCov;
            const invRing = 1 - ringAlpha;
            r = r * invRing + ringR * ringAlpha;
            g = g * invRing + ringG * ringAlpha;
            b = b * invRing + ringB * ringAlpha;
          }
        }

        out[p3] = r <= 0 ? 0 : r >= 255 ? 255 : (r + 0.5) | 0;
        out[p3 + 1] = g <= 0 ? 0 : g >= 255 ? 255 : (g + 0.5) | 0;
        out[p3 + 2] = b <= 0 ? 0 : b >= 255 ? 255 : (b + 0.5) | 0;
      }
    };

    if (ix1 > ix0) {
      blendBand(ox0, ix0);
      blendBand(ix1, ox1);
    } else {
      blendBand(ox0, ox1);
    }
  }

  return out;
}

function renderWhipZoom(params: {
  fromRgb24: Uint8Array;
  toRgb24: Uint8Array;
  width: number;
  height: number;
  progress: number;
  config: CustomTransitionConfig;
}): Uint8Array {
  const { fromRgb24, toRgb24, width, height, progress, config } = params;
  const cx = clamp01(config.centerX ?? 0.5) * (width - 1);
  const cy = clamp01(config.centerY ?? 0.5) * (height - 1);

  const bell = Math.pow(Math.sin(Math.PI * progress), 1.6);
  const blurStrength = 0.24 * bell;
  const swapWeight = smoothstep(0.32, 0.68, progress);
  const fromWeight = 1 - swapWeight;

  // Both zooms stay >= 1.0 so radial sampling stays cleanly inside frame bounds.
  const fromZoom = 1 + 0.55 * easeInCubic(Math.min(1, progress * 2));
  const toZoom = 1 + 0.45 * easeInCubic(Math.min(1, (1 - progress) * 2));

  const tapCount = blurStrength > 1e-4 ? 11 : 1;
  const fromTapInvScales: number[] = [];
  const toTapInvScales: number[] = [];
  const tapWeights: number[] = [];
  let weightSum = 0;

  for (let k = 0; k < tapCount; k++) {
    const u = tapCount === 1 ? 0 : (k / (tapCount - 1)) * 2 - 1; // [-1, 1]
    const w = Math.exp(-u * u * 1.6);
    tapWeights.push(w);
    weightSum += w;
    const radialFactor = Math.max(0.55, 1 + u * blurStrength);
    fromTapInvScales.push(1 / (fromZoom * radialFactor));
    toTapInvScales.push(1 / (toZoom * radialFactor));
  }
  const invWeightSum = 1 / weightSum;

  const out = new Uint8Array(width * height * 3);
  const needFrom = fromWeight > 1e-4;
  const needTo = swapWeight > 1e-4;
  const maxX = width - 1;
  const maxY = height - 1;
  const rowStride = width * 3;
  const normWeights = new Float32Array(tapCount);
  const fromScales = new Float32Array(tapCount);
  const toScales = new Float32Array(tapCount);
  for (let k = 0; k < tapCount; k++) {
    normWeights[k] = tapWeights[k]! * invWeightSum;
    fromScales[k] = fromTapInvScales[k]!;
    toScales[k] = toTapInvScales[k]!;
  }

  for (let y = 0; y < height; y++) {
    const dy = y - cy;
    const dstRow = y * rowStride;
    for (let x = 0; x < width; x++) {
      const dx = x - cx;
      let fr = 0;
      let fg = 0;
      let fb = 0;
      let tr = 0;
      let tg = 0;
      let tb = 0;

      if (needFrom) {
        for (let k = 0; k < tapCount; k++) {
          const s = fromScales[k]!;
          const w = normWeights[k]!;
          let fx = cx + dx * s;
          let fy = cy + dy * s;
          if (fx < 0) fx = 0;
          else if (fx > maxX) fx = maxX;
          if (fy < 0) fy = 0;
          else if (fy > maxY) fy = maxY;
          const x0 = fx | 0;
          const y0 = fy | 0;
          const x1 = x0 < maxX ? x0 + 1 : maxX;
          const y1 = y0 < maxY ? y0 + 1 : maxY;
          const tx = fx - x0;
          const ty = fy - y0;
          const itx = 1 - tx;
          const ity = 1 - ty;
          const w00 = itx * ity * w;
          const w10 = tx * ity * w;
          const w01 = itx * ty * w;
          const w11 = tx * ty * w;
          const r0 = y0 * rowStride;
          const r1 = y1 * rowStride;
          const c0 = x0 * 3;
          const c1 = x1 * 3;
          const i00 = r0 + c0;
          const i10 = r0 + c1;
          const i01 = r1 + c0;
          const i11 = r1 + c1;
          fr += fromRgb24[i00]! * w00 + fromRgb24[i10]! * w10 + fromRgb24[i01]! * w01 + fromRgb24[i11]! * w11;
          fg += fromRgb24[i00 + 1]! * w00 + fromRgb24[i10 + 1]! * w10 + fromRgb24[i01 + 1]! * w01 + fromRgb24[i11 + 1]! * w11;
          fb += fromRgb24[i00 + 2]! * w00 + fromRgb24[i10 + 2]! * w10 + fromRgb24[i01 + 2]! * w01 + fromRgb24[i11 + 2]! * w11;
        }
      }

      if (needTo) {
        for (let k = 0; k < tapCount; k++) {
          const s = toScales[k]!;
          const w = normWeights[k]!;
          let fx = cx + dx * s;
          let fy = cy + dy * s;
          if (fx < 0) fx = 0;
          else if (fx > maxX) fx = maxX;
          if (fy < 0) fy = 0;
          else if (fy > maxY) fy = maxY;
          const x0 = fx | 0;
          const y0 = fy | 0;
          const x1 = x0 < maxX ? x0 + 1 : maxX;
          const y1 = y0 < maxY ? y0 + 1 : maxY;
          const tx = fx - x0;
          const ty = fy - y0;
          const itx = 1 - tx;
          const ity = 1 - ty;
          const w00 = itx * ity * w;
          const w10 = tx * ity * w;
          const w01 = itx * ty * w;
          const w11 = tx * ty * w;
          const r0 = y0 * rowStride;
          const r1 = y1 * rowStride;
          const c0 = x0 * 3;
          const c1 = x1 * 3;
          const i00 = r0 + c0;
          const i10 = r0 + c1;
          const i01 = r1 + c0;
          const i11 = r1 + c1;
          tr += toRgb24[i00]! * w00 + toRgb24[i10]! * w10 + toRgb24[i01]! * w01 + toRgb24[i11]! * w11;
          tg += toRgb24[i00 + 1]! * w00 + toRgb24[i10 + 1]! * w10 + toRgb24[i01 + 1]! * w01 + toRgb24[i11 + 1]! * w11;
          tb += toRgb24[i00 + 2]! * w00 + toRgb24[i10 + 2]! * w10 + toRgb24[i01 + 2]! * w01 + toRgb24[i11 + 2]! * w11;
        }
      }

      const p3 = dstRow + x * 3;
      const r = fr * fromWeight + tr * swapWeight;
      const g = fg * fromWeight + tg * swapWeight;
      const b = fb * fromWeight + tb * swapWeight;
      out[p3] = r <= 0 ? 0 : r >= 255 ? 255 : (r + 0.5) | 0;
      out[p3 + 1] = g <= 0 ? 0 : g >= 255 ? 255 : (g + 0.5) | 0;
      out[p3 + 2] = b <= 0 ? 0 : b >= 255 ? 255 : (b + 0.5) | 0;
    }
  }

  return out;
}

function boxBlur1DHorizontalRgb24(
  src: Uint8Array,
  dst: Uint8Array,
  width: number,
  height: number,
  radius: number,
): void {
  const rowStride = width * 3;
  const maxX = width - 1;
  const win = radius * 2 + 1;
  const inv = 1 / win;
  for (let y = 0; y < height; y++) {
    const rowByte = y * rowStride;
    let sumR = 0;
    let sumG = 0;
    let sumB = 0;
    for (let dx = -radius; dx <= radius; dx++) {
      const cx = dx < 0 ? 0 : dx > maxX ? maxX : dx;
      const i = rowByte + cx * 3;
      sumR += src[i]!;
      sumG += src[i + 1]!;
      sumB += src[i + 2]!;
    }
    for (let x = 0; x < width; x++) {
      const outIdx = rowByte + x * 3;
      dst[outIdx] = (sumR * inv + 0.5) | 0;
      dst[outIdx + 1] = (sumG * inv + 0.5) | 0;
      dst[outIdx + 2] = (sumB * inv + 0.5) | 0;
      const lx = x - radius < 0 ? 0 : x - radius;
      const rx = x + radius + 1 > maxX ? maxX : x + radius + 1;
      const lIdx = rowByte + lx * 3;
      const rIdx = rowByte + rx * 3;
      sumR += src[rIdx]! - src[lIdx]!;
      sumG += src[rIdx + 1]! - src[lIdx + 1]!;
      sumB += src[rIdx + 2]! - src[lIdx + 2]!;
    }
  }
}

function boxBlur1DVerticalRgb24(
  src: Uint8Array,
  dst: Uint8Array,
  width: number,
  height: number,
  radius: number,
): void {
  const rowStride = width * 3;
  const maxY = height - 1;
  const win = radius * 2 + 1;
  const inv = 1 / win;
  const colSums = new Int32Array(rowStride);
  for (let dy = -radius; dy <= radius; dy++) {
    const cy = dy < 0 ? 0 : dy > maxY ? maxY : dy;
    const sRow = cy * rowStride;
    for (let c = 0; c < rowStride; c++) {
      colSums[c] = colSums[c]! + src[sRow + c]!;
    }
  }
  for (let y = 0; y < height; y++) {
    const dstRow = y * rowStride;
    const topY = y - radius < 0 ? 0 : y - radius;
    const botY = y + radius + 1 > maxY ? maxY : y + radius + 1;
    const tRow = topY * rowStride;
    const bRow = botY * rowStride;
    for (let c = 0; c < rowStride; c++) {
      const s = colSums[c]!;
      dst[dstRow + c] = (s * inv + 0.5) | 0;
      colSums[c] = s + src[bRow + c]! - src[tRow + c]!;
    }
  }
}

function renderWhipPan(params: {
  fromRgb24: Uint8Array;
  toRgb24: Uint8Array;
  width: number;
  height: number;
  progress: number;
  config: CustomTransitionConfig;
}): Uint8Array {
  const { fromRgb24, toRgb24, width, height, progress, config } = params;
  const direction = config.direction ?? "left";
  const isHorizontal = direction === "left" || direction === "right";
  const span = isHorizontal ? width : height;

  const eased = easeInOutQuart(progress);
  const velNorm = easeInOutQuartVelocityNorm(progress);
  const blurRadiusPx = velNorm * span * 0.14;
  const rowStride = width * 3;
  const shifted = new Uint8Array(width * height * 3);

  if (isHorizontal) {
    const exactShift = Math.max(0, Math.min(width, eased * width));
    if (blurRadiusPx < 0.5) {
      const maxX = width - 1;
      for (let y = 0; y < height; y++) {
        const rb = y * rowStride;
        for (let x = 0; x < width; x++) {
          const u = direction === "right" ? x - exactShift : x + exactShift;
          const u0 = Math.floor(u);
          const u1 = u0 + 1;
          let bufA: Uint8Array;
          let lx0: number;
          let bufB: Uint8Array;
          let lx1: number;
          if (direction === "left") {
            if (u0 < width) { bufA = fromRgb24; lx0 = u0; } else { bufA = toRgb24; lx0 = u0 - width; }
            if (u1 < width) { bufB = fromRgb24; lx1 = u1; } else { bufB = toRgb24; lx1 = u1 - width; }
          } else {
            if (u0 >= 0) { bufA = fromRgb24; lx0 = u0; } else { bufA = toRgb24; lx0 = u0 + width; }
            if (u1 >= 0) { bufB = fromRgb24; lx1 = u1; } else { bufB = toRgb24; lx1 = u1 + width; }
          }
          if (lx0 < 0) lx0 = 0; else if (lx0 > maxX) lx0 = maxX;
          if (lx1 < 0) lx1 = 0; else if (lx1 > maxX) lx1 = maxX;
          const t = u - u0;
          const it = 1 - t;
          const i0 = rb + lx0 * 3;
          const i1 = rb + lx1 * 3;
          const o = rb + x * 3;
          shifted[o] = (bufA[i0]! * it + bufB[i1]! * t + 0.5) | 0;
          shifted[o + 1] = (bufA[i0 + 1]! * it + bufB[i1 + 1]! * t + 0.5) | 0;
          shifted[o + 2] = (bufA[i0 + 2]! * it + bufB[i1 + 2]! * t + 0.5) | 0;
        }
      }
      return shifted;
    }
    const shiftInt = Math.max(0, Math.min(width, Math.round(exactShift)));
    const remW = width - shiftInt;
    const shiftBytes = shiftInt * 3;
    const remBytes = remW * 3;
    if (direction === "right") {
      for (let y = 0; y < height; y++) {
        const rb = y * rowStride;
        if (shiftInt > 0) {
          shifted.set(toRgb24.subarray(rb + remBytes, rb + rowStride), rb);
        }
        if (remW > 0) {
          shifted.set(fromRgb24.subarray(rb, rb + remBytes), rb + shiftBytes);
        }
      }
    } else {
      for (let y = 0; y < height; y++) {
        const rb = y * rowStride;
        if (remW > 0) {
          shifted.set(fromRgb24.subarray(rb + shiftBytes, rb + rowStride), rb);
        }
        if (shiftInt > 0) {
          shifted.set(toRgb24.subarray(rb, rb + shiftBytes), rb + remBytes);
        }
      }
    }
    const r = Math.max(1, Math.min(width - 1, Math.round(blurRadiusPx * 0.5)));
    const scratch = new Uint8Array(shifted.byteLength);
    const out = new Uint8Array(shifted.byteLength);
    boxBlur1DHorizontalRgb24(shifted, scratch, width, height, r);
    boxBlur1DHorizontalRgb24(scratch, out, width, height, r);
    return out;
  }

  const exactShift = Math.max(0, Math.min(height, eased * height));
  if (blurRadiusPx < 0.5) {
    const maxY = height - 1;
    for (let y = 0; y < height; y++) {
      const u = direction === "down" ? y - exactShift : y + exactShift;
      const u0 = Math.floor(u);
      const u1 = u0 + 1;
      let bufA: Uint8Array;
      let ly0: number;
      let bufB: Uint8Array;
      let ly1: number;
      if (direction === "up") {
        if (u0 < height) { bufA = fromRgb24; ly0 = u0; } else { bufA = toRgb24; ly0 = u0 - height; }
        if (u1 < height) { bufB = fromRgb24; ly1 = u1; } else { bufB = toRgb24; ly1 = u1 - height; }
      } else {
        if (u0 >= 0) { bufA = fromRgb24; ly0 = u0; } else { bufA = toRgb24; ly0 = u0 + height; }
        if (u1 >= 0) { bufB = fromRgb24; ly1 = u1; } else { bufB = toRgb24; ly1 = u1 + height; }
      }
      if (ly0 < 0) ly0 = 0; else if (ly0 > maxY) ly0 = maxY;
      if (ly1 < 0) ly1 = 0; else if (ly1 > maxY) ly1 = maxY;
      const t = u - u0;
      const it = 1 - t;
      const rA = ly0 * rowStride;
      const rB = ly1 * rowStride;
      const rDst = y * rowStride;
      for (let c = 0; c < rowStride; c++) {
        shifted[rDst + c] = (bufA[rA + c]! * it + bufB[rB + c]! * t + 0.5) | 0;
      }
    }
    return shifted;
  }

  const shiftInt = Math.max(0, Math.min(height, Math.round(exactShift)));
  const remH = height - shiftInt;
  const shiftBytes = shiftInt * rowStride;
  const remBytes = remH * rowStride;
  const totalBytes = height * rowStride;
  if (direction === "down") {
    if (shiftInt > 0) {
      shifted.set(toRgb24.subarray(remBytes, totalBytes), 0);
    }
    if (remH > 0) {
      shifted.set(fromRgb24.subarray(0, remBytes), shiftBytes);
    }
  } else {
    if (remH > 0) {
      shifted.set(fromRgb24.subarray(shiftBytes, totalBytes), 0);
    }
    if (shiftInt > 0) {
      shifted.set(toRgb24.subarray(0, shiftBytes), remBytes);
    }
  }
  const r = Math.max(1, Math.min(height - 1, Math.round(blurRadiusPx * 0.5)));
  const scratch = new Uint8Array(shifted.byteLength);
  const out = new Uint8Array(shifted.byteLength);
  boxBlur1DVerticalRgb24(shifted, scratch, width, height, r);
  boxBlur1DVerticalRgb24(scratch, out, width, height, r);
  return out;
}

export function renderCustomTransitionFrame(params: {
  fromRgb24: Uint8Array;
  toRgb24: Uint8Array;
  width: number;
  height: number;
  progress: number;
  config: CustomTransitionConfig | ExtraTransitionConfig;
}): Uint8Array {
  const { fromRgb24, toRgb24, width, height, progress, config } = params;

  if (isExtraTransitionType(config.type)) {
    return blendExtraTransitionRgb24(
      fromRgb24,
      toRgb24,
      width,
      height,
      progress,
      config as ExtraTransitionConfig,
    );
  }

  if (!Number.isInteger(width) || width <= 0 || !Number.isInteger(height) || height <= 0) {
    throw new Error(
      `Invalid transition dimensions: width=${String(width)}, height=${String(height)} (must be positive integers).`,
    );
  }
  if (!Number.isFinite(progress)) {
    throw new Error(`Invalid transition progress: ${String(progress)} (must be finite).`);
  }
  if (!isCustomTransitionType(config.type)) {
    throw new Error(
      `Invalid custom transition type "${String(config.type)}". Valid types: ${[...CUSTOM_TRANSITION_TYPES, ...EXTRA_TRANSITION_TYPES].join(", ")}`,
    );
  }

  const expectedBytes = width * height * 3;
  if (fromRgb24.byteLength !== expectedBytes) {
    throw new Error(
      `fromRgb24 length mismatch: expected ${expectedBytes} bytes (${width}x${height}x3), got ${fromRgb24.byteLength}.`,
    );
  }
  if (toRgb24.byteLength !== expectedBytes) {
    throw new Error(
      `toRgb24 length mismatch: expected ${expectedBytes} bytes (${width}x${height}x3), got ${toRgb24.byteLength}.`,
    );
  }

  // Exact boundary fidelity: always return fresh copies at endpoints.
  if (progress <= 0) {
    return new Uint8Array(fromRgb24);
  }
  if (progress >= 1) {
    return new Uint8Array(toRgb24);
  }

  const customParams = { fromRgb24, toRgb24, width, height, progress, config: config as CustomTransitionConfig };
  switch (config.type) {
    case "shape_portal":
      return renderShapePortal(customParams);
    case "circle_iris_out":
      return renderCircleIris({ ...customParams, mode: "out" });
    case "circle_iris_in":
      return renderCircleIris({ ...customParams, mode: "in" });
    case "whip_zoom":
      return renderWhipZoom(customParams);
    case "whip_pan":
      return renderWhipPan(customParams);
  }
}
