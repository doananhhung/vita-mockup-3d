import { execFile, spawn, type ChildProcess } from "node:child_process";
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
}

function parseRationalFps(raw: string | undefined): number {
  if (!raw) return 0;
  const parts = raw.split("/");
  if (parts.length === 2) {
    const num = Number(parts[0]);
    const den = Number(parts[1]);
    return den > 0 && Number.isFinite(num / den) ? num / den : 0;
  }
  const v = Number(raw);
  return Number.isFinite(v) ? v : 0;
}

/**
 * Inspects a video or image file via `ffprobe` to detect resolution, duration, VFR, and audio.
 */
export async function inspectMedia(filePath: string): Promise<MediaInfo> {
  const { stdout } = await execFileAsync(
    "ffprobe",
    [
      "-v",
      "error",
      "-print_format",
      "json",
      "-show_streams",
      "-show_format",
      filePath,
    ],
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

  const info: MediaInfo = {
    path: filePath,
    width: video.width,
    height: video.height,
    videoCodec: video.codec_name ?? "unknown",
    pixelFormat: video.pix_fmt ?? "unknown",
    durationSec,
    rFrameRate: rFps,
    avgFrameRate: avgFps,
    isVfr,
    hasAudio: Boolean(audio),
  };
  if (audio?.codec_name) {
    info.audioCodec = audio.codec_name;
  }
  return info;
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

/**
 * Opens an FFmpeg decode pipe normalizing VFR -> CFR locked to true PTS (`fps=targetFps`)
 * and outputting tightly packed RGB24 frames without creating temporary PNGs on disk.
 */
export function openScreenDecodePipe(
  clipPath: string,
  targetFps: number,
  targetWidth: number,
  targetHeight: number,
): DecodedFrameStream {
  const frameBytes = targetWidth * targetHeight * 3;
  // Filter normalizes VFR -> CFR using real timestamps (`fps=`) and scales to exact screen buffer.
  const vf = `fps=${targetFps},scale=${targetWidth}:${targetHeight}:flags=lanczos,format=rgb24`;
  const proc = spawn(
    "ffmpeg",
    [
      "-v",
      "error",
      "-i",
      clipPath,
      "-vf",
      vf,
      "-fps_mode",
      "cfr",
      "-f",
      "rawvideo",
      "-pix_fmt",
      "rgb24",
      "pipe:1",
    ],
    { stdio: ["ignore", "pipe", "pipe"] },
  );

  let stderrBuf = "";
  proc.stderr.on("data", (chunk: Buffer) => {
    stderrBuf += chunk.toString("utf8");
  });

  const chunks: Buffer[] = [];
  let bufferedBytes = 0;
  let stdoutEnded = false;
  let procClosed = false;
  let closedByCaller = false;
  let streamError: Error | null = null;
  let pendingResolve: (() => void) | null = null;

  const wake = (): void => {
    if (pendingResolve) {
      const fn = pendingResolve;
      pendingResolve = null;
      fn();
    }
  };

  proc.stdout.on("data", (chunk: Buffer) => {
    chunks.push(chunk);
    bufferedBytes += chunk.length;
    if (bufferedBytes >= frameBytes * 4) {
      proc.stdout.pause();
    }
    wake();
  });

  proc.stdout.on("end", () => {
    stdoutEnded = true;
    wake();
  });

  proc.on("error", (err) => {
    streamError = err;
    stdoutEnded = true;
    procClosed = true;
    wake();
  });

  proc.on("close", (code) => {
    procClosed = true;
    if (!closedByCaller && code !== 0 && code !== null) {
      streamError = new Error(`FFmpeg decode exited with code ${code}: ${stderrBuf.trim()}`);
    }
    wake();
  });

  const pullExact = (count: number): Buffer => {
    const out = Buffer.allocUnsafe(count);
    let offset = 0;
    while (offset < count) {
      const head = chunks[0];
      if (!head) break;
      const need = count - offset;
      if (head.length <= need) {
        head.copy(out, offset);
        offset += head.length;
        chunks.shift();
      } else {
        head.copy(out, offset, 0, need);
        chunks[0] = head.subarray(need);
        offset += need;
      }
    }
    bufferedBytes -= count;
    if (bufferedBytes < frameBytes * 2 && !stdoutEnded) {
      proc.stdout.resume();
    }
    return out;
  };

  return {
    width: targetWidth,
    height: targetHeight,
    async nextFrame(): Promise<Buffer | null> {
      while (bufferedBytes < frameBytes && !(stdoutEnded && procClosed)) {
        await new Promise<void>((resolve) => {
          pendingResolve = resolve;
        });
      }
      if (streamError) {
        throw streamError;
      }
      if (bufferedBytes < frameBytes) {
        return null;
      }
      return pullExact(frameBytes);
    },
    async close(): Promise<void> {
      closedByCaller = true;
      proc.stdout.resume();
      proc.stdout.destroy();
      if (!procClosed && proc.exitCode === null && proc.signalCode === null) {
        proc.kill();
      }
      if (procClosed || proc.exitCode !== null || proc.signalCode !== null) {
        return;
      }
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 1500);
        proc.once("close", () => {
          clearTimeout(timer);
          resolve();
        });
      });
    },
  };
}

export interface VideoEncoderPipe {
  writeFrame(rgb24: Uint8Array): Promise<void>;
  finish(): Promise<void>;
}

/**
 * Opens an FFmpeg H.264 encode pipe (`yuv420p`, `+faststart`) accepting raw RGB24 frames
 * and optionally muxing the original audio stream (transcoded to AAC if needed, trimmed via `-shortest`).
 */
export function openVideoEncodePipe(options: {
  outputPath: string;
  width: number;
  height: number;
  fps: number;
  crf: number;
  preset: string;
  audioSourcePath?: string;
}): VideoEncoderPipe {
  const args: string[] = [
    "-y",
    "-v",
    "error",
    "-f",
    "rawvideo",
    "-pix_fmt",
    "rgb24",
    "-s",
    `${options.width}x${options.height}`,
    "-r",
    String(options.fps),
    "-i",
    "pipe:0",
  ];

  if (options.audioSourcePath) {
    args.push("-i", options.audioSourcePath);
  }

  args.push(
    "-map",
    "0:v:0",
    "-c:v",
    "libx264",
    "-preset",
    options.preset,
    "-crf",
    String(options.crf),
    "-pix_fmt",
    "yuv420p",
    "-movflags",
    "+faststart",
  );

  if (options.audioSourcePath) {
    args.push("-map", "1:a:0?", "-c:a", "aac", "-b:a", "192k", "-shortest");
  }

  args.push(options.outputPath);

  const proc: ChildProcess = spawn("ffmpeg", args, {
    stdio: ["pipe", "ignore", "pipe"],
  });

  let stderrBuf = "";
  proc.stderr?.on("data", (chunk: Buffer) => {
    stderrBuf += chunk.toString("utf8");
  });

  const closePromise = new Promise<void>((resolve, reject) => {
    proc.on("error", reject);
    proc.on("close", (code) => {
      if (code === 0) {
        resolve();
      } else {
        reject(new Error(`FFmpeg encode failed (code ${code}): ${stderrBuf.trim()}`));
      }
    });
  });

  return {
    async writeFrame(rgb24: Uint8Array): Promise<void> {
      const stdin = proc.stdin;
      if (!stdin) {
        throw new Error("FFmpeg encoder stdin is unavailable");
      }
      if (!stdin.write(rgb24)) {
        await new Promise<void>((resolve) => stdin.once("drain", resolve));
      }
    },
    async finish(): Promise<void> {
      proc.stdin?.end();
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
  const proc = spawn(
    "ffmpeg",
    [
      "-y",
      "-v",
      "error",
      "-f",
      "rawvideo",
      "-pix_fmt",
      "rgba",
      "-s",
      `${width}x${height}`,
      "-i",
      "pipe:0",
      "-frames:v",
      "1",
      "-pix_fmt",
      "rgba",
      outputPath,
    ],
    { stdio: ["pipe", "ignore", "pipe"] },
  );

  let stderrBuf = "";
  proc.stderr.on("data", (c: Buffer) => {
    stderrBuf += c.toString("utf8");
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
