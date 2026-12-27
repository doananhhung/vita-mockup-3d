import { execFile, spawn } from "node:child_process";
import { mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import { buildTimelineSummary, normalizeScene, validateSceneAny } from "./schema.js";

const execFileAsync = promisify(execFile);

const ffprobeStreamSchema = z.object({
  codec_type: z.string(),
  width: z.number().int().optional(),
  height: z.number().int().optional(),
  r_frame_rate: z.string().optional(),
  avg_frame_rate: z.string().optional(),
  duration: z.string().optional(),
  sample_rate: z.string().optional(),
  channels: z.number().int().optional(),
});

const ffprobeOutputSchema = z.object({
  streams: z.array(ffprobeStreamSchema).default([]),
  format: z
    .object({
      duration: z.string().optional(),
    })
    .optional(),
});

export interface AuditSpan {
  startSec: number;
  endSec: number;
}

export interface RenderAuditReport {
  ok: boolean;
  videoPath: string;
  width: number;
  height: number;
  fps: number;
  durationSec: number;
  expectedDurationSec?: number;
  durationDriftSec?: number;
  audioSampleRateHz: number | null;
  audioChannels: number | null;
  integratedLufs: number | null;
  truePeakDbtp: number | null;
  blackFrameSpans: AuditSpan[];
  freezeFrameSpans: AuditSpan[];
  gridImagePath?: string;
  failures: string[];
}

export interface AuditRenderedVideoOptions {
  videoPath: string;
  scenePath?: string;
  outGridPath?: string;
  sampleIntervalSec?: number;
}

function parseRationalFps(raw: string | undefined): number {
  if (!raw) return 0;
  const parts = raw.split("/");
  if (parts.length === 2) {
    const num = Number(parts[0]);
    const den = Number(parts[1]);
    return den > 0 && Number.isFinite(num / den) ? Number((num / den).toFixed(3)) : 0;
  }
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? Number(parsed.toFixed(3)) : 0;
}

function parseBlackSpans(stderr: string): AuditSpan[] {
  const spans: AuditSpan[] = [];
  const re = /black_start:([\d.]+)\s+black_end:([\d.]+)/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(stderr)) !== null) {
    const startSec = Number(match[1]);
    const endSec = Number(match[2]);
    if (Number.isFinite(startSec) && Number.isFinite(endSec) && endSec > startSec) {
      spans.push({ startSec: Number(startSec.toFixed(3)), endSec: Number(endSec.toFixed(3)) });
    }
  }
  return spans;
}

function parseFreezeSpans(stderr: string, durationSec: number): AuditSpan[] {
  const spans: AuditSpan[] = [];
  const re = /lavfi\.freezedetect\.freeze_(start|end):\s*([\d.]+)/g;
  let openStart: number | null = null;
  let match: RegExpExecArray | null;
  while ((match = re.exec(stderr)) !== null) {
    const kind = match[1];
    const t = Number(match[2]);
    if (!Number.isFinite(t)) continue;
    if (kind === "start") {
      if (openStart === null) openStart = t;
    } else if (kind === "end") {
      if (openStart !== null && t > openStart) {
        spans.push({ startSec: Number(openStart.toFixed(3)), endSec: Number(t.toFixed(3)) });
      }
      openStart = null;
    }
  }
  if (openStart !== null && durationSec > openStart) {
    spans.push({ startSec: Number(openStart.toFixed(3)), endSec: Number(durationSec.toFixed(3)) });
  }
  return spans;
}

function parseLoudnormJson(stderr: string): { integratedLufs: number | null; truePeakDbtp: number | null } {
  const start = stderr.lastIndexOf("{");
  const end = stderr.lastIndexOf("}");
  if (start === -1 || end === -1 || end <= start) {
    return { integratedLufs: null, truePeakDbtp: null };
  }
  try {
    const parsed = JSON.parse(stderr.slice(start, end + 1)) as { input_i?: string; input_tp?: string };
    const iVal = parsed.input_i !== undefined ? Number(parsed.input_i) : NaN;
    const tpVal = parsed.input_tp !== undefined ? Number(parsed.input_tp) : NaN;
    return {
      integratedLufs: Number.isFinite(iVal) ? Number(iVal.toFixed(2)) : null,
      truePeakDbtp: Number.isFinite(tpVal) ? Number(tpVal.toFixed(2)) : null,
    };
  } catch {
    return { integratedLufs: null, truePeakDbtp: null };
  }
}

async function runFfmpegStderr(args: string[]): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const proc = spawn("ffmpeg", args, { stdio: ["ignore", "ignore", "pipe"] });
    let stderrBuf = "";
    proc.stderr.on("data", (chunk: Buffer) => {
      stderrBuf += chunk.toString("utf8");
    });
    proc.on("error", reject);
    proc.on("close", (code) => {
      if (code === 0) resolve(stderrBuf);
      else reject(new Error(`ffmpeg audit command failed (code ${code}): ${stderrBuf.trim()}`));
    });
  });
}

async function buildAuditGridImage(params: {
  videoPath: string;
  outGridPath: string;
  durationSec: number;
  width: number;
  height: number;
  sampleIntervalSec: number;
}): Promise<string> {
  const interval = Math.max(0.25, params.sampleIntervalSec);
  const count = Math.max(1, Math.min(48, Math.ceil(params.durationSec / interval)));
  const cols = Math.min(6, Math.max(2, Math.ceil(Math.sqrt(count))));
  const rows = Math.max(1, Math.ceil(count / cols));
  const cellW = 240;
  const cellH = Math.max(120, Math.round((cellW * params.height) / Math.max(1, params.width) / 2) * 2);

  await mkdir(path.dirname(path.resolve(params.outGridPath)), { recursive: true });
  const filter = `fps=${(1 / interval).toFixed(4)},scale=${cellW}:${cellH}:flags=lanczos,tile=${cols}x${rows}:padding=6:margin=6:color=0x111827`;
  await execFileAsync(
    "ffmpeg",
    [
      "-y",
      "-v",
      "error",
      "-i",
      params.videoPath,
      "-vf",
      filter,
      "-frames:v",
      "1",
      params.outGridPath,
    ],
    { maxBuffer: 8 * 1024 * 1024 },
  );
  return params.outGridPath;
}

/**
 * Audits a rendered MP4 deliverable for technical broadcast compliance:
 * 48 kHz stereo audio, integrated loudness (-14 +/- 2.0 LUFS), true peak (<= -1.0 dBTP),
 * duration drift against an optional scene JSON, black/freeze frame detection, and an
 * optional sampled contact-sheet grid image.
 */
export async function auditRenderedVideo(
  options: AuditRenderedVideoOptions,
): Promise<RenderAuditReport> {
  const { stdout } = await execFileAsync(
    "ffprobe",
    ["-v", "error", "-print_format", "json", "-show_streams", "-show_format", options.videoPath],
    { maxBuffer: 4 * 1024 * 1024 },
  );
  const probe = ffprobeOutputSchema.parse(JSON.parse(stdout));
  const video = probe.streams.find((s) => s.codec_type === "video");
  if (!video || !video.width || !video.height) {
    throw new Error(`No valid video stream found in "${options.videoPath}"`);
  }
  const audio = probe.streams.find((s) => s.codec_type === "audio");
  const durationSec = Number((Number(video.duration ?? probe.format?.duration ?? "0") || 0).toFixed(3));
  const fps = parseRationalFps(video.avg_frame_rate) || parseRationalFps(video.r_frame_rate);
  const audioSampleRateHz = audio?.sample_rate ? Number(audio.sample_rate) || null : null;
  const audioChannels = audio?.channels ?? null;

  const failures: string[] = [];

  let expectedDurationSec: number | undefined;
  let durationDriftSec: number | undefined;
  if (options.scenePath) {
    const rawScene = JSON.parse(await readFile(options.scenePath, "utf8")) as unknown;
    const validated = validateSceneAny(rawScene);
    const summary = buildTimelineSummary(normalizeScene(validated));
    expectedDurationSec = Number(summary.outputDurationSec.toFixed(3));
    durationDriftSec = Number((durationSec - expectedDurationSec).toFixed(3));
    if (Math.abs(durationDriftSec) > 0.6) {
      failures.push(
        `Duration drift ${durationDriftSec}s exceeds +/-0.6s (actual=${durationSec}s, expected=${expectedDurationSec}s)`,
      );
    }
  }

  // Video black & freeze detection
  const vfStderr = await runFfmpegStderr([
    "-hide_banner",
    "-nostats",
    "-i",
    options.videoPath,
    "-vf",
    "blackdetect=d=0.4:pix_th=0.10,freezedetect=n=-60dB:d=0.8",
    "-an",
    "-f",
    "null",
    "-",
  ]);
  const blackFrameSpans = parseBlackSpans(vfStderr);
  const freezeFrameSpans = parseFreezeSpans(vfStderr, durationSec);

  for (const span of blackFrameSpans) {
    if (span.endSec - span.startSec >= 0.5) {
      failures.push(`Black frame span detected: ${span.startSec}s..${span.endSec}s`);
    }
  }
  for (const span of freezeFrameSpans) {
    if (span.endSec - span.startSec >= 1.2) {
      failures.push(`Freeze frame span detected: ${span.startSec}s..${span.endSec}s`);
    }
  }

  let integratedLufs: number | null = null;
  let truePeakDbtp: number | null = null;
  if (!audio) {
    failures.push("Missing audio stream in rendered video");
  } else {
    if (audioSampleRateHz !== 48000) {
      failures.push(`Audio sample rate must be 48000 Hz (got ${String(audioSampleRateHz)})`);
    }
    if (audioChannels !== 2) {
      failures.push(`Audio must be stereo (2 channels, got ${String(audioChannels)})`);
    }
    const loudStderr = await runFfmpegStderr([
      "-hide_banner",
      "-nostats",
      "-i",
      options.videoPath,
      "-vn",
      "-af",
      "loudnorm=I=-14:TP=-1.5:LRA=11:print_format=json",
      "-f",
      "null",
      "-",
    ]);
    const loud = parseLoudnormJson(loudStderr);
    integratedLufs = loud.integratedLufs;
    truePeakDbtp = loud.truePeakDbtp;
    if (integratedLufs === null) {
      failures.push("Could not parse integrated LUFS from FFmpeg loudnorm output");
    } else if (integratedLufs < -16.0 || integratedLufs > -12.0) {
      failures.push(`Integrated loudness ${integratedLufs} LUFS outside target -14 +/- 2.0 LUFS`);
    }
    if (truePeakDbtp !== null && truePeakDbtp > -1.0) {
      failures.push(`True peak ${truePeakDbtp} dBTP exceeds -1.0 dBTP limit`);
    }
  }

  let gridImagePath: string | undefined;
  if (options.outGridPath) {
    gridImagePath = await buildAuditGridImage({
      videoPath: options.videoPath,
      outGridPath: options.outGridPath,
      durationSec,
      width: video.width,
      height: video.height,
      sampleIntervalSec: options.sampleIntervalSec ?? 1.0,
    });
  }

  return {
    ok: failures.length === 0,
    videoPath: options.videoPath,
    width: video.width,
    height: video.height,
    fps,
    durationSec,
    ...(expectedDurationSec !== undefined ? { expectedDurationSec } : {}),
    ...(durationDriftSec !== undefined ? { durationDriftSec } : {}),
    audioSampleRateHz,
    audioChannels,
    integratedLufs,
    truePeakDbtp,
    blackFrameSpans,
    freezeFrameSpans,
    ...(gridImagePath !== undefined ? { gridImagePath } : {}),
    failures,
  };
}
