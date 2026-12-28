import { execFile, spawn as spawnProcess, type ChildProcess } from "node:child_process";
import { access, stat } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import { killOnCancel } from "../cancel.js";
import { TIME_TOLERANCE_SEC, type ClipTimeline } from "./clip.js";

const execFileAsync = promisify(execFile);
const spawn = ((command: string, args: string[], options: object) => killOnCancel(spawnProcess(command, args, options))) as typeof spawnProcess;

const ffprobeStreamSchema = z.object({
  codec_type: z.string(),
  codec_name: z.string().optional(),
  width: z.number().int().optional(),
  height: z.number().int().optional(),
  r_frame_rate: z.string().optional(),
  avg_frame_rate: z.string().optional(),
  duration: z.string().optional(),
  pix_fmt: z.string().optional(),
  color_space: z.string().optional(),
  sample_rate: z.string().optional(),
  start_time: z.string().optional(),
  nb_read_frames: z.string().optional(),
  channels: z.number().int().optional(),
  sample_aspect_ratio: z.string().optional(),
  time_base: z.string().optional(),
  tags: z.object({ rotate: z.string().optional() }).optional(),
  side_data_list: z.array(z.object({ rotation: z.number().optional() })).optional(),
});

const ffprobeOutputSchema = z.object({
  streams: z.array(ffprobeStreamSchema).default([]),
  format: z
    .object({
      duration: z.string().optional(),
      format_name: z.string().optional(),
      size: z.string().optional(),
      start_time: z.string().optional(),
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
  /** Display rotation from the container metadata, in degrees: 0, 90, 180 or 270 for phone recordings. */
  rotationDeg: number;
  /** Width/height of one stored pixel (1 when unknown). */
  sampleAspectRatio: number;
  /** Size as shown by a player: rotated, with non-square pixels resolved. */
  displayWidth: number;
  displayHeight: number;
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
 * Limits that keep a stalled input or a looping FFmpeg from hanging the caller. All but the two
 * `ffprobe` ones restart whenever FFmpeg makes progress. Tests lower them.
 */
export const timeLimits = {
  /** Longest FFmpeg may go without progress before it is stopped; the video encoder scales it up above 1080p. */
  stallMs: 120_000,
  /** One `ffprobe` question about a file. */
  probeMs: 60_000,
  /** Added to `stallMs` for each source frame the screen decoder has to skip over. */
  skippedFrameMs: 200,
  /** Added to `probeMs` per megapixel frame when a finished output is decoded to check it. */
  checkedMegapixelMs: 250,
};

/**
 * Waits for `work`, unless nothing has progressed for `limitMs`. Returns `true` in that case; the
 * caller then stops the process.
 */
async function stalls(work: Promise<unknown>, progressedAt: () => number, limitMs: number): Promise<boolean> {
  const started = performance.now();
  let timer: NodeJS.Timeout | undefined;
  const stalled = new Promise<boolean>((resolve) => {
    const check = (): void => {
      const idle = performance.now() - Math.max(started, progressedAt());
      if (idle >= limitMs) resolve(true);
      else timer = setTimeout(check, limitMs - idle);
    };
    timer = setTimeout(check, limitMs);
  });
  try {
    return await Promise.race([work.then(() => false), stalled]);
  } finally {
    clearTimeout(timer);
  }
}

const noProgress = (limitMs: number): string => `no progress for ${limitMs / 1000} s, so it was stopped`;

export async function ffprobe(args: string[], limitMs = timeLimits.probeMs): Promise<unknown> {
  try {
    const { stdout } = await execFileAsync("ffprobe", ["-v", "error", "-print_format", "json", ...args], {
      maxBuffer: 64 * 1024 * 1024,
      timeout: limitMs,
      killSignal: "SIGKILL",
    });
    return JSON.parse(stdout) as unknown;
  } catch (err) {
    const { killed, code, stderr } = err as { killed?: boolean; code?: unknown; stderr?: string };
    const input = args[args.length - 1]!;
    if (killed) throw new Error(`ffprobe gave no answer within ${limitMs / 1000} s: ${input}`);
    if (typeof code !== "number") throw err;
    const reason = (stderr ?? "").split(/\r?\n/).find((line) => line.trim())?.replace(/^\[[^\]]*\]\s*/, "") ?? `exit code ${code}`;
    throw new Error(`"${input.replace(/^file:/, "")}" cannot be read; the file is damaged, incomplete or of another kind (ffprobe: ${reason}).`);
  }
}

export interface MediaSource {
  /** The path or URL as the caller wrote it, for messages. */
  name: string;
  /** What FFmpeg and ffprobe get as their input. */
  input: string;
  /** Absolute path when the input is a local file. */
  localPath: string | null;
}

/**
 * Resolves an input once, so FFmpeg, ffprobe and the output guard all mean the same file. An existing
 * file wins over reading its name as a protocol or option; other `scheme:` strings are left to FFmpeg.
 */
export async function resolveMediaSource(name: string, field = "screenClip.path"): Promise<MediaSource> {
  const bare = name.replace(/^file:/i, "");
  const found = await stat(bare).catch(() => null);
  if (found && !found.isDirectory()) {
    const localPath = path.resolve(bare);
    return { name, input: `file:${localPath}`, localPath };
  }
  // Two or more characters before the colon, so a Windows drive letter is not a scheme.
  if (/^[a-z][a-z0-9+.-]+:/i.test(name) && bare === name) return { name, input: name, localPath: null };
  // A numbered image sequence such as frames/%04d.png names no single file.
  if (!found && /%0?\d*d/.test(path.basename(bare))) return { name, input: path.resolve(bare), localPath: null };
  throw new Error(`${field}: "${name}" ${found ? "is a folder; give a file" : "does not exist"}.`);
}

async function firstFrameRotation(input: string): Promise<number | undefined> {
  const out = await ffprobe([
    "-select_streams", "v:0", "-read_intervals", "%+#1", "-show_entries", "frame_side_data=rotation", input,
  ]);
  const frames = z.array(ffprobeStreamSchema.pick({ side_data_list: true })).parse((out as { frames?: unknown }).frames ?? []);
  return frames[0]?.side_data_list?.find((data) => data.rotation !== undefined)?.rotation;
}

async function probeStreams({ name: filePath, input }: MediaSource) {
  const parsed = ffprobeOutputSchema.parse(await ffprobe(["-show_streams", "-show_format", input]));
  const video = parsed.streams.find((s) => s.codec_type === "video");
  if (!video || !video.width || !video.height) {
    throw new Error(`No valid video/image stream found in ${filePath}`);
  }
  const audio = parsed.streams.find((s) => s.codec_type === "audio");

  const rFps = parseRationalFps(video.r_frame_rate);
  const avgFps = parseRationalFps(video.avg_frame_rate);
  const isVfr = rFps > 0 && avgFps > 0 && Math.abs(rFps - avgFps) / Math.max(rFps, avgFps) > 0.02;
  const durationSec = Number(video.duration ?? parsed.format?.duration ?? "0") || 0;

  const [sarNum, sarDen] = (video.sample_aspect_ratio ?? "").split(":").map(Number);
  const sampleAspectRatio = sarNum && sarDen ? sarNum / sarDen : 1;
  // A photo's EXIF orientation is on the decoded frame, not on the stream; FFmpeg applies it.
  const imageFile = /(^|,)(image2|\w+_pipe)(,|$)/.test(parsed.format?.format_name ?? "");
  const rotation =
    video.side_data_list?.find((data) => data.rotation !== undefined)?.rotation ??
    (imageFile ? await firstFrameRotation(input) : undefined) ??
    Number(video.tags?.rotate ?? 0);
  const rotationDeg = ((Math.round(rotation) % 360) + 360) % 360;
  const sideways = rotationDeg === 90 || rotationDeg === 270;
  const squareWidth = video.width * sampleAspectRatio;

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
    rotationDeg,
    sampleAspectRatio,
    displayWidth: sideways ? video.height : squareWidth,
    displayHeight: sideways ? squareWidth : video.height,
  };
  if (audio?.codec_name) {
    info.audioCodec = audio.codec_name;
  }
  return { info, video, audio, format: parsed.format, imageFile };
}

/**
 * Inspects a video or image file via `ffprobe` to detect resolution, duration, VFR, and audio.
 */
export async function inspectMedia(filePath: string): Promise<MediaInfo> {
  return (await probeStreams(await resolveMediaSource(filePath, "inspect"))).info;
}

/**
 * Decodes a finished output and checks it is what was asked for, so a truncated or wrong file is
 * never published. `fps` and `hasAudio` apply to videos only.
 */
export async function verifyOutput(
  filePath: string,
  expected: { width: number; height: number; frames: number; fps?: number; hasAudio?: boolean },
): Promise<void> {
  let parsed: z.infer<typeof ffprobeOutputSchema>;
  const megapixels = (expected.width * expected.height) / 1e6;
  // Older FFmpeg takes a `%d` anywhere in an image's path for a numbered sequence.
  const oneImage = path.extname(filePath).toLowerCase() === ".png" ? ["-f", "png_pipe"] : [];
  const limitMs = Math.round(timeLimits.probeMs + expected.frames * megapixels * timeLimits.checkedMegapixelMs);
  try {
    parsed = ffprobeOutputSchema.parse(await ffprobe(["-count_frames", "-show_streams", ...oneImage, filePath], limitMs));
  } catch (err) {
    throw new Error(`Rendered output cannot be read back: ${(err as Error).message}`);
  }
  const video = parsed.streams.find((s) => s.codec_type === "video");
  const problems: string[] = [];
  const check = (name: string, actual: unknown, wanted: unknown): void => {
    if (actual !== wanted) problems.push(`${name} is ${String(actual)}, expected ${String(wanted)}`);
  };
  check("width", video?.width, expected.width);
  check("height", video?.height, expected.height);
  check("decoded frame count", Number(video?.nb_read_frames ?? 0), expected.frames);
  // One frame has no interval to measure; containers then report whatever they guess.
  if (expected.fps !== undefined && expected.frames > 1) {
    // The average rate: for Matroska the base rate is a guess (1 fps reads back as 2).
    const fps = parseRationalFps(video?.avg_frame_rate);
    if (Math.abs(fps - expected.fps) > expected.fps * 0.01) problems.push(`frame rate is ${fps}, expected ${expected.fps}`);
  }
  if (expected.hasAudio !== undefined) {
    check("audio", parsed.streams.some((s) => s.codec_type === "audio"), expected.hasAudio);
  }
  if (problems.length) throw new Error(`Rendered output is wrong: ${problems.join("; ")}.`);
}

export interface ClipProbe {
  info: MediaInfo;
  /** Set for an HD video without a colour matrix tag, which is then read as BT.709. */
  assumeBt709: boolean;
  timeline: ClipTimeline;
  /**
   * Each frame's timestamp on the input's clock in microseconds, to select frames by. `null` when
   * they do not strictly ascend, and frames can then only be selected by their number.
   */
  framePts: number[] | null;
  /** Time of the first video frame on the input's own clock, which audio is cut on. */
  videoStartTime: number;
  audio: { sampleRate: number; channels: number } | null;
}

interface FrameStamp {
  /** Seconds on the input's own clock. */
  time: number;
  duration: number;
  /** `time` in whole microseconds, exactly as a filter sees it after `settb=AVTB`. */
  pts: number;
}

/**
 * Runs a command that prints a listing, and stops it when it stops printing. Resolves with why it
 * failed, or `null`.
 */
async function runListing(
  command: "ffmpeg" | "ffprobe",
  args: string[],
  onText: (chunk: string) => void,
): Promise<string | null> {
  const proc = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"] });
  let stderr = "";
  let progressedAt = 0;
  proc.stdout.setEncoding("utf8").on("data", (chunk: string) => {
    onText(chunk);
    progressedAt = performance.now();
  });
  proc.stderr.on("data", (chunk: Buffer) => (stderr = (stderr + chunk.toString("utf8")).slice(-STDERR_TAIL_CHARS)));
  let failure: string | null = null;
  const closed = new Promise<void>((resolve) => {
    proc.on("error", (err) => {
      failure = err.message;
      resolve();
    });
    proc.on("close", (code) => {
      if (code !== 0) failure ??= `code ${code}: ${stderr.trim()}`;
      resolve();
    });
  });
  const limitMs = timeLimits.stallMs;
  if (await stalls(closed, () => progressedAt, limitMs)) {
    proc.kill("SIGKILL");
    await closed;
    return noProgress(limitMs);
  }
  return failure;
}

/**
 * Time the last audio packet ends, on the input's clock. Matroska and live-written WebM store no
 * duration for the stream, and the container's is either absent or an end time.
 */
async function readAudioEnd({ name, input }: MediaSource): Promise<number> {
  let rest = "";
  let end = Number.NEGATIVE_INFINITY;
  const failure = await runListing(
    "ffprobe",
    ["-v", "error", "-select_streams", "a:0", "-show_entries", "packet=pts_time,duration_time", "-of", "csv=p=0", input],
    (chunk) => {
      const lines = (rest + chunk).split("\n");
      rest = lines.pop()!;
      for (const line of lines) {
        const [time, duration] = line.split(",");
        // A packet without a time (`N/A`) compares false and is skipped.
        const packetEnd = Number(time) + (Number(duration) || 0);
        if (packetEnd > end) end = packetEnd;
      }
    },
  );
  if (failure) throw new Error(`screenClip.path: "${name}" cannot be read (ffprobe ${failure})`);
  return end;
}

/**
 * The time of every frame FFmpeg decodes, in the order the screen decoder numbers them. Container
 * packet lists are not used: a packet that yields no picture would shift every later frame.
 */
async function readFrameStamps({ name, input }: MediaSource): Promise<FrameStamp[]> {
  let listing = "";
  const failure = await runListing(
    "ffmpeg",
    [
      "-v", "error", "-nostdin", "-noautorotate", "-copyts", "-i", input,
      "-map", "0:v:0", "-an", "-sn", "-dn",
      // Tiny frames keep the checksum, which is not used, cheap. Microseconds keep the times exact.
      "-vf", "settb=AVTB,scale=16:16:flags=neighbor",
      "-fps_mode", "passthrough", "-enc_time_base", "1:1000000", "-flush_packets", "1", "-f", "framecrc", "pipe:1",
    ],
    (chunk) => (listing += chunk),
  );
  if (failure) throw new Error(`screenClip.path: "${name}" cannot be decoded (FFmpeg ${failure})`);

  const tb = /^#tb 0: (\d+)\/(\d+)/m.exec(listing);
  const tick = tb ? Number(tb[1]) / Number(tb[2]) : Number.NaN;
  return listing
    .split("\n")
    .filter((line) => /^\s*0,/.test(line))
    .map((line) => {
      // stream, dts, pts, duration, size, checksum
      const fields = line.split(",");
      const pts = Number(fields[2]);
      return { time: pts * tick, duration: Number(fields[3]) * tick, pts: Math.round(pts * tick * 1e6) };
    });
}

/** Everything the renderer needs to know about a screen recording. */
export async function probeClip(source: MediaSource): Promise<ClipProbe> {
  const filePath = source.name;
  const { info, video, audio, imageFile } = await probeStreams(source);
  if (info.rotationDeg % 90 !== 0) {
    throw new Error(
      `screenClip.path: "${filePath}" has a display rotation of ${info.rotationDeg} degrees; re-encode it at 0, 90, 180 or 270.`,
    );
  }
  const stamps = await readFrameStamps(source);
  if (stamps.length === 0 || stamps.some((s) => !Number.isFinite(s.time))) {
    throw new Error(`screenClip.path: "${filePath}" has no decodable video frames with timestamps.`);
  }
  const firstTime = stamps[0]!.time;
  // Lookups need ascending times; a damaged file may step backwards.
  let latest = 0;
  const frameTimesSec = stamps.map((s) => (latest = Math.max(latest, s.time - firstTime)));
  // One frame and no sound has no time axis, whatever the container.
  const still = stamps.length === 1 && !audio;
  // The last frame stays up for its own duration. Some recorders store none, or a token millisecond that
  // would round the frame away; then it stays for a typical interval.
  const gaps = frameTimesSec.slice(1).map((time, i) => time - frameTimesSec[i]!).sort((a, b) => a - b);
  const storedDuration = stamps[stamps.length - 1]!.duration;
  const lastDuration =
    (storedDuration > 2 * TIME_TOLERANCE_SEC && storedDuration) ||
    gaps[gaps.length >> 1] ||
    (info.avgFrameRate > 0 ? 1 / info.avgFrameRate : 0.04);

  const endSec = frameTimesSec[frameTimesSec.length - 1]! + lastDuration;
  // Sound can carry on over the last frame, for example speech over a screen that stopped changing.
  let mediaEndSec = endSec;
  if (audio) {
    const stored = (Number(audio.start_time) || 0) + Number(audio.duration);
    const audioEnd = Number.isFinite(stored) ? stored : await readAudioEnd(source);
    mediaEndSec = Math.max(endSec, audioEnd - firstTime);
  }

  // Screen recordings in HD are BT.709 even when they do not say so; FFmpeg would assume BT.601.
  // RGB and palette files have no matrix to choose.
  const untagged = !video.color_space || video.color_space === "unknown";
  const rgb = /^(rgb|bgr|gbr|argb|abgr|0rgb|0bgr|pal8|mono|x2)/.test(info.pixelFormat);
  // VP8 is BT.601 by definition, although FFmpeg leaves its stream untagged.
  const assumeBt709 =
    !still && !imageFile && untagged && !rgb && info.videoCodec !== "vp8" && Math.max(info.width, info.height) >= 1280;

  const framePts = stamps.map((s) => s.pts);
  const ascending = framePts.every((pts, i) => Number.isFinite(pts) && (i === 0 || pts > framePts[i - 1]!));

  return {
    info,
    framePts: ascending ? framePts : null,
    assumeBt709,
    timeline: { frameTimesSec, endSec, mediaEndSec, still },
    videoStartTime: firstTime,
    audio:
      audio && Number(audio.sample_rate) > 0
        ? { sampleRate: Number(audio.sample_rate), channels: audio.channels ?? 2 }
        : null,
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
  /**
   * Reads the next exact RGB24 frame (`width * height * 3` bytes) or `null` at EOF. `extraMs` allows
   * for frames the decoder has to skip before it delivers one.
   */
  nextFrame(extraMs?: number): Promise<Buffer | null>;
  close(): Promise<void>;
}

export interface ScreenDecodeSegmentOptions {
  startSec?: number;
  endSec?: number;
  playbackRate?: number;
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

function buildPassthroughDecodeArgs(clipPath: string, filters: string[], copyTimestamps: boolean): string[] {
  return [
    "-v", "error", ...(copyTimestamps ? ["-copyts"] : []), "-i", clipPath, "-map", "0:v:0", "-vf", filters.join(","),
    "-fps_mode", "passthrough", "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1",
  ];
}

/**
 * Opens an FFmpeg decode pipe that outputs tightly packed RGB24 frames without temporary files.
 * Given a frame rate it resamples the clip (cut and sped up by `options`) to that rate; given a filter list it
 * passes the source frames through one by one, without frame-rate conversion.
 */
export function openScreenDecodePipe(
  clipPath: string,
  fpsOrFilters: number | string[],
  targetWidth: number,
  targetHeight: number,
  /** `copyTimestamps`, for a filter list, keeps the input's timestamps so that filters can select by them. */
  options?: ScreenDecodeSegmentOptions & { copyTimestamps?: boolean },
): DecodedFrameStream {
  const frameBytes = targetWidth * targetHeight * 3;
  const args =
    typeof fpsOrFilters === "number"
      ? buildScreenDecodeArgs(clipPath, fpsOrFilters, targetWidth, targetHeight, options)
      : buildPassthroughDecodeArgs(clipPath, fpsOrFilters, options?.copyTimestamps ?? false);
  const proc = spawn("ffmpeg", args, { stdio: ["ignore", "pipe", "pipe"] });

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

  let progressedAt = 0;
  proc.stdout.on("data", (chunk: Buffer) => {
    progressedAt = performance.now();
    chunks.push(chunk);
    bufferedBytes += chunk.length;
    if (bufferedBytes >= frameBytes * 2) {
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
    // A signal (code === null) is a failure too, not an end of stream.
    if (!closedByCaller && code !== 0) {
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
    if (bufferedBytes < frameBytes && !stdoutEnded) {
      proc.stdout.resume();
    }
    return out;
  };

  return {
    width: targetWidth,
    height: targetHeight,
    async nextFrame(extraMs = 0): Promise<Buffer | null> {
      const limitMs = timeLimits.stallMs + extraMs;
      while (bufferedBytes < frameBytes && !(stdoutEnded && procClosed)) {
        const more = new Promise<void>((resolve) => {
          pendingResolve = resolve;
        });
        if (await stalls(more, () => progressedAt, limitMs)) {
          closedByCaller = true;
          proc.kill("SIGKILL");
          throw new Error(`FFmpeg decode failed (${noProgress(limitMs)})`);
        }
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
        const timer = setTimeout(() => proc.kill("SIGKILL"), 1500);
        proc.once("close", () => {
          clearTimeout(timer);
          resolve();
        });
      });
    },
  };
}

export interface SourceFrameReader {
  /** Frame `sourceIndex`; calls must not go backwards and must use one of the requested indices. */
  frame(sourceIndex: number): Promise<Buffer>;
  close(): Promise<void>;
}

/**
 * Decodes the requested source frames (ascending, unique). A short list is selected exactly; a long
 * one decodes the whole span and skips in between.
 */
export function openSourceFrameReader(
  clipPath: string,
  indices: number[],
  filters: string[],
  width: number,
  height: number,
  framePts: number[] | null = null,
): SourceFrameReader {
  const first = indices[0]!;
  const last = indices[indices.length - 1]!;
  const exact = indices.length <= 64;
  // By time where possible: FFmpeg counts frames from 0 again when the picture size changes.
  const [variable, at] = framePts ? ["pts", (n: number) => framePts[n]!] : ["n", (n: number) => n];
  const select = exact
    ? indices.map((n) => `eq(${variable},${at(n)})`).join("+")
    : `between(${variable},${at(first)},${at(last)})`;
  const chain = [...(framePts ? ["settb=AVTB"] : []), `select='${select}'`, ...filters];
  const pipe = openScreenDecodePipe(clipPath, chain, width, height, { copyTimestamps: framePts !== null });
  let read = 0;
  let index = -1;
  let current: Buffer | null = null;

  return {
    async frame(sourceIndex: number): Promise<Buffer> {
      while (index < sourceIndex) {
        const next = exact ? indices[read]! : read === 0 ? first : index + 1;
        current = await pipe.nextFrame((next - index - 1) * timeLimits.skippedFrameMs);
        if (!current) {
          throw new Error(
            `screenClip: "${clipPath}" decoded fewer frames than its timestamps list (stopped before frame ${sourceIndex}). ` +
              "The file may be damaged; re-record or re-encode it.",
          );
        }
        index = exact ? indices[read++]! : first + read++;
      }
      return current!;
    },
    close: () => pipe.close(),
  };
}

export interface VideoEncoderPipe {
  /** Rejects as soon as FFmpeg has exited or its input pipe breaks. */
  writeFrame(rgb24: Uint8Array): Promise<void>;
  finish(): Promise<void>;
  /** Kills FFmpeg if it is still running and waits for it to exit. Safe to call repeatedly. */
  abort(): Promise<void>;
}

const STDERR_TAIL_CHARS = 4000;

interface FfmpegSink {
  proc: ChildProcess;
  /** Resolves once FFmpeg has exited and its stderr is complete. Never rejects. */
  exited: Promise<void>;
  hasExited(): boolean;
  progressedAt(): number;
  inputBroken(): boolean;
  /** Error carrying FFmpeg's own message; waits (bounded) for FFmpeg to exit first. */
  failure(action: string): Promise<Error>;
  abort(): Promise<void>;
}

/**
 * Spawns an FFmpeg process that reads stdin, with every failure path captured. With `-progress pipe:1`
 * in `args`, `progressedAt` follows the frame and byte counts.
 */
function spawnFfmpegSink(args: string[]): FfmpegSink {
  const proc = spawn("ffmpeg", args, { stdio: ["pipe", "pipe", "pipe"] });
  let progressedAt = 0;
  let counts = "";
  proc.stdout.on("data", (chunk: Buffer) => {
    // FFmpeg keeps reporting while it is stuck, so only a changed count is progress.
    const latest = (chunk.toString("utf8").match(/^(frame|total_size)=.*$/gm) ?? []).join();
    if (latest && latest !== counts) {
      counts = latest;
      progressedAt = performance.now();
    }
  });
  let stderr = "";
  let spawnError: Error | null = null;
  let brokenInput = false;
  let done = false;

  proc.stderr.on("data", (chunk: Buffer) => {
    stderr = (stderr + chunk.toString("utf8")).slice(-STDERR_TAIL_CHARS);
  });
  // Without a listener an early FFmpeg exit crashes the host with an unhandled "write EOF"/EPIPE.
  proc.stdin.on("error", () => {
    brokenInput = true;
  });
  const exited = new Promise<void>((resolve) => {
    proc.on("error", (err) => {
      spawnError = err;
      done = true;
      resolve();
    });
    proc.on("close", () => {
      done = true;
      resolve();
    });
  });

  const abort = async (): Promise<void> => {
    if (!done) proc.kill("SIGKILL");
    await exited;
  };

  return {
    proc,
    exited,
    hasExited: () => done,
    progressedAt: () => progressedAt,
    inputBroken: () => brokenInput,
    async failure(action: string): Promise<Error> {
      // Give FFmpeg a moment to exit on its own so its message is complete.
      const timer = setTimeout(() => proc.kill("SIGKILL"), 2000);
      await exited;
      clearTimeout(timer);
      const reason = spawnError
        ? spawnError.message
        : `code ${proc.exitCode ?? proc.signalCode}: ${stderr.trim() || "no error output"}`;
      return new Error(`FFmpeg ${action} failed (${reason})`);
    },
    abort,
  };
}

/**
 * Feeds a spawned FFmpeg through its standard input. A live FFmpeg can stop making progress, so
 * every wait ends after `stallMs` without any.
 */
function framePipe(sink: FfmpegSink, action: string, stallMs: number) {
  const stdin = sink.proc.stdin!;
  let wake: (() => void) | null = null;
  const notify = (): void => wake?.();
  stdin.on("drain", notify);
  stdin.on("error", notify);
  void sink.exited.then(notify);

  const stopped = (): boolean => sink.hasExited() || sink.inputBroken() || stdin.destroyed;
  const unlessStalled = async (work: Promise<void>): Promise<void> => {
    if (await stalls(work, sink.progressedAt, stallMs)) {
      await sink.abort();
      throw new Error(`FFmpeg ${action} failed (${noProgress(stallMs)})`);
    }
  };

  return {
    async writeFrame(frame: Uint8Array): Promise<void> {
      if (stopped()) throw await sink.failure(action);
      if (!stdin.write(frame) && !stopped()) {
        // "drain" never fires once FFmpeg is gone, so also wake on exit and pipe errors.
        await unlessStalled(
          new Promise<void>((resolve) => {
            wake = resolve;
          }),
        );
        wake = null;
      }
      if (stopped()) throw await sink.failure(action);
    },
    async finish(): Promise<void> {
      if (!stopped()) stdin.end();
      await unlessStalled(sink.exited);
      if (sink.proc.exitCode !== 0) throw await sink.failure(action);
    },
    abort: sink.abort,
  };
}

/** x264 reports nothing while it fills its look-ahead, which takes longer for larger frames. */
export const encodeStallMs = (width: number, height: number, stallMs = timeLimits.stallMs): number =>
  stallMs * Math.max(1, (width * height) / (1920 * 1080));

/**
 * Runs FFmpeg to completion, writing `frames` to its standard input, and stops it when its frame
 * and byte counts stop changing.
 */
export async function runFfmpeg(
  args: string[],
  action: string,
  options: { frames?: Iterable<Uint8Array>; stallMs?: number } = {},
): Promise<void> {
  const sink = spawnFfmpegSink(["-progress", "pipe:1", ...(options.frames ? [] : ["-nostdin"]), ...args]);
  const pipe = framePipe(sink, action, options.stallMs ?? timeLimits.stallMs);
  try {
    for (const frame of options.frames ?? []) {
      try {
        await pipe.writeFrame(frame);
      } catch (error) {
        // FFmpeg may finish successfully without reading the last frames.
        if (sink.hasExited() && sink.proc.exitCode === 0) break;
        throw error;
      }
    }
    await pipe.finish();
  } finally {
    await sink.abort();
  }
}
/**
 * RGB to limited-range BT.709 with matching tags. Without it FFmpeg writes untagged BT.601, which
 * players that assume BT.709 for HD show with shifted colours.
 */
export const BT709_FILTER =
  "scale=out_color_matrix=bt709:out_range=tv,format=yuv420p," +
  "setparams=colorspace=bt709:color_primaries=bt709:color_trc=bt709:range=tv";

export interface AudioTrack {
  path: string;
  /** Range to use, on the input's own clock (the encoder runs with `-copyts`). */
  startSec: number;
  endSec: number;
  /** Silence before the range starts playing. */
  delaySec: number;
  /** Exact length of the output track. */
  durationSec: number;
  sampleRate: number;
  channels: number;
}

const AAC_SAMPLE_RATES = [96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000];

function outputSampleRate(track: AudioTrack): number {
  return AAC_SAMPLE_RATES.includes(track.sampleRate) ? track.sampleRate : 48000;
}

/**
 * 96 kb/s per channel, less at low sample rates. FFmpeg's AAC encoder can spin forever when asked
 * for much more on one channel (seen with FFmpeg 9.1: mono at 192 kb/s, a tone followed by silence).
 */
function audioBitRate(track: AudioTrack): number {
  return (track.channels === 1 ? 1 : 2) * Math.min(96000, 2 * outputSampleRate(track));
}

/**
 * Cuts the range out of input 1, delays it, and mixes it into silence of exactly the video's length.
 * The video length therefore never depends on the audio.
 */
function audioFilter(track: AudioTrack): string {
  const rate = outputSampleRate(track);
  const layout = track.channels === 1 ? "mono" : "stereo";
  const total = Math.round(track.durationSec * rate);
  const delay = Math.round(track.delaySec * rate);
  const clip = [
    // Trimmed by timestamp first; resampling then turns gaps, including a late start, into silence.
    `atrim=start=${track.startSec.toFixed(6)}:end=${track.endSec.toFixed(6)}`,
    `asetpts=PTS-${track.startSec.toFixed(6)}/TB`,
    `aresample=${rate}:async=1:first_pts=0`,
    `aformat=channel_layouts=${layout}`,
    ...(delay > 0 ? [`adelay=delays=${delay}S:all=1`] : []),
  ].join(",");
  return (
    `anullsrc=channel_layout=${layout}:sample_rate=${rate},atrim=end_sample=${total}[silence];` +
    `[1:a:0]${clip}[clip];` +
    `[silence][clip]amix=inputs=2:duration=first:normalize=0,atrim=end_sample=${total}[audio]`
  );
}

/**
 * Opens an FFmpeg H.264 encode pipe (`yuv420p`, `+faststart`) accepting raw RGB24 frames
 * and optionally muxing the clip's audio (AAC), cut and padded to the video's exact length.
 */
export function openVideoEncodePipe(options: {
  outputPath: string;
  width: number;
  height: number;
  fps: number;
  crf: number;
  preset: string;
  audio?: AudioTrack;
  /** Overrides `timeLimits.stallMs`. */
  stallMs?: number;
  /** Audio of a multi-shot scene: a whole file from `audioStartSec`, or a prepared filter graph. */
  audioSourcePath?: string;
  audioStartSec?: number;
  extraAudioInputArgs?: string[];
  audioFilterParts?: string[];
  audioMapLabel?: string;
}): VideoEncoderPipe {
  const args: string[] = [
    "-y",
    "-v",
    "error",
    "-progress",
    "pipe:1",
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

  if (options.audio) {
    // Input timestamps as stored, so MPEG-TS and other late-starting files are cut at the right time.
    args.push("-copyts", "-vn", "-i", options.audio.path);
  } else if (options.extraAudioInputArgs && options.audioMapLabel) {
    args.push(...options.extraAudioInputArgs);
    if (options.audioFilterParts?.length) args.push("-filter_complex", options.audioFilterParts.join(";"));
  } else if (options.audioSourcePath) {
    if (options.audioStartSec) args.push("-ss", options.audioStartSec.toFixed(6));
    args.push("-i", options.audioSourcePath);
  }

  args.push(
    "-map",
    "0:v:0",
    "-vf",
    BT709_FILTER,
    "-c:v",
    "libx264",
    "-preset",
    options.preset,
    "-crf",
    String(options.crf),
    "-movflags",
    "+faststart",
  );

  if (options.audio) {
    args.push("-filter_complex", audioFilter(options.audio), "-map", "[audio]");
    args.push("-c:a", "aac", "-b:a", String(audioBitRate(options.audio)));
  } else if (options.extraAudioInputArgs && options.audioMapLabel) {
    args.push("-map", options.audioMapLabel, "-c:a", "aac", "-b:a", "192k");
  } else if (options.audioSourcePath) {
    args.push("-map", "1:a:0?", "-c:a", "aac", "-b:a", "192k");
  }

  args.push(options.outputPath);

  return framePipe(spawnFfmpegSink(args), "encode", encodeStallMs(options.width, options.height, options.stallMs));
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
  const sink = spawnFfmpegSink([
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
    // Keeps FFmpeg from reading "%d" in a folder name as a sequence pattern.
    "-update",
    "1",
    outputPath,
  ]);

  sink.proc.stdin!.end(Buffer.from(rgba.buffer, rgba.byteOffset, rgba.byteLength));
  const limitMs = timeLimits.stallMs;
  if (await stalls(sink.exited, sink.progressedAt, limitMs)) {
    await sink.abort();
    throw new Error(`FFmpeg PNG encode failed (${noProgress(limitMs)})`);
  }
  if (sink.proc.exitCode !== 0) throw await sink.failure("PNG encode");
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
    args.push("-map", "1:a:0?", "-c:a", "aac", "-b:a", "192k");
  }
  args.push(options.outputPath);
  await runFfmpeg(args, "remux");
}

export interface VideoBackground {
  path: string;
  startSec: number;
  playbackRate: number;
  loop: boolean;
  blur: number;
}

/** Pictures of a video background, one for each frame of a shot in order. */
export interface BackgroundFrames {
  next(): Promise<Buffer>;
  close(): Promise<void>;
}

/** Decodes a video that fills the frame like CSS `cover`. */
export async function openBackgroundVideo(background: VideoBackground, fps: number, width: number, height: number): Promise<BackgroundFrames> {
  const source = await resolveMediaSource(background.path, "background.path");
  const probe = await probeClip(source);
  const label = `Background video "${background.path}"`;
  if (background.startSec > 0 && background.startSec >= probe.timeline.endSec) {
    throw new Error(`${label} is ${probe.timeline.endSec.toFixed(2)}s long; startSec ${background.startSec} is after its end.`);
  }
  const filters = [
    ...(background.startSec > 0 ? [`trim=start=${background.startSec.toFixed(6)}`] : []),
    `setpts=(PTS-STARTPTS)/${background.playbackRate.toFixed(6)}`,
    `fps=${fps}`,
    `scale=${width}:${height}:force_original_aspect_ratio=increase:flags=bicubic+accurate_rnd+full_chroma_int${probe.assumeBt709 ? ":in_color_matrix=bt709" : ""}`,
    `crop=${width}:${height}`,
    ...(background.blur > 0 ? [`gblur=sigma=${background.blur.toFixed(2)}`] : []),
    "format=rgb24",
  ];
  const open = () => openScreenDecodePipe(source.input, filters, width, height);
  let stream = open();
  let last: Buffer | null = null;
  let ended = false;
  return {
    async next() {
      if (ended) return last!;
      let frame = await stream.nextFrame();
      if (!frame && last && background.loop) {
        await stream.close();
        stream = open();
        frame = await stream.nextFrame();
      }
      if (!frame && !last) throw new Error(`${label} has no picture that can be decoded.`);
      if (!frame) ended = true;
      return (last = frame ?? last!);
    },
    close: () => stream.close(),
  };
}

/** The picture of a video background at one frame of a shot. */
export async function readBackgroundVideoFrame(background: VideoBackground, localFrame: number, fps: number, width: number, height: number): Promise<Buffer> {
  const frames = await openBackgroundVideo(background, fps, width, height);
  try {
    for (let frame = 0; frame < localFrame; frame++) await frames.next();
    return await frames.next();
  } finally {
    await frames.close();
  }
}
