#!/usr/bin/env node
/**
 * Real FFmpeg / ffprobe verification suite for T1:
 * (a) 44.1 kHz mono WAV -> buildAudioFilterGraph(..., normalizeLoudness: true) -> AAC -> 48000 Hz stereo
 * (b) 3-phrase WAV -> analyzeVoiceAudio (incl. zero-silence fallback & unclosed trailing silence)
 *     + distributeTextAcrossVoiceBeats preserving 100% Vietnamese stacked diacritics monotonically
 * (c) Real transparent RGBA PNG vs opaque white-bg RGB24 PNG vs real .mp4 in inspectMedia
 */

import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { buildAudioFilterGraph } from "../dist/audio.js";
import { encodeRgbaToPng, inspectMedia } from "../dist/media.js";
import { analyzeVoiceAudio, distributeTextAcrossVoiceBeats } from "../dist/voice-beat.js";

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WORKTREE_ROOT = path.resolve(__dirname, "..");

function resolveTestTempDir() {
  if (process.env.VITA_CACHE_DIR && process.env.VITA_CACHE_DIR.trim() !== "") {
    return path.join(path.resolve(process.env.VITA_CACHE_DIR), "t1-suite");
  }
  return path.join(WORKTREE_ROOT, ".tmp-T1", "suite");
}

async function ffprobeJson(filePath) {
  const { stdout } = await execFileAsync(
    "ffprobe",
    ["-v", "error", "-print_format", "json", "-show_streams", "-show_format", filePath],
    { maxBuffer: 4 * 1024 * 1024 },
  );
  return JSON.parse(stdout);
}

async function testLoudnormOutputs48kStereo(tmpDir) {
  const mono44kWav = path.join(tmpDir, "mono-44k.wav");
  const outAac = path.join(tmpDir, "loudnorm-out.m4a");

  await execFileAsync("ffmpeg", [
    "-y",
    "-v",
    "error",
    "-f",
    "lavfi",
    "-i",
    "sine=frequency=440:sample_rate=44100:duration=1.5",
    "-ac",
    "1",
    "-ar",
    "44100",
    "-c:a",
    "pcm_s16le",
    mono44kWav,
  ]);

  const inputMeta = await ffprobeJson(mono44kWav);
  const inputAudio = inputMeta.streams.find((s) => s.codec_type === "audio");
  assert.ok(inputAudio, "Expected audio stream on synthetic mono WAV");
  assert.equal(inputAudio.sample_rate, "44100");
  assert.equal(inputAudio.channels, 1);

  const graph = buildAudioFilterGraph({
    outputDurationSec: 1.5,
    clipAudioSource: { path: mono44kWav, startSec: 0 },
    audioConfig: {
      normalizeLoudness: true,
    },
    baseInputIndex: 0,
  });

  assert.equal(graph.mapAudioLabel, "[a_out]");
  const joined = graph.filterParts.join(";");
  assert.ok(
    joined.includes("loudnorm=I=-14:TP=-1.5:LRA=11,aformat=sample_rates=48000:channel_layouts=stereo"),
    `Expected aformat=sample_rates=48000:channel_layouts=stereo immediately after loudnorm, got: ${joined}`,
  );

  await execFileAsync("ffmpeg", [
    "-y",
    "-v",
    "error",
    ...graph.inputArgs,
    "-filter_complex",
    joined,
    "-map",
    graph.mapAudioLabel,
    "-c:a",
    "aac",
    "-b:a",
    "192k",
    outAac,
  ]);

  const outMeta = await ffprobeJson(outAac);
  const outAudio = outMeta.streams.find((s) => s.codec_type === "audio");
  assert.ok(outAudio, "Expected audio stream on loudnorm AAC output");
  assert.equal(outAudio.sample_rate, "48000", `Expected 48000 Hz after loudnorm, got ${outAudio.sample_rate}`);
  assert.equal(outAudio.channels, 2, `Expected stereo (2 ch) after loudnorm, got ${outAudio.channels}`);

  return { inputRate: inputAudio.sample_rate, outputRate: outAudio.sample_rate, outputChannels: outAudio.channels };
}

async function testVoiceBeatAndVietnameseDistribution(tmpDir) {
  // 3-phrase WAV:
  //   0.00 - 0.30 silence
  //   0.30 - 1.10 tone 440Hz (phrase 0)
  //   1.10 - 1.60 silence
  //   1.60 - 2.60 tone 520Hz (phrase 1)
  //   2.60 - 3.15 silence
  //   3.15 - 3.95 tone 600Hz (phrase 2)
  //   3.95 - 4.45 trailing silence
  const threePhraseWav = path.join(tmpDir, "three-phrases.wav");
  await execFileAsync("ffmpeg", [
    "-y",
    "-v",
    "error",
    "-f",
    "lavfi",
    "-i",
    "anullsrc=r=48000:cl=mono:d=0.30",
    "-f",
    "lavfi",
    "-i",
    "sine=frequency=440:sample_rate=48000:duration=0.80",
    "-f",
    "lavfi",
    "-i",
    "anullsrc=r=48000:cl=mono:d=0.50",
    "-f",
    "lavfi",
    "-i",
    "sine=frequency=520:sample_rate=48000:duration=1.00",
    "-f",
    "lavfi",
    "-i",
    "anullsrc=r=48000:cl=mono:d=0.55",
    "-f",
    "lavfi",
    "-i",
    "sine=frequency=600:sample_rate=48000:duration=0.80",
    "-f",
    "lavfi",
    "-i",
    "anullsrc=r=48000:cl=mono:d=0.50",
    "-filter_complex",
    "[0:a][1:a][2:a][3:a][4:a][5:a][6:a]concat=n=7:v=0:a=1[a]",
    "-map",
    "[a]",
    "-c:a",
    "pcm_s16le",
    threePhraseWav,
  ]);

  const report = await analyzeVoiceAudio(threePhraseWav, {
    noiseDb: -32,
    minSilenceSec: 0.25,
    paddingSec: 0.04,
  });

  assert.equal(report.segments.length, 3, `Expected 3 segments, got ${JSON.stringify(report.segments)}`);
  const expected = [
    [0.30, 1.10],
    [1.60, 2.60],
    [3.15, 3.95],
  ];
  for (let i = 0; i < expected.length; i++) {
    const seg = report.segments[i];
    const [expStart, expEnd] = expected[i];
    assert.equal(seg.index, i);
    assert.ok(
      Math.abs(seg.startSec - expStart) <= 0.10,
      `Segment ${i} start ${seg.startSec}s outside ±0.10s of ${expStart}s`,
    );
    assert.ok(
      Math.abs(seg.endSec - expEnd) <= 0.10,
      `Segment ${i} end ${seg.endSec}s outside ±0.10s of ${expEnd}s`,
    );
    if (i > 0) {
      assert.ok(seg.startSec >= report.segments[i - 1].endSec, "Segments must not overlap");
    }
  }
  assert.ok(report.silences.length >= 4, `Expected >= 4 silence gaps (incl. leading & trailing), got ${report.silences.length}`);

  // Also test continuous zero-silence fallback -> [0, durationSec]
  const continuousWav = path.join(tmpDir, "continuous-speech.wav");
  await execFileAsync("ffmpeg", [
    "-y",
    "-v",
    "error",
    "-f",
    "lavfi",
    "-i",
    "sine=frequency=440:sample_rate=48000:duration=1.20",
    "-c:a",
    "pcm_s16le",
    continuousWav,
  ]);
  const contReport = await analyzeVoiceAudio(continuousWav);
  assert.equal(contReport.silences.length, 0);
  assert.equal(contReport.segments.length, 1);
  assert.equal(contReport.segments[0].startSec, 0);
  assert.ok(Math.abs(contReport.segments[0].endSec - contReport.durationSec) <= 0.01);

  // Also test trailing silence ending right at EOF (unclosed or closed at EOF by ffmpeg)
  const trailingSilenceWav = path.join(tmpDir, "trailing-silence.wav");
  await execFileAsync("ffmpeg", [
    "-y",
    "-v",
    "error",
    "-f",
    "lavfi",
    "-i",
    "sine=frequency=440:sample_rate=48000:duration=0.70",
    "-f",
    "lavfi",
    "-i",
    "anullsrc=r=48000:cl=mono:d=0.80",
    "-filter_complex",
    "[0:a][1:a]concat=n=2:v=0:a=1[a]",
    "-map",
    "[a]",
    "-c:a",
    "pcm_s16le",
    trailingSilenceWav,
  ]);
  const trailStderr = (
    await execFileAsync("ffmpeg", [
      "-v",
      "info",
      "-i",
      trailingSilenceWav,
      "-af",
      "silencedetect=noise=-32dB:d=0.25",
      "-f",
      "null",
      "-",
    ])
  ).stderr;
  const trailReport = await analyzeVoiceAudio(trailingSilenceWav);
  assert.equal(trailReport.segments.length, 1);
  assert.ok(Math.abs(trailReport.segments[0].startSec - 0.0) <= 0.05);
  assert.ok(Math.abs(trailReport.segments[0].endSec - 0.70) <= 0.10);
  assert.equal(trailReport.silences.length, 1);
  assert.ok(Math.abs(trailReport.silences[0].endSec - trailReport.durationSec) <= 0.02);

  // Also test micro-glitch dropping (< 0.06s tone burst inside silence)
  const glitchWav = path.join(tmpDir, "micro-glitch.wav");
  await execFileAsync("ffmpeg", [
    "-y",
    "-v",
    "error",
    "-f",
    "lavfi",
    "-i",
    "sine=frequency=440:sample_rate=48000:duration=0.60",
    "-f",
    "lavfi",
    "-i",
    "anullsrc=r=48000:cl=mono:d=0.40",
    "-f",
    "lavfi",
    "-i",
    "sine=frequency=800:sample_rate=48000:duration=0.03",
    "-f",
    "lavfi",
    "-i",
    "anullsrc=r=48000:cl=mono:d=0.40",
    "-f",
    "lavfi",
    "-i",
    "sine=frequency=520:sample_rate=48000:duration=0.60",
    "-filter_complex",
    "[0:a][1:a][2:a][3:a][4:a]concat=n=5:v=0:a=1[a]",
    "-map",
    "[a]",
    "-c:a",
    "pcm_s16le",
    glitchWav,
  ]);
  const glitchReport = await analyzeVoiceAudio(glitchWav, {
    noiseDb: -32,
    minSilenceSec: 0.25,
    paddingSec: 0.04,
  });
  assert.equal(glitchReport.segments.length, 2, `Expected 0.03s micro-glitch dropped leaving 2 segments, got ${JSON.stringify(glitchReport.segments)}`);
  assert.ok(glitchReport.segments[0].endSec <= glitchReport.segments[1].startSec);

  // Also test clamped padding when gap (0.05s) < 2 * paddingSec (0.08s) -> zero overlap
  const tightGapWav = path.join(tmpDir, "tight-gap.wav");
  await execFileAsync("ffmpeg", [
    "-y",
    "-v",
    "error",
    "-f",
    "lavfi",
    "-i",
    "sine=frequency=440:sample_rate=48000:duration=0.50",
    "-f",
    "lavfi",
    "-i",
    "anullsrc=r=48000:cl=mono:d=0.05",
    "-f",
    "lavfi",
    "-i",
    "sine=frequency=520:sample_rate=48000:duration=0.50",
    "-filter_complex",
    "[0:a][1:a][2:a]concat=n=3:v=0:a=1[a]",
    "-map",
    "[a]",
    "-c:a",
    "pcm_s16le",
    tightGapWav,
  ]);
  const tightReport = await analyzeVoiceAudio(tightGapWav, {
    noiseDb: -32,
    minSilenceSec: 0.03,
    paddingSec: 0.04,
  });
  assert.equal(tightReport.segments.length, 2, `Expected 2 tight-gap segments, got ${JSON.stringify(tightReport.segments)}`);
  assert.ok(
    tightReport.segments[0].endSec <= tightReport.segments[1].startSec,
    `Padding must clamp to midpoint without overlapping: ${JSON.stringify(tightReport.segments)}`,
  );

  // Vietnamese stacked diacritics: both clause-aligned (3 clauses) and proportional fallback (no punctuation)
  const viClauseText = "Khởi động ấn tượng, bảo mật vững chắc, nâng tầm trải nghiệm!";
  const expectedClauseWords = viClauseText.split(/\s+/);
  const alignedWords = distributeTextAcrossVoiceBeats(viClauseText, report.segments);
  assert.deepEqual(
    alignedWords.map((w) => w.word),
    expectedClauseWords,
    "Clause-aligned distribution must preserve 100% of words and stacked Vietnamese diacritics",
  );
  assert.equal(new Set(alignedWords.map((w) => w.segmentIndex)).size, 3);
  for (let i = 0; i < alignedWords.length; i++) {
    assert.ok(alignedWords[i].startSec <= alignedWords[i].endSec);
    if (i > 0) {
      assert.ok(alignedWords[i].startSec >= alignedWords[i - 1].endSec, "Timestamps must be monotonic non-overlapping");
      assert.ok(alignedWords[i].segmentIndex >= alignedWords[i - 1].segmentIndex);
    }
  }

  const viPlainText = "Ứng dụng Việt Nam siêu mượt mà với dữ liệu chuẩn xác tuyệt đối";
  const expectedPlainWords = viPlainText.split(/\s+/);
  const propWords = distributeTextAcrossVoiceBeats(viPlainText, report.segments);
  assert.deepEqual(
    propWords.map((w) => w.word),
    expectedPlainWords,
    "Proportional distribution must preserve 100% of words and Vietnamese diacritics",
  );
  assert.equal(new Set(propWords.map((w) => w.segmentIndex)).size, 3);
  for (let i = 1; i < propWords.length; i++) {
    assert.ok(propWords[i].startSec >= propWords[i - 1].endSec, "Proportional timestamps must be monotonic");
  }

  // Error validation checks
  assert.throws(() => distributeTextAcrossVoiceBeats("Xin chào", []), /non-empty/);
  assert.throws(() => distributeTextAcrossVoiceBeats("   ", report.segments), /at least one word/);
  await assert.rejects(() => analyzeVoiceAudio(threePhraseWav, { minSilenceSec: -1 }), /minSilenceSec/);
  await assert.rejects(() => analyzeVoiceAudio(threePhraseWav, { paddingSec: -0.1 }), /paddingSec/);
  await assert.rejects(() => analyzeVoiceAudio(threePhraseWav, { noiseDb: 5 }), /noiseDb/);

  return {
    segments: report.segments,
    silenceCount: report.silences.length,
    trailingSilenceHasUnclosedStart: trailStderr.includes("silence_start") && !trailStderr.includes("silence_end"),
    alignedWordCount: alignedWords.length,
    propWordCount: propWords.length,
  };
}

async function testMediaImageHygieneAndVideoUnchanged(tmpDir) {
  const w = 100;
  const h = 100;

  // 1. Transparent RGBA PNG (transparent corners, opaque green circle/box in center)
  const transRgba = new Uint8Array(w * h * 4);
  for (let y = 25; y < 75; y++) {
    for (let x = 25; x < 75; x++) {
      const off = (y * w + x) * 4;
      transRgba[off] = 16;
      transRgba[off + 1] = 185;
      transRgba[off + 2] = 129;
      transRgba[off + 3] = 255;
    }
  }
  const transPng = path.join(tmpDir, "logo-transparent.png");
  await encodeRgbaToPng(transRgba, w, h, transPng);

  // 2. Opaque white-bg RGB24 PNG (solid white border, dark emblem in center)
  const opaqueWhitePng = path.join(tmpDir, "logo-opaque-white.png");
  await execFileAsync("ffmpeg", [
    "-y",
    "-v",
    "error",
    "-f",
    "lavfi",
    "-i",
    `color=c=white:s=${w}x${h}:d=1`,
    "-vf",
    "drawbox=x=25:y=25:w=50:h=50:color=0x112233:t=fill",
    "-frames:v",
    "1",
    "-pix_fmt",
    "rgb24",
    opaqueWhitePng,
  ]);

  // 3. Opaque white-bg RGBA PNG (has alpha channel, zero transparent pixels -> still opaque card!)
  const opaqueRgba = new Uint8Array(w * h * 4);
  opaqueRgba.fill(255);
  for (let y = 25; y < 75; y++) {
    for (let x = 25; x < 75; x++) {
      const off = (y * w + x) * 4;
      opaqueRgba[off] = 17;
      opaqueRgba[off + 1] = 34;
      opaqueRgba[off + 2] = 51;
      opaqueRgba[off + 3] = 255;
    }
  }
  const opaqueRgbaPng = path.join(tmpDir, "logo-opaque-rgba.png");
  await encodeRgbaToPng(opaqueRgba, w, h, opaqueRgbaPng);

  // 4. Opaque white-bg JPEG (mjpeg still image)
  const opaqueWhiteJpg = path.join(tmpDir, "logo-opaque-white.jpg");
  await execFileAsync("ffmpeg", [
    "-y",
    "-v",
    "error",
    "-f",
    "lavfi",
    "-i",
    `color=c=white:s=${w}x${h}:d=1`,
    "-vf",
    "drawbox=x=25:y=25:w=50:h=50:color=0x112233:t=fill",
    "-frames:v",
    "1",
    opaqueWhiteJpg,
  ]);

  // 5. Real MP4 video clip (should NOT receive image-only hygiene fields)
  const videoMp4 = path.join(tmpDir, "clip-video.mp4");
  await execFileAsync("ffmpeg", [
    "-y",
    "-v",
    "error",
    "-f",
    "lavfi",
    "-i",
    "color=c=0x182030:s=160x90:r=30:d=0.5",
    "-c:v",
    "libx264",
    "-pix_fmt",
    "yuv420p",
    videoMp4,
  ]);

  const transInfo = await inspectMedia(transPng);
  assert.equal(transInfo.isImage, true);
  assert.equal(transInfo.hasAlphaChannel, true);
  assert.equal(transInfo.hasTransparentPixels, true);
  assert.equal(transInfo.likelyOpaqueCard, false);
  assert.equal(transInfo.recommendedLogoAction, "ready");
  assert.ok(Array.isArray(transInfo.cornerRgb) && transInfo.cornerRgb.length === 3);

  const whiteInfo = await inspectMedia(opaqueWhitePng);
  assert.equal(whiteInfo.isImage, true);
  assert.equal(whiteInfo.hasAlphaChannel, false);
  assert.equal(whiteInfo.hasTransparentPixels, false);
  assert.ok(whiteInfo.opaqueCornerUniformity >= 0.85, `Expected uniformity >= 0.85, got ${whiteInfo.opaqueCornerUniformity}`);
  assert.deepEqual(whiteInfo.cornerRgb, [255, 255, 255]);
  assert.equal(whiteInfo.likelyOpaqueCard, true);
  assert.equal(whiteInfo.recommendedLogoAction, "strip_solid_bg_or_match_bg");

  const opaqueRgbaInfo = await inspectMedia(opaqueRgbaPng);
  assert.equal(opaqueRgbaInfo.isImage, true);
  assert.equal(opaqueRgbaInfo.hasAlphaChannel, true);
  assert.equal(opaqueRgbaInfo.hasTransparentPixels, false);
  assert.equal(opaqueRgbaInfo.likelyOpaqueCard, true);
  assert.equal(opaqueRgbaInfo.recommendedLogoAction, "strip_solid_bg_or_match_bg");

  const jpgInfo = await inspectMedia(opaqueWhiteJpg);
  assert.equal(jpgInfo.isImage, true);
  assert.equal(jpgInfo.hasTransparentPixels, false);
  assert.equal(jpgInfo.likelyOpaqueCard, true);
  assert.equal(jpgInfo.recommendedLogoAction, "strip_solid_bg_or_match_bg");

  const videoInfo = await inspectMedia(videoMp4);
  assert.equal(videoInfo.isImage, undefined);
  assert.equal("isImage" in videoInfo, false);
  assert.equal("hasAlphaChannel" in videoInfo, false);
  assert.equal("hasTransparentPixels" in videoInfo, false);
  assert.equal("opaqueCornerUniformity" in videoInfo, false);
  assert.equal("cornerRgb" in videoInfo, false);
  assert.equal("likelyOpaqueCard" in videoInfo, false);
  assert.equal("recommendedLogoAction" in videoInfo, false);

  return {
    transparent: {
      hasAlphaChannel: transInfo.hasAlphaChannel,
      hasTransparentPixels: transInfo.hasTransparentPixels,
      opaqueCornerUniformity: transInfo.opaqueCornerUniformity,
      recommendedLogoAction: transInfo.recommendedLogoAction,
    },
    opaqueWhite: {
      hasAlphaChannel: whiteInfo.hasAlphaChannel,
      hasTransparentPixels: whiteInfo.hasTransparentPixels,
      opaqueCornerUniformity: whiteInfo.opaqueCornerUniformity,
      cornerRgb: whiteInfo.cornerRgb,
      likelyOpaqueCard: whiteInfo.likelyOpaqueCard,
      recommendedLogoAction: whiteInfo.recommendedLogoAction,
    },
    opaqueWhiteJpg: {
      videoCodec: jpgInfo.videoCodec,
      opaqueCornerUniformity: jpgInfo.opaqueCornerUniformity,
      recommendedLogoAction: jpgInfo.recommendedLogoAction,
    },
    videoKeys: Object.keys(videoInfo),
  };
}

async function main() {
  const tmpDir = resolveTestTempDir();
  await rm(tmpDir, { recursive: true, force: true });
  await mkdir(tmpDir, { recursive: true });
  try {
    const audioReport = await testLoudnormOutputs48kStereo(tmpDir);
    const voiceReport = await testVoiceBeatAndVietnameseDistribution(tmpDir);
    const mediaReport = await testMediaImageHygieneAndVideoUnchanged(tmpDir);
    console.log(
      JSON.stringify(
        {
          ok: true,
          suite: "v4-audio-media-voice",
          audioReport,
          voiceReport,
          mediaReport,
        },
        null,
        2,
      ),
    );
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
