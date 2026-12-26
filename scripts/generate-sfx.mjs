#!/usr/bin/env node
/**
 * Procedural Micro-SFX WAV Synthesizer (48 kHz, 16-bit PCM mono, zero clipping).
 *
 * Generates 6 deterministic, studio-grade UI & motion micro-SFX into `assets/sfx/`:
 * - tap_soft.wav      (~80 ms)  Soft tactile glass/capacitive tap
 * - lock_click.wav    (~140 ms) Crisp metallic latch/padlock snap
 * - whoosh_short.wav  (~260 ms) Filtered bandpass noise sweep
 * - pop_elevate.wav   (~120 ms) Bright rising pitch bubble/card pop
 * - shutter_close.wav (~180 ms) Low damped wooden/glass door thud + click
 * - brand_chime.wav   (~550 ms) Clean warm harmonic two-note chime
 */

import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SAMPLE_RATE = 48000;
const CHANNELS = 1;
const BITS_PER_SAMPLE = 16;
const MAX_PCM_AMP = 32767;
const TWO_PI = Math.PI * 2;

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_DIR = path.resolve(__dirname, "..", "assets", "sfx");

/** Deterministic PRNG (Mulberry32) so synthesized WAV files are reproducible bit-for-bit. */
function createRng(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Generate zero-mean Gaussian-ish white noise sample in [-1, 1]. */
function nextNoise(rng) {
  return (rng() + rng() + rng()) / 1.5 - 1.0;
}

/** RBJ biquad stateful filter supporting bandpass, lowpass, and highpass modes. */
function createBiquad() {
  let x1 = 0;
  let x2 = 0;
  let y1 = 0;
  let y2 = 0;
  let b0 = 1;
  let b1 = 0;
  let b2 = 0;
  let a1 = 0;
  let a2 = 0;

  function configure(mode, freqHz, q) {
    const safeFreq = Math.max(20, Math.min(SAMPLE_RATE * 0.45, freqHz));
    const safeQ = Math.max(0.2, q);
    const omega = (TWO_PI * safeFreq) / SAMPLE_RATE;
    const sinW = Math.sin(omega);
    const cosW = Math.cos(omega);
    const alpha = sinW / (2 * safeQ);
    const a0 = 1 + alpha;

    if (mode === "bandpass") {
      b0 = alpha / a0;
      b1 = 0;
      b2 = -alpha / a0;
    } else if (mode === "lowpass") {
      b0 = ((1 - cosW) * 0.5) / a0;
      b1 = (1 - cosW) / a0;
      b2 = ((1 - cosW) * 0.5) / a0;
    } else if (mode === "highpass") {
      b0 = ((1 + cosW) * 0.5) / a0;
      b1 = -(1 + cosW) / a0;
      b2 = ((1 + cosW) * 0.5) / a0;
    } else {
      throw new Error(`Unsupported biquad mode: ${mode}`);
    }
    a1 = (-2 * cosW) / a0;
    a2 = (1 - alpha) / a0;
  }

  function process(x0) {
    const y0 = b0 * x0 + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
    x2 = x1;
    x1 = x0;
    y2 = y1;
    y1 = y0;
    return y0;
  }

  return { configure, process };
}

/** Smooth raised-cosine fade-in/out envelope, DC removal, and peak normalization with headroom. */
function finalizeSamples(raw, { fadeInSec, fadeOutSec, targetPeak }) {
  const n = raw.length;
  const out = new Float64Array(n);

  // 1. Remove DC offset via gentle 24 Hz high-pass filter.
  const dcBlocker = createBiquad();
  dcBlocker.configure("highpass", 24, 0.707);
  for (let i = 0; i < n; i++) {
    out[i] = dcBlocker.process(raw[i]);
  }

  // 2. Apply smooth half-cosine fade-in and fade-out envelopes (guaranteed 0 at exact endpoints).
  const fadeInSamples = Math.max(2, Math.min(Math.floor(n * 0.45), Math.round(fadeInSec * SAMPLE_RATE)));
  const fadeOutSamples = Math.max(2, Math.min(Math.floor(n * 0.45), Math.round(fadeOutSec * SAMPLE_RATE)));

  for (let i = 0; i < fadeInSamples; i++) {
    const ratio = i / (fadeInSamples - 1);
    out[i] *= 0.5 * (1 - Math.cos(Math.PI * ratio));
  }
  for (let i = 0; i < fadeOutSamples; i++) {
    const ratio = i / (fadeOutSamples - 1);
    const idx = n - 1 - i;
    out[idx] *= 0.5 * (1 - Math.cos(Math.PI * ratio));
  }
  out[0] = 0;
  out[n - 1] = 0;

  // 3. Peak-normalize cleanly to targetPeak (< 1.0) so clipping is impossible.
  let maxAbs = 0;
  for (let i = 0; i < n; i++) {
    const a = Math.abs(out[i]);
    if (a > maxAbs) maxAbs = a;
  }
  const safeTarget = Math.max(0.05, Math.min(0.92, targetPeak));
  const gain = maxAbs > 1e-9 ? safeTarget / maxAbs : 0;
  for (let i = 0; i < n; i++) {
    out[i] *= gain;
  }
  return out;
}

/** Encode mono Float64Array in [-1, 1] into canonical 44-byte header 16-bit PCM WAV Buffer. */
function encodeWavMono16(samples) {
  const numSamples = samples.length;
  const dataBytes = numSamples * CHANNELS * (BITS_PER_SAMPLE / 8);
  const buffer = Buffer.alloc(44 + dataBytes);

  // RIFF chunk descriptor
  buffer.write("RIFF", 0, "ascii");
  buffer.writeUInt32LE(36 + dataBytes, 4);
  buffer.write("WAVE", 8, "ascii");

  // fmt sub-chunk
  buffer.write("fmt ", 12, "ascii");
  buffer.writeUInt32LE(16, 16); // PCM subchunk size
  buffer.writeUInt16LE(1, 20); // AudioFormat = 1 (PCM)
  buffer.writeUInt16LE(CHANNELS, 22);
  buffer.writeUInt32LE(SAMPLE_RATE, 24);
  buffer.writeUInt32LE(SAMPLE_RATE * CHANNELS * (BITS_PER_SAMPLE / 8), 28); // ByteRate
  buffer.writeUInt16LE(CHANNELS * (BITS_PER_SAMPLE / 8), 32); // BlockAlign
  buffer.writeUInt16LE(BITS_PER_SAMPLE, 34);

  // data sub-chunk
  buffer.write("data", 36, "ascii");
  buffer.writeUInt32LE(dataBytes, 40);

  let maxIntAbs = 0;
  for (let i = 0; i < numSamples; i++) {
    const clamped = Math.max(-1, Math.min(1, samples[i]));
    const pcm = Math.max(-MAX_PCM_AMP, Math.min(MAX_PCM_AMP, Math.round(clamped * MAX_PCM_AMP)));
    const absPcm = Math.abs(pcm);
    if (absPcm > maxIntAbs) maxIntAbs = absPcm;
    buffer.writeInt16LE(pcm, 44 + i * 2);
  }
  return { buffer, maxIntAbs };
}

/** 1. tap_soft.wav (~80 ms): soft tactile glass/capacitive tap. */
function synthesizeTapSoft() {
  const durationSec = 0.08;
  const n = Math.round(durationSec * SAMPLE_RATE);
  const buf = new Float64Array(n);
  const rng = createRng(0x10a1f001);
  const clickBp = createBiquad();
  clickBp.configure("bandpass", 2250, 2.2);

  let bodyPhase = 0;
  let glassPhase1 = 0;
  let glassPhase2 = 0;

  for (let i = 0; i < n; i++) {
    const t = i / SAMPLE_RATE;
    // Soft haptic pitch-dropped thump (420 Hz -> 165 Hz)
    const bodyFreq = 165 + 255 * Math.exp(-t / 0.008);
    bodyPhase += (TWO_PI * bodyFreq) / SAMPLE_RATE;
    const body = Math.sin(bodyPhase) * Math.exp(-t / 0.011);

    // Subtle glass-pane upper partials
    glassPhase1 += (TWO_PI * 1880) / SAMPLE_RATE;
    glassPhase2 += (TWO_PI * 3140) / SAMPLE_RATE;
    const glass =
      (Math.sin(glassPhase1) * 0.22 * Math.exp(-t / 0.007) +
        Math.sin(glassPhase2) * 0.11 * Math.exp(-t / 0.0045));

    // Tiny filtered contact transient
    const contact = clickBp.process(nextNoise(rng)) * 0.35 * Math.exp(-t / 0.0028);

    buf[i] = body * 0.85 + glass + contact;
  }

  return finalizeSamples(buf, { fadeInSec: 0.0012, fadeOutSec: 0.018, targetPeak: 0.72 });
}

/** 2. lock_click.wav (~140 ms): crisp metallic latch/padlock snap. */
function synthesizeLockClick() {
  const durationSec = 0.14;
  const n = Math.round(durationSec * SAMPLE_RATE);
  const buf = new Float64Array(n);
  const rng = createRng(0x20b2e002);

  const preBp = createBiquad();
  preBp.configure("bandpass", 3700, 3.0);
  const snapBp = createBiquad();
  snapBp.configure("bandpass", 4600, 2.5);

  const stage2Time = 0.024;
  let bodyPhase = 0;

  for (let i = 0; i < n; i++) {
    const t = i / SAMPLE_RATE;
    let s = 0;

    // Stage 1 (t = 0 ms): bolt engagement tick
    const preEnv = Math.exp(-t / 0.0055);
    const preTick =
      (Math.sin(TWO_PI * 1650 * t) * 0.25 + preBp.process(nextNoise(rng)) * 0.55) * preEnv;
    s += preTick * 0.55;

    // Stage 2 (t = 24 ms): crisp metallic padlock latch snap
    if (t >= stage2Time) {
      const dt = t - stage2Time;
      const bodyFreq = 185 + 165 * Math.exp(-dt / 0.006);
      bodyPhase += (TWO_PI * bodyFreq) / SAMPLE_RATE;
      const clunk = Math.sin(bodyPhase) * Math.exp(-dt / 0.014) * 0.62;

      // Metallic inharmonic modal ring
      const metal =
        Math.sin(TWO_PI * 2460 * dt) * Math.exp(-dt / 0.022) * 0.36 +
        Math.sin(TWO_PI * 3940 * dt) * Math.exp(-dt / 0.014) * 0.26 +
        Math.sin(TWO_PI * 5680 * dt) * Math.exp(-dt / 0.0085) * 0.16;

      const transient = snapBp.process(nextNoise(rng)) * Math.exp(-dt / 0.0045) * 0.85;
      s += clunk + metal + transient;
    }

    buf[i] = s;
  }

  return finalizeSamples(buf, { fadeInSec: 0.001, fadeOutSec: 0.024, targetPeak: 0.8 });
}

/** 3. whoosh_short.wav (~260 ms): filtered bandpass noise sweep. */
function synthesizeWhooshShort() {
  const durationSec = 0.26;
  const n = Math.round(durationSec * SAMPLE_RATE);
  const buf = new Float64Array(n);
  const rng = createRng(0x30c3d003);

  const bp1 = createBiquad();
  const bp2 = createBiquad();
  const sheenBp = createBiquad();
  let subPhase = 0;

  for (let i = 0; i < n; i++) {
    const t = i / SAMPLE_RATE;
    const u = t / durationSec;

    // Asymmetric swell peaking around u = 0.42
    const shaped = u < 0.42 ? u / 0.42 : 1 - (u - 0.42) / 0.58;
    const bell = Math.pow(Math.sin(Math.PI * Math.max(0, Math.min(1, shaped)) * 0.5), 1.45);

    // Sweeping center frequency: 260 Hz -> 2250 Hz -> 360 Hz
    const centerHz = 260 + 1990 * bell;
    if (i % 8 === 0) {
      bp1.configure("bandpass", centerHz, 1.85);
      bp2.configure("bandpass", centerHz * 1.04, 1.5);
      sheenBp.configure("bandpass", Math.min(6800, centerHz * 1.9), 2.4);
    }

    const noise = nextNoise(rng);
    const swept = bp2.process(bp1.process(noise)) * 2.4;
    const sheen = sheenBp.process(noise) * 0.55;

    // Subtle low air-displacement body
    const subFreq = 85 + 85 * bell;
    subPhase += (TWO_PI * subFreq) / SAMPLE_RATE;
    const subAir = Math.sin(subPhase) * 0.14;

    const env = Math.pow(Math.sin(Math.PI * u), 1.25);
    buf[i] = (swept + sheen + subAir) * env;
  }

  return finalizeSamples(buf, { fadeInSec: 0.012, fadeOutSec: 0.036, targetPeak: 0.78 });
}

/** 4. pop_elevate.wav (~120 ms): bright rising pitch bubble/card pop. */
function synthesizePopElevate() {
  const durationSec = 0.12;
  const n = Math.round(durationSec * SAMPLE_RATE);
  const buf = new Float64Array(n);
  const rng = createRng(0x40d4c004);
  const attackBp = createBiquad();
  attackBp.configure("bandpass", 1350, 1.8);

  let phase1 = 0;
  let phase2 = 0;
  let phase3 = 0;

  for (let i = 0; i < n; i++) {
    const t = i / SAMPLE_RATE;
    // Fast upward bubble glide: 270 Hz -> 940 Hz
    const glide = 1 - Math.exp(-t / 0.022);
    const freq = 270 + 670 * glide;

    phase1 += (TWO_PI * freq) / SAMPLE_RATE;
    phase2 += (TWO_PI * freq * 2) / SAMPLE_RATE;
    phase3 += (TWO_PI * freq * 3) / SAMPLE_RATE;

    const env = Math.exp(-t / 0.026) * (1 - Math.exp(-t / 0.0022));
    const tone =
      Math.sin(phase1) * 1.0 +
      Math.sin(phase2) * 0.24 * Math.exp(-t / 0.02) +
      Math.sin(phase3) * 0.08 * Math.exp(-t / 0.014);

    const onset = attackBp.process(nextNoise(rng)) * 0.22 * Math.exp(-t / 0.0035);
    buf[i] = tone * env + onset;
  }

  return finalizeSamples(buf, { fadeInSec: 0.002, fadeOutSec: 0.026, targetPeak: 0.78 });
}

/** 5. shutter_close.wav (~180 ms): low damped wooden/glass door thud + click. */
function synthesizeShutterClose() {
  const durationSec = 0.18;
  const n = Math.round(durationSec * SAMPLE_RATE);
  const buf = new Float64Array(n);
  const rng = createRng(0x50e5b005);

  const glassBp = createBiquad();
  glassBp.configure("bandpass", 2400, 2.2);
  const thudLp = createBiquad();
  thudLp.configure("lowpass", 410, 0.9);
  const settleBp = createBiquad();
  settleBp.configure("bandpass", 1850, 2.6);

  let thudPhase = 0;
  const thudStart = 0.005;
  const settleStart = 0.042;

  for (let i = 0; i < n; i++) {
    const t = i / SAMPLE_RATE;
    let s = 0;

    // Initial glass-frame contact click
    const click =
      (Math.sin(TWO_PI * 2150 * t) * 0.22 +
        Math.sin(TWO_PI * 3380 * t) * 0.12 +
        glassBp.process(nextNoise(rng)) * 0.52) *
      Math.exp(-t / 0.0045);
    s += click * 0.62;

    // Main low damped wooden/cavity door thud
    if (t >= thudStart) {
      const dt = t - thudStart;
      const thudFreq = 64 + 78 * Math.exp(-dt / 0.015);
      thudPhase += (TWO_PI * thudFreq) / SAMPLE_RATE;
      const lowBody = Math.sin(thudPhase) * Math.exp(-dt / 0.032) * 0.95;
      const woodRes = Math.sin(TWO_PI * 285 * dt) * Math.exp(-dt / 0.016) * 0.24;
      const airThump = thudLp.process(nextNoise(rng)) * Math.exp(-dt / 0.022) * 0.65;
      s += lowBody + woodRes + airThump;
    }

    // Soft mechanical latch settle click
    if (t >= settleStart) {
      const dt = t - settleStart;
      const settle =
        (Math.sin(TWO_PI * 1480 * dt) * 0.16 + settleBp.process(nextNoise(rng)) * 0.35) *
        Math.exp(-dt / 0.006);
      s += settle * 0.34;
    }

    buf[i] = s;
  }

  return finalizeSamples(buf, { fadeInSec: 0.0012, fadeOutSec: 0.034, targetPeak: 0.82 });
}

/** 6. brand_chime.wav (~550 ms): clean warm harmonic two-note chime (C5 -> G5). */
function synthesizeBrandChime() {
  const durationSec = 0.55;
  const n = Math.round(durationSec * SAMPLE_RATE);
  const buf = new Float64Array(n);
  const rng = createRng(0x60f6a006);
  const malletLp = createBiquad();
  malletLp.configure("lowpass", 1800, 0.8);

  const note1Freq = 523.25; // C5
  const note2Freq = 783.99; // G5 (warm perfect fifth)
  const note2Start = 0.115;

  function renderWarmBellNote(dt, f0, gain) {
    if (dt < 0) return 0;
    const attack = 1 - Math.exp(-dt / 0.0045);
    const fundamental =
      (Math.sin(TWO_PI * f0 * dt) + 0.16 * Math.sin(TWO_PI * (f0 + 0.85) * dt)) *
      Math.exp(-dt / 0.17);
    const second = Math.sin(TWO_PI * f0 * 2 * dt) * 0.30 * Math.exp(-dt / 0.095);
    const third = Math.sin(TWO_PI * f0 * 3 * dt) * 0.09 * Math.exp(-dt / 0.055);
    const shimmer = Math.sin(TWO_PI * f0 * 4 * dt) * 0.045 * Math.exp(-dt / 0.038);
    return (fundamental + second + third + shimmer) * attack * gain;
  }

  for (let i = 0; i < n; i++) {
    const t = i / SAMPLE_RATE;
    const noise = malletLp.process(nextNoise(rng));

    const n1 = renderWarmBellNote(t, note1Freq, 0.78);
    const mallet1 = noise * 0.08 * Math.exp(-t / 0.004);

    const dt2 = t - note2Start;
    const n2 = renderWarmBellNote(dt2, note2Freq, 0.92);
    const mallet2 = dt2 >= 0 ? noise * 0.07 * Math.exp(-dt2 / 0.004) : 0;

    buf[i] = n1 + mallet1 + n2 + mallet2;
  }

  return finalizeSamples(buf, { fadeInSec: 0.003, fadeOutSec: 0.085, targetPeak: 0.8 });
}

const SFX_SPEC = [
  { name: "tap_soft.wav", synth: synthesizeTapSoft },
  { name: "lock_click.wav", synth: synthesizeLockClick },
  { name: "whoosh_short.wav", synth: synthesizeWhooshShort },
  { name: "pop_elevate.wav", synth: synthesizePopElevate },
  { name: "shutter_close.wav", synth: synthesizeShutterClose },
  { name: "brand_chime.wav", synth: synthesizeBrandChime },
];

async function main() {
  await mkdir(OUT_DIR, { recursive: true });
  let totalBytes = 0;
  for (const item of SFX_SPEC) {
    const samples = item.synth();
    const { buffer, maxIntAbs } = encodeWavMono16(samples);
    const outPath = path.join(OUT_DIR, item.name);
    await writeFile(outPath, buffer);
    totalBytes += buffer.byteLength;
    const durMs = Math.round((samples.length / SAMPLE_RATE) * 1000);
    const peakDbfs = maxIntAbs > 0 ? (20 * Math.log10(maxIntAbs / MAX_PCM_AMP)).toFixed(2) : "-inf";
    console.log(
      `generated ${item.name.padEnd(18)} ${String(durMs).padStart(4)}ms  ${String(buffer.byteLength).padStart(6)} B  peak=${peakDbfs} dBFS (maxAbs=${maxIntAbs})`,
    );
  }
  console.log(`total assets/sfx size: ${totalBytes} bytes (${(totalBytes / 1024).toFixed(2)} KB)`);
  if (totalBytes >= 200 * 1024) {
    throw new Error(`assets/sfx exceeded 200 KB budget: ${totalBytes} bytes`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
