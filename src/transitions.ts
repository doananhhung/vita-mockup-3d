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

  for (let y = 0; y < height; y++) {
    const dy = y + 0.5 - cy;
    const dy2 = dy * dy;
    const rowOff = y * width;
    for (let x = 0; x < width; x++) {
      const dx = x + 0.5 - cx;
      const dist = Math.sqrt(dx * dx + dy2);

      // Inside-circle coverage in [0, 1] with smooth subpixel anti-aliasing.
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

      out[p3] = clampByte(r);
      out[p3 + 1] = clampByte(g);
      out[p3 + 2] = clampByte(b);
    }
  }

  return out;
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

  const r =
    buf[i00]! * w00 + buf[i10]! * w10 + buf[i01]! * w01 + buf[i11]! * w11;
  const g =
    buf[i00 + 1]! * w00 + buf[i10 + 1]! * w10 + buf[i01 + 1]! * w01 + buf[i11 + 1]! * w11;
  const b =
    buf[i00 + 2]! * w00 + buf[i10 + 2]! * w10 + buf[i01 + 2]! * w01 + buf[i11 + 2]! * w11;
  return [r, g, b];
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

  const tapCount = blurStrength > 1e-4 ? 15 : 1;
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

  for (let y = 0; y < height; y++) {
    const dy = y - cy;
    const rowOff = y * width;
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
          const s = fromTapInvScales[k]!;
          const w = tapWeights[k]!;
          const [sr, sg, sb] = sampleRgb24Bilinear(
            fromRgb24,
            width,
            height,
            cx + dx * s,
            cy + dy * s,
          );
          fr += sr * w;
          fg += sg * w;
          fb += sb * w;
        }
        fr *= invWeightSum;
        fg *= invWeightSum;
        fb *= invWeightSum;
      }

      if (needTo) {
        for (let k = 0; k < tapCount; k++) {
          const s = toTapInvScales[k]!;
          const w = tapWeights[k]!;
          const [sr, sg, sb] = sampleRgb24Bilinear(
            toRgb24,
            width,
            height,
            cx + dx * s,
            cy + dy * s,
          );
          tr += sr * w;
          tg += sg * w;
          tb += sb * w;
        }
        tr *= invWeightSum;
        tg *= invWeightSum;
        tb *= invWeightSum;
      }

      const p3 = (rowOff + x) * 3;
      out[p3] = clampByte(fr * fromWeight + tr * swapWeight);
      out[p3 + 1] = clampByte(fg * fromWeight + tg * swapWeight);
      out[p3 + 2] = clampByte(fb * fromWeight + tb * swapWeight);
    }
  }

  return out;
}

function sampleHorizontalStrip(
  fromRgb24: Uint8Array,
  toRgb24: Uint8Array,
  width: number,
  y: number,
  u: number,
  direction: "left" | "right",
): [number, number, number] {
  const rowBase = y * width;
  const maxX = width - 1;
  // For "left": from occupies [0, width), to occupies [width, 2*width).
  // For "right": to occupies [-width, 0), from occupies [0, width).
  let buf: Uint8Array;
  let localX: number;
  if (direction === "left") {
    if (u < width) {
      buf = fromRgb24;
      localX = u;
    } else {
      buf = toRgb24;
      localX = u - width;
    }
  } else {
    if (u >= 0) {
      buf = fromRgb24;
      localX = u;
    } else {
      buf = toRgb24;
      localX = u + width;
    }
  }

  const clamped = localX <= 0 ? 0 : localX >= maxX ? maxX : localX;
  const x0 = Math.floor(clamped);
  const x1 = x0 < maxX ? x0 + 1 : maxX;
  const frac = clamped - x0;
  const inv = 1 - frac;

  const i0 = (rowBase + x0) * 3;
  const i1 = (rowBase + x1) * 3;
  return [
    buf[i0]! * inv + buf[i1]! * frac,
    buf[i0 + 1]! * inv + buf[i1 + 1]! * frac,
    buf[i0 + 2]! * inv + buf[i1 + 2]! * frac,
  ];
}

function sampleVerticalStrip(
  fromRgb24: Uint8Array,
  toRgb24: Uint8Array,
  width: number,
  height: number,
  x: number,
  u: number,
  direction: "up" | "down",
): [number, number, number] {
  const maxY = height - 1;
  // For "up": from occupies [0, height), to occupies [height, 2*height).
  // For "down": to occupies [-height, 0), from occupies [0, height).
  let buf: Uint8Array;
  let localY: number;
  if (direction === "up") {
    if (u < height) {
      buf = fromRgb24;
      localY = u;
    } else {
      buf = toRgb24;
      localY = u - height;
    }
  } else {
    if (u >= 0) {
      buf = fromRgb24;
      localY = u;
    } else {
      buf = toRgb24;
      localY = u + height;
    }
  }

  const clamped = localY <= 0 ? 0 : localY >= maxY ? maxY : localY;
  const y0 = Math.floor(clamped);
  const y1 = y0 < maxY ? y0 + 1 : maxY;
  const frac = clamped - y0;
  const inv = 1 - frac;

  const i0 = (y0 * width + x) * 3;
  const i1 = (y1 * width + x) * 3;
  return [
    buf[i0]! * inv + buf[i1]! * frac,
    buf[i0 + 1]! * inv + buf[i1 + 1]! * frac,
    buf[i0 + 2]! * inv + buf[i1 + 2]! * frac,
  ];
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

  const tapCount = blurRadiusPx >= 0.5 ? 19 : 1;
  const tapOffsets: number[] = [];
  const tapWeights: number[] = [];
  let weightSum = 0;

  for (let k = 0; k < tapCount; k++) {
    const t = tapCount === 1 ? 0 : (k / (tapCount - 1)) * 2 - 1; // [-1, 1]
    const w = Math.exp(-t * t * 1.75);
    tapOffsets.push(t * blurRadiusPx);
    tapWeights.push(w);
    weightSum += w;
  }
  const invWeightSum = 1 / weightSum;

  const out = new Uint8Array(width * height * 3);

  if (isHorizontal) {
    const dirH: "left" | "right" = direction === "right" ? "right" : "left";
    const shift = dirH === "left" ? eased * width : -eased * width;
    for (let y = 0; y < height; y++) {
      const rowOff = y * width;
      for (let x = 0; x < width; x++) {
        const baseU = x + shift;
        let ar = 0;
        let ag = 0;
        let ab = 0;
        for (let k = 0; k < tapCount; k++) {
          const [sr, sg, sb] = sampleHorizontalStrip(
            fromRgb24,
            toRgb24,
            width,
            y,
            baseU + tapOffsets[k]!,
            dirH,
          );
          const w = tapWeights[k]!;
          ar += sr * w;
          ag += sg * w;
          ab += sb * w;
        }
        const p3 = (rowOff + x) * 3;
        out[p3] = clampByte(ar * invWeightSum);
        out[p3 + 1] = clampByte(ag * invWeightSum);
        out[p3 + 2] = clampByte(ab * invWeightSum);
      }
    }
    return out;
  }

  const dirV: "up" | "down" = direction === "down" ? "down" : "up";
  const shift = dirV === "up" ? eased * height : -eased * height;
  for (let y = 0; y < height; y++) {
    const baseU = y + shift;
    const rowOff = y * width;
    for (let x = 0; x < width; x++) {
      let ar = 0;
      let ag = 0;
      let ab = 0;
      for (let k = 0; k < tapCount; k++) {
        const [sr, sg, sb] = sampleVerticalStrip(
          fromRgb24,
          toRgb24,
          width,
          height,
          x,
          baseU + tapOffsets[k]!,
          dirV,
        );
        const w = tapWeights[k]!;
        ar += sr * w;
        ag += sg * w;
        ab += sb * w;
      }
      const p3 = (rowOff + x) * 3;
      out[p3] = clampByte(ar * invWeightSum);
      out[p3 + 1] = clampByte(ag * invWeightSum);
      out[p3 + 2] = clampByte(ab * invWeightSum);
    }
  }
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
