/**
 * The clip sound of a multi-shot scene as one track of exactly the video's length: each layer's
 * sound at its own shot's time, speed and end. Step 3 and the remux mix it like any other input.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { PEAK_LIMITER } from "./audio.js";
import { runFfmpeg } from "./ffmpeg.js";
import type { ResolvedDeviceLayer, NormalizedTimeline } from "../scene/schema.js";
import type { LayerClip } from "./screen.js";

const RATE = 48000;

interface Sound {
  input: string;
  /** Range on the input's own clock. */
  startSec: number;
  endSec: number;
  playbackRate: number;
  /** Where it starts in the video, and how long it may run at most. */
  delaySec: number;
  maxSec: number;
}

function soundsOf(timeline: NormalizedTimeline, clips: Map<ResolvedDeviceLayer, LayerClip>): Sound[] {
  const sounds: Sound[] = [];
  for (const shot of timeline.shots) {
    // Two devices showing the same clip in the same way are heard once.
    const heard = new Set<string>();
    for (const device of shot.devices) {
      const clip = clips.get(device);
      if (!clip || !clip.segment.keepAudio || !clip.probe.audio) continue;
      const { sourceStartSec, sourceEndSec, playAtSec, playbackRate } = clip.range;
      const maxSec = shot.frameCount / timeline.fps - playAtSec;
      const sound = {
        input: clip.media.input,
        startSec: clip.probe.videoStartTime + sourceStartSec,
        endSec: clip.probe.videoStartTime + Math.min(sourceEndSec, sourceStartSec + maxSec * playbackRate),
        playbackRate,
        delaySec: shot.outputStartFrame / timeline.fps + playAtSec,
        maxSec,
      };
      const key = JSON.stringify(sound);
      if (maxSec <= 0 || sound.endSec <= sound.startSec || heard.has(key)) continue;
      heard.add(key);
      sounds.push(sound);
    }
  }
  return sounds;
}

/** `atempo` keeps the pitch; each stage is kept between 0.5 and 2, where it blends rather than skips. */
function tempoFilters(rate: number): string[] {
  const stages: number[] = [];
  let rest = rate;
  for (; rest > 2; rest /= 2) stages.push(2);
  for (; rest < 0.5; rest *= 2) stages.push(0.5);
  if (Math.abs(rest - 1) > 1e-6) stages.push(rest);
  return stages.map((stage) => `atempo=${stage.toFixed(6)}`);
}

function bedArgs(sounds: Sound[], durationSec: number, outputPath: string): string[] {
  const total = Math.round(durationSec * RATE);
  const chains = sounds.map((sound, i) => {
    const delay = Math.round(sound.delaySec * RATE);
    const filters = [
      // Trimmed by timestamp first; resampling then turns gaps, including a late start, into silence.
      `atrim=start=${sound.startSec.toFixed(6)}:end=${sound.endSec.toFixed(6)}`,
      `asetpts=PTS-${sound.startSec.toFixed(6)}/TB`,
      `aresample=${RATE}:async=1:first_pts=0`,
      "aformat=channel_layouts=stereo",
      ...tempoFilters(sound.playbackRate),
      `atrim=end_sample=${Math.round(sound.maxSec * RATE)}`,
      ...(delay > 0 ? [`adelay=delays=${delay}S:all=1`] : []),
    ];
    return `[${i}:a:0]${filters.join(",")}[s${i}]`;
  });
  const labels = sounds.map((_, i) => `[s${i}]`).join("");
  chains.push(
    `anullsrc=channel_layout=stereo:sample_rate=${RATE},atrim=end_sample=${total}[silence]`,
    `[silence]${labels}amix=inputs=${sounds.length + 1}:duration=first:normalize=0,${PEAK_LIMITER},apad,atrim=end_sample=${total}[bed]`,
  );
  return [
    "-y", "-v", "error",
    // Input timestamps as stored, so late-starting files are cut at the right time.
    "-copyts",
    ...sounds.flatMap((sound) => ["-vn", "-i", sound.input]),
    "-filter_complex", chains.join(";"),
    // Limited here too: a scene without text or music puts this file into the video as it is.
    "-map", "[bed]", "-c:a", "pcm_f32le", outputPath,
  ];
}

export interface ClipSoundBed {
  path: string;
  dispose(): Promise<void>;
}

/** `null` when no clip is to be heard. */
export async function renderClipSoundBed(
  timeline: NormalizedTimeline,
  clips: Map<ResolvedDeviceLayer, LayerClip>,
): Promise<ClipSoundBed | null> {
  if (timeline.audio?.clipAudio?.enabled === false) return null;
  const sounds = soundsOf(timeline, clips);
  if (sounds.length === 0) return null;
  const directory = await mkdtemp(path.join(tmpdir(), "vita-sound-"));
  const dispose = () => rm(directory, { recursive: true, force: true });
  const bed = path.join(directory, "clips.wav");
  try {
    await runFfmpeg(bedArgs(sounds, timeline.outputDurationSec, bed), "clip sound");
  } catch (err) {
    await dispose();
    throw err;
  }
  return { path: bed, dispose };
}
