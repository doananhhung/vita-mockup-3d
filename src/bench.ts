import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readdir, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Pass1Cache } from "./cache.js";
import { resolveRuntimeConfig, type RuntimeConfig } from "./config.js";
import { inspectMedia } from "./media.js";
import {
  preflight,
  renderPreview,
  renderVideo,
  type RenderVideoResult,
} from "./renderer.js";
import { DEFAULT_DEVICE_ID, type SceneConfigInput } from "./schema.js";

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

async function generateSyntheticClip(
  outPath: string,
  durationSec: number,
  fps: number,
  variant: "A" | "B",
): Promise<void> {
  const accentHex = variant === "A" ? "0x2563eb" : "0xe11d48";
  const barHex = variant === "A" ? "0x10b981" : "0xf59e0b";
  const toneHz = variant === "A" ? 440 : 554;
  // Pure lavfi filters (no fontconfig/freetype dependency) on pitch-black OLED canvas (#000000).
  const vf = [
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

  await runFfmpeg([
    "-y",
    "-v",
    "error",
    "-f",
    "lavfi",
    "-i",
    vf,
    "-f",
    "lavfi",
    "-i",
    `sine=frequency=${toneHz}:sample_rate=48000:duration=${durationSec}`,
    "-c:v",
    "libx264",
    "-preset",
    "ultrafast",
    "-crf",
    "18",
    "-pix_fmt",
    "yuv420p",
    "-c:a",
    "aac",
    "-b:a",
    "96k",
    "-shortest",
    outPath,
  ]);
}

async function dirSizeBytes(dir: string): Promise<number> {
  let total = 0;
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return 0;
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

/**
 * Runs a compact, self-contained single-command benchmark (1 Cold Clip A + 1 Warm Disk Clip B)
 * so regression checks on desktop or ARM64 sandboxes complete in ~1-2 minutes with zero manual setup.
 */
export async function runBenchmark(options: RunBenchmarkOptions = {}): Promise<RunBenchmarkResult> {
  const check = await preflight(DEFAULT_DEVICE_ID);
  if (!check.ok) {
    throw new Error(`Benchmark preflight failed: ${check.errors.join("; ")}`);
  }

  const durationSec = Math.max(0.5, options.durationSec ?? 2);
  const fps = Math.max(1, Math.round(options.fps ?? 30));
  const width = Math.max(64, Math.round((options.width ?? 1080) / 2) * 2);
  const height = Math.max(64, Math.round((options.height ?? 1920) / 2) * 2);
  const keepArtifacts = options.keepArtifacts ?? false;

  const workDir = options.workDir
    ? path.resolve(options.workDir)
    : await mkdtemp(path.join(os.tmpdir(), "vita-mockup-bench-"));
  await mkdir(workDir, { recursive: true });

  const cacheDir = path.join(workDir, "cache");
  const runtime = resolveRuntimeConfig({ ...options.runtime, cacheDir });

  try {
    const clipA = options.clipAPath
      ? path.resolve(options.clipAPath)
      : path.join(workDir, "clipA.mp4");
    const clipB = options.clipBPath
      ? path.resolve(options.clipBPath)
      : path.join(workDir, "clipB.mp4");

    if (!options.clipAPath) {
      await generateSyntheticClip(clipA, durationSec, fps, "A");
    }
    if (!options.clipBPath) {
      await generateSyntheticClip(clipB, durationSec, fps, "B");
    }

    const baseScene = (clipPath: string): SceneConfigInput => ({
      schemaVersion: "1.0",
      deviceId: DEFAULT_DEVICE_ID,
      materialMode: "realistic",
      resolution: { width, height },
      fps,
      durationSec,
      motion: {
        archetype: "keyframes",
        floatAmplitude: 0,
        keyframes: [
          {
            timeSec: 0,
            easing: "linear",
            devicePosition: [0, 0, 0],
            deviceRotationDeg: [6, -35, 0],
            deviceScale: 1,
            cameraPosition: [0, 0.035, 0.44],
            cameraTarget: [0, -0.005, 0],
            cameraFovDeg: 34,
          },
          {
            timeSec: durationSec,
            easing: "linear",
            devicePosition: [0, 0, 0],
            deviceRotationDeg: [6, 35, 0],
            deviceScale: 1,
            cameraPosition: [0, 0.035, 0.44],
            cameraTarget: [0, -0.005, 0],
            cameraFovDeg: 34,
          },
        ],
      },
      lighting: {
        envPreset: "studio",
        envIntensity: 1.0,
        envRotationDeg: 0,
        exposure: 1.0,
        toneMapping: "aces",
      },
      shadow: { mode: "floating", opacity: 0.52 },
      background: {
        type: "linear_gradient",
        topRgb: [10, 14, 24],
        bottomRgb: [26, 34, 52],
      },
      screenClip: { path: clipPath, keepAudio: true },
    });

    // 1. Cold run (Clip A, fresh empty disk cache)
    const coldOut = path.join(workDir, "out_cold_A.mp4");
    const coldMeasured = await measurePeakRss(() =>
      renderVideo({
        scene: baseScene(clipA),
        outputPath: coldOut,
        overwrite: true,
        cacheDir,
        cache: new Pass1Cache(cacheDir, runtime.maxCacheRamBytes, runtime.maxCacheDiskBytes),
        runtime,
      }),
    );
    const coldClipA = await collectRunMetrics(
      coldMeasured.value,
      cacheDir,
      coldMeasured.peakRssBytes,
    );

    // 2. Warm Disk run (Clip B, fresh Pass1Cache instance so RAM is empty and 100% reads from disk)
    const warmOut = path.join(workDir, "out_warm_B.mp4");
    const warmMeasured = await measurePeakRss(() =>
      renderVideo({
        scene: baseScene(clipB),
        outputPath: warmOut,
        overwrite: true,
        cacheDir,
        cache: new Pass1Cache(cacheDir, runtime.maxCacheRamBytes, runtime.maxCacheDiskBytes),
        runtime,
      }),
    );
    const warmDiskClipB = await collectRunMetrics(
      warmMeasured.value,
      cacheDir,
      warmMeasured.peakRssBytes,
    );

    let anisoAb: BenchmarkAnisoAbMetrics | undefined;
    if (options.anisoAb) {
      const steepScene: SceneConfigInput = {
        ...baseScene(clipA),
        durationSec: 1,
        motion: {
          archetype: "keyframes",
          floatAmplitude: 0,
          keyframes: [
            {
              timeSec: 0,
              easing: "linear",
              devicePosition: [0, 0, 0],
              deviceRotationDeg: [6, 64, 0],
              deviceScale: 1,
              cameraPosition: [0, 0.035, 0.44],
              cameraTarget: [0, -0.005, 0],
              cameraFovDeg: 34,
            },
            {
              timeSec: 1,
              easing: "linear",
              devicePosition: [0, 0, 0],
              deviceRotationDeg: [6, 64, 0],
              deviceScale: 1,
              cameraPosition: [0, 0.035, 0.44],
              cameraTarget: [0, -0.005, 0],
              cameraFovDeg: 34,
            },
          ],
        },
      };
      const aniso8Path = path.join(workDir, "steep_aniso8.png");
      const aniso1Path = path.join(workDir, "steep_aniso1.png");
      const r8 = await renderPreview({
        scene: steepScene,
        outputPath: aniso8Path,
        overwrite: true,
        progress: 0.5,
        transparent: false,
        runtime: { ...runtime, anisoMaxTaps: 8 },
      });
      const r1 = await renderPreview({
        scene: steepScene,
        outputPath: aniso1Path,
        overwrite: true,
        progress: 0.5,
        transparent: false,
        runtime: { ...runtime, anisoMaxTaps: 1 },
      });
      anisoAb = {
        aniso8Pass2Ms: Number(r8.pass2Ms.toFixed(1)),
        aniso1Pass2Ms: Number(r1.pass2Ms.toFixed(1)),
        ...(keepArtifacts ? { aniso8Path, aniso1Path } : {}),
      };
    }

    const totalFrames = Math.max(1, Math.round(durationSec * fps));
    const coldToWarmSpeedup = Number(
      (coldClipA.wallMs / Math.max(0.1, warmDiskClipB.wallMs)).toFixed(2),
    );

    const cpuCount = typeof os.availableParallelism === "function"
      ? os.availableParallelism()
      : os.cpus().length;

    const result: RunBenchmarkResult = {
      environment: {
        nodeVersion: check.nodeVersion,
        platform: process.platform,
        arch: process.arch,
        cpuCount,
        wasmSimd: check.wasmSimd,
        ffmpegVersion: check.ffmpegVersion,
      },
      config: {
        deviceId: DEFAULT_DEVICE_ID,
        width,
        height,
        fps,
        durationSec,
        totalFrames,
        msaaSamples: runtime.msaaSamples,
        anisoMaxTaps: runtime.anisoMaxTaps,
        workerCount: runtime.workerCount,
        videoCrf: runtime.videoCrf,
        videoPreset: runtime.videoPreset,
      },
      coldClipA,
      warmDiskClipB,
      coldToWarmSpeedup,
      ...(anisoAb ? { anisoAb } : {}),
      workDir,
      cleanedUp: !keepArtifacts,
    };

    return result;
  } finally {
    if (!keepArtifacts) {
      await rm(workDir, { recursive: true, force: true });
    }
  }
}
