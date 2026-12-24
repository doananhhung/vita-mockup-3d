import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readdir, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Pass1Cache } from "./render/cache.js";
import { resolveRuntimeConfig, type RuntimeConfig } from "./config.js";
import { inspectMedia } from "./media/ffmpeg.js";
import {
  preflight,
  renderPreview,
  renderVideo,
  type RenderVideoResult,
} from "./render/renderer.js";
import { DEFAULT_DEVICE_ID, type SceneConfigInput, type SceneConfigV2Input } from "./scene/schema.js";

export interface RunBenchmarkOptions {
  /** Clip duration in seconds (`2` default for fast regression checks, `5` for full GS-1). */
  durationSec?: number;
  /** Output video FPS (`30` default). */
  fps?: number;
  /** Output width in pixels (`1080` default). */
  width?: number;
  /** Output height in pixels (`1920` default). */
  height?: number;
  /** Optional custom Clip A path; if omitted, a synthetic dark-OLED MP4 is generated via FFmpeg. */
  clipAPath?: string;
  /** Optional custom Clip B path; if omitted, a second synthetic MP4 is generated via FFmpeg. */
  clipBPath?: string;
  /** Optional directory for benchmark temp/output files (defaults to an isolated OS temp dir). */
  workDir?: string;
  /** Keep generated clips, videos, and Pass 1 cache after completion (default `false`). */
  keepArtifacts?: boolean;
  /** Also render steep-yaw (64 deg) Aniso 8x vs Bilinear 1x preview PNGs for sharpness checks. */
  anisoAb?: boolean;
  /** Runtime overrides (`workerCount`, `msaaSamples`, `anisoMaxTaps`, etc.). */
  runtime?: Partial<RuntimeConfig>;
}

export interface BenchmarkRunMetrics {
  wallMs: number;
  pass1Ms: number;
  pass2AndEncodeMs: number;
  perFrameWallMs: number;
  totalFrames: number;
  workerCountUsed: number;
  pass1RenderedFrames: number;
  pass1CacheHitsRam: number;
  pass1CacheHitsDisk: number;
  cacheKey: string;
  cacheDiskBytes: number;
  outputBytes: number;
  peakRssBytes: number;
  outputWidth: number;
  outputHeight: number;
  outputHasAudio: boolean;
  warnings: string[];
}

export interface BenchmarkAnisoAbMetrics {
  aniso8Pass2Ms: number;
  aniso1Pass2Ms: number;
  aniso8Path?: string;
  aniso1Path?: string;
}

export interface RunBenchmarkResult {
  environment: {
    nodeVersion: string;
    platform: string;
    arch: string;
    cpuCount: number;
    wasmSimd: boolean;
    ffmpegVersion: string | null;
  };
  config: {
    deviceId: string;
    width: number;
    height: number;
    fps: number;
    durationSec: number;
    totalFrames: number;
    msaaSamples: number;
    anisoMaxTaps: number;
    workerCount: number;
    videoCrf: number;
    videoPreset: string;
  };
  coldClipA: BenchmarkRunMetrics;
  warmDiskClipB: BenchmarkRunMetrics;
  coldToWarmSpeedup: number;
  anisoAb?: BenchmarkAnisoAbMetrics;
  workDir: string;
  cleanedUp: boolean;
}

function runFfmpeg(args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn("ffmpeg", args, { stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "";
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) {
        resolve();
      } else {
        reject(new Error(`ffmpeg exited with code ${code ?? "null"}: ${stderr.slice(-400)}`));
      }
    });
  });
}

function buildSyntheticClipVf(durationSec: number, fps: number, variant: "A" | "B"): string {
  const accentHex = variant === "A" ? "0x2563eb" : "0xe11d48";
  const barHex = variant === "A" ? "0x10b981" : "0xf59e0b";
  return [
    `color=c=0x000000:s=720x1560:r=${fps}:d=${durationSec}`,
    "drawbox=x=44:y=150:w=632:h=260:color=0x161b26@1.0:t=fill",
    `drawbox=x=72:y=192:w=360:h=34:color=${accentHex}@1.0:t=fill`,
    "drawbox=x=72:y=252:w=540:h=18:color=0xe2e8f0@1.0:t=fill",
    "drawbox=x=72:y=288:w=460:h=18:color=0x94a3b8@1.0:t=fill",
    "drawbox=x=44:y=460:w=632:h=320:color=0x121620@1.0:t=fill",
    `drawbox=x=72:y=510:w=520:h=22:color=${barHex}@1.0:t=fill`,
    "drawbox=x=72:y=560:w=560:h=14:color=0xf8fafc@1.0:t=fill",
    "drawbox=x=72:y=594:w=480:h=14:color=0xcbd5e1@1.0:t=fill",
    "drawbox=x=72:y=628:w=500:h=14:color=0x94a3b8@1.0:t=fill",
    `drawbox=x=44:y=1280:w=632:h=96:color=${accentHex}@1.0:t=fill`,
  ].join(",");
}

async function generateSyntheticClip(
  outPath: string,
  durationSec: number,
  fps: number,
  variant: "A" | "B",
): Promise<void> {
  const toneHz = variant === "A" ? 440 : 554;
  await runFfmpeg([
    "-y", "-v", "error", "-f", "lavfi", "-i", buildSyntheticClipVf(durationSec, fps, variant),
    "-f", "lavfi", "-i", `sine=frequency=${toneHz}:sample_rate=48000:duration=${durationSec}`,
    "-c:v", "libx264", "-preset", "ultrafast", "-crf", "18", "-pix_fmt", "yuv420p",
    "-c:a", "aac", "-b:a", "96k", "-shortest", outPath,
  ]);
}

function isEnoentErr(err: unknown): boolean {
  return typeof err === "object" && err !== null && "code" in err && (err as { code?: unknown }).code === "ENOENT";
}

async function dirSizeBytes(dir: string): Promise<number> {
  let total = 0;
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch (err) {
    if (isEnoentErr(err)) return 0;
    throw err;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      total += await dirSizeBytes(full);
    } else if (entry.isFile()) {
      const st = await stat(full);
      total += st.size;
    }
  }
  return total;
}

async function measurePeakRss<T>(fn: () => Promise<T>): Promise<{ value: T; peakRssBytes: number }> {
  let peakRssBytes = process.memoryUsage().rss;
  const timer = setInterval(() => {
    const rss = process.memoryUsage().rss;
    if (rss > peakRssBytes) peakRssBytes = rss;
  }, 100);
  timer.unref();
  try {
    const value = await fn();
    const finalRss = process.memoryUsage().rss;
    if (finalRss > peakRssBytes) peakRssBytes = finalRss;
    return { value, peakRssBytes };
  } finally {
    clearInterval(timer);
  }
}

async function collectRunMetrics(
  renderRes: RenderVideoResult,
  cacheDir: string,
  peakRssBytes: number,
): Promise<BenchmarkRunMetrics> {
  const [cacheDiskBytes, outStat, media] = await Promise.all([
    dirSizeBytes(cacheDir),
    stat(renderRes.outputPath),
    inspectMedia(renderRes.outputPath),
  ]);
  return {
    wallMs: Number(renderRes.totalWallMs.toFixed(1)),
    pass1Ms: Number(renderRes.pass1Ms.toFixed(1)),
    pass2AndEncodeMs: Number(renderRes.pass2AndEncodeMs.toFixed(1)),
    perFrameWallMs: Number((renderRes.totalWallMs / Math.max(1, renderRes.totalFrames)).toFixed(2)),
    totalFrames: renderRes.totalFrames,
    workerCountUsed: renderRes.workerCountUsed,
    pass1RenderedFrames: renderRes.pass1RenderedFrames,
    pass1CacheHitsRam: renderRes.pass1CacheHitsRam,
    pass1CacheHitsDisk: renderRes.pass1CacheHitsDisk,
    cacheKey: renderRes.cacheKey,
    cacheDiskBytes,
    outputBytes: outStat.size,
    peakRssBytes,
    outputWidth: media.width,
    outputHeight: media.height,
    outputHasAudio: media.hasAudio,
    warnings: renderRes.warnings,
  };
}

function buildBenchV1Scene(
  width: number,
  height: number,
  fps: number,
  durationSec: number,
  clipPath: string,
  yawStart = -35,
  yawEnd = 35,
): SceneConfigInput {
  const kf = (timeSec: number, yawDeg: number) => ({
    timeSec,
    easing: "linear" as const,
    devicePosition: [0, 0, 0] as [number, number, number],
    deviceRotationDeg: [6, yawDeg, 0] as [number, number, number],
    deviceScale: 1,
    cameraPosition: [0, 0.035, 0.44] as [number, number, number],
    cameraTarget: [0, -0.005, 0] as [number, number, number],
    cameraFovDeg: 34,
  });
  return {
    schemaVersion: "1.0",
    deviceId: DEFAULT_DEVICE_ID,
    materialMode: "realistic",
    resolution: { width, height },
    fps,
    durationSec,
    motion: { archetype: "keyframes", floatAmplitude: 0, keyframes: [kf(0, yawStart), kf(durationSec, yawEnd)] },
    lighting: { envPreset: "studio", envIntensity: 1.0, envRotationDeg: 0, exposure: 1.0, toneMapping: "aces" },
    shadow: { mode: "floating", opacity: 0.52 },
    background: { type: "linear_gradient", topRgb: [10, 14, 24], bottomRgb: [26, 34, 52] },
    screenClip: { path: clipPath, keepAudio: true },
  };
}

async function runAnisoAbCheck(params: {
  width: number;
  height: number;
  fps: number;
  clipPath: string;
  workDir: string;
  keepArtifacts: boolean;
  runtime: RuntimeConfig;
}): Promise<BenchmarkAnisoAbMetrics> {
  const steepScene = buildBenchV1Scene(params.width, params.height, params.fps, 1, params.clipPath, 64, 64);
  const aniso8Path = path.join(params.workDir, "steep_aniso8.png");
  const aniso1Path = path.join(params.workDir, "steep_aniso1.png");
  const r8 = await renderPreview({ scene: steepScene, outputPath: aniso8Path, overwrite: true, progress: 0.5, transparent: false, runtime: { ...params.runtime, anisoMaxTaps: 8 } });
  const r1 = await renderPreview({ scene: steepScene, outputPath: aniso1Path, overwrite: true, progress: 0.5, transparent: false, runtime: { ...params.runtime, anisoMaxTaps: 1 } });
  return {
    aniso8Pass2Ms: Number(r8.pass2Ms.toFixed(1)),
    aniso1Pass2Ms: Number(r1.pass2Ms.toFixed(1)),
    ...(params.keepArtifacts ? { aniso8Path, aniso1Path } : {}),
  };
}

function buildBenchEnvironment(check: Awaited<ReturnType<typeof preflight>>): RunBenchmarkResult["environment"] {
  const cpuCount = typeof os.availableParallelism === "function" ? os.availableParallelism() : os.cpus().length;
  return {
    nodeVersion: check.nodeVersion,
    platform: process.platform,
    arch: process.arch,
    cpuCount,
    wasmSimd: check.wasmSimd,
    ffmpegVersion: check.ffmpegVersion,
  };
}

function buildBenchmarkV1Result(params: {
  check: Awaited<ReturnType<typeof preflight>>;
  width: number;
  height: number;
  fps: number;
  durationSec: number;
  runtime: RuntimeConfig;
  coldClipA: BenchmarkRunMetrics;
  warmDiskClipB: BenchmarkRunMetrics;
  anisoAb?: BenchmarkAnisoAbMetrics;
  workDir: string;
  keepArtifacts: boolean;
}): RunBenchmarkResult {
  return {
    environment: buildBenchEnvironment(params.check),
    config: {
      deviceId: DEFAULT_DEVICE_ID, width: params.width, height: params.height, fps: params.fps,
      durationSec: params.durationSec, totalFrames: Math.max(1, Math.round(params.durationSec * params.fps)),
      msaaSamples: params.runtime.msaaSamples, anisoMaxTaps: params.runtime.anisoMaxTaps,
      workerCount: params.runtime.workerCount, videoCrf: params.runtime.videoCrf, videoPreset: params.runtime.videoPreset,
    },
    coldClipA: params.coldClipA,
    warmDiskClipB: params.warmDiskClipB,
    coldToWarmSpeedup: Number((params.coldClipA.wallMs / Math.max(0.1, params.warmDiskClipB.wallMs)).toFixed(2)),
    ...(params.anisoAb ? { anisoAb: params.anisoAb } : {}),
    workDir: params.workDir,
    cleanedUp: !params.keepArtifacts,
  };
}

/**
 * Runs a compact, self-contained single-command benchmark (1 Cold Clip A + 1 Warm Disk Clip B)
 * so regression checks on desktop or ARM64 sandboxes complete in ~1-2 minutes with zero manual setup.
 */
export async function runBenchmark(options: RunBenchmarkOptions = {}): Promise<RunBenchmarkResult> {
  const check = await preflight(DEFAULT_DEVICE_ID);
  if (!check.ok) throw new Error(`Benchmark preflight failed: ${check.errors.join("; ")}`);
  const durationSec = Math.max(0.5, options.durationSec ?? 2);
  const fps = Math.max(1, Math.round(options.fps ?? 30));
  const width = Math.max(64, Math.round((options.width ?? 1080) / 2) * 2);
  const height = Math.max(64, Math.round((options.height ?? 1920) / 2) * 2);
  const keepArtifacts = options.keepArtifacts ?? false;
  const workDir = options.workDir ? path.resolve(options.workDir) : await mkdtemp(path.join(os.tmpdir(), "vita-mockup-bench-"));
  await mkdir(workDir, { recursive: true });
  const cacheDir = path.join(workDir, "cache");
  const runtime = resolveRuntimeConfig({ ...options.runtime, cacheDir });
  try {
    const clipA = options.clipAPath ? path.resolve(options.clipAPath) : path.join(workDir, "clipA.mp4");
    const clipB = options.clipBPath ? path.resolve(options.clipBPath) : path.join(workDir, "clipB.mp4");
    if (!options.clipAPath) await generateSyntheticClip(clipA, durationSec, fps, "A");
    if (!options.clipBPath) await generateSyntheticClip(clipB, durationSec, fps, "B");
    const runOnce = (clipPath: string, outName: string) =>
      measurePeakRss(() =>
        renderVideo({
          scene: buildBenchV1Scene(width, height, fps, durationSec, clipPath),
          outputPath: path.join(workDir, outName),
          overwrite: true,
          cacheDir,
          cache: new Pass1Cache(cacheDir, runtime.maxCacheRamBytes, runtime.maxCacheDiskBytes),
          runtime,
        }),
      );
    const coldMeasured = await runOnce(clipA, "out_cold_A.mp4");
    const coldClipA = await collectRunMetrics(coldMeasured.value, cacheDir, coldMeasured.peakRssBytes);
    const warmMeasured = await runOnce(clipB, "out_warm_B.mp4");
    const warmDiskClipB = await collectRunMetrics(warmMeasured.value, cacheDir, warmMeasured.peakRssBytes);
    const anisoAb = options.anisoAb
      ? await runAnisoAbCheck({ width, height, fps, clipPath: clipA, workDir, keepArtifacts, runtime })
      : undefined;
    return buildBenchmarkV1Result({ check, width, height, fps, durationSec, runtime, coldClipA, warmDiskClipB, ...(anisoAb ? { anisoAb } : {}), workDir, keepArtifacts });
  } finally {
    if (!keepArtifacts) await rm(workDir, { recursive: true, force: true });
  }
}

export interface RunBenchmarkV2Options {
  /** Total duration in seconds (`8` default for full v2 commercial match, `3` for quick test). */
  durationSec?: number;
  fps?: number;
  width?: number;
  height?: number;
  workDir?: string;
  keepArtifacts?: boolean;
  runtime?: Partial<RuntimeConfig>;
}

export interface RunBenchmarkV2Result {
  environment: RunBenchmarkResult["environment"] & {
    canvasAvailable: boolean;
    canvasFontCount: number;
  };
  config: {
    width: number;
    height: number;
    fps: number;
    durationSec: number;
    shotCount: number;
    workerCount: number;
  };
  coldRun: {
    wallMs: number;
    pass1Ms: number;
    pass2AndEncodeMs: number;
    step3Ms: number;
    outputBytes: number;
    cacheDiskBytes: number;
    peakRssBytes: number;
    pixelFormat: string;
    hasAudio: boolean;
  };
  step3OnlyEditRun: {
    wallMs: number;
    step3Ms: number;
    step2CacheHit: boolean;
    pass1RenderedFrames: number;
    outputBytes: number;
    peakRssBytes: number;
    pixelFormat: string;
  };
  coldToStep3Speedup: number;
  workDir: string;
  cleanedUp: boolean;
}

function buildBenchV2Scene(params: {
  width: number;
  height: number;
  fps: number;
  durationSec: number;
  clipPath: string;
  bgmPath: string;
  edited: boolean;
}): SceneConfigV2Input {
  const d1 = Number((params.durationSec * 0.3).toFixed(2));
  const d2 = Number((params.durationSec * 0.4).toFixed(2));
  const d3 = Number(Math.max(0.5, params.durationSec - d1 - d2).toFixed(2));
  return {
    schemaVersion: "2.0",
    resolution: { width: params.width, height: params.height },
    fps: params.fps,
    lighting: { preset: "dramatic_rim" },
    typographyPreset: params.edited ? "editorial_serif" : "editorial_clean",
    screenClip: { path: params.clipPath, keepAudio: false },
    shots: [
      { id: "hook", durationSec: d1, framing: "bottom_peek", motion: { preset: "rise_in" }, background: { type: "solid", rgb: [11, 14, 20] } },
      { id: "demo", durationSec: d2, framing: "bottom_peek", motion: { preset: "tilt_settle" }, transitionIn: { type: "crossfade", durationSec: 0.3 }, background: { type: "solid", rgb: [15, 19, 27] } },
      { id: "cta", durationSec: d3, framing: "top_heavy", motion: { preset: "hero_outro" }, background: { type: "solid", rgb: [11, 14, 20] } },
    ],
    overlays: [
      { id: "h1", kind: "headline", slot: "top_safe", shotId: "hook", text: params.edited ? "Thanh toán toàn cầu\nkhông phí ẩn" : "Chuyển tiền quốc tế\ntrong ba giây" },
      { id: "s1", kind: "subheadline", slot: "top_safe", shotId: "hook", text: "Phí minh bạch, tỷ giá thực theo phút.", colorRgb: [168, 179, 196] },
      { id: "h2", kind: "headline", slot: "top_safe", shotId: "demo", text: "Một chạm cho\nmọi hóa đơn" },
      { id: "cta1", kind: "cta_pill", slot: "bottom_safe", shotId: "cta", text: "Mở tài khoản miễn phí", exitAnimation: "none" },
    ],
    audio: {
      clipAudio: { enabled: false, volumeDb: 0, fadeInSec: 0, fadeOutSec: 0 },
      bgm: { path: params.bgmPath, startSec: 0, volumeDb: params.edited ? -16 : -12, fadeInSec: 0.25, fadeOutSec: 0.35, loop: true },
      normalizeLoudness: false,
    },
  };
}

async function generateBenchBgmWav(outPath: string, durationSec: number): Promise<void> {
  await runFfmpeg([
    "-y", "-v", "error", "-f", "lavfi",
    "-i", `sine=frequency=220:sample_rate=48000:duration=${Math.max(2, durationSec)}`,
    "-c:a", "pcm_s16le", outPath,
  ]);
}

async function executeTimedV2Run(
  scene: SceneConfigV2Input,
  outputPath: string,
  cacheDir: string,
  runtime: RuntimeConfig,
): Promise<{ renderRes: RenderVideoResult; peakRssBytes: number; outputBytes: number; pixelFormat: string; hasAudio: boolean }> {
  const measured = await measurePeakRss(() => renderVideo({ scene, outputPath, cacheDir, runtime, overwrite: true }));
  const [fileStat, mediaInfo] = await Promise.all([stat(outputPath), inspectMedia(outputPath)]);
  return {
    renderRes: measured.value,
    peakRssBytes: measured.peakRssBytes,
    outputBytes: fileStat.size,
    pixelFormat: mediaInfo.pixelFormat,
    hasAudio: mediaInfo.hasAudio,
  };
}

interface TimedV2Output {
  renderRes: RenderVideoResult;
  peakRssBytes: number;
  outputBytes: number;
  pixelFormat: string;
  hasAudio: boolean;
}

function formatV2ColdRun(coldOut: TimedV2Output, cacheDiskBytes: number): RunBenchmarkV2Result["coldRun"] {
  return {
    wallMs: Number(coldOut.renderRes.totalWallMs.toFixed(1)),
    pass1Ms: Number(coldOut.renderRes.pass1Ms.toFixed(1)),
    pass2AndEncodeMs: Number(coldOut.renderRes.pass2AndEncodeMs.toFixed(1)),
    step3Ms: Number(coldOut.renderRes.step3Ms.toFixed(1)),
    outputBytes: coldOut.outputBytes,
    cacheDiskBytes,
    peakRssBytes: coldOut.peakRssBytes,
    pixelFormat: coldOut.pixelFormat,
    hasAudio: coldOut.hasAudio,
  };
}

function buildBenchmarkV2Result(params: {
  check: Awaited<ReturnType<typeof preflight>>;
  width: number;
  height: number;
  fps: number;
  durationSec: number;
  workerCount: number;
  coldOut: TimedV2Output;
  editOut: TimedV2Output;
  cacheDiskBytes: number;
  workDir: string;
  keepArtifacts: boolean;
}): RunBenchmarkV2Result {
  return {
    environment: {
      ...buildBenchEnvironment(params.check),
      canvasAvailable: params.check.canvasAvailable,
      canvasFontCount: params.check.canvasFontCount,
    },
    config: { width: params.width, height: params.height, fps: params.fps, durationSec: params.durationSec, shotCount: 3, workerCount: params.workerCount },
    coldRun: formatV2ColdRun(params.coldOut, params.cacheDiskBytes),
    step3OnlyEditRun: {
      wallMs: Number(params.editOut.renderRes.totalWallMs.toFixed(1)),
      step3Ms: Number(params.editOut.renderRes.step3Ms.toFixed(1)),
      step2CacheHit: params.editOut.renderRes.step2CacheHit,
      pass1RenderedFrames: params.editOut.renderRes.pass1RenderedFrames,
      outputBytes: params.editOut.outputBytes,
      peakRssBytes: params.editOut.peakRssBytes,
      pixelFormat: params.editOut.pixelFormat,
    },
    coldToStep3Speedup: Number((params.coldOut.renderRes.totalWallMs / Math.max(0.1, params.editOut.renderRes.totalWallMs)).toFixed(2)),
    workDir: params.workDir,
    cleanedUp: !params.keepArtifacts,
  };
}

/**
 * Runs a standardized 3-shot v2 commercial benchmark (Vietnamese typography + crossfade + BGM)
 * measuring Cold full render vs Step 3-only text/audio edit cache reuse.
 */
export async function runBenchmarkV2(options: RunBenchmarkV2Options = {}): Promise<RunBenchmarkV2Result> {
  const durationSec = Math.max(1.2, options.durationSec ?? 8);
  const fps = Math.max(1, Math.round(options.fps ?? 30));
  const width = Math.max(64, Math.round((options.width ?? 1080) / 2) * 2);
  const height = Math.max(64, Math.round((options.height ?? 1920) / 2) * 2);
  const keepArtifacts = options.keepArtifacts ?? false;
  const check = await preflight(DEFAULT_DEVICE_ID);
  if (!check.ok) throw new Error(`Preflight failed before v2 benchmark: ${check.errors.join("; ")}`);
  const workDir = options.workDir ? path.resolve(options.workDir) : await mkdtemp(path.join(os.tmpdir(), "vita-mockup-3d-v2bench-"));
  await mkdir(workDir, { recursive: true });
  const cacheDir = path.join(workDir, "cache");
  const runtime = resolveRuntimeConfig({ ...options.runtime, cacheDir });
  try {
    const clipPath = path.join(workDir, "clip-v2.mp4");
    const bgmPath = path.join(workDir, "bgm-v2.wav");
    await Promise.all([generateSyntheticClip(clipPath, durationSec + 1, fps, "A"), generateBenchBgmWav(bgmPath, durationSec)]);
    const coldScene = buildBenchV2Scene({ width, height, fps, durationSec, clipPath, bgmPath, edited: false });
    const editScene = buildBenchV2Scene({ width, height, fps, durationSec, clipPath, bgmPath, edited: true });
    const coldOut = await executeTimedV2Run(coldScene, path.join(workDir, "v2-cold.mp4"), cacheDir, runtime);
    const cacheDiskBytes = await dirSizeBytes(cacheDir);
    const editOut = await executeTimedV2Run(editScene, path.join(workDir, "v2-step3-edit.mp4"), cacheDir, runtime);
    return buildBenchmarkV2Result({ check, width, height, fps, durationSec, workerCount: runtime.workerCount, coldOut, editOut, cacheDiskBytes, workDir, keepArtifacts });
  } finally {
    if (!keepArtifacts) await rm(workDir, { recursive: true, force: true });
  }
}
