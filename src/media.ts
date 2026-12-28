import { execFile, spawn, type ChildProcess } from "node:child_process";
import { access, mkdir } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import type { FootageGradeConfig } from "./schema.js";

const execFileAsync = promisify(execFile);

const ffprobeStreamSchema = z.object({
  codec_type: z.string(),
  codec_name: z.string().optional(),
  width: z.number().int().optional(),
  height: z.number().int().optional(),
  r_frame_rate: z.string().optional(),
  avg_frame_rate: z.string().optional(),
  duration: z.string().optional(),
  nb_frames: z.string().optional(),
  pix_fmt: z.string().optional(),
  sample_rate: z.string().optional(),
  channels: z.number().int().optional(),
});

const ffprobeOutputSchema = z.object({
  streams: z.array(ffprobeStreamSchema).default([]),
  format: z
    .object({
      duration: z.string().optional(),
      format_name: z.string().optional(),
      size: z.string().optional(),
    })
    .optional(),
});

export type CinemaMediaRecommendation =
  | "opaque_logo_run_clean_logo"
  | "transparent_overlay_ready"
  | "landscape_or_lowres_photo_recompose_9x16_with_generate_image_then_generate_video"
  | "portrait_photo_animate_with_generate_video";

export interface MediaInfo {
  path: string;
  width: number;
  height: number;
  videoCodec: string;
  pixelFormat: string;
  durationSec: number;
  rFrameRate: number;
  avgFrameRate: number;
  isVfr: boolean;
  hasAudio: boolean;
  audioCodec?: string;
  isImage?: boolean;
  hasAlphaChannel?: boolean;
  hasTransparentPixels?: boolean;
  opaqueCornerUniformity?: number;
  cornerRgb?: [number, number, number];
  likelyOpaqueCard?: boolean;
  recommendedLogoAction?: "ready" | "strip_solid_bg_or_match_bg";
  cinemaRecommendation?: CinemaMediaRecommendation;
}

interface ImageHygieneInfo {
  isImage: true;
  hasAlphaChannel: boolean;
  hasTransparentPixels: boolean;
  opaqueCornerUniformity: number;
  cornerRgb: [number, number, number];
  likelyOpaqueCard: boolean;
  recommendedLogoAction: "ready" | "strip_solid_bg_or_match_bg";
  cinemaRecommendation: CinemaMediaRecommendation;
}

const STILL_IMAGE_CODECS = new Set(["png", "webp", "mjpeg", "jpeg", "gif", "bmp"]);
const VIDEO_CONTAINER_FORMATS = new Set(["mov", "mp4", "m4a", "matroska", "webm", "avi", "flv", "mpegts"]);
const IMAGE_ALPHA_PIX_FMT_RE = /^(?:rgba|bgra|argb|abgr|ya\d|yuva|gbrap|ayuv|p\d*a|pal8)/i;

function isStillImageStream(params: {
  codecName: string;
  formatName: string | undefined;
  durationSec: number;
  nbFrames: string | undefined;
  hasAudio: boolean;
}): boolean {
  if (params.hasAudio) return false;
  const codec = params.codecName.trim().toLowerCase();
  const formatTokens = (params.formatName ?? "")
    .split(",")
    .map((token) => token.trim().toLowerCase())
    .filter((token) => token.length > 0);
  if (formatTokens.some((token) => VIDEO_CONTAINER_FORMATS.has(token))) {
    return false;
  }
  if (STILL_IMAGE_CODECS.has(codec)) {
    return true;
  }
  const nbFramesNum = params.nbFrames !== undefined ? Number(params.nbFrames) : NaN;
  const isSingleFrame = !Number.isFinite(nbFramesNum) || nbFramesNum <= 1;
  const looksLikeImageFormat = formatTokens.some((token) => token === "image2" || token.endsWith("_pipe"));
  return isSingleFrame && looksLikeImageFormat && params.durationSec <= 0.05;
}

function histogramMedian(hist: Uint32Array, total: number): number {
  if (total <= 0) return 0;
  const mid = Math.floor((total - 1) / 2);
  let acc = 0;
  for (let v = 0; v < 256; v++) {
    acc += hist[v] ?? 0;
    if (acc > mid) return v;
  }
  return 0;
}

async function decodeFirstFrameRgba(filePath: string, width: number, height: number): Promise<Buffer> {
  const args = ["-v", "error", "-i", filePath, "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgba", "pipe:1"];
  const proc = spawn("ffmpeg", args, { stdio: ["ignore", "pipe", "pipe"] });
  const chunks: Buffer[] = [];
  let stderrBuf = "";
  proc.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));
  proc.stderr.on("data", (chunk: Buffer) => {
    stderrBuf += chunk.toString("utf8");
  });
  const code = await new Promise<number | null>((resolve, reject) => {
    proc.on("error", reject);
    proc.on("close", resolve);
  });
  if (code !== 0) {
    throw new Error(
      `Failed to decode still image "${filePath}" for hygiene inspection (ffmpeg code ${code}): ${stderrBuf.trim()}`,
    );
  }
  const decoded = Buffer.concat(chunks);
  const expected = width * height * 4;
  if (decoded.byteLength !== expected) {
    throw new Error(
      `Decoded still image "${filePath}" produced ${decoded.byteLength} bytes, expected ${expected} (${width}x${height}x4)`,
    );
  }
  return decoded;
}

async function inspectStillImageHygiene(
  filePath: string,
  width: number,
  height: number,
  pixelFormat: string,
): Promise<ImageHygieneInfo> {
  const rgba = await decodeFirstFrameRgba(filePath, width, height);
  let hasTransparentPixels = false;
  for (let i = 3; i < rgba.byteLength; i += 4) {
    if ((rgba[i] ?? 255) < 250) {
      hasTransparentPixels = true;
      break;
    }
  }

  const stripW = Math.max(1, Math.round(width * 0.05));
  const stripH = Math.max(1, Math.round(height * 0.05));
  const histR = new Uint32Array(256);
  const histG = new Uint32Array(256);
  const histB = new Uint32Array(256);
  const allHistR = new Uint32Array(256);
  const allHistG = new Uint32Array(256);
  const allHistB = new Uint32Array(256);
  let totalCornerPixels = 0;
  let opaqueCornerPixels = 0;

  for (let y = 0; y < height; y++) {
    const inVertStrip = y < stripH || y >= height - stripH;
    if (!inVertStrip) continue;
    const rowOff = y * width;
    for (let x = 0; x < width; x++) {
      const inHorizStrip = x < stripW || x >= width - stripW;
      if (!inHorizStrip) continue;
      const off = (rowOff + x) * 4;
      const r = rgba[off] ?? 0;
      const g = rgba[off + 1] ?? 0;
      const b = rgba[off + 2] ?? 0;
      const a = rgba[off + 3] ?? 255;
      totalCornerPixels += 1;
      allHistR[r] = (allHistR[r] ?? 0) + 1;
      allHistG[g] = (allHistG[g] ?? 0) + 1;
      allHistB[b] = (allHistB[b] ?? 0) + 1;
      if (a >= 250) {
        opaqueCornerPixels += 1;
        histR[r] = (histR[r] ?? 0) + 1;
        histG[g] = (histG[g] ?? 0) + 1;
        histB[b] = (histB[b] ?? 0) + 1;
      }
    }
  }

  const refCount = opaqueCornerPixels > 0 ? opaqueCornerPixels : totalCornerPixels;
  const cornerRgb: [number, number, number] =
    opaqueCornerPixels > 0
      ? [histogramMedian(histR, refCount), histogramMedian(histG, refCount), histogramMedian(histB, refCount)]
      : [
          histogramMedian(allHistR, refCount),
          histogramMedian(allHistG, refCount),
          histogramMedian(allHistB, refCount),
        ];

  let uniformOpaqueCorners = 0;
  if (totalCornerPixels > 0) {
    const [refR, refG, refB] = cornerRgb;
    for (let y = 0; y < height; y++) {
      const inVertStrip = y < stripH || y >= height - stripH;
      if (!inVertStrip) continue;
      const rowOff = y * width;
      for (let x = 0; x < width; x++) {
        const inHorizStrip = x < stripW || x >= width - stripW;
        if (!inHorizStrip) continue;
        const off = (rowOff + x) * 4;
        const a = rgba[off + 3] ?? 255;
        if (a < 250) continue;
        const dR = Math.abs((rgba[off] ?? 0) - refR);
        const dG = Math.abs((rgba[off + 1] ?? 0) - refG);
        const dB = Math.abs((rgba[off + 2] ?? 0) - refB);
        if (Math.max(dR, dG, dB) <= 18) {
          uniformOpaqueCorners += 1;
        }
      }
    }
  }

  const opaqueCornerUniformity =
    totalCornerPixels > 0 ? Number((uniformOpaqueCorners / totalCornerPixels).toFixed(4)) : 0;
  const hasAlphaChannel = IMAGE_ALPHA_PIX_FMT_RE.test(pixelFormat);
  const likelyOpaqueCard = !hasTransparentPixels && opaqueCornerUniformity >= 0.85;
  const recommendedLogoAction: "ready" | "strip_solid_bg_or_match_bg" = likelyOpaqueCard
    ? "strip_solid_bg_or_match_bg"
    : "ready";
  let cinemaRecommendation: CinemaMediaRecommendation;
  if (likelyOpaqueCard && Math.max(width, height) <= 1024) {
    cinemaRecommendation = "opaque_logo_run_clean_logo";
  } else if (hasTransparentPixels) {
    cinemaRecommendation = "transparent_overlay_ready";
  } else if (width > height * 1.15 || Math.min(width, height) < 720) {
    cinemaRecommendation = "landscape_or_lowres_photo_recompose_9x16_with_generate_image_then_generate_video";
  } else {
    cinemaRecommendation = "portrait_photo_animate_with_generate_video";
  }

  return {
    isImage: true,
    hasAlphaChannel,
    hasTransparentPixels,
    opaqueCornerUniformity,
    cornerRgb,
    likelyOpaqueCard,
    recommendedLogoAction,
    cinemaRecommendation,
  };
}

function parseRationalFps(raw: string | undefined): number {
  if (!raw) return 0;
  const parts = raw.split("/");
  if (parts.length === 2) {
    const num = Number(parts[0]);
    const den = Number(parts[1]);
    return den > 0 && Number.isFinite(num / den) ? num / den : 0;
  }
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? parsed : 0;
}

/**
 * Inspects a video or image file via `ffprobe` to detect resolution, duration, VFR, and audio.
 * Still images are additionally inspected with a 1-frame RGBA decode for transparency and corner-card hygiene.
 */
export async function inspectMedia(filePath: string): Promise<MediaInfo> {
  const { stdout } = await execFileAsync(
    "ffprobe",
    ["-v", "error", "-print_format", "json", "-show_streams", "-show_format", filePath],
    { maxBuffer: 4 * 1024 * 1024 },
  );
  const parsed = ffprobeOutputSchema.parse(JSON.parse(stdout));
  const video = parsed.streams.find((s) => s.codec_type === "video");
  if (!video || !video.width || !video.height) {
    throw new Error(`No valid video/image stream found in ${filePath}`);
  }
  const audio = parsed.streams.find((s) => s.codec_type === "audio");
  const rFps = parseRationalFps(video.r_frame_rate);
  const avgFps = parseRationalFps(video.avg_frame_rate);
  const isVfr = rFps > 0 && avgFps > 0 && Math.abs(rFps - avgFps) / Math.max(rFps, avgFps) > 0.02;
  const durationSec = Number(video.duration ?? parsed.format?.duration ?? "0") || 0;
  const videoCodec = video.codec_name ?? "unknown";
  const pixelFormat = video.pix_fmt ?? "unknown";
  const isImage = isStillImageStream({
    codecName: videoCodec,
    formatName: parsed.format?.format_name,
    durationSec,
    nbFrames: video.nb_frames,
    hasAudio: Boolean(audio),
  });
  const imageHygiene = isImage
    ? await inspectStillImageHygiene(filePath, video.width, video.height, pixelFormat)
    : undefined;

  return {
    path: filePath,
    width: video.width,
    height: video.height,
    videoCodec,
    pixelFormat,
    durationSec,
    rFrameRate: rFps,
    avgFrameRate: avgFps,
    isVfr,
    hasAudio: Boolean(audio),
    ...(audio?.codec_name ? { audioCodec: audio.codec_name } : {}),
    ...(imageHygiene ?? {}),
  };
}

export async function checkBinaryVersion(binary: string, flag = "-version"): Promise<string | null> {
  try {
    const { stdout } = await execFileAsync(binary, [flag], { timeout: 5000 });
    return stdout.split(/\r?\n/)[0]?.trim() ?? null;
  } catch {
    return null;
  }
}

export interface DecodedFrameStream {
  width: number;
  height: number;
  /** Reads the next exact RGB24 frame (`width * height * 3` bytes) or `null` at EOF. */
  nextFrame(): Promise<Buffer | null>;
  close(): Promise<void>;
}

export interface ScreenDecodeSegmentOptions {
  startSec?: number;
  endSec?: number;
  playbackRate?: number;
}

export interface FootageDecodeOptions {
  path: string;
  startSec?: number;
  endSec?: number;
  playbackRate?: number;
  targetFps: number;
  targetWidth: number;
  targetHeight: number;
  fit?: "cover" | "contain";
  holdEndFrame?: boolean;
  dim?: number;
  vignette?: number;
  grade?: FootageGradeConfig;
}

/**
 * Pure builder for FFmpeg decode filtergraph and arguments.
 * Applies `trim` in exact SOURCE time BEFORE `setpts=(PTS-STARTPTS)/playbackRate` and `fps=`.
 */
export function buildScreenDecodeArgs(
  clipPath: string,
  targetFps: number,
  targetWidth: number,
  targetHeight: number,
  segment?: ScreenDecodeSegmentOptions,
): string[] {
  const startSec = segment?.startSec ?? 0;
  const endSec = segment?.endSec;
  const playbackRate = segment?.playbackRate ?? 1.0;
  const filters: string[] = [];
  if (startSec > 0 || endSec !== undefined || Math.abs(playbackRate - 1.0) > 1e-4) {
    filters.push("setpts=PTS-STARTPTS");
  }
  if (endSec !== undefined) {
    const span = Math.max(1 / Math.max(1, targetFps), endSec - startSec);
    filters.push(`trim=duration=${span.toFixed(6)}`);
  }
  if (Math.abs(playbackRate - 1.0) > 1e-4) {
    filters.push(`setpts=PTS/${playbackRate.toFixed(6)}`);
  }
  filters.push(`fps=${targetFps}`, `scale=${targetWidth}:${targetHeight}:flags=lanczos`, "format=rgb24");
  const args: string[] = ["-v", "error"];
  if (startSec > 0) {
    args.push("-ss", startSec.toFixed(6));
  }
  args.push("-i", clipPath, "-vf", filters.join(","), "-fps_mode", "cfr", "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1");
  return args;
}

/**
 * Pure builder for streaming full-frame `footage` decode arguments (`rawvideo rgb24`).
 * Applies source-time `trim` -> `setpts` -> `fps` -> aspect-preserving `scale`+`crop` (`cover`)
 * or `scale`+`pad` (`contain`) with zero temporary files on disk.
 */
export function buildFootageDecodeArgs(options: FootageDecodeOptions): string[] {
  if (!options.path || options.path.trim() === "") {
    throw new Error("Footage decode requires a non-empty file path");
  }
  if (!Number.isFinite(options.targetFps) || options.targetFps <= 0) {
    throw new Error(`Invalid footage targetFps: ${String(options.targetFps)}`);
  }
  if (
    !Number.isInteger(options.targetWidth) ||
    options.targetWidth <= 0 ||
    !Number.isInteger(options.targetHeight) ||
    options.targetHeight <= 0
  ) {
    throw new Error(
      `Invalid footage target dimensions (${String(options.targetWidth)}x${String(options.targetHeight)})`,
    );
  }
  const startSec = options.startSec ?? 0;
  const endSec = options.endSec;
  if (!Number.isFinite(startSec) || startSec < 0) {
    throw new Error(`Invalid footage startSec: ${String(startSec)}`);
  }
  if (endSec !== undefined && (!Number.isFinite(endSec) || endSec <= startSec)) {
    throw new Error(`Invalid footage endSec (${String(endSec)}): must be > startSec (${String(startSec)})`);
  }
  const playbackRate = options.playbackRate ?? 1.0;
  if (!Number.isFinite(playbackRate) || playbackRate <= 0) {
    throw new Error(`Invalid footage playbackRate: ${String(playbackRate)}`);
  }
  const fit = options.fit ?? "cover";
  if (fit !== "cover" && fit !== "contain") {
    throw new Error(`Invalid footage fit mode: "${String(fit)}"`);
  }
  const dim = options.dim ?? 0;
  const vignette = options.vignette ?? 0;
  if (!Number.isFinite(dim) || dim < 0 || dim > 1) {
    throw new Error(`Invalid footage dim (${String(dim)}): must be in [0, 1]`);
  }
  if (!Number.isFinite(vignette) || vignette < 0 || vignette > 1) {
    throw new Error(`Invalid footage vignette (${String(vignette)}): must be in [0, 1]`);
  }

  const filters: string[] = [];
  if (startSec > 0 || endSec !== undefined || Math.abs(playbackRate - 1.0) > 1e-4) {
    filters.push("setpts=PTS-STARTPTS");
  }
  if (endSec !== undefined) {
    const span = Math.max(1 / Math.max(1, options.targetFps), endSec - startSec);
    filters.push(`trim=duration=${span.toFixed(6)}`);
  }
  if (Math.abs(playbackRate - 1.0) > 1e-4) {
    filters.push(`setpts=PTS/${playbackRate.toFixed(6)}`);
  }
  filters.push(`fps=${options.targetFps}`);
  const grade = options.grade;
  const gradeFilters: string[] = [];
  if (grade) {
    const contrast = grade.contrast ?? 1.0;
    const saturation = grade.saturation ?? 1.0;
    const brightness = grade.brightness ?? 0.0;
    if (Math.abs(contrast - 1.0) > 1e-4 || Math.abs(saturation - 1.0) > 1e-4 || Math.abs(brightness) > 1e-4) {
      gradeFilters.push(
        `eq=contrast=${contrast.toFixed(4)}:saturation=${saturation.toFixed(4)}:brightness=${brightness.toFixed(4)}`,
      );
    }
    const warmth = grade.warmth ?? 0.0;
    if (Math.abs(warmth) > 1e-4) {
      gradeFilters.push(`colorbalance=rs=${warmth.toFixed(4)}:bs=${(-warmth).toFixed(4)}`);
    }
  }
  if (fit === "contain") {
    filters.push(
      `scale=${options.targetWidth}:${options.targetHeight}:force_original_aspect_ratio=decrease:flags=lanczos`,
      ...gradeFilters,
      "format=rgb24",
      `pad=${options.targetWidth}:${options.targetHeight}:(ow-iw)/2:(oh-ih)/2:color=black`,
    );
  } else {
    filters.push(
      `scale=${options.targetWidth}:${options.targetHeight}:force_original_aspect_ratio=increase:flags=lanczos`,
      `crop=${options.targetWidth}:${options.targetHeight}`,
      ...gradeFilters,
      "format=rgb24",
    );
  }
  const args: string[] = ["-v", "error"];
  if (startSec > 0) {
    args.push("-ss", startSec.toFixed(6));
  }
  args.push(
    "-i",
    options.path,
    "-vf",
    filters.join(","),
    "-fps_mode",
    "cfr",
    "-f",
    "rawvideo",
    "-pix_fmt",
    "rgb24",
    "pipe:1",
  );
  return args;
}

function buildFootagePostProcessor(
  width: number,
  height: number,
  dim: number,
  vignette: number,
): ((rgb24: Buffer) => void) | null {
  if (dim <= 1e-5 && vignette <= 1e-5) return null;
  const keep = Math.max(0, 1 - dim);
  if (vignette <= 1e-5) {
    const lut = new Uint8Array(256);
    for (let v = 0; v < 256; v++) {
      lut[v] = Math.max(0, Math.min(255, Math.round(v * keep)));
    }
    return (rgb24: Buffer): void => {
      for (let i = 0; i < rgb24.length; i++) {
        rgb24[i] = lut[rgb24[i]!]!;
      }
    };
  }
  const pixelCount = width * height;
  const gainQ8 = new Uint16Array(pixelCount);
  const invW = 1 / Math.max(1, width - 1);
  const invH = 1 / Math.max(1, height - 1);
  for (let y = 0; y < height; y++) {
    const dy = y * invH - 0.5;
    const rowOff = y * width;
    for (let x = 0; x < width; x++) {
      const dx = x * invW - 0.5;
      const r2 = Math.min(1, (dx * dx + dy * dy) * 2);
      const gain = Math.max(0, Math.min(1, keep * (1 - vignette * r2)));
      gainQ8[rowOff + x] = Math.round(gain * 256);
    }
  }
  return (rgb24: Buffer): void => {
    for (let p = 0, i = 0; p < pixelCount; p++, i += 3) {
      const g = gainQ8[p]!;
      rgb24[i] = (rgb24[i]! * g + 128) >> 8;
      rgb24[i + 1] = (rgb24[i + 1]! * g + 128) >> 8;
      rgb24[i + 2] = (rgb24[i + 2]! * g + 128) >> 8;
    }
  };
}

class ChunkQueue {
  private chunks: Buffer[] = [];
  private headIdx = 0;
  public bufferedBytes = 0;

  push(chunk: Buffer): void {
    this.chunks.push(chunk);
    this.bufferedBytes += chunk.length;
  }

  pullExact(count: number): Buffer {
    const output = Buffer.allocUnsafe(count);
    let offset = 0;
    while (offset < count && this.headIdx < this.chunks.length) {
      const head = this.chunks[this.headIdx]!;
      const need = count - offset;
      if (head.length <= need) {
        head.copy(output, offset);
        offset += head.length;
        this.headIdx += 1;
      } else {
        head.copy(output, offset, 0, need);
        this.chunks[this.headIdx] = head.subarray(need);
        offset += need;
      }
    }
    this.bufferedBytes -= count;
    if (this.headIdx >= this.chunks.length) {
      this.chunks.length = 0;
      this.headIdx = 0;
    } else if (this.headIdx >= 64 && this.headIdx * 2 >= this.chunks.length) {
      this.chunks = this.chunks.slice(this.headIdx);
      this.headIdx = 0;
    }
    return output;
  }
}

async function terminateProcess(proc: ChildProcess, isClosed: () => boolean): Promise<void> {
  if (!isClosed() && proc.exitCode === null && proc.signalCode === null) {
    proc.kill();
  }
  if (isClosed() || proc.exitCode !== null || proc.signalCode !== null) {
    return;
  }
  await new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, 1500);
    proc.once("close", () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

interface DecodePipeState {
  queue: ChunkQueue;
  stderrBuf: string;
  stdoutEnded: boolean;
  procClosed: boolean;
  closedByCaller: boolean;
  streamError: Error | null;
  pendingResolve: (() => void) | null;
}

function wireDecodePipeEvents(proc: ChildProcess, state: DecodePipeState, frameBytes: number): void {
  const wake = (): void => {
    const resolver = state.pendingResolve;
    state.pendingResolve = null;
    if (resolver) resolver();
  };
  proc.stderr?.on("data", (chunk: Buffer) => {
    state.stderrBuf += chunk.toString("utf8");
  });
  proc.stdout?.on("data", (chunk: Buffer) => {
    state.queue.push(chunk);
    if (state.queue.bufferedBytes >= frameBytes * 4) proc.stdout?.pause();
    wake();
  });
  proc.stdout?.on("end", () => {
    state.stdoutEnded = true;
    wake();
  });
  proc.on("error", (err) => {
    state.streamError = err;
    state.stdoutEnded = true;
    state.procClosed = true;
    wake();
  });
  proc.on("close", (code) => {
    state.procClosed = true;
    if (!state.closedByCaller && code !== 0 && code !== null) {
      state.streamError = new Error(`FFmpeg decode exited with code ${code}: ${state.stderrBuf.trim()}`);
    }
    wake();
  });
}

async function pullNextDecodedFrame(
  proc: ChildProcess,
  state: DecodePipeState,
  frameBytes: number,
): Promise<Buffer | null> {
  while (state.queue.bufferedBytes < frameBytes && !(state.stdoutEnded && state.procClosed)) {
    await new Promise<void>((resolve) => {
      state.pendingResolve = resolve;
    });
  }
  if (state.streamError) throw state.streamError;
  if (state.queue.bufferedBytes < frameBytes) return null;
  const frame = state.queue.pullExact(frameBytes);
  if (state.queue.bufferedBytes < frameBytes * 2 && !state.stdoutEnded) proc.stdout?.resume();
  return frame;
}

/**
 * Opens an FFmpeg decode pipe normalizing VFR -> CFR locked to true source PTS
 * and outputting tightly packed RGB24 frames without temporary PNGs on disk.
 */
export function openScreenDecodePipe(
  clipPath: string,
  targetFps: number,
  targetWidth: number,
  targetHeight: number,
  segment?: ScreenDecodeSegmentOptions,
): DecodedFrameStream {
  const frameBytes = targetWidth * targetHeight * 3;
  const proc = spawn("ffmpeg", buildScreenDecodeArgs(clipPath, targetFps, targetWidth, targetHeight, segment), {
    stdio: ["ignore", "pipe", "pipe"],
  });
  const state: DecodePipeState = {
    queue: new ChunkQueue(),
    stderrBuf: "",
    stdoutEnded: false,
    procClosed: false,
    closedByCaller: false,
    streamError: null,
    pendingResolve: null,
  };
  wireDecodePipeEvents(proc, state, frameBytes);
  return {
    width: targetWidth,
    height: targetHeight,
    nextFrame: () => pullNextDecodedFrame(proc, state, frameBytes),
    async close(): Promise<void> {
      state.closedByCaller = true;
      proc.stdout.resume();
      proc.stdout.destroy();
      await terminateProcess(proc, () => state.procClosed);
    },
  };
}

/**
 * Opens an FFmpeg decode pipe for full-frame `footage` shots outputting tightly packed RGB24
 * (`targetWidth * targetHeight * 3` bytes/frame) with aspect-preserving `cover`/`contain`,
 * optional `dim`/`vignette` post-pass, and clean `holdEndFrame` repetition — zero temp PNGs.
 */
export function openFootageDecodePipe(options: FootageDecodeOptions): DecodedFrameStream {
  const args = buildFootageDecodeArgs(options);
  const frameBytes = options.targetWidth * options.targetHeight * 3;
  const postProcess = buildFootagePostProcessor(
    options.targetWidth,
    options.targetHeight,
    options.dim ?? 0,
    options.vignette ?? 0,
  );
  const holdEndFrame = options.holdEndFrame === true;
  const proc = spawn("ffmpeg", args, {
    stdio: ["ignore", "pipe", "pipe"],
  });
  const state: DecodePipeState = {
    queue: new ChunkQueue(),
    stderrBuf: "",
    stdoutEnded: false,
    procClosed: false,
    closedByCaller: false,
    streamError: null,
    pendingResolve: null,
  };
  wireDecodePipeEvents(proc, state, frameBytes);
  let lastFrame: Buffer | null = null;
  let eofReached = false;
  return {
    width: options.targetWidth,
    height: options.targetHeight,
    async nextFrame(): Promise<Buffer | null> {
      if (eofReached) {
        return holdEndFrame && lastFrame ? Buffer.from(lastFrame) : null;
      }
      const raw = await pullNextDecodedFrame(proc, state, frameBytes);
      if (!raw) {
        eofReached = true;
        return holdEndFrame && lastFrame ? Buffer.from(lastFrame) : null;
      }
      if (postProcess) {
        postProcess(raw);
      }
      if (holdEndFrame) {
        lastFrame = Buffer.from(raw);
      }
      return raw;
    },
    async close(): Promise<void> {
      state.closedByCaller = true;
      proc.stdout.resume();
      proc.stdout.destroy();
      await terminateProcess(proc, () => state.procClosed);
    },
  };
}

/**
 * Opens an FFmpeg decode pipe streaming raw RGB24 frames (`width * height * 3` bytes/frame)
 * from an encoded video file (e.g. cached Step 2 MP4) into memory with zero temp PNGs.
 */
export function openRawVideoReadPipe(
  videoPath: string,
  width: number,
  height: number,
  fps: number,
  options?: { skipScale?: boolean },
): DecodedFrameStream {
  if (!videoPath || videoPath.trim() === "") {
    throw new Error("openRawVideoReadPipe requires a non-empty videoPath");
  }
  if (!Number.isInteger(width) || width <= 0 || !Number.isInteger(height) || height <= 0) {
    throw new Error(`Invalid raw video read dimensions (${String(width)}x${String(height)})`);
  }
  if (!Number.isFinite(fps) || fps <= 0) {
    throw new Error(`Invalid raw video read fps: ${String(fps)}`);
  }
  const frameBytes = width * height * 3;
  const args = options?.skipScale
    ? [
        "-v",
        "error",
        "-i",
        videoPath,
        "-vf",
        `fps=${fps},format=rgb24`,
        "-fps_mode",
        "cfr",
        "-f",
        "rawvideo",
        "-pix_fmt",
        "rgb24",
        "pipe:1",
      ]
    : [
        "-v",
        "error",
        "-i",
        videoPath,
        "-vf",
        `fps=${fps},scale=${width}:${height}:flags=lanczos,format=rgb24`,
        "-fps_mode",
        "cfr",
        "-f",
        "rawvideo",
        "-pix_fmt",
        "rgb24",
        "pipe:1",
      ];
  const proc = spawn("ffmpeg", args, {
    stdio: ["ignore", "pipe", "pipe"],
  });
  const state: DecodePipeState = {
    queue: new ChunkQueue(),
    stderrBuf: "",
    stdoutEnded: false,
    procClosed: false,
    closedByCaller: false,
    streamError: null,
    pendingResolve: null,
  };
  wireDecodePipeEvents(proc, state, frameBytes);
  return {
    width,
    height,
    nextFrame: () => pullNextDecodedFrame(proc, state, frameBytes),
    async close(): Promise<void> {
      state.closedByCaller = true;
      proc.stdout.resume();
      proc.stdout.destroy();
      await terminateProcess(proc, () => state.procClosed);
    },
  };
}

export interface VideoEncoderPipe {
  writeFrame(rgb24: Uint8Array): Promise<void>;
  finish(): Promise<void>;
  abort(): Promise<void>;
}

export interface VideoEncodeOptions {
  outputPath: string;
  width: number;
  height: number;
  fps: number;
  crf: number;
  preset: string;
  audioSourcePath?: string;
  audioStartSec?: number;
  extraAudioInputArgs?: string[];
  audioFilterParts?: string[];
  audioMapLabel?: string;
}

function buildVideoEncodeArgs(options: VideoEncodeOptions): string[] {
  const args: string[] = [
    "-y", "-v", "error", "-f", "rawvideo", "-pix_fmt", "rgb24",
    "-s", `${options.width}x${options.height}`, "-r", String(options.fps), "-i", "pipe:0",
  ];
  const useCustomAudio = Boolean(options.extraAudioInputArgs && options.audioMapLabel);
  if (useCustomAudio && options.extraAudioInputArgs) {
    args.push(...options.extraAudioInputArgs);
    if (options.audioFilterParts && options.audioFilterParts.length > 0) {
      args.push("-filter_complex", options.audioFilterParts.join(";"));
    }
  } else if (options.audioSourcePath) {
    if (options.audioStartSec && options.audioStartSec > 0) {
      args.push("-ss", options.audioStartSec.toFixed(6));
    }
    args.push("-i", options.audioSourcePath);
  }
  args.push(
    "-map", "0:v:0", "-c:v", "libx264", "-preset", options.preset,
    "-crf", String(options.crf), "-pix_fmt", "yuv420p", "-movflags", "+faststart",
  );
  if (useCustomAudio && options.audioMapLabel) {
    args.push("-map", options.audioMapLabel, "-c:a", "aac", "-b:a", "192k", "-shortest");
  } else if (options.audioSourcePath) {
    args.push("-map", "1:a:0?", "-c:a", "aac", "-b:a", "192k", "-shortest");
  }
  args.push(options.outputPath);
  return args;
}

async function waitForStdinDrain(proc: ChildProcess, getErr: () => Error | null): Promise<void> {
  const stdin = proc.stdin;
  if (!stdin) throw new Error("FFmpeg encoder stdin is unavailable");
  await new Promise<void>((resolve, reject) => {
    const onDrain = (): void => {
      cleanup();
      resolve();
    };
    const onFail = (err?: Error): void => {
      cleanup();
      reject(err ?? getErr() ?? new Error("FFmpeg encoder closed before draining"));
    };
    const onClose = (): void => onFail();
    const cleanup = (): void => {
      stdin.off("drain", onDrain);
      stdin.off("error", onFail);
      proc.off("close", onClose);
    };
    stdin.once("drain", onDrain);
    stdin.once("error", onFail);
    proc.once("close", onClose);
  });
}

interface EncodePipeState {
  stderrBuf: string;
  procClosed: boolean;
  aborted: boolean;
  encodeError: Error | null;
}

function attachEncodeClosePromise(proc: ChildProcess, state: EncodePipeState): Promise<void> {
  proc.stderr?.on("data", (chunk: Buffer) => {
    state.stderrBuf += chunk.toString("utf8");
  });
  proc.stdin?.on("error", (err) => {
    if (!state.aborted) state.encodeError = err;
  });
  return new Promise<void>((resolve, reject) => {
    proc.on("error", (err) => {
      state.procClosed = true;
      state.encodeError = err;
      if (state.aborted) resolve();
      else reject(err);
    });
    proc.on("close", (code) => {
      state.procClosed = true;
      if (state.aborted || code === 0) resolve();
      else {
        state.encodeError = new Error(`FFmpeg encode failed (code ${code}): ${state.stderrBuf.trim()}`);
        reject(state.encodeError);
      }
    });
  });
}

/**
 * Opens an FFmpeg H.264 encode pipe (`yuv420p`, `+faststart`) accepting raw RGB24 frames
 * and optionally muxing audio (seeking to `audioStartSec` when specified).
 */
export function openVideoEncodePipe(options: VideoEncodeOptions): VideoEncoderPipe {
  const proc: ChildProcess = spawn("ffmpeg", buildVideoEncodeArgs(options), { stdio: ["pipe", "ignore", "pipe"] });
  const state: EncodePipeState = { stderrBuf: "", procClosed: false, aborted: false, encodeError: null };
  const closePromise = attachEncodeClosePromise(proc, state);

  return {
    async writeFrame(rgb24: Uint8Array): Promise<void> {
      if (state.encodeError) throw state.encodeError;
      const stdin = proc.stdin;
      if (!stdin) throw new Error("FFmpeg encoder stdin is unavailable");
      if (!stdin.write(rgb24)) {
        await waitForStdinDrain(proc, () => state.encodeError);
      }
    },
    async finish(): Promise<void> {
      proc.stdin?.end();
      await closePromise;
    },
    async abort(): Promise<void> {
      state.aborted = true;
      proc.stdin?.destroy();
      await terminateProcess(proc, () => state.procClosed);
      await closePromise;
    },
  };
}

/**
 * Encodes a single straight RGBA8 buffer into a lossless PNG via FFmpeg (zero extra native deps).
 */
export async function encodeRgbaToPng(
  rgba: Uint8Array,
  width: number,
  height: number,
  outputPath: string,
): Promise<void> {
  const args = [
    "-y", "-v", "error", "-f", "rawvideo", "-pix_fmt", "rgba",
    "-s", `${width}x${height}`, "-i", "pipe:0", "-frames:v", "1", "-pix_fmt", "rgba", outputPath,
  ];
  const proc = spawn("ffmpeg", args, { stdio: ["pipe", "ignore", "pipe"] });
  let stderrBuf = "";
  proc.stderr.on("data", (chunk: Buffer) => {
    stderrBuf += chunk.toString("utf8");
  });
  const done = new Promise<void>((resolve, reject) => {
    proc.on("error", reject);
    proc.on("close", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`FFmpeg PNG encode failed (code ${code}): ${stderrBuf.trim()}`));
    });
  });
  proc.stdin.end(Buffer.from(rgba.buffer, rgba.byteOffset, rgba.byteLength));
  await done;
}

function buildBackgroundImageArgs(options: {
  imagePath: string;
  width: number;
  height: number;
  blur: number;
}): string[] {
  const filters = [
    `scale=${options.width}:${options.height}:force_original_aspect_ratio=increase:flags=lanczos`,
    `crop=${options.width}:${options.height}`,
  ];
  if (options.blur > 0) {
    filters.push(`gblur=sigma=${options.blur.toFixed(2)}`);
  }
  filters.push("format=rgb24");
  return [
    "-v",
    "error",
    "-i",
    options.imagePath,
    "-frames:v",
    "1",
    "-vf",
    filters.join(","),
    "-f",
    "rawvideo",
    "-pix_fmt",
    "rgb24",
    "pipe:1",
  ];
}

/**
 * Validates that a background image exists and is 100% decodable by FFmpeg without retaining
 * any decoded pixel buffer in RAM (used for fail-fast validation prior to Step 1).
 */
export async function validateBackgroundImage(imagePath: string): Promise<void> {
  try {
    await access(imagePath);
  } catch {
    throw new Error(`Background image file not found or unreadable: "${imagePath}"`);
  }
  const proc = spawn("ffmpeg", ["-v", "error", "-i", imagePath, "-frames:v", "1", "-f", "null", "-"], {
    stdio: ["ignore", "ignore", "pipe"],
  });
  let stderrBuf = "";
  proc.stderr.on("data", (chunk: Buffer) => {
    stderrBuf += chunk.toString("utf8");
  });
  const code = await new Promise<number | null>((resolve, reject) => {
    proc.on("error", reject);
    proc.on("close", resolve);
  });
  if (code !== 0) {
    throw new Error(
      `Background image "${imagePath}" could not be decoded (ffmpeg code ${code}): ${stderrBuf.trim()}`,
    );
  }
}

/**
 * Decodes, aspect-fill crops, optionally Gaussian-blurs, and outputs an exact `width * height * 3`
 * RGB24 buffer for a static image background in Step 2 using FFmpeg.
 */
export async function decodeBackgroundImageRgb24(options: {
  imagePath: string;
  width: number;
  height: number;
  blur: number;
}): Promise<Buffer> {
  try {
    await access(options.imagePath);
  } catch {
    throw new Error(`Background image file not found or unreadable: "${options.imagePath}"`);
  }
  const proc = spawn("ffmpeg", buildBackgroundImageArgs(options), {
    stdio: ["ignore", "pipe", "pipe"],
  });
  const chunks: Buffer[] = [];
  let stderrBuf = "";
  proc.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));
  proc.stderr.on("data", (chunk: Buffer) => {
    stderrBuf += chunk.toString("utf8");
  });
  const code = await new Promise<number | null>((resolve, reject) => {
    proc.on("error", reject);
    proc.on("close", resolve);
  });
  if (code !== 0) {
    throw new Error(
      `Failed to decode background image "${options.imagePath}" (ffmpeg code ${code}): ${stderrBuf.trim()}`,
    );
  }
  const decoded = Buffer.concat(chunks);
  const expected = options.width * options.height * 3;
  if (decoded.byteLength !== expected) {
    throw new Error(
      `Decoded background image "${options.imagePath}" produced ${decoded.byteLength} bytes, expected ${expected} (${options.width}x${options.height}x3)`,
    );
  }
  return decoded;
}

/**
 * Stream-copies a cached Step 2 intermediate H.264 video to `outputPath`, optionally muxing
 * audio from `audioSourcePath` (seeking to `audioStartSec` and transcoding to AAC 192k).
 */
export async function remuxStep2Video(options: {
  step2VideoPath: string;
  outputPath: string;
  audioSourcePath?: string;
  audioStartSec?: number;
}): Promise<void> {
  const args: string[] = ["-y", "-v", "error", "-i", options.step2VideoPath];
  if (options.audioSourcePath) {
    if (options.audioStartSec && options.audioStartSec > 0) {
      args.push("-ss", options.audioStartSec.toFixed(6));
    }
    args.push("-i", options.audioSourcePath);
  }
  args.push("-map", "0:v:0", "-c:v", "copy", "-movflags", "+faststart");
  if (options.audioSourcePath) {
    args.push("-map", "1:a:0?", "-c:a", "aac", "-b:a", "192k", "-shortest");
  }
  args.push(options.outputPath);
  await execFileAsync("ffmpeg", args, { maxBuffer: 4 * 1024 * 1024 });
}

export interface FootageForensicsInfo {
  path: string;
  width: number;
  height: number;
  durationSec: number;
  shortEdgePx: number;
  cropLossRatio: number;
  hasBlurredPillarbox: boolean;
  borderSharpnessRatio: number;
  seamStrength: number;
  nonAffineMotionScore: number;
  alignedResidualRatio: number;
  suspectedStaticPan: boolean;
}

export interface CleanLogoResult {
  inputPath: string;
  outputPath: string;
  width: number;
  height: number;
  strippedPixels: number;
  cornerRgb: [number, number, number];
}

function sampleGrayBilinear(
  buf: Uint8Array,
  w: number,
  h: number,
  x: number,
  y: number,
): number {
  const cx = Math.max(0, Math.min(w - 1.001, x));
  const cy = Math.max(0, Math.min(h - 1.001, y));
  const x0 = Math.floor(cx);
  const y0 = Math.floor(cy);
  const fx = cx - x0;
  const fy = cy - y0;
  const row0 = y0 * w;
  const row1 = (y0 + 1) * w;
  const p00 = buf[row0 + x0] ?? 0;
  const p10 = buf[row0 + x0 + 1] ?? 0;
  const p01 = buf[row1 + x0] ?? 0;
  const p11 = buf[row1 + x0 + 1] ?? 0;
  const top = p00 + (p10 - p00) * fx;
  const bot = p01 + (p11 - p01) * fx;
  return top + (bot - top) * fy;
}

function computeInteriorMad(
  prev: Uint8Array,
  curr: Uint8Array,
  w: number,
  h: number,
  dx: number,
  dy: number,
  scale: number,
  step: number,
): number {
  const cx = (w - 1) * 0.5;
  const cy = (h - 1) * 0.5;
  const xMin = Math.floor(w * 0.16);
  const xMax = Math.ceil(w * 0.84);
  const yMin = Math.floor(h * 0.16);
  const yMax = Math.ceil(h * 0.84);
  let sum = 0;
  let count = 0;
  for (let y = yMin; y < yMax; y += step) {
    const sy = cy + (y - cy) / scale - dy;
    if (sy < 0 || sy >= h - 1) continue;
    const rowOff = y * w;
    for (let x = xMin; x < xMax; x += step) {
      const sx = cx + (x - cx) / scale - dx;
      if (sx < 0 || sx >= w - 1) continue;
      const pv = sampleGrayBilinear(prev, w, h, sx, sy);
      const cv = curr[rowOff + x] ?? 0;
      sum += Math.abs(cv - pv);
      count += 1;
    }
  }
  return count > 0 ? sum / count : 255;
}

function computeMeanGrayStd(frames: readonly Uint8Array[], w: number, h: number): number {
  if (frames.length === 0) return 0;
  let totalStd = 0;
  for (const frame of frames) {
    let sumGrad = 0;
    let sumGradSq = 0;
    let n = 0;
    for (let y = Math.floor(h * 0.12); y < Math.ceil(h * 0.88) - 1; y += 2) {
      const row = y * w;
      for (let x = Math.floor(w * 0.12); x < Math.ceil(w * 0.88) - 1; x += 2) {
        const g = Math.abs((frame[row + x + 1] ?? 0) - (frame[row + x] ?? 0)) +
          Math.abs((frame[row + w + x] ?? 0) - (frame[row + x] ?? 0));
        sumGrad += g;
        sumGradSq += g * g;
        n += 1;
      }
    }
    if (n > 0) {
      const mean = sumGrad / n;
      const variance = Math.max(0, sumGradSq / n - mean * mean);
      totalStd += Math.sqrt(variance);
    }
  }
  return totalStd / frames.length;
}

function bandMean(arr: readonly number[], from: number, to: number): number {
  const s = Math.max(0, Math.floor(from));
  const e = Math.min(arr.length, Math.ceil(to));
  if (e <= s) return 0;
  let sum = 0;
  for (let i = s; i < e; i++) sum += arr[i] ?? 0;
  return sum / (e - s);
}

function computeBandVariance(frames: readonly Uint8Array[], w: number, h: number, orientation: "h" | "v", from: number, to: number): number {
  const s = Math.max(0, Math.floor(from));
  const e = Math.min(orientation === "h" ? h : w, Math.ceil(to));
  if (e <= s || frames.length === 0) return 0;
  let sum = 0;
  let sumSq = 0;
  let n = 0;
  for (const frame of frames) {
    if (orientation === "h") {
      for (let y = s; y < e; y++) {
        const row = y * w;
        for (let x = 0; x < w; x += 2) {
          const v = frame[row + x] ?? 0;
          sum += v;
          sumSq += v * v;
          n += 1;
        }
      }
    } else {
      for (let y = 0; y < h; y += 2) {
        const row = y * w;
        for (let x = s; x < e; x++) {
          const v = frame[row + x] ?? 0;
          sum += v;
          sumSq += v * v;
          n += 1;
        }
      }
    }
  }
  if (n === 0) return 0;
  const mean = sum / n;
  return Math.max(0, sumSq / n - mean * mean);
}

async function decodeSampleGrayFrames(
  filePath: string,
  durationSec: number,
  sampleW: number,
  sampleH: number,
  maxFrames: number,
): Promise<Uint8Array[]> {
  const safeDur = Math.max(0.2, durationSec);
  const startSec = safeDur >= 0.8 ? safeDur * 0.1 : 0;
  const spanSec = safeDur >= 0.8 ? safeDur * 0.8 : safeDur;
  const fpsVal = Math.max(0.2, maxFrames / Math.max(0.15, spanSec));
  const args = [
    "-v",
    "error",
    ...(startSec > 0 ? ["-ss", startSec.toFixed(4)] : []),
    "-t",
    spanSec.toFixed(4),
    "-i",
    filePath,
    "-vf",
    `fps=${fpsVal.toFixed(4)},scale=${sampleW}:${sampleH}:flags=bilinear,format=gray`,
    "-frames:v",
    String(maxFrames),
    "-f",
    "rawvideo",
    "-pix_fmt",
    "gray",
    "pipe:1",
  ];
  const proc = spawn("ffmpeg", args, { stdio: ["ignore", "pipe", "pipe"] });
  const chunks: Buffer[] = [];
  let stderrBuf = "";
  proc.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));
  proc.stderr.on("data", (chunk: Buffer) => {
    stderrBuf += chunk.toString("utf8");
  });
  const code = await new Promise<number | null>((resolve, reject) => {
    proc.on("error", reject);
    proc.on("close", resolve);
  });
  if (code !== 0) {
    throw new Error(`Failed to decode sample frames for "${filePath}" (ffmpeg code ${code}): ${stderrBuf.trim()}`);
  }
  const raw = Buffer.concat(chunks);
  const frameBytes = sampleW * sampleH;
  const count = Math.floor(raw.byteLength / frameBytes);
  const frames: Uint8Array[] = [];
  for (let i = 0; i < count; i++) {
    frames.push(new Uint8Array(raw.subarray(i * frameBytes, (i + 1) * frameBytes)));
  }
  return frames;
}

function measureSeamAndSharpness(
  frames: readonly Uint8Array[],
  w: number,
  h: number,
  orientation: "h" | "v",
): { sharpnessRatio: number; seamStrength: number; solidBars: boolean } {
  const span = orientation === "h" ? h : w;
  const ortho = orientation === "h" ? w : h;
  const energy = new Float64Array(span);
  const stepProfile = new Float64Array(span);
  const consistentStep = new Float64Array(span);

  for (const frame of frames) {
    if (orientation === "h") {
      for (let y = 1; y < h - 1; y++) {
        const row = y * w;
        const prev = (y - 1) * w;
        let eSum = 0;
        let sSum = 0;
        let strongCols = 0;
        for (let x = 1; x < w - 1; x++) {
          const cur = frame[row + x] ?? 0;
          const dx = Math.abs((frame[row + x + 1] ?? 0) - cur);
          const dy = Math.abs(cur - (frame[prev + x] ?? 0));
          eSum += dx + dy;
          sSum += dy;
          if (dy >= 6) strongCols += 1;
        }
        const denom = Math.max(1, w - 2);
        energy[y] = (energy[y] ?? 0) + eSum / denom;
        stepProfile[y] = (stepProfile[y] ?? 0) + sSum / denom;
        consistentStep[y] = (consistentStep[y] ?? 0) + strongCols / denom;
      }
    } else {
      for (let x = 1; x < w - 1; x++) {
        let eSum = 0;
        let sSum = 0;
        let strongRows = 0;
        for (let y = 1; y < h - 1; y++) {
          const row = y * w;
          const cur = frame[row + x] ?? 0;
          const dx = Math.abs(cur - (frame[row + x - 1] ?? 0));
          const dy = Math.abs((frame[row + w + x] ?? 0) - cur);
          eSum += dx + dy;
          sSum += dx;
          if (dx >= 6) strongRows += 1;
        }
        const denom = Math.max(1, h - 2);
        energy[x] = (energy[x] ?? 0) + eSum / denom;
        stepProfile[x] = (stepProfile[x] ?? 0) + sSum / denom;
        consistentStep[x] = (consistentStep[x] ?? 0) + strongRows / denom;
      }
    }
  }
  const nFrames = Math.max(1, frames.length);
  const energyArr: number[] = Array.from(energy, (v) => v / nFrames);
  const stepArr: number[] = Array.from(stepProfile, (v) => v / nFrames);
  const consArr: number[] = Array.from(consistentStep, (v) => v / nFrames);

  const outerA = bandMean(energyArr, span * 0.03, span * 0.18);
  const outerB = bandMean(energyArr, span * 0.82, span * 0.97);
  const center = bandMean(energyArr, span * 0.35, span * 0.65);
  const sharpnessRatio = Math.max(outerA, outerB) / Math.max(center, 1e-3);

  const varA = computeBandVariance(frames, w, h, orientation, span * 0.03, span * 0.18);
  const varB = computeBandVariance(frames, w, h, orientation, span * 0.82, span * 0.97);
  const varC = computeBandVariance(frames, w, h, orientation, span * 0.35, span * 0.65);
  const solidBars = varA < 10 && varB < 10 && varC > 80;

  let bestSeam = 0;
  const searchZones: Array<[number, number]> = [
    [Math.max(4, Math.floor(span * 0.08)), Math.floor(span * 0.44)],
    [Math.ceil(span * 0.56), Math.min(span - 4, Math.ceil(span * 0.92))],
  ];
  for (const [zStart, zEnd] of searchZones) {
    for (let i = zStart; i < zEnd; i++) {
      const sVal = stepArr[i] ?? 0;
      const cVal = consArr[i] ?? 0;
      if (cVal < 0.6 || ortho < 16) continue;
      let nSum = 0;
      let nCount = 0;
      for (let d = -6; d <= 6; d++) {
        if (Math.abs(d) <= 1) continue;
        const ni = i + d;
        if (ni >= 1 && ni < span - 1) {
          nSum += stepArr[ni] ?? 0;
          nCount += 1;
        }
      }
      const localMean = Math.max(0.8, nCount > 0 ? nSum / nCount : 0.8);
      const strength = sVal / localMean;
      if (strength > bestSeam) bestSeam = strength;
    }
  }
  return { sharpnessRatio, seamStrength: bestSeam, solidBars };
}

/**
 * Performs lightweight CPU motion & framing forensics on a footage clip to detect
 * solid/blurred pillarboxes, low-resolution framing, and pure 2D affine pan/zoompan
 * synthesized from static images.
 */
export async function inspectFootageMotion(
  filePath: string,
  targetResolution: { width: number; height: number } = { width: 1080, height: 1920 },
): Promise<FootageForensicsInfo> {
  const info = await inspectMedia(filePath);
  const shortEdgePx = Math.min(info.width, info.height);
  const srcAspect = info.width / Math.max(1, info.height);
  const dstAspect = targetResolution.width / Math.max(1, targetResolution.height);
  const cropLossRatio = Number((1 - Math.min(srcAspect / dstAspect, dstAspect / srcAspect)).toFixed(4));

  const sampleW = 144;
  const sampleH = Math.max(64, Math.min(320, Math.round((sampleW / Math.max(0.25, srcAspect)) / 2) * 2));
  const maxFrames = info.durationSec < 0.8 ? 3 : 5;
  const frames = info.isImage
    ? []
    : await decodeSampleGrayFrames(filePath, info.durationSec, sampleW, sampleH, maxFrames);

  if (frames.length === 0) {
    return {
      path: filePath,
      width: info.width,
      height: info.height,
      durationSec: info.durationSec,
      shortEdgePx,
      cropLossRatio,
      hasBlurredPillarbox: false,
      borderSharpnessRatio: 1,
      seamStrength: 0,
      nonAffineMotionScore: 0,
      alignedResidualRatio: 0,
      suspectedStaticPan: info.isImage === true,
    };
  }

  const horiz = measureSeamAndSharpness(frames, sampleW, sampleH, "h");
  const vert = measureSeamAndSharpness(frames, sampleW, sampleH, "v");
  const borderSharpnessRatio = Number(Math.min(horiz.sharpnessRatio, vert.sharpnessRatio).toFixed(4));
  const seamStrength = Number(Math.max(horiz.seamStrength, vert.seamStrength).toFixed(4));
  const hasBlurredPillarbox =
    horiz.solidBars ||
    vert.solidBars ||
    (horiz.sharpnessRatio <= 0.35 && horiz.seamStrength >= 2.6) ||
    (vert.sharpnessRatio <= 0.35 && vert.seamStrength >= 2.6);

  let nonAffineMotionScore = 0;
  let alignedResidualRatio = 1;
  let suspectedStaticPan = false;
  const textureStd = computeMeanGrayStd(frames, sampleW, sampleH);

  if (frames.length >= 3 && info.durationSec >= 1.0 && textureStd > 8) {
    const maxShiftX = Math.max(12, Math.round(sampleW * 0.25));
    const maxShiftY = Math.max(12, Math.round(Math.min(sampleW, sampleH) * 0.2));
    let rawSum = 0;
    let alignedSum = 0;
    let pairCount = 0;

    for (let i = 0; i + 1 < frames.length; i++) {
      const prev = frames[i]!;
      const curr = frames[i + 1]!;
      const rawMad = computeInteriorMad(prev, curr, sampleW, sampleH, 0, 0, 1.0, 2);
      let bestMad = rawMad;
      let bestDx = 0;
      let bestDy = 0;
      let bestScale = 1.0;

      for (let scale = 0.92; scale <= 1.0801; scale += 0.04) {
        for (let dy = -maxShiftY; dy <= maxShiftY; dy += 6) {
          for (let dx = -maxShiftX; dx <= maxShiftX; dx += 6) {
            const mad = computeInteriorMad(prev, curr, sampleW, sampleH, dx, dy, scale, 4);
            if (mad < bestMad) {
              bestMad = mad;
              bestDx = dx;
              bestDy = dy;
              bestScale = scale;
            }
          }
        }
      }
      const cDx = bestDx;
      const cDy = bestDy;
      const cScale = bestScale;
      for (let scale = cScale - 0.03; scale <= cScale + 0.0301; scale += 0.01) {
        for (let dy = cDy - 4; dy <= cDy + 4; dy += 2) {
          for (let dx = cDx - 4; dx <= cDx + 4; dx += 2) {
            const mad = computeInteriorMad(prev, curr, sampleW, sampleH, dx, dy, scale, 3);
            if (mad < bestMad) {
              bestMad = mad;
              bestDx = dx;
              bestDy = dy;
              bestScale = scale;
            }
          }
        }
      }
      const fDx = bestDx;
      const fDy = bestDy;
      const fScale = bestScale;
      for (let scale = fScale - 0.008; scale <= fScale + 0.0081; scale += 0.004) {
        for (let dy = fDy - 1; dy <= fDy + 1; dy += 1) {
          for (let dx = fDx - 1; dx <= fDx + 1; dx += 1) {
            const mad = computeInteriorMad(prev, curr, sampleW, sampleH, dx, dy, scale, 2);
            if (mad < bestMad) {
              bestMad = mad;
              bestDx = dx;
              bestDy = dy;
              bestScale = scale;
            }
          }
        }
      }
      rawSum += rawMad;
      alignedSum += bestMad;
      pairCount += 1;
    }

    const meanRawMad = pairCount > 0 ? rawSum / pairCount : 0;
    const meanAlignedMad = pairCount > 0 ? alignedSum / pairCount : 0;
    nonAffineMotionScore = Number(meanAlignedMad.toFixed(4));
    alignedResidualRatio = Number((meanRawMad > 0.5 ? meanAlignedMad / meanRawMad : 0).toFixed(4));
    suspectedStaticPan =
      meanRawMad < 1.2 || meanAlignedMad < 3.5 || alignedResidualRatio < 0.25;
  }

  return {
    path: filePath,
    width: info.width,
    height: info.height,
    durationSec: info.durationSec,
    shortEdgePx,
    cropLossRatio,
    hasBlurredPillarbox,
    borderSharpnessRatio,
    seamStrength,
    nonAffineMotionScore,
    alignedResidualRatio,
    suspectedStaticPan,
  };
}

/**
 * Strips an opaque uniform corner-colored background from a logo image using
 * 4-corner BFS flood-fill, applies alpha feathering with background color
 * decontamination (zero dark-sky halo fringe), trims margins tightly (2% padding),
 * and optionally upscales cleanly via Lanczos (default minWidth 1024px).
 */
const DEFAULT_MAX_INTERIOR_HOLE_AREA_RATIO = 0.04;

export async function cleanOpaqueLogo(
  inputPath: string,
  outputPath: string,
  options?: { tolerance?: number; upscaleMinWidth?: number; stripInteriorHoles?: boolean; maxHoleAreaRatio?: number },
): Promise<CleanLogoResult> {
  const tolerance = options?.tolerance ?? 32;
  const upscaleMinWidth = options?.upscaleMinWidth ?? 1024;
  const stripInteriorHoles = options?.stripInteriorHoles === true;
  const maxHoleAreaRatio = options?.maxHoleAreaRatio ?? DEFAULT_MAX_INTERIOR_HOLE_AREA_RATIO;
  if (!Number.isFinite(tolerance) || tolerance < 0 || tolerance > 255) {
    throw new Error(`Invalid cleanOpaqueLogo tolerance (${String(tolerance)}): expected [0, 255].`);
  }
  if (!Number.isFinite(upscaleMinWidth) || upscaleMinWidth < 0 || upscaleMinWidth > 4096) {
    throw new Error(`Invalid cleanOpaqueLogo upscaleMinWidth (${String(upscaleMinWidth)}): expected [0, 4096].`);
  }
  if (!Number.isFinite(maxHoleAreaRatio) || maxHoleAreaRatio <= 0 || maxHoleAreaRatio > 0.5) {
    throw new Error(`Invalid cleanOpaqueLogo maxHoleAreaRatio (${String(maxHoleAreaRatio)}): expected (0, 0.5].`);
  }

  const info = await inspectMedia(inputPath);
  const cornerRgb: [number, number, number] = info.cornerRgb ?? [255, 255, 255];
  let width = info.width;
  let height = info.height;
  let rgba: Buffer;
  let preUpscaleFactor = 1;
  if (upscaleMinWidth > 0 && info.width < upscaleMinWidth) {
    const preW = Math.max(Math.round(upscaleMinWidth), Math.round(upscaleMinWidth * 1.15));
    const preH = Math.max(1, Math.round((info.height * preW) / Math.max(1, info.width)));
    preUpscaleFactor = preW / Math.max(1, info.width);
    const { stdout } = await execFileAsync(
      "ffmpeg",
      [
        "-v",
        "error",
        "-i",
        inputPath,
        "-vf",
        `scale=${preW}:${preH}:flags=bicubic,format=rgba`,
        "-frames:v",
        "1",
        "-f",
        "rawvideo",
        "-pix_fmt",
        "rgba",
        "pipe:1",
      ],
      { encoding: "buffer", maxBuffer: preW * preH * 4 + 4096 },
    );
    width = preW;
    height = preH;
    rgba = Buffer.from(stdout);
  } else {
    rgba = Buffer.from(await decodeFirstFrameRgba(inputPath, width, height));
  }
  const [refR, refG, refB] = cornerRgb;

  const total = width * height;
  const visited = new Uint8Array(total);
  const removed = new Uint8Array(total);
  const queue = new Int32Array(total);
  let head = 0;
  let tail = 0;

  const colorDist = (idx: number): number => {
    const off = idx * 4;
    const dR = (rgba[off] ?? 0) - refR;
    const dG = (rgba[off + 1] ?? 0) - refG;
    const dB = (rgba[off + 2] ?? 0) - refB;
    return Math.sqrt(dR * dR + dG * dG + dB * dB);
  };

  const trySeed = (x: number, y: number): void => {
    const idx = y * width + x;
    if (visited[idx]) return;
    visited[idx] = 1;
    const a = rgba[idx * 4 + 3] ?? 255;
    if (a < 250 || colorDist(idx) <= tolerance) {
      queue[tail++] = idx;
    }
  };

  for (let x = 0; x < width; x++) {
    trySeed(x, 0);
    trySeed(x, height - 1);
  }
  for (let y = 1; y < height - 1; y++) {
    trySeed(0, y);
    trySeed(width - 1, y);
  }

  let strippedPixels = 0;
  while (head < tail) {
    const idx = queue[head++]!;
    if (!removed[idx]) {
      removed[idx] = 1;
      rgba[idx * 4 + 3] = 0;
      strippedPixels += 1;
    }
    const x = idx % width;
    const y = (idx - x) / width;
    if (x > 0) {
      const nIdx = idx - 1;
      if (!visited[nIdx]) {
        visited[nIdx] = 1;
        const a = rgba[nIdx * 4 + 3] ?? 255;
        if (a < 250 || colorDist(nIdx) <= tolerance) queue[tail++] = nIdx;
      }
    }
    if (x + 1 < width) {
      const nIdx = idx + 1;
      if (!visited[nIdx]) {
        visited[nIdx] = 1;
        const a = rgba[nIdx * 4 + 3] ?? 255;
        if (a < 250 || colorDist(nIdx) <= tolerance) queue[tail++] = nIdx;
      }
    }
    if (y > 0) {
      const nIdx = idx - width;
      if (!visited[nIdx]) {
        visited[nIdx] = 1;
        const a = rgba[nIdx * 4 + 3] ?? 255;
        if (a < 250 || colorDist(nIdx) <= tolerance) queue[tail++] = nIdx;
      }
    }
    if (y + 1 < height) {
      const nIdx = idx + width;
      if (!visited[nIdx]) {
        visited[nIdx] = 1;
        const a = rgba[nIdx * 4 + 3] ?? 255;
        if (a < 250 || colorDist(nIdx) <= tolerance) queue[tail++] = nIdx;
      }
    }
  }

  if (stripInteriorHoles) {
    const holeTol = tolerance * 0.75;
    const maxHoleArea = Math.floor(total * maxHoleAreaRatio);
    const holeVisited = new Uint8Array(total);
    for (let startIdx = 0; startIdx < total; startIdx++) {
      if (visited[startIdx] || holeVisited[startIdx] || removed[startIdx]) continue;
      if ((rgba[startIdx * 4 + 3] ?? 255) < 250) continue;
      if (colorDist(startIdx) > holeTol) continue;
      let cHead = 0;
      let cTail = 0;
      holeVisited[startIdx] = 1;
      queue[cTail++] = startIdx;
      while (cHead < cTail) {
        const cur = queue[cHead++]!;
        const cx = cur % width;
        const cy = (cur - cx) / width;
        if (cx > 0) {
          const n = cur - 1;
          if (!removed[n] && !holeVisited[n] && (rgba[n * 4 + 3] ?? 255) >= 250 && colorDist(n) <= holeTol) {
            holeVisited[n] = 1;
            queue[cTail++] = n;
          }
        }
        if (cx + 1 < width) {
          const n = cur + 1;
          if (!removed[n] && !holeVisited[n] && (rgba[n * 4 + 3] ?? 255) >= 250 && colorDist(n) <= holeTol) {
            holeVisited[n] = 1;
            queue[cTail++] = n;
          }
        }
        if (cy > 0) {
          const n = cur - width;
          if (!removed[n] && !holeVisited[n] && (rgba[n * 4 + 3] ?? 255) >= 250 && colorDist(n) <= holeTol) {
            holeVisited[n] = 1;
            queue[cTail++] = n;
          }
        }
        if (cy + 1 < height) {
          const n = cur + width;
          if (!removed[n] && !holeVisited[n] && (rgba[n * 4 + 3] ?? 255) >= 250 && colorDist(n) <= holeTol) {
            holeVisited[n] = 1;
            queue[cTail++] = n;
          }
        }
      }
      if (cTail <= maxHoleArea) {
        for (let k = 0; k < cTail; k++) {
          const rIdx = queue[k]!;
          removed[rIdx] = 1;
          rgba[rIdx * 4 + 3] = 0;
          strippedPixels += 1;
        }
      }
    }
  }

  // Soft alpha feather + RGB color decontamination on boundary pixels touching stripped bg
  // so compositing light/teal logos over dark footage shows zero white halo fringe.
  const featherTol = tolerance * 2.6;
  const featherPasses = preUpscaleFactor >= 2.0 ? 2 : 1;
  const bgLum = 0.2126 * refR + 0.7152 * refG + 0.0722 * refB;
  for (let pass = 0; pass < featherPasses; pass++) {
    const passTol = pass === 0 ? featherTol : featherTol * 0.65;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const idx = y * width + x;
        if (removed[idx]) continue;
        const off = idx * 4;
        const a = rgba[off + 3] ?? 255;
        if (a === 0) continue;
        const touchesBg =
          (x > 0 && (removed[idx - 1] || rgba[(idx - 1) * 4 + 3]! < 200)) ||
          (x + 1 < width && (removed[idx + 1] || rgba[(idx + 1) * 4 + 3]! < 200)) ||
          (y > 0 && (removed[idx - width] || rgba[(idx - width) * 4 + 3]! < 200)) ||
          (y + 1 < height && (removed[idx + width] || rgba[(idx + width) * 4 + 3]! < 200));
        if (!touchesBg) continue;
        const dist = colorDist(idx);
        if (dist <= passTol) {
          const factor = Math.max(0.18, Math.min(1, dist / Math.max(1, passTol)));
          const r = rgba[off] ?? 0;
          const g = rgba[off + 1] ?? 0;
          const b = rgba[off + 2] ?? 0;
          if (factor < 0.99 && bgLum > 180) {
            const deR = Math.round((r - (1 - factor) * refR) / factor);
            const deG = Math.round((g - (1 - factor) * refG) / factor);
            const deB = Math.round((b - (1 - factor) * refB) / factor);
            rgba[off] = Math.max(0, Math.min(255, deR));
            rgba[off + 1] = Math.max(0, Math.min(255, deG));
            rgba[off + 2] = Math.max(0, Math.min(255, deB));
          }
          rgba[off + 3] = Math.round(a * factor);
        }
      }
    }
  }

  // Compute tight bounding box with 2% padding.
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const a = rgba[(y * width + x) * 4 + 3] ?? 0;
      if (a > 12) {
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
      }
    }
  }
  const hasContent = maxX >= minX && maxY >= minY;
  const rawCropW = hasContent ? maxX - minX + 1 : width;
  const rawCropH = hasContent ? maxY - minY + 1 : height;
  const padX = hasContent ? Math.max(1, Math.round(rawCropW * 0.02)) : 0;
  const padY = hasContent ? Math.max(1, Math.round(rawCropH * 0.02)) : 0;
  const cropX = hasContent ? Math.max(0, minX - padX) : 0;
  const cropY = hasContent ? Math.max(0, minY - padY) : 0;
  const cropW = hasContent ? Math.min(width - cropX, maxX - cropX + 1 + padX) : width;
  const cropH = hasContent ? Math.min(height - cropY, maxY - cropY + 1 + padY) : height;

  const cropped = Buffer.allocUnsafe(cropW * cropH * 4);
  for (let y = 0; y < cropH; y++) {
    const srcStart = ((cropY + y) * width + cropX) * 4;
    rgba.copy(cropped, y * cropW * 4, srcStart, srcStart + cropW * 4);
  }

  const outW = upscaleMinWidth > 0 && cropW < upscaleMinWidth ? Math.round(upscaleMinWidth) : cropW;
  const outH = outW !== cropW ? Math.max(1, Math.round((cropH * outW) / Math.max(1, cropW))) : cropH;

  await mkdir(path.dirname(path.resolve(outputPath)), { recursive: true });
  const args = [
    "-y",
    "-v",
    "error",
    "-f",
    "rawvideo",
    "-pix_fmt",
    "rgba",
    "-s",
    `${cropW}x${cropH}`,
    "-i",
    "pipe:0",
    ...(outW !== cropW || outH !== cropH ? ["-vf", `scale=${outW}:${outH}:flags=lanczos`] : []),
    "-frames:v",
    "1",
    "-f",
    "image2",
    outputPath,
  ];
  await new Promise<void>((resolve, reject) => {
    const proc = spawn("ffmpeg", args, { stdio: ["pipe", "ignore", "pipe"] });
    let stderrBuf = "";
    proc.stderr.on("data", (chunk: Buffer) => {
      stderrBuf += chunk.toString("utf8");
    });
    proc.on("error", reject);
    proc.on("close", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`cleanOpaqueLogo FFmpeg encode failed (code ${code}): ${stderrBuf.trim()}`));
    });
    proc.stdin.end(cropped);
  });

  return {
    inputPath,
    outputPath,
    width: outW,
    height: outH,
    strippedPixels,
    cornerRgb,
  };
}
