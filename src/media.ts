import { execFile, spawn, type ChildProcess } from "node:child_process";
import { access } from "node:fs/promises";
import { promisify } from "node:util";
import { z } from "zod";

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
}

interface ImageHygieneInfo {
  isImage: true;
  hasAlphaChannel: boolean;
  hasTransparentPixels: boolean;
  opaqueCornerUniformity: number;
  cornerRgb: [number, number, number];
  likelyOpaqueCard: boolean;
  recommendedLogoAction: "ready" | "strip_solid_bg_or_match_bg";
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

  return {
    isImage: true,
    hasAlphaChannel,
    hasTransparentPixels,
    opaqueCornerUniformity,
    cornerRgb,
    likelyOpaqueCard,
    recommendedLogoAction,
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
  if (startSec > 0 || endSec !== undefined) {
    const trimParts = [
      ...(startSec > 0 ? [`start=${startSec.toFixed(6)}`] : []),
      ...(endSec !== undefined ? [`end=${endSec.toFixed(6)}`] : []),
    ];
    filters.push(`trim=${trimParts.join(":")}`);
  }
  if (Math.abs(playbackRate - 1.0) > 1e-4) {
    filters.push(`setpts=(PTS-STARTPTS)/${playbackRate.toFixed(6)}`);
  } else if (startSec > 0 || endSec !== undefined) {
    filters.push("setpts=PTS-STARTPTS");
  }
  filters.push(`fps=${targetFps}`, `scale=${targetWidth}:${targetHeight}:flags=lanczos`, "format=rgb24");
  return ["-v", "error", "-i", clipPath, "-vf", filters.join(","), "-fps_mode", "cfr", "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1"];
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
  if (startSec > 0 || endSec !== undefined) {
    const trimParts = [
      ...(startSec > 0 ? [`start=${startSec.toFixed(6)}`] : []),
      ...(endSec !== undefined ? [`end=${endSec.toFixed(6)}`] : []),
    ];
    filters.push(`trim=${trimParts.join(":")}`);
  }
  if (Math.abs(playbackRate - 1.0) > 1e-4) {
    filters.push(`setpts=(PTS-STARTPTS)/${playbackRate.toFixed(6)}`);
  } else if (startSec > 0 || endSec !== undefined) {
    filters.push("setpts=PTS-STARTPTS");
  }
  filters.push(`fps=${options.targetFps}`);
  if (fit === "contain") {
    filters.push(
      `scale=${options.targetWidth}:${options.targetHeight}:force_original_aspect_ratio=decrease:flags=lanczos`,
      "format=rgb24",
      `pad=${options.targetWidth}:${options.targetHeight}:(ow-iw)/2:(oh-ih)/2:color=black`,
    );
  } else {
    filters.push(
      `scale=${options.targetWidth}:${options.targetHeight}:force_original_aspect_ratio=increase:flags=lanczos`,
      `crop=${options.targetWidth}:${options.targetHeight}`,
      "format=rgb24",
    );
  }
  return [
    "-v",
    "error",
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
  ];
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
  private readonly chunks: Buffer[] = [];
  public bufferedBytes = 0;

  push(chunk: Buffer): void {
    this.chunks.push(chunk);
    this.bufferedBytes += chunk.length;
  }

  pullExact(count: number): Buffer {
    const output = Buffer.allocUnsafe(count);
    let offset = 0;
    while (offset < count) {
      const head = this.chunks[0];
      if (!head) break;
      const need = count - offset;
      if (head.length <= need) {
        head.copy(output, offset);
        offset += head.length;
        this.chunks.shift();
      } else {
        head.copy(output, offset, 0, need);
        this.chunks[0] = head.subarray(need);
        offset += need;
      }
    }
    this.bufferedBytes -= count;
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
  const args = [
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
