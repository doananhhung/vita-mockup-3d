import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { inspectAudioStream } from "./audio.js";

const execFileAsync = promisify(execFile);

const DEFAULT_NOISE_DB = -32;
const DEFAULT_MIN_SILENCE_SEC = 0.25;
const DEFAULT_PADDING_SEC = 0.04;
const MIN_SPEECH_SEGMENT_SEC = 0.06;

const SILENCE_EVENT_RE = /silence_(start|end):\s*([-+]?\d+(?:\.\d+)?(?:e[-+]?\d+)?)/gi;
const PUNCTUATION_STRIP_RE = /[.,!?;:"'()[\]{}…\-–—]/g;

export interface VoiceSilenceGap {
  startSec: number;
  endSec: number;
  durationSec: number;
}

export interface VoicePhraseSegment {
  index: number;
  startSec: number;
  endSec: number;
  durationSec: number;
}

export interface VoiceAudioBeatReport {
  audioPath: string;
  durationSec: number;
  noiseDb: number;
  minSilenceSec: number;
  paddingSec: number;
  silences: VoiceSilenceGap[];
  segments: VoicePhraseSegment[];
}

export interface SyntheticTimedWord {
  word: string;
  startSec: number;
  endSec: number;
  segmentIndex: number;
}

export interface AnalyzeVoiceAudioOptions {
  noiseDb?: number;
  minSilenceSec?: number;
  paddingSec?: number;
}

function roundSec(value: number): number {
  return Number(value.toFixed(6));
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function validateAnalyzeOptions(options?: AnalyzeVoiceAudioOptions): {
  noiseDb: number;
  minSilenceSec: number;
  paddingSec: number;
} {
  const noiseDb = options?.noiseDb ?? DEFAULT_NOISE_DB;
  const minSilenceSec = options?.minSilenceSec ?? DEFAULT_MIN_SILENCE_SEC;
  const paddingSec = options?.paddingSec ?? DEFAULT_PADDING_SEC;
  if (!Number.isFinite(noiseDb) || noiseDb >= 0 || noiseDb < -120) {
    throw new Error(`Invalid noiseDb (${String(noiseDb)}): expected a finite value in [-120, 0)`);
  }
  if (!Number.isFinite(minSilenceSec) || minSilenceSec <= 0) {
    throw new Error(`Invalid minSilenceSec (${String(minSilenceSec)}): expected a finite value > 0`);
  }
  if (!Number.isFinite(paddingSec) || paddingSec < 0) {
    throw new Error(`Invalid paddingSec (${String(paddingSec)}): expected a finite value >= 0`);
  }
  return { noiseDb, minSilenceSec, paddingSec };
}

function parseSilenceGaps(stderr: string, durationSec: number): VoiceSilenceGap[] {
  const rawGaps: Array<{ startSec: number; endSec: number }> = [];
  let openStart: number | null = null;
  SILENCE_EVENT_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = SILENCE_EVENT_RE.exec(stderr)) !== null) {
    const kind = match[1]?.toLowerCase();
    const rawTime = Number(match[2]);
    if (!Number.isFinite(rawTime)) continue;
    const t = clamp(rawTime, 0, durationSec);
    if (kind === "start") {
      if (openStart === null) {
        openStart = t;
      }
    } else if (kind === "end") {
      const startSec = openStart ?? 0;
      rawGaps.push({ startSec, endSec: Math.max(startSec, t) });
      openStart = null;
    }
  }
  if (openStart !== null) {
    rawGaps.push({ startSec: openStart, endSec: durationSec });
  }

  rawGaps.sort((a, b) => a.startSec - b.startSec || a.endSec - b.endSec);
  const merged: VoiceSilenceGap[] = [];
  for (const gap of rawGaps) {
    if (gap.endSec - gap.startSec <= 1e-6) continue;
    const prev = merged[merged.length - 1];
    if (prev && gap.startSec <= prev.endSec + 1e-6) {
      const endSec = roundSec(Math.max(prev.endSec, gap.endSec));
      prev.endSec = endSec;
      prev.durationSec = roundSec(endSec - prev.startSec);
    } else {
      const startSec = roundSec(gap.startSec);
      const endSec = roundSec(gap.endSec);
      merged.push({
        startSec,
        endSec,
        durationSec: roundSec(endSec - startSec),
      });
    }
  }
  return merged;
}

function buildSpeechSegmentsFromSilences(
  silences: readonly VoiceSilenceGap[],
  durationSec: number,
  paddingSec: number,
): VoicePhraseSegment[] {
  const roundedDuration = roundSec(durationSec);
  if (silences.length === 0) {
    return [
      {
        index: 0,
        startSec: 0,
        endSec: roundedDuration,
        durationSec: roundedDuration,
      },
    ];
  }

  const rawSpeech: Array<{ startSec: number; endSec: number }> = [];
  let cursor = 0;
  for (const gap of silences) {
    if (gap.startSec > cursor) {
      rawSpeech.push({ startSec: cursor, endSec: gap.startSec });
    }
    cursor = Math.max(cursor, gap.endSec);
  }
  if (cursor < durationSec) {
    rawSpeech.push({ startSec: cursor, endSec: durationSec });
  }

  const kept = rawSpeech.filter((seg) => seg.endSec - seg.startSec >= MIN_SPEECH_SEGMENT_SEC);
  if (kept.length === 0) {
    return [];
  }

  const midBoundaries: number[] = [];
  for (let i = 0; i + 1 < kept.length; i++) {
    const cur = kept[i]!;
    const next = kept[i + 1]!;
    midBoundaries.push(roundSec((cur.endSec + next.startSec) * 0.5));
  }

  const segments: VoicePhraseSegment[] = [];
  for (let i = 0; i < kept.length; i++) {
    const cur = kept[i]!;
    const leftCap = i > 0 ? midBoundaries[i - 1]! : 0;
    const rightCap = i < midBoundaries.length ? midBoundaries[i]! : roundedDuration;
    const startSec = roundSec(clamp(cur.startSec - paddingSec, leftCap, cur.startSec));
    const endSec = roundSec(clamp(cur.endSec + paddingSec, cur.endSec, rightCap));
    if (endSec <= startSec) continue;
    segments.push({
      index: segments.length,
      startSec,
      endSec,
      durationSec: roundSec(endSec - startSec),
    });
  }
  return segments;
}

/**
 * Analyzes a voiceover audio file via FFmpeg `silencedetect` and returns non-overlapping
 * speech phrase segments with clamped padding and micro-glitch filtering.
 */
export async function analyzeVoiceAudio(
  audioPath: string,
  options?: AnalyzeVoiceAudioOptions,
): Promise<VoiceAudioBeatReport> {
  if (typeof audioPath !== "string" || audioPath.trim() === "") {
    throw new Error("analyzeVoiceAudio requires a non-empty audioPath");
  }
  const { noiseDb, minSilenceSec, paddingSec } = validateAnalyzeOptions(options);
  const streamInfo = await inspectAudioStream(audioPath);
  if (!Number.isFinite(streamInfo.durationSec) || streamInfo.durationSec <= 0) {
    throw new Error(`Audio file "${audioPath}" has invalid or zero duration (${String(streamInfo.durationSec)})`);
  }

  const { stderr } = await execFileAsync(
    "ffmpeg",
    [
      "-v",
      "info",
      "-i",
      audioPath,
      "-af",
      `silencedetect=noise=${noiseDb}dB:d=${minSilenceSec}`,
      "-f",
      "null",
      "-",
    ],
    { maxBuffer: 16 * 1024 * 1024 },
  );

  const silences = parseSilenceGaps(stderr, streamInfo.durationSec);
  const segments = buildSpeechSegmentsFromSilences(silences, streamInfo.durationSec, paddingSec);

  return {
    audioPath,
    durationSec: roundSec(streamInfo.durationSec),
    noiseDb,
    minSilenceSec,
    paddingSec,
    silences,
    segments,
  };
}

function measureWordWeight(word: string): number {
  const core = word.replace(PUNCTUATION_STRIP_RE, "").normalize("NFC");
  return Math.max(1, Array.from(core).length);
}

function splitTextIntoClauses(trimmedText: string, boundaryRe: RegExp): string[][] {
  return trimmedText
    .split(boundaryRe)
    .map((chunk) => chunk.trim())
    .filter((chunk) => chunk.length > 0)
    .map((chunk) => chunk.split(/\s+/).filter((word) => word.length > 0))
    .filter((words) => words.length > 0);
}

function allocateWordsProportionally(
  words: readonly string[],
  segments: readonly VoicePhraseSegment[],
): string[][] {
  const buckets: string[][] = segments.map(() => []);
  const totalDur = segments.reduce((sum, seg) => sum + seg.durationSec, 0);
  if (words.length < segments.length) {
    let minSegIdx = 0;
    for (let w = 0; w < words.length; w++) {
      const targetRatio = (w + 0.5) / words.length;
      let bestSeg = minSegIdx;
      let bestDist = Infinity;
      let accDur = 0;
      for (let s = 0; s < segments.length; s++) {
        const segDur = segments[s]!.durationSec;
        const midRatio = (accDur + segDur * 0.5) / totalDur;
        accDur += segDur;
        if (s < minSegIdx) continue;
        const maxAllowed = segments.length - (words.length - w);
        if (s > maxAllowed) break;
        const dist = Math.abs(midRatio - targetRatio);
        if (dist < bestDist) {
          bestDist = dist;
          bestSeg = s;
        }
      }
      buckets[bestSeg]!.push(words[w]!);
      minSegIdx = bestSeg + 1;
    }
    return buckets;
  }

  const weights = words.map(measureWordWeight);
  const totalWeight = weights.reduce((sum, weight) => sum + weight, 0);
  let wordIdx = 0;
  let cumWeight = 0;
  let cumDur = 0;

  for (let s = 0; s < segments.length; s++) {
    const seg = segments[s]!;
    cumDur += seg.durationSec;
    const targetCumWeight = totalWeight * (cumDur / totalDur);
    const remainingSegsAfter = segments.length - 1 - s;
    const maxEnd = words.length - remainingSegsAfter;
    const bucket = buckets[s]!;

    if (s === segments.length - 1) {
      while (wordIdx < words.length) {
        bucket.push(words[wordIdx]!);
        wordIdx += 1;
      }
    } else {
      while (wordIdx < maxEnd) {
        const nextCum = cumWeight + weights[wordIdx]!;
        const errStop = Math.abs(targetCumWeight - cumWeight);
        const errTake = Math.abs(targetCumWeight - nextCum);
        if (bucket.length === 0 || errTake <= errStop) {
          bucket.push(words[wordIdx]!);
          cumWeight = nextCum;
          wordIdx += 1;
        } else {
          break;
        }
      }
    }
  }
  return buckets;
}

function validateSegmentsForDistribution(segments: readonly VoicePhraseSegment[]): VoicePhraseSegment[] {
  if (!Array.isArray(segments) || segments.length === 0) {
    throw new Error("distributeTextAcrossVoiceBeats requires a non-empty segments array");
  }
  const validated: VoicePhraseSegment[] = [];
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i]!;
    if (
      !Number.isInteger(seg.index) ||
      seg.index < 0 ||
      !Number.isFinite(seg.startSec) ||
      !Number.isFinite(seg.endSec) ||
      seg.startSec < 0 ||
      seg.endSec <= seg.startSec
    ) {
      throw new Error(
        `Invalid speech segment at position ${i}: index=${String(seg.index)}, startSec=${String(seg.startSec)}, endSec=${String(seg.endSec)}`,
      );
    }
    const prev = validated[validated.length - 1];
    if (prev && seg.startSec < prev.endSec - 1e-6) {
      throw new Error(
        `Speech segments must be ordered and non-overlapping: segment ${i} starts at ${seg.startSec}s before previous ended at ${prev.endSec}s`,
      );
    }
    const startSec = prev ? Math.max(prev.endSec, seg.startSec) : seg.startSec;
    const endSec = seg.endSec;
    validated.push({
      index: seg.index,
      startSec,
      endSec,
      durationSec: endSec - startSec,
    });
  }
  return validated;
}

/**
 * Distributes Vietnamese/English plain text across detected speech segments while preserving
 * 100% of original word tokens and stacked diacritics with monotonic timestamps.
 */
export function distributeTextAcrossVoiceBeats(
  plainText: string,
  segments: readonly VoicePhraseSegment[],
): SyntheticTimedWord[] {
  if (typeof plainText !== "string") {
    throw new Error("distributeTextAcrossVoiceBeats requires plainText to be a string");
  }
  const trimmed = plainText.trim();
  const words = trimmed === "" ? [] : trimmed.split(/\s+/).filter((word) => word.length > 0);
  if (words.length === 0) {
    throw new Error("distributeTextAcrossVoiceBeats requires plainText with at least one word");
  }
  const validSegments = validateSegmentsForDistribution(segments);

  let buckets: string[][];
  if (validSegments.length === 1) {
    buckets = [[...words]];
  } else {
    const sentenceClauses = splitTextIntoClauses(trimmed, /(?<=[.!?;…])\s+|\r?\n+/);
    const phraseClauses = splitTextIntoClauses(trimmed, /(?<=[.!?;:,…])\s+|\r?\n+/);
    if (sentenceClauses.length === validSegments.length) {
      buckets = sentenceClauses;
    } else if (phraseClauses.length === validSegments.length) {
      buckets = phraseClauses;
    } else {
      buckets = allocateWordsProportionally(words, validSegments);
    }
  }

  const timedWords: SyntheticTimedWord[] = [];
  let prevEndSec = 0;
  for (let s = 0; s < validSegments.length; s++) {
    const seg = validSegments[s]!;
    const bucket = buckets[s]!;
    if (bucket.length === 0) continue;

    const weights = bucket.map((word) => measureWordWeight(word) + 1);
    const bucketTotalWeight = weights.reduce((sum, weight) => sum + weight, 0);
    const segStart = roundSec(Math.max(prevEndSec, seg.startSec));
    const segEnd = roundSec(Math.max(segStart, seg.endSec));
    const segSpan = segEnd - segStart;
    let cursor = segStart;

    for (let j = 0; j < bucket.length; j++) {
      const startSec = roundSec(Math.max(prevEndSec, cursor));
      const rawEnd =
        j === bucket.length - 1 ? segEnd : cursor + segSpan * (weights[j]! / bucketTotalWeight);
      const endSec = roundSec(clamp(rawEnd, startSec, segEnd));
      timedWords.push({
        word: bucket[j]!,
        startSec,
        endSec,
        segmentIndex: seg.index,
      });
      cursor = endSec;
      prevEndSec = endSec;
    }
  }

  return timedWords;
}
