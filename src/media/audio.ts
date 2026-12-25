import { stat } from "node:fs/promises";
import { z } from "zod";
import { ffprobe } from "./ffmpeg.js";
import type { AudioConfigV2, NormalizedTimeline, SfxTrackConfig } from "../scene/schema.js";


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

export interface AudioFilterGraphResult {
  inputArgs: string[];
  filterParts: string[];
  mapAudioLabel: string | null;
  activeTracks: Array<"clipAudio" | "bgm" | "voiceover" | "sfx">;
  duckingApplied: boolean;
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
  const parsed = ffprobeAudioSchema.parse(await ffprobe(["-show_streams", "-show_format", filePath]));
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
  for (const sfx of audio.sfx ?? []) await inspectAudioStream(sfx.path);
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
  inputArgs.push("-i", sfx.path);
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

/**
 * Works at four times the rate, so it also sees peaks between samples, and leaves room for what AAC adds.
 * Only `aresample` holds that rate: after `aformat` FFmpeg may go back to 48 kHz before the limiter.
 */
export const PEAK_LIMITER = "aresample=192000,aformat=channel_layouts=stereo,alimiter=limit=0.7:level=0,aresample=48000,aformat=channel_layouts=stereo";

function appendFinalAudioMix(
  filterParts: string[],
  mixInputs: string[],
  normalizeLoudness: boolean,
  outputDurationSec: number,
): string {
  const loudness = normalizeLoudness ? `alimiter=limit=0.95:level=0,loudnorm=I=-14:TP=-1.5:LRA=11,${PEAK_LIMITER}` : PEAK_LIMITER;
  // Exactly the video's length (loudnorm also changes the rate), so the output needs no `-shortest`.
  const postChain = `${loudness},apad,atrim=end_sample=${Math.round(outputDurationSec * 48000)}`;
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
  activeTracks: Array<"clipAudio" | "bgm" | "voiceover" | "sfx">,
): number {
  let nextIdx = startIndex;
  for (let i = 0; i < sfxList.length; i++) {
    mixInputs.push(appendSfxTrack(inputArgs, filterParts, nextIdx++, i, sfxList[i]!, outputDurationSec));
  }
  if (sfxList.length > 0 && !activeTracks.includes("sfx")) activeTracks.push("sfx");
  return nextIdx;
}

/**
 * Pure FFmpeg audio `filter_complex` builder supporting clipAudio, bgm, voiceover, and timestamped sfx[],
 * stereo 48 kHz normalization, `sidechaincompress` ducking, `amix` (`normalize=0`), `alimiter`, and optional `loudnorm`.
 */
export function buildAudioFilterGraph(params: {
  outputDurationSec: number;
  clipAudioSource?: { path: string; startSec: number };
  audioConfig?: AudioConfigV2;
  baseInputIndex: number;
}): AudioFilterGraphResult {
  const inputArgs: string[] = [];
  const filterParts: string[] = [];
  const activeTracks: Array<"clipAudio" | "bgm" | "voiceover" | "sfx"> = [];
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
  appendAllSfxTracks(inputArgs, filterParts, nextIdx, params.audioConfig?.sfx ?? [], params.outputDurationSec, mixInputs, activeTracks);
  if (mixInputs.length === 0) {
    return { inputArgs: [], filterParts: [], mapAudioLabel: null, activeTracks: [], duckingApplied: false };
  }
  // Alone, a click or the hiss of a recording would be raised to the loudness of music.
  const normalizeLoudness = params.audioConfig?.normalizeLoudness ?? Boolean(params.audioConfig?.bgm ?? params.audioConfig?.voiceover);
  const mapAudioLabel = appendFinalAudioMix(filterParts, mixInputs, normalizeLoudness, params.outputDurationSec);
  return { inputArgs, filterParts, mapAudioLabel, activeTracks, duckingApplied: willDuck };
}
