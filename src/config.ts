import os from "node:os";
import path from "node:path";

/**
 * Central configurable runtime parameters for Vita Mockup 3D.
 *
 * Every quality, concurrency, and resource limit is exposed here (and overridable via
 * options or environment variables) rather than hardcoded across modules so values can
 * be calibrated directly from sandbox benchmarks.
 */

export interface RuntimeConfig {
  /** MSAA samples per pixel in Pass 1 (`4` for 4x RGSS MSAA, `1` for fast draft). */
  msaaSamples: 1 | 4;
  /** Maximum anisotropic filtering taps in Pass 2 (`8` default, `1` for bilinear A/B). */
  anisoMaxTaps: number;
  /** Rasterizer tile size in pixels (`32` default). */
  tileSize: number;
  /** Number of Pass 1 worker threads (`1` = main thread, `>1` = parallel worker_threads pool). */
  workerCount: number;
  /** Default Fresnel glass reflection intensity on the screen (`0.04` default). */
  glassReflectionIntensity: number;
  /** Directory used for compressed Pass 1 disk cache (`VITA_CACHE_DIR` or `<cwd>/.cache/vita-mockup-3d`). */
  cacheDir: string;
  /** Maximum bytes kept in Pass 1 in-memory LRU cache (`512 MiB` default). */
  maxCacheRamBytes: number;
  /** Maximum bytes kept in Pass 1 disk cache (`384 MiB` default). */
  maxCacheDiskBytes: number;
  /** Minimum projected screen width in pixels before warning about readability. */
  minScreenPx: number;
  /** Screen texture width limit for video and stills. */
  maxScreenWidth: number;
  /** H.264 CRF quality factor (`18`–`23`, default `20`). */
  videoCrf: number;
  /** H.264 x264 preset (`veryfast` default). */
  videoPreset: string;
  /** Enable lightweight Step 2 intermediate MP4 cache (`VITA_STEP2_CACHE`, default `true`). */
  enableStep2Cache: boolean;
  /** H.264 CRF for Step 2 intermediate cache video (`10`–`23`, default `15`). */
  step2CacheCrf: number;
  /** Resolution scale factor used in draft mode (`0.25`–`1.0`, default `0.5`). */
  draftScale: number;
}

function readEnvBoolean(name: string, fallback: boolean): boolean {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === "") {
    return fallback;
  }
  const lower = raw.trim().toLowerCase();
  if (lower === "true" || lower === "1" || lower === "yes") return true;
  if (lower === "false" || lower === "0" || lower === "no") return false;
  throw new Error(`Invalid boolean value for environment variable ${name}: "${raw}"`);
}

function readEnvNumber(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === "") {
    return fallback;
  }
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) {
    throw new Error(`Invalid numeric value for environment variable ${name}: "${raw}"`);
  }
  return parsed;
}

function defaultWorkerCount(): number {
  const cores = typeof os.availableParallelism === "function"
    ? os.availableParallelism()
    : os.cpus().length;
  // On 2-vCPU sandboxes use 2 workers; on larger dev hosts cap default at 8 to stay RAM-safe.
  return Math.max(1, Math.min(cores, 8));
}

export function resolveRuntimeConfig(overrides?: Partial<RuntimeConfig>): RuntimeConfig {
  const msaaRaw = overrides?.msaaSamples ?? readEnvNumber("VITA_MSAA_SAMPLES", 4);
  const msaaSamples: 1 | 4 = msaaRaw >= 4 ? 4 : 1;
  const workerRaw = overrides?.workerCount ?? readEnvNumber("VITA_WORKER_COUNT", defaultWorkerCount());
  const screenWidth = overrides?.maxScreenWidth ?? readEnvNumber("VITA_MAX_SCREEN_WIDTH", 720);
  if (!Number.isFinite(screenWidth) || screenWidth < 360 || screenWidth > 2160) {
    throw new RangeError("maxScreenWidth must be between 360 and 2160");
  }

  return {
    msaaSamples,
    anisoMaxTaps: overrides?.anisoMaxTaps ?? readEnvNumber("VITA_ANISO_MAX_TAPS", 8),
    tileSize: overrides?.tileSize ?? Math.round(readEnvNumber("VITA_TILE_SIZE", 32)),
    workerCount: Math.max(1, Math.round(workerRaw)),
    maxScreenWidth: Math.floor(screenWidth / 2) * 2,
    glassReflectionIntensity:
      overrides?.glassReflectionIntensity ?? readEnvNumber("VITA_GLASS_REFLECTION", 0.04),
    cacheDir:
      overrides?.cacheDir ??
      (process.env.VITA_CACHE_DIR?.trim() || path.join(process.cwd(), ".cache", "vita-mockup-3d")),
    maxCacheRamBytes:
      overrides?.maxCacheRamBytes ??
      Math.round(readEnvNumber("VITA_MAX_CACHE_RAM_BYTES", 512 * 1024 * 1024)),
    maxCacheDiskBytes:
      overrides?.maxCacheDiskBytes ??
      Math.round(readEnvNumber("VITA_MAX_CACHE_DISK_BYTES", 384 * 1024 * 1024)),
    minScreenPx: overrides?.minScreenPx ?? readEnvNumber("VITA_MIN_SCREEN_PX", 320),
    videoCrf: overrides?.videoCrf ?? Math.round(readEnvNumber("VITA_VIDEO_CRF", 20)),
    videoPreset: overrides?.videoPreset ?? (process.env.VITA_VIDEO_PRESET || "veryfast"),
    enableStep2Cache: overrides?.enableStep2Cache ?? readEnvBoolean("VITA_STEP2_CACHE", true),
    step2CacheCrf: Math.max(
      10,
      Math.min(23, Math.round(overrides?.step2CacheCrf ?? readEnvNumber("VITA_STEP2_CACHE_CRF", 15))),
    ),
    draftScale: Math.max(
      0.25,
      Math.min(1.0, overrides?.draftScale ?? readEnvNumber("VITA_DRAFT_SCALE", 0.5)),
    ),
  };
}
