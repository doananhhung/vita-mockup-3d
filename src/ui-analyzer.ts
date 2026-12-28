import { access, mkdir, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { inspectMedia, openScreenDecodePipe, type MediaInfo } from "./media.js";
import type { AppRecommendedPalette } from "./visual.js";

export type { AppRecommendedPalette } from "./visual.js";

/** Normalized screen UV rectangle `[u, v, w, h]` inside `[0, 1] x [0, 1]`. */
export type UiUvRect = [number, number, number, number];
export type UiRgbTuple = [number, number, number];

export type UiEventKind =
  | "tap_control"
  | "modal_popup"
  | "scroll_feed"
  | "screen_transition"
  | "static_read"
  | "os_chrome_artifact";

export type StatusBarArtifactPosition = "top_left" | "top_right" | "top_center";

export interface DetectedStatusBarArtifact {
  kind: "recording_pill";
  position: StatusBarArtifactPosition;
  uvRect: UiUvRect;
  confidence: number;
  persistenceRatio: number;
  dominantRgb: UiRgbTuple;
}

export interface UiFrameChangeGrid {
  cols: number;
  rows: number;
  /** Per-cell changed pixel ratio in `[0, 1]`, row-major (`rows * cols`). */
  changedRatio: Float32Array;
  /** Per-cell mean RGB L1 delta in `[0, 255]`, row-major (`rows * cols`). */
  meanDelta: Float32Array;
  /** Total fraction of frame pixels exceeding pixel diff threshold in `[0, 1]`. */
  totalChangedRatio: number;
  /** Number of non-status-bar cells exceeding localized change thresholds. */
  activeCellCount: number;
  /** Peak single-cell changed pixel ratio among non-status-bar cells. */
  maxCellChangedRatio: number;
  /** Peak single-cell mean RGB delta among non-status-bar cells. */
  maxCellMeanDelta: number;
  /** Tight UV bounding box around the primary localized cluster, or `null` if static. */
  hotspotUvRect: UiUvRect | null;
}

export interface UiSafeTextRegion {
  uvRect: UiUvRect;
  /** Low-detail / surface uniformity quality score in `[0, 1]` (higher = cleaner for overlays). */
  uniformityScore: number;
  avgLuminance: number;
  suggestedInk: "light" | "dark";
}

export interface UiInteractionEvent {
  id: string;
  timeSec: number;
  startSec: number;
  endSec: number;
  durationSec: number;
  eventKind: UiEventKind;
  confidence: number;
  changedPixelRatio: number;
  peakCellDelta: number;
  hotspotUvRect: UiUvRect;
  segmentIndex: number;
}

export interface UiStoryboardSegment {
  index: number;
  startSec: number;
  endSec: number;
  durationSec: number;
  midSec: number;
  eventKind: UiEventKind;
  isOsArtifact: boolean;
  isHeroMoment: boolean;
  activityScore: number;
  avgLuminance: number;
  mood: "dark" | "mid" | "light";
  dominantRgb: UiRgbTuple;
  accentRgb: UiRgbTuple;
  hotspotUvRect: UiUvRect | null;
  recommendedFocusUvRect: UiUvRect;
  safeTextRegions: UiSafeTextRegion[];
  events: UiInteractionEvent[];
  reason: string;
}

export interface AnalyzeAppDeepOptions {
  videoPath: string;
  /** Dense sampling step in seconds (default `0.25`, valid `[0.1, 2.0]`). */
  sampleIntervalSec?: number;
  /** Spatial grid column count (default `16`, min `4`). */
  gridCols?: number;
  /** Spatial grid row count (default `28`, min `4`). */
  gridRows?: number;
  /** Optional output PNG path for annotated debug heatmap storyboard. */
  outHeatmapPath?: string;
  /** Tile width in pixels for heatmap storyboard PNG (default `220`). */
  heatmapCellWidth?: number;
  /** Maximum number of segment tiles drawn in heatmap PNG (default `24`). */
  maxHeatmapTiles?: number;
}

export interface UiStoryboardMap {
  media: MediaInfo;
  sampleIntervalSec: number;
  sampledFrameCount: number;
  gridCols: number;
  gridRows: number;
  cleanStartSec: number;
  cleanEndSec: number;
  heroSegmentIndex: number;
  recommendedPalette: AppRecommendedPalette;
  detectedStatusBarArtifacts: DetectedStatusBarArtifact[];
  segments: UiStoryboardSegment[];
  events: UiInteractionEvent[];
  heatmapPath?: string;
}

// Narrow dynamic Canvas2D types matching `src/visual.ts` (strictly typed).
interface AnalyzerCanvasContext2D {
  fillStyle: string;
  strokeStyle: string;
  lineWidth: number;
  font: string;
  textAlign: string;
  textBaseline: string;
  save(): void;
  restore(): void;
  fillRect(x: number, y: number, w: number, h: number): void;
  strokeRect(x: number, y: number, w: number, h: number): void;
  setLineDash(segments: number[]): void;
  measureText(text: string): { width: number };
  fillText(text: string, x: number, y: number): void;
  createImageData(w: number, h: number): { data: Uint8ClampedArray };
  putImageData(imgData: { data: Uint8ClampedArray }, x: number, y: number): void;
}

interface AnalyzerCanvasInstance {
  getContext(type: "2d"): AnalyzerCanvasContext2D;
  toBuffer(mime: "image/png"): Buffer;
}

interface AnalyzerCanvasModule {
  createCanvas(w: number, h: number): AnalyzerCanvasInstance;
}

const DEFAULT_SAMPLE_INTERVAL_SEC = 0.25;
const DEFAULT_GRID_COLS = 16;
const DEFAULT_GRID_ROWS = 28;
const DEFAULT_HEATMAP_CELL_WIDTH = 220;
const DEFAULT_MAX_HEATMAP_TILES = 24;

const PIXEL_DIFF_THRESHOLD = 14;
const ACTIVE_CELL_CHANGED_RATIO = 0.08;
const ACTIVE_CELL_MEAN_DELTA = 5.0;
const TAP_MAX_CELL_RATIO = 0.1;
const TAP_MAX_CELL_DELTA = 7.0;
const TRANSITION_CHANGED_RATIO = 0.22;
const TRANSITION_ACTIVE_CELL_FRACTION = 0.34;
const SCROLL_MIN_CHANGED_RATIO = 0.03;
const SCROLL_MIN_GAIN = 0.38;
const SCROLL_MIN_MAE_DROP = 2.8;
const STATUS_BAR_MAX_V = 0.06;

let cachedCanvasModule: AnalyzerCanvasModule | null = null;

async function loadCanvasModule(): Promise<AnalyzerCanvasModule> {
  if (cachedCanvasModule) return cachedCanvasModule;
  const req = createRequire(import.meta.url);
  try {
    cachedCanvasModule = req("@napi-rs/canvas") as AnalyzerCanvasModule;
    return cachedCanvasModule;
  } catch (reqErr) {
    try {
      const dyn = (await import("@napi-rs/canvas")) as unknown as AnalyzerCanvasModule;
      cachedCanvasModule = dyn;
      return cachedCanvasModule;
    } catch (impErr) {
      const msg = impErr instanceof Error ? impErr.message : String(impErr);
      const reqMsg = reqErr instanceof Error ? reqErr.message : String(reqErr);
      throw new Error(
        `Failed to load optional dependency "@napi-rs/canvas" for heatmap rendering (require: ${reqMsg}; import: ${msg})`,
      );
    }
  }
}

function round3(v: number): number {
  return Number(v.toFixed(3));
}

function round4(v: number): number {
  return Number(v.toFixed(4));
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

/**
 * Clamps and normalizes a `[u, v, w, h]` rectangle strictly inside `[0, 1] x [0, 1]`
 * with positive non-zero extent.
 */
export function clampUvRect(rect: readonly [number, number, number, number]): UiUvRect {
  const u0 = clamp01(rect[0]);
  const v0 = clamp01(rect[1]);
  const u1 = clamp01(Math.max(u0 + 0.001, rect[0] + rect[2]));
  const v1 = clamp01(Math.max(v0 + 0.001, rect[1] + rect[3]));
  const u = Math.min(u0, Math.max(0, u1 - 0.001));
  const v = Math.min(v0, Math.max(0, v1 - 0.001));
  const w = Math.max(0.001, Math.min(1 - u, u1 - u));
  const h = Math.max(0.001, Math.min(1 - v, v1 - v));
  return [round4(u), round4(v), round4(w), round4(h)];
}

function unionUvRects(rects: readonly UiUvRect[]): UiUvRect {
  let minU = 1;
  let minV = 1;
  let maxU = 0;
  let maxV = 0;
  for (const r of rects) {
    if (r[0] < minU) minU = r[0];
    if (r[1] < minV) minV = r[1];
    if (r[0] + r[2] > maxU) maxU = r[0] + r[2];
    if (r[1] + r[3] > maxV) maxV = r[1] + r[3];
  }
  return clampUvRect([minU, minV, Math.max(0.001, maxU - minU), Math.max(0.001, maxV - minV)]);
}

function uvRectsNearOrOverlap(a: UiUvRect, b: UiUvRect, marginUv: number): boolean {
  const ax1 = a[0] + a[2] + marginUv;
  const ay1 = a[1] + a[3] + marginUv;
  const bx1 = b[0] + b[2] + marginUv;
  const by1 = b[1] + b[3] + marginUv;
  return a[0] - marginUv <= bx1 && b[0] - marginUv <= ax1 && a[1] - marginUv <= by1 && b[1] - marginUv <= ay1;
}

function rectIou(a: UiUvRect, b: UiUvRect): number {
  const x0 = Math.max(a[0], b[0]);
  const y0 = Math.max(a[1], b[1]);
  const x1 = Math.min(a[0] + a[2], b[0] + b[2]);
  const y1 = Math.min(a[1] + a[3], b[1] + b[3]);
  const inter = Math.max(0, x1 - x0) * Math.max(0, y1 - y0);
  if (inter <= 0) return 0;
  const areaA = a[2] * a[3];
  const areaB = b[2] * b[3];
  return inter / Math.max(1e-9, areaA + areaB - inter);
}

function luma(r: number, g: number, b: number): number {
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function isRecordingPillRedOrange(r: number, g: number, b: number): boolean {
  if (r < 165) return false;
  if (r - g < 55 || r - b < 55) return false;
  if (g > r * 0.72 || b > r * 0.65) return false;
  const maxC = Math.max(r, g, b);
  const minC = Math.min(r, g, b);
  const sat = maxC > 0 ? (maxC - minC) / maxC : 0;
  return sat >= 0.42;
}

function rgbDistance(a: UiRgbTuple, b: UiRgbTuple): number {
  const dr = a[0] - b[0];
  const dg = a[1] - b[1];
  const db = a[2] - b[2];
  return Math.sqrt(dr * dr + dg * dg + db * db);
}

function computeDecodeDimensions(
  mediaWidth: number,
  mediaHeight: number,
  gridCols: number,
  gridRows: number,
): { width: number; height: number } {
  const aspect = mediaHeight / Math.max(1, mediaWidth);
  const targetW = aspect >= 1 ? gridCols * 10 : gridCols * 14;
  const cellPxW = Math.max(4, Math.round(targetW / gridCols));
  const width = gridCols * cellPxW;
  const idealH = width * aspect;
  const cellPxH = Math.max(4, Math.min(20, Math.round(idealH / gridRows)));
  const height = gridRows * cellPxH;
  return { width, height };
}

interface SampledFrame {
  index: number;
  timeSec: number;
  rgb: Buffer;
}

interface FrameStructuralStats {
  avgLum: number;
  topLum: number;
  botLum: number;
  edgeMean: number;
  topEdgeMean: number;
  botEdgeMean: number;
  frostedRatio: number;
  topFrostedRatio: number;
  botFrostedRatio: number;
  lowSatRatio: number;
  highSatRatio: number;
  tileGridScore: number;
  cellLum: Float32Array;
  cellEdge: Float32Array;
  cellStd: Float32Array;
}

interface ModalTransitionCheck {
  isModal: boolean;
  scrimFraction: number;
  fgFraction: number;
  hotspotUvRect: UiUvRect | null;
  confidence: number;
}

interface ScrollMotionMetrics {
  isScroll: boolean;
  axis: "vertical" | "horizontal" | "none";
  shiftPx: number;
  gain: number;
  zeroMae: number;
  bestMae: number;
}

/**
 * Computes a `cols x rows` (default `16 x 28`) spatial change grid between two RGB24 frames
 * and extracts the primary localized interaction hotspot UV rectangle (`hotspotUvRect`).
 */
export function computeSpatialChangeGrid(
  prevRgb: Uint8Array,
  currRgb: Uint8Array,
  width: number,
  height: number,
  cols = DEFAULT_GRID_COLS,
  rows = DEFAULT_GRID_ROWS,
  excludedStatusRows = 1,
): UiFrameChangeGrid {
  const expected = width * height * 3;
  if (prevRgb.byteLength !== expected || currRgb.byteLength !== expected) {
    throw new Error(
      `computeSpatialChangeGrid buffer mismatch: prev=${prevRgb.byteLength}, curr=${currRgb.byteLength}, expected=${expected}`,
    );
  }
  const totalCells = cols * rows;
  const changedRatio = new Float32Array(totalCells);
  const meanDelta = new Float32Array(totalCells);

  let totalChangedPx = 0;
  let activeCellCount = 0;
  let maxCellChangedRatio = 0;
  let maxCellMeanDelta = 0;
  const activeMask = new Uint8Array(totalCells);

  for (let r = 0; r < rows; r++) {
    const y0 = Math.floor((r * height) / rows);
    const y1 = Math.max(y0 + 1, Math.floor(((r + 1) * height) / rows));
    for (let c = 0; c < cols; c++) {
      const x0 = Math.floor((c * width) / cols);
      const x1 = Math.max(x0 + 1, Math.floor(((c + 1) * width) / cols));
      let cellDeltaSum = 0;
      let cellChangedPx = 0;
      let cellPx = 0;
      for (let y = y0; y < y1; y++) {
        const rowOff = y * width;
        for (let x = x0; x < x1; x++) {
          const o = (rowOff + x) * 3;
          const d =
            (Math.abs(currRgb[o]! - prevRgb[o]!) +
              Math.abs(currRgb[o + 1]! - prevRgb[o + 1]!) +
              Math.abs(currRgb[o + 2]! - prevRgb[o + 2]!)) /
            3;
          cellDeltaSum += d;
          if (d > PIXEL_DIFF_THRESHOLD) {
            cellChangedPx += 1;
            totalChangedPx += 1;
          }
          cellPx += 1;
        }
      }
      const idx = r * cols + c;
      const ratio = cellPx > 0 ? cellChangedPx / cellPx : 0;
      const avgD = cellPx > 0 ? cellDeltaSum / cellPx : 0;
      changedRatio[idx] = ratio;
      meanDelta[idx] = avgD;

      if (r >= excludedStatusRows) {
        if (ratio > maxCellChangedRatio) maxCellChangedRatio = ratio;
        if (avgD > maxCellMeanDelta) maxCellMeanDelta = avgD;
        if (ratio >= ACTIVE_CELL_CHANGED_RATIO && avgD >= ACTIVE_CELL_MEAN_DELTA) {
          activeMask[idx] = 1;
          activeCellCount += 1;
        }
      }
    }
  }

  const hotspotUvRect = extractPrimaryClusterRect(activeMask, meanDelta, changedRatio, cols, rows, 2);

  return {
    cols,
    rows,
    changedRatio,
    meanDelta,
    totalChangedRatio: round4(totalChangedPx / Math.max(1, width * height)),
    activeCellCount,
    maxCellChangedRatio: round4(maxCellChangedRatio),
    maxCellMeanDelta: round3(maxCellMeanDelta),
    hotspotUvRect,
  };
}

function extractPrimaryClusterRect(
  mask: Uint8Array,
  weightA: Float32Array,
  weightB: Float32Array,
  cols: number,
  rows: number,
  linkRadius: number,
): UiUvRect | null {
  const visited = new Uint8Array(cols * rows);
  interface Cluster {
    cells: number[];
    energy: number;
    minC: number;
    maxC: number;
    minR: number;
    maxR: number;
  }
  const clusters: Cluster[] = [];

  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const startIdx = r * cols + c;
      if (mask[startIdx] !== 1 || visited[startIdx] === 1) continue;
      const queue: number[] = [startIdx];
      visited[startIdx] = 1;
      const cells: number[] = [];
      let energy = 0;
      let minC = c;
      let maxC = c;
      let minR = r;
      let maxR = r;

      let head = 0;
      while (head < queue.length) {
        const cur = queue[head++]!;
        const cr = Math.floor(cur / cols);
        const cc = cur % cols;
        cells.push(cur);
        energy += (weightA[cur] ?? 1) * (0.5 + (weightB[cur] ?? 0.5));
        if (cc < minC) minC = cc;
        if (cc > maxC) maxC = cc;
        if (cr < minR) minR = cr;
        if (cr > maxR) maxR = cr;

        const rLo = Math.max(0, cr - linkRadius);
        const rHi = Math.min(rows - 1, cr + linkRadius);
        const cLo = Math.max(0, cc - linkRadius);
        const cHi = Math.min(cols - 1, cc + linkRadius);
        for (let nr = rLo; nr <= rHi; nr++) {
          for (let nc = cLo; nc <= cHi; nc++) {
            const nIdx = nr * cols + nc;
            if (mask[nIdx] === 1 && visited[nIdx] === 0) {
              visited[nIdx] = 1;
              queue.push(nIdx);
            }
          }
        }
      }
      clusters.push({ cells, energy, minC, maxC, minR, maxR });
    }
  }

  if (clusters.length === 0) return null;
  clusters.sort((a, b) => b.energy - a.energy);
  const primary = clusters[0]!;
  let minC = primary.minC;
  let maxC = primary.maxC;
  let minR = primary.minR;
  let maxR = primary.maxR;

  // Merge secondary sibling clusters that carry >= 25% of primary energy and sit within 3 cells
  for (let i = 1; i < clusters.length; i++) {
    const cand = clusters[i]!;
    if (cand.energy < primary.energy * 0.25) continue;
    const gapC = Math.max(0, Math.max(cand.minC - maxC, minC - cand.maxC));
    const gapR = Math.max(0, Math.max(cand.minR - maxR, minR - cand.maxR));
    if (gapC <= 3 && gapR <= 3) {
      if (cand.minC < minC) minC = cand.minC;
      if (cand.maxC > maxC) maxC = cand.maxC;
      if (cand.minR < minR) minR = cand.minR;
      if (cand.maxR > maxR) maxR = cand.maxR;
    }
  }

  return clampUvRect([
    minC / cols,
    minR / rows,
    (maxC - minC + 1) / cols,
    (maxR - minR + 1) / rows,
  ]);
}

function computeFrameStructuralStats(
  rgb: Uint8Array,
  width: number,
  height: number,
  cols: number,
  rows: number,
): FrameStructuralStats {
  const totalCells = cols * rows;
  const cellLum = new Float32Array(totalCells);
  const cellEdge = new Float32Array(totalCells);
  const cellStd = new Float32Array(totalCells);
  const cellSat = new Float32Array(totalCells);

  let lumSum = 0;
  let topLumSum = 0;
  let botLumSum = 0;
  let topCount = 0;
  let botCount = 0;

  let edgeSum = 0;
  let topEdgeSum = 0;
  let botEdgeSum = 0;
  let frostedCount = 0;
  let topFrostedCount = 0;
  let botFrostedCount = 0;
  let lowSatCount = 0;
  let highSatCount = 0;
  let innerPxCount = 0;

  const halfY = Math.floor(height * 0.5);

  // Per-pixel global gradient / frosted / saturation pass
  for (let y = 0; y < height; y++) {
    const isTop = y < halfY;
    const rowOff = y * width;
    for (let x = 0; x < width; x++) {
      const o = (rowOff + x) * 3;
      const r = rgb[o]!;
      const g = rgb[o + 1]!;
      const b = rgb[o + 2]!;
      const lum = luma(r, g, b);
      lumSum += lum;
      if (isTop) {
        topLumSum += lum;
        topCount += 1;
      } else {
        botLumSum += lum;
        botCount += 1;
      }

      if (x < width - 1 && y < height - 1) {
        const oR = o + 3;
        const oD = o + width * 3;
        const lumR = luma(rgb[oR]!, rgb[oR + 1]!, rgb[oR + 2]!);
        const lumD = luma(rgb[oD]!, rgb[oD + 1]!, rgb[oD + 2]!);
        const grad = Math.abs(lum - lumR) + Math.abs(lum - lumD);
        edgeSum += grad;
        if (isTop) topEdgeSum += grad;
        else botEdgeSum += grad;

        const maxC = Math.max(r, g, b);
        const minC = Math.min(r, g, b);
        const sat = maxC > 10 ? (maxC - minC) / maxC : 0;
        if (sat < 0.22) lowSatCount += 1;
        if (sat > 0.35 && maxC > 60) highSatCount += 1;
        if (lum >= 45 && lum <= 228 && sat < 0.18 && grad < 12) {
          frostedCount += 1;
          if (isTop) topFrostedCount += 1;
          else botFrostedCount += 1;
        }
        innerPxCount += 1;
      }
    }
  }

  // Per-cell stats for tile-grid detection & safe text regions
  const nonStatusLums: number[] = [];
  for (let r = 0; r < rows; r++) {
    const y0 = Math.floor((r * height) / rows);
    const y1 = Math.max(y0 + 1, Math.floor(((r + 1) * height) / rows));
    for (let c = 0; c < cols; c++) {
      const x0 = Math.floor((c * width) / cols);
      const x1 = Math.max(x0 + 1, Math.floor(((c + 1) * width) / cols));
      let lSum = 0;
      let lSqSum = 0;
      let eSum = 0;
      let sSum = 0;
      let cnt = 0;
      for (let y = y0; y < y1; y++) {
        const yNext = Math.min(height - 1, y + 1);
        for (let x = x0; x < x1; x++) {
          const xNext = Math.min(width - 1, x + 1);
          const o = (y * width + x) * 3;
          const cr = rgb[o]!;
          const cg = rgb[o + 1]!;
          const cb = rgb[o + 2]!;
          const lum = luma(cr, cg, cb);
          const oR = (y * width + xNext) * 3;
          const oD = (yNext * width + x) * 3;
          const grad =
            Math.abs(lum - luma(rgb[oR]!, rgb[oR + 1]!, rgb[oR + 2]!)) +
            Math.abs(lum - luma(rgb[oD]!, rgb[oD + 1]!, rgb[oD + 2]!));
          const maxC = Math.max(cr, cg, cb);
          const minC = Math.min(cr, cg, cb);
          const sat = maxC > 10 ? (maxC - minC) / maxC : 0;
          lSum += lum;
          lSqSum += lum * lum;
          eSum += grad;
          sSum += sat;
          cnt += 1;
        }
      }
      const idx = r * cols + c;
      const meanL = cnt > 0 ? lSum / cnt : 0;
      const variance = cnt > 0 ? Math.max(0, lSqSum / cnt - meanL * meanL) : 0;
      cellLum[idx] = meanL;
      cellStd[idx] = Math.sqrt(variance);
      cellEdge[idx] = cnt > 0 ? eSum / cnt : 0;
      cellSat[idx] = cnt > 0 ? sSum / cnt : 0;
      if (r >= 2 && r < rows - 1) {
        nonStatusLums.push(meanL);
      }
    }
  }

  // System tile-grid score: counts multiple compact low-saturation translucent tiles contrasting with backdrop
  nonStatusLums.sort((a, b) => a - b);
  const backdropLum = nonStatusLums[Math.floor(nonStatusLums.length * 0.5)] ?? 128;
  const tileMask = new Uint8Array(totalCells);
  for (let r = 2; r < rows - 1; r++) {
    for (let c = 1; c < cols - 1; c++) {
      const idx = r * cols + c;
      const diff = Math.abs(cellLum[idx]! - backdropLum);
      if (diff >= 16 && diff <= 110 && cellSat[idx]! < 0.28) {
        tileMask[idx] = 1;
      }
    }
  }
  const tileVisited = new Uint8Array(totalCells);
  let tileCount = 0;
  let leftTiles = 0;
  let rightTiles = 0;
  for (let r = 2; r < rows - 1; r++) {
    for (let c = 1; c < cols - 1; c++) {
      const sIdx = r * cols + c;
      if (tileMask[sIdx] !== 1 || tileVisited[sIdx] === 1) continue;
      const q: number[] = [sIdx];
      tileVisited[sIdx] = 1;
      let minC = c;
      let maxC = c;
      let minR = r;
      let maxR = r;
      let size = 0;
      let head = 0;
      while (head < q.length) {
        const cur = q[head++]!;
        const cr = Math.floor(cur / cols);
        const cc = cur % cols;
        size += 1;
        if (cc < minC) minC = cc;
        if (cc > maxC) maxC = cc;
        if (cr < minR) minR = cr;
        if (cr > maxR) maxR = cr;
        for (let dr = -1; dr <= 1; dr++) {
          for (let dc = -1; dc <= 1; dc++) {
            if (dr === 0 && dc === 0) continue;
            const nr = cr + dr;
            const nc = cc + dc;
            if (nr < 2 || nr >= rows - 1 || nc < 1 || nc >= cols - 1) continue;
            const nIdx = nr * cols + nc;
            if (tileMask[nIdx] === 1 && tileVisited[nIdx] === 0) {
              tileVisited[nIdx] = 1;
              q.push(nIdx);
            }
          }
        }
      }
      const tw = maxC - minC + 1;
      const th = maxR - minR + 1;
      if (size >= 2 && tw <= Math.ceil(cols * 0.55) && th <= Math.ceil(rows * 0.35)) {
        tileCount += 1;
        const centerC = (minC + maxC) * 0.5;
        if (centerC < cols * 0.5) leftTiles += 1;
        else rightTiles += 1;
      }
    }
  }
  const balancedBonus = leftTiles >= 2 && rightTiles >= 2 ? 0.35 : 0;
  const tileGridScore = round3(clamp01((tileCount / 8) * 0.65 + balancedBonus));

  const totalPx = Math.max(1, width * height);
  const topInner = Math.max(1, (halfY) * (width - 1));
  const botInner = Math.max(1, (height - 1 - halfY) * (width - 1));

  return {
    avgLum: round3(lumSum / totalPx),
    topLum: round3(topLumSum / Math.max(1, topCount)),
    botLum: round3(botLumSum / Math.max(1, botCount)),
    edgeMean: round3(edgeSum / Math.max(1, innerPxCount)),
    topEdgeMean: round3(topEdgeSum / topInner),
    botEdgeMean: round3(botEdgeSum / botInner),
    frostedRatio: round4(frostedCount / Math.max(1, innerPxCount)),
    topFrostedRatio: round4(topFrostedCount / topInner),
    botFrostedRatio: round4(botFrostedCount / botInner),
    lowSatRatio: round4(lowSatCount / Math.max(1, innerPxCount)),
    highSatRatio: round4(highSatCount / Math.max(1, innerPxCount)),
    tileGridScore,
    cellLum,
    cellEdge,
    cellStd,
  };
}

/**
 * Detects persistent top-left / top-right / top-center red or orange screen-recording status pills
 * in the top status strip (`v < 0.06`) across sampled RGB24 frames.
 */
export function detectStatusBarRecordingPills(
  frames: readonly Uint8Array[],
  width: number,
  height: number,
): DetectedStatusBarArtifact[] {
  if (frames.length === 0 || width <= 0 || height <= 0) return [];
  const stripH = Math.max(4, Math.ceil(height * STATUS_BAR_MAX_V));
  const stripLen = width * stripH;
  const hitCounts = new Uint32Array(stripLen);
  const rSum = new Float64Array(stripLen);
  const gSum = new Float64Array(stripLen);
  const bSum = new Float64Array(stripLen);

  for (const frame of frames) {
    for (let y = 0; y < stripH; y++) {
      const rowOff = y * width;
      for (let x = 0; x < width; x++) {
        const idx = rowOff + x;
        const o = idx * 3;
        const r = frame[o]!;
        const g = frame[o + 1]!;
        const b = frame[o + 2]!;
        if (isRecordingPillRedOrange(r, g, b)) {
          hitCounts[idx] = hitCounts[idx]! + 1;
          rSum[idx] = rSum[idx]! + r;
          gSum[idx] = gSum[idx]! + g;
          bSum[idx] = bSum[idx]! + b;
        }
      }
    }
  }

  const minPersist = frames.length <= 3 ? 0.5 : 0.3;
  const rawMask = new Uint8Array(stripLen);
  for (let i = 0; i < stripLen; i++) {
    if (hitCounts[i]! / frames.length >= minPersist) {
      rawMask[i] = 1;
    }
  }

  // Horizontal morphological closing bridges white clock digits / icons inside the pill
  const bridgeRadius = Math.max(2, Math.round(width * 0.035));
  const closedMask = new Uint8Array(stripLen);
  for (let y = 0; y < stripH; y++) {
    const rowOff = y * width;
    for (let x = 0; x < width; x++) {
      if (rawMask[rowOff + x] === 1) {
        closedMask[rowOff + x] = 1;
        continue;
      }
      let hasLeft = false;
      let hasRight = false;
      for (let dx = 1; dx <= bridgeRadius; dx++) {
        if (x - dx >= 0 && rawMask[rowOff + x - dx] === 1) hasLeft = true;
        if (x + dx < width && rawMask[rowOff + x + dx] === 1) hasRight = true;
      }
      if (hasLeft && hasRight) closedMask[rowOff + x] = 1;
    }
  }

  const visited = new Uint8Array(stripLen);
  const artifacts: DetectedStatusBarArtifact[] = [];

  for (let y = 0; y < stripH; y++) {
    for (let x = 0; x < width; x++) {
      const sIdx = y * width + x;
      if (closedMask[sIdx] !== 1 || visited[sIdx] === 1) continue;
      const queue: number[] = [sIdx];
      visited[sIdx] = 1;
      let minX = x;
      let maxX = x;
      let minY = y;
      let maxY = y;
      let rawHits = 0;
      let totalR = 0;
      let totalG = 0;
      let totalB = 0;
      let totalWeight = 0;
      let head = 0;

      while (head < queue.length) {
        const cur = queue[head++]!;
        const cy = Math.floor(cur / width);
        const cx = cur % width;
        if (cx < minX) minX = cx;
        if (cx > maxX) maxX = cx;
        if (cy < minY) minY = cy;
        if (cy > maxY) maxY = cy;
        if (rawMask[cur] === 1) {
          rawHits += 1;
          totalR += rSum[cur]!;
          totalG += gSum[cur]!;
          totalB += bSum[cur]!;
          totalWeight += hitCounts[cur]!;
        }
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            if (dx === 0 && dy === 0) continue;
            const nx = cx + dx;
            const ny = cy + dy;
            if (nx < 0 || nx >= width || ny < 0 || ny >= stripH) continue;
            const nIdx = ny * width + nx;
            if (closedMask[nIdx] === 1 && visited[nIdx] === 0) {
              visited[nIdx] = 1;
              queue.push(nIdx);
            }
          }
        }
      }

      const wPx = maxX - minX + 1;
      const hPx = maxY - minY + 1;
      const u = minX / width;
      const v = minY / height;
      const w = wPx / width;
      const h = hPx / height;
      const aspect = wPx / Math.max(1, hPx);
      const density = rawHits / Math.max(1, wPx * hPx);

      // Reject tiny noise and full-width brand headers; accept compact status-bar pills
      if (rawHits < Math.max(6, Math.round(width * 0.04))) continue;
      if (w < 0.03 || w > 0.38) continue;
      if (h < 0.008 || h > STATUS_BAR_MAX_V) continue;
      if (v >= 0.055) continue;
      if (aspect < 0.75 || aspect > 8.5) continue;
      if (density < 0.25) continue;

      const centerU = u + w * 0.5;
      const position: StatusBarArtifactPosition =
        centerU < 0.42 ? "top_left" : centerU > 0.58 ? "top_right" : "top_center";

      // Measure frame-level persistence inside this bounding box
      let activeFrameCount = 0;
      const minBoxHits = Math.max(4, Math.floor(rawHits * 0.35));
      for (const frame of frames) {
        let boxHits = 0;
        for (let by = minY; by <= maxY; by++) {
          const rowOff = by * width;
          for (let bx = minX; bx <= maxX; bx++) {
            const o = (rowOff + bx) * 3;
            if (isRecordingPillRedOrange(frame[o]!, frame[o + 1]!, frame[o + 2]!)) {
              boxHits += 1;
            }
          }
        }
        if (boxHits >= minBoxHits) activeFrameCount += 1;
      }

      const persistenceRatio = round4(activeFrameCount / frames.length);
      if (persistenceRatio < minPersist) continue;

      const confidence = round3(clamp01(persistenceRatio * 0.72 + clamp01(density / 0.55) * 0.28));
      const dominantRgb: UiRgbTuple =
        totalWeight > 0
          ? [
              Math.round(totalR / totalWeight),
              Math.round(totalG / totalWeight),
              Math.round(totalB / totalWeight),
            ]
          : [235, 64, 52];

      artifacts.push({
        kind: "recording_pill",
        position,
        uvRect: clampUvRect([u, v, w, h]),
        confidence,
        persistenceRatio,
        dominantRgb,
      });
    }
  }

  artifacts.sort((a, b) => b.confidence - a.confidence);
  return artifacts;
}

function measurePillPresencePerFrame(
  frames: readonly SampledFrame[],
  width: number,
  height: number,
  artifacts: readonly DetectedStatusBarArtifact[],
): boolean[] | null {
  const primary = artifacts[0];
  if (!primary || primary.confidence < 0.45) return null;
  const [u, v, w, h] = primary.uvRect;
  const x0 = Math.max(0, Math.floor(u * width));
  const y0 = Math.max(0, Math.floor(v * height));
  const x1 = Math.min(width, Math.max(x0 + 1, Math.ceil((u + w) * width)));
  const y1 = Math.min(height, Math.max(y0 + 1, Math.ceil((v + h) * height)));
  const area = Math.max(1, (x1 - x0) * (y1 - y0));
  const threshold = Math.max(4, Math.floor(area * 0.14));

  return frames.map((frame) => {
    let hits = 0;
    for (let y = y0; y < y1; y++) {
      const rowOff = y * width;
      for (let x = x0; x < x1; x++) {
        const o = (rowOff + x) * 3;
        if (isRecordingPillRedOrange(frame.rgb[o]!, frame.rgb[o + 1]!, frame.rgb[o + 2]!)) {
          hits += 1;
        }
      }
    }
    return hits >= threshold;
  });
}

function detectModalTransition(
  baseRgb: Uint8Array,
  targetRgb: Uint8Array,
  width: number,
  height: number,
  cols: number,
  rows: number,
): ModalTransitionCheck {
  const totalCells = cols * rows;
  const nonStatusCells = Math.max(1, (rows - 1) * cols);

  const cellMeanA = new Float32Array(totalCells);
  const cellMeanB = new Float32Array(totalCells);
  const cellStdA = new Float32Array(totalCells);
  const cellMeanDiff = new Float32Array(totalCells);
  const cellCorr = new Float32Array(totalCells);
  const dimRatios: number[] = [];

  for (let r = 1; r < rows; r++) {
    const y0 = Math.floor((r * height) / rows);
    const y1 = Math.max(y0 + 1, Math.floor(((r + 1) * height) / rows));
    for (let c = 0; c < cols; c++) {
      const x0 = Math.floor((c * width) / cols);
      const x1 = Math.max(x0 + 1, Math.floor(((c + 1) * width) / cols));
      let sumA = 0;
      let sumB = 0;
      let sumDiff = 0;
      let cnt = 0;
      for (let y = y0; y < y1; y++) {
        const rowOff = y * width;
        for (let x = x0; x < x1; x++) {
          const o = (rowOff + x) * 3;
          const la = luma(baseRgb[o]!, baseRgb[o + 1]!, baseRgb[o + 2]!);
          const lb = luma(targetRgb[o]!, targetRgb[o + 1]!, targetRgb[o + 2]!);
          sumA += la;
          sumB += lb;
          sumDiff +=
            (Math.abs(targetRgb[o]! - baseRgb[o]!) +
              Math.abs(targetRgb[o + 1]! - baseRgb[o + 1]!) +
              Math.abs(targetRgb[o + 2]! - baseRgb[o + 2]!)) /
            3;
          cnt += 1;
        }
      }
      const meanA = cnt > 0 ? sumA / cnt : 0;
      const meanB = cnt > 0 ? sumB / cnt : 0;
      const meanDiff = cnt > 0 ? sumDiff / cnt : 0;

      let varA = 0;
      let varB = 0;
      let cov = 0;
      for (let y = y0; y < y1; y++) {
        const rowOff = y * width;
        for (let x = x0; x < x1; x++) {
          const o = (rowOff + x) * 3;
          const da = luma(baseRgb[o]!, baseRgb[o + 1]!, baseRgb[o + 2]!) - meanA;
          const db = luma(targetRgb[o]!, targetRgb[o + 1]!, targetRgb[o + 2]!) - meanB;
          varA += da * da;
          varB += db * db;
          cov += da * db;
        }
      }
      const stdA = cnt > 0 ? Math.sqrt(varA / cnt) : 0;
      const corr =
        varA > 0.25 && varB > 0.25
          ? cov / Math.sqrt(varA * varB)
          : varA <= 0.25 && varB <= 0.25
            ? 1
            : 0;

      const idx = r * cols + c;
      cellMeanA[idx] = meanA;
      cellMeanB[idx] = meanB;
      cellStdA[idx] = stdA;
      cellMeanDiff[idx] = meanDiff;
      cellCorr[idx] = corr;

      if (meanDiff >= 8 && meanA >= 15) {
        const ratio = meanB / meanA;
        if (ratio >= 0.12 && ratio <= 0.85 && corr >= 0.5) {
          dimRatios.push(ratio);
        }
      }
    }
  }

  if (dimRatios.length < nonStatusCells * 0.16) {
    return { isModal: false, scrimFraction: 0, fgFraction: 0, hotspotUvRect: null, confidence: 0 };
  }

  dimRatios.sort((a, b) => a - b);
  const kMed = dimRatios[Math.floor(dimRatios.length * 0.5)]!;

  let scrimCount = 0;
  let texturedBaseCount = 0;
  let texturedScrimCount = 0;
  const fgMask = new Uint8Array(totalCells);
  const fgChangedMask = new Uint8Array(totalCells);

  for (let r = 1; r < rows; r++) {
    const y0 = Math.floor((r * height) / rows);
    const y1 = Math.max(y0 + 1, Math.floor(((r + 1) * height) / rows));
    for (let c = 0; c < cols; c++) {
      const idx = r * cols + c;
      const meanDiff = cellMeanDiff[idx]!;
      const meanA = cellMeanA[idx]!;
      const meanB = cellMeanB[idx]!;
      const stdA = cellStdA[idx]!;
      const corr = cellCorr[idx]!;
      const ratio = meanA >= 15 ? meanB / meanA : 1;

      if (stdA >= 8) texturedBaseCount += 1;

      // Measure direct 3-channel RGB scrim reconstruction residual: mean(|C_target - kMed * C_base|).
      // Checking all 3 RGB channels rejects saturated color-splash transitions (e.g. white -> bright teal)
      // whose luminance ratio happens to fall in [0.12, 0.85] despite huge chromaticity shifts.
      const x0 = Math.floor((c * width) / cols);
      const x1 = Math.max(x0 + 1, Math.floor(((c + 1) * width) / cols));
      let residSum = 0;
      let pxCnt = 0;
      for (let y = y0; y < y1; y++) {
        const rowOff = y * width;
        for (let x = x0; x < x1; x++) {
          const o = (rowOff + x) * 3;
          const dr = Math.abs(targetRgb[o]! - kMed * baseRgb[o]!);
          const dg = Math.abs(targetRgb[o + 1]! - kMed * baseRgb[o + 1]!);
          const db = Math.abs(targetRgb[o + 2]! - kMed * baseRgb[o + 2]!);
          residSum += (dr + dg + db) / 3;
          pxCnt += 1;
        }
      }
      const scrimResid = pxCnt > 0 ? residSum / pxCnt : 255;

      const isScrim =
        meanDiff >= 8 &&
        meanA >= 15 &&
        ratio >= 0.1 &&
        ratio <= 0.88 &&
        (scrimResid <= 14 || (corr >= 0.55 && Math.abs(ratio - kMed) <= 0.24 && scrimResid <= 22));

      if (isScrim) {
        scrimCount += 1;
        if (stdA >= 8 && corr >= 0.55 && scrimResid <= 15) {
          texturedScrimCount += 1;
        }
      } else {
        // Foreground modal card includes both newly-changed pixels AND un-scrimmed bright card
        // background pixels (e.g., white bottom sheet over a previously white screen)
        const isUnscrimmedBright = meanA >= 40 && meanB - kMed * meanA >= 30;
        if (meanDiff >= 10 || isUnscrimmedBright) {
          fgMask[idx] = 1;
          if (meanDiff >= 10) fgChangedMask[idx] = 1;
        }
      }
    }
  }

  // True translucent scrim must preserve underlying UI texture (rejects opaque/blurred OS backdrops
  // that wipe out underlying text & borders while coincidentally averaging a darker gray).
  if (texturedBaseCount >= 12 && texturedScrimCount < 3) {
    return { isModal: false, scrimFraction: 0, fgFraction: 0, hotspotUvRect: null, confidence: 0 };
  }

  // Largest 8-connected foreground component isolates the modal sheet/card cleanly
  const visited = new Uint8Array(totalCells);
  let bestCells: number[] = [];
  let bestChangedCount = 0;
  let bestMinC = cols;
  let bestMaxC = -1;
  let bestMinR = rows;
  let bestMaxR = -1;

  for (let r = 1; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const sIdx = r * cols + c;
      if (fgMask[sIdx] !== 1 || visited[sIdx] === 1) continue;
      const q: number[] = [sIdx];
      visited[sIdx] = 1;
      const comp: number[] = [];
      let changedCount = 0;
      let minC = c;
      let maxC = c;
      let minR = r;
      let maxR = r;
      let head = 0;
      while (head < q.length) {
        const cur = q[head++]!;
        const cr = Math.floor(cur / cols);
        const cc = cur % cols;
        comp.push(cur);
        if (fgChangedMask[cur] === 1) changedCount += 1;
        if (cc < minC) minC = cc;
        if (cc > maxC) maxC = cc;
        if (cr < minR) minR = cr;
        if (cr > maxR) maxR = cr;
        for (let dr = -1; dr <= 1; dr++) {
          for (let dc = -1; dc <= 1; dc++) {
            if (dr === 0 && dc === 0) continue;
            const nr = cr + dr;
            const nc = cc + dc;
            if (nr < 1 || nr >= rows || nc < 0 || nc >= cols) continue;
            const nIdx = nr * cols + nc;
            if (fgMask[nIdx] === 1 && visited[nIdx] === 0) {
              visited[nIdx] = 1;
              q.push(nIdx);
            }
          }
        }
      }
      if (comp.length > bestCells.length) {
        bestCells = comp;
        bestChangedCount = changedCount;
        bestMinC = minC;
        bestMaxC = maxC;
        bestMinR = minR;
        bestMaxR = maxR;
      }
    }
  }

  const scrimFraction = scrimCount / nonStatusCells;
  const fgFraction = bestCells.length / nonStatusCells;
  const fgChangedRatio = bestCells.length > 0 ? bestChangedCount / bestCells.length : 0;

  if (scrimFraction < 0.18 || fgFraction < 0.12 || fgFraction > 0.78 || fgChangedRatio < 0.12) {
    return {
      isModal: false,
      scrimFraction: round4(scrimFraction),
      fgFraction: round4(fgFraction),
      hotspotUvRect: null,
      confidence: 0,
    };
  }

  const hotspotUvRect = clampUvRect([
    bestMinC / cols,
    bestMinR / rows,
    (bestMaxC - bestMinC + 1) / cols,
    (bestMaxR - bestMinR + 1) / rows,
  ]);
  const confidence = round3(clamp01(0.45 + scrimFraction * 0.7 + Math.min(0.4, fgFraction) * 0.6));

  return {
    isModal: true,
    scrimFraction: round4(scrimFraction),
    fgFraction: round4(fgFraction),
    hotspotUvRect,
    confidence,
  };
}

function computeFrameMae(a: Uint8Array, b: Uint8Array, width: number, height: number): number {
  let sum = 0;
  let cnt = 0;
  const y0 = Math.floor(height * 0.08);
  const y1 = Math.floor(height * 0.94);
  for (let y = y0; y < y1; y += 2) {
    const rowOff = y * width;
    for (let x = 0; x < width; x += 2) {
      const o = (rowOff + x) * 3;
      sum +=
        Math.abs(a[o]! - b[o]!) +
        Math.abs(a[o + 1]! - b[o + 1]!) +
        Math.abs(a[o + 2]! - b[o + 2]!);
      cnt += 3;
    }
  }
  return cnt > 0 ? sum / cnt : 0;
}

function measureScrollMotion(
  prevRgb: Uint8Array,
  currRgb: Uint8Array,
  width: number,
  height: number,
  totalChangedRatio: number,
): ScrollMotionMetrics {
  if (totalChangedRatio < SCROLL_MIN_CHANGED_RATIO) {
    return { isScroll: false, axis: "none", shiftPx: 0, gain: 0, zeroMae: 0, bestMae: 0 };
  }

  const y0 = Math.floor(height * 0.14);
  const y1 = Math.floor(height * 0.84);
  const x0 = Math.floor(width * 0.08);
  const x1 = Math.floor(width * 0.92);

  const maeAtShift = (dx: number, dy: number): number => {
    const ys = Math.max(y0, y0 - dy);
    const ye = Math.min(y1, y1 - dy);
    const xs = Math.max(x0, x0 - dx);
    const xe = Math.min(x1, x1 - dx);
    if (ye <= ys || xe <= xs) return 255;
    let sum = 0;
    let cnt = 0;
    for (let y = ys; y < ye; y += 2) {
      const row0 = y * width;
      const row1 = (y + dy) * width;
      for (let x = xs; x < xe; x += 2) {
        const o0 = (row0 + x) * 3;
        const o1 = (row1 + x + dx) * 3;
        sum +=
          Math.abs(prevRgb[o0]! - currRgb[o1]!) +
          Math.abs(prevRgb[o0 + 1]! - currRgb[o1 + 1]!) +
          Math.abs(prevRgb[o0 + 2]! - currRgb[o1 + 2]!);
        cnt += 3;
      }
    }
    return cnt > 0 ? sum / cnt : 255;
  };

  const zeroMae = maeAtShift(0, 0);
  if (zeroMae < 3.0) {
    return { isScroll: false, axis: "none", shiftPx: 0, gain: 0, zeroMae, bestMae: zeroMae };
  }

  const maxDy = Math.max(12, Math.round(height * 0.18));
  let bestMae = zeroMae;
  let bestShift = 0;
  let bestAxis: "vertical" | "horizontal" | "none" = "none";

  for (let dy = -maxDy; dy <= maxDy; dy += 2) {
    if (Math.abs(dy) < 4) continue;
    const m = maeAtShift(0, dy);
    if (m < bestMae) {
      bestMae = m;
      bestShift = dy;
      bestAxis = "vertical";
    }
  }

  const maxDx = Math.max(10, Math.round(width * 0.2));
  for (let dx = -maxDx; dx <= maxDx; dx += 2) {
    if (Math.abs(dx) < 4) continue;
    const m = maeAtShift(dx, 0);
    if (m < bestMae) {
      bestMae = m;
      bestShift = dx;
      bestAxis = "horizontal";
    }
  }

  const gain = zeroMae > 0 ? (zeroMae - bestMae) / zeroMae : 0;
  const isScroll = gain >= SCROLL_MIN_GAIN && zeroMae - bestMae >= SCROLL_MIN_MAE_DROP;
  return {
    isScroll,
    axis: isScroll ? bestAxis : "none",
    shiftPx: isScroll ? bestShift : 0,
    gain: round3(gain),
    zeroMae: round3(zeroMae),
    bestMae: round3(bestMae),
  };
}

function scoreOsChromeOverlay(
  onsetStats: FrameStructuralStats,
  settledStats: FrameStructuralStats,
  cleanRefStats: FrameStructuralStats,
  pillOccluded: boolean,
  isModalSplit: boolean,
): { score: number; reason: string } {
  if (isModalSplit) {
    return { score: 0, reason: "scrim modal split excluded from os_chrome" };
  }

  // Structural precondition: an OS Control Center / Notification Shade overlay MUST exhibit
  // frosted/translucent haze, system tile grid structure, or a mid/dark matte desaturated veil —
  // never a pure white launch page or vivid saturated brand splash screen.
  const hasMatteVeil =
    settledStats.lowSatRatio >= 0.84 &&
    settledStats.avgLum >= 18 &&
    settledStats.avgLum <= 220 &&
    Math.abs(settledStats.topLum - settledStats.botLum) < 55;
  const hasOverlayStructure =
    settledStats.frostedRatio >= 0.22 || settledStats.tileGridScore >= 0.28 || hasMatteVeil;
  if (!hasOverlayStructure || settledStats.highSatRatio > 0.3) {
    return { score: 0, reason: "clean solid/brand screen without OS overlay structure" };
  }

  let score = 0;
  const cues: string[] = [];

  // Cue 1: Sudden blur collapse at pull-down onset (frosted glass transition)
  const edgeDropRatio = cleanRefStats.edgeMean > 2 ? onsetStats.edgeMean / cleanRefStats.edgeMean : 1;
  if (edgeDropRatio < 0.5 && onsetStats.frostedRatio >= 0.25) {
    score += 0.42;
    cues.push(`blur-drop(${edgeDropRatio.toFixed(2)})`);
  } else if (edgeDropRatio < 0.45 && onsetStats.lowSatRatio >= 0.8 && onsetStats.avgLum <= 224) {
    score += 0.3;
    cues.push(`matte-drop(${edgeDropRatio.toFixed(2)})`);
  }

  // Cue 2: Sustained full-height frosted / translucent veil across both halves
  const bothHalvesFrosted =
    settledStats.topFrostedRatio >= 0.2 && settledStats.botFrostedRatio >= 0.2;
  const lumUniform = Math.abs(settledStats.topLum - settledStats.botLum) < 55;
  if (settledStats.frostedRatio >= 0.3 && bothHalvesFrosted && lumUniform) {
    score += 0.36;
    cues.push(`frosted(${settledStats.frostedRatio.toFixed(2)})`);
  } else if (hasMatteVeil && Math.abs(settledStats.avgLum - cleanRefStats.avgLum) >= 18) {
    score += 0.28;
    cues.push(`matte-veil(sat=${settledStats.lowSatRatio.toFixed(2)})`);
  }

  // Cue 3: Multi-column rounded system tile grid over uniform desaturated backdrop
  if (settledStats.tileGridScore >= 0.35 && settledStats.lowSatRatio >= 0.78) {
    score += 0.25;
    cues.push(`tiles(${settledStats.tileGridScore.toFixed(2)})`);
  } else if (settledStats.tileGridScore >= 0.22 && settledStats.frostedRatio >= 0.25) {
    score += 0.16;
    cues.push(`soft-tiles(${settledStats.tileGridScore.toFixed(2)})`);
  }

  // Cue 4: Persistent status-bar recording pill suddenly occluded by pull-down
  if (pillOccluded) {
    score += 0.35;
    cues.push("pill-occluded");
  }

  return { score: round3(clamp01(score)), reason: cues.join(", ") || "no-os-cues" };
}

function detectBoundaryOsChromeRanges(
  frames: readonly SampledFrame[],
  grids: readonly (UiFrameChangeGrid | null)[],
  stats: readonly FrameStructuralStats[],
  pillPresent: readonly boolean[] | null,
  width: number,
  height: number,
  cols: number,
  rows: number,
  sampleIntervalSec: number,
  durationSec: number,
): { leadingArtifactEndIdx: number; trailingArtifactStartIdx: number; trailingReason: string; leadingReason: string } {
  const n = frames.length;
  if (n < 4) {
    return {
      leadingArtifactEndIdx: 0,
      trailingArtifactStartIdx: n,
      trailingReason: "",
      leadingReason: "",
    };
  }

  // 1. Trailing pull-down scan (e.g., user opens Control Center / Notification Shade to stop recording)
  const trailingMaxSec = Math.min(5.0, Math.max(1.2, durationSec * 0.38));
  const trailingMinIdx = Math.max(1, n - Math.ceil(trailingMaxSec / sampleIntervalSec) - 1);
  let trailingArtifactStartIdx = n;
  let trailingReason = "";

  for (let onset = trailingMinIdx; onset < n; onset++) {
    const grid = grids[onset];
    if (!grid || grid.totalChangedRatio < 0.32) continue;
    const prevIdx = onset - 1;
    const settledIdx = Math.min(n - 1, onset + 2);
    const settledStats = stats[settledIdx]!;
    const onsetStats = stats[onset]!;
    const cleanRefStats = stats[prevIdx]!;

    // Verify it stays in the overlay state through the final frame (never returns to app UI)
    const lastMaeToPrev = computeFrameMae(frames[prevIdx]!.rgb, frames[n - 1]!.rgb, width, height);
    if (lastMaeToPrev < 16) continue;

    const modalCheck = detectModalTransition(
      frames[prevIdx]!.rgb,
      frames[settledIdx]!.rgb,
      width,
      height,
      cols,
      rows,
    );
    const pillOccluded =
      pillPresent !== null &&
      pillPresent[prevIdx] === true &&
      pillPresent[onset] === false &&
      pillPresent[n - 1] === false;

    const evalRes = scoreOsChromeOverlay(
      onsetStats,
      settledStats,
      cleanRefStats,
      pillOccluded,
      modalCheck.isModal && !pillOccluded,
    );
    if (evalRes.score >= 0.55) {
      trailingArtifactStartIdx = onset;
      trailingReason = `Trailing OS overlay (${evalRes.reason}, score=${evalRes.score.toFixed(2)})`;
      break;
    }
  }

  // 2. Leading pull-down scan (e.g., user dismisses Control Center at the very start of recording)
  const leadingMaxSec = Math.min(4.0, Math.max(1.0, durationSec * 0.32));
  const leadingMaxIdx = Math.min(
    trailingArtifactStartIdx - 1,
    Math.ceil(leadingMaxSec / sampleIntervalSec),
  );
  let leadingArtifactEndIdx = 0;
  let leadingReason = "";

  for (let clearIdx = 1; clearIdx <= leadingMaxIdx; clearIdx++) {
    const grid = grids[clearIdx];
    if (!grid || grid.totalChangedRatio < 0.32) continue;
    const settledOverlayIdx = 0;
    const transitionOverlayIdx = Math.max(0, clearIdx - 1);
    const cleanIdx = Math.min(trailingArtifactStartIdx - 1, clearIdx + 1);
    let allLeadingMissingPill = pillPresent !== null && pillPresent[cleanIdx] === true;
    if (allLeadingMissingPill && pillPresent !== null) {
      for (let k = 0; k < clearIdx; k++) {
        if (pillPresent[k] === true) {
          allLeadingMissingPill = false;
          break;
        }
      }
    }

    const evalRes = scoreOsChromeOverlay(
      stats[transitionOverlayIdx]!,
      stats[settledOverlayIdx]!,
      stats[cleanIdx]!,
      allLeadingMissingPill,
      false,
    );
    if (evalRes.score >= 0.58) {
      leadingArtifactEndIdx = clearIdx;
      leadingReason = `Leading OS overlay (${evalRes.reason}, score=${evalRes.score.toFixed(2)})`;
      break;
    }
  }

  return {
    leadingArtifactEndIdx,
    trailingArtifactStartIdx,
    trailingReason,
    leadingReason,
  };
}

/**
 * Finds up to 3 non-overlapping low-detail / uniform rectangular regions safe for text or callout
 * placement on a screen frame, ranked by `uniformityScore` descending.
 */
export function computeSafeTextRegions(
  rgb: Uint8Array,
  width: number,
  height: number,
  cols = DEFAULT_GRID_COLS,
  rows = DEFAULT_GRID_ROWS,
): UiSafeTextRegion[] {
  const st = computeFrameStructuralStats(rgb, width, height, cols, rows);
  return computeSafeTextRegionsFromStats(st, cols, rows);
}

function computeSafeTextRegionsFromStats(
  st: FrameStructuralStats,
  cols: number,
  rows: number,
): UiSafeTextRegion[] {
  // Build 2D summed-area tables over cellEdge, cellStd, cellLum
  const stride = cols + 1;
  const satEdge = new Float64Array((rows + 1) * stride);
  const satStd = new Float64Array((rows + 1) * stride);
  const satLum = new Float64Array((rows + 1) * stride);

  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const idx = r * cols + c;
      const dst = (r + 1) * stride + (c + 1);
      const up = r * stride + (c + 1);
      const left = (r + 1) * stride + c;
      const diag = r * stride + c;
      satEdge[dst] = st.cellEdge[idx]! + satEdge[up]! + satEdge[left]! - satEdge[diag]!;
      satStd[dst] = st.cellStd[idx]! + satStd[up]! + satStd[left]! - satStd[diag]!;
      satLum[dst] = st.cellLum[idx]! + satLum[up]! + satLum[left]! - satLum[diag]!;
    }
  }

  const rectSum = (sat: Float64Array, c0: number, r0: number, c1: number, r1: number): number =>
    sat[r1 * stride + c1]! -
    sat[r0 * stride + c1]! -
    sat[r1 * stride + c0]! +
    sat[r0 * stride + c0]!;

  interface Candidate {
    uvRect: UiUvRect;
    uniformityScore: number;
    rankScore: number;
    avgLuminance: number;
  }

  const candidates: Candidate[] = [];
  const rMin = Math.min(rows - 2, 1);
  const rMax = Math.max(rMin + 1, rows - 1);
  const widthChoices = [
    Math.max(4, Math.round(cols * 0.5)),
    Math.max(5, Math.round(cols * 0.75)),
    cols,
  ];
  const heightChoices = [
    Math.max(2, Math.round(rows * 0.1)),
    Math.max(3, Math.round(rows * 0.16)),
    Math.max(4, Math.round(rows * 0.24)),
  ];

  for (const rw of widthChoices) {
    if (rw > cols) continue;
    for (const rh of heightChoices) {
      if (rh > rMax - rMin) continue;
      for (let r0 = rMin; r0 + rh <= rMax; r0 += 2) {
        for (let c0 = 0; c0 + rw <= cols; c0 += 2) {
          const areaCells = rw * rh;
          const mEdge = rectSum(satEdge, c0, r0, c0 + rw, r0 + rh) / areaCells;
          const mStd = rectSum(satStd, c0, r0, c0 + rw, r0 + rh) / areaCells;
          const mLum = rectSum(satLum, c0, r0, c0 + rw, r0 + rh) / areaCells / 255;

          const uniformity = clamp01(1 - (mEdge / 18) * 0.65 - (mStd / 38) * 0.35);
          const areaBonus = Math.min(0.14, (areaCells / (cols * rows)) * 0.45);
          candidates.push({
            uvRect: clampUvRect([c0 / cols, r0 / rows, rw / cols, rh / rows]),
            uniformityScore: round3(uniformity),
            rankScore: uniformity + areaBonus,
            avgLuminance: round3(clamp01(mLum)),
          });
        }
      }
    }
  }

  candidates.sort((a, b) => b.rankScore - a.rankScore);
  const selected: UiSafeTextRegion[] = [];
  for (const cand of candidates) {
    if (selected.length >= 3) break;
    if (selected.length > 0 && cand.uniformityScore < 0.45) break;
    if (selected.some((existing) => rectIou(existing.uvRect, cand.uvRect) > 0.2)) continue;
    selected.push({
      uvRect: cand.uvRect,
      uniformityScore: cand.uniformityScore,
      avgLuminance: cand.avgLuminance,
      suggestedInk: cand.avgLuminance > 0.52 ? "dark" : "light",
    });
  }

  if (selected.length === 0) {
    const avgL = round3(clamp01(st.avgLum / 255));
    selected.push({
      uvRect: [0.06, 0.08, 0.88, 0.16],
      uniformityScore: 0.3,
      avgLuminance: avgL,
      suggestedInk: avgL > 0.52 ? "dark" : "light",
    });
  }
  return selected;
}

function computeRecommendedFocusUvRect(
  hotspotUvRect: UiUvRect | null,
  eventKind: UiEventKind,
  st: FrameStructuralStats,
  cols: number,
  rows: number,
): UiUvRect {
  if (hotspotUvRect && eventKind !== "static_read" && eventKind !== "os_chrome_artifact") {
    const area = hotspotUvRect[2] * hotspotUvRect[3];
    if (eventKind === "tap_control") {
      // Pad tight micro-interaction hotspot slightly so framing captures the surrounding control/row
      const padU = 0.04;
      const padV = 0.04;
      let u = hotspotUvRect[0] - padU;
      let v = hotspotUvRect[1] - padV;
      let w = Math.max(0.24, hotspotUvRect[2] + padU * 2);
      let h = Math.max(0.16, hotspotUvRect[3] + padV * 2);
      if (u < 0) u = 0;
      if (v < 0) v = 0;
      if (u + w > 1) u = Math.max(0, 1 - w);
      if (v + h > 1) v = Math.max(0, 1 - h);
      return clampUvRect([u, v, Math.min(1, w), Math.min(1, h)]);
    }
    if (area <= 0.82) {
      return clampUvRect(hotspotUvRect);
    }
  }

  // Fallback for full-screen or static frames: saliency-weighted centroid of UI edge detail
  let wSum = 0;
  let cxSum = 0;
  let cySum = 0;
  for (let r = 2; r < rows - 2; r++) {
    for (let c = 0; c < cols; c++) {
      const e = st.cellEdge[r * cols + c]!;
      if (e < 2.5) continue;
      wSum += e;
      cxSum += ((c + 0.5) / cols) * e;
      cySum += ((r + 0.5) / rows) * e;
    }
  }
  if (wSum <= 0) {
    return [0.08, 0.16, 0.84, 0.64];
  }
  const cx = cxSum / wSum;
  const cy = cySum / wSum;
  const fw = 0.82;
  const fh = 0.52;
  const u = Math.max(0.04, Math.min(1 - fw - 0.04, cx - fw * 0.5));
  const v = Math.max(0.08, Math.min(1 - fh - 0.06, cy - fh * 0.5));
  return clampUvRect([u, v, fw, fh]);
}

function analyzeFramePaletteStats(
  rgb: Uint8Array,
  width: number,
  height: number,
): {
  avgLuminance: number;
  mood: "dark" | "mid" | "light";
  dominantRgb: UiRgbTuple;
  accentRgb: UiRgbTuple;
  accentCandidates: Array<{ rgb: UiRgbTuple; score: number }>;
} {
  // Skip top status strip (v < 0.06) so OS recording pills never pollute brand palette extraction
  const startY = Math.min(height - 1, Math.ceil(height * STATUS_BAR_MAX_V));
  const usablePx = Math.max(1, (height - startY) * width);
  const domBuckets = new Map<number, { count: number; r: number; g: number; b: number }>();
  const accentBuckets = new Map<
    number,
    { count: number; r: number; g: number; b: number; satSum: number }
  >();

  let lumSum = 0;
  let bestSatScore = -1;
  let peakAccent: UiRgbTuple = [128, 128, 128];

  for (let y = startY; y < height; y++) {
    const rowOff = y * width;
    for (let x = 0; x < width; x++) {
      const o = (rowOff + x) * 3;
      const r = rgb[o]!;
      const g = rgb[o + 1]!;
      const b = rgb[o + 2]!;
      lumSum += luma(r, g, b) / 255;

      const key = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4);
      const domEntry = domBuckets.get(key);
      if (domEntry) {
        domEntry.count += 1;
        domEntry.r += r;
        domEntry.g += g;
        domEntry.b += b;
      } else {
        domBuckets.set(key, { count: 1, r, g, b });
      }

      const maxC = Math.max(r, g, b);
      const minC = Math.min(r, g, b);
      const sat = maxC > 16 ? (maxC - minC) / maxC : 0;
      const score = sat * (maxC / 255);
      if (score > bestSatScore) {
        bestSatScore = score;
        peakAccent = [r, g, b];
      }

      if (maxC >= 80 && sat >= 0.25) {
        const accEntry = accentBuckets.get(key);
        if (accEntry) {
          accEntry.count += 1;
          accEntry.r += r;
          accEntry.g += g;
          accEntry.b += b;
          accEntry.satSum += sat;
        } else {
          accentBuckets.set(key, { count: 1, r, g, b, satSum: sat });
        }
      }
    }
  }

  let topDom = { count: 0, r: 128, g: 128, b: 128 };
  for (const entry of domBuckets.values()) {
    if (entry.count > topDom.count) topDom = entry;
  }

  const minAccentPx = Math.max(6, Math.floor(usablePx * 0.0008));
  const accentCandidates: Array<{ rgb: UiRgbTuple; score: number }> = [];
  for (const entry of accentBuckets.values()) {
    if (entry.count < minAccentPx) continue;
    const avgSat = entry.satSum / entry.count;
    accentCandidates.push({
      rgb: [
        Math.round(entry.r / entry.count),
        Math.round(entry.g / entry.count),
        Math.round(entry.b / entry.count),
      ],
      score: avgSat * Math.sqrt(entry.count),
    });
  }
  accentCandidates.sort((a, b) => b.score - a.score);

  const avgLum = round3(lumSum / usablePx);
  const mood: "dark" | "mid" | "light" = avgLum < 0.28 ? "dark" : avgLum > 0.65 ? "light" : "mid";
  const dominantRgb: UiRgbTuple =
    topDom.count > 0
      ? [
          Math.round(topDom.r / topDom.count),
          Math.round(topDom.g / topDom.count),
          Math.round(topDom.b / topDom.count),
        ]
      : [128, 128, 128];

  return {
    avgLuminance: avgLum,
    mood,
    dominantRgb,
    accentRgb: accentCandidates[0]?.rgb ?? peakAccent,
    accentCandidates: accentCandidates.slice(0, 6),
  };
}

function buildRecommendedPalette(
  segments: readonly UiStoryboardSegment[],
  accentCandidates: readonly { rgb: UiRgbTuple; score: number }[],
): AppRecommendedPalette {
  const cleanSegments = segments.filter((s) => !s.isOsArtifact);
  const source = cleanSegments.length > 0 ? cleanSegments : segments;
  const darkCount = source.filter((s) => s.mood === "dark").length;
  const lightCount = source.filter((s) => s.mood === "light").length;
  const mode: "dark" | "light" | "mixed" =
    darkCount > source.length * 0.6 ? "dark" : lightCount > source.length * 0.6 ? "light" : "mixed";

  const dominantRgb: UiRgbTuple =
    source.length > 0
      ? [
          Math.round(source.reduce((acc, s) => acc + s.dominantRgb[0], 0) / source.length),
          Math.round(source.reduce((acc, s) => acc + s.dominantRgb[1], 0) / source.length),
          Math.round(source.reduce((acc, s) => acc + s.dominantRgb[2], 0) / source.length),
        ]
      : [12, 16, 28];

  const sorted = [...accentCandidates].sort((a, b) => b.score - a.score);
  const accentPalette: UiRgbTuple[] = [];
  for (const cand of sorted) {
    if (accentPalette.length >= 4) break;
    if (accentPalette.every((existing) => rgbDistance(existing, cand.rgb) >= 52)) {
      accentPalette.push(cand.rgb);
    }
  }
  if (accentPalette.length === 0 && source.length > 0) {
    accentPalette.push([...source[0]!.accentRgb]);
  }

  let recommendedTheme: "midnight_dark" | "apple_light" | "fintech_ice" | "warm_editorial" = "apple_light";
  if (mode === "dark") {
    recommendedTheme = "midnight_dark";
  } else {
    const primaryAccent = accentPalette[0];
    const isCoolBlueTeal = primaryAccent ? primaryAccent[2] > primaryAccent[0] + 20 : false;
    const isWarmDom = dominantRgb[0] - dominantRgb[2] >= 16;
    const isWarmAccent = primaryAccent ? primaryAccent[0] > primaryAccent[2] + 24 && primaryAccent[0] >= 120 : false;
    if (isCoolBlueTeal && !isWarmDom) {
      recommendedTheme = "fintech_ice";
    } else if (isWarmDom || isWarmAccent) {
      recommendedTheme = "warm_editorial";
    } else {
      recommendedTheme = "apple_light";
    }
  }

  return { mode, dominantRgb, accentPalette, recommendedTheme };
}

interface RawSpan {
  startIdx: number;
  endIdx: number; // exclusive frame index
  eventKind: UiEventKind;
  isOsArtifact: boolean;
  forcedHotspot: UiUvRect | null;
  reason: string;
}

interface FrameClassification {
  kind: UiEventKind;
  hotspotUvRect: UiUvRect | null;
  confidence: number;
  changedRatio: number;
  peakCellDelta: number;
}

function buildStoryboardSegmentation(
  frames: readonly SampledFrame[],
  grids: readonly (UiFrameChangeGrid | null)[],
  stats: readonly FrameStructuralStats[],
  pillPresent: readonly boolean[] | null,
  width: number,
  height: number,
  cols: number,
  rows: number,
  sampleIntervalSec: number,
  durationSec: number,
): {
  spans: RawSpan[];
  events: UiInteractionEvent[];
  cleanStartSec: number;
  cleanEndSec: number;
} {
  const n = frames.length;
  const totalNonStatusCells = Math.max(1, (rows - 1) * cols);

  const frameStart = (idx: number): number =>
    round3(Math.min(durationSec, Math.max(0, idx * sampleIntervalSec)));
  const frameEnd = (idxExclusive: number): number =>
    idxExclusive >= n ? round3(durationSec) : round3(Math.min(durationSec, idxExclusive * sampleIntervalSec));

  if (n <= 1) {
    return {
      spans: [
        {
          startIdx: 0,
          endIdx: n,
          eventKind: "static_read",
          isOsArtifact: false,
          forcedHotspot: null,
          reason: "Single sampled frame",
        },
      ],
      events: [],
      cleanStartSec: 0,
      cleanEndSec: round3(durationSec),
    };
  }

  // Step 1: Detect leading/trailing OS Chrome pull-downs
  const osBounds = detectBoundaryOsChromeRanges(
    frames,
    grids,
    stats,
    pillPresent,
    width,
    height,
    cols,
    rows,
    sampleIntervalSec,
    durationSec,
  );
  const cleanStartIdx = osBounds.leadingArtifactEndIdx;
  const cleanEndIdx = osBounds.trailingArtifactStartIdx;

  // Step 2: Detect modal popup spans inside [cleanStartIdx, cleanEndIdx)
  interface ModalSpan {
    openIdx: number;
    closeIdx: number; // exclusive
    hotspotUvRect: UiUvRect;
    confidence: number;
    scrimFraction: number;
  }
  const modalSpans: ModalSpan[] = [];
  const modalFrameOwner = new Int32Array(n).fill(-1);

  let scan = Math.max(1, cleanStartIdx);
  while (scan < cleanEndIdx) {
    const grid = grids[scan];
    if (!grid || grid.totalChangedRatio < 0.14) {
      scan += 1;
      continue;
    }

    const baseIdx = Math.max(cleanStartIdx, scan - 1);
    // Find settled frame within 1..3 samples after onset
    let settleIdx = scan;
    for (let k = scan; k <= Math.min(cleanEndIdx - 1, scan + 3); k++) {
      const nextGrid = k + 1 < cleanEndIdx ? grids[k + 1] : null;
      settleIdx = k;
      if (!nextGrid || nextGrid.totalChangedRatio < 0.12) break;
    }

    const modal = detectModalTransition(
      frames[baseIdx]!.rgb,
      frames[settleIdx]!.rgb,
      width,
      height,
      cols,
      rows,
    );
    if (modal.isModal && modal.hotspotUvRect) {
      // Advance until modal dismisses (screen returns toward base or transitions away from settle)
      let closeIdx = settleIdx + 1;
      while (closeIdx < cleanEndIdx) {
        const g = grids[closeIdx];
        if (g && g.totalChangedRatio >= 0.14) {
          const maeToSettle = computeFrameMae(
            frames[settleIdx]!.rgb,
            frames[closeIdx]!.rgb,
            width,
            height,
          );
          if (maeToSettle >= 14) break;
        }
        closeIdx += 1;
      }

      const spanIndex = modalSpans.length;
      modalSpans.push({
        openIdx: scan,
        closeIdx,
        hotspotUvRect: modal.hotspotUvRect,
        confidence: modal.confidence,
        scrimFraction: modal.scrimFraction,
      });
      for (let i = scan; i < closeIdx; i++) {
        modalFrameOwner[i] = spanIndex;
      }
      // Skip past dismissal frame so the closing restoration isn't misread as opening another modal
      scan = closeIdx + 1;
      continue;
    }
    scan += 1;
  }

  // Step 3: Per-frame classification for non-artifact, non-modal frames
  const frameClass: FrameClassification[] = new Array<FrameClassification>(n);
  for (let i = 0; i < n; i++) {
    if (i < cleanStartIdx || i >= cleanEndIdx) {
      frameClass[i] = {
        kind: "os_chrome_artifact",
        hotspotUvRect: [0, 0, 1, 1],
        confidence: 0.9,
        changedRatio: grids[i]?.totalChangedRatio ?? 0,
        peakCellDelta: grids[i]?.maxCellMeanDelta ?? 0,
      };
      continue;
    }
    const modalIdx = modalFrameOwner[i]!;
    if (modalIdx >= 0) {
      const ms = modalSpans[modalIdx]!;
      frameClass[i] = {
        kind: "modal_popup",
        hotspotUvRect: ms.hotspotUvRect,
        confidence: ms.confidence,
        changedRatio: grids[i]?.totalChangedRatio ?? 0,
        peakCellDelta: grids[i]?.maxCellMeanDelta ?? 0,
      };
      continue;
    }
    const g = grids[i];
    if (!g || i === 0) {
      frameClass[i] = {
        kind: "static_read",
        hotspotUvRect: null,
        confidence: 1,
        changedRatio: 0,
        peakCellDelta: 0,
      };
      continue;
    }

    const scroll = measureScrollMotion(
      frames[i - 1]!.rgb,
      frames[i]!.rgb,
      width,
      height,
      g.totalChangedRatio,
    );
    if (scroll.isScroll) {
      frameClass[i] = {
        kind: "scroll_feed",
        hotspotUvRect: g.hotspotUvRect ?? [0.05, 0.12, 0.9, 0.76],
        confidence: round3(clamp01(0.5 + scroll.gain * 0.5)),
        changedRatio: g.totalChangedRatio,
        peakCellDelta: g.maxCellMeanDelta,
      };
      continue;
    }

    const activeFrac = g.activeCellCount / totalNonStatusCells;
    if (g.totalChangedRatio >= TRANSITION_CHANGED_RATIO || activeFrac >= TRANSITION_ACTIVE_CELL_FRACTION) {
      frameClass[i] = {
        kind: "screen_transition",
        hotspotUvRect: g.hotspotUvRect ?? [0, 0, 1, 1],
        confidence: round3(clamp01(0.55 + Math.min(0.45, g.totalChangedRatio))),
        changedRatio: g.totalChangedRatio,
        peakCellDelta: g.maxCellMeanDelta,
      };
      continue;
    }

    const hotspot = g.hotspotUvRect;
    const hotspotArea = hotspot ? hotspot[2] * hotspot[3] : 1;
    if (
      hotspot !== null &&
      g.activeCellCount >= 1 &&
      g.maxCellChangedRatio >= TAP_MAX_CELL_RATIO &&
      g.maxCellMeanDelta >= TAP_MAX_CELL_DELTA &&
      hotspotArea <= 0.48
    ) {
      const conf = round3(
        clamp01(
          0.45 +
            Math.min(0.3, g.maxCellChangedRatio * 0.7) +
            Math.min(0.25, g.maxCellMeanDelta / 80),
        ),
      );
      frameClass[i] = {
        kind: "tap_control",
        hotspotUvRect: hotspot,
        confidence: conf,
        changedRatio: g.totalChangedRatio,
        peakCellDelta: g.maxCellMeanDelta,
      };
      continue;
    }

    frameClass[i] = {
      kind: "static_read",
      hotspotUvRect: null,
      confidence: 0.9,
      changedRatio: g.totalChangedRatio,
      peakCellDelta: g.maxCellMeanDelta,
    };
  }

  // Step 4: Coalesce discrete UI interaction events
  const events: UiInteractionEvent[] = [];
  let eventSeq = 1;
  const pushEvent = (
    startIdx: number,
    endIdx: number,
    kind: UiEventKind,
    hotspot: UiUvRect,
    confidence: number,
    changedPixelRatio: number,
    peakCellDelta: number,
  ): void => {
    const startSec = frameStart(startIdx);
    const endSec = frameEnd(endIdx);
    events.push({
      id: `evt-${eventSeq++}`,
      timeSec: startSec,
      startSec,
      endSec,
      durationSec: round3(Math.max(0, endSec - startSec)),
      eventKind: kind,
      confidence: round3(clamp01(confidence)),
      changedPixelRatio: round4(changedPixelRatio),
      peakCellDelta: round3(peakCellDelta),
      hotspotUvRect: clampUvRect(hotspot),
      segmentIndex: 0,
    });
  };

  if (cleanStartIdx > 0) {
    pushEvent(0, cleanStartIdx, "os_chrome_artifact", [0, 0, 1, 1], 0.92, 0.7, 40);
  }

  // Coalesce active frames inside [cleanStartIdx, cleanEndIdx)
  let i = cleanStartIdx;
  while (i < cleanEndIdx) {
    const fc = frameClass[i]!;
    if (fc.kind === "static_read") {
      i += 1;
      continue;
    }
    if (fc.kind === "modal_popup") {
      const mIdx = modalFrameOwner[i]!;
      const ms = modalSpans[mIdx]!;
      let peakCh = 0;
      let peakDelta = 0;
      for (let k = ms.openIdx; k < ms.closeIdx; k++) {
        const g = grids[k];
        if (g && g.totalChangedRatio > peakCh) peakCh = g.totalChangedRatio;
        if (g && g.maxCellMeanDelta > peakDelta) peakDelta = g.maxCellMeanDelta;
      }
      pushEvent(ms.openIdx, ms.closeIdx, "modal_popup", ms.hotspotUvRect, ms.confidence, peakCh, peakDelta);
      i = ms.closeIdx;
      continue;
    }
    if (fc.kind === "scroll_feed") {
      const start = i;
      let end = i + 1;
      const rects: UiUvRect[] = [fc.hotspotUvRect ?? [0.05, 0.12, 0.9, 0.76]];
      let maxConf = fc.confidence;
      let maxCh = fc.changedRatio;
      let maxD = fc.peakCellDelta;
      while (end < cleanEndIdx) {
        const next = frameClass[end]!;
        if (next.kind === "scroll_feed") {
          if (next.hotspotUvRect) rects.push(next.hotspotUvRect);
          if (next.confidence > maxConf) maxConf = next.confidence;
          if (next.changedRatio > maxCh) maxCh = next.changedRatio;
          if (next.peakCellDelta > maxD) maxD = next.peakCellDelta;
          end += 1;
        } else if (
          next.kind === "static_read" &&
          end + 1 < cleanEndIdx &&
          frameClass[end + 1]!.kind === "scroll_feed"
        ) {
          // Bridge single 1-frame scroll pause
          end += 1;
        } else {
          break;
        }
      }
      pushEvent(start, end, "scroll_feed", unionUvRects(rects), maxConf, maxCh, maxD);
      i = end;
      continue;
    }
    if (fc.kind === "screen_transition") {
      const start = i;
      let end = i + 1;
      const rects: UiUvRect[] = [fc.hotspotUvRect ?? [0, 0, 1, 1]];
      let maxConf = fc.confidence;
      let maxCh = fc.changedRatio;
      let maxD = fc.peakCellDelta;
      while (end < cleanEndIdx && frameClass[end]!.kind === "screen_transition" && end - start < 4) {
        const next = frameClass[end]!;
        if (next.hotspotUvRect) rects.push(next.hotspotUvRect);
        if (next.confidence > maxConf) maxConf = next.confidence;
        if (next.changedRatio > maxCh) maxCh = next.changedRatio;
        if (next.peakCellDelta > maxD) maxD = next.peakCellDelta;
        end += 1;
      }
      pushEvent(start, end, "screen_transition", unionUvRects(rects), maxConf, maxCh, maxD);
      i = end;
      continue;
    }
    if (fc.kind === "tap_control") {
      const start = i;
      let end = i + 1;
      let combinedRect = fc.hotspotUvRect ?? [0.25, 0.4, 0.5, 0.2];
      let maxConf = fc.confidence;
      let maxCh = fc.changedRatio;
      let maxD = fc.peakCellDelta;
      // Only merge immediately consecutive tap frames in the same local neighborhood
      while (end < cleanEndIdx && frameClass[end]!.kind === "tap_control" && end - start < 3) {
        const next = frameClass[end]!;
        if (!next.hotspotUvRect || !uvRectsNearOrOverlap(combinedRect, next.hotspotUvRect, 0.14)) {
          break;
        }
        combinedRect = unionUvRects([combinedRect, next.hotspotUvRect]);
        if (next.confidence > maxConf) maxConf = next.confidence;
        if (next.changedRatio > maxCh) maxCh = next.changedRatio;
        if (next.peakCellDelta > maxD) maxD = next.peakCellDelta;
        end += 1;
      }
      pushEvent(start, end, "tap_control", combinedRect, maxConf, maxCh, maxD);
      i = end;
      continue;
    }
    i += 1;
  }

  if (cleanEndIdx < n) {
    let peakCh = 0;
    let peakD = 0;
    for (let k = cleanEndIdx; k < n; k++) {
      const g = grids[k];
      if (g && g.totalChangedRatio > peakCh) peakCh = g.totalChangedRatio;
      if (g && g.maxCellMeanDelta > peakD) peakD = g.maxCellMeanDelta;
    }
    pushEvent(cleanEndIdx, n, "os_chrome_artifact", [0, 0, 1, 1], 0.94, peakCh, peakD);
  }

  // Step 5: Build clean contiguous storyboard segments partitioning [0, n)
  const spans: RawSpan[] = [];
  if (cleanStartIdx > 0) {
    spans.push({
      startIdx: 0,
      endIdx: cleanStartIdx,
      eventKind: "os_chrome_artifact",
      isOsArtifact: true,
      forcedHotspot: [0, 0, 1, 1],
      reason: osBounds.leadingReason,
    });
  }

  // Partition [cleanStartIdx, cleanEndIdx) using hard modal boundaries, scroll gestures, and major transitions
  const pushCleanSubrange = (subStart: number, subEnd: number): void => {
    if (subEnd <= subStart) return;
    // Collect split points inside [subStart, subEnd):
    // - scroll_feed bursts lasting >= 2 frames
    // - screen_transition starts separated by at least 2 frames (~0.5s)
    interface Block {
      startIdx: number;
      endIdx: number;
      kindHint: "scroll_feed" | "general";
    }
    const blocks: Block[] = [];
    let cur = subStart;
    while (cur < subEnd) {
      if (frameClass[cur]!.kind === "scroll_feed") {
        let sEnd = cur + 1;
        while (sEnd < subEnd) {
          if (frameClass[sEnd]!.kind === "scroll_feed") {
            sEnd += 1;
          } else if (
            frameClass[sEnd]!.kind === "static_read" &&
            sEnd + 1 < subEnd &&
            frameClass[sEnd + 1]!.kind === "scroll_feed"
          ) {
            sEnd += 1;
          } else {
            break;
          }
        }
        if (sEnd - cur >= 2) {
          blocks.push({ startIdx: cur, endIdx: sEnd, kindHint: "scroll_feed" });
          cur = sEnd;
          continue;
        }
      }

      const gStart = cur;
      cur += 1;
      while (cur < subEnd) {
        // Stop before a >=2-frame scroll burst
        if (
          frameClass[cur]!.kind === "scroll_feed" &&
          cur + 1 < subEnd &&
          (frameClass[cur + 1]!.kind === "scroll_feed" ||
            (frameClass[cur + 1]!.kind === "static_read" &&
              cur + 2 < subEnd &&
              frameClass[cur + 2]!.kind === "scroll_feed"))
        ) {
          break;
        }
        // Split at major screen_transition once current block is >= 3 frames (~0.75s)
        if (
          frameClass[cur]!.kind === "screen_transition" &&
          frameClass[cur - 1]!.kind !== "screen_transition" &&
          cur - gStart >= 3
        ) {
          break;
        }
        cur += 1;
      }
      blocks.push({ startIdx: gStart, endIdx: cur, kindHint: "general" });
    }

    for (const blk of blocks) {
      if (blk.kindHint === "scroll_feed") {
        const scrollRects: UiUvRect[] = [];
        for (let k = blk.startIdx; k < blk.endIdx; k++) {
          const hr = frameClass[k]!.hotspotUvRect;
          if (hr) scrollRects.push(hr);
        }
        spans.push({
          startIdx: blk.startIdx,
          endIdx: blk.endIdx,
          eventKind: "scroll_feed",
          isOsArtifact: false,
          forcedHotspot: scrollRects.length > 0 ? unionUvRects(scrollRects) : [0.05, 0.12, 0.9, 0.76],
          reason: "Translational feed scrolling detected via frame-shift correlation",
        });
        continue;
      }

      // Inspect events inside this general block
      const tapRects: UiUvRect[] = [];
      let transitionFrames = 0;
      let tapFrames = 0;
      let scrollFrames = 0;
      let peakTransitionRect: UiUvRect | null = null;
      let peakTransitionCh = 0;

      for (let k = blk.startIdx; k < blk.endIdx; k++) {
        const fc = frameClass[k]!;
        if (fc.kind === "tap_control") {
          tapFrames += 1;
          if (fc.hotspotUvRect) tapRects.push(fc.hotspotUvRect);
        } else if (fc.kind === "screen_transition") {
          transitionFrames += 1;
          if (fc.changedRatio > peakTransitionCh && fc.hotspotUvRect) {
            peakTransitionCh = fc.changedRatio;
            peakTransitionRect = fc.hotspotUvRect;
          }
        } else if (fc.kind === "scroll_feed") {
          scrollFrames += 1;
        }
      }

      if (tapFrames > 0 && (transitionFrames === 0 || tapFrames >= transitionFrames)) {
        spans.push({
          startIdx: blk.startIdx,
          endIdx: blk.endIdx,
          eventKind: "tap_control",
          isOsArtifact: false,
          forcedHotspot: tapRects.length > 0 ? unionUvRects(tapRects) : null,
          reason: `Localized UI control interaction (${tapFrames} active sample${tapFrames > 1 ? "s" : ""})`,
        });
      } else if (transitionFrames > 0) {
        spans.push({
          startIdx: blk.startIdx,
          endIdx: blk.endIdx,
          eventKind: "screen_transition",
          isOsArtifact: false,
          forcedHotspot: tapRects.length > 0 ? unionUvRects(tapRects) : peakTransitionRect,
          reason: `Screen layout transition (${transitionFrames} transition sample${transitionFrames > 1 ? "s" : ""})`,
        });
      } else if (scrollFrames > 0) {
        spans.push({
          startIdx: blk.startIdx,
          endIdx: blk.endIdx,
          eventKind: "scroll_feed",
          isOsArtifact: false,
          forcedHotspot: [0.05, 0.12, 0.9, 0.76],
          reason: "Short feed scroll motion",
        });
      } else {
        spans.push({
          startIdx: blk.startIdx,
          endIdx: blk.endIdx,
          eventKind: "static_read",
          isOsArtifact: false,
          forcedHotspot: null,
          reason: "Static reading / resting UI screen",
        });
      }
    }
  };

  let cursor = cleanStartIdx;
  for (const ms of modalSpans) {
    pushCleanSubrange(cursor, ms.openIdx);
    spans.push({
      startIdx: ms.openIdx,
      endIdx: ms.closeIdx,
      eventKind: "modal_popup",
      isOsArtifact: false,
      forcedHotspot: ms.hotspotUvRect,
      reason: `Modal popup over dimmed scrim (scrim=${(ms.scrimFraction * 100).toFixed(0)}%)`,
    });
    cursor = ms.closeIdx;
  }
  pushCleanSubrange(cursor, cleanEndIdx);

  if (cleanEndIdx < n) {
    spans.push({
      startIdx: cleanEndIdx,
      endIdx: n,
      eventKind: "os_chrome_artifact",
      isOsArtifact: true,
      forcedHotspot: [0, 0, 1, 1],
      reason: osBounds.trailingReason,
    });
  }

  const cleanStartSec = cleanStartIdx > 0 ? frameStart(cleanStartIdx) : 0;
  const cleanEndSec = cleanEndIdx < n ? frameStart(cleanEndIdx) : round3(durationSec);

  return { spans, events, cleanStartSec, cleanEndSec };
}

function rgbCss(rgb: UiRgbTuple): string {
  return `rgb(${rgb[0]}, ${rgb[1]}, ${rgb[2]})`;
}

function buildOverlayHeatmapRgba(
  rgb: Uint8Array,
  grid: UiFrameChangeGrid | null,
  width: number,
  height: number,
  outW: number,
  outH: number,
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(outW * outH * 4);
  const cols = grid?.cols ?? DEFAULT_GRID_COLS;
  const rows = grid?.rows ?? DEFAULT_GRID_ROWS;

  for (let y = 0; y < outH; y++) {
    const sy = Math.min(height - 1, Math.floor((y * height) / outH));
    const gr = Math.min(rows - 1, Math.floor((y * rows) / outH));
    for (let x = 0; x < outW; x++) {
      const sx = Math.min(width - 1, Math.floor((x * width) / outW));
      const gc = Math.min(cols - 1, Math.floor((x * cols) / outW));
      const srcOff = (sy * width + sx) * 3;
      let r = rgb[srcOff]!;
      let g = rgb[srcOff + 1]!;
      let b = rgb[srcOff + 2]!;

      if (grid && gr >= 1) {
        const cellDelta = grid.meanDelta[gr * cols + gc] ?? 0;
        if (cellDelta >= ACTIVE_CELL_MEAN_DELTA) {
          const heat = Math.min(0.48, (cellDelta / 60) * 0.48);
          r = Math.round(r * (1 - heat) + 34 * heat);
          g = Math.round(g * (1 - heat) + 197 * heat);
          b = Math.round(b * (1 - heat) + 94 * heat);
        }
      }

      const dstOff = (y * outW + x) * 4;
      out[dstOff] = r;
      out[dstOff + 1] = g;
      out[dstOff + 2] = b;
      out[dstOff + 3] = 255;
    }
  }
  return out;
}

interface HeatmapTileData {
  segment: UiStoryboardSegment;
  rgb: Buffer;
  peakGrid: UiFrameChangeGrid | null;
}

async function renderDebugHeatmapStoryboardPng(
  outPath: string,
  tiles: readonly HeatmapTileData[],
  srcW: number,
  srcH: number,
  cellW: number,
  mapSummary: {
    cleanStartSec: number;
    cleanEndSec: number;
    heroSegmentIndex: number;
    recommendedTheme: string;
    statusArtifacts: readonly DetectedStatusBarArtifact[];
  },
): Promise<void> {
  const mod = await loadCanvasModule();
  const safeCellW = Math.max(120, Math.round(cellW / 2) * 2);
  const safeCellH = Math.max(120, Math.round((safeCellW * (srcH / Math.max(1, srcW))) / 2) * 2);
  const cols = Math.min(4, Math.max(1, tiles.length));
  const rows = Math.ceil(tiles.length / cols);
  const bannerH = 42;
  const headerH = 46;
  const pad = 10;
  const tileW = safeCellW;
  const tileH = safeCellH + headerH;
  const canvasW = cols * (tileW + pad) + pad;
  const canvasH = bannerH + rows * (tileH + pad) + pad;

  const canvas = mod.createCanvas(canvasW, canvasH);
  const ctx = canvas.getContext("2d");

  ctx.fillStyle = "#090D16";
  ctx.fillRect(0, 0, canvasW, canvasH);

  // Top summary banner
  ctx.fillStyle = "#111827";
  ctx.fillRect(0, 0, canvasW, bannerH);
  ctx.fillStyle = "#F8FAFC";
  ctx.font = "700 13px Arial, sans-serif";
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillText(
    `UI Analyzer Heatmap | clean ${mapSummary.cleanStartSec.toFixed(2)}-${mapSummary.cleanEndSec.toFixed(2)}s | hero #${mapSummary.heroSegmentIndex} | pills=${mapSummary.statusArtifacts.length} | theme=${mapSummary.recommendedTheme}`,
    pad,
    bannerH / 2,
  );

  for (let i = 0; i < tiles.length; i++) {
    const item = tiles[i]!;
    const seg = item.segment;
    const col = i % cols;
    const row = Math.floor(i / cols);
    const x = pad + col * (tileW + pad);
    const y = bannerH + pad + row * (tileH + pad);

    // Tile header
    ctx.fillStyle = seg.isOsArtifact ? "#5C1420" : seg.isHeroMoment ? "#163A5F" : "#1E293B";
    ctx.fillRect(x, y, safeCellW, headerH);
    ctx.fillStyle = "#F9FAFB";
    ctx.font = "700 11px Arial, sans-serif";
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillText(
      `#${seg.index} ${seg.startSec.toFixed(1)}-${seg.endSec.toFixed(1)}s | act=${seg.activityScore.toFixed(2)}`,
      x + 6,
      y + 13,
    );
    ctx.fillStyle = seg.isOsArtifact ? "#FCA5A5" : seg.isHeroMoment ? "#5EEAD4" : "#CBD5E1";
    ctx.font = "700 11px Arial, sans-serif";
    ctx.fillText(
      `${seg.eventKind.toUpperCase()}${seg.isHeroMoment ? " ★" : ""}`,
      x + 6,
      y + 32,
    );

    // Dominant & accent color swatches
    const swSize = 11;
    const swX = x + safeCellW - swSize * 2 - 10;
    ctx.fillStyle = rgbCss(seg.dominantRgb);
    ctx.fillRect(swX, y + 26, swSize, swSize);
    ctx.strokeStyle = "rgba(255,255,255,0.45)";
    ctx.lineWidth = 1;
    ctx.strokeRect(swX, y + 26, swSize, swSize);
    ctx.fillStyle = rgbCss(seg.accentRgb);
    ctx.fillRect(swX + swSize + 4, y + 26, swSize, swSize);
    ctx.strokeRect(swX + swSize + 4, y + 26, swSize, swSize);

    // Frame pixels + subtle heatmap tint
    const frameY = y + headerH;
    const imgData = ctx.createImageData(safeCellW, safeCellH);
    imgData.data.set(
      buildOverlayHeatmapRgba(
        item.rgb,
        seg.isOsArtifact ? null : item.peakGrid,
        srcW,
        srcH,
        safeCellW,
        safeCellH,
      ),
    );
    ctx.putImageData(imgData, x, frameY);

    // Draw status-bar artifacts in cyan dashed box on clean frames
    if (!seg.isOsArtifact) {
      ctx.save();
      ctx.setLineDash([4, 3]);
      ctx.strokeStyle = "#38BDF8";
      ctx.lineWidth = 1.5;
      for (const pill of mapSummary.statusArtifacts) {
        const [pu, pv, pw, ph] = pill.uvRect;
        ctx.strokeRect(
          x + Math.round(pu * safeCellW),
          frameY + Math.round(pv * safeCellH),
          Math.max(4, Math.round(pw * safeCellW)),
          Math.max(4, Math.round(ph * safeCellH)),
        );
      }
      ctx.restore();
    }

    // Draw green hotspotUvRect box(es) on non-artifact frames
    if (!seg.isOsArtifact) {
      const boxes: UiUvRect[] = [];
      if (seg.hotspotUvRect) boxes.push(seg.hotspotUvRect);
      for (const ev of seg.events) {
        if (ev.eventKind === "tap_control" && !boxes.some((b) => rectIou(b, ev.hotspotUvRect) > 0.7)) {
          boxes.push(ev.hotspotUvRect);
        }
      }
      for (let bIdx = 0; bIdx < boxes.length; bIdx++) {
        const [hu, hv, hw, hh] = boxes[bIdx]!;
        const bx = x + Math.round(hu * safeCellW);
        const by = frameY + Math.round(hv * safeCellH);
        const bw = Math.max(8, Math.round(hw * safeCellW));
        const bh = Math.max(8, Math.round(hh * safeCellH));
        ctx.save();
        ctx.strokeStyle = "#22C55E";
        ctx.lineWidth = bIdx === 0 ? 2.5 : 1.75;
        ctx.strokeRect(bx, by, bw, bh);
        if (bIdx === 0) {
          const label = `HOTSPOT [${hu.toFixed(2)},${hv.toFixed(2)}]`;
          ctx.font = "700 10px Arial, sans-serif";
          const lw = Math.ceil(ctx.measureText(label).width) + 8;
          const ly = by > frameY + 18 ? by - 16 : by + 2;
          ctx.fillStyle = "rgba(20, 83, 45, 0.9)";
          ctx.fillRect(Math.min(x + safeCellW - lw, bx), ly, lw, 15);
          ctx.fillStyle = "#86EFAC";
          ctx.textAlign = "left";
          ctx.textBaseline = "middle";
          ctx.fillText(label, Math.min(x + safeCellW - lw, bx) + 4, ly + 8);
        }
        ctx.restore();
      }
    }

    // Draw red OS_ARTIFACT tag & frame border
    if (seg.isOsArtifact) {
      ctx.save();
      ctx.strokeStyle = "#EF4444";
      ctx.lineWidth = 3;
      ctx.strokeRect(x + 1.5, frameY + 1.5, safeCellW - 3, safeCellH - 3);
      const badgeW = 98;
      const badgeH = 22;
      ctx.fillStyle = "rgba(220, 38, 38, 0.94)";
      ctx.fillRect(x + 8, frameY + 8, badgeW, badgeH);
      ctx.fillStyle = "#FFFFFF";
      ctx.font = "700 11px Arial, sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText("OS_ARTIFACT", x + 8 + badgeW * 0.5, frameY + 8 + badgeH * 0.5);
      ctx.restore();
    }
  }

  await mkdir(path.dirname(path.resolve(outPath)), { recursive: true });
  await writeFile(outPath, canvas.toBuffer("image/png"));
}

/**
 * Deeply analyzes a screen recording via a single streaming FFmpeg RGB24 decode pipe (zero temp PNGs):
 * - Samples densely (default `0.25s`) and computes `16x28` spatial change grids to capture localized
 *   micro-interactions (`tap_control`), `modal_popup`, `scroll_feed`, `screen_transition`, `static_read`,
 *   and `os_chrome_artifact` pull-downs.
 * - Excludes OS Control Center / Notification Center pull-downs from `heroSegmentIndex` and `cleanEndSec`.
 * - Detects persistent top-bar red/orange screen-recording status pills in `v < 0.06`.
 * - Computes per-segment `safeTextRegions`, `recommendedFocusUvRect`, and clean brand `recommendedPalette`.
 * - Optionally writes an annotated debug heatmap storyboard PNG (`outHeatmapPath`).
 */
export async function analyzeAppDeep(options: AnalyzeAppDeepOptions): Promise<UiStoryboardMap> {
  if (!options.videoPath || options.videoPath.trim() === "") {
    throw new Error("analyzeAppDeep requires a non-empty videoPath");
  }
  const sampleIntervalSec = options.sampleIntervalSec ?? DEFAULT_SAMPLE_INTERVAL_SEC;
  if (!Number.isFinite(sampleIntervalSec) || sampleIntervalSec < 0.1 || sampleIntervalSec > 2.0) {
    throw new RangeError(
      `Invalid sampleIntervalSec (${String(sampleIntervalSec)}): expected finite number in [0.1, 2.0]`,
    );
  }
  const gridCols = options.gridCols ?? DEFAULT_GRID_COLS;
  const gridRows = options.gridRows ?? DEFAULT_GRID_ROWS;
  if (!Number.isInteger(gridCols) || gridCols < 4 || !Number.isInteger(gridRows) || gridRows < 4) {
    throw new RangeError(
      `Invalid spatial grid dimensions (${String(gridCols)}x${String(gridRows)}): expected integers >= 4`,
    );
  }
  const heatmapCellWidth = options.heatmapCellWidth ?? DEFAULT_HEATMAP_CELL_WIDTH;
  if (!Number.isFinite(heatmapCellWidth) || heatmapCellWidth < 64) {
    throw new RangeError(`Invalid heatmapCellWidth (${String(heatmapCellWidth)}): expected >= 64`);
  }
  const maxHeatmapTiles = options.maxHeatmapTiles ?? DEFAULT_MAX_HEATMAP_TILES;
  if (!Number.isInteger(maxHeatmapTiles) || maxHeatmapTiles < 1) {
    throw new RangeError(`Invalid maxHeatmapTiles (${String(maxHeatmapTiles)}): expected integer >= 1`);
  }

  try {
    await access(options.videoPath);
  } catch {
    throw new Error(`Video file not found or unreadable: "${options.videoPath}"`);
  }

  let media: MediaInfo;
  try {
    media = await inspectMedia(options.videoPath);
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new Error(`Failed to inspect video "${options.videoPath}": ${detail}`);
  }

  const { width: sampleW, height: sampleH } = computeDecodeDimensions(
    media.width,
    media.height,
    gridCols,
    gridRows,
  );
  const sampleFps = 1 / sampleIntervalSec;

  // Single streaming RGB24 decode pipe — zero temp PNGs
  const frames: SampledFrame[] = [];
  const pipe = openScreenDecodePipe(options.videoPath, sampleFps, sampleW, sampleH);
  try {
    let idx = 0;
    while (true) {
      const buf = await pipe.nextFrame();
      if (!buf) break;
      const t = Math.min(media.durationSec > 0 ? media.durationSec : idx * sampleIntervalSec, idx * sampleIntervalSec);
      frames.push({ index: idx, timeSec: round3(t), rgb: buf });
      idx += 1;
    }
  } finally {
    await pipe.close();
  }

  if (frames.length === 0) {
    throw new Error(`No decodable video frames found in "${options.videoPath}"`);
  }

  const effectiveDurationSec =
    media.durationSec > 0 ? media.durationSec : round3(frames.length * sampleIntervalSec);

  // Detect persistent status-bar recording pills across all decoded frames
  const rawBuffers = frames.map((f) => f.rgb);
  const detectedStatusBarArtifacts = detectStatusBarRecordingPills(rawBuffers, sampleW, sampleH);
  const pillPresent = measurePillPresencePerFrame(frames, sampleW, sampleH, detectedStatusBarArtifacts);

  // Determine how many top grid rows cover v < 0.06 so clock minute ticks don't spoof taps
  const excludedStatusRows = Math.max(1, Math.min(2, Math.ceil(STATUS_BAR_MAX_V * gridRows)));

  // Compute per-frame structural stats & consecutive 16x28 spatial change grids
  const stats: FrameStructuralStats[] = new Array<FrameStructuralStats>(frames.length);
  const grids: Array<UiFrameChangeGrid | null> = new Array<UiFrameChangeGrid | null>(frames.length);
  for (let i = 0; i < frames.length; i++) {
    stats[i] = computeFrameStructuralStats(frames[i]!.rgb, sampleW, sampleH, gridCols, gridRows);
    grids[i] =
      i === 0
        ? null
        : computeSpatialChangeGrid(
            frames[i - 1]!.rgb,
            frames[i]!.rgb,
            sampleW,
            sampleH,
            gridCols,
            gridRows,
            excludedStatusRows,
          );
  }

  // Segment timeline & classify interaction events
  const { spans, events, cleanStartSec, cleanEndSec } = buildStoryboardSegmentation(
    frames,
    grids,
    stats,
    pillPresent,
    sampleW,
    sampleH,
    gridCols,
    gridRows,
    sampleIntervalSec,
    effectiveDurationSec,
  );

  // Assemble rich per-segment reports + palette candidates (clean segments only)
  const cleanAccentCandidates: Array<{ rgb: UiRgbTuple; score: number }> = [];
  const allAccentCandidates: Array<{ rgb: UiRgbTuple; score: number }> = [];
  const segments: UiStoryboardSegment[] = [];
  const tileData: HeatmapTileData[] = [];

  for (let sIdx = 0; sIdx < spans.length; sIdx++) {
    const sp = spans[sIdx]!;
    const segNum = sIdx + 1;
    const startSec = round3(Math.min(effectiveDurationSec, sp.startIdx * sampleIntervalSec));
    const endSec =
      sp.endIdx >= frames.length
        ? round3(effectiveDurationSec)
        : round3(Math.min(effectiveDurationSec, sp.endIdx * sampleIntervalSec));
    const durationSec = round3(Math.max(0, endSec - startSec));
    const midSec = round3(startSec + durationSec * 0.5);

    // Representative frame: for modal_popup or os_chrome_artifact pick settled frame near middle
    const repIdx = Math.max(
      sp.startIdx,
      Math.min(sp.endIdx - 1, Math.floor((sp.startIdx + sp.endIdx - 1) * 0.5)),
    );
    const repFrame = frames[repIdx]!;
    const repStats = stats[repIdx]!;

    // Activity metrics + peak change grid inside span
    let chSum = 0;
    let maxCh = 0;
    let maxCellD = 0;
    let peakGrid: UiFrameChangeGrid | null = null;
    let gridCount = 0;
    for (let k = sp.startIdx; k < sp.endIdx; k++) {
      const g = grids[k];
      if (!g) continue;
      chSum += g.totalChangedRatio;
      gridCount += 1;
      if (g.totalChangedRatio > maxCh) {
        maxCh = g.totalChangedRatio;
        peakGrid = g;
      }
      if (g.maxCellMeanDelta > maxCellD) {
        maxCellD = g.maxCellMeanDelta;
        if (!peakGrid) peakGrid = g;
      }
    }
    const meanCh = gridCount > 0 ? chSum / gridCount : 0;
    const activityScore = round3(
      clamp01(meanCh * 0.45 + maxCh * 0.35 + Math.min(1, maxCellD / 65) * 0.2),
    );

    const palStats = analyzeFramePaletteStats(repFrame.rgb, sampleW, sampleH);
    allAccentCandidates.push(...palStats.accentCandidates);
    if (!sp.isOsArtifact) {
      cleanAccentCandidates.push(...palStats.accentCandidates);
    }

    // Bind events falling inside this segment
    const segEvents: UiInteractionEvent[] = [];
    for (const ev of events) {
      if (ev.startSec >= startSec - 0.002 && ev.startSec < endSec - 0.002) {
        ev.segmentIndex = segNum;
        segEvents.push(ev);
      } else if (segNum === spans.length && ev.startSec >= startSec - 0.002 && ev.startSec <= endSec + 0.002) {
        ev.segmentIndex = segNum;
        segEvents.push(ev);
      }
    }

    const hotspotUvRect = sp.forcedHotspot ? clampUvRect(sp.forcedHotspot) : null;
    const safeTextRegions = computeSafeTextRegionsFromStats(repStats, gridCols, gridRows);
    const recommendedFocusUvRect = computeRecommendedFocusUvRect(
      hotspotUvRect,
      sp.eventKind,
      repStats,
      gridCols,
      gridRows,
    );

    const segment: UiStoryboardSegment = {
      index: segNum,
      startSec,
      endSec,
      durationSec,
      midSec,
      eventKind: sp.eventKind,
      isOsArtifact: sp.isOsArtifact,
      isHeroMoment: false,
      activityScore,
      avgLuminance: palStats.avgLuminance,
      mood: palStats.mood,
      dominantRgb: palStats.dominantRgb,
      accentRgb: palStats.accentRgb,
      hotspotUvRect,
      recommendedFocusUvRect,
      safeTextRegions,
      events: segEvents,
      reason: sp.reason,
    };
    segments.push(segment);
    tileData.push({ segment, rgb: repFrame.rgb, peakGrid });
  }

  // Select heroSegmentIndex strictly excluding os_chrome_artifact segments
  const kindHeroWeight: Record<UiEventKind, number> = {
    modal_popup: 0.34,
    tap_control: 0.3,
    scroll_feed: 0.24,
    screen_transition: 0.14,
    static_read: 0.04,
    os_chrome_artifact: -10,
  };

  let bestHeroSegment: UiStoryboardSegment | null = null;
  let bestHeroScore = -Infinity;
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i]!;
    if (seg.isOsArtifact || seg.eventKind === "os_chrome_artifact") continue;
    const sp = spans[i]!;
    const repIdx = Math.max(
      sp.startIdx,
      Math.min(sp.endIdx - 1, Math.floor((sp.startIdx + sp.endIdx - 1) * 0.5)),
    );
    const detailScore = Math.min(0.28, (stats[repIdx]!.edgeMean / 18) * 0.28);
    const durationScore = Math.min(0.18, Math.min(seg.durationSec, 4.0) / 4.0 * 0.18);
    const score =
      seg.activityScore * 0.42 +
      kindHeroWeight[seg.eventKind] +
      detailScore +
      durationScore;
    if (score > bestHeroScore) {
      bestHeroScore = score;
      bestHeroSegment = seg;
    }
  }

  let heroSegmentIndex = 0;
  if (bestHeroSegment) {
    bestHeroSegment.isHeroMoment = true;
    heroSegmentIndex = bestHeroSegment.index;
  }

  const recommendedPalette = buildRecommendedPalette(
    segments,
    cleanAccentCandidates.length > 0 ? cleanAccentCandidates : allAccentCandidates,
  );

  // Render optional debug heatmap storyboard PNG
  if (options.outHeatmapPath) {
    let selectedTiles = tileData;
    if (tileData.length > maxHeatmapTiles) {
      // Prioritize hero, OS artifacts, modal_popup, tap_control, then evenly spaced remainder
      const priority = new Set<number>();
      for (let i = 0; i < tileData.length; i++) {
        const seg = tileData[i]!.segment;
        if (
          seg.isHeroMoment ||
          seg.isOsArtifact ||
          seg.eventKind === "modal_popup" ||
          seg.eventKind === "tap_control"
        ) {
          priority.add(i);
        }
      }
      const stride = Math.max(1, Math.ceil(tileData.length / maxHeatmapTiles));
      for (let i = 0; i < tileData.length && priority.size < maxHeatmapTiles; i += stride) {
        priority.add(i);
      }
      const indices = [...priority].sort((a, b) => a - b).slice(0, maxHeatmapTiles);
      selectedTiles = indices.map((idx) => tileData[idx]!);
    }
    await renderDebugHeatmapStoryboardPng(
      options.outHeatmapPath,
      selectedTiles,
      sampleW,
      sampleH,
      heatmapCellWidth,
      {
        cleanStartSec,
        cleanEndSec,
        heroSegmentIndex,
        recommendedTheme: recommendedPalette.recommendedTheme,
        statusArtifacts: detectedStatusBarArtifacts,
      },
    );
  }

  return {
    media,
    sampleIntervalSec,
    sampledFrameCount: frames.length,
    gridCols,
    gridRows,
    cleanStartSec,
    cleanEndSec,
    heroSegmentIndex,
    recommendedPalette,
    detectedStatusBarArtifacts,
    segments,
    events,
    ...(options.outHeatmapPath ? { heatmapPath: options.outHeatmapPath } : {}),
  };
}
