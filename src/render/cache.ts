import { createHash, randomBytes } from "node:crypto";
import { mkdir, readdir, readFile, rename, rm, stat, statfs, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { deflateSync, inflateSync } from "node:zlib";
import type { RuntimeConfig } from "../config.js";
import { resolveFramingOffset, resolveViewportTransform } from "../scene/presets.js";
import type {
  DeviceMeta,
  NormalizedTimeline,
  ResolvedDeviceLayer,
  ResolvedShot,
  SceneConfig,
  ScreenSegmentConfig,
} from "../scene/schema.js";

export interface CachedPass1Frame {
  metaJson: string;
  bodyRgba: Uint8Array;
  screenAlpha: Uint8Array;
  glassSpec: Uint8Array;
}

const CACHE_MAGIC = Buffer.from("VP1C", "ascii");
const CACHE_FORMAT_VERSION = 9;
const STEP2_SUBDIR = "step2";

function getErrorCode(err: unknown): string | undefined {
  if (typeof err !== "object" || err === null || !("code" in err)) {
    return undefined;
  }
  const code = (err as { code?: unknown }).code;
  return typeof code === "string" ? code : undefined;
}

function isEnoentError(err: unknown): boolean {
  return getErrorCode(err) === "ENOENT";
}

/**
 * Computes the 7-factor SHA-256 Pass 1 cache key for v1.0 scenes.
 * Intentionally excludes `screenClip`, `background`, and `glassReflectionIntensity`.
 */
export function computePass1CacheKey(params: {
  modelBytesHash: string;
  hdrBytesHash: string;
  scene: SceneConfig;
  runtime: Pick<RuntimeConfig, "msaaSamples" | "tileSize">;
}): string {
  const payload = {
    v: CACHE_FORMAT_VERSION,
    model: { deviceId: params.scene.deviceId, sha256: params.modelBytesHash },
    material: { mode: params.scene.materialMode },
    raster: {
      width: params.scene.resolution.width,
      height: params.scene.resolution.height,
      msaaSamples: params.runtime.msaaSamples,
      tileSize: params.runtime.tileSize,
    },
    timeline: { fps: params.scene.fps, durationSec: params.scene.durationSec },
    motion: params.scene.motion,
    lighting: { ...params.scene.lighting, hdrSha256: params.hdrBytesHash },
    shadow: params.scene.shadow,
  };
  return createHash("sha256").update(JSON.stringify(payload)).digest("hex").slice(0, 24);
}

/**
 * Computes deterministic Step 1 cache key for a single resolved device layer inside a shot.
 */
export function computeDeviceStep1CacheKey(params: {
  modelBytesHash: string;
  hdrBytesHash: string;
  timeline: NormalizedTimeline;
  shot: ResolvedShot;
  device: ResolvedDeviceLayer;
  deviceHeightMeters: number;
  foldRig?: DeviceMeta["fold"];
  runtime: Pick<RuntimeConfig, "msaaSamples" | "tileSize">;
}): string {
  const aspect = params.timeline.resolution.width / Math.max(1, params.timeline.resolution.height);
  const resolvedPlacement = params.device.viewport
    ? resolveViewportTransform({ viewport: params.device.viewport, deviceHeightMeters: params.deviceHeightMeters, cameraFovDeg: params.device.motion.cameraFovDeg, aspectRatio: aspect })
    : resolveFramingOffset(params.device.framing, aspect);
  const payload = {
    v: CACHE_FORMAT_VERSION,
    schemaVersion: params.timeline.schemaVersion,
    model: { deviceId: params.device.deviceId, sha256: params.modelBytesHash },
    material: { mode: params.timeline.materialMode },
    raster: { width: params.timeline.resolution.width, height: params.timeline.resolution.height, msaaSamples: params.runtime.msaaSamples, tileSize: params.runtime.tileSize },
    timeline: { fps: params.timeline.fps, shotDurationSec: params.shot.durationSec, shotFrameCount: params.shot.frameCount },
    framing: params.device.framing,
    viewport: params.device.viewport ?? null,
    resolvedPlacement,
    focusRect: params.device.focusRect ?? null,
    motion: params.device.motion,
    ...(params.device.foldKeyframes ? { foldKeyframes: params.device.foldKeyframes } : {}),
    ...(params.foldRig ? { foldRig: params.foldRig } : {}),
    lighting: { ...params.device.lighting, hdrSha256: params.hdrBytesHash },
    shadow: params.device.shadow,
  };
  return createHash("sha256").update(JSON.stringify(payload)).digest("hex").slice(0, 24);
}

/**
 * Computes a deterministic SHA-256 Step 1 cache key for a single resolved shot.
 */
export function computeShotStep1CacheKey(params: {
  modelBytesHash: string;
  hdrBytesHash: string;
  timeline: NormalizedTimeline;
  shot: ResolvedShot;
  runtime: Pick<RuntimeConfig, "msaaSamples" | "tileSize">;
  deviceHeightMeters?: number;
}): string {
  if (params.shot.kind === "graphic" || params.shot.devices.length === 0) return "graphic-shot";
  return computeDeviceStep1CacheKey({
    modelBytesHash: params.modelBytesHash,
    hdrBytesHash: params.hdrBytesHash,
    timeline: params.timeline,
    shot: params.shot,
    device: params.shot.devices[0]!,
    deviceHeightMeters: params.deviceHeightMeters ?? 0.1599,
    runtime: params.runtime,
  });
}

export interface FileFingerprint {
  path: string;
  /** Of the content. Size and date do not tell two files apart. */
  sha256: string;
}

export interface ComputeStep2CacheKeyParams {
  step1Keys: string[];
  timeline: NormalizedTimeline;
  screenClipHashes: Array<{ shotIndex: number; deviceLayerId?: string; path: string; sha256: string; segment?: ScreenSegmentConfig }>;
  bgImageHashes: Array<{ shotIndex: number; path: string; sha256: string }>;
  runtime: Pick<RuntimeConfig, "anisoMaxTaps" | "glassReflectionIntensity" | "step2CacheCrf" | "videoPreset" | "maxScreenWidth">;
  /** Rings and cards with the places found for them. */
  emphasis?: unknown;
}

/** The key of one shot alone. Where the shot stands in the video, and the other shots, do not change its picture. */
export function computeShotStep2CacheKey(params: Omit<ComputeStep2CacheKeyParams, "step1Keys"> & { shotIndex: number; step1Keys: string[] }): string {
  const shot = params.timeline.shots[params.shotIndex]!;
  const own = <T extends { shotIndex: number }>(items: T[]) => items.filter((item) => item.shotIndex === params.shotIndex).map((item) => ({ ...item, shotIndex: 0 }));
  return computeStep2CacheKey({
    ...params,
    timeline: { ...params.timeline, totalFrames: shot.frameCount, shots: [shot] },
    screenClipHashes: own(params.screenClipHashes),
    bgImageHashes: own(params.bgImageHashes),
  });
}

/**
 * Computes a SHA-256 cache key for the lightweight Step 2 intermediate MP4.
 */
export function computeStep2CacheKey(params: ComputeStep2CacheKeyParams): string {
  const payload = {
    v: 8,
    ...(params.emphasis === undefined ? {} : { emphasis: params.emphasis }),
    maxScreenWidth: params.runtime.maxScreenWidth,
    step1Keys: params.step1Keys,
    resolution: params.timeline.resolution,
    fps: params.timeline.fps,
    totalFrames: params.timeline.totalFrames,
    shots: params.timeline.shots.map((shot) => ({
      id: shot.id,
      kind: shot.kind,
      frameCount: shot.frameCount,
      background: shot.background,
      backgroundOrbs: shot.backgroundOrbs,
      deviceBlurPx: shot.deviceBlurPx,
      deviceBlurStartSec: shot.deviceBlurStartSec,
      blurKeyframes: shot.blurKeyframes,
      opacityKeyframes: shot.opacityKeyframes,
      glassReflectionIntensity: shot.glassReflectionIntensity ?? params.runtime.glassReflectionIntensity,
      devices: shot.devices.map((dev) => ({
        id: dev.id,
        deviceId: dev.deviceId,
        zIndex: dev.zIndex,
        blurKeyframes: dev.blurKeyframes,
        opacityKeyframes: dev.opacityKeyframes,
        glassReflectionIntensity: dev.glassReflectionIntensity ?? shot.glassReflectionIntensity ?? params.runtime.glassReflectionIntensity,
      })),
    })),
    screenClipHashes: params.screenClipHashes,
    bgImageHashes: params.bgImageHashes,
    anisoMaxTaps: params.runtime.anisoMaxTaps,
    step2CacheCrf: params.runtime.step2CacheCrf,
    videoPreset: params.runtime.videoPreset,
  };
  return createHash("sha256").update(JSON.stringify(payload)).digest("hex").slice(0, 24);
}

export function sha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function serializeCompressedFrame(frame: CachedPass1Frame): Buffer {
  const metaBuf = Buffer.from(frame.metaJson, "utf8");
  const innerHeader = Buffer.alloc(16);
  innerHeader.writeUInt32LE(metaBuf.byteLength, 0);
  innerHeader.writeUInt32LE(frame.bodyRgba.byteLength, 4);
  innerHeader.writeUInt32LE(frame.screenAlpha.byteLength, 8);
  innerHeader.writeUInt32LE(frame.glassSpec.byteLength, 12);

  const rawPayload = Buffer.concat([
    innerHeader,
    metaBuf,
    Buffer.from(frame.bodyRgba.buffer, frame.bodyRgba.byteOffset, frame.bodyRgba.byteLength),
    Buffer.from(frame.screenAlpha.buffer, frame.screenAlpha.byteOffset, frame.screenAlpha.byteLength),
    Buffer.from(frame.glassSpec.buffer, frame.glassSpec.byteOffset, frame.glassSpec.byteLength),
  ]);
  const compressed = deflateSync(rawPayload, { level: 1 });
  const outerHeader = Buffer.alloc(8);
  CACHE_MAGIC.copy(outerHeader, 0);
  outerHeader.writeUInt32LE(CACHE_FORMAT_VERSION, 4);
  return Buffer.concat([outerHeader, compressed]);
}

function deserializeCompressedFrame(buf: Buffer, chunkSize: number): CachedPass1Frame | null {
  if (buf.byteLength < 12) return null;
  if (!buf.subarray(0, 4).equals(CACHE_MAGIC)) return null;
  if (buf.readUInt32LE(4) !== CACHE_FORMAT_VERSION) return null;

  let raw: Buffer;
  try {
    raw = inflateSync(buf.subarray(8), { chunkSize });
  } catch {
    return null;
  }
  if (raw.byteLength < 16) return null;

  const metaLen = raw.readUInt32LE(0);
  const bodyLen = raw.readUInt32LE(4);
  const alphaLen = raw.readUInt32LE(8);
  const specLen = raw.readUInt32LE(12);
  if (raw.byteLength !== 16 + metaLen + bodyLen + alphaLen + specLen) return null;

  let off = 16;
  const metaJson = raw.subarray(off, off + metaLen).toString("utf8");
  off += metaLen;
  const bodyRgba = new Uint8Array(raw.buffer, raw.byteOffset + off, bodyLen);
  off += bodyLen;
  const screenAlpha = new Uint8Array(raw.buffer, raw.byteOffset + off, alphaLen);
  off += alphaLen;
  const glassSpec = new Uint8Array(raw.buffer, raw.byteOffset + off, specLen);
  return { metaJson, bodyRgba, screenAlpha, glassSpec };
}

interface DiskCacheItem {
  kind: "step1" | "step2";
  key: string;
  fullPath: string;
  bytes: number;
  mtimeMs: number;
}

const ABANDONED_AFTER_MS = 24 * 3600 * 1000;

async function collectStep2Items(step2Dir: string): Promise<DiskCacheItem[]> {
  let files: string[];
  try {
    files = await readdir(step2Dir);
  } catch (err) {
    if (isEnoentError(err)) return [];
    throw err;
  }
  const items: DiskCacheItem[] = [];
  for (const fileName of files) {
    if (!fileName.endsWith(".mp4")) continue;
    const fullPath = path.join(step2Dir, fileName);
    try {
      const fileStat = await stat(fullPath);
      if (!fileStat.isFile()) continue;
      if (fileName.includes(".tmp-")) {
        // A render writes to its file all the time, so an old one belongs to a program that was killed.
        if (Date.now() - fileStat.mtimeMs > ABANDONED_AFTER_MS) await rm(fullPath, { force: true });
        continue;
      }
      items.push({
        kind: "step2",
        key: fileName.slice(0, -4),
        fullPath,
        bytes: fileStat.size,
        mtimeMs: fileStat.mtimeMs,
      });
    } catch (err) {
      if (!isEnoentError(err)) throw err;
    }
  }
  return items;
}

async function collectStep1Bucket(bucketDir: string, key: string): Promise<DiskCacheItem | null> {
  let files: string[];
  try {
    files = await readdir(bucketDir);
  } catch (err) {
    const code = getErrorCode(err);
    if (code === "ENOENT" || code === "ENOTDIR") return null;
    throw err;
  }
  let bytes = 0;
  let mtimeMs = 0;
  for (const fileName of files) {
    try {
      const fileStat = await stat(path.join(bucketDir, fileName));
      bytes += fileStat.size;
      mtimeMs = Math.max(mtimeMs, fileStat.mtimeMs);
    } catch (err) {
      if (!isEnoentError(err)) throw err;
    }
  }
  return { kind: "step1", key, fullPath: bucketDir, bytes, mtimeMs };
}

/** A full disk fails far from its cause, in a worker or in FFmpeg. Says which folders are in use, how full they are and what to do. */
export async function explainFullDisk(err: unknown, outputPath: string, cacheDir: string): Promise<unknown> {
  if (!/ENOSPC|EDQUOT|No space left on device/i.test(err instanceof Error ? err.message : String(err))) return err;
  const folders = { cache: path.resolve(cacheDir), output: path.dirname(path.resolve(outputPath)), "temporary files": tmpdir() };
  const free = await Promise.all(Object.entries(folders).map(async ([use, folder]) => {
    const space = await statfs(folder).catch(() => undefined);
    return `${use} in "${folder}"${space ? `: ${Math.floor((space.bavail * space.bsize) / 1e6)} MB free` : ""}`;
  }));
  return new Error(`No space left on the disk (ENOSPC), so no video was made. ${free.join("; ")}. Make room, or choose another cache folder with cacheDir, --cache-dir or VITA_CACHE_DIR.`, { cause: err });
}

/**
 * Enforces a single shared disk LRU budget (`maxDiskBytes`) across BOTH Step 1 bucket directories
 * and Step 2 intermediate MP4 files.
 */
export async function enforceSharedCacheDiskBudget(params: {
  cacheRootDir: string;
  maxDiskBytes: number;
  preserveStep1Keys?: Set<string>;
  preserveStep2Key?: string | ReadonlySet<string>;
}): Promise<void> {
  if (params.maxDiskBytes <= 0) return;
  let entries: string[];
  try {
    entries = await readdir(params.cacheRootDir);
  } catch (err) {
    if (isEnoentError(err)) return;
    throw err;
  }

  const items: DiskCacheItem[] = [];
  for (const name of entries) {
    const fullPath = path.join(params.cacheRootDir, name);
    if (name === STEP2_SUBDIR) {
      items.push(...(await collectStep2Items(fullPath)));
      continue;
    }
    // Only geometry buckets belong to this budget. cuts-v1 includes active jobs.
    if (!/^[a-f0-9]{24}$/.test(name)) continue;
    const bucket = await collectStep1Bucket(fullPath, name);
    if (bucket) items.push(bucket);
  }

  let totalBytes = items.reduce((acc, item) => acc + item.bytes, 0);
  if (totalBytes <= params.maxDiskBytes) return;

  items.sort((a, b) => a.mtimeMs - b.mtimeMs);
  for (const item of items) {
    if (totalBytes <= params.maxDiskBytes) break;
    if (item.kind === "step1" && params.preserveStep1Keys?.has(item.key)) continue;
    if (item.kind === "step2" && (typeof params.preserveStep2Key === "string" ? params.preserveStep2Key === item.key : params.preserveStep2Key?.has(item.key))) continue;
    await rm(item.fullPath, { recursive: true, force: true });
    totalBytes -= item.bytes;
  }
}

/**
 * Disk cache for Step 2 intermediate H.264 MP4 files (`<cacheRootDir>/step2/<step2Key>.mp4`)
 * using atomic temp-file commit and sharing the global LRU disk budget with Step 1 buckets.
 */
export class Step2Cache {
  constructor(
    private readonly cacheRootDir: string,
    private readonly maxDiskBytes: number,
  ) {}

  filePathFor(step2Key: string): string {
    return path.join(this.cacheRootDir, STEP2_SUBDIR, `${step2Key}.mp4`);
  }

  tempPathFor(step2Key: string): string {
    const nonce = randomBytes(4).toString("hex");
    return path.join(this.cacheRootDir, STEP2_SUBDIR, `${step2Key}.tmp-${process.pid}-${nonce}.mp4`);
  }

  async ensureDir(): Promise<void> {
    await mkdir(path.join(this.cacheRootDir, STEP2_SUBDIR), { recursive: true });
  }

  async commitTemp(tempPath: string, step2Key: string): Promise<string> {
    const targetPath = this.filePathFor(step2Key);
    await rename(tempPath, targetPath);
    return targetPath;
  }

  async get(step2Key: string): Promise<string | null> {
    if (this.maxDiskBytes <= 0) return null;
    const filePath = this.filePathFor(step2Key);
    try {
      const fileStat = await stat(filePath);
      if (!fileStat.isFile() || fileStat.size <= 0) return null;
      const now = new Date();
      await utimes(filePath, now, now);
      return filePath;
    } catch (err) {
      if (isEnoentError(err)) return null;
      throw err;
    }
  }

  async touchAndEnforceBudget(
    preserveStep2Key?: string | ReadonlySet<string>,
    preserveStep1Keys?: Set<string>,
  ): Promise<void> {
    await enforceSharedCacheDiskBudget({
      cacheRootDir: this.cacheRootDir,
      maxDiskBytes: this.maxDiskBytes,
      ...(preserveStep1Keys ? { preserveStep1Keys } : {}),
      ...(preserveStep2Key ? { preserveStep2Key } : {}),
    });
  }
}

/** Budget retained buffers only. Temporary inflate and rendering workspaces are separate. */
export function splitBodyCache(bytes: number, workers: number, disk: boolean) {
  const total = Number.isSafeInteger(bytes) && bytes > 0 ? bytes : 0;
  const slots = Math.max(1, workers);
  const perWorker = disk ? Math.min(16 * 1024 * 1024, Math.floor(total / (2 * slots))) : 0;
  return { compressed: total - perWorker * slots, perWorker };
}

/** Two-tier cache for compressed Step 1 frames in RAM and on disk. */
export class Pass1Cache {
  // Predict the next inflate buffer from a validated frame. Larger frames still decode in chunks.
  private inflateChunk = 64 * 1024;
  private decode(encoded: Buffer): CachedPass1Frame | null {
    const frame = deserializeCompressedFrame(encoded, this.inflateChunk);
    if (frame) {
      const used = 16 + Buffer.byteLength(frame.metaJson) + frame.bodyRgba.byteLength + frame.screenAlpha.byteLength + frame.glassSpec.byteLength;
      this.inflateChunk = Math.min(8 * 1024 * 1024, (Math.floor(used / 65536) + 1) * 65536);
    }
    return frame;
  }
  private readonly ram = new Map<string, Buffer>();
  private ramBytes = 0;

  constructor(
    private readonly diskDir: string,
    private readonly maxRamBytes: number,
    private readonly maxDiskBytes: number,
    readonly heldLimit = 0,
  ) {}

  get directory(): string {
    return this.diskDir;
  }

  /** Whether other threads can read the frames stored here. */
  get keepsOnDisk(): boolean {
    return this.maxDiskBytes > 0;
  }

  private framePath(cacheKey: string, frameIndex: number): string {
    return path.join(this.diskDir, cacheKey, `f${String(frameIndex).padStart(5, "0")}.vp1c`);
  }

  private memKey(cacheKey: string, frameIndex: number): string {
    return `${cacheKey}:${frameIndex}`;
  }

  /** Only check presence here. Validate and inflate once at consumption time. */
  async probe(cacheKey: string, frameIndex: number): Promise<"ram" | "disk" | null> {
    if (this.ram.has(this.memKey(cacheKey, frameIndex))) return "ram";
    try {
      return (await stat(this.framePath(cacheKey, frameIndex))).isFile() ? "disk" : null;
    } catch {
      return null;
    }
  }

  async get(
    cacheKey: string,
    frameIndex: number,
  ): Promise<{ frame: CachedPass1Frame; source: "ram" | "disk" } | null> {
    const mk = this.memKey(cacheKey, frameIndex);
    const inRam = this.ram.get(mk);
    if (inRam) {
      this.ram.delete(mk);
      this.ram.set(mk, inRam);
      const parsed = this.decode(inRam);
      if (parsed) return { frame: parsed, source: "ram" };
      this.ramBytes -= inRam.byteLength;
      this.ram.delete(mk);
    }

    const filePath = this.framePath(cacheKey, frameIndex);
    let raw: Buffer;
    try {
      raw = await readFile(filePath);
    } catch (err) {
      if (isEnoentError(err)) return null;
      throw err;
    }
    const parsed = this.decode(raw);
    if (!parsed) {
      await rm(filePath, { force: true });
      return null;
    }
    this.putRamEncoded(mk, raw);
    return { frame: parsed, source: "disk" };
  }

  async put(cacheKey: string, frameIndex: number, frame: CachedPass1Frame): Promise<void> {
    const encoded = serializeCompressedFrame(frame);
    this.putRamEncoded(this.memKey(cacheKey, frameIndex), encoded);
    if (this.maxDiskBytes > 0) await this.writeToDisk(cacheKey, frameIndex, encoded);
  }

  /** Stores frames again that are only in memory, for example after the disk budget removed them. */
  async restoreToDisk(cacheKey: string, frameCount: number): Promise<void> {
    for (let frame = 0; frame < frameCount; frame++) {
      const encoded = this.ram.get(this.memKey(cacheKey, frame));
      if (encoded && !(await stat(this.framePath(cacheKey, frame)).catch(() => null))) await this.writeToDisk(cacheKey, frame, encoded);
    }
  }

  private async writeToDisk(cacheKey: string, frameIndex: number, encoded: Buffer): Promise<void> {
    const dir = path.join(this.diskDir, cacheKey);
    await mkdir(dir, { recursive: true });
    // Written under another name first, so no render ever reads a half-written frame.
    const target = this.framePath(cacheKey, frameIndex);
    const temp = `${target}.tmp-${process.pid}-${randomBytes(4).toString("hex")}`;
    try {
      await writeFile(temp, encoded);
      await rename(temp, target).catch(async (err: unknown) => {
        // Windows refuses while another render reads the same frame; that one is as good as this.
        if (!(await stat(target).catch(() => null))) throw err;
      });
    } finally {
      await rm(temp, { force: true });
    }
  }

  async enforceDiskBudget(preserveKey?: string): Promise<void> {
    await enforceSharedCacheDiskBudget({
      cacheRootDir: this.diskDir,
      maxDiskBytes: this.maxDiskBytes,
      ...(preserveKey ? { preserveStep1Keys: new Set([preserveKey]) } : {}),
    });
  }

  private putRamEncoded(key: string, encoded: Buffer): void {
    if (this.maxRamBytes <= 0) return;
    const bytes = encoded.byteLength;
    if (bytes > this.maxRamBytes) return;

    const existing = this.ram.get(key);
    if (existing) {
      this.ramBytes -= existing.byteLength;
      this.ram.delete(key);
    }
    while (this.ramBytes + bytes > this.maxRamBytes && this.ram.size > 0) {
      const oldestKey = this.ram.keys().next().value;
      if (!oldestKey) break;
      const oldest = this.ram.get(oldestKey);
      if (oldest) this.ramBytes -= oldest.byteLength;
      this.ram.delete(oldestKey);
    }
    this.ram.set(key, encoded);
    this.ramBytes += bytes;
  }
}
