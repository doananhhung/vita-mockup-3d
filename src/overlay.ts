import { stat } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { evaluateScalarKeyframes } from "./blur.js";
import {
  renderLensMagnifier,
  renderMotionAsset,
  renderPulseBeacon,
  renderRouteTrace,
  renderShockwaveRing,
  renderTapRipple,
} from "./micro-fx.js";
import {
  invertMat3RowMajor,
  measurePopoutBounds,
  projectUvThroughPopout,
  projectUvToPx,
  renderUiPopout,
  type OverlayScreenContext,
  type UiPopoutMeasureParams,
} from "./popout.js";
import { computeReferenceScale } from "./presets.js";
import type {
  CounterConfig,
  EdgeScrimConfig,
  OverlayKeyframe2D,
  OverlayKind,
  OverlaySlotId,
  ResolvedOverlay,
  SafeZonePresetId,
} from "./schema.js";
import {
  measureCalloutPointerBounds,
  measureHighlightSweepBounds,
  measureOdometerBounds,
  measureSplitCurtainBounds,
  renderCalloutPointer,
  renderHighlightSweepText,
  renderOdometerCounter,
  renderSplitCurtainText,
  type CalloutPointerMeasureParams,
  type HighlightSweepMeasureParams,
  type OdometerMeasureParams,
  type SplitCurtainMeasureParams,
} from "./text-fx.js";

interface CanvasTextMetricsLike {
  width: number;
  actualBoundingBoxAscent?: number;
  actualBoundingBoxDescent?: number;
}

interface CanvasGradientLike {
  addColorStop(offset: number, color: string): void;
}

interface CanvasImageLike {
  readonly width: number;
  readonly height: number;
}

interface CanvasContext2DLike {
  font: string;
  letterSpacing: string;
  fillStyle: string | CanvasGradientLike | object;
  strokeStyle: string | CanvasGradientLike | object;
  lineWidth: number;
  lineCap?: "butt" | "round" | "square";
  lineJoin?: "bevel" | "miter" | "round";
  globalAlpha: number;
  textAlign: "left" | "center" | "right" | "start" | "end";
  textBaseline: "top" | "middle" | "alphabetic" | "bottom" | "hanging" | "ideographic";
  shadowColor: string;
  shadowBlur: number;
  shadowOffsetX: number;
  shadowOffsetY: number;
  filter?: string;
  clearRect(x: number, y: number, w: number, h: number): void;
  save(): void;
  restore(): void;
  translate(x: number, y: number): void;
  rotate(angleRad: number): void;
  scale(x: number, y: number): void;
  beginPath(): void;
  arc(x: number, y: number, r: number, startAngle: number, endAngle: number, counterclockwise?: boolean): void;
  rect(x: number, y: number, w: number, h: number): void;
  clip(): void;
  moveTo(x: number, y: number): void;
  lineTo(x: number, y: number): void;
  quadraticCurveTo(cpx: number, cpy: number, x: number, y: number): void;
  bezierCurveTo(cp1x: number, cp1y: number, cp2x: number, cp2y: number, x: number, y: number): void;
  closePath(): void;
  fill(): void;
  fillRect(x: number, y: number, w: number, h: number): void;
  stroke(): void;
  setLineDash(segments: number[]): void;
  createLinearGradient(x0: number, y0: number, x1: number, y1: number): CanvasGradientLike;
  createRadialGradient(x0: number, y0: number, r0: number, x1: number, y1: number, r1: number): CanvasGradientLike;
  measureText(text: string): CanvasTextMetricsLike;
  fillText(text: string, x: number, y: number): void;
  drawImage(image: CanvasImageLike, x: number, y: number, w: number, h: number): void;
  createImageData(w: number, h: number): { readonly data: Uint8ClampedArray };
  putImageData(imgData: { readonly data: ArrayBufferView }, dx: number, dy: number): void;
  getImageData(sx: number, sy: number, sw: number, sh: number): { readonly data: Uint8ClampedArray };
}

interface CanvasInstanceLike {
  readonly width: number;
  readonly height: number;
  getContext(kind: "2d"): CanvasContext2DLike;
}

interface GlobalFontsLike {
  families: Array<{ family: string }>;
  registerFromPath(fontPath: string, alias?: string): unknown;
}

interface CanvasModuleLike {
  createCanvas(width: number, height: number): CanvasInstanceLike;
  loadImage(source: string | Buffer): Promise<CanvasImageLike>;
  GlobalFonts: GlobalFontsLike;
}

export interface CanvasSupportReport {
  available: boolean;
  fontCount: number;
  sampleFamilies: string[];
}

export interface PixelRect {
  x: number;
  y: number;
  width: number;
  height: number;
  label?: string;
}

export interface SafeZoneLayout {
  preset: SafeZonePresetId;
  safeRect: PixelRect;
  obstructedRects: PixelRect[];
}

export interface RichTextSpan {
  text: string;
  highlighted: boolean;
}

export interface OverlayAnimState {
  visible: boolean;
  opacity: number;
  translateXPx: number;
  translateYPx: number;
  scale: number;
  rotationDeg: number;
  revealRatio: number;
  blurPx: number;
  enterProgress: number;
  lifeProgress: number;
  counterProgress: number;
  donutProgress: number;
  elapsedSec: number;
  stateKey: string;
}

export interface ShotEdgeScrimWindow {
  startSec: number;
  endSec: number;
  edgeScrims: EdgeScrimConfig[];
}

export interface ShotDeviceBoundsWindow {
  startSec: number;
  endSec: number;
  deviceBbox: { x: number; y: number; width: number; height: number };
  screenBbox?: { x: number; y: number; width: number; height: number };
}

export interface OverlaySession {
  readonly width: number;
  readonly height: number;
  renderFrameRgba(timeSec: number, screenContexts?: readonly OverlayScreenContext[]): Uint8Array | null;
}

export interface MeasuredOverlayPlacement {
  overlay: ResolvedOverlay;
  rect: PixelRect;
  lines: string[];
}

export interface OverlayMeasurer {
  measureAtTime(timeSec: number, screenContexts?: readonly OverlayScreenContext[]): MeasuredOverlayPlacement[];
}

let cachedCanvasMod: CanvasModuleLike | null | undefined;

function isCanvasModule(candidate: unknown): candidate is CanvasModuleLike {
  if (typeof candidate !== "object" || candidate === null) return false;
  const record = candidate as Record<string, unknown>;
  return (
    typeof record.createCanvas === "function" &&
    typeof record.loadImage === "function" &&
    typeof record.GlobalFonts === "object" &&
    record.GlobalFonts !== null
  );
}

function tryRequireFromPaths(dirs: string[]): CanvasModuleLike | null {
  const req = createRequire(import.meta.url);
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

async function loadCanvasModule(): Promise<CanvasModuleLike | null> {
  if (cachedCanvasMod !== undefined) return cachedCanvasMod;
  try {
    const imported: unknown = await import("@napi-rs/canvas");
    if (isCanvasModule(imported)) {
      cachedCanvasMod = imported;
      return imported;
    }
  } catch {
    // Fall through to NODE_PATH / Sandbox global lookup.
  }
  const envPaths = (process.env.NODE_PATH ?? "").split(path.delimiter).filter(Boolean);
  const searchDirs = [...envPaths, "/usr/local/lib/node_modules", process.cwd()];
  const found = tryRequireFromPaths(searchDirs);
  cachedCanvasMod = found;
  return found;
}

async function requireCanvasModule(): Promise<CanvasModuleLike> {
  const mod = await loadCanvasModule();
  if (!mod) {
    throw new Error(
      "@napi-rs/canvas is required for Step 3 overlays or safe-zone guides. Install @napi-rs/canvas or ensure NODE_PATH includes it.",
    );
  }
  return mod;
}

export async function probeCanvasSupport(): Promise<CanvasSupportReport> {
  const mod = await loadCanvasModule();
  if (!mod) return { available: false, fontCount: 0, sampleFamilies: [] };
  const families = mod.GlobalFonts.families.map((entry) => entry.family);
  return { available: true, fontCount: families.length, sampleFamilies: families.slice(0, 12) };
}

async function assertReadableNonEmptyFile(filePath: string, label: string): Promise<void> {
  let fileStat;
  try {
    fileStat = await stat(filePath);
  } catch {
    throw new Error(`${label} file not found or unreadable: "${filePath}"`);
  }
  if (!fileStat.isFile() || fileStat.size <= 0) {
    throw new Error(`${label} file is empty or not a regular file: "${filePath}"`);
  }
}

function registerOverlayFont(mod: CanvasModuleLike, fontPath: string, fontFamily: string, overlayId: string): void {
  const registered = mod.GlobalFonts.registerFromPath(fontPath, fontFamily);
  if (registered === null || registered === undefined) {
    throw new Error(`Overlay font (${overlayId}) could not be registered from "${fontPath}"`);
  }
}

export async function validateOverlayAssets(overlays: ResolvedOverlay[]): Promise<void> {
  if (overlays.length === 0) return;
  const mod = await requireCanvasModule();
  for (const item of overlays) {
    if (item.fontPath) {
      await assertReadableNonEmptyFile(item.fontPath, `Overlay font (${item.id})`);
      registerOverlayFont(mod, item.fontPath, item.fontFamily, item.id);
    }
    if ((item.kind === "logo" || item.kind === "callout") && item.imagePath) {
      await assertReadableNonEmptyFile(item.imagePath, `Overlay image (${item.id})`);
      await mod.loadImage(item.imagePath);
    }
    if (item.kind === "callout" && item.callout?.iconPath) {
      await assertReadableNonEmptyFile(item.callout.iconPath, `Overlay callout icon (${item.id})`);
      await mod.loadImage(item.callout.iconPath);
    }
    if (item.kind === "motion_asset" && item.motionAsset?.kind === "external") {
      if (item.motionAsset.framePaths && item.motionAsset.framePaths.length > 0) {
        for (let i = 0; i < item.motionAsset.framePaths.length; i++) {
          const framePath = item.motionAsset.framePaths[i]!;
          await assertReadableNonEmptyFile(framePath, `Overlay motion_asset frame #${i} (${item.id})`);
          await mod.loadImage(framePath);
        }
      }
      const singlePath = item.motionAsset.imagePath ?? (!item.motionAsset.framePaths?.length ? item.imagePath : undefined);
      if (singlePath) {
        await assertReadableNonEmptyFile(singlePath, `Overlay motion_asset image (${item.id})`);
        await mod.loadImage(singlePath);
      }
    }
  }
}

function makeRect(x: number, y: number, width: number, height: number, label?: string): PixelRect {
  return {
    x: Math.round(x),
    y: Math.round(y),
    width: Math.max(0, Math.round(width)),
    height: Math.max(0, Math.round(height)),
    ...(label ? { label } : {}),
  };
}

/**
 * Pure safe-zone geometry for vertical social platforms (`tiktok`, `reels`, `shorts`)
 * and general broadcast-safe margins (`none` or landscape/square frames).
 */
export function getSafeZoneRects(
  preset: SafeZonePresetId,
  width: number,
  height: number,
): SafeZoneLayout {
  if (preset === "none") {
    const isVert = height > width * 1.2;
    const topPad = isVert ? height * 0.06 : height * 0.06;
    const bottomPad = isVert ? height * 0.08 : height * 0.065;
    const sidePad = width * 0.08;
    return {
      preset,
      safeRect: makeRect(sidePad, topPad, width - sidePad * 2, height - topPad - bottomPad),
      obstructedRects: [],
    };
  }
  if (height <= width * 1.2) {
    const padX = width * 0.06;
    const padY = height * 0.08;
    return {
      preset,
      safeRect: makeRect(padX, padY, width - padX * 2, height - padY * 2),
      obstructedRects: [makeRect(0, 0, width, padY, "TOP"), makeRect(0, height - padY, width, padY, "BOTTOM")],
    };
  }
  const topPx = height * (preset === "tiktok" ? 0.11 : preset === "reels" ? 0.13 : 0.12);
  const bottomPx = height * (preset === "tiktok" ? 0.24 : preset === "reels" ? 0.22 : 0.2);
  const rightPx = width * (preset === "tiktok" ? 0.15 : 0.14);
  const leftPx = width * 0.05;
  return {
    preset,
    safeRect: makeRect(leftPx, topPx, width - leftPx - rightPx, height - topPx - bottomPx),
    obstructedRects: [
      makeRect(0, 0, width, topPx, `${preset.toUpperCase()} TOP`),
      makeRect(width - rightPx, height * 0.42, rightPx, height * 0.36, "ICONS"),
      makeRect(0, height - bottomPx, width, bottomPx, `${preset.toUpperCase()} CAPTION`),
    ],
  };
}

export function getOverlaySlotBounds(
  slot: OverlaySlotId,
  width: number,
  height: number,
  safeZone: SafeZonePresetId = "none",
): PixelRect {
  const { safeRect } = getSafeZoneRects(safeZone, width, height);
  if (slot === "center") {
    return makeRect(safeRect.x, safeRect.y, safeRect.width, safeRect.height);
  }
  if (slot === "top_safe") {
    return makeRect(safeRect.x, safeRect.y, safeRect.width, safeRect.height * 0.34);
  }
  if (slot === "bottom_safe") {
    const boxH = safeRect.height * 0.32;
    return makeRect(safeRect.x, safeRect.y + safeRect.height - boxH, safeRect.width, boxH);
  }
  if (slot === "left_col") {
    return makeRect(safeRect.x, safeRect.y + safeRect.height * 0.12, safeRect.width * 0.44, safeRect.height * 0.76);
  }
  const colW = safeRect.width * 0.44;
  return makeRect(safeRect.x + safeRect.width - colW, safeRect.y + safeRect.height * 0.12, colW, safeRect.height * 0.76);
}

function easeOutCubic(t: number): number {
  const clamped = Math.max(0, Math.min(1, t));
  return 1 - Math.pow(1 - clamped, 3);
}

function easeOutBack(t: number): number {
  const u = Math.max(0, Math.min(1, t));
  const c1 = 1.70158;
  const c3 = c1 + 1;
  return 1 + c3 * Math.pow(u - 1, 3) + c1 * Math.pow(u - 1, 2);
}

/**
 * Parses inline `*highlighted*` accent spans (supporting `\*` escape) into typed segments.
 */
export function parseInlineRichText(raw: string): RichTextSpan[] {
  const spans: RichTextSpan[] = [];
  let buf = "";
  let highlighted = false;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i]!;
    if (ch === "\\" && raw[i + 1] === "*") {
      buf += "*";
      i += 1;
      continue;
    }
    if (ch === "*") {
      if (buf.length > 0) spans.push({ text: buf, highlighted });
      buf = "";
      highlighted = !highlighted;
      continue;
    }
    buf += ch;
  }
  if (buf.length > 0) spans.push({ text: buf, highlighted });
  return spans;
}

/**
 * Formats an animated numeric counter value at progress in `[0, 1]`.
 */
export function formatCounterValue(counter: CounterConfig, progress: number): string {
  const eased = easeOutCubic(progress);
  const current = counter.from + (counter.to - counter.from) * eased;
  const formatted = new Intl.NumberFormat(counter.locale, {
    minimumFractionDigits: counter.decimals,
    maximumFractionDigits: counter.decimals,
  }).format(current);
  return `${counter.prefix ?? ""}${formatted}${counter.suffix ?? ""}`;
}

function isSpatialFxOverlayKind(kind: OverlayKind): boolean {
  return (
    kind === "ui_popout" ||
    kind === "tap_ripple" ||
    kind === "shockwave_ring" ||
    kind === "motion_asset" ||
    kind === "callout_pointer" ||
    kind === "lens_magnifier" ||
    kind === "route_trace" ||
    kind === "pulse_beacon"
  );
}

function resolveAnimMotion(
  anim: ResolvedOverlay["enterAnimation"],
  rawProgress: number,
  isExit: boolean,
  slot: OverlaySlotId,
  width: number,
  height: number,
): { opacity: number; translateXPx: number; translateYPx: number; scale: number; revealRatio: number; blurPx: number } {
  const clampedP = Math.max(0, Math.min(1, rawProgress));
  const eased = easeOutCubic(clampedP);
  const factor = isExit ? 1 - eased : eased;
  const inv = 1 - factor;
  if (anim === "none") return { opacity: 1, translateXPx: 0, translateYPx: 0, scale: 1, revealRatio: 1, blurPx: 0 };
  if (anim === "fade_up") {
    return { opacity: factor, translateXPx: 0, translateYPx: inv * Math.round(height * 0.025), scale: 1, revealRatio: 1, blurPx: 0 };
  }
  if (anim === "slide_in") {
    const dir = slot === "right_col" ? 1 : -1;
    return { opacity: factor, translateXPx: dir * inv * Math.round(width * 0.06), translateYPx: 0, scale: 1, revealRatio: 1, blurPx: 0 };
  }
  if (anim === "scale_pop") {
    return { opacity: factor, translateXPx: 0, translateYPx: 0, scale: 0.86 + 0.14 * factor, revealRatio: 1, blurPx: 0 };
  }
  if (anim === "scale_implode") {
    if (isExit) {
      const accel = clampedP * clampedP;
      const scale = Math.max(0.001, 1 - accel);
      const fadeStart = 0.45;
      const fadeP = clampedP <= fadeStart ? 0 : (clampedP - fadeStart) / (1 - fadeStart);
      const opacity = Math.max(0, 1 - fadeP * fadeP);
      return { opacity, translateXPx: 0, translateYPx: 0, scale, revealRatio: 1, blurPx: 0 };
    }
    return { opacity: Math.min(1, eased * 1.4), translateXPx: 0, translateYPx: 0, scale: Math.max(0.001, eased), revealRatio: 1, blurPx: 0 };
  }
  if (anim === "spring_pop") {
    const spring = isExit ? factor : easeOutBack(clampedP);
    return { opacity: Math.min(1, factor * 1.4), translateXPx: 0, translateYPx: 0, scale: 0.78 + 0.22 * spring, revealRatio: 1, blurPx: 0 };
  }
  if (anim === "blur_in") {
    const maxBlur = Math.max(2, Math.round(14 * computeReferenceScale(width, height)));
    return { opacity: factor, translateXPx: 0, translateYPx: inv * Math.round(height * 0.012), scale: 1 + 0.05 * inv, revealRatio: 1, blurPx: Number((inv * maxBlur).toFixed(2)) };
  }
  if (
    anim === "word_stagger" ||
    anim === "char_blur_in" ||
    anim === "line_stagger" ||
    anim === "highlight_sweep" ||
    anim === "split_curtain"
  ) {
    return { opacity: isExit ? factor : 1, translateXPx: 0, translateYPx: isExit ? inv * Math.round(height * 0.018) : 0, scale: 1, revealRatio: 1, blurPx: 0 };
  }
  return { opacity: Math.min(1, factor * 1.25), translateXPx: 0, translateYPx: 0, scale: 1, revealRatio: factor, blurPx: 0 };
}

function evalChannel2D(
  keyframes: readonly OverlayKeyframe2D[],
  elapsedSec: number,
  pick: (kf: OverlayKeyframe2D) => number | undefined,
  defaultValue: number,
): number {
  const track = keyframes
    .filter((kf) => pick(kf) !== undefined)
    .map((kf) => ({ timeSec: kf.timeSec, value: pick(kf)!, easing: kf.easing }));
  return evaluateScalarKeyframes(track, elapsedSec, defaultValue);
}

/**
 * Evaluates a 2D keyframe track (`offsetXPx`, `offsetYPx`, `scale`, `rotationDeg`, `opacity`, `blurPx`)
 * at `elapsedSec` relative to overlay start, interpolating each property independently.
 */
export function evaluateOverlayKeyframes2D(
  keyframes: readonly OverlayKeyframe2D[],
  elapsedSec: number,
): {
  offsetXPx: number;
  offsetYPx: number;
  scale: number;
  rotationDeg: number;
  opacity: number;
  blurPx: number;
} {
  if (!Number.isFinite(elapsedSec)) {
    throw new Error(`Invalid elapsedSec (${String(elapsedSec)}) for evaluateOverlayKeyframes2D`);
  }
  if (keyframes.length === 0) {
    return { offsetXPx: 0, offsetYPx: 0, scale: 1, rotationDeg: 0, opacity: 1, blurPx: 0 };
  }
  return {
    offsetXPx: evalChannel2D(keyframes, elapsedSec, (k) => k.offsetXPx, 0),
    offsetYPx: evalChannel2D(keyframes, elapsedSec, (k) => k.offsetYPx, 0),
    scale: Math.max(0.001, evalChannel2D(keyframes, elapsedSec, (k) => k.scale, 1)),
    rotationDeg: evalChannel2D(keyframes, elapsedSec, (k) => k.rotationDeg, 0),
    opacity: Math.max(0, Math.min(1, evalChannel2D(keyframes, elapsedSec, (k) => k.opacity, 1))),
    blurPx: Math.max(0, evalChannel2D(keyframes, elapsedSec, (k) => k.blurPx, 0)),
  };
}

const NEUTRAL_ANIM_MOTION = { opacity: 1, translateXPx: 0, translateYPx: 0, scale: 1, revealRatio: 1, blurPx: 0 };

function resolveBaseEnterExit(
  overlay: ResolvedOverlay,
  elapsed: number,
  remaining: number,
  span: number,
  width: number,
  height: number,
): { motion: ReturnType<typeof resolveAnimMotion>; enterProgress: number; phaseKey: string } {
  const enterDur = Math.min(overlay.enterDurationSec, span * 0.45);
  const exitDur = Math.min(overlay.exitDurationSec, span * 0.45);
  const isLifetimeFx =
    overlay.kind === "tap_ripple" ||
    overlay.kind === "shockwave_ring" ||
    overlay.kind === "motion_asset" ||
    overlay.kind === "route_trace" ||
    overlay.kind === "pulse_beacon";
  if (isLifetimeFx) {
    if (exitDur > 1e-4 && remaining < exitDur && overlay.exitAnimation === "scale_implode") {
      const rawP = Math.max(0, Math.min(1, 1 - remaining / exitDur));
      return { motion: resolveAnimMotion(overlay.exitAnimation, rawP, true, overlay.slot, width, height), enterProgress: 1, phaseKey: `out:${Math.round(rawP * 1000)}` };
    }
    return { motion: NEUTRAL_ANIM_MOTION, enterProgress: 1, phaseKey: "hold" };
  }
  if (overlay.kind === "ui_popout" || overlay.kind === "lens_magnifier" || overlay.kind === "callout_pointer") {
    if (enterDur > 1e-4 && elapsed < enterDur && overlay.enterAnimation !== "none") {
      const rawP = Math.max(0, Math.min(1, elapsed / enterDur));
      return { motion: NEUTRAL_ANIM_MOTION, enterProgress: rawP, phaseKey: `in:${Math.round(rawP * 1000)}` };
    }
    if (exitDur > 1e-4 && remaining < exitDur && overlay.exitAnimation !== "none") {
      const rawP = Math.max(0, Math.min(1, 1 - remaining / exitDur));
      if (overlay.exitAnimation === "scale_implode") {
        return { motion: resolveAnimMotion(overlay.exitAnimation, rawP, true, overlay.slot, width, height), enterProgress: 1, phaseKey: `out:${Math.round(rawP * 1000)}` };
      }
      const fadeOut = 1 - easeOutCubic(rawP);
      return {
        motion: { opacity: fadeOut, translateXPx: 0, translateYPx: 0, scale: 1, revealRatio: 1, blurPx: 0 },
        enterProgress: overlay.kind === "callout_pointer" ? 1 : fadeOut,
        phaseKey: `out:${Math.round(rawP * 1000)}`,
      };
    }
    return { motion: NEUTRAL_ANIM_MOTION, enterProgress: 1, phaseKey: "hold" };
  }
  const hasWordTimings = Boolean(overlay.wordTimingsSec && overlay.wordTimingsSec.length > 0);
  if (enterDur > 1e-4 && elapsed < enterDur && overlay.enterAnimation !== "none") {
    const rawP = Math.max(0, Math.min(1, elapsed / enterDur));
    if (hasWordTimings && (overlay.enterAnimation === "fade_up" || overlay.enterAnimation === "word_stagger" || overlay.enterAnimation === "line_stagger")) {
      return { motion: NEUTRAL_ANIM_MOTION, enterProgress: rawP, phaseKey: `in:${Math.round(rawP * 1000)}` };
    }
    return { motion: resolveAnimMotion(overlay.enterAnimation, rawP, false, overlay.slot, width, height), enterProgress: rawP, phaseKey: `in:${Math.round(rawP * 1000)}` };
  }
  if (exitDur > 1e-4 && remaining < exitDur && overlay.exitAnimation !== "none") {
    const rawP = Math.max(0, Math.min(1, 1 - remaining / exitDur));
    return { motion: resolveAnimMotion(overlay.exitAnimation, rawP, true, overlay.slot, width, height), enterProgress: 1, phaseKey: `out:${Math.round(rawP * 1000)}` };
  }
  return { motion: NEUTRAL_ANIM_MOTION, enterProgress: 1, phaseKey: "hold" };
}

export function computeOverlayAnimState(
  overlay: ResolvedOverlay,
  timeSec: number,
  width: number,
  height: number,
): OverlayAnimState {
  if (timeSec < overlay.startSec - 1e-6 || timeSec >= overlay.endSec - 1e-6) {
    return { visible: false, opacity: 0, translateXPx: 0, translateYPx: 0, scale: 1, rotationDeg: 0, revealRatio: 0, blurPx: 0, enterProgress: 0, lifeProgress: 0, counterProgress: 0, donutProgress: 0, elapsedSec: 0, stateKey: "off" };
  }
  const span = Math.max(1e-4, overlay.endSec - overlay.startSec);
  const elapsed = Math.max(0, timeSec - overlay.startSec);
  const remaining = Math.max(0, overlay.endSec - timeSec);
  const lifeProgress = Math.max(0, Math.min(1, elapsed / span));
  const activeCounter = overlay.counter ?? overlay.donut?.centerCounter;
  const countDur = activeCounter?.countDurationSec ?? Math.min(1.0, span * 0.65);
  const counterProgress = activeCounter ? Math.min(1, elapsed / Math.max(0.05, countDur)) : 1;
  const donutDur = overlay.donut?.sweepDurationSec ?? 0;
  const donutProgress = overlay.kind === "donut_chart" && donutDur > 1e-4 ? Math.min(1, elapsed / donutDur) : 1;
  const { motion, enterProgress, phaseKey } = resolveBaseEnterExit(overlay, elapsed, remaining, span, width, height);
  const kf = overlay.keyframes && overlay.keyframes.length >= 2 ? evaluateOverlayKeyframes2D(overlay.keyframes, elapsed) : null;
  const refScale = computeReferenceScale(width, height);
  const opacity = Math.max(0, Math.min(1, motion.opacity * overlay.opacity * (kf ? kf.opacity : 1)));
  const translateXPx = motion.translateXPx + (kf ? kf.offsetXPx * refScale : 0);
  const translateYPx = motion.translateYPx + (kf ? kf.offsetYPx * refScale : 0);
  const scale = Math.max(0.001, motion.scale * (kf ? kf.scale : 1));
  const rotationDeg = overlay.rotationDeg + (kf ? kf.rotationDeg : 0);
  const blurPx = Math.max(0, Math.max(motion.blurPx, kf ? kf.blurPx * refScale : 0));
  const staggerKey = activeCounter && activeCounter.staggerSec > 0 && elapsed < activeCounter.staggerSec * 2 + 0.35 ? `:st${Math.round(elapsed * 100)}` : "";
  const isOdometer = activeCounter?.style === "odometer_roll";
  const countKey = activeCounter
    ? isOdometer
      ? `:odo${Math.round(counterProgress * 1000)}`
      : counterProgress < 0.999
        ? `:c${Math.round(counterProgress * 1000)}`
        : ""
    : "";
  const donutKey = overlay.kind === "donut_chart" && donutProgress < 0.999 ? `:d${Math.round(donutProgress * 1000)}` : "";
  const textFxKey =
    overlay.enterAnimation === "highlight_sweep"
      ? `:hs${Math.round(enterProgress * 1000)}`
      : overlay.enterAnimation === "split_curtain"
        ? `:sc${Math.round(enterProgress * 1000)}`
        : "";
  const fxKey =
    overlay.kind === "tap_ripple" ||
    overlay.kind === "shockwave_ring" ||
    overlay.kind === "motion_asset" ||
    overlay.kind === "route_trace" ||
    overlay.kind === "pulse_beacon"
      ? `:fx${Math.round(lifeProgress * 1000)}`
      : overlay.kind === "ui_popout"
        ? `:pop${Math.round(enterProgress * 1000)}`
        : overlay.kind === "lens_magnifier"
          ? `:lens${Math.round(enterProgress * 1000)}`
          : overlay.kind === "callout_pointer"
            ? `:cp${Math.round(enterProgress * 1000)}`
            : "";
  let wordTimingKey = "";
  if (overlay.wordTimingsSec && overlay.wordTimingsSec.length > 0) {
    let maxWt = 0;
    for (const wt of overlay.wordTimingsSec) {
      if (wt > maxWt) maxWt = wt;
    }
    const revealDur = Math.max(0.01, overlay.wordRevealDurationSec ?? 0.16);
    if (elapsed <= maxWt + revealDur + 0.04) {
      wordTimingKey = `:wt${Math.round(elapsed * 1000)}`;
    }
  }
  const kfKey = kf ? `:k${Math.round(translateXPx)}_${Math.round(translateYPx)}_${Math.round(scale * 100)}_${Math.round(rotationDeg * 10)}_${Math.round(opacity * 100)}_${Math.round(blurPx * 10)}` : "";
  return {
    visible: true, opacity, translateXPx, translateYPx, scale, rotationDeg,
    revealRatio: motion.revealRatio, blurPx, enterProgress, lifeProgress, counterProgress, donutProgress, elapsedSec: elapsed,
    stateKey: `${phaseKey}${countKey}${staggerKey}${donutKey}${textFxKey}${fxKey}${wordTimingKey}${kfKey}`,
  };
}

function drawRoundedRectPath(
  ctx: CanvasContext2DLike,
  x: number,
  y: number,
  w: number,
  h: number,
  radius: number,
): void {
  const r = Math.max(0, Math.min(radius, w / 2, h / 2));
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

function rgbaCss(rgb: [number, number, number], alpha: number): string {
  return `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${Math.max(0, Math.min(1, alpha)).toFixed(3)})`;
}

function balanceTwoLineBreak(ctx: CanvasContext2DLike, words: string[], maxWidthPx: number): string[] | null {
  let bestPair: string[] | null = null;
  let bestDiff = Number.POSITIVE_INFINITY;
  for (let split = 1; split < words.length; split++) {
    const first = words.slice(0, split).join(" ");
    const second = words.slice(split).join(" ");
    const w1 = ctx.measureText(first).width;
    const w2 = ctx.measureText(second).width;
    if (w1 <= maxWidthPx && w2 <= maxWidthPx) {
      const diff = Math.abs(w1 - w2);
      if (diff < bestDiff) {
        bestDiff = diff;
        bestPair = [first, second];
      }
    }
  }
  return bestPair;
}

function wrapTextLines(ctx: CanvasContext2DLike, text: string, maxWidthPx: number, balance: boolean): string[] {
  const lines: string[] = [];
  for (const paragraph of text.split(/\r?\n/)) {
    const words = paragraph.trim().split(/\s+/).filter(Boolean);
    if (words.length === 0) continue;
    const full = words.join(" ");
    if (ctx.measureText(full).width <= maxWidthPx) {
      lines.push(full);
      continue;
    }
    if (balance && words.length >= 2) {
      const balanced = balanceTwoLineBreak(ctx, words, maxWidthPx);
      if (balanced) {
        lines.push(...balanced);
        continue;
      }
    }
    let current = words[0]!;
    for (let i = 1; i < words.length; i++) {
      const candidate = `${current} ${words[i]!}`;
      if (ctx.measureText(candidate).width <= maxWidthPx) {
        current = candidate;
      } else {
        lines.push(current);
        current = words[i]!;
      }
    }
    lines.push(current);
  }
  return lines;
}

const SERIF_PATTERN = /playfair|georgia|cambria|serif|garamond|merriweather|lora|baskerville/i;

function buildFontCss(
  overlay: ResolvedOverlay,
  scale: number,
): { fontCss: string; fontSizePx: number; letterSpacingCss: string } {
  const fontSizePx = Math.max(10, Math.round(overlay.fontSizePx * scale));
  const fallback = SERIF_PATTERN.test(overlay.fontFamily)
    ? `"Playfair Display", "Noto Serif", "Cambria", "Times New Roman", serif`
    : `"Be Vietnam Pro", "Inter", "Segoe UI Variable", "Segoe UI", "Noto Sans", "Roboto", "Helvetica Neue", Arial, sans-serif`;
  const stack = `"${overlay.fontFamily}", ${fallback}`;
  const trackingPx = overlay.letterSpacingEm * fontSizePx;
  return {
    fontCss: `${overlay.fontWeight} ${fontSizePx}px ${stack}`,
    fontSizePx,
    letterSpacingCss: `${trackingPx.toFixed(2)}px`,
  };
}

interface LoadedOverlayAssets {
  images: Map<string, CanvasImageLike>;
  imageSequences: Map<string, CanvasImageLike[]>;
}

interface MeasuredOverlayBlock {
  overlay: ResolvedOverlay;
  anim: OverlayAnimState;
  lines: string[];
  richLines?: RichTextSpan[][];
  fontCss: string;
  letterSpacingCss: string;
  fontSizePx: number;
  lineHeightPx: number;
  opticalAscent: number;
  opticalDescent: number;
  contentW: number;
  contentH: number;
  padX: number;
  padY: number;
  boxW: number;
  boxH: number;
  logoImage?: CanvasImageLike;
  iconImage?: CanvasImageLike;
  counterValue?: string;
  subtitleLines?: string[];
  spatialCenter?: { x: number; y: number };
  spatialRect?: PixelRect;
  screenContext?: OverlayScreenContext;
  textFxOffsetX?: number;
  textFxOffsetY?: number;
  textFxMaxWidthPx?: number;
  calloutPointerLayout?: {
    title: string;
    targetX: number;
    targetY: number;
    cardX: number;
    cardY: number;
  };
  lensCenter?: { x: number; y: number; explicit: boolean };
}

function consumeRichChar(
  flatChars: Array<{ ch: string; highlighted: boolean }>,
  state: { cursor: number },
  targetCh: string,
): boolean {
  if (targetCh === " ") {
    const hi = flatChars[state.cursor]?.highlighted ?? false;
    while (state.cursor < flatChars.length && /\s/.test(flatChars[state.cursor]!.ch)) state.cursor++;
    return hi;
  }
  while (state.cursor < flatChars.length && flatChars[state.cursor]!.ch === "\n") state.cursor++;
  const hi = flatChars[state.cursor]?.highlighted ?? false;
  if (state.cursor < flatChars.length) state.cursor++;
  return hi;
}

function mapSingleRichLine(
  flatChars: Array<{ ch: string; highlighted: boolean }>,
  state: { cursor: number },
  line: string,
): RichTextSpan[] {
  while (state.cursor < flatChars.length && /\s/.test(flatChars[state.cursor]!.ch)) state.cursor++;
  const lineSpans: RichTextSpan[] = [];
  let buf = "";
  let currHi = false;
  for (const targetCh of line) {
    const hi = consumeRichChar(flatChars, state, targetCh);
    if (buf.length > 0 && hi !== currHi) {
      lineSpans.push({ text: buf, highlighted: currHi });
      buf = "";
    }
    currHi = hi;
    buf += targetCh;
  }
  if (buf.length > 0) lineSpans.push({ text: buf, highlighted: currHi });
  return lineSpans;
}

function mapRichTextToLines(spans: RichTextSpan[], plainLines: string[]): RichTextSpan[][] {
  const flatChars: Array<{ ch: string; highlighted: boolean }> = [];
  for (const span of spans) {
    for (const ch of span.text) flatChars.push({ ch, highlighted: span.highlighted });
  }
  const state = { cursor: 0 };
  return plainLines.map((line) => mapSingleRichLine(flatChars, state, line));
}

function measureLogoBlock(
  overlay: ResolvedOverlay,
  anim: OverlayAnimState,
  maxBoxW: number,
  scale: number,
  logoImages: Map<string, CanvasImageLike>,
): MeasuredOverlayBlock {
  const image = logoImages.get(overlay.id);
  const maxH = Math.max(16, Math.round((overlay.maxHeightPx ?? (overlay.kind === "callout" ? 320 : 72)) * scale));
  const aspect = image && image.height > 0 ? image.width / image.height : 1;
  const contentW = Math.min(maxBoxW, Math.round(maxH * aspect));
  const contentH = Math.max(12, Math.round(contentW / Math.max(0.1, aspect)));
  const pad = overlay.backdrop ? Math.round(overlay.backdrop.paddingPx * scale) : 0;
  return {
    overlay, anim, lines: [], fontCss: "", letterSpacingCss: "0px", fontSizePx: 0, lineHeightPx: 0,
    opticalAscent: 0, opticalDescent: 0, contentW, contentH, padX: pad, padY: pad,
    boxW: contentW + pad * 2, boxH: contentH + pad * 2, ...(image ? { logoImage: image } : {}),
  };
}

function buildOdometerParamsForOverlay(
  overlay: ResolvedOverlay,
  fontSizePx: number,
  scale: number,
  x: number,
  y: number,
): OdometerMeasureParams {
  const counter = overlay.counter!;
  const unitSizePx = counter.unitSizePx
    ? Math.max(10, Math.round(counter.unitSizePx * scale))
    : Math.max(14, Math.min(Math.round(92 * scale), Math.round(fontSizePx * 0.34)));
  const captionSizePx = counter.captionSizePx
    ? Math.max(10, Math.round(counter.captionSizePx * scale))
    : Math.max(12, Math.min(Math.round(50 * scale), Math.round(fontSizePx * 0.24)));
  const countDur = Math.max(0.05, counter.countDurationSec ?? Math.min(1.0, Math.max(0.1, overlay.endSec - overlay.startSec) * 0.65));
  const unitStaggerStart = counter.staggerSec > 0 ? Math.min(0.95, counter.staggerSec / countDur) : 0;
  const captionStaggerStart = counter.staggerSec > 0 ? Math.min(0.95, (counter.staggerSec * 2) / countDur) : 0;
  return {
    from: counter.from,
    to: counter.to,
    x,
    y,
    decimals: counter.decimals,
    locale: counter.locale,
    ...(counter.prefix !== undefined ? { prefix: counter.prefix } : {}),
    ...(counter.suffix !== undefined ? { suffix: counter.suffix } : {}),
    ...(counter.unit !== undefined ? { unit: counter.unit } : {}),
    ...(counter.caption !== undefined ? { caption: counter.caption } : {}),
    fontSizePx,
    fontFamily: overlay.fontFamily,
    fontWeight: overlay.fontWeight,
    unitSizePx,
    captionSizePx,
    unitStaggerStart,
    captionStaggerStart,
    align: "center",
    originY: "top",
    colorRgb: overlay.colorRgb,
    ...(counter.odometer?.rollCycles !== undefined ? { extraRevolutions: counter.odometer.rollCycles } : {}),
    ...(counter.odometer?.digitHeightFactor !== undefined ? { digitHeightFactor: counter.odometer.digitHeightFactor } : {}),
    ...(counter.odometer?.staggerPerDigit !== undefined ? { staggerPerDigit: counter.odometer.staggerPerDigit } : {}),
    opacity: 1,
    textShadow: overlay.textShadow,
  };
}

function buildHighlightSweepParamsForOverlay(
  overlay: ResolvedOverlay,
  fontSizePx: number,
  maxWidthPx: number,
  scale: number,
  x: number,
  y: number,
): HighlightSweepMeasureParams {
  const cfg = overlay.highlightSweep;
  return {
    text: overlay.text ?? "",
    x,
    y,
    maxWidthPx,
    fontSizePx,
    fontFamily: overlay.fontFamily,
    fontWeight: overlay.fontWeight,
    lineHeight: overlay.lineHeight,
    letterSpacingEm: overlay.letterSpacingEm,
    align: overlay.align,
    originY: "top",
    colorRgb: overlay.colorRgb,
    highlightRgb: cfg?.highlightRgb ?? overlay.accentRgb,
    ...(cfg?.direction !== undefined ? { direction: cfg.direction } : {}),
    ...(cfg?.highlightTextRgb !== undefined ? { highlightTextRgb: cfg.highlightTextRgb } : {}),
    ...(cfg?.highlightOpacity !== undefined ? { highlightOpacity: cfg.highlightOpacity } : {}),
    ...(cfg?.radiusPx !== undefined ? { highlightRadiusPx: cfg.radiusPx * scale } : {}),
    ...(cfg?.padXPx !== undefined ? { highlightPadXPx: cfg.padXPx * scale } : {}),
    ...(cfg?.padYPx !== undefined ? { highlightPadYPx: cfg.padYPx * scale } : {}),
    ...(cfg?.staggerRatio !== undefined ? { staggerRatio: cfg.staggerRatio } : {}),
    balanceLines: overlay.kind === "headline" || overlay.kind === "subheadline",
    uppercase: overlay.uppercase,
    opacity: 1,
    textShadow: overlay.textShadow,
  };
}

function buildSplitCurtainParamsForOverlay(
  overlay: ResolvedOverlay,
  fontSizePx: number,
  maxWidthPx: number,
  scale: number,
  x: number,
  y: number,
): SplitCurtainMeasureParams {
  const cfg = overlay.splitCurtain;
  const lineStaggerRatio =
    cfg?.lineStaggerRatio !== undefined
      ? cfg.lineStaggerRatio
      : cfg?.lineStaggerSec !== undefined
        ? Math.min(0.72, Math.max(0, cfg.lineStaggerSec / Math.max(0.05, overlay.enterDurationSec)))
        : undefined;
  return {
    text: overlay.text ?? "",
    x,
    y,
    direction: cfg?.direction ?? "center_h",
    maxWidthPx,
    fontSizePx,
    fontFamily: overlay.fontFamily,
    fontWeight: overlay.fontWeight,
    lineHeight: overlay.lineHeight,
    letterSpacingEm: overlay.letterSpacingEm,
    align: overlay.align,
    originY: "top",
    colorRgb: overlay.colorRgb,
    accentRgb: overlay.accentRgb,
    ...(lineStaggerRatio !== undefined ? { lineStaggerRatio } : {}),
    ...(cfg?.slideDistancePx !== undefined ? { slideDistancePx: cfg.slideDistancePx * scale } : {}),
    balanceLines: overlay.kind === "headline" || overlay.kind === "subheadline",
    uppercase: overlay.uppercase,
    opacity: 1,
    textShadow: overlay.textShadow,
  };
}

function buildCalloutPointerParamsForOverlay(
  overlay: ResolvedOverlay,
  layout: { title: string; targetX: number; targetY: number; cardX: number; cardY: number },
  scale: number,
): CalloutPointerMeasureParams {
  const cfg = overlay.calloutPointer!;
  const titleFontSizePx = Math.max(10, Math.round((cfg.titleFontSizePx ?? overlay.fontSizePx) * scale));
  const subtitleFontSizePx =
    cfg.subtitleFontSizePx !== undefined
      ? Math.max(9, Math.round(cfg.subtitleFontSizePx * scale))
      : undefined;
  return {
    targetX: layout.targetX,
    targetY: layout.targetY,
    cardX: layout.cardX,
    cardY: layout.cardY,
    title: layout.title,
    ...(cfg.subtitle !== undefined ? { subtitle: cfg.subtitle } : {}),
    lineStyle: cfg.lineStyle,
    cardOriginX: cfg.cardOriginX,
    cardOriginY: cfg.cardOriginY,
    ...(cfg.maxCardWidthPx !== undefined ? { maxCardWidthPx: cfg.maxCardWidthPx * scale } : {}),
    titleFontSizePx,
    ...(subtitleFontSizePx !== undefined ? { subtitleFontSizePx } : {}),
    fontFamily: overlay.fontFamily,
    titleFontWeight: overlay.fontWeight,
    lineHeight: overlay.lineHeight,
    cardFillRgb: cfg.cardFillRgb,
    cardOpacity: cfg.cardOpacity,
    cardRadiusPx: cfg.cardRadiusPx * scale,
    ...(cfg.cardPadXPx !== undefined ? { cardPadXPx: cfg.cardPadXPx * scale } : {}),
    ...(cfg.cardPadYPx !== undefined ? { cardPadYPx: cfg.cardPadYPx * scale } : {}),
    ...(cfg.borderRgb !== undefined ? { borderRgb: cfg.borderRgb } : {}),
    ...(cfg.borderOpacity !== undefined ? { borderOpacity: cfg.borderOpacity } : {}),
    ...(cfg.borderWidthPx !== undefined ? { borderWidthPx: cfg.borderWidthPx * scale } : {}),
    accentRgb: cfg.accentRgb ?? overlay.accentRgb,
    accentStripeSide: cfg.accentStripeSide,
    ...(cfg.accentStripeWidthPx !== undefined ? { accentStripeWidthPx: cfg.accentStripeWidthPx * scale } : {}),
    titleColorRgb: cfg.titleColorRgb ?? overlay.colorRgb,
    ...(cfg.subtitleColorRgb !== undefined ? { subtitleColorRgb: cfg.subtitleColorRgb } : {}),
    ...(cfg.lineColorRgb !== undefined ? { lineColorRgb: cfg.lineColorRgb } : {}),
    ...(cfg.lineWidthPx !== undefined ? { lineWidthPx: cfg.lineWidthPx * scale } : {}),
    ...(cfg.anchorColorRgb !== undefined ? { anchorColorRgb: cfg.anchorColorRgb } : {}),
    ...(cfg.anchorRadiusPx !== undefined ? { anchorRadiusPx: cfg.anchorRadiusPx * scale } : {}),
    elevationShadow: cfg.elevationShadow,
    opacity: cfg.opacity ?? 1,
  };
}

function measureCounterBlock(
  ctx: CanvasContext2DLike,
  overlay: ResolvedOverlay,
  anim: OverlayAnimState,
  maxBoxW: number,
  scale: number,
): MeasuredOverlayBlock {
  const counter = overlay.counter!;
  const { fontCss, fontSizePx, letterSpacingCss } = buildFontCss(overlay, scale);
  const pad = overlay.backdrop ? Math.round(overlay.backdrop.paddingPx * scale) : 0;
  if (counter.style === "odometer_roll") {
    const odoParams = buildOdometerParamsForOverlay(overlay, fontSizePx, scale, 0, 0);
    const bounds = measureOdometerBounds(ctx, odoParams);
    const contentW = Math.min(maxBoxW - pad * 2, Math.max(1, Math.ceil(bounds.width)));
    const contentH = Math.max(1, Math.ceil(bounds.height));
    return {
      overlay, anim, lines: [bounds.formattedTarget], fontCss, letterSpacingCss, fontSizePx,
      lineHeightPx: Math.round(fontSizePx * 1.05), opticalAscent: fontSizePx * 0.75, opticalDescent: fontSizePx * 0.2,
      contentW, contentH, padX: pad, padY: pad, boxW: contentW + pad * 2, boxH: contentH + pad * 2,
      counterValue: bounds.formattedTarget,
      textFxOffsetX: -bounds.x,
      textFxOffsetY: -bounds.y,
    };
  }
  const valueText = formatCounterValue(counter, anim.counterProgress);
  ctx.font = fontCss;
  ctx.letterSpacing = letterSpacingCss;
  const valW = ctx.measureText(valueText).width;
  const unitSize = counter.unitSizePx ? Math.max(10, Math.round(counter.unitSizePx * scale)) : Math.max(14, Math.min(Math.round(92 * scale), Math.round(fontSizePx * 0.34)));
  const capSize = counter.captionSizePx ? Math.max(10, Math.round(counter.captionSizePx * scale)) : Math.max(12, Math.min(Math.round(50 * scale), Math.round(fontSizePx * 0.24)));
  let maxW = valW;
  let totalH = Math.round(fontSizePx * 1.05);
  if (counter.unit) {
    ctx.font = `600 ${unitSize}px ${fontCss.split("px ")[1] ?? "sans-serif"}`;
    maxW = Math.max(maxW, ctx.measureText(counter.unit).width);
    totalH += Math.round(unitSize * 1.45);
  }
  if (counter.caption) {
    ctx.font = `400 ${capSize}px ${fontCss.split("px ")[1] ?? "sans-serif"}`;
    maxW = Math.max(maxW, ctx.measureText(counter.caption).width);
    totalH += Math.round(capSize * 1.65);
  }
  const contentW = Math.min(maxBoxW - pad * 2, Math.ceil(maxW));
  return {
    overlay, anim, lines: [valueText], fontCss, letterSpacingCss, fontSizePx, lineHeightPx: Math.round(fontSizePx * 1.05),
    opticalAscent: fontSizePx * 0.75, opticalDescent: fontSizePx * 0.2, contentW, contentH: totalH,
    padX: pad, padY: pad, boxW: contentW + pad * 2, boxH: totalH + pad * 2, counterValue: valueText,
  };
}

function measureCalloutExtras(
  ctx: CanvasContext2DLike,
  overlay: ResolvedOverlay,
  stackName: string,
  fontSizePx: number,
  innerMaxW: number,
  scale: number,
): { extraW: number; extraH: number; subtitleLines?: string[] } {
  let extraW = 0;
  let extraH = 0;
  if (overlay.callout?.badgeText || overlay.callout?.metaRightText) {
    const badgeSize = Math.max(10, Math.round(fontSizePx * 0.62));
    ctx.font = `600 ${badgeSize}px ${stackName}`;
    ctx.letterSpacing = "0.8px";
    const leftW = overlay.callout.badgeText ? ctx.measureText(overlay.callout.badgeText.toUpperCase()).width : 0;
    const rightW = overlay.callout.metaRightText ? ctx.measureText(overlay.callout.metaRightText).width + Math.round(28 * scale) : 0;
    extraW = Math.max(extraW, leftW + rightW);
    extraH += Math.round(fontSizePx * 1.12);
  }
  let subtitleLines: string[] | undefined;
  if (overlay.callout?.subtitle) {
    const subSize = Math.max(11, Math.round(fontSizePx * 0.8));
    ctx.font = `400 ${subSize}px ${stackName}`;
    ctx.letterSpacing = "0px";
    subtitleLines = wrapTextLines(ctx, overlay.callout.subtitle, innerMaxW, false);
    for (const subLine of subtitleLines) extraW = Math.max(extraW, ctx.measureText(subLine).width);
    extraH += Math.round(4 * scale) + subtitleLines.length * Math.round(subSize * 1.32);
  }
  return { extraW, extraH, ...(subtitleLines ? { subtitleLines } : {}) };
}

function measureDonutChartBlock(
  overlay: ResolvedOverlay,
  anim: OverlayAnimState,
  maxBoxW: number,
  scale: number,
): MeasuredOverlayBlock {
  const donut = overlay.donut!;
  const diameter = Math.max(48, Math.min(maxBoxW, Math.round(donut.sizePx * scale)));
  const { fontCss, fontSizePx, letterSpacingCss } = buildFontCss(overlay, scale);
  const counterValue = donut.centerCounter ? formatCounterValue(donut.centerCounter, anim.counterProgress) : undefined;
  return {
    overlay, anim, lines: counterValue ? [counterValue] : [], fontCss, letterSpacingCss, fontSizePx,
    lineHeightPx: Math.round(fontSizePx * 1.1), opticalAscent: fontSizePx * 0.74, opticalDescent: fontSizePx * 0.2,
    contentW: diameter, contentH: diameter, padX: 0, padY: 0, boxW: diameter, boxH: diameter,
    ...(counterValue ? { counterValue } : {}),
  };
}

function measureCalloutBlock(
  ctx: CanvasContext2DLike,
  overlay: ResolvedOverlay,
  anim: OverlayAnimState,
  maxBoxW: number,
  width: number,
  scale: number,
  logoImages: Map<string, CanvasImageLike>,
): MeasuredOverlayBlock {
  if (overlay.imagePath && !overlay.text) return measureLogoBlock(overlay, anim, maxBoxW, scale, logoImages);
  const { fontCss, fontSizePx, letterSpacingCss } = buildFontCss(overlay, scale);
  const padX = Math.round((overlay.callout?.paddingXPx ?? 30) * scale);
  const padY = Math.round((overlay.callout?.paddingYPx ?? 24) * scale);
  const iconImage = logoImages.get(`${overlay.id}:icon`);
  const iconSize = Math.round((overlay.callout?.iconSizePx ?? 62) * scale);
  const iconSpace = iconImage ? iconSize + Math.round(20 * scale) : 0;
  const innerMaxW = Math.max(60, maxBoxW - padX * 2 - iconSpace);
  ctx.font = fontCss;
  ctx.letterSpacing = letterSpacingCss;
  const lines = wrapTextLines(ctx, overlay.text ?? "", innerMaxW, false);
  const titleW = lines.reduce((acc, l) => Math.max(acc, ctx.measureText(l).width), 0);
  const lineHeightPx = Math.round(fontSizePx * overlay.lineHeight);
  const stackName = fontCss.split("px ")[1] ?? "sans-serif";
  const extras = measureCalloutExtras(ctx, overlay, stackName, fontSizePx, innerMaxW, scale);
  const rawContentW = Math.min(maxBoxW - padX * 2, Math.ceil(Math.max(titleW, extras.extraW) + iconSpace));
  const minBoxW = overlay.callout?.minWidthRatio ? Math.min(maxBoxW, Math.round(width * overlay.callout.minWidthRatio)) : 0;
  const boxW = Math.max(minBoxW, rawContentW + padX * 2);
  const contentW = Math.max(rawContentW, boxW - padX * 2);
  const contentH = Math.max(iconImage ? iconSize + Math.round(2 * scale) : 0, Math.max(lineHeightPx, lines.length * lineHeightPx) + extras.extraH);
  return {
    overlay, anim, lines, fontCss, letterSpacingCss, fontSizePx, lineHeightPx,
    opticalAscent: fontSizePx * 0.74, opticalDescent: fontSizePx * 0.22, contentW, contentH,
    padX, padY, boxW, boxH: contentH + padY * 2,
    ...(iconImage ? { iconImage } : {}), ...(extras.subtitleLines ? { subtitleLines: extras.subtitleLines } : {}),
  };
}

function resolveScreenContextForOverlay(
  overlay: ResolvedOverlay,
  screenContexts?: readonly OverlayScreenContext[],
): OverlayScreenContext | undefined {
  if (!screenContexts || screenContexts.length === 0) return undefined;
  if (overlay.deviceId) {
    const matched = screenContexts.find((sc) => sc.deviceId === overlay.deviceId);
    if (matched) return matched;
  }
  return screenContexts.find((sc) => sc.visible);
}

function resolveSpatialPoint(
  overlay: ResolvedOverlay,
  anim: OverlayAnimState,
  width: number,
  height: number,
  layoutSafeZone: SafeZonePresetId,
  screenContexts?: readonly OverlayScreenContext[],
): { x: number; y: number } {
  const scale = computeReferenceScale(width, height);
  const dx = overlay.offsetXPx * scale + anim.translateXPx;
  const dy = overlay.offsetYPx * scale + anim.translateYPx;
  if (overlay.screenUv) {
    const sc = resolveScreenContextForOverlay(overlay, screenContexts);
    if (sc && sc.visible) {
      const invH = invertMat3RowMajor(sc.homographyPxToUv);
      if (invH) {
        const pt = projectUvToPx(invH, overlay.screenUv[0], overlay.screenUv[1]);
        if (pt) return { x: pt[0] + dx, y: pt[1] + dy };
      }
    }
  }
  if (overlay.anchor) {
    return {
      x: overlay.anchor.xRatio * width + dx,
      y: overlay.anchor.yRatio * height + dy,
    };
  }
  const slotBox = getOverlaySlotBounds(overlay.slot, width, height, layoutSafeZone);
  return {
    x: slotBox.x + slotBox.width * 0.5 + dx,
    y: slotBox.y + slotBox.height * 0.5 + dy,
  };
}

function projectScreenUvOrFallback(
  uv: readonly [number, number],
  width: number,
  height: number,
  sc?: OverlayScreenContext,
): { x: number; y: number } {
  if (sc && sc.visible) {
    const invH = invertMat3RowMajor(sc.homographyPxToUv);
    if (invH) {
      const pt = projectUvToPx(invH, uv[0], uv[1]);
      if (pt) return { x: pt[0], y: pt[1] };
    }
  }
  return {
    x: (0.2 + uv[0] * 0.6) * width,
    y: (0.18 + uv[1] * 0.64) * height,
  };
}

function buildUiPopoutMeasureParams(
  overlay: ResolvedOverlay,
  anim: OverlayAnimState,
  sc: OverlayScreenContext,
  width: number,
  height: number,
  scale: number,
): UiPopoutMeasureParams | null {
  const cfg = overlay.uiPopout;
  if (!cfg) return null;
  const dx = overlay.offsetXPx * scale + anim.translateXPx;
  const dy = overlay.offsetYPx * scale + anim.translateYPx;
  const anchorPx: [number, number] | undefined = cfg.anchorPx
    ? [cfg.anchorPx[0], cfg.anchorPx[1]]
    : overlay.anchor
      ? [overlay.anchor.xRatio * width, overlay.anchor.yRatio * height]
      : undefined;
  return {
    screenContext: sc,
    frameWidth: width,
    frameHeight: height,
    sourceUvRect: cfg.sourceUvRect,
    mode: cfg.mode,
    style: cfg.style,
    popScale: cfg.popScale,
    liftXPx: cfg.liftXPx * scale + dx,
    liftYPx: cfg.liftYPx * scale + dy,
    ...(cfg.zLiftMeters !== undefined ? { zLiftMeters: cfg.zLiftMeters } : {}),
    ...(cfg.thicknessMeters !== undefined ? { thicknessMeters: cfg.thicknessMeters } : {}),
    ...(cfg.sideEdgeRgb !== undefined ? { sideEdgeRgb: cfg.sideEdgeRgb } : {}),
    ...(cfg.autoScreenDim !== undefined ? { autoScreenDim: cfg.autoScreenDim } : {}),
    ...(cfg.sheenOpacity !== undefined ? { sheenOpacity: cfg.sheenOpacity } : {}),
    shadowOffsetXPx: cfg.shadowOffsetXPx * scale,
    shadowOffsetYPx: cfg.shadowOffsetYPx * scale,
    ...(cfg.widthRatio !== undefined ? { widthRatio: cfg.widthRatio } : {}),
    radiusPx: cfg.radiusPx * scale,
    progress: anim.enterProgress,
    ...(anchorPx ? { anchorPx } : {}),
  };
}

function measureSpatialFxBlock(
  ctx: CanvasContext2DLike,
  overlay: ResolvedOverlay,
  anim: OverlayAnimState,
  width: number,
  height: number,
  assets: LoadedOverlayAssets,
  layoutSafeZone: SafeZonePresetId,
  screenContexts?: readonly OverlayScreenContext[],
  activePopoutParamsById?: ReadonlyMap<string, UiPopoutMeasureParams>,
): MeasuredOverlayBlock {
  const scale = computeReferenceScale(width, height);
  const sc = resolveScreenContextForOverlay(overlay, screenContexts);
  const dx = overlay.offsetXPx * scale + anim.translateXPx;
  const dy = overlay.offsetYPx * scale + anim.translateYPx;
  if (overlay.kind === "ui_popout" && overlay.uiPopout) {
    const cfg = overlay.uiPopout;
    const anchorPx: [number, number] | undefined = cfg.anchorPx
      ? [cfg.anchorPx[0], cfg.anchorPx[1]]
      : overlay.anchor
        ? [overlay.anchor.xRatio * width, overlay.anchor.yRatio * height]
        : undefined;
    const liftXPx = cfg.liftXPx * scale + dx;
    const liftYPx = cfg.liftYPx * scale + dy;
    const measured = sc && sc.visible
      ? measurePopoutBounds({
          screenContext: sc,
          frameWidth: width,
          frameHeight: height,
          sourceUvRect: cfg.sourceUvRect,
          mode: cfg.mode,
          popScale: cfg.popScale,
          liftXPx,
          liftYPx,
          ...(cfg.zLiftMeters !== undefined ? { zLiftMeters: cfg.zLiftMeters } : {}),
          ...(cfg.thicknessMeters !== undefined ? { thicknessMeters: cfg.thicknessMeters } : {}),
          shadowOffsetXPx: cfg.shadowOffsetXPx * scale,
          shadowOffsetYPx: cfg.shadowOffsetYPx * scale,
          ...(cfg.widthRatio !== undefined ? { widthRatio: cfg.widthRatio } : {}),
          radiusPx: cfg.radiusPx * scale,
          progress: anim.enterProgress,
          ...(anchorPx ? { anchorPx } : {}),
        })
      : null;
    let rect: PixelRect;
    if (measured) {
      rect = makeRect(measured.x, measured.y, measured.width, measured.height);
    } else {
      const [u0, v0, uw, vh] = cfg.sourceUvRect;
      const fallbackW = Math.max(24, Math.round((cfg.widthRatio ?? Math.max(0.2, uw * 0.6)) * width * cfg.popScale));
      const fallbackH = Math.max(24, Math.round(fallbackW * (vh / Math.max(0.05, uw))));
      const cx = anchorPx ? anchorPx[0] + liftXPx : (0.2 + (u0 + uw * 0.5) * 0.6) * width + liftXPx;
      const cy = anchorPx ? anchorPx[1] + liftYPx : (0.18 + (v0 + vh * 0.5) * 0.64) * height + liftYPx;
      rect = makeRect(cx - fallbackW * 0.5, cy - fallbackH * 0.5, fallbackW, fallbackH);
    }
    return {
      overlay, anim, lines: [], fontCss: "", letterSpacingCss: "0px", fontSizePx: 0, lineHeightPx: 0,
      opticalAscent: 0, opticalDescent: 0, contentW: rect.width, contentH: rect.height, padX: 0, padY: 0,
      boxW: rect.width, boxH: rect.height, spatialCenter: { x: rect.x + rect.width * 0.5, y: rect.y + rect.height * 0.5 },
      spatialRect: rect, ...(sc ? { screenContext: sc } : {}),
    };
  }
  if (overlay.kind === "callout_pointer" && overlay.calloutPointer) {
    const cfg = overlay.calloutPointer;
    const title = (cfg.title ?? overlay.text ?? "").trim();
    const uvTarget = cfg.targetUv ?? overlay.screenUv;
    const targetPt = uvTarget
      ? projectScreenUvOrFallback(uvTarget, width, height, sc)
      : cfg.targetPx
        ? { x: cfg.targetPx[0], y: cfg.targetPx[1] }
        : cfg.targetAnchor
          ? { x: cfg.targetAnchor.xRatio * width, y: cfg.targetAnchor.yRatio * height }
          : { x: width * 0.5, y: height * 0.5 };
    let cardPt: { x: number; y: number };
    if (cfg.cardPx) {
      cardPt = { x: cfg.cardPx[0] + dx, y: cfg.cardPx[1] + dy };
    } else if (cfg.cardAnchor) {
      cardPt = { x: cfg.cardAnchor.xRatio * width + dx, y: cfg.cardAnchor.yRatio * height + dy };
    } else if (overlay.anchor) {
      cardPt = { x: overlay.anchor.xRatio * width + dx, y: overlay.anchor.yRatio * height + dy };
    } else if (cfg.cardOffsetXPx !== undefined || cfg.cardOffsetYPx !== undefined) {
      cardPt = {
        x: targetPt.x + (cfg.cardOffsetXPx ?? 0) * scale + dx,
        y: targetPt.y + (cfg.cardOffsetYPx ?? 0) * scale + dy,
      };
    } else {
      const slotBox = getOverlaySlotBounds(overlay.slot, width, height, layoutSafeZone);
      cardPt = { x: slotBox.x + slotBox.width * 0.5 + dx, y: slotBox.y + slotBox.height * 0.5 + dy };
    }
    const cpLayout = {
      title,
      targetX: targetPt.x,
      targetY: targetPt.y,
      cardX: cardPt.x,
      cardY: cardPt.y,
    };
    const bounds = measureCalloutPointerBounds(ctx, buildCalloutPointerParamsForOverlay(overlay, cpLayout, scale));
    const cardRect = makeRect(bounds.cardRect.x, bounds.cardRect.y, bounds.cardRect.width, bounds.cardRect.height);
    return {
      overlay, anim, lines: bounds.titleLines, fontCss: "", letterSpacingCss: "0px",
      fontSizePx: Math.max(10, Math.round((cfg.titleFontSizePx ?? overlay.fontSizePx) * scale)),
      lineHeightPx: 0, opticalAscent: 0, opticalDescent: 0,
      contentW: cardRect.width, contentH: cardRect.height, padX: 0, padY: 0,
      boxW: cardRect.width, boxH: cardRect.height,
      spatialCenter: { x: cardRect.x + cardRect.width * 0.5, y: cardRect.y + cardRect.height * 0.5 },
      spatialRect: cardRect,
      calloutPointerLayout: cpLayout,
      ...(sc ? { screenContext: sc } : {}),
    };
  }
  if (overlay.kind === "lens_magnifier" && overlay.lensMagnifier) {
    const cfg = overlay.lensMagnifier;
    const r = Math.max(12, Math.round(cfg.radiusPx * scale));
    let cx: number;
    let cy: number;
    let explicit = false;
    if (cfg.x !== undefined && cfg.y !== undefined) {
      cx = cfg.x + dx;
      cy = cfg.y + dy;
      explicit = true;
    } else if (cfg.anchor) {
      cx = cfg.anchor.xRatio * width + dx;
      cy = cfg.anchor.yRatio * height + dy;
      explicit = true;
    } else if (overlay.anchor) {
      cx = overlay.anchor.xRatio * width + dx;
      cy = overlay.anchor.yRatio * height + dy;
      explicit = true;
    } else {
      const [u0, v0, uw, vh] = cfg.sourceUvRect;
      const srcPt = projectScreenUvOrFallback([u0 + uw * 0.5, v0 + vh * 0.5], width, height, sc);
      cx = srcPt.x + cfg.offsetXPx * scale + dx;
      cy = srcPt.y + cfg.offsetYPx * scale + dy;
    }
    const rect = makeRect(cx - r, cy - r, r * 2, r * 2);
    return {
      overlay, anim, lines: [], fontCss: "", letterSpacingCss: "0px", fontSizePx: 0, lineHeightPx: 0,
      opticalAscent: 0, opticalDescent: 0, contentW: rect.width, contentH: rect.height, padX: 0, padY: 0,
      boxW: rect.width, boxH: rect.height,
      spatialCenter: { x: cx, y: cy },
      spatialRect: rect,
      lensCenter: { x: cx, y: cy, explicit },
      ...(sc ? { screenContext: sc } : {}),
    };
  }
  if (overlay.kind === "route_trace" && overlay.routeTrace) {
    const cfg = overlay.routeTrace;
    let minX = Number.POSITIVE_INFINITY;
    let minY = Number.POSITIVE_INFINITY;
    let maxX = Number.NEGATIVE_INFINITY;
    let maxY = Number.NEGATIVE_INFINITY;
    for (const uv of cfg.waypointsUv) {
      const p = projectScreenUvOrFallback(uv, width, height, sc);
      if (p.x < minX) minX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.x > maxX) maxX = p.x;
      if (p.y > maxY) maxY = p.y;
    }
    const pad = Math.max(8, Math.round((cfg.lineWidthPx + cfg.glowBlurPx) * scale));
    const rect = makeRect(minX - pad, minY - pad, Math.max(16, maxX - minX + pad * 2), Math.max(16, maxY - minY + pad * 2));
    return {
      overlay, anim, lines: [], fontCss: "", letterSpacingCss: "0px", fontSizePx: 0, lineHeightPx: 0,
      opticalAscent: 0, opticalDescent: 0, contentW: rect.width, contentH: rect.height, padX: 0, padY: 0,
      boxW: rect.width, boxH: rect.height,
      spatialCenter: { x: rect.x + rect.width * 0.5, y: rect.y + rect.height * 0.5 },
      spatialRect: rect,
      ...(sc ? { screenContext: sc } : {}),
    };
  }
  let pt = resolveSpatialPoint(overlay, anim, width, height, layoutSafeZone, screenContexts);
  if (
    overlay.kind === "tap_ripple" &&
    overlay.tapRipple?.followPopoutId &&
    overlay.screenUv &&
    activePopoutParamsById
  ) {
    const targetPopout = activePopoutParamsById.get(overlay.tapRipple.followPopoutId);
    if (targetPopout) {
      const lifted = projectUvThroughPopout(targetPopout, overlay.screenUv);
      if (lifted) {
        pt = { x: lifted[0] + dx, y: lifted[1] + dy };
      }
    }
  }
  let w = 64;
  let h = 64;
  if (overlay.kind === "tap_ripple") {
    const r = Math.max(8, Math.round((overlay.tapRipple?.radiusPx ?? 64) * scale));
    w = r * 2;
    h = r * 2;
  } else if (overlay.kind === "shockwave_ring") {
    const r = Math.max(8, Math.round((overlay.shockwave?.endRadiusPx ?? 180) * scale));
    w = r * 2;
    h = r * 2;
  } else if (overlay.kind === "pulse_beacon") {
    const r = Math.max(8, Math.round((overlay.pulseBeacon?.maxRadiusPx ?? 72) * scale));
    w = r * 2;
    h = r * 2;
  } else if (overlay.kind === "motion_asset") {
    const cfg = overlay.motionAsset;
    const itemScale = cfg?.scale ?? 1;
    if (cfg?.kind === "external") {
      const seq = assets.imageSequences.get(overlay.id);
      const img = (seq && seq.length > 0 ? seq[0] : undefined) ?? assets.images.get(overlay.id);
      if (cfg.sizePx !== undefined) {
        const s = Math.max(12, cfg.sizePx * scale * itemScale);
        const aspect = img && img.height > 0 ? img.width / img.height : 1;
        w = aspect >= 1 ? Math.round(s) : Math.round(s * aspect);
        h = aspect >= 1 ? Math.round(s / aspect) : Math.round(s);
      } else if (img && img.width > 0 && img.height > 0) {
        w = Math.max(12, Math.round(img.width * itemScale));
        h = Math.max(12, Math.round(img.height * itemScale));
      } else {
        const s = Math.max(12, Math.round(140 * scale * itemScale));
        w = s;
        h = s;
      }
    } else {
      const s = Math.max(12, Math.round((cfg?.sizePx ?? 140) * scale * itemScale));
      w = s;
      h = s;
    }
  }
  const rect = makeRect(pt.x - w * 0.5, pt.y - h * 0.5, w, h);
  return {
    overlay, anim, lines: [], fontCss: "", letterSpacingCss: "0px", fontSizePx: 0, lineHeightPx: 0,
    opticalAscent: 0, opticalDescent: 0, contentW: w, contentH: h, padX: 0, padY: 0, boxW: w, boxH: h,
    spatialCenter: pt, spatialRect: rect, ...(sc ? { screenContext: sc } : {}),
  };
}

function measureOverlayBlock(
  ctx: CanvasContext2DLike,
  overlay: ResolvedOverlay,
  anim: OverlayAnimState,
  slotWidth: number,
  width: number,
  height: number,
  assets: LoadedOverlayAssets,
  layoutSafeZone: SafeZonePresetId = "none",
  screenContexts?: readonly OverlayScreenContext[],
): MeasuredOverlayBlock {
  const scale = computeReferenceScale(width, height);
  const maxBoxW = Math.max(48, overlay.maxWidthRatio ? width * overlay.maxWidthRatio : slotWidth);
  if (isSpatialFxOverlayKind(overlay.kind)) {
    return measureSpatialFxBlock(ctx, overlay, anim, width, height, assets, layoutSafeZone, screenContexts);
  }
  if (overlay.kind === "logo") return measureLogoBlock(overlay, anim, maxBoxW, scale, assets.images);
  if (overlay.kind === "counter") return measureCounterBlock(ctx, overlay, anim, maxBoxW, scale);
  if (overlay.kind === "callout") return measureCalloutBlock(ctx, overlay, anim, maxBoxW, width, scale, assets.images);
  if (overlay.kind === "donut_chart") return measureDonutChartBlock(overlay, anim, maxBoxW, scale);
  const { fontCss, fontSizePx, letterSpacingCss } = buildFontCss(overlay, scale);
  ctx.font = fontCss;
  ctx.letterSpacing = letterSpacingCss;
  const isPill = overlay.kind === "cta_pill" || overlay.kind === "badge";
  const defaultPadX = isPill ? (overlay.kind === "cta_pill" ? 56 : 20) : overlay.backdrop ? overlay.backdrop.paddingPx : 0;
  const defaultPadY = isPill ? (overlay.kind === "cta_pill" ? 30 : 10) : overlay.backdrop ? overlay.backdrop.paddingPx * 0.7 : 0;
  const padX = Math.round((overlay.paddingXPx ?? defaultPadX) * scale);
  const padY = Math.round((overlay.paddingYPx ?? defaultPadY) * scale);
  if (!isPill && overlay.enterAnimation === "highlight_sweep") {
    const maxContentW = Math.max(32, maxBoxW - padX * 2);
    const bounds = measureHighlightSweepBounds(
      ctx,
      buildHighlightSweepParamsForOverlay(overlay, fontSizePx, maxContentW, scale, 0, 0),
    );
    const contentW = Math.max(1, Math.ceil(bounds.width));
    const contentH = Math.max(1, Math.ceil(bounds.height));
    return {
      overlay, anim, lines: bounds.lines, fontCss, letterSpacingCss, fontSizePx,
      lineHeightPx: bounds.lineHeightPx, opticalAscent: bounds.ascentPx, opticalDescent: bounds.descentPx,
      contentW, contentH, padX, padY, boxW: contentW + padX * 2, boxH: contentH + padY * 2,
      textFxOffsetX: -bounds.x, textFxOffsetY: -bounds.y, textFxMaxWidthPx: maxContentW,
    };
  }
  if (!isPill && overlay.enterAnimation === "split_curtain") {
    const maxContentW = Math.max(32, maxBoxW - padX * 2);
    const bounds = measureSplitCurtainBounds(
      ctx,
      buildSplitCurtainParamsForOverlay(overlay, fontSizePx, maxContentW, scale, 0, 0),
    );
    const contentW = Math.max(1, Math.ceil(bounds.width));
    const contentH = Math.max(1, Math.ceil(bounds.height));
    return {
      overlay, anim, lines: bounds.lines, fontCss, letterSpacingCss, fontSizePx,
      lineHeightPx: bounds.lineHeightPx, opticalAscent: bounds.ascentPx, opticalDescent: bounds.descentPx,
      contentW, contentH, padX, padY, boxW: contentW + padX * 2, boxH: contentH + padY * 2,
      textFxOffsetX: -bounds.x, textFxOffsetY: -bounds.y, textFxMaxWidthPx: maxContentW,
    };
  }
  const rawText = overlay.uppercase ? (overlay.text ?? "").toUpperCase() : (overlay.text ?? "");
  const spans = isPill ? [{ text: rawText, highlighted: false }] : parseInlineRichText(rawText);
  const plainText = spans.map((s) => s.text).join("");
  const lines = wrapTextLines(ctx, plainText, Math.max(32, maxBoxW - padX * 2), overlay.kind === "headline" || overlay.kind === "subheadline");
  const richLines = !isPill && spans.some((s) => s.highlighted) ? mapRichTextToLines(spans, lines) : undefined;
  const maxLineW = lines.reduce((acc, line) => Math.max(acc, ctx.measureText(line).width), 0);
  const sampleMetrics = ctx.measureText(lines[0] ?? "Ag");
  const opticalAscent = sampleMetrics.actualBoundingBoxAscent ?? fontSizePx * 0.74;
  const opticalDescent = sampleMetrics.actualBoundingBoxDescent ?? fontSizePx * 0.22;
  const lineHeightPx = Math.round(fontSizePx * overlay.lineHeight);
  const contentW = Math.min(maxBoxW - padX * 2, Math.ceil(maxLineW));
  let contentH: number;
  if (lines.length === 1 && isPill) {
    contentH = Math.ceil(opticalAscent + opticalDescent);
  } else {
    const prevBaseline = ctx.textBaseline;
    ctx.textBaseline = "alphabetic";
    const lastMetrics = ctx.measureText(lines[lines.length - 1] ?? "Ag");
    ctx.textBaseline = prevBaseline;
    const lastDesc = lastMetrics.actualBoundingBoxDescent ?? opticalDescent;
    const opticalFullLineH = Math.ceil(opticalAscent + Math.max(opticalDescent, lastDesc));
    const lastLineOpticalH = Math.min(
      lineHeightPx,
      Math.max(Math.ceil(0.88 * fontSizePx), opticalFullLineH),
    );
    contentH = Math.max(lastLineOpticalH, (lines.length - 1) * lineHeightPx + lastLineOpticalH);
  }
  return {
    overlay, anim, lines, ...(richLines ? { richLines } : {}), fontCss, letterSpacingCss, fontSizePx, lineHeightPx,
    opticalAscent, opticalDescent, contentW, contentH, padX, padY,
    boxW: contentW + padX * 2, boxH: contentH + padY * 2,
  };
}

function applyElevationShadow(ctx: CanvasContext2DLike, scale: number, enabled: boolean): void {
  if (!enabled) {
    ctx.shadowColor = "transparent";
    ctx.shadowBlur = 0;
    ctx.shadowOffsetX = 0;
    ctx.shadowOffsetY = 0;
    return;
  }
  ctx.shadowColor = "rgba(8, 15, 28, 0.22)";
  ctx.shadowBlur = Math.max(4, Math.round(32 * scale));
  ctx.shadowOffsetX = 0;
  ctx.shadowOffsetY = Math.max(2, Math.round(14 * scale));
}

function fillRoundedBox(
  ctx: CanvasContext2DLike,
  boxX: number,
  boxY: number,
  boxW: number,
  boxH: number,
  radius: number,
  rgb: [number, number, number],
  opacity: number,
): void {
  drawRoundedRectPath(ctx, boxX, boxY, boxW, boxH, radius);
  ctx.fillStyle = rgbaCss(rgb, opacity);
  ctx.fill();
}

function strokeRoundedBox(
  ctx: CanvasContext2DLike,
  boxX: number,
  boxY: number,
  boxW: number,
  boxH: number,
  radius: number,
  rgb: [number, number, number],
  opacity: number,
  lineWidthPx: number,
): void {
  if (lineWidthPx <= 0 || opacity <= 0) return;
  drawRoundedRectPath(ctx, boxX, boxY, boxW, boxH, radius);
  ctx.strokeStyle = rgbaCss(rgb, opacity);
  ctx.lineWidth = lineWidthPx;
  ctx.stroke();
}

function resolveTextFillStyle(
  ctx: CanvasContext2DLike,
  overlay: ResolvedOverlay,
  topY: number,
  heightPx: number,
): string | CanvasGradientLike {
  const g = overlay.textGradient;
  if (!g || heightPx < 2) return rgbaCss(overlay.colorRgb, 1);
  const grad = ctx.createLinearGradient(0, topY, 0, topY + heightPx);
  grad.addColorStop(0, rgbaCss(g.topRgb, 1));
  grad.addColorStop(1, rgbaCss(g.bottomRgb, 1));
  return grad;
}

const GLASS_PILL_DEFAULT_DARK_RGB: readonly [number, number, number] = [18, 24, 38];
const GLASS_PILL_DEFAULT_LIGHT_RGB: readonly [number, number, number] = [244, 246, 250];
const GLASS_PILL_DEFAULT_FILL_OPACITY = 0.62;
const GLASS_PILL_DARK_FALLBACK_INK_REL_LUM = 0.22;
const GLASS_PILL_LIGHT_BORDER_REL_LUM = 0.40;

function srgbChannelToLinear(channel8: number): number {
  const norm = Math.max(0, Math.min(255, channel8)) / 255;
  return norm <= 0.03928 ? norm / 12.92 : Math.pow((norm + 0.055) / 1.055, 2.4);
}

function rgbRelativeLuminance(rgb: readonly [number, number, number]): number {
  return (
    0.2126 * srgbChannelToLinear(rgb[0]) +
    0.7152 * srgbChannelToLinear(rgb[1]) +
    0.0722 * srgbChannelToLinear(rgb[2])
  );
}

export function resolveGlassPillFillRgb(
  overlay: Pick<ResolvedOverlay, "backdrop" | "accentRgb" | "colorRgb" | "hasExplicitAccentRgb">,
): [number, number, number] {
  if (overlay.backdrop) {
    return [overlay.backdrop.colorRgb[0], overlay.backdrop.colorRgb[1], overlay.backdrop.colorRgb[2]];
  }
  const hasAccent =
    overlay.hasExplicitAccentRgb === true ||
    (overlay.hasExplicitAccentRgb === undefined &&
      (overlay.accentRgb[0] !== overlay.colorRgb[0] ||
        overlay.accentRgb[1] !== overlay.colorRgb[1] ||
        overlay.accentRgb[2] !== overlay.colorRgb[2]));
  if (hasAccent) {
    return [overlay.accentRgb[0], overlay.accentRgb[1], overlay.accentRgb[2]];
  }
  return rgbRelativeLuminance(overlay.colorRgb) >= GLASS_PILL_DARK_FALLBACK_INK_REL_LUM
    ? [GLASS_PILL_DEFAULT_DARK_RGB[0], GLASS_PILL_DEFAULT_DARK_RGB[1], GLASS_PILL_DEFAULT_DARK_RGB[2]]
    : [GLASS_PILL_DEFAULT_LIGHT_RGB[0], GLASS_PILL_DEFAULT_LIGHT_RGB[1], GLASS_PILL_DEFAULT_LIGHT_RGB[2]];
}

function drawBlockBackground(
  ctx: CanvasContext2DLike,
  block: MeasuredOverlayBlock,
  boxX: number,
  boxY: number,
  scale: number,
): void {
  const { overlay, boxW, boxH } = block;
  if (isSpatialFxOverlayKind(overlay.kind)) return;
  ctx.save();
  applyElevationShadow(ctx, scale, overlay.elevationShadow || (overlay.kind === "callout" && !overlay.imagePath));
  if (overlay.kind === "cta_pill") {
    fillRoundedBox(ctx, boxX, boxY, boxW, boxH, overlay.buttonShape === "square" ? Math.round(6 * scale) : boxH / 2, overlay.accentRgb, 1);
    ctx.restore();
    return;
  }
  if (overlay.kind === "badge") {
    if (overlay.badgeStyle === "glass_pill") {
      const r = overlay.buttonShape === "square" ? Math.round(4 * scale) : boxH / 2;
      const fillRgb = resolveGlassPillFillRgb(overlay);
      const fillOpacity = overlay.backdrop?.opacity ?? GLASS_PILL_DEFAULT_FILL_OPACITY;
      fillRoundedBox(ctx, boxX, boxY, boxW, boxH, r, fillRgb, fillOpacity);
      applyElevationShadow(ctx, scale, false);
      const isLightFill = rgbRelativeLuminance(fillRgb) > GLASS_PILL_LIGHT_BORDER_REL_LUM;
      const borderRgb: [number, number, number] = overlay.backdrop?.borderRgb
        ? [overlay.backdrop.borderRgb[0], overlay.backdrop.borderRgb[1], overlay.backdrop.borderRgb[2]]
        : isLightFill
          ? [15, 23, 42]
          : [255, 255, 255];
      const borderOp = overlay.backdrop?.borderOpacity ?? (isLightFill ? 0.22 : 0.34);
      const borderW = overlay.backdrop && overlay.backdrop.borderWidthPx > 0
        ? overlay.backdrop.borderWidthPx * scale
        : Math.max(1, 1.5 * scale);
      strokeRoundedBox(ctx, boxX, boxY, boxW, boxH, r, borderRgb, borderOp, borderW);
    } else if (overlay.backdrop) {
      const r = Math.round(overlay.backdrop.radiusPx * scale);
      fillRoundedBox(ctx, boxX, boxY, boxW, boxH, r, overlay.backdrop.colorRgb, overlay.backdrop.opacity);
      if (overlay.backdrop.borderWidthPx > 0) {
        applyElevationShadow(ctx, scale, false);
        strokeRoundedBox(
          ctx,
          boxX,
          boxY,
          boxW,
          boxH,
          r,
          overlay.backdrop.borderRgb ?? [255, 255, 255],
          overlay.backdrop.borderOpacity,
          overlay.backdrop.borderWidthPx * scale,
        );
      }
    } else {
      fillRoundedBox(
        ctx,
        boxX,
        boxY,
        boxW,
        boxH,
        overlay.buttonShape === "square" ? Math.round(4 * scale) : boxH / 2,
        overlay.accentRgb,
        0.14,
      );
    }
    ctx.restore();
    return;
  }
  if (overlay.kind === "callout" && overlay.text) {
    const cfg = overlay.callout ?? { cardFillRgb: [255, 255, 255] as [number, number, number], cardOpacity: 0.96, radiusPx: 24 };
    fillRoundedBox(ctx, boxX, boxY, boxW, boxH, Math.round(cfg.radiusPx * scale), cfg.cardFillRgb, cfg.cardOpacity);
    ctx.restore();
    return;
  }
  if (overlay.backdrop) {
    const r = Math.round(overlay.backdrop.radiusPx * scale);
    fillRoundedBox(ctx, boxX, boxY, boxW, boxH, r, overlay.backdrop.colorRgb, overlay.backdrop.opacity);
    if (overlay.backdrop.borderWidthPx > 0) {
      applyElevationShadow(ctx, scale, false);
      strokeRoundedBox(
        ctx,
        boxX,
        boxY,
        boxW,
        boxH,
        r,
        overlay.backdrop.borderRgb ?? [255, 255, 255],
        overlay.backdrop.borderOpacity,
        overlay.backdrop.borderWidthPx * scale,
      );
    }
  }
  ctx.restore();
}

function tokenizeRichWords(spans: RichTextSpan[]): Array<{ word: string; highlighted: boolean }> {
  const tokens: Array<{ word: string; highlighted: boolean }> = [];
  for (const span of spans) {
    const parts = span.text.match(/\s*\S+\s*/g) ?? (span.text ? [span.text] : []);
    for (const part of parts) tokens.push({ word: part, highlighted: span.highlighted });
  }
  return tokens;
}

function computeStaggerItemProgress(
  enterProgress: number,
  globalIdx: number,
  totalCount: number,
  minItemDur: number,
): number {
  const itemDur = Math.min(0.45, Math.max(minItemDur, 3.0 / Math.max(3, totalCount + 2)));
  const startP = totalCount <= 1 ? 0 : (globalIdx / (totalCount - 1)) * (1 - itemDur);
  return Math.max(0, Math.min(1, (enterProgress - startP) / itemDur));
}

function measureKerningSafeTokenX(
  ctx: CanvasContext2DLike,
  lineStartX: number,
  prefix: string,
  token: string,
): number {
  if (prefix.length === 0) return lineStartX;
  return lineStartX + ctx.measureText(prefix + token).width - ctx.measureText(token).width;
}

function splitGraphemes(text: string): string[] {
  const clusters: string[] = [];
  for (const ch of Array.from(text.normalize("NFC"))) {
    if (/\p{M}/u.test(ch) && clusters.length > 0) {
      clusters[clusters.length - 1] += ch;
    } else {
      clusters.push(ch);
    }
  }
  return clusters;
}

function drawRichLineWithStagger(
  ctx: CanvasContext2DLike,
  block: MeasuredOverlayBlock,
  spans: RichTextSpan[],
  lineStartX: number,
  lineY: number,
  wordOffset: number,
  totalWords: number,
  scale: number,
): number {
  const isStagger = block.overlay.enterAnimation === "word_stagger" && block.anim.enterProgress < 0.999;
  const words = tokenizeRichWords(spans);
  let prefix = "";
  ctx.textAlign = "left";
  for (let w = 0; w < words.length; w++) {
    const tok = words[w]!;
    const globalIdx = wordOffset + w;
    const tokenX = measureKerningSafeTokenX(ctx, lineStartX, prefix, tok.word);
    ctx.save();
    const baseFill = resolveTextFillStyle(ctx, block.overlay, lineY, Math.max(1, block.lineHeightPx));
    if (isStagger) {
      const localP = computeStaggerItemProgress(block.anim.enterProgress, globalIdx, totalWords, 0.25);
      const eased = easeOutCubic(localP);
      ctx.globalAlpha = block.anim.opacity * eased;
      const blur = (1 - eased) * Math.max(1, Math.round(10 * scale));
      if (blur > 0.08) ctx.filter = `blur(${blur.toFixed(1)}px)`;
      const yShift = (1 - eased) * Math.round(16 * scale);
      ctx.fillStyle = tok.highlighted ? rgbaCss(block.overlay.accentRgb, 1) : baseFill;
      ctx.fillText(tok.word, tokenX, lineY + yShift);
    } else {
      ctx.fillStyle = tok.highlighted ? rgbaCss(block.overlay.accentRgb, 1) : baseFill;
      ctx.fillText(tok.word, tokenX, lineY);
    }
    ctx.filter = "none";
    ctx.restore();
    prefix += tok.word;
  }
  return words.length;
}

function drawPlainTextLines(
  ctx: CanvasContext2DLike,
  block: MeasuredOverlayBlock,
  boxX: number,
  boxY: number,
  textX: number,
  isPill: boolean,
): void {
  if (isPill && block.lines.length === 1) {
    ctx.textBaseline = "alphabetic";
    ctx.fillText(block.lines[0]!, textX, boxY + block.boxH / 2 + (block.opticalAscent - block.opticalDescent) / 2);
    return;
  }
  ctx.textBaseline = "top";
  for (let i = 0; i < block.lines.length; i++) ctx.fillText(block.lines[i]!, textX, boxY + block.padY + i * block.lineHeightPx);
}

function drawRichLineWithCharBlur(
  ctx: CanvasContext2DLike,
  block: MeasuredOverlayBlock,
  spans: RichTextSpan[],
  lineStartX: number,
  lineY: number,
  charOffset: number,
  totalChars: number,
  scale: number,
): number {
  const chars: Array<{ ch: string; highlighted: boolean }> = [];
  for (const span of spans) {
    for (const ch of splitGraphemes(span.text)) chars.push({ ch, highlighted: span.highlighted });
  }
  let prefix = "";
  ctx.textAlign = "left";
  for (let i = 0; i < chars.length; i++) {
    const item = chars[i]!;
    const localP = computeStaggerItemProgress(block.anim.enterProgress, charOffset + i, totalChars, 0.22);
    const eased = easeOutCubic(localP);
    if (eased > 0.01) {
      const charX = measureKerningSafeTokenX(ctx, lineStartX, prefix, item.ch);
      ctx.save();
      ctx.globalAlpha = block.anim.opacity * eased;
      const blur = (1 - eased) * Math.max(1, Math.round(10 * scale));
      if (blur > 0.08) ctx.filter = `blur(${blur.toFixed(1)}px)`;
      ctx.fillStyle = item.highlighted
        ? rgbaCss(block.overlay.accentRgb, 1)
        : resolveTextFillStyle(ctx, block.overlay, lineY, Math.max(1, block.lineHeightPx));
      ctx.fillText(item.ch, charX + (1 - eased) * Math.round(6 * scale), lineY);
      ctx.filter = "none";
      ctx.restore();
    }
    prefix += item.ch;
  }
  return chars.length;
}

function computeLineStaggerProgress(enterProgress: number, lineIdx: number, totalLines: number): number {
  if (totalLines <= 1) return Math.max(0, Math.min(1, enterProgress));
  const lineDur = Math.max(0.28, Math.min(0.55, 1.35 / totalLines));
  const startP = (lineIdx / (totalLines - 1)) * (1 - lineDur);
  return Math.max(0, Math.min(1, (enterProgress - startP) / lineDur));
}

function drawRichLinePlain(
  ctx: CanvasContext2DLike,
  block: MeasuredOverlayBlock,
  spans: RichTextSpan[],
  lineStartX: number,
  lineY: number,
): void {
  let prefix = "";
  ctx.textAlign = "left";
  for (const span of spans) {
    const tokenX = measureKerningSafeTokenX(ctx, lineStartX, prefix, span.text);
    ctx.fillStyle = span.highlighted
      ? rgbaCss(block.overlay.accentRgb, 1)
      : resolveTextFillStyle(ctx, block.overlay, lineY, Math.max(1, block.lineHeightPx));
    ctx.fillText(span.text, tokenX, lineY);
    prefix += span.text;
  }
}

function drawRichLineWithWordTimings(
  ctx: CanvasContext2DLike,
  block: MeasuredOverlayBlock,
  spans: RichTextSpan[],
  lineStartX: number,
  lineY: number,
  wordOffset: number,
  wordTimingsSec: readonly number[],
  scale: number,
): number {
  const words = tokenizeRichWords(spans);
  let prefix = "";
  let consumed = 0;
  ctx.textAlign = "left";
  const lastTiming = wordTimingsSec[wordTimingsSec.length - 1] ?? 0;
  const revealDur = Math.max(0.01, block.overlay.wordRevealDurationSec ?? 0.16);
  for (let w = 0; w < words.length; w++) {
    const tok = words[w]!;
    const isWordToken = /\S/.test(tok.word);
    const timingIdx = isWordToken ? wordOffset + consumed : Math.max(0, wordOffset + consumed - 1);
    if (isWordToken) consumed += 1;
    const revealAtSec = timingIdx < wordTimingsSec.length ? wordTimingsSec[timingIdx]! : lastTiming;
    if (block.anim.elapsedSec >= revealAtSec - 1e-6) {
      const dt = Math.max(0, block.anim.elapsedSec - revealAtSec);
      const eased = easeOutCubic(Math.min(1, dt / revealDur));
      if (eased > 0.004) {
        const tokenX = measureKerningSafeTokenX(ctx, lineStartX, prefix, tok.word);
        ctx.save();
        ctx.globalAlpha = block.anim.opacity * eased;
        const yShift = (1 - eased) * Math.round(18 * scale);
        ctx.fillStyle = tok.highlighted
          ? rgbaCss(block.overlay.accentRgb, 1)
          : resolveTextFillStyle(ctx, block.overlay, lineY, Math.max(1, block.lineHeightPx));
        ctx.fillText(tok.word, tokenX, lineY + yShift);
        ctx.restore();
      }
    }
    prefix += tok.word;
  }
  return consumed;
}

function drawBlockTextLines(
  ctx: CanvasContext2DLike,
  block: MeasuredOverlayBlock,
  boxX: number,
  boxY: number,
  scale: number,
): void {
  const align = block.overlay.align;
  const isPill = block.overlay.kind === "cta_pill" || block.overlay.kind === "badge";
  if (!isPill && block.overlay.enterAnimation === "highlight_sweep") {
    const drawX = boxX + block.padX + (block.textFxOffsetX ?? 0);
    const drawY = boxY + block.padY + (block.textFxOffsetY ?? 0);
    const maxW = block.textFxMaxWidthPx ?? Math.max(32, block.contentW);
    renderHighlightSweepText(ctx, {
      ...buildHighlightSweepParamsForOverlay(block.overlay, block.fontSizePx, maxW, scale, drawX, drawY),
      progress: block.anim.enterProgress,
    });
    return;
  }
  if (!isPill && block.overlay.enterAnimation === "split_curtain") {
    const drawX = boxX + block.padX + (block.textFxOffsetX ?? 0);
    const drawY = boxY + block.padY + (block.textFxOffsetY ?? 0);
    const maxW = block.textFxMaxWidthPx ?? Math.max(32, block.contentW);
    renderSplitCurtainText(ctx, {
      ...buildSplitCurtainParamsForOverlay(block.overlay, block.fontSizePx, maxW, scale, drawX, drawY),
      progress: block.anim.enterProgress,
    });
    return;
  }
  ctx.font = block.fontCss;
  ctx.letterSpacing = block.letterSpacingCss;
  ctx.textAlign = align;
  const textFill = resolveTextFillStyle(ctx, block.overlay, boxY + block.padY, Math.max(1, block.contentH));
  ctx.fillStyle = textFill;
  ctx.shadowColor = block.overlay.textShadow && !isPill ? "rgba(0, 0, 0, 0.32)" : "transparent";
  ctx.shadowBlur = block.overlay.textShadow && !isPill ? Math.max(2, Math.round(10 * scale)) : 0;
  ctx.shadowOffsetX = 0;
  ctx.shadowOffsetY = block.overlay.textShadow && !isPill ? Math.max(1, Math.round(2 * scale)) : 0;
  const textX = align === "left" ? boxX + block.padX : align === "right" ? boxX + block.boxW - block.padX : boxX + block.boxW / 2;
  const wordTimings = block.overlay.wordTimingsSec;
  const hasWordTimings = !isPill && Boolean(wordTimings && wordTimings.length > 0);
  const isCharBlur = !isPill && !hasWordTimings && block.overlay.enterAnimation === "char_blur_in" && block.anim.enterProgress < 0.999;
  const isWordStagger = !isPill && !hasWordTimings && block.overlay.enterAnimation === "word_stagger" && block.anim.enterProgress < 0.999;
  const isLineStagger = !isPill && !hasWordTimings && block.overlay.enterAnimation === "line_stagger" && block.anim.enterProgress < 0.999;
  if (!hasWordTimings && !isCharBlur && !isWordStagger && !isLineStagger && (isPill || !block.richLines)) {
    drawPlainTextLines(ctx, block, boxX, boxY, textX, isPill);
    return;
  }
  ctx.textBaseline = "top";
  const lineSpansList = block.richLines ?? block.lines.map((line) => [{ text: line, highlighted: false }]);
  if (isLineStagger) {
    const totalLines = lineSpansList.length;
    for (let i = 0; i < totalLines; i++) {
      const localP = computeLineStaggerProgress(block.anim.enterProgress, i, totalLines);
      if (localP <= 0.005) continue;
      const eased = easeOutCubic(localP);
      const yShift = (1 - eased) * Math.round(22 * scale);
      const lineY = boxY + block.padY + i * block.lineHeightPx + yShift;
      ctx.save();
      ctx.globalAlpha = block.anim.opacity * eased;
      if (block.richLines) {
        const lineW = ctx.measureText(block.lines[i]!).width;
        const startX = align === "left" ? boxX + block.padX : align === "right" ? boxX + block.boxW - block.padX - lineW : boxX + (block.boxW - lineW) / 2;
        drawRichLinePlain(ctx, block, lineSpansList[i]!, startX, lineY);
      } else {
        ctx.textAlign = align;
        ctx.fillStyle = resolveTextFillStyle(ctx, block.overlay, lineY, Math.max(1, block.lineHeightPx));
        ctx.fillText(block.lines[i]!, textX, lineY);
      }
      ctx.restore();
    }
    return;
  }
  const totalCount = isCharBlur
    ? lineSpansList.reduce((acc, spans) => acc + spans.reduce((c, s) => c + splitGraphemes(s.text).length, 0), 0)
    : lineSpansList.reduce((acc, spans) => acc + tokenizeRichWords(spans).length, 0);
  let offset = 0;
  for (let i = 0; i < lineSpansList.length; i++) {
    const lineW = ctx.measureText(block.lines[i]!).width;
    const startX = align === "left" ? boxX + block.padX : align === "right" ? boxX + block.boxW - block.padX - lineW : boxX + (block.boxW - lineW) / 2;
    const lineY = boxY + block.padY + i * block.lineHeightPx;
    if (hasWordTimings && wordTimings) {
      offset += drawRichLineWithWordTimings(ctx, block, lineSpansList[i]!, startX, lineY, offset, wordTimings, scale);
    } else if (isCharBlur) {
      offset += drawRichLineWithCharBlur(ctx, block, lineSpansList[i]!, startX, lineY, offset, totalCount, scale);
    } else {
      offset += drawRichLineWithStagger(ctx, block, lineSpansList[i]!, startX, lineY, offset, totalCount, scale);
    }
  }
}

function staggerSubProgress(elapsedSec: number, delaySec: number): number {
  if (delaySec <= 1e-4) return 1;
  return easeOutCubic(Math.max(0, Math.min(1, (elapsedSec - delaySec) / 0.22)));
}

function drawCounterBlock(
  ctx: CanvasContext2DLike,
  block: MeasuredOverlayBlock,
  boxX: number,
  boxY: number,
  scale: number,
): void {
  const counter = block.overlay.counter!;
  if (counter.style === "odometer_roll") {
    const drawX = boxX + block.padX + (block.textFxOffsetX ?? block.contentW / 2);
    const drawY = boxY + block.padY + (block.textFxOffsetY ?? 0);
    renderOdometerCounter(ctx, {
      ...buildOdometerParamsForOverlay(block.overlay, block.fontSizePx, scale, drawX, drawY),
      progress: block.anim.counterProgress,
    });
    return;
  }
  const centerX = boxX + block.boxW / 2;
  const stackName = block.fontCss.split("px ")[1] ?? "sans-serif";
  let y = boxY + block.padY;
  ctx.textAlign = "center";
  ctx.textBaseline = "top";
  ctx.font = block.fontCss;
  ctx.letterSpacing = block.letterSpacingCss;
  ctx.fillStyle = resolveTextFillStyle(ctx, block.overlay, y, Math.max(1, block.lineHeightPx));
  ctx.fillText(block.counterValue ?? "", centerX, y);
  y += block.lineHeightPx;
  if (counter.unit) {
    const unitSize = counter.unitSizePx ? Math.max(10, Math.round(counter.unitSizePx * scale)) : Math.max(14, Math.min(Math.round(92 * scale), Math.round(block.fontSizePx * 0.34)));
    const p = staggerSubProgress(block.anim.elapsedSec, counter.staggerSec);
    if (p > 0.01) {
      ctx.font = `600 ${unitSize}px ${stackName}`;
      ctx.letterSpacing = "0px";
      ctx.fillStyle = rgbaCss(block.overlay.colorRgb, 0.95 * p);
      ctx.fillText(counter.unit, centerX, y + (1 - p) * Math.round(10 * scale));
    }
    y += Math.round(unitSize * 1.45);
  }
  if (counter.caption) {
    const capSize = counter.captionSizePx ? Math.max(10, Math.round(counter.captionSizePx * scale)) : Math.max(12, Math.min(Math.round(50 * scale), Math.round(block.fontSizePx * 0.24)));
    const p = staggerSubProgress(block.anim.elapsedSec, counter.staggerSec * 2);
    if (p > 0.01) {
      ctx.font = `400 ${capSize}px ${stackName}`;
      ctx.letterSpacing = "0px";
      ctx.fillStyle = rgbaCss(block.overlay.colorRgb, 0.78 * p);
      ctx.fillText(counter.caption, centerX, y + (1 - p) * Math.round(10 * scale));
    }
  }
}

function drawDonutCenterText(
  ctx: CanvasContext2DLike,
  block: MeasuredOverlayBlock,
  cx: number,
  cy: number,
  innerR: number,
  scale: number,
): void {
  const counter = block.overlay.donut?.centerCounter;
  if (!counter) return;
  const stackName = block.fontCss.split("px ")[1] ?? "sans-serif";
  const maxInnerW = innerR * 1.62;
  ctx.textAlign = "center";
  ctx.textBaseline = "top";
  ctx.font = block.fontCss;
  ctx.letterSpacing = block.letterSpacingCss;
  const rawValW = Math.max(1, ctx.measureText(block.counterValue ?? "").width);
  const fitRatio = Math.min(1, maxInnerW / rawValW);
  const fittedValSize = Math.max(14, Math.round(block.fontSizePx * fitRatio));
  const hasCap = Boolean(counter.caption);
  const valY = hasCap ? cy - Math.round(fittedValSize * 0.72) : cy - Math.round(fittedValSize * 0.5);
  ctx.font = `${block.overlay.fontWeight} ${fittedValSize}px ${stackName}`;
  ctx.fillStyle = rgbaCss(block.overlay.colorRgb, 1);
  ctx.fillText(block.counterValue ?? "", cx, valY);
  if (counter.caption) {
    const baseCapSize = Math.max(6, Math.min(Math.round(fittedValSize * 0.36), Math.round(innerR * 0.17)));
    ctx.font = `400 ${baseCapSize}px ${stackName}`;
    ctx.letterSpacing = "0px";
    const rawCapW = Math.max(1, ctx.measureText(counter.caption).width);
    const capSize = Math.max(6, Math.floor(baseCapSize * Math.min(1, (maxInnerW * 0.94) / rawCapW)));
    ctx.font = `400 ${capSize}px ${stackName}`;
    ctx.fillStyle = rgbaCss(block.overlay.colorRgb, 0.68);
    ctx.fillText(counter.caption, cx, valY + Math.round(fittedValSize * 1.18) + Math.round(2 * scale));
  }
}

function drawDonutSliceArc(
  ctx: CanvasContext2DLike,
  cx: number,
  cy: number,
  outerR: number,
  innerR: number,
  a0: number,
  a1: number,
  colorRgb: [number, number, number],
): void {
  if (a1 <= a0) return;
  ctx.beginPath();
  ctx.arc(cx, cy, outerR, a0, a1, false);
  ctx.arc(cx, cy, innerR, a1, a0, true);
  ctx.closePath();
  ctx.fillStyle = rgbaCss(colorRgb, 1);
  ctx.fill();
}

function drawDonutChartBlock(
  ctx: CanvasContext2DLike,
  block: MeasuredOverlayBlock,
  boxX: number,
  boxY: number,
  scale: number,
): void {
  const donut = block.overlay.donut!;
  const cx = boxX + block.boxW / 2;
  const cy = boxY + block.boxH / 2;
  const outerR = Math.max(8, Math.min(block.boxW, block.boxH) / 2);
  const innerR = Math.max(4, outerR * (1 - donut.thicknessRatio));
  const totalVal = donut.slices.reduce((acc, s) => acc + s.value, 0);
  const startRad = (donut.startAngleDeg * Math.PI) / 180;
  const sweepRad = Math.PI * 2 * easeOutCubic(block.anim.donutProgress);
  const gapRad = (donut.gapDeg * Math.PI) / 180;
  ctx.save();
  applyElevationShadow(ctx, scale, block.overlay.elevationShadow);
  ctx.beginPath();
  ctx.arc(cx, cy, innerR + 1, 0, Math.PI * 2);
  ctx.fillStyle = rgbaCss(donut.centerFillRgb, 1);
  ctx.fill();
  ctx.restore();
  let angleCursor = 0;
  for (const slice of donut.slices) {
    const sliceSpan = (slice.value / totalVal) * Math.PI * 2;
    const visEnd = Math.min(angleCursor + sliceSpan, sweepRad);
    if (visEnd > angleCursor + 0.005) {
      const pad = donut.slices.length > 1 ? Math.min(gapRad * 0.5, (visEnd - angleCursor) * 0.25) : 0;
      drawDonutSliceArc(ctx, cx, cy, outerR, innerR, startRad + angleCursor + pad, startRad + visEnd - pad, slice.colorRgb);
    }
    angleCursor += sliceSpan;
  }
  drawDonutCenterText(ctx, block, cx, cy, innerR, scale);
}

function drawCalloutHeaderRow(
  ctx: CanvasContext2DLike,
  block: MeasuredOverlayBlock,
  stackName: string,
  textX: number,
  rightEdgeX: number,
  cursorY: number,
): number {
  const badgeText = block.overlay.callout?.badgeText;
  const metaRight = block.overlay.callout?.metaRightText;
  if (!badgeText && !metaRight) return cursorY;
  const badgeSize = Math.max(10, Math.round(block.fontSizePx * 0.62));
  if (badgeText) {
    ctx.textAlign = "left";
    ctx.font = `600 ${badgeSize}px ${stackName}`;
    ctx.letterSpacing = "0.8px";
    ctx.fillStyle = rgbaCss(block.overlay.accentRgb, 1);
    ctx.fillText(badgeText.toUpperCase(), textX, cursorY);
  }
  if (metaRight) {
    ctx.textAlign = "right";
    ctx.font = `400 ${badgeSize}px ${stackName}`;
    ctx.letterSpacing = "0px";
    ctx.fillStyle = rgbaCss(block.overlay.colorRgb, 0.55);
    ctx.fillText(metaRight, rightEdgeX, cursorY);
  }
  return cursorY + Math.round(block.fontSizePx * 1.12);
}

function drawCalloutTextStack(
  ctx: CanvasContext2DLike,
  block: MeasuredOverlayBlock,
  textX: number,
  rightEdgeX: number,
  startY: number,
  scale: number,
): void {
  const stackName = block.fontCss.split("px ")[1] ?? "sans-serif";
  ctx.textBaseline = "top";
  let cursorY = drawCalloutHeaderRow(ctx, block, stackName, textX, rightEdgeX, startY);
  ctx.textAlign = "left";
  ctx.font = block.fontCss;
  ctx.letterSpacing = block.letterSpacingCss;
  ctx.fillStyle = rgbaCss(block.overlay.colorRgb, 1);
  for (const line of block.lines) {
    ctx.fillText(line, textX, cursorY);
    cursorY += block.lineHeightPx;
  }
  if (!block.subtitleLines || block.subtitleLines.length === 0) return;
  const subSize = Math.max(11, Math.round(block.fontSizePx * 0.8));
  const subLineH = Math.round(subSize * 1.32);
  ctx.font = `400 ${subSize}px ${stackName}`;
  ctx.letterSpacing = "0px";
  ctx.fillStyle = rgbaCss(block.overlay.colorRgb, 0.72);
  cursorY += Math.round(4 * scale);
  for (const subLine of block.subtitleLines) {
    ctx.fillText(subLine, textX, cursorY);
    cursorY += subLineH;
  }
}

function drawCalloutBlock(
  ctx: CanvasContext2DLike,
  block: MeasuredOverlayBlock,
  boxX: number,
  boxY: number,
  scale: number,
): void {
  if (block.logoImage) {
    ctx.save();
    applyElevationShadow(ctx, scale, block.overlay.elevationShadow);
    ctx.drawImage(block.logoImage, boxX + block.padX, boxY + block.padY, block.contentW, block.contentH);
    ctx.restore();
    return;
  }
  let textX = boxX + block.padX;
  if (block.iconImage) {
    const iconSize = Math.round((block.overlay.callout?.iconSizePx ?? 62) * scale);
    ctx.drawImage(block.iconImage, textX, boxY + Math.round((block.boxH - iconSize) / 2), iconSize, iconSize);
    textX += iconSize + Math.round(20 * scale);
  }
  drawCalloutTextStack(ctx, block, textX, boxX + block.boxW - block.padX, boxY + block.padY, scale);
}

function drawOverlayGlow(
  ctx: CanvasContext2DLike,
  block: MeasuredOverlayBlock,
  rect: PixelRect,
  scale: number,
): void {
  const glow = block.overlay.glow;
  if (!glow || glow.opacity <= 0) return;
  const cx = rect.x + rect.width / 2;
  const cy = rect.y + rect.height / 2;
  const outerR = Math.max(rect.width, rect.height) * 0.5 + glow.radiusPx * scale;
  const grad = ctx.createRadialGradient(cx, cy, 0, cx, cy, outerR);
  grad.addColorStop(0, rgbaCss(glow.colorRgb, glow.opacity));
  grad.addColorStop(0.55, rgbaCss(glow.colorRgb, glow.opacity * 0.35));
  grad.addColorStop(1, rgbaCss(glow.colorRgb, 0));
  ctx.save();
  ctx.fillStyle = grad;
  ctx.fillRect(cx - outerR, cy - outerR, outerR * 2, outerR * 2);
  ctx.restore();
}

function drawSpatialFxContent(
  ctx: CanvasContext2DLike,
  block: MeasuredOverlayBlock,
  width: number,
  height: number,
  scale: number,
  assets: LoadedOverlayAssets,
  mod: CanvasModuleLike,
): void {
  const { overlay, anim } = block;
  if (overlay.kind === "ui_popout") {
    const cfg = overlay.uiPopout;
    const sc = block.screenContext;
    if (!cfg || !sc || !sc.visible || !sc.screenRgb) return;
    const anchorPx: [number, number] | undefined = cfg.anchorPx
      ? [cfg.anchorPx[0], cfg.anchorPx[1]]
      : overlay.anchor
        ? [overlay.anchor.xRatio * width, overlay.anchor.yRatio * height]
        : undefined;
    renderUiPopout(ctx, {
      screenContext: sc,
      frameWidth: width,
      frameHeight: height,
      sourceUvRect: cfg.sourceUvRect,
      mode: cfg.mode,
      style: cfg.style,
      popScale: cfg.popScale,
      liftXPx: cfg.liftXPx * scale + overlay.offsetXPx * scale + anim.translateXPx,
      liftYPx: cfg.liftYPx * scale + overlay.offsetYPx * scale + anim.translateYPx,
      ...(cfg.zLiftMeters !== undefined ? { zLiftMeters: cfg.zLiftMeters } : {}),
      ...(cfg.thicknessMeters !== undefined ? { thicknessMeters: cfg.thicknessMeters } : {}),
      ...(cfg.sideEdgeRgb !== undefined ? { sideEdgeRgb: cfg.sideEdgeRgb } : {}),
      ...(cfg.autoScreenDim !== undefined ? { autoScreenDim: cfg.autoScreenDim } : {}),
      ...(cfg.sheenOpacity !== undefined ? { sheenOpacity: cfg.sheenOpacity } : {}),
      ...(cfg.widthRatio !== undefined ? { widthRatio: cfg.widthRatio } : {}),
      radiusPx: cfg.radiusPx * scale,
      ...(cfg.borderRgb !== undefined ? { borderRgb: cfg.borderRgb } : {}),
      borderWidthPx: cfg.borderWidthPx * scale,
      borderOpacity: cfg.borderOpacity,
      ...(cfg.glowRgb !== undefined ? { glowRgb: cfg.glowRgb } : {}),
      glowOpacity: cfg.glowOpacity,
      glowBlurPx: cfg.glowBlurPx * scale,
      elevationShadow: cfg.elevationShadow || overlay.elevationShadow,
      shadowStrength: cfg.shadowStrength,
      shadowOffsetXPx: cfg.shadowOffsetXPx * scale,
      shadowOffsetYPx: cfg.shadowOffsetYPx * scale,
      shadowBlurPx: cfg.shadowBlurPx * scale,
      opacity: cfg.opacity ?? 1,
      progress: anim.enterProgress,
      ...(anchorPx ? { anchorPx } : {}),
      createOffscreenCanvas: (w, h) => mod.createCanvas(w, h),
    });
    return;
  }
  if (overlay.kind === "callout_pointer" && overlay.calloutPointer && block.calloutPointerLayout) {
    renderCalloutPointer(ctx, {
      ...buildCalloutPointerParamsForOverlay(overlay, block.calloutPointerLayout, scale),
      progress: anim.enterProgress,
    });
    return;
  }
  if (overlay.kind === "lens_magnifier" && overlay.lensMagnifier) {
    const cfg = overlay.lensMagnifier;
    const sc = block.screenContext;
    if (!sc || !sc.visible || !sc.screenRgb) return;
    const dx = overlay.offsetXPx * scale + anim.translateXPx;
    const dy = overlay.offsetYPx * scale + anim.translateYPx;
    const center = block.lensCenter;
    renderLensMagnifier(ctx, {
      screenContext: sc,
      sourceUvRect: cfg.sourceUvRect,
      frameWidth: width,
      frameHeight: height,
      ...(center?.explicit ? { x: center.x, y: center.y } : { offsetXPx: cfg.offsetXPx * scale + dx, offsetYPx: cfg.offsetYPx * scale + dy }),
      radiusPx: cfg.radiusPx * scale,
      zoomFactor: cfg.zoomFactor,
      shape: cfg.shape,
      progress: anim.enterProgress,
      opacity: cfg.opacity ?? 1,
      ...(cfg.rimColorRgb !== undefined ? { rimColorRgb: cfg.rimColorRgb } : {}),
      accentRgb: cfg.accentRgb ?? overlay.accentRgb,
      ...(cfg.rimWidthPx !== undefined ? { rimWidthPx: cfg.rimWidthPx * scale } : {}),
      dropShadow: cfg.dropShadow,
      ...(cfg.showConnector !== undefined ? { showConnector: cfg.showConnector } : {}),
      ...(cfg.connectorColorRgb !== undefined ? { connectorColorRgb: cfg.connectorColorRgb } : {}),
      ...(cfg.connectorWidthPx !== undefined ? { connectorWidthPx: cfg.connectorWidthPx * scale } : {}),
      ...(cfg.connectorRingRadiusPx !== undefined ? { connectorRingRadiusPx: cfg.connectorRingRadiusPx * scale } : {}),
      createOffscreenCanvas: (w, h) => mod.createCanvas(w, h),
    });
    return;
  }
  if (overlay.kind === "route_trace" && overlay.routeTrace) {
    const cfg = overlay.routeTrace;
    const sc = block.screenContext;
    if (!sc || !sc.visible) return;
    renderRouteTrace(ctx, {
      waypointsUv: cfg.waypointsUv,
      screenContext: sc,
      progress: anim.lifeProgress,
      lineStyle: cfg.lineStyle,
      curveMode: cfg.curveMode,
      colorRgb: cfg.colorRgb ?? overlay.colorRgb,
      headColorRgb: cfg.headColorRgb ?? overlay.accentRgb,
      lineWidthPx: cfg.lineWidthPx * scale,
      glowBlurPx: cfg.glowBlurPx * scale,
      ...(cfg.dashPatternPx !== undefined ? { dashPatternPx: [cfg.dashPatternPx[0] * scale, cfg.dashPatternPx[1] * scale] as [number, number] } : {}),
      ...(cfg.headRadiusPx !== undefined ? { headRadiusPx: cfg.headRadiusPx * scale } : {}),
      showWaypoints: cfg.showWaypoints,
      opacity: cfg.opacity,
    });
    return;
  }
  const pt = block.spatialCenter ?? { x: width * 0.5, y: height * 0.5 };
  if (overlay.kind === "pulse_beacon") {
    const cfg = overlay.pulseBeacon;
    renderPulseBeacon(ctx, {
      x: pt.x,
      y: pt.y,
      progress: anim.lifeProgress,
      coreRadiusPx: (cfg?.coreRadiusPx ?? 10) * scale,
      maxRadiusPx: (cfg?.maxRadiusPx ?? 72) * scale,
      ringCount: cfg?.ringCount ?? 3,
      colorRgb: cfg?.colorRgb ?? overlay.colorRgb,
      ...(cfg?.coreColorRgb !== undefined ? { coreColorRgb: cfg.coreColorRgb } : {}),
      ...(cfg?.lineWidthPx !== undefined ? { lineWidthPx: cfg.lineWidthPx * scale } : {}),
      softGlow: cfg?.softGlow ?? true,
      glowBlurPx: (cfg?.glowBlurPx ?? 18) * scale,
      opacity: cfg?.opacity ?? 1,
    });
    return;
  }
  if (overlay.kind === "tap_ripple") {
    const cfg = overlay.tapRipple;
    renderTapRipple(ctx, {
      x: pt.x,
      y: pt.y,
      progress: anim.lifeProgress,
      radiusPx: (cfg?.radiusPx ?? 64) * scale,
      colorRgb: cfg?.colorRgb ?? overlay.colorRgb,
      ...(cfg?.ringCount !== undefined ? { ringCount: cfg.ringCount } : {}),
      ...(cfg?.lineWidthPx !== undefined ? { lineWidthPx: cfg.lineWidthPx * scale } : {}),
      ...(cfg?.opacity !== undefined ? { opacity: cfg.opacity } : {}),
    });
    return;
  }
  if (overlay.kind === "shockwave_ring") {
    const cfg = overlay.shockwave;
    renderShockwaveRing(ctx, {
      x: pt.x,
      y: pt.y,
      progress: anim.lifeProgress,
      startRadiusPx: (cfg?.startRadiusPx ?? 16) * scale,
      endRadiusPx: (cfg?.endRadiusPx ?? 180) * scale,
      colorRgb: cfg?.colorRgb ?? overlay.colorRgb,
      ...(cfg?.ringCount !== undefined ? { ringCount: cfg.ringCount } : {}),
      ...(cfg?.lineWidthPx !== undefined ? { lineWidthPx: cfg.lineWidthPx * scale } : {}),
      ...(cfg?.glowBlurPx !== undefined ? { glowBlurPx: cfg.glowBlurPx * scale } : {}),
      ...(cfg?.opacity !== undefined ? { opacity: cfg.opacity } : {}),
    });
    return;
  }
  if (overlay.kind === "motion_asset" && overlay.motionAsset) {
    const cfg = overlay.motionAsset;
    const baseParams = {
      x: pt.x,
      y: pt.y,
      progress: anim.lifeProgress,
      ...(cfg.sizePx !== undefined ? { sizePx: cfg.sizePx * scale } : {}),
      scale: cfg.scale,
      rotationDeg: cfg.rotationDeg,
      opacity: cfg.opacity,
      ...(cfg.glowRgb !== undefined ? { glowRgb: cfg.glowRgb } : {}),
      ...(cfg.glowOpacity !== undefined ? { glowOpacity: cfg.glowOpacity } : {}),
      ...(cfg.glowBlurPx !== undefined ? { glowBlurPx: cfg.glowBlurPx * scale } : {}),
    };
    if (cfg.kind === "padlock") {
      renderMotionAsset(ctx, {
        ...baseParams,
        kind: "padlock",
        ...(cfg.colorRgb !== undefined ? { colorRgb: cfg.colorRgb } : {}),
        ...(cfg.bodyColorRgb !== undefined ? { bodyColorRgb: cfg.bodyColorRgb } : {}),
        ...(cfg.shackleColorRgb !== undefined ? { shackleColorRgb: cfg.shackleColorRgb } : {}),
        ...(cfg.accentRgb !== undefined ? { accentRgb: cfg.accentRgb } : {}),
        ...(cfg.bodyOpacity !== undefined ? { bodyOpacity: cfg.bodyOpacity } : {}),
        ...(cfg.showKeyhole !== undefined ? { showKeyhole: cfg.showKeyhole } : {}),
        ...(cfg.shackleMotion !== undefined ? { shackleMotion: cfg.shackleMotion } : {}),
        ...(cfg.shackleWidthRatio !== undefined ? { shackleWidthRatio: cfg.shackleWidthRatio } : {}),
        ...(cfg.glassWashOpacity !== undefined ? { glassWashOpacity: cfg.glassWashOpacity } : {}),
        ...(cfg.triggerProgress !== undefined ? { triggerProgress: cfg.triggerProgress } : {}),
        ...(cfg.openAngleDeg !== undefined ? { openAngleDeg: cfg.openAngleDeg } : {}),
        ...(cfg.openLiftRatio !== undefined ? { openLiftRatio: cfg.openLiftRatio } : {}),
        ...(cfg.iconGlyph !== undefined ? { iconGlyph: cfg.iconGlyph } : {}),
        ...(cfg.emitShockwave !== undefined ? { emitShockwave: cfg.emitShockwave } : {}),
        ...(cfg.shockwaveColorRgb !== undefined ? { shockwaveColorRgb: cfg.shockwaveColorRgb } : {}),
        ...(cfg.shockwaveRadiusPx !== undefined ? { shockwaveRadiusPx: cfg.shockwaveRadiusPx * scale } : {}),
      });
    } else if (cfg.kind === "shield_check") {
      renderMotionAsset(ctx, {
        ...baseParams,
        kind: "shield_check",
        ...(cfg.colorRgb !== undefined ? { colorRgb: cfg.colorRgb } : {}),
        ...(cfg.accentRgb !== undefined ? { accentRgb: cfg.accentRgb } : {}),
        ...(cfg.checkRgb !== undefined ? { checkRgb: cfg.checkRgb } : {}),
        ...(cfg.sparkle !== undefined ? { sparkle: cfg.sparkle } : {}),
      });
    } else {
      const images = assets.imageSequences.get(overlay.id);
      const image = assets.images.get(overlay.id);
      const externalProgress =
        images && images.length > 1
          ? Math.min(1, anim.lifeProgress * (images.length / (images.length - 1)))
          : anim.lifeProgress;
      renderMotionAsset(ctx, {
        ...baseParams,
        progress: externalProgress,
        kind: "external",
        ...(images && images.length > 0 ? { images } : image ? { image } : {}),
      });
    }
  }
}

function drawMeasuredBlockContent(
  ctx: CanvasContext2DLike,
  block: MeasuredOverlayBlock,
  rect: PixelRect,
  width: number,
  height: number,
  scale: number,
  assets: LoadedOverlayAssets,
  mod: CanvasModuleLike,
): void {
  if (isSpatialFxOverlayKind(block.overlay.kind)) {
    drawSpatialFxContent(ctx, block, width, height, scale, assets, mod);
    return;
  }
  if (block.overlay.kind === "logo" && block.logoImage) {
    ctx.drawImage(block.logoImage, rect.x + block.padX, rect.y + block.padY, block.contentW, block.contentH);
    return;
  }
  if (block.overlay.kind === "counter") {
    drawCounterBlock(ctx, block, rect.x, rect.y, scale);
    return;
  }
  if (block.overlay.kind === "callout") {
    drawCalloutBlock(ctx, block, rect.x, rect.y, scale);
    return;
  }
  if (block.overlay.kind === "donut_chart") {
    drawDonutChartBlock(ctx, block, rect.x, rect.y, scale);
    return;
  }
  drawBlockTextLines(ctx, block, rect.x, rect.y, scale);
}

function drawMeasuredBlock(
  ctx: CanvasContext2DLike,
  block: MeasuredOverlayBlock,
  rect: PixelRect,
  width: number,
  height: number,
  assets: LoadedOverlayAssets,
  mod: CanvasModuleLike,
): void {
  const scale = computeReferenceScale(width, height);
  ctx.save();
  ctx.globalAlpha = block.anim.opacity;
  if (block.anim.blurPx > 0.08) ctx.filter = `blur(${block.anim.blurPx.toFixed(1)}px)`;
  if (block.anim.revealRatio < 0.999) {
    const clipH = Math.max(1, rect.height * block.anim.revealRatio);
    ctx.beginPath();
    ctx.rect(rect.x - 4, rect.y + rect.height - clipH, rect.width + 8, clipH + 4);
    ctx.clip();
  }
  const hasRot = Math.abs(block.anim.rotationDeg) > 1e-4;
  const hasScale = Math.abs(block.anim.scale - 1) > 1e-4;
  if (hasRot || hasScale) {
    const cx = rect.x + rect.width / 2;
    const cy = rect.y + rect.height / 2;
    ctx.translate(cx, cy);
    if (hasRot) ctx.rotate((block.anim.rotationDeg * Math.PI) / 180);
    if (hasScale) ctx.scale(block.anim.scale, block.anim.scale);
    ctx.translate(-cx, -cy);
  }
  drawOverlayGlow(ctx, block, rect, scale);
  drawBlockBackground(ctx, block, rect.x, rect.y, scale);
  drawMeasuredBlockContent(ctx, block, rect, width, height, scale, assets, mod);
  ctx.filter = "none";
  ctx.restore();
}

function drawSafeZoneGuides(
  ctx: CanvasContext2DLike,
  preset: SafeZonePresetId,
  width: number,
  height: number,
): void {
  if (preset === "none") return;
  const layout = getSafeZoneRects(preset, width, height);
  const scale = Math.max(0.35, computeReferenceScale(width, height));
  ctx.save();
  ctx.setLineDash([Math.max(4, Math.round(10 * scale)), Math.max(3, Math.round(6 * scale))]);
  ctx.lineWidth = Math.max(1, Math.round(2 * scale));
  for (const zone of layout.obstructedRects) {
    ctx.fillStyle = "rgba(239, 68, 68, 0.16)";
    ctx.strokeStyle = "rgba(248, 113, 113, 0.85)";
    ctx.beginPath();
    ctx.rect(zone.x + 1, zone.y + 1, Math.max(0, zone.width - 2), Math.max(0, zone.height - 2));
    ctx.fill();
    ctx.stroke();
    if (zone.label && zone.height >= 16) {
      ctx.fillStyle = "rgba(254, 226, 226, 0.92)";
      ctx.font = `700 ${Math.max(9, Math.round(20 * scale))}px "Inter", Arial, sans-serif`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(zone.label, zone.x + zone.width / 2, zone.y + zone.height / 2);
    }
  }
  ctx.strokeStyle = "rgba(52, 211, 153, 0.9)";
  ctx.beginPath();
  ctx.rect(layout.safeRect.x, layout.safeRect.y, layout.safeRect.width, layout.safeRect.height);
  ctx.stroke();
  ctx.restore();
}

function resolveStackPairGapPx(prevKind: OverlayKind, nextKind: OverlayKind, scale: number): number {
  let base = 20;
  if (prevKind === "eyebrow" && nextKind === "headline") base = 14;
  else if (prevKind === "badge" && (nextKind === "headline" || nextKind === "counter")) base = 22;
  else if ((prevKind === "headline" || prevKind === "counter") && nextKind === "subheadline") base = 18;
  else if (
    (prevKind === "headline" || prevKind === "subheadline" || prevKind === "counter") &&
    nextKind === "cta_pill"
  ) {
    base = 34;
  } else if (
    prevKind === "logo" &&
    (nextKind === "eyebrow" ||
      nextKind === "headline" ||
      nextKind === "subheadline" ||
      nextKind === "counter" ||
      nextKind === "badge" ||
      nextKind === "cta_pill")
  ) {
    base = 28;
  }
  return Math.max(6, Math.round(base * scale));
}

export function resolveVisualDeviceVerticalBounds(
  deviceBbox: { x: number; y: number; width: number; height: number },
  screenBbox?: { x: number; y: number; width: number; height: number },
): { topY: number; bottomY: number } {
  if (screenBbox && screenBbox.width > 0 && screenBbox.height > 0) {
    const rawTopBezel = deviceBbox.height > 0 ? screenBbox.y - deviceBbox.y : 0;
    const estBezel = Math.round(
      Math.max(
        screenBbox.height * 0.022,
        Math.min(screenBbox.height * 0.06, rawTopBezel > 0 ? rawTopBezel : screenBbox.height * 0.032),
      ),
    );
    const topY =
      deviceBbox.height > 0 && rawTopBezel >= 0 && rawTopBezel <= screenBbox.height * 0.08
        ? deviceBbox.y
        : Math.max(0, screenBbox.y - estBezel);
    const estBottomY = screenBbox.y + screenBbox.height + Math.round(estBezel * 1.15);
    const rawDevBottom = deviceBbox.height > 0 ? deviceBbox.y + deviceBbox.height : estBottomY;
    return { topY, bottomY: Math.min(rawDevBottom, estBottomY) };
  }
  return { topY: deviceBbox.y, bottomY: deviceBbox.y + deviceBbox.height };
}

function resolveDeviceBoundsAtTime(
  timeSec: number,
  windows: readonly ShotDeviceBoundsWindow[] | undefined,
): { bounds: ShotDeviceBoundsWindow | undefined; windowKey: string } {
  if (!windows || windows.length === 0) {
    return { bounds: undefined, windowKey: "none" };
  }
  let winnerIdx = -1;
  for (let i = 0; i < windows.length; i++) {
    const win = windows[i]!;
    const isLast = i === windows.length - 1;
    const inside = isLast
      ? timeSec >= win.startSec - 1e-6 && timeSec <= win.endSec + 1e-6
      : timeSec >= win.startSec - 1e-6 && timeSec < win.endSec - 1e-6;
    if (inside) winnerIdx = i;
  }
  if (winnerIdx >= 0) {
    return { bounds: windows[winnerIdx]!, windowKey: `d${winnerIdx}` };
  }
  return { bounds: undefined, windowKey: "none" };
}

function layoutSlotStack(
  ctx: CanvasContext2DLike,
  slot: OverlaySlotId,
  items: Array<{ overlay: ResolvedOverlay; anim: OverlayAnimState }>,
  width: number,
  height: number,
  assets: LoadedOverlayAssets,
  layoutSafeZone: SafeZonePresetId = "none",
  deviceBounds?: ShotDeviceBoundsWindow,
): Array<{ block: MeasuredOverlayBlock; rect: PixelRect }> {
  const scale = computeReferenceScale(width, height);
  const slotBox = getOverlaySlotBounds(slot, width, height, layoutSafeZone);
  const { safeRect } = getSafeZoneRects(layoutSafeZone, width, height);
  const measured = items.map((entry) => measureOverlayBlock(ctx, entry.overlay, entry.anim, slotBox.width, width, height, assets, layoutSafeZone));
  const pairGaps: number[] = [];
  for (let i = 0; i < measured.length - 1; i++) {
    pairGaps.push(resolveStackPairGapPx(measured[i]!.overlay.kind, measured[i + 1]!.overlay.kind, scale));
  }
  const totalGapH = pairGaps.reduce((acc, g) => acc + g, 0);
  const totalH = measured.reduce((acc, block) => acc + block.boxH, 0) + totalGapH;
  const topLift = layoutSafeZone === "none" ? 0.04 : 0.14;
  let cursorY =
    slot === "bottom_safe"
      ? slotBox.y + Math.max(0, slotBox.height - totalH - Math.round(18 * scale))
      : slot === "left_col" || slot === "right_col" || slot === "center"
        ? slotBox.y + Math.max(0, (slotBox.height - totalH) / 2)
        : slotBox.y + Math.max(0, Math.round((slotBox.height - totalH) * topLift));

  const isPortrait = height > width * 1.1;
  if (isPortrait && deviceBounds && deviceBounds.deviceBbox.width > 0 && deviceBounds.deviceBbox.height > 0) {
    const { topY: devTopY, bottomY: devBottomY } = resolveVisualDeviceVerticalBounds(
      deviceBounds.deviceBbox,
      deviceBounds.screenBbox,
    );
    const minClearance = Math.round(36 * scale);
    if (slot === "top_safe") {
      const desiredGap = Math.round(68 * scale);
      const targetY = devTopY - desiredGap - totalH;
      const maxAllowedY = devTopY - minClearance - totalH;
      if (maxAllowedY >= safeRect.y) {
        cursorY = Math.max(safeRect.y, Math.min(targetY, maxAllowedY));
      }
    } else if (slot === "bottom_safe") {
      const desiredGap = Math.round(76 * scale);
      const targetY = devBottomY + desiredGap;
      const minAllowedY = devBottomY + minClearance;
      const maxAllowedY = safeRect.y + safeRect.height - totalH;
      if (minAllowedY <= maxAllowedY) {
        cursorY = Math.min(maxAllowedY, Math.max(targetY, minAllowedY));
      }
    }
  }

  const placed: Array<{ block: MeasuredOverlayBlock; rect: PixelRect }> = [];
  for (let i = 0; i < measured.length; i++) {
    const block = measured[i]!;
    const align = block.overlay.align;
    const baseX = align === "left" ? slotBox.x : align === "right" ? slotBox.x + slotBox.width - block.boxW : slotBox.x + (slotBox.width - block.boxW) / 2;
    const boxX = baseX + block.overlay.offsetXPx * scale + block.anim.translateXPx;
    const boxY = cursorY + block.overlay.offsetYPx * (height / 1920) + block.anim.translateYPx;
    placed.push({ block, rect: makeRect(boxX, boxY, block.boxW, block.boxH) });
    cursorY += block.boxH + (pairGaps[i] ?? 0);
  }
  return placed;
}

function layoutAnchoredOverlays(
  ctx: CanvasContext2DLike,
  items: Array<{ overlay: ResolvedOverlay; anim: OverlayAnimState }>,
  width: number,
  height: number,
  assets: LoadedOverlayAssets,
): Array<{ block: MeasuredOverlayBlock; rect: PixelRect }> {
  const scale = computeReferenceScale(width, height);
  const maxSlotW = Math.round(width * 0.86);
  return items.map((entry) => {
    const block = measureOverlayBlock(ctx, entry.overlay, entry.anim, maxSlotW, width, height, assets);
    const anchor = entry.overlay.anchor!;
    const cx = anchor.xRatio * width + entry.overlay.offsetXPx * scale + entry.anim.translateXPx;
    const cy = anchor.yRatio * height + entry.overlay.offsetYPx * scale + entry.anim.translateYPx;
    const originX = entry.overlay.anchorOriginX ?? "center";
    const originY = entry.overlay.anchorOriginY ?? "center";
    const rectX = originX === "left" ? cx : originX === "right" ? cx - block.boxW : cx - block.boxW / 2;
    const rectY = originY === "top" ? cy : originY === "bottom" ? cy - block.boxH : cy - block.boxH / 2;
    return { block, rect: makeRect(rectX, rectY, block.boxW, block.boxH) };
  });
}

function layoutSpatialFxOverlays(
  ctx: CanvasContext2DLike,
  items: Array<{ overlay: ResolvedOverlay; anim: OverlayAnimState }>,
  width: number,
  height: number,
  assets: LoadedOverlayAssets,
  layoutSafeZone: SafeZonePresetId,
  screenContexts?: readonly OverlayScreenContext[],
): Array<{ block: MeasuredOverlayBlock; rect: PixelRect }> {
  const scale = computeReferenceScale(width, height);
  const activePopoutParamsById = new Map<string, UiPopoutMeasureParams>();
  for (const entry of items) {
    if (entry.overlay.kind !== "ui_popout" || !entry.overlay.uiPopout) continue;
    const sc = resolveScreenContextForOverlay(entry.overlay, screenContexts);
    if (!sc || !sc.visible) continue;
    const p = buildUiPopoutMeasureParams(entry.overlay, entry.anim, sc, width, height, scale);
    if (p) activePopoutParamsById.set(entry.overlay.id, p);
  }
  return items.map((entry) => {
    const block = measureSpatialFxBlock(
      ctx,
      entry.overlay,
      entry.anim,
      width,
      height,
      assets,
      layoutSafeZone,
      screenContexts,
      activePopoutParamsById,
    );
    const rect = block.spatialRect ?? makeRect(0, 0, block.boxW, block.boxH);
    return { block, rect };
  });
}

function isEnoentErr(err: unknown): boolean {
  return typeof err === "object" && err !== null && "code" in err && (err as { code?: unknown }).code === "ENOENT";
}

async function tryLoadImage(mod: CanvasModuleLike, imgPath: string, strict: boolean): Promise<CanvasImageLike | null> {
  let fileStat;
  try {
    fileStat = await stat(imgPath);
  } catch (err) {
    if (!strict && isEnoentErr(err)) return null;
    throw err;
  }
  if (!fileStat.isFile() || fileStat.size <= 0) {
    if (strict) throw new Error(`Overlay image file is empty or not a regular file: "${imgPath}"`);
    return null;
  }
  return mod.loadImage(imgPath);
}

async function loadOverlayImages(
  mod: CanvasModuleLike,
  overlays: ResolvedOverlay[],
  strict: boolean,
): Promise<LoadedOverlayAssets> {
  const images = new Map<string, CanvasImageLike>();
  const imageSequences = new Map<string, CanvasImageLike[]>();
  for (const item of overlays) {
    if (item.fontPath) registerOverlayFont(mod, item.fontPath, item.fontFamily, item.id);
    if ((item.kind === "logo" || item.kind === "callout") && item.imagePath) {
      const loaded = await tryLoadImage(mod, item.imagePath, strict);
      if (loaded) images.set(item.id, loaded);
    }
    if (item.kind === "callout" && item.callout?.iconPath) {
      const iconLoaded = await tryLoadImage(mod, item.callout.iconPath, strict);
      if (iconLoaded) images.set(`${item.id}:icon`, iconLoaded);
    }
    if (item.kind === "motion_asset" && item.motionAsset?.kind === "external") {
      if (item.motionAsset.framePaths && item.motionAsset.framePaths.length > 0) {
        const frames: CanvasImageLike[] = [];
        for (const framePath of item.motionAsset.framePaths) {
          const loaded = await tryLoadImage(mod, framePath, strict);
          if (loaded) frames.push(loaded);
        }
        if (frames.length > 0) imageSequences.set(item.id, frames);
      }
      const singlePath = item.motionAsset.imagePath ?? (!item.motionAsset.framePaths?.length ? item.imagePath : undefined);
      if (singlePath) {
        const loaded = await tryLoadImage(mod, singlePath, strict);
        if (loaded) images.set(item.id, loaded);
      }
    }
  }
  return { images, imageSequences };
}

/**
 * Loads Canvas, fonts, and optional logo/callout/motion_asset dimensions once and returns a pure
 * synchronous `measureAtTime` helper sharing `layoutSlotStack` with Step 3 rendering.
 */
export async function createOverlayMeasurer(options: {
  width: number;
  height: number;
  overlays: ResolvedOverlay[];
  layoutSafeZone?: SafeZonePresetId;
  shotDeviceBounds?: readonly ShotDeviceBoundsWindow[];
}): Promise<OverlayMeasurer> {
  if (options.overlays.length === 0) {
    return { measureAtTime: () => [] };
  }
  const mod = await requireCanvasModule();
  const assets = await loadOverlayImages(mod, options.overlays, false);
  const ctx = mod.createCanvas(1, 1).getContext("2d");
  const layoutSafeZone: SafeZonePresetId = options.layoutSafeZone ?? "none";
  return {
    measureAtTime(timeSec: number, screenContexts?: readonly OverlayScreenContext[]): MeasuredOverlayPlacement[] {
      const { activeBySlot, anchored, spatialFx } = collectActiveOverlaysBySlot(options.overlays, timeSec, options.width, options.height, "none", screenContexts);
      if (activeBySlot.size === 0 && anchored.length === 0 && spatialFx.length === 0) return [];
      const { bounds: activeDeviceBounds } = resolveDeviceBoundsAtTime(timeSec, options.shotDeviceBounds);
      const placements: MeasuredOverlayPlacement[] = [];
      for (const [slot, items] of activeBySlot.entries()) {
        for (const entry of layoutSlotStack(ctx, slot, items, options.width, options.height, assets, layoutSafeZone, activeDeviceBounds)) {
          placements.push({ overlay: entry.block.overlay, rect: entry.rect, lines: entry.block.lines });
        }
      }
      for (const entry of layoutAnchoredOverlays(ctx, anchored, options.width, options.height, assets)) {
        placements.push({ overlay: entry.block.overlay, rect: entry.rect, lines: entry.block.lines });
      }
      for (const entry of layoutSpatialFxOverlays(ctx, spatialFx, options.width, options.height, assets, layoutSafeZone, screenContexts)) {
        placements.push({ overlay: entry.block.overlay, rect: entry.rect, lines: entry.block.lines });
      }
      return placements;
    },
  };
}

/**
 * Computes exact pixel bounding boxes of all visible overlays at `timeSec`
 * using the exact same `layoutSlotStack` engine as Step 3 rendering.
 */
export async function measureOverlayRectsAtTime(options: {
  width: number;
  height: number;
  overlays: ResolvedOverlay[];
  timeSec: number;
  layoutSafeZone?: SafeZonePresetId;
  shotDeviceBounds?: readonly ShotDeviceBoundsWindow[];
  screenContexts?: readonly OverlayScreenContext[];
}): Promise<MeasuredOverlayPlacement[]> {
  const measurer = await createOverlayMeasurer(options);
  return measurer.measureAtTime(options.timeSec, options.screenContexts);
}

function hashScreenRgbSample(
  rgb: Uint8Array | undefined,
  width: number,
  height: number,
  extraUvRects: ReadonlyArray<readonly [number, number, number, number]>,
): string {
  if (!rgb || rgb.byteLength === 0) return "none";
  let h = 2166136261 >>> 0;
  h = Math.imul(h ^ rgb.byteLength, 16777619) >>> 0;
  const total = rgb.byteLength;
  if (extraUvRects.length > 0 && width > 0 && height > 0) {
    const grid = 12;
    for (const [u0, v0, uw, vh] of extraUvRects) {
      for (let gy = 0; gy < grid; gy++) {
        const sy = Math.min(height - 1, Math.max(0, Math.floor((v0 + ((gy + 0.5) / grid) * vh) * height)));
        const rowOff = sy * width;
        for (let gx = 0; gx < grid; gx++) {
          const sx = Math.min(width - 1, Math.max(0, Math.floor((u0 + ((gx + 0.5) / grid) * uw) * width)));
          const off = (rowOff + sx) * 3;
          if (off + 2 < total) {
            h = Math.imul(h ^ rgb[off]!, 16777619) >>> 0;
            h = Math.imul(h ^ rgb[off + 1]!, 16777619) >>> 0;
            h = Math.imul(h ^ rgb[off + 2]!, 16777619) >>> 0;
          }
        }
      }
    }
    return h.toString(36);
  }
  const step = Math.max(1, Math.floor(total / 256));
  for (let i = 0; i < total; i += step) {
    h = Math.imul(h ^ rgb[i]!, 16777619) >>> 0;
  }
  h = Math.imul(h ^ rgb[total - 1]!, 16777619) >>> 0;
  return h.toString(36);
}

function buildScreenContextsKey(
  spatialFx: ReadonlyArray<{ overlay: ResolvedOverlay; anim: OverlayAnimState }>,
  screenContexts?: readonly OverlayScreenContext[],
): string {
  if (!screenContexts || screenContexts.length === 0 || spatialFx.length === 0) return "";
  const needsScreen = spatialFx.some(
    (entry) =>
      entry.overlay.kind === "ui_popout" ||
      entry.overlay.kind === "lens_magnifier" ||
      entry.overlay.kind === "route_trace" ||
      (entry.overlay.kind === "callout_pointer" && entry.overlay.calloutPointer?.targetUv !== undefined) ||
      entry.overlay.screenUv !== undefined,
  );
  if (!needsScreen) return "";
  const liveRgbUvRects: Array<readonly [number, number, number, number]> = [];
  for (const entry of spatialFx) {
    if (entry.overlay.kind === "ui_popout" && entry.overlay.uiPopout) {
      liveRgbUvRects.push(entry.overlay.uiPopout.sourceUvRect);
    } else if (entry.overlay.kind === "lens_magnifier" && entry.overlay.lensMagnifier) {
      liveRgbUvRects.push(entry.overlay.lensMagnifier.sourceUvRect);
    }
  }
  const parts: string[] = [];
  for (const sc of screenContexts) {
    const hKey = sc.homographyPxToUv.map((v) => v.toFixed(5)).join(",");
    const mKey = sc.screenToPxClip ? sc.screenToPxClip.map((v) => v.toFixed(4)).join(",") : "";
    const nKey = sc.normalPxClip ? sc.normalPxClip.map((v) => v.toFixed(4)).join(",") : "";
    const rgbHash = liveRgbUvRects.length > 0 ? hashScreenRgbSample(sc.screenRgb, sc.screenWidth, sc.screenHeight, liveRgbUvRects) : "skip";
    parts.push(`${sc.deviceId}:${sc.visible ? 1 : 0}:${sc.screenWidth}x${sc.screenHeight}:${hKey}:${mKey}:${nKey}:${rgbHash}`);
  }
  return `|sc:${parts.join(";")}`;
}

function collectActiveOverlaysBySlot(
  overlays: ResolvedOverlay[],
  timeSec: number,
  width: number,
  height: number,
  safeZone: SafeZonePresetId,
  screenContexts?: readonly OverlayScreenContext[],
): {
  activeBySlot: Map<OverlaySlotId, Array<{ overlay: ResolvedOverlay; anim: OverlayAnimState }>>;
  anchored: Array<{ overlay: ResolvedOverlay; anim: OverlayAnimState }>;
  spatialFx: Array<{ overlay: ResolvedOverlay; anim: OverlayAnimState }>;
  frameKey: string;
} {
  const activeBySlot = new Map<OverlaySlotId, Array<{ overlay: ResolvedOverlay; anim: OverlayAnimState }>>();
  const anchored: Array<{ overlay: ResolvedOverlay; anim: OverlayAnimState }> = [];
  const spatialFx: Array<{ overlay: ResolvedOverlay; anim: OverlayAnimState }> = [];
  const keyParts: string[] = [safeZone];
  for (const item of overlays) {
    const anim = computeOverlayAnimState(item, timeSec, width, height);
    if (!anim.visible) continue;
    keyParts.push(`${item.id}:${anim.stateKey}`);
    if (isSpatialFxOverlayKind(item.kind)) {
      spatialFx.push({ overlay: item, anim });
      continue;
    }
    if (item.anchor) {
      anchored.push({ overlay: item, anim });
      continue;
    }
    const bucket = activeBySlot.get(item.slot) ?? [];
    bucket.push({ overlay: item, anim });
    activeBySlot.set(item.slot, bucket);
  }
  const scKey = buildScreenContextsKey(spatialFx, screenContexts);
  return { activeBySlot, anchored, spatialFx, frameKey: `${keyParts.join("|")}${scKey}` };
}

function scrimCoversAnyRect(scrim: EdgeScrimConfig, placedRects: PixelRect[], height: number): boolean {
  const safeH = Math.max(1, height);
  for (const rect of placedRects) {
    const normY = (rect.y + rect.height * 0.5) / safeH;
    if (scrim.position === "top" && normY <= scrim.heightRatio) return true;
    if (scrim.position === "bottom" && normY >= 1 - scrim.heightRatio) return true;
  }
  return false;
}

function drawEdgeScrims(
  ctx: CanvasContext2DLike,
  edgeScrims: EdgeScrimConfig[],
  placedRects: PixelRect[],
  hasAnyOverlays: boolean,
  width: number,
  height: number,
): void {
  for (const scrim of edgeScrims) {
    if (hasAnyOverlays && !scrimCoversAnyRect(scrim, placedRects, height)) continue;
    const bandH = Math.round(height * scrim.heightRatio);
    const y0 = scrim.position === "top" ? 0 : height - bandH;
    const grad = scrim.position === "top"
      ? ctx.createLinearGradient(0, 0, 0, bandH)
      : ctx.createLinearGradient(0, height, 0, height - bandH);
    grad.addColorStop(0, rgbaCss(scrim.colorRgb, scrim.opacity));
    grad.addColorStop(1, rgbaCss(scrim.colorRgb, 0));
    ctx.save();
    ctx.fillStyle = grad;
    ctx.fillRect(0, y0, width, bandH);
    ctx.restore();
  }
}

function paintOverlayFrame(params: {
  ctx: CanvasContext2DLike;
  mod: CanvasModuleLike;
  width: number;
  height: number;
  activeBySlot: Map<OverlaySlotId, Array<{ overlay: ResolvedOverlay; anim: OverlayAnimState }>>;
  anchored: Array<{ overlay: ResolvedOverlay; anim: OverlayAnimState }>;
  spatialFx: Array<{ overlay: ResolvedOverlay; anim: OverlayAnimState }>;
  edgeScrims: EdgeScrimConfig[];
  hasAnyOverlays: boolean;
  safeZone: SafeZonePresetId;
  layoutSafeZone: SafeZonePresetId;
  deviceBounds?: ShotDeviceBoundsWindow;
  assets: LoadedOverlayAssets;
  screenContexts?: readonly OverlayScreenContext[];
}): Buffer {
  params.ctx.clearRect(0, 0, params.width, params.height);
  const placedBlocks: Array<{ block: MeasuredOverlayBlock; rect: PixelRect }> = [];
  for (const [slot, items] of params.activeBySlot.entries()) {
    placedBlocks.push(...layoutSlotStack(params.ctx, slot, items, params.width, params.height, params.assets, params.layoutSafeZone, params.deviceBounds));
  }
  placedBlocks.push(...layoutAnchoredOverlays(params.ctx, params.anchored, params.width, params.height, params.assets));
  placedBlocks.push(...layoutSpatialFxOverlays(params.ctx, params.spatialFx, params.width, params.height, params.assets, params.layoutSafeZone, params.screenContexts));
  const baseZById = new Map<string, number>();
  for (const entry of placedBlocks) {
    baseZById.set(entry.block.overlay.id, entry.block.overlay.zIndex);
  }
  const effectiveZ = (ov: ResolvedOverlay): number => {
    const followId = ov.kind === "tap_ripple" ? ov.tapRipple?.followPopoutId : undefined;
    if (followId !== undefined) {
      const targetZ = baseZById.get(followId);
      if (targetZ !== undefined && ov.zIndex <= targetZ) {
        return targetZ + 0.5;
      }
    }
    return ov.zIndex;
  };
  const sortedBlocks = placedBlocks
    .map((entry, idx) => ({ entry, idx, z: effectiveZ(entry.block.overlay) }))
    .sort((a, b) => (a.z !== b.z ? a.z - b.z : a.idx - b.idx))
    .map((x) => x.entry);
  const scrimCheckRects = sortedBlocks
    .filter((entry) => !isSpatialFxOverlayKind(entry.block.overlay.kind))
    .map((entry) => entry.rect);
  drawEdgeScrims(params.ctx, params.edgeScrims, scrimCheckRects, params.hasAnyOverlays, params.width, params.height);
  for (const entry of sortedBlocks) {
    drawMeasuredBlock(params.ctx, entry.block, entry.rect, params.width, params.height, params.assets, params.mod);
  }
  drawSafeZoneGuides(params.ctx, params.safeZone, params.width, params.height);
  const imageData = params.ctx.getImageData(0, 0, params.width, params.height).data;
  return Buffer.from(imageData.buffer, imageData.byteOffset, imageData.byteLength);
}

function resolveEdgeScrimsAtTime(
  timeSec: number,
  shotEdgeScrims: readonly ShotEdgeScrimWindow[] | undefined,
  fallback: EdgeScrimConfig[],
): { scrims: EdgeScrimConfig[]; windowKey: string } {
  if (!shotEdgeScrims || shotEdgeScrims.length === 0) {
    return { scrims: fallback, windowKey: "global" };
  }
  let winnerIdx = -1;
  for (let i = 0; i < shotEdgeScrims.length; i++) {
    const win = shotEdgeScrims[i]!;
    const isLast = i === shotEdgeScrims.length - 1;
    const inside = isLast
      ? timeSec >= win.startSec - 1e-6 && timeSec <= win.endSec + 1e-6
      : timeSec >= win.startSec - 1e-6 && timeSec < win.endSec - 1e-6;
    if (inside) winnerIdx = i;
  }
  if (winnerIdx >= 0) {
    return { scrims: shotEdgeScrims[winnerIdx]!.edgeScrims, windowKey: `w${winnerIdx}` };
  }
  return { scrims: fallback, windowKey: "global" };
}

export async function createOverlaySession(options: {
  width: number;
  height: number;
  overlays: ResolvedOverlay[];
  edgeScrims?: EdgeScrimConfig[];
  shotEdgeScrims?: ShotEdgeScrimWindow[];
  shotDeviceBounds?: readonly ShotDeviceBoundsWindow[];
  safeZone?: SafeZonePresetId;
  layoutSafeZone?: SafeZonePresetId;
  filter?: (overlay: ResolvedOverlay) => boolean;
}): Promise<OverlaySession> {
  const safeZone: SafeZonePresetId = options.safeZone ?? "none";
  const layoutSafeZone: SafeZonePresetId = options.layoutSafeZone ?? "none";
  const edgeScrims = options.edgeScrims ?? [];
  const shotEdgeScrims = options.shotEdgeScrims;
  const shotDeviceBounds = options.shotDeviceBounds;
  const filteredOverlays = options.filter ? options.overlays.filter(options.filter) : options.overlays;
  const hasEdgeScrims =
    edgeScrims.length > 0 ||
    (shotEdgeScrims !== undefined && shotEdgeScrims.some((w) => w.edgeScrims.length > 0));
  if (filteredOverlays.length === 0 && !hasEdgeScrims && safeZone === "none") {
    return { width: options.width, height: options.height, renderFrameRgba: () => null };
  }
  const mod = await requireCanvasModule();
  const assets = await loadOverlayImages(mod, filteredOverlays, true);
  const ctx = mod.createCanvas(options.width, options.height).getContext("2d");
  let lastKey = "";
  let cachedBuffer: Buffer | null = null;
  return {
    width: options.width, height: options.height,
    renderFrameRgba(timeSec: number, screenContexts?: readonly OverlayScreenContext[]): Uint8Array | null {
      const { activeBySlot, anchored, spatialFx, frameKey } = collectActiveOverlaysBySlot(
        filteredOverlays, timeSec, options.width, options.height, safeZone, screenContexts,
      );
      const { scrims: activeScrims, windowKey } = resolveEdgeScrimsAtTime(timeSec, shotEdgeScrims, edgeScrims);
      const { bounds: activeDeviceBounds, windowKey: devWinKey } = resolveDeviceBoundsAtTime(timeSec, shotDeviceBounds);
      if (activeBySlot.size === 0 && anchored.length === 0 && spatialFx.length === 0 && activeScrims.length === 0 && safeZone === "none") return null;
      const cacheKey = `${frameKey}|scrim:${windowKey}|dev:${devWinKey}`;
      if (cachedBuffer && cacheKey === lastKey) return cachedBuffer;
      lastKey = cacheKey;
      cachedBuffer = paintOverlayFrame({
        ctx, mod, width: options.width, height: options.height,
        activeBySlot, anchored, spatialFx, edgeScrims: activeScrims,
        hasAnyOverlays: filteredOverlays.length > 0, safeZone, layoutSafeZone,
        ...(activeDeviceBounds ? { deviceBounds: activeDeviceBounds } : {}),
        assets,
        ...(screenContexts ? { screenContexts } : {}),
      });
      return cachedBuffer;
    },
  };
}

/**
 * Straight-alpha composites `overlayRgba` (`w*h*4`) in place over `dstRgb24` (`w*h*3`),
 * skipping fully transparent overlay pixels for high throughput on CPU.
 */
export function blendRgbaOverRgb24(dstRgb24: Uint8Array, overlayRgba: Uint8Array): void {
  const pixelCount = Math.floor(overlayRgba.byteLength / 4);
  if (dstRgb24.byteLength !== pixelCount * 3) {
    throw new Error(`blendRgbaOverRgb24 buffer mismatch: rgb24=${dstRgb24.byteLength}, rgba=${overlayRgba.byteLength}`);
  }
  if (overlayRgba.byteOffset % 4 === 0 && overlayRgba.byteLength % 4 === 0) {
    const u32 = new Uint32Array(overlayRgba.buffer, overlayRgba.byteOffset, pixelCount);
    for (let i = 0; i < pixelCount; i++) {
      if (u32[i] === 0) continue;
      const srcIdx = i << 2;
      const a = overlayRgba[srcIdx + 3]!;
      if (a === 0) continue;
      const dstIdx = i * 3;
      if (a === 255) {
        dstRgb24[dstIdx] = overlayRgba[srcIdx]!;
        dstRgb24[dstIdx + 1] = overlayRgba[srcIdx + 1]!;
        dstRgb24[dstIdx + 2] = overlayRgba[srcIdx + 2]!;
        continue;
      }
      const inv = 255 - a;
      dstRgb24[dstIdx] = ((overlayRgba[srcIdx]! * a + dstRgb24[dstIdx]! * inv + 128) * 257) >>> 16;
      dstRgb24[dstIdx + 1] = ((overlayRgba[srcIdx + 1]! * a + dstRgb24[dstIdx + 1]! * inv + 128) * 257) >>> 16;
      dstRgb24[dstIdx + 2] = ((overlayRgba[srcIdx + 2]! * a + dstRgb24[dstIdx + 2]! * inv + 128) * 257) >>> 16;
    }
    return;
  }
  for (let i = 0; i < pixelCount; i++) {
    const srcIdx = i << 2;
    const a = overlayRgba[srcIdx + 3]!;
    if (a === 0) continue;
    const dstIdx = i * 3;
    if (a === 255) {
      dstRgb24[dstIdx] = overlayRgba[srcIdx]!;
      dstRgb24[dstIdx + 1] = overlayRgba[srcIdx + 1]!;
      dstRgb24[dstIdx + 2] = overlayRgba[srcIdx + 2]!;
      continue;
    }
    const inv = 255 - a;
    dstRgb24[dstIdx] = ((overlayRgba[srcIdx]! * a + dstRgb24[dstIdx]! * inv + 128) * 257) >>> 16;
    dstRgb24[dstIdx + 1] = ((overlayRgba[srcIdx + 1]! * a + dstRgb24[dstIdx + 1]! * inv + 128) * 257) >>> 16;
    dstRgb24[dstIdx + 2] = ((overlayRgba[srcIdx + 2]! * a + dstRgb24[dstIdx + 2]! * inv + 128) * 257) >>> 16;
  }
}

/**
 * Straight-alpha composites `overlayRgba` (`w*h*4`) in place over `dstRgba` (`w*h*4`).
 */
export function blendRgbaOverRgba(dstRgba: Uint8Array, overlayRgba: Uint8Array): void {
  if (dstRgba.byteLength !== overlayRgba.byteLength) {
    throw new Error(`blendRgbaOverRgba buffer mismatch: dst=${dstRgba.byteLength}, src=${overlayRgba.byteLength}`);
  }
  for (let off = 0; off < overlayRgba.byteLength; off += 4) {
    const srcA = overlayRgba[off + 3]!;
    if (srcA === 0) continue;
    const dstA = dstRgba[off + 3]!;
    const dstWeight = (dstA * (255 - srcA)) / 255;
    const exactOutA = srcA + dstWeight;
    if (exactOutA <= 0) continue;
    dstRgba[off] = Math.min(255, Math.round((overlayRgba[off]! * srcA + dstRgba[off]! * dstWeight) / exactOutA));
    dstRgba[off + 1] = Math.min(255, Math.round((overlayRgba[off + 1]! * srcA + dstRgba[off + 1]! * dstWeight) / exactOutA));
    dstRgba[off + 2] = Math.min(255, Math.round((overlayRgba[off + 2]! * srcA + dstRgba[off + 2]! * dstWeight) / exactOutA));
    dstRgba[off + 3] = Math.min(255, Math.round(exactOutA));
  }
}
