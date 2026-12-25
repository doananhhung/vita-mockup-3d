import { execFile, spawn } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { createRequire } from "node:module";
import { inspectMedia, type MediaInfo } from "./media.js";
import { measureOverlayRectsAtTime, type PixelRect } from "./overlay.js";
import { computeReferenceScale } from "./presets.js";
import { projectSceneCheckpoints, renderPreview } from "./renderer.js";
import {
  normalizeScene,
  type AnySceneConfigInput,
  type NormalizedTimeline,
  type ResolvedShot,
  type SafeZonePresetId,
} from "./schema.js";

const execFileAsync = promisify(execFile);

interface VisualCanvasImage {
  width: number;
  height: number;
}

interface VisualCanvasContext2D {
  fillStyle: string;
  strokeStyle: string;
  lineWidth: number;
  font: string;
  textAlign: string;
  textBaseline: string;
  fillRect(x: number, y: number, w: number, h: number): void;
  strokeRect(x: number, y: number, w: number, h: number): void;
  beginPath(): void;
  moveTo(x: number, y: number): void;
  lineTo(x: number, y: number): void;
  stroke(): void;
  setLineDash(segments: number[]): void;
  fillText(text: string, x: number, y: number): void;
  drawImage(img: VisualCanvasImage, x: number, y: number, w: number, h: number): void;
  createImageData(w: number, h: number): { data: Uint8ClampedArray };
  putImageData(imgData: { data: Uint8ClampedArray }, x: number, y: number): void;
}

interface VisualCanvasInstance {
  getContext(type: "2d"): VisualCanvasContext2D;
  toBuffer(mime: "image/png"): Buffer;
}

interface VisualCanvasModule {
  createCanvas(w: number, h: number): VisualCanvasInstance;
  loadImage(src: string | Buffer): Promise<VisualCanvasImage>;
}

let cachedCanvas: VisualCanvasModule | null = null;

async function requireVisualCanvas(): Promise<VisualCanvasModule> {
  if (cachedCanvas) return cachedCanvas;
  const req = createRequire(import.meta.url);
  try {
    cachedCanvas = req("@napi-rs/canvas") as VisualCanvasModule;
    return cachedCanvas;
  } catch {
    const dyn = (await import("@napi-rs/canvas")) as unknown as VisualCanvasModule;
    cachedCanvas = dyn;
    return cachedCanvas;
  }
}

export interface ReferenceSceneSegment {
  index: number;
  startSec: number;
  endSec: number;
  durationSec: number;
  midSec: number;
  avgLuminance: number;
  mood: "dark" | "mid" | "light";
  dominantRgb: [number, number, number];
  accentRgb: [number, number, number];
}

export interface AnalyzeReferenceOptions {
  videoPath: string;
  outStoryboardPath?: string;
  sceneThreshold?: number;
  minShotSec?: number;
  maxScenes?: number;
  cellWidth?: number;
}

export interface AnalyzeReferenceReport {
  media: MediaInfo;
  detectedCutCount: number;
  overallMood: "dark" | "mid" | "light";
  scenes: ReferenceSceneSegment[];
  storyboardPath?: string;
}

export type AppSegmentRole = "hero_overview" | "macro_highlight" | "dof_insight" | "supporting";

export interface AppRecordingSegment {
  index: number;
  startSec: number;
  endSec: number;
  durationSec: number;
  midSec: number;
  avgLuminance: number;
  mood: "dark" | "mid" | "light";
  dominantRgb: [number, number, number];
  accentRgb: [number, number, number];
  activityScore: number;
  isHeroMoment: boolean;
  suggestedRole: AppSegmentRole;
}

export interface AppRecommendedPalette {
  mode: "dark" | "light" | "mixed";
  dominantRgb: [number, number, number];
  accentPalette: Array<[number, number, number]>;
  recommendedTheme: "midnight_dark" | "apple_light" | "fintech_ice";
}

export interface AnalyzeAppOptions {
  videoPath: string;
  outStoryboardPath?: string;
  sceneThreshold?: number;
  minShotSec?: number;
  maxScenes?: number;
  cellWidth?: number;
}

export interface AnalyzeAppReport {
  media: MediaInfo;
  detectedCutCount: number;
  heroSegmentIndex: number;
  recommendedPalette: AppRecommendedPalette;
  segments: AppRecordingSegment[];
  storyboardPath?: string;
}

export interface CompareVideosOptions {
  leftPath: string;
  rightPath: string;
  outputPath: string;
  timesSec?: number[];
  sampleCount?: number;
  cellWidth?: number;
  diffMask?: boolean;
  leftLabel?: string;
  rightLabel?: string;
}

export interface ComparePairMetrics {
  timeSec: number;
  ssim: number;
  meanColorDelta: number;
  changedPixelRatio: number;
}

export interface CompareVideosReport {
  outputPath: string;
  leftPath: string;
  rightPath: string;
  overallSsim: number;
  overallMeanColorDelta: number;
  overallChangedPixelRatio: number;
  pairs: ComparePairMetrics[];
}

export interface ProbeSceneOptions {
  scene: AnySceneConfigInput;
  outputPath: string;
  timeSec?: number;
  shotId?: string;
  grid?: boolean;
  boxes?: boolean;
  safeZone?: SafeZonePresetId;
  draft?: boolean;
}

export interface ProbeOverlaySummary {
  id: string;
  kind: string;
  rect: PixelRect;
  centerRatio: { x: number; y: number };
}

export interface ProbeSceneReport {
  outputPath: string;
  width: number;
  height: number;
  frameIndex: number;
  timeSec: number;
  shotId: string;
  deviceScreenBoxes: Array<{ deviceId: string; rect: PixelRect }>;
  activeOverlays: ProbeOverlaySummary[];
}

export type InvalidationLevel = "none" | "step3_only" | "step2" | "step1";

export interface SceneDiffShotEntry {
  shotId: string;
  change: "added" | "removed" | "modified";
  invalidation: InvalidationLevel;
  changedFields: string[];
  midpointSec: number;
}

export interface SceneDiffOverlayEntry {
  overlayId: string;
  change: "added" | "removed" | "modified";
  midpointSec: number;
}

export interface SceneDiffReport {
  minInvalidation: InvalidationLevel;
  globalChanges: string[];
  shots: SceneDiffShotEntry[];
  overlays: SceneDiffOverlayEntry[];
  recommendedCompareTimesSec: number[];
}

function extractFrameRgb24(videoPath: string, timeSec: number, width: number, height: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const safeT = Math.max(0, timeSec);
    const args = [
      "-v", "error", "-ss", safeT.toFixed(4), "-i", videoPath,
      "-frames:v", "1", "-vf", `scale=${width}:${height}:flags=lanczos,format=rgb24`,
      "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1",
    ];
    const proc = spawn("ffmpeg", args, { stdio: ["ignore", "pipe", "pipe"] });
    const chunks: Buffer[] = [];
    let stderr = "";
    proc.stdout.on("data", (d: Buffer) => chunks.push(d));
    proc.stderr.on("data", (d: Buffer) => (stderr += d.toString()));
    proc.on("error", reject);
    proc.on("close", (code) => {
      const expected = width * height * 3;
      const buf = Buffer.concat(chunks);
      if (code !== 0 || buf.byteLength < expected) {
        reject(new Error(`extractFrameRgb24 failed at t=${safeT.toFixed(2)}s (code=${code}, bytes=${buf.byteLength}/${expected}): ${stderr.trim()}`));
        return;
      }
      resolve(buf.subarray(0, expected));
    });
  });
}

function rgb24ToRgbaBuffer(rgb: Buffer, width: number, height: number): Uint8ClampedArray {
  const out = new Uint8ClampedArray(width * height * 4);
  const count = width * height;
  for (let i = 0; i < count; i++) {
    out[i * 4] = rgb[i * 3]!;
    out[i * 4 + 1] = rgb[i * 3 + 1]!;
    out[i * 4 + 2] = rgb[i * 3 + 2]!;
    out[i * 4 + 3] = 255;
  }
  return out;
}

function putRgb24OnCanvas(ctx: VisualCanvasContext2D, rgb: Buffer, x: number, y: number, width: number, height: number): void {
  const imgData = ctx.createImageData(width, height);
  imgData.data.set(rgb24ToRgbaBuffer(rgb, width, height));
  ctx.putImageData(imgData, x, y);
}

function analyzeFrameColorStats(rgb: Buffer, width: number, height: number): {
  avgLuminance: number;
  mood: "dark" | "mid" | "light";
  dominantRgb: [number, number, number];
  accentRgb: [number, number, number];
} {
  const count = width * height;
  const buckets = new Map<number, { count: number; r: number; g: number; b: number }>();
  let lumSum = 0;
  let bestSatScore = -1;
  let accent: [number, number, number] = [128, 128, 128];
  for (let i = 0; i < count; i++) {
    const r = rgb[i * 3]!;
    const g = rgb[i * 3 + 1]!;
    const b = rgb[i * 3 + 2]!;
    lumSum += (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
    const key = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4);
    const entry = buckets.get(key) ?? { count: 0, r: 0, g: 0, b: 0 };
    entry.count += 1;
    entry.r += r;
    entry.g += g;
    entry.b += b;
    buckets.set(key, entry);
    const maxC = Math.max(r, g, b);
    const minC = Math.min(r, g, b);
    const sat = maxC > 16 ? (maxC - minC) / maxC : 0;
    const score = sat * (maxC / 255);
    if (score > bestSatScore) {
      bestSatScore = score;
      accent = [r, g, b];
    }
  }
  let top = { count: 0, r: 128, g: 128, b: 128 };
  for (const entry of buckets.values()) {
    if (entry.count > top.count) top = entry;
  }
  const avgLum = Number((lumSum / Math.max(1, count)).toFixed(3));
  const mood = avgLum < 0.28 ? "dark" : avgLum > 0.65 ? "light" : "mid";
  const dom: [number, number, number] = top.count > 0
    ? [Math.round(top.r / top.count), Math.round(top.g / top.count), Math.round(top.b / top.count)]
    : [128, 128, 128];
  return { avgLuminance: avgLum, mood, dominantRgb: dom, accentRgb: accent };
}

async function detectSceneCutTimes(videoPath: string, threshold: number, minShotSec: number, durationSec: number): Promise<number[]> {
  const scdThr = Math.max(2, Math.min(80, threshold <= 1 ? threshold * 100 : threshold));
  const { stderr } = await execFileAsync(
    "ffmpeg",
    ["-v", "info", "-i", videoPath, "-vf", `scdet=threshold=${scdThr.toFixed(1)},metadata=mode=print`, "-f", "null", "-"],
    { maxBuffer: 16 * 1024 * 1024 },
  );
  const rawCuts: number[] = [];
  const regex = /lavfi\.scd\.time=([0-9]+(?:\.[0-9]+)?)/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(stderr)) !== null) {
    const t = Number(match[1]);
    if (Number.isFinite(t) && t > minShotSec && t < durationSec - minShotSec) {
      rawCuts.push(t);
    }
  }
  const deduped: number[] = [];
  for (const t of rawCuts.sort((a, b) => a - b)) {
    if (deduped.length === 0 || t - deduped[deduped.length - 1]! >= minShotSec) {
      deduped.push(Number(t.toFixed(3)));
    }
  }
  return deduped;
}

function buildSceneIntervals(cuts: number[], durationSec: number, maxScenes: number): Array<{ startSec: number; endSec: number }> {
  const safeDur = Math.max(0.1, durationSec);
  const pts = [0, ...cuts, safeDur];
  const base: Array<{ startSec: number; endSec: number }> = [];
  for (let i = 0; i < pts.length - 1; i++) {
    base.push({ startSec: Number(pts[i]!.toFixed(3)), endSec: Number(pts[i + 1]!.toFixed(3)) });
  }
  const maxSpan = Math.max(3.0, safeDur / Math.max(2, maxScenes));
  const split = [...base];
  while (split.length < maxScenes) {
    let longestIdx = -1;
    let longestDur = maxSpan;
    for (let i = 0; i < split.length; i++) {
      const dur = split[i]!.endSec - split[i]!.startSec;
      if (dur > longestDur) {
        longestDur = dur;
        longestIdx = i;
      }
    }
    if (longestIdx < 0) break;
    const target = split[longestIdx]!;
    const mid = Number(((target.startSec + target.endSec) * 0.5).toFixed(3));
    split.splice(longestIdx, 1, { startSec: target.startSec, endSec: mid }, { startSec: mid, endSec: target.endSec });
  }
  return split.slice(0, maxScenes);
}

async function renderReferenceStoryboardPng(
  outPath: string,
  frames: Array<{ seg: ReferenceSceneSegment; rgb: Buffer }>,
  cellW: number,
  cellH: number,
): Promise<void> {
  const mod = await requireVisualCanvas();
  const cols = Math.min(4, Math.max(1, frames.length));
  const rows = Math.ceil(frames.length / cols);
  const headerH = 34;
  const pad = 8;
  const tileW = cellW + pad;
  const tileH = cellH + headerH + pad;
  const canvas = mod.createCanvas(cols * tileW + pad, rows * tileH + pad);
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#111827";
  ctx.fillRect(0, 0, cols * tileW + pad, rows * tileH + pad);
  for (let i = 0; i < frames.length; i++) {
    const item = frames[i]!;
    const col = i % cols;
    const row = Math.floor(i / cols);
    const x = pad + col * tileW;
    const y = pad + row * tileH;
    ctx.fillStyle = "#1F2937";
    ctx.fillRect(x, y, cellW, headerH);
    ctx.fillStyle = "#F9FAFB";
    ctx.font = `700 13px Arial, sans-serif`;
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillText(`#${item.seg.index} ${item.seg.startSec.toFixed(2)}-${item.seg.endSec.toFixed(2)}s (${item.seg.mood})`, x + 8, y + headerH / 2);
    putRgb24OnCanvas(ctx, item.rgb, x, y + headerH, cellW, cellH);
  }
  await mkdir(path.dirname(path.resolve(outPath)), { recursive: true });
  await writeFile(outPath, canvas.toBuffer("image/png"));
}

/**
 * Analyzes a reference commercial video via FFmpeg `scdet` cut detection and per-scene
 * color/luminance profiling, optionally writing a timestamped storyboard PNG.
 */
export async function analyzeReferenceVideo(options: AnalyzeReferenceOptions): Promise<AnalyzeReferenceReport> {
  const media = await inspectMedia(options.videoPath);
  const threshold = options.sceneThreshold ?? 12;
  const minShotSec = options.minShotSec ?? 0.3;
  const maxScenes = Math.max(1, Math.min(32, options.maxScenes ?? 16));
  const cuts = await detectSceneCutTimes(options.videoPath, threshold, minShotSec, media.durationSec);
  const intervals = buildSceneIntervals(cuts, media.durationSec, maxScenes);
  const cellW = Math.max(80, Math.round((options.cellWidth ?? 240) / 2) * 2);
  const cellH = Math.max(80, Math.round((cellW * (media.height / Math.max(1, media.width))) / 2) * 2);
  const frames: Array<{ seg: ReferenceSceneSegment; rgb: Buffer }> = [];
  for (let i = 0; i < intervals.length; i++) {
    const iv = intervals[i]!;
    const midSec = Number(((iv.startSec + iv.endSec) * 0.5).toFixed(3));
    const rgb = await extractFrameRgb24(options.videoPath, midSec, cellW, cellH);
    const stats = analyzeFrameColorStats(rgb, cellW, cellH);
    frames.push({
      seg: {
        index: i + 1,
        startSec: iv.startSec,
        endSec: iv.endSec,
        durationSec: Number((iv.endSec - iv.startSec).toFixed(3)),
        midSec,
        ...stats,
      },
      rgb,
    });
  }
  if (options.outStoryboardPath) {
    await renderReferenceStoryboardPng(options.outStoryboardPath, frames, cellW, cellH);
  }
  const avgLum = frames.reduce((acc, f) => acc + f.seg.avgLuminance, 0) / Math.max(1, frames.length);
  const overallMood = avgLum < 0.28 ? "dark" : avgLum > 0.65 ? "light" : "mid";
  return {
    media,
    detectedCutCount: cuts.length,
    overallMood,
    scenes: frames.map((f) => f.seg),
    ...(options.outStoryboardPath ? { storyboardPath: options.outStoryboardPath } : {}),
  };
}

function extractClusterWeightedAccents(
  rgb: Buffer,
  width: number,
  height: number,
): Array<{ rgb: [number, number, number]; score: number }> {
  const totalPx = width * height;
  const minCount = Math.max(8, Math.floor(totalPx * 0.0008));
  const buckets = new Map<number, { count: number; r: number; g: number; b: number; satSum: number }>();
  for (let i = 0; i < totalPx; i++) {
    const r = rgb[i * 3]!;
    const g = rgb[i * 3 + 1]!;
    const b = rgb[i * 3 + 2]!;
    const maxC = Math.max(r, g, b);
    const minC = Math.min(r, g, b);
    if (maxC < 80) continue;
    const sat = (maxC - minC) / maxC;
    if (sat < 0.25) continue;
    const key = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4);
    const entry = buckets.get(key) ?? { count: 0, r: 0, g: 0, b: 0, satSum: 0 };
    entry.count += 1;
    entry.r += r;
    entry.g += g;
    entry.b += b;
    entry.satSum += sat;
    buckets.set(key, entry);
  }
  const ranked: Array<{ rgb: [number, number, number]; score: number }> = [];
  for (const entry of buckets.values()) {
    if (entry.count < minCount) continue;
    const avgSat = entry.satSum / entry.count;
    ranked.push({
      rgb: [
        Math.round(entry.r / entry.count),
        Math.round(entry.g / entry.count),
        Math.round(entry.b / entry.count),
      ],
      score: avgSat * Math.sqrt(entry.count),
    });
  }
  ranked.sort((a, b) => b.score - a.score);
  return ranked;
}

function rgbDistance(a: [number, number, number], b: [number, number, number]): number {
  const dr = a[0] - b[0];
  const dg = a[1] - b[1];
  const db = a[2] - b[2];
  return Math.sqrt(dr * dr + dg * dg + db * db);
}

function buildAppRecommendedPalette(
  segments: readonly AppRecordingSegment[],
  accentCandidates: Array<{ rgb: [number, number, number]; score: number }>,
): AppRecommendedPalette {
  const darkCount = segments.filter((s) => s.mood === "dark").length;
  const lightCount = segments.filter((s) => s.mood === "light").length;
  const mode: "dark" | "light" | "mixed" =
    darkCount > segments.length * 0.6 ? "dark" : lightCount > segments.length * 0.6 ? "light" : "mixed";

  const avgDom: [number, number, number] = segments.length > 0
    ? [
        Math.round(segments.reduce((acc, s) => acc + s.dominantRgb[0], 0) / segments.length),
        Math.round(segments.reduce((acc, s) => acc + s.dominantRgb[1], 0) / segments.length),
        Math.round(segments.reduce((acc, s) => acc + s.dominantRgb[2], 0) / segments.length),
      ]
    : [12, 16, 28];

  const sortedCandidates = [...accentCandidates].sort((a, b) => b.score - a.score);
  const accentPalette: Array<[number, number, number]> = [];
  for (const cand of sortedCandidates) {
    if (accentPalette.length >= 4) break;
    if (accentPalette.every((existing) => rgbDistance(existing, cand.rgb) >= 52)) {
      accentPalette.push(cand.rgb);
    }
  }
  if (accentPalette.length === 0 && segments.length > 0) {
    accentPalette.push([...segments[0]!.accentRgb]);
  }

  let recommendedTheme: "midnight_dark" | "apple_light" | "fintech_ice" = "apple_light";
  if (mode === "dark") {
    recommendedTheme = "midnight_dark";
  } else {
    const primaryAccent = accentPalette[0];
    const isCoolBlueTeal = primaryAccent ? primaryAccent[2] > primaryAccent[0] + 20 : false;
    recommendedTheme = isCoolBlueTeal ? "fintech_ice" : "apple_light";
  }

  return { mode, dominantRgb: avgDom, accentPalette, recommendedTheme };
}

function rgbCss(rgb: [number, number, number]): string {
  return `rgb(${rgb[0]}, ${rgb[1]}, ${rgb[2]})`;
}

async function renderAppStoryboardPng(
  outPath: string,
  frames: Array<{ seg: AppRecordingSegment; rgb: Buffer }>,
  cellW: number,
  cellH: number,
): Promise<void> {
  const mod = await requireVisualCanvas();
  const cols = Math.min(4, Math.max(1, frames.length));
  const rows = Math.ceil(frames.length / cols);
  const headerH = 48;
  const pad = 8;
  const tileW = cellW + pad;
  const tileH = cellH + headerH + pad;
  const canvas = mod.createCanvas(cols * tileW + pad, rows * tileH + pad);
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#0B1120";
  ctx.fillRect(0, 0, cols * tileW + pad, rows * tileH + pad);
  for (let i = 0; i < frames.length; i++) {
    const item = frames[i]!;
    const col = i % cols;
    const row = Math.floor(i / cols);
    const x = pad + col * tileW;
    const y = pad + row * tileH;
    ctx.fillStyle = item.seg.isHeroMoment ? "#1E3A5F" : "#1F2937";
    ctx.fillRect(x, y, cellW, headerH);
    ctx.fillStyle = "#F9FAFB";
    ctx.font = "700 11px Arial, sans-serif";
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillText(`#${item.seg.index} ${item.seg.startSec.toFixed(1)}-${item.seg.endSec.toFixed(1)}s | act=${item.seg.activityScore.toFixed(2)}`, x + 6, y + 14);
    ctx.fillStyle = item.seg.isHeroMoment ? "#5EEAD4" : "#CBD5E1";
    ctx.font = "600 11px Arial, sans-serif";
    ctx.fillText(item.seg.suggestedRole.toUpperCase(), x + 6, y + 34);
    const swatchSize = 12;
    const swX = x + cellW - swatchSize * 2 - 10;
    ctx.fillStyle = rgbCss(item.seg.dominantRgb);
    ctx.fillRect(swX, y + 28, swatchSize, swatchSize);
    ctx.strokeStyle = "rgba(255,255,255,0.45)";
    ctx.lineWidth = 1;
    ctx.strokeRect(swX, y + 28, swatchSize, swatchSize);
    ctx.fillStyle = rgbCss(item.seg.accentRgb);
    ctx.fillRect(swX + swatchSize + 4, y + 28, swatchSize, swatchSize);
    ctx.strokeRect(swX + swatchSize + 4, y + 28, swatchSize, swatchSize);
    putRgb24OnCanvas(ctx, item.rgb, x, y + headerH, cellW, cellH);
  }
  await mkdir(path.dirname(path.resolve(outPath)), { recursive: true });
  await writeFile(outPath, canvas.toBuffer("image/png"));
}

/**
 * Dissects an app screen recording into functional segments, ranks visual activity (`activityScore`)
 * to identify the strongest hero moment for macro/3D emphasis, extracts cluster-weighted accent
 * colors harmonized with the UI, and optionally writes an annotated storyboard PNG.
 */
export async function analyzeAppRecording(options: AnalyzeAppOptions): Promise<AnalyzeAppReport> {
  const media = await inspectMedia(options.videoPath);
  const threshold = options.sceneThreshold ?? 8;
  const minShotSec = options.minShotSec ?? 0.6;
  const maxScenes = Math.max(1, Math.min(24, options.maxScenes ?? 12));
  const cuts = await detectSceneCutTimes(options.videoPath, threshold, minShotSec, media.durationSec);
  let intervals = buildSceneIntervals(cuts, media.durationSec, maxScenes);
  if (cuts.length === 0 && media.durationSec >= 4.0) {
    const targetCount = Math.min(maxScenes, Math.max(2, Math.round(media.durationSec / 3.5)));
    const span = media.durationSec / targetCount;
    intervals = Array.from({ length: targetCount }, (_, i) => ({
      startSec: Number((i * span).toFixed(3)),
      endSec: Number((i === targetCount - 1 ? media.durationSec : (i + 1) * span).toFixed(3)),
    }));
  }
  const cellW = Math.max(80, Math.round((options.cellWidth ?? 200) / 2) * 2);
  const cellH = Math.max(80, Math.round((cellW * (media.height / Math.max(1, media.width))) / 2) * 2);
  const maxSampleSec = Math.max(0.05, media.durationSec - 0.04);
  const clampT = (t: number): number => Number(Math.max(0, Math.min(maxSampleSec, t)).toFixed(3));

  const accentCandidates: Array<{ rgb: [number, number, number]; score: number }> = [];
  const frames: Array<{ seg: AppRecordingSegment; rgb: Buffer }> = [];

  for (let i = 0; i < intervals.length; i++) {
    const iv = intervals[i]!;
    const span = Math.max(0.05, iv.endSec - iv.startSec);
    const tA = clampT(iv.startSec + span * 0.15);
    const tMid = clampT(iv.startSec + span * 0.50);
    const tB = clampT(iv.startSec + span * 0.85);
    const [rgbA, rgbMid, rgbB] = await Promise.all([
      extractFrameRgb24(options.videoPath, tA, cellW, cellH),
      extractFrameRgb24(options.videoPath, tMid, cellW, cellH),
      extractFrameRgb24(options.videoPath, tB, cellW, cellH),
    ]);
    const diffAM = computeFrameDiffMetrics(rgbA, rgbMid, cellW, cellH, false);
    const diffMB = computeFrameDiffMetrics(rgbMid, rgbB, cellW, cellH, false);
    const avgChanged = (diffAM.changedPixelRatio + diffMB.changedPixelRatio) * 0.5;
    const avgDelta = (diffAM.meanColorDelta + diffMB.meanColorDelta) * 0.5;
    const activityScore = Number(
      Math.max(0, Math.min(1, avgChanged * 0.65 + Math.min(1, avgDelta / 80) * 0.35)).toFixed(3),
    );
    const stats = analyzeFrameColorStats(rgbMid, cellW, cellH);
    const weightedAccents = extractClusterWeightedAccents(rgbMid, cellW, cellH);
    accentCandidates.push(...weightedAccents.slice(0, 6));
    const bestAccent: [number, number, number] = weightedAccents[0]?.rgb ?? stats.accentRgb;
    frames.push({
      seg: {
        index: i + 1,
        startSec: iv.startSec,
        endSec: iv.endSec,
        durationSec: Number((iv.endSec - iv.startSec).toFixed(3)),
        midSec: tMid,
        avgLuminance: stats.avgLuminance,
        mood: stats.mood,
        dominantRgb: stats.dominantRgb,
        accentRgb: bestAccent,
        activityScore,
        isHeroMoment: false,
        suggestedRole: "supporting",
      },
      rgb: rgbMid,
    });
  }

  const rankedByActivity = frames
    .map((f) => f.seg)
    .sort((a, b) => (b.activityScore !== a.activityScore ? b.activityScore - a.activityScore : b.durationSec - a.durationSec));
  const heroSeg = rankedByActivity[0];
  const heroSegmentIndex = heroSeg?.index ?? 1;
  if (heroSeg) {
    heroSeg.isHeroMoment = true;
    heroSeg.suggestedRole = "macro_highlight";
  }
  const overviewSeg = frames.find((f) => f.seg.index !== heroSegmentIndex)?.seg;
  if (overviewSeg) overviewSeg.suggestedRole = "hero_overview";
  const dofSeg = rankedByActivity.find(
    (s) => s.index !== heroSegmentIndex && s.index !== overviewSeg?.index,
  );
  if (dofSeg) dofSeg.suggestedRole = "dof_insight";

  if (options.outStoryboardPath) {
    await renderAppStoryboardPng(options.outStoryboardPath, frames, cellW, cellH);
  }
  const segments = frames.map((f) => f.seg);
  const recommendedPalette = buildAppRecommendedPalette(segments, accentCandidates);
  return {
    media,
    detectedCutCount: cuts.length,
    heroSegmentIndex,
    recommendedPalette,
    segments,
    ...(options.outStoryboardPath ? { storyboardPath: options.outStoryboardPath } : {}),
  };
}

/**
 * Pure pixel-level structural similarity (`SSIM`), mean RGB distance, changed-pixel ratio,
 * and optional amplified diff heatmap buffer between two same-sized RGB24 buffers.
 */
export function computeFrameDiffMetrics(
  rgbA: Uint8Array,
  rgbB: Uint8Array,
  width: number,
  height: number,
  buildDiffRgb = false,
): { ssim: number; meanColorDelta: number; changedPixelRatio: number; diffRgb?: Buffer } {
  const count = width * height;
  if (rgbA.byteLength !== count * 3 || rgbB.byteLength !== count * 3) {
    throw new Error(`computeFrameDiffMetrics buffer mismatch: A=${rgbA.byteLength}, B=${rgbB.byteLength}, expected=${count * 3}`);
  }
  let sumA = 0;
  let sumB = 0;
  let distSum = 0;
  let changed = 0;
  const lumA = new Float32Array(count);
  const lumB = new Float32Array(count);
  const diffRgb = buildDiffRgb ? Buffer.allocUnsafe(count * 3) : undefined;
  for (let i = 0; i < count; i++) {
    const o = i * 3;
    const dr = rgbA[o]! - rgbB[o]!;
    const dg = rgbA[o + 1]! - rgbB[o + 1]!;
    const db = rgbA[o + 2]! - rgbB[o + 2]!;
    const dist = Math.sqrt(dr * dr + dg * dg + db * db);
    distSum += dist;
    if (dist > 24) changed += 1;
    const la = 0.2126 * rgbA[o]! + 0.7152 * rgbA[o + 1]! + 0.0722 * rgbA[o + 2]!;
    const lb = 0.2126 * rgbB[o]! + 0.7152 * rgbB[o + 1]! + 0.0722 * rgbB[o + 2]!;
    lumA[i] = la;
    lumB[i] = lb;
    sumA += la;
    sumB += lb;
    if (diffRgb) {
      const mag = Math.min(255, Math.round(dist * 2.2));
      diffRgb[o] = mag;
      diffRgb[o + 1] = Math.round(mag * 0.35);
      diffRgb[o + 2] = Math.min(255, Math.round(mag * 0.9));
    }
  }
  const muA = sumA / Math.max(1, count);
  const muB = sumB / Math.max(1, count);
  let varA = 0;
  let varB = 0;
  let cov = 0;
  for (let i = 0; i < count; i++) {
    const da = lumA[i]! - muA;
    const db = lumB[i]! - muB;
    varA += da * da;
    varB += db * db;
    cov += da * db;
  }
  varA /= Math.max(1, count);
  varB /= Math.max(1, count);
  cov /= Math.max(1, count);
  const c1 = (0.01 * 255) ** 2;
  const c2 = (0.03 * 255) ** 2;
  const rawSsim = ((2 * muA * muB + c1) * (2 * cov + c2)) / ((muA * muA + muB * muB + c1) * (varA + varB + c2));
  return {
    ssim: Number(Math.max(0, Math.min(1, rawSsim)).toFixed(4)),
    meanColorDelta: Number((distSum / Math.max(1, count)).toFixed(2)),
    changedPixelRatio: Number((changed / Math.max(1, count)).toFixed(4)),
    ...(diffRgb ? { diffRgb } : {}),
  };
}

function resolveCompareTimestamps(durA: number, durB: number, explicit?: number[], sampleCount = 6): number[] {
  const maxT = Math.max(0.05, Math.min(durA, durB) - 0.04);
  if (explicit && explicit.length > 0) {
    return explicit.map((t) => Number(Math.max(0, Math.min(maxT, t)).toFixed(3)));
  }
  const n = Math.max(1, Math.min(16, sampleCount));
  if (n === 1) return [Number((maxT * 0.5).toFixed(3))];
  return Array.from({ length: n }, (_, i) => Number((maxT * (0.05 + (0.9 * i) / (n - 1))).toFixed(3)));
}

/**
 * Extracts synchronized frames from two videos (`leftPath` vs `rightPath`), computes SSIM and
 * color-delta metrics at each timestamp, and renders a labeled side-by-side comparison grid PNG.
 */
export async function compareVideos(options: CompareVideosOptions): Promise<CompareVideosReport> {
  const [infoA, infoB] = await Promise.all([inspectMedia(options.leftPath), inspectMedia(options.rightPath)]);
  const times = resolveCompareTimestamps(infoA.durationSec, infoB.durationSec, options.timesSec, options.sampleCount ?? 6);
  const cellW = Math.max(120, Math.round((options.cellWidth ?? 280) / 2) * 2);
  const cellH = Math.max(120, Math.round((cellW * (infoA.height / Math.max(1, infoA.width))) / 2) * 2);
  const withDiff = Boolean(options.diffMask);
  const panes = withDiff ? 3 : 2;
  const gap = 4;
  const headerH = 36;
  const tileW = cellW * panes + gap * (panes - 1);
  const tileH = cellH + headerH;
  const cols = Math.min(withDiff ? 2 : 3, times.length);
  const rows = Math.ceil(times.length / cols);
  const pad = 10;
  const mod = await requireVisualCanvas();
  const canvas = mod.createCanvas(cols * (tileW + pad) + pad, rows * (tileH + pad) + pad);
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#0F172A";
  ctx.fillRect(0, 0, cols * (tileW + pad) + pad, rows * (tileH + pad) + pad);

  const pairs: ComparePairMetrics[] = [];
  const leftTag = options.leftLabel ?? "A";
  const rightTag = options.rightLabel ?? "B";
  for (let i = 0; i < times.length; i++) {
    const t = times[i]!;
    const [rgbA, rgbB] = await Promise.all([
      extractFrameRgb24(options.leftPath, t, cellW, cellH),
      extractFrameRgb24(options.rightPath, t, cellW, cellH),
    ]);
    const metrics = computeFrameDiffMetrics(rgbA, rgbB, cellW, cellH, withDiff);
    pairs.push({ timeSec: t, ssim: metrics.ssim, meanColorDelta: metrics.meanColorDelta, changedPixelRatio: metrics.changedPixelRatio });
    const x = pad + (i % cols) * (tileW + pad);
    const y = pad + Math.floor(i / cols) * (tileH + pad);
    ctx.fillStyle = "#1E293B";
    ctx.fillRect(x, y, tileW, headerH);
    ctx.fillStyle = "#F8FAFC";
    ctx.font = `700 13px Arial, sans-serif`;
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillText(`t=${t.toFixed(2)}s | ${leftTag} vs ${rightTag} | SSIM ${metrics.ssim.toFixed(3)} | dRGB ${metrics.meanColorDelta.toFixed(1)}`, x + 8, y + headerH / 2);
    putRgb24OnCanvas(ctx, rgbA, x, y + headerH, cellW, cellH);
    putRgb24OnCanvas(ctx, rgbB, x + cellW + gap, y + headerH, cellW, cellH);
    if (withDiff && metrics.diffRgb) {
      putRgb24OnCanvas(ctx, metrics.diffRgb, x + (cellW + gap) * 2, y + headerH, cellW, cellH);
    }
  }
  await mkdir(path.dirname(path.resolve(options.outputPath)), { recursive: true });
  await writeFile(options.outputPath, canvas.toBuffer("image/png"));
  const n = Math.max(1, pairs.length);
  return {
    outputPath: options.outputPath,
    leftPath: options.leftPath,
    rightPath: options.rightPath,
    overallSsim: Number((pairs.reduce((a, p) => a + p.ssim, 0) / n).toFixed(4)),
    overallMeanColorDelta: Number((pairs.reduce((a, p) => a + p.meanColorDelta, 0) / n).toFixed(2)),
    overallChangedPixelRatio: Number((pairs.reduce((a, p) => a + p.changedPixelRatio, 0) / n).toFixed(4)),
    pairs,
  };
}

function drawProbeDiagnostics(
  ctx: VisualCanvasContext2D,
  width: number,
  height: number,
  drawGrid: boolean,
  drawBoxes: boolean,
  screenBoxes: Array<{ deviceId: string; rect: PixelRect }>,
  overlays: ProbeOverlaySummary[],
): void {
  const scale = Math.max(0.4, computeReferenceScale(width, height));
  if (drawGrid) {
    ctx.strokeStyle = "rgba(255, 255, 255, 0.24)";
    ctx.lineWidth = Math.max(1, Math.round(1.5 * scale));
    ctx.setLineDash([Math.round(6 * scale), Math.round(6 * scale)]);
    ctx.font = `700 ${Math.max(11, Math.round(18 * scale))}px Arial, sans-serif`;
    ctx.fillStyle = "rgba(255, 255, 255, 0.85)";
    for (let step = 1; step <= 9; step++) {
      const ratio = step / 10;
      const gx = Math.round(width * ratio);
      const gy = Math.round(height * ratio);
      ctx.beginPath();
      ctx.moveTo(gx, 0);
      ctx.lineTo(gx, height);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(0, gy);
      ctx.lineTo(width, gy);
      ctx.stroke();
      ctx.textAlign = "center";
      ctx.textBaseline = "top";
      ctx.fillText(ratio.toFixed(1), gx, Math.round(6 * scale));
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      ctx.fillText(ratio.toFixed(1), Math.round(6 * scale), gy);
    }
  }
  if (!drawBoxes) return;
  ctx.setLineDash([Math.round(8 * scale), Math.round(5 * scale)]);
  ctx.lineWidth = Math.max(2, Math.round(2.5 * scale));
  ctx.font = `700 ${Math.max(11, Math.round(18 * scale))}px Arial, sans-serif`;
  ctx.textAlign = "left";
  ctx.textBaseline = "bottom";
  for (const sb of screenBoxes) {
    ctx.strokeStyle = "rgba(56, 189, 248, 0.92)";
    ctx.strokeRect(sb.rect.x, sb.rect.y, sb.rect.width, sb.rect.height);
    ctx.fillStyle = "rgba(56, 189, 248, 0.95)";
    ctx.fillText(`screen:${sb.deviceId}`, sb.rect.x + 4, Math.max(20, sb.rect.y - 4));
  }
  for (const ov of overlays) {
    ctx.strokeStyle = "rgba(251, 191, 36, 0.95)";
    ctx.strokeRect(ov.rect.x, ov.rect.y, ov.rect.width, ov.rect.height);
    ctx.fillStyle = "rgba(251, 191, 36, 0.98)";
    ctx.fillText(`${ov.id} (${ov.centerRatio.x.toFixed(2)},${ov.centerRatio.y.toFixed(2)})`, ov.rect.x + 4, Math.max(20, ov.rect.y - 4));
  }
}

function resolveProbeTarget(timeline: NormalizedTimeline, shotId?: string, timeSec?: number): { shot: ResolvedShot; frameIndex: number; timeSec: number } {
  if (shotId) {
    const shot = timeline.shots.find((s) => s.id === shotId);
    if (!shot) {
      throw new Error(`Unknown shotId "${shotId}". Valid shots: ${timeline.shots.map((s) => s.id).join(", ")}`);
    }
    const localOffset = timeSec !== undefined ? Math.round(timeSec * timeline.fps) : Math.floor(shot.frameCount * 0.5);
    const frameIndex = Math.max(shot.outputStartFrame, Math.min(timeline.outputTotalFrames - 1, shot.outputStartFrame + localOffset));
    return { shot, frameIndex, timeSec: Number((frameIndex / timeline.fps).toFixed(3)) };
  }
  const targetSec = timeSec ?? timeline.outputDurationSec * 0.5;
  const frameIndex = Math.max(0, Math.min(timeline.outputTotalFrames - 1, Math.round(targetSec * timeline.fps)));
  const shot = timeline.shots.find((s) => frameIndex >= s.outputStartFrame && frameIndex < s.outputStartFrame + s.frameCount) ?? timeline.shots[timeline.shots.length - 1]!;
  return { shot, frameIndex, timeSec: Number((frameIndex / timeline.fps).toFixed(3)) };
}

/**
 * Renders a single scene frame at `timeSec` or `shotId` and optionally overlays a normalized
 * `0.1-0.9` coordinate grid and exact overlay/screen bounding boxes for fast visual debugging.
 */
export async function probeSceneFrame(options: ProbeSceneOptions): Promise<ProbeSceneReport> {
  const timeline = normalizeScene(options.scene);
  const { shot, frameIndex, timeSec } = resolveProbeTarget(timeline, options.shotId, options.timeSec);
  const preview = await renderPreview({
    scene: options.scene,
    outputPath: options.outputPath,
    frameIndex,
    transparent: false,
    ...(options.draft !== undefined ? { draft: options.draft } : {}),
    ...(options.safeZone ? { safeZone: options.safeZone } : {}),
  });
  const placements = await measureOverlayRectsAtTime({
    width: preview.width,
    height: preview.height,
    overlays: timeline.overlays,
    timeSec,
  });
  const activeOverlays: ProbeOverlaySummary[] = placements.map((p) => ({
    id: p.overlay.id,
    kind: p.overlay.kind,
    rect: p.rect,
    centerRatio: {
      x: Number(((p.rect.x + p.rect.width * 0.5) / Math.max(1, preview.width)).toFixed(3)),
      y: Number(((p.rect.y + p.rect.height * 0.5) / Math.max(1, preview.height)).toFixed(3)),
    },
  }));
  const scaleX = preview.width / timeline.resolution.width;
  const scaleY = preview.height / timeline.resolution.height;
  const checkpoints = await projectSceneCheckpoints(timeline);
  const deviceScreenBoxes: Array<{ deviceId: string; rect: PixelRect }> = [];
  const seenDev = new Set<string>();
  for (const cp of checkpoints.filter((c) => c.shotId === shot.id && c.screenVisible)) {
    const devKey = cp.deviceLayerId ?? "primary";
    if (seenDev.has(devKey)) continue;
    seenDev.add(devKey);
    deviceScreenBoxes.push({
      deviceId: devKey,
      rect: {
        x: Math.round(cp.screenBbox.x * scaleX),
        y: Math.round(cp.screenBbox.y * scaleY),
        width: Math.round(cp.screenBbox.width * scaleX),
        height: Math.round(cp.screenBbox.height * scaleY),
      },
    });
  }
  const drawGrid = options.grid ?? true;
  const drawBoxes = options.boxes ?? true;
  if (drawGrid || drawBoxes) {
    const mod = await requireVisualCanvas();
    const baseImg = await mod.loadImage(options.outputPath);
    const canvas = mod.createCanvas(preview.width, preview.height);
    const ctx = canvas.getContext("2d");
    ctx.drawImage(baseImg, 0, 0, preview.width, preview.height);
    drawProbeDiagnostics(ctx, preview.width, preview.height, drawGrid, drawBoxes, deviceScreenBoxes, activeOverlays);
    await writeFile(options.outputPath, canvas.toBuffer("image/png"));
  }
  return {
    outputPath: options.outputPath,
    width: preview.width,
    height: preview.height,
    frameIndex,
    timeSec,
    shotId: shot.id,
    deviceScreenBoxes,
    activeOverlays,
  };
}

const INVALIDATION_RANK: Readonly<Record<InvalidationLevel, number>> = {
  none: 0,
  step3_only: 1,
  step2: 2,
  step1: 3,
};

function maxInvalidation(a: InvalidationLevel, b: InvalidationLevel): InvalidationLevel {
  return INVALIDATION_RANK[a] >= INVALIDATION_RANK[b] ? a : b;
}

function classifyShotModification(a: ResolvedShot, b: ResolvedShot): { invalidation: InvalidationLevel; changedFields: string[] } {
  const fields: string[] = [];
  let inv: InvalidationLevel = "none";
  const eq = (x: unknown, y: unknown) => JSON.stringify(x) === JSON.stringify(y);
  const step1A = { kind: a.kind, dur: a.durationSec, devs: a.devices.map((d) => ({ id: d.id, dev: d.deviceId, z: d.zIndex, fr: d.framing, vp: d.viewport, m: d.motion, l: d.lighting, s: d.shadow, f: d.focusRect })) };
  const step1B = { kind: b.kind, dur: b.durationSec, devs: b.devices.map((d) => ({ id: d.id, dev: d.deviceId, z: d.zIndex, fr: d.framing, vp: d.viewport, m: d.motion, l: d.lighting, s: d.shadow, f: d.focusRect })) };
  if (!eq(step1A, step1B)) {
    fields.push("step1_3d_geometry_or_lighting");
    inv = maxInvalidation(inv, "step1");
  }
  const step2A = { bg: a.background, orbs: a.backgroundOrbs, devs: a.devices.map((d) => ({ seg: d.screenSegment, g: d.glassReflectionIntensity, bl: d.blurKeyframes, op: d.opacityKeyframes })) };
  const step2B = { bg: b.background, orbs: b.backgroundOrbs, devs: b.devices.map((d) => ({ seg: d.screenSegment, g: d.glassReflectionIntensity, bl: d.blurKeyframes, op: d.opacityKeyframes })) };
  if (!eq(step2A, step2B)) {
    fields.push("step2_screen_bg_or_dof");
    inv = maxInvalidation(inv, "step2");
  }
  if (!eq(a.transitionIn, b.transitionIn)) {
    fields.push("transitionIn");
    inv = maxInvalidation(inv, "step3_only");
  }
  return { invalidation: inv, changedFields: fields };
}

function diffGlobalSettings(before: NormalizedTimeline, after: NormalizedTimeline): { globalChanges: string[]; invalidation: InvalidationLevel } {
  const globalChanges: string[] = [];
  let inv: InvalidationLevel = "none";
  const eq = (x: unknown, y: unknown) => JSON.stringify(x) === JSON.stringify(y);
  if (!eq(before.resolution, after.resolution) || before.fps !== after.fps || before.deviceId !== after.deviceId) {
    globalChanges.push("resolution_fps_or_device");
    inv = "step1";
  }
  if (!eq(before.edgeScrims, after.edgeScrims)) {
    globalChanges.push("edgeScrims");
    inv = maxInvalidation(inv, "step3_only");
  }
  if (!eq(before.audio, after.audio)) {
    globalChanges.push("audio");
    inv = maxInvalidation(inv, "step3_only");
  }
  if (before.safeZone !== after.safeZone || before.typographyPreset !== after.typographyPreset) {
    globalChanges.push("safeZone_or_typographyPreset");
    inv = maxInvalidation(inv, "step3_only");
  }
  return { globalChanges, invalidation: inv };
}

/**
 * Compares two scene versions (`before` vs `after`), reports exact shot/overlay diffs,
 * classifies minimal 3-step pipeline invalidation, and recommends target compare timestamps.
 */
export function diffScenes(beforeInput: AnySceneConfigInput, afterInput: AnySceneConfigInput): SceneDiffReport {
  const before = normalizeScene(beforeInput);
  const after = normalizeScene(afterInput);
  const globalDiff = diffGlobalSettings(before, after);
  let minInv = globalDiff.invalidation;
  const beforeShots = new Map(before.shots.map((s) => [s.id, s]));
  const afterShots = new Map(after.shots.map((s) => [s.id, s]));
  const shots: SceneDiffShotEntry[] = [];
  const rawTimes: number[] = [];

  for (const s of after.shots) {
    const mid = Number(((s.outputStartFrame + s.frameCount * 0.5) / after.fps).toFixed(2));
    const prev = beforeShots.get(s.id);
    if (!prev) {
      shots.push({ shotId: s.id, change: "added", invalidation: s.kind === "graphic" ? "step2" : "step1", changedFields: ["added"], midpointSec: mid });
      minInv = maxInvalidation(minInv, s.kind === "graphic" ? "step2" : "step1");
      rawTimes.push(mid);
      continue;
    }
    const mod = classifyShotModification(prev, s);
    if (mod.invalidation !== "none") {
      shots.push({ shotId: s.id, change: "modified", invalidation: mod.invalidation, changedFields: mod.changedFields, midpointSec: mid });
      minInv = maxInvalidation(minInv, mod.invalidation);
      rawTimes.push(mid);
    }
  }
  for (const s of before.shots) {
    if (!afterShots.has(s.id)) {
      const mid = Number(((s.outputStartFrame + s.frameCount * 0.5) / before.fps).toFixed(2));
      shots.push({ shotId: s.id, change: "removed", invalidation: "step2", changedFields: ["removed"], midpointSec: mid });
      minInv = maxInvalidation(minInv, "step2");
      rawTimes.push(mid);
    }
  }
  const beforeOv = new Map(before.overlays.map((o) => [o.id, o]));
  const afterOv = new Map(after.overlays.map((o) => [o.id, o]));
  const overlays: SceneDiffOverlayEntry[] = [];
  for (const o of after.overlays) {
    const mid = Number(((o.startSec + o.endSec) * 0.5).toFixed(2));
    const prev = beforeOv.get(o.id);
    if (!prev) {
      overlays.push({ overlayId: o.id, change: "added", midpointSec: mid });
      minInv = maxInvalidation(minInv, "step3_only");
      rawTimes.push(mid);
    } else if (JSON.stringify(prev) !== JSON.stringify(o)) {
      overlays.push({ overlayId: o.id, change: "modified", midpointSec: mid });
      minInv = maxInvalidation(minInv, "step3_only");
      rawTimes.push(mid);
    }
  }
  for (const o of before.overlays) {
    if (!afterOv.has(o.id)) {
      const mid = Number(((o.startSec + o.endSec) * 0.5).toFixed(2));
      overlays.push({ overlayId: o.id, change: "removed", midpointSec: mid });
      minInv = maxInvalidation(minInv, "step3_only");
      rawTimes.push(mid);
    }
  }
  const dedupedTimes: number[] = [];
  for (const t of rawTimes.sort((a, b) => a - b)) {
    if (dedupedTimes.length === 0 || t - dedupedTimes[dedupedTimes.length - 1]! >= 0.35) {
      dedupedTimes.push(t);
    }
  }
  return {
    minInvalidation: minInv,
    globalChanges: globalDiff.globalChanges,
    shots,
    overlays,
    recommendedCompareTimesSec: dedupedTimes.slice(0, 12),
  };
}
