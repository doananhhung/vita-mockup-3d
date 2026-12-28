import { execFile, spawn } from "node:child_process";
import { stat } from "node:fs/promises";
import { promisify } from "node:util";
import { z } from "zod";
import type { AudioConfigV2, NormalizedTimeline, SfxTrackConfig } from "./schema.js";
import { resolveSfxPresetPath } from "./sfx-presets.js";

const execFileAsync = promisify(execFile);

export interface LoudnormMeasuredParams {
  measuredI: string;
  measuredTp: string;
  measuredLra: string;
  measuredThresh: string;
  offset: string;
}

const ffprobeAudioSchema = z.object({
  streams: z
    .array(
      z.object({
        codec_type: z.string(),
        codec_name: z.string().optional(),
        sample_rate: z.string().optional(),
        channels: z.number().int().optional(),
        duration: z.string().optional(),
      }),
    )
    .default([]),
  format: z.object({ duration: z.string().optional() }).optional(),
});

export interface AudioStreamInfo {
  path: string;
  codec: string;
  sampleRate: number;
  channels: number;
  durationSec: number;
}

export type AudioTrackKind = "clipAudio" | "bgm" | "voiceover" | "sfx" | "footage";

export interface FootageAudioSource {
  path: string;
  sourceStartSec: number;
  timelineStartSec: number;
  durationSec: number;
  playbackRate?: number;
  volumeDb?: number;
  fadeInSec?: number;
  fadeOutSec?: number;
}

export interface AudioFilterGraphResult {
  inputArgs: string[];
  filterParts: string[];
  mapAudioLabel: string | null;
  activeTracks: AudioTrackKind[];
  duckingApplied: boolean;
}

/**
 * Resolves an SFX track's audio file path, preferring explicit `sfx.path` and falling back
 * to the bundled WAV for `sfx.preset`.
 */
export function resolveSfxPath(sfx: Pick<SfxTrackConfig, "path" | "preset">): string {
  if (sfx.path !== undefined && sfx.path.trim() !== "") {
    return sfx.path;
  }
  if (sfx.preset !== undefined) {
    return resolveSfxPresetPath(sfx.preset);
  }
  throw new Error("SFX track requires either a non-empty path or a valid preset");
}

/**
 * Validates that an audio file exists, is non-empty, and contains a valid decodable audio stream.
 */
export async function inspectAudioStream(filePath: string): Promise<AudioStreamInfo> {
  let fileStat;
  try {
    fileStat = await stat(filePath);
  } catch {
    throw new Error(`Audio file not found or unreadable: "${filePath}"`);
  }
  if (!fileStat.isFile() || fileStat.size <= 0) {
    throw new Error(`Audio file is empty (0 bytes) or invalid: "${filePath}"`);
  }
  const { stdout } = await execFileAsync(
    "ffprobe",
    ["-v", "error", "-print_format", "json", "-show_streams", "-show_format", filePath],
    { maxBuffer: 4 * 1024 * 1024 },
  );
  const parsed = ffprobeAudioSchema.parse(JSON.parse(stdout));
  const audio = parsed.streams.find((stream) => stream.codec_type === "audio");
  if (!audio) {
    throw new Error(`No valid audio stream found in "${filePath}"`);
  }
  const streamDur = Number(audio.duration);
  const formatDur = Number(parsed.format?.duration);
  const durationSec =
    Number.isFinite(streamDur) && streamDur > 0
      ? streamDur
      : Number.isFinite(formatDur) && formatDur > 0
        ? formatDur
        : 0;
  return {
    path: filePath,
    codec: audio.codec_name ?? "unknown",
    sampleRate: Number(audio.sample_rate ?? "48000") || 48000,
    channels: audio.channels ?? 2,
    durationSec,
  };
}

/**
 * Fail-fast validation of all external Step 3 audio files (`bgm`, `voiceover`) prior to Step 1.
 */
export async function validateSceneAudioInputs(timeline: NormalizedTimeline): Promise<void> {
  const audio = timeline.audio;
  if (!audio) return;
  if (audio.bgm) await inspectAudioStream(audio.bgm.path);
  if (audio.voiceover) await inspectAudioStream(audio.voiceover.path);
  for (const sfx of audio.sfx ?? []) await inspectAudioStream(resolveSfxPath(sfx));
}

function buildFadeFilters(durationSec: number, fadeInSec: number, fadeOutSec: number): string[] {
  const filters: string[] = [];
  const safeIn = Math.min(fadeInSec, durationSec * 0.5);
  const safeOut = Math.min(fadeOutSec, durationSec * 0.5);
  if (safeIn > 1e-4) {
    filters.push(`afade=t=in:st=0:d=${safeIn.toFixed(4)}`);
  }
  if (safeOut > 1e-4) {
    const fadeStart = Math.max(0, durationSec - safeOut);
    filters.push(`afade=t=out:st=${fadeStart.toFixed(4)}:d=${safeOut.toFixed(4)}`);
  }
  return filters;
}

function appendClipAudioTrack(
  inputArgs: string[],
  filterParts: string[],
  inputIndex: number,
  clipSource: { path: string; startSec: number },
  cfg: NonNullable<AudioConfigV2["clipAudio"]>,
  outputDurationSec: number,
): string {
  if (clipSource.startSec > 0) inputArgs.push("-ss", clipSource.startSec.toFixed(6));
  inputArgs.push("-i", clipSource.path);
  const chain = [
    "aformat=sample_rates=48000:channel_layouts=stereo",
    `apad=whole_dur=${outputDurationSec.toFixed(6)}`,
    `atrim=0:${outputDurationSec.toFixed(6)}`,
    "asetpts=PTS-STARTPTS",
    `volume=${cfg.volumeDb.toFixed(2)}dB`,
    ...buildFadeFilters(outputDurationSec, cfg.fadeInSec, cfg.fadeOutSec),
  ];
  filterParts.push(`[${inputIndex}:a:0]${chain.join(",")}[a_clip]`);
  return "[a_clip]";
}

function appendBgmTrack(
  inputArgs: string[],
  filterParts: string[],
  inputIndex: number,
  bgm: NonNullable<AudioConfigV2["bgm"]>,
  outputDurationSec: number,
): string {
  if (bgm.loop) inputArgs.push("-stream_loop", "-1");
  if (bgm.startSec > 0) inputArgs.push("-ss", bgm.startSec.toFixed(6));
  inputArgs.push("-i", bgm.path);
  const chain = [
    "aformat=sample_rates=48000:channel_layouts=stereo",
    `apad=whole_dur=${outputDurationSec.toFixed(6)}`,
    `atrim=0:${outputDurationSec.toFixed(6)}`,
    "asetpts=PTS-STARTPTS",
    `volume=${bgm.volumeDb.toFixed(2)}dB`,
    ...buildFadeFilters(outputDurationSec, bgm.fadeInSec, bgm.fadeOutSec),
  ];
  filterParts.push(`[${inputIndex}:a:0]${chain.join(",")}[a_bgm_pre]`);
  return "[a_bgm_pre]";
}

function appendVoiceoverTrack(
  inputArgs: string[],
  filterParts: string[],
  inputIndex: number,
  vo: NonNullable<AudioConfigV2["voiceover"]>,
  outputDurationSec: number,
  needSidechainSplit: boolean,
): { mixLabel: string; sidechainLabel?: string } {
  inputArgs.push("-i", vo.path);
  const chain = [
    "aformat=sample_rates=48000:channel_layouts=stereo",
    `volume=${vo.volumeDb.toFixed(2)}dB`,
    ...buildFadeFilters(Math.max(0.05, outputDurationSec - vo.startSec), vo.fadeInSec, vo.fadeOutSec),
  ];
  if (vo.startSec > 1e-4) {
    const delayMs = Math.round(vo.startSec * 1000);
    chain.push(`adelay=${delayMs}|${delayMs}`);
  }
  chain.push(`apad=whole_dur=${outputDurationSec.toFixed(6)}`, `atrim=0:${outputDurationSec.toFixed(6)}`, "asetpts=PTS-STARTPTS");
  if (needSidechainSplit) {
    filterParts.push(`[${inputIndex}:a:0]${chain.join(",")},asplit=2[a_vo_mix][a_vo_sc]`);
    return { mixLabel: "[a_vo_mix]", sidechainLabel: "[a_vo_sc]" };
  }
  filterParts.push(`[${inputIndex}:a:0]${chain.join(",")}[a_vo_mix]`);
  return { mixLabel: "[a_vo_mix]" };
}

function applyBgmDucking(
  filterParts: string[],
  bgmLabel: string,
  voSidechainLabel: string,
  ducking: NonNullable<AudioConfigV2["ducking"]>,
): string {
  const linearThreshold = Math.max(0.000976563, Math.min(1.0, Math.pow(10, ducking.thresholdDb / 20)));
  filterParts.push(
    `${bgmLabel}${voSidechainLabel}sidechaincompress=threshold=${linearThreshold.toFixed(6)}:ratio=${ducking.ratio.toFixed(2)}:attack=${ducking.attackMs.toFixed(1)}:release=${ducking.releaseMs.toFixed(1)}[a_bgm_duck]`,
  );
  return "[a_bgm_duck]";
}

function appendSfxTrack(
  inputArgs: string[],
  filterParts: string[],
  inputIndex: number,
  sfxIndex: number,
  sfx: SfxTrackConfig,
  outputDurationSec: number,
): string {
  inputArgs.push("-i", resolveSfxPath(sfx));
  const availDur = Math.max(0.05, outputDurationSec - sfx.startSec);
  const chain = [
    "aformat=sample_rates=48000:channel_layouts=stereo",
    `volume=${sfx.volumeDb.toFixed(2)}dB`,
    ...buildFadeFilters(availDur, sfx.fadeInSec, sfx.fadeOutSec),
  ];
  if (sfx.startSec > 1e-4) {
    const delayMs = Math.round(sfx.startSec * 1000);
    chain.push(`adelay=${delayMs}|${delayMs}`);
  }
  chain.push(`apad=whole_dur=${outputDurationSec.toFixed(6)}`, `atrim=0:${outputDurationSec.toFixed(6)}`, "asetpts=PTS-STARTPTS");
  const label = `[a_sfx_${sfxIndex}]`;
  filterParts.push(`[${inputIndex}:a:0]${chain.join(",")}${label}`);
  return label;
}

function buildAtempoFilters(playbackRate: number): string[] {
  if (!Number.isFinite(playbackRate) || playbackRate <= 0) {
    throw new Error(`Invalid footage playbackRate: ${String(playbackRate)}`);
  }
  let remaining = Math.min(4.0, Math.max(0.25, playbackRate));
  if (Math.abs(remaining - 1.0) <= 1e-4) return [];
  const filters: string[] = [];
  while (remaining < 0.5 - 1e-6) {
    filters.push("atempo=0.500000");
    remaining /= 0.5;
  }
  while (remaining > 2.0 + 1e-6) {
    filters.push("atempo=2.000000");
    remaining /= 2.0;
  }
  if (Math.abs(remaining - 1.0) > 1e-4) {
    filters.push(`atempo=${remaining.toFixed(6)}`);
  }
  return filters;
}

function appendFootageAudioTrack(
  inputArgs: string[],
  filterParts: string[],
  inputIndex: number,
  footageIndex: number,
  src: FootageAudioSource,
  outputDurationSec: number,
): string | null {
  if (!src.path || src.path.trim() === "") {
    throw new Error(`Footage audio source #${footageIndex} requires a non-empty path`);
  }
  if (!Number.isFinite(src.sourceStartSec) || src.sourceStartSec < 0) {
    throw new Error(`Invalid footage sourceStartSec: ${String(src.sourceStartSec)}`);
  }
  if (!Number.isFinite(src.timelineStartSec) || src.timelineStartSec < 0) {
    throw new Error(`Invalid footage timelineStartSec: ${String(src.timelineStartSec)}`);
  }
  if (!Number.isFinite(src.durationSec) || src.durationSec <= 0) {
    throw new Error(`Invalid footage durationSec: ${String(src.durationSec)}`);
  }
  const effectiveClipDur = Math.min(src.durationSec, Math.max(0, outputDurationSec - src.timelineStartSec));
  if (effectiveClipDur <= 1e-4) {
    return null;
  }
  const rawRate = src.playbackRate ?? 1.0;
  const atempoFilters = buildAtempoFilters(rawRate);
  const clampedRate = Math.min(4.0, Math.max(0.25, rawRate));
  const sourceDurSec = effectiveClipDur * clampedRate;
  const volumeDb = src.volumeDb ?? 0;
  const fadeInSec = src.fadeInSec ?? 0;
  const fadeOutSec = src.fadeOutSec ?? 0;
  if (!Number.isFinite(volumeDb) || !Number.isFinite(fadeInSec) || fadeInSec < 0 || !Number.isFinite(fadeOutSec) || fadeOutSec < 0) {
    throw new Error(`Invalid footage audio volume/fade settings on "${src.path}"`);
  }

  if (src.sourceStartSec > 1e-4) {
    inputArgs.push("-ss", src.sourceStartSec.toFixed(6));
  }
  inputArgs.push("-i", src.path);

  const chain: string[] = [
    "aformat=sample_rates=48000:channel_layouts=stereo",
    "asetpts=N/SR/TB",
    `atrim=0:${sourceDurSec.toFixed(6)}`,
    "asetpts=N/SR/TB",
    ...atempoFilters,
  ];
  if (atempoFilters.length > 0) {
    chain.push("asetpts=N/SR/TB", `atrim=0:${effectiveClipDur.toFixed(6)}`, "asetpts=N/SR/TB");
  }
  chain.push(`volume=${volumeDb.toFixed(2)}dB`, ...buildFadeFilters(effectiveClipDur, fadeInSec, fadeOutSec));
  if (src.timelineStartSec > 1e-4) {
    const delayMs = Math.round(src.timelineStartSec * 1000);
    chain.push(`adelay=${delayMs}|${delayMs}`, "asetpts=N/SR/TB");
  }
  chain.push(`apad=whole_dur=${outputDurationSec.toFixed(6)}`, `atrim=0:${outputDurationSec.toFixed(6)}`, "asetpts=N/SR/TB");
  const label = `[a_footage_${footageIndex}]`;
  filterParts.push(`[${inputIndex}:a:0]${chain.join(",")}${label}`);
  return label;
}

function appendFinalAudioMix(
  filterParts: string[],
  mixInputs: string[],
  normalizeLoudness: boolean,
  loudnormMeasured?: LoudnormMeasuredParams,
): string {
  const postChain = normalizeLoudness
    ? loudnormMeasured
      ? `alimiter=limit=0.95,loudnorm=I=-14:TP=-1.5:LRA=11:measured_I=${loudnormMeasured.measuredI}:measured_TP=${loudnormMeasured.measuredTp}:measured_LRA=${loudnormMeasured.measuredLra}:measured_thresh=${loudnormMeasured.measuredThresh}:offset=${loudnormMeasured.offset}:linear=true,aformat=sample_rates=48000:channel_layouts=stereo`
      : "alimiter=limit=0.95,loudnorm=I=-14:TP=-1.5:LRA=11,aformat=sample_rates=48000:channel_layouts=stereo"
    : "alimiter=limit=0.95";
  if (mixInputs.length === 1) {
    filterParts.push(`${mixInputs[0]!}${postChain}[a_out]`);
  } else {
    filterParts.push(`${mixInputs.join("")}amix=inputs=${mixInputs.length}:duration=first:dropout_transition=0:normalize=0,${postChain}[a_out]`);
  }
  return "[a_out]";
}

function appendAllSfxTracks(
  inputArgs: string[],
  filterParts: string[],
  startIndex: number,
  sfxList: SfxTrackConfig[],
  outputDurationSec: number,
  mixInputs: string[],
  activeTracks: AudioTrackKind[],
): number {
  let nextIdx = startIndex;
  for (let i = 0; i < sfxList.length; i++) {
    mixInputs.push(appendSfxTrack(inputArgs, filterParts, nextIdx++, i, sfxList[i]!, outputDurationSec));
  }
  if (sfxList.length > 0 && !activeTracks.includes("sfx")) activeTracks.push("sfx");
  return nextIdx;
}

function appendAllFootageAudioTracks(
  inputArgs: string[],
  filterParts: string[],
  startIndex: number,
  footageList: readonly FootageAudioSource[],
  outputDurationSec: number,
  mixInputs: string[],
  activeTracks: AudioTrackKind[],
): number {
  let nextIdx = startIndex;
  let added = 0;
  for (let i = 0; i < footageList.length; i++) {
    const label = appendFootageAudioTrack(inputArgs, filterParts, nextIdx, i, footageList[i]!, outputDurationSec);
    if (label !== null) {
      nextIdx += 1;
      mixInputs.push(label);
      added += 1;
    }
  }
  if (added > 0 && !activeTracks.includes("footage")) activeTracks.push("footage");
  return nextIdx;
}

/**
 * Pure FFmpeg audio `filter_complex` builder supporting clipAudio, bgm, voiceover, timestamped sfx[]
 * (path or bundled preset), and footage shot audio tracks (`atrim`, chained `atempo`, `afade`, `adelay`),
 * with stereo 48 kHz normalization, `sidechaincompress` ducking, `amix` (`normalize=0`), `alimiter`, and optional `loudnorm`.
 */
export function buildAudioFilterGraph(params: {
  outputDurationSec: number;
  clipAudioSource?: { path: string; startSec: number };
  audioConfig?: AudioConfigV2;
  footageAudioSources?: FootageAudioSource[];
  baseInputIndex: number;
  loudnormMeasured?: LoudnormMeasuredParams;
}): AudioFilterGraphResult {
  const inputArgs: string[] = [];
  const filterParts: string[] = [];
  const activeTracks: AudioTrackKind[] = [];
  const mixInputs: string[] = [];
  let nextIdx = params.baseInputIndex;
  const clipCfg = params.audioConfig?.clipAudio ?? { enabled: true, volumeDb: 0, fadeInSec: 0, fadeOutSec: 0 };
  if (params.clipAudioSource && clipCfg.enabled) {
    mixInputs.push(appendClipAudioTrack(inputArgs, filterParts, nextIdx++, params.clipAudioSource, clipCfg, params.outputDurationSec));
    activeTracks.push("clipAudio");
  }
  let bgmLabel = params.audioConfig?.bgm
    ? appendBgmTrack(inputArgs, filterParts, nextIdx++, params.audioConfig.bgm, params.outputDurationSec)
    : undefined;
  if (bgmLabel) activeTracks.push("bgm");
  const duckCfg = params.audioConfig?.ducking ?? { enabled: true, thresholdDb: -26, ratio: 6, attackMs: 25, releaseMs: 280 };
  const willDuck = Boolean(bgmLabel && params.audioConfig?.voiceover && duckCfg.enabled);
  if (params.audioConfig?.voiceover) {
    const voOut = appendVoiceoverTrack(inputArgs, filterParts, nextIdx++, params.audioConfig.voiceover, params.outputDurationSec, willDuck);
    if (bgmLabel && voOut.sidechainLabel) bgmLabel = applyBgmDucking(filterParts, bgmLabel, voOut.sidechainLabel, duckCfg);
    if (bgmLabel) mixInputs.push(bgmLabel);
    mixInputs.push(voOut.mixLabel);
    activeTracks.push("voiceover");
  } else if (bgmLabel) {
    mixInputs.push(bgmLabel);
  }
  nextIdx = appendAllSfxTracks(inputArgs, filterParts, nextIdx, params.audioConfig?.sfx ?? [], params.outputDurationSec, mixInputs, activeTracks);
  appendAllFootageAudioTracks(inputArgs, filterParts, nextIdx, params.footageAudioSources ?? [], params.outputDurationSec, mixInputs, activeTracks);
  if (mixInputs.length === 0) {
    return { inputArgs: [], filterParts: [], mapAudioLabel: null, activeTracks: [], duckingApplied: false };
  }
  const mapAudioLabel = appendFinalAudioMix(
    filterParts,
    mixInputs,
    Boolean(params.audioConfig?.normalizeLoudness),
    params.loudnormMeasured,
  );
  return { inputArgs, filterParts, mapAudioLabel, activeTracks, duckingApplied: willDuck };
}

const LOUDNORM_TIMEOUT_MS = 60_000;
const LOUDNORM_MAX_STDERR_BYTES = 64 * 1024;

/**
 * Runs Pass 1 of broadcast 2-pass FFmpeg `loudnorm` (`I=-14:TP=-1.5:LRA=11`) across the
 * assembled audio mix. Returns `null` when audio is empty or unmeasurably silent (`-inf`).
 * Invokes `onWarning` (or `console.warn`) on actual FFmpeg/parse failures so errors are never swallowed silently.
 */
export async function measureAudioLoudnormPass1(params: {
  outputDurationSec: number;
  clipAudioSource?: { path: string; startSec: number };
  audioConfig?: AudioConfigV2;
  footageAudioSources?: FootageAudioSource[];
  onWarning?: (message: string) => void;
}): Promise<LoudnormMeasuredParams | null> {
  if (!params.audioConfig?.normalizeLoudness) return null;
  const emitWarning = (msg: string): void => {
    if (params.onWarning) params.onWarning(msg);
    else console.warn(`[vita-mockup-3d] ${msg}`);
  };
  const preGraph = buildAudioFilterGraph({
    outputDurationSec: params.outputDurationSec,
    ...(params.clipAudioSource ? { clipAudioSource: params.clipAudioSource } : {}),
    audioConfig: { ...params.audioConfig, normalizeLoudness: false },
    ...(params.footageAudioSources && params.footageAudioSources.length > 0
      ? { footageAudioSources: params.footageAudioSources }
      : {}),
    baseInputIndex: 0,
  });
  if (!preGraph.mapAudioLabel || preGraph.inputArgs.length === 0) return null;
  const measureParts = [
    ...preGraph.filterParts,
    `${preGraph.mapAudioLabel}loudnorm=I=-14:TP=-1.5:LRA=11:print_format=json[a_meas]`,
  ];
  const args = [
    "-hide_banner",
    "-v",
    "info",
    "-nostats",
    ...preGraph.inputArgs,
    "-filter_complex",
    measureParts.join(";"),
    "-map",
    "[a_meas]",
    "-f",
    "null",
    "-",
  ];
  try {
    const stderr = await new Promise<string>((resolve, reject) => {
      const proc = spawn("ffmpeg", args, { stdio: ["ignore", "ignore", "pipe"] });
      let buf = "";
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        proc.kill("SIGKILL");
        reject(new Error(`loudnorm pass1 timed out after ${LOUDNORM_TIMEOUT_MS}ms`));
      }, LOUDNORM_TIMEOUT_MS);
      proc.stderr.on("data", (chunk: Buffer) => {
        buf += chunk.toString("utf8");
        if (buf.length > LOUDNORM_MAX_STDERR_BYTES) {
          buf = buf.slice(buf.length - LOUDNORM_MAX_STDERR_BYTES);
        }
      });
      proc.on("error", (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(err);
      });
      proc.on("close", (code) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (code === 0) resolve(buf);
        else reject(new Error(`loudnorm pass1 exited ${code}: ${buf.trim().slice(-400)}`));
      });
    });
    const start = stderr.lastIndexOf("{");
    const end = stderr.lastIndexOf("}");
    if (start === -1 || end === -1 || end <= start) {
      emitWarning("loudnorm pass1 returned no JSON summary; falling back to 1-pass loudnorm.");
      return null;
    }
    const raw = JSON.parse(stderr.slice(start, end + 1)) as {
      input_i?: string;
      input_tp?: string;
      input_lra?: string;
      input_thresh?: string;
      target_offset?: string;
    };
    const isSilentInf =
      raw.input_i?.trim() === "-inf" ||
      raw.input_tp?.trim() === "-inf" ||
      raw.input_thresh?.trim() === "-inf";
    if (isSilentInf) {
      return null;
    }
    const nums = [
      Number(raw.input_i),
      Number(raw.input_tp),
      Number(raw.input_lra),
      Number(raw.input_thresh),
      Number(raw.target_offset),
    ];
    if (!nums.every((n) => Number.isFinite(n))) {
      emitWarning(`loudnorm pass1 returned non-finite measurements (${JSON.stringify(raw)}); falling back to 1-pass loudnorm.`);
      return null;
    }
    return {
      measuredI: nums[0]!.toFixed(2),
      measuredTp: nums[1]!.toFixed(2),
      measuredLra: nums[2]!.toFixed(2),
      measuredThresh: nums[3]!.toFixed(2),
      offset: nums[4]!.toFixed(2),
    };
  } catch (err) {
    emitWarning(`loudnorm pass1 failed (${err instanceof Error ? err.message : String(err)}); falling back to 1-pass loudnorm.`);
    return null;
  }
}
