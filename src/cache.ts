import { createHash, randomBytes } from "node:crypto";
import { mkdir, readdir, readFile, rename, rm, stat, utimes, writeFile } from "node:fs/promises";
import path from "node:path";
import { deflateSync, inflateSync } from "node:zlib";
import type { RuntimeConfig } from "./config.js";
import { resolveFramingOffset, resolveViewportTransform } from "./presets.js";
import type {
  NormalizedTimeline,
  ResolvedDeviceLayer,
  ResolvedShot,
  SceneConfig,
  ScreenSegmentConfig,
} from "./schema.js";

export interface CachedPass1Frame {
  metaJson: string;
  bodyRgba: Uint8Array;
  screenAlpha: Uint8Array;
  glassSpec: Uint8Array;
}

const CACHE_MAGIC = Buffer.from("VP1C", "ascii");
const CACHE_FORMAT_VERSION = 5;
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
  if (params.shot.kind === "footage") return "footage-shot";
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
  size: number;
  mtimeMs: number;
}

export interface ComputeStep2CacheKeyParams {
  step1Keys: string[];
  timeline: NormalizedTimeline;
  screenClipHashes: Array<{ shotIndex: number; deviceLayerId?: string; path: string; size: number; mtimeMs: number; segment?: ScreenSegmentConfig }>;
  bgImageHashes: Array<{ shotIndex: number; path: string; size: number; mtimeMs: number }>;
  footageHashes?: Array<{ shotIndex: number; path: string; size: number; mtimeMs: number }>;
  runtime: Pick<RuntimeConfig, "anisoMaxTaps" | "glassReflectionIntensity" | "step2CacheCrf" | "videoPreset">;
}

/**
 * Computes a SHA-256 cache key for the lightweight Step 2 intermediate MP4.
 * Includes Pass 2 screen FX (`screenDimKeyframes`, `screenBlurKeyframes`, `screenRedactRects`,
 * `screenPatchRects`, `screenScrimKeyframes`, `screenScrimRgb`) and `footage` shot
 * metadata/fingerprints while keeping Step 1 keys completely invariant.
 */
export function computeStep2CacheKey(params: ComputeStep2CacheKeyParams): string {
  const payload = {
    v: 4,
    step1Keys: params.step1Keys,
    resolution: params.timeline.resolution,
    fps: params.timeline.fps,
    totalFrames: params.timeline.totalFrames,
    transitionTimingMode: params.timeline.transitionTimingMode,
    shots: params.timeline.shots.map((shot, sIdx) => {
      const nextShot = params.timeline.shots[sIdx + 1];
      const nextOverlapFrames =
        params.timeline.transitionTimingMode === "preserve_total" &&
        nextShot &&
        nextShot.transitionIn.type !== "cut" &&
        nextShot.transitionIn.overlapFrames > 0
          ? nextShot.transitionIn.overlapFrames
          : 0;
      return {
      id: shot.id,
      kind: shot.kind,
      frameCount: shot.frameCount,
      nextOverlapFrames,
      background: shot.background,
      backgroundOrbs: shot.backgroundOrbs,
      footage: shot.footage ?? null,
      deviceBlurPx: shot.deviceBlurPx,
      deviceBlurStartSec: shot.deviceBlurStartSec,
      blurKeyframes: shot.blurKeyframes,
      opacityKeyframes: shot.opacityKeyframes,
      screenDimKeyframes: shot.screenDimKeyframes,
      screenBlurKeyframes: shot.screenBlurKeyframes,
      screenRedactRects: shot.screenRedactRects,
      screenPatchRects: shot.screenPatchRects,
      screenScrimKeyframes: shot.screenScrimKeyframes,
      screenScrimRgb: shot.screenScrimRgb,
      glassReflectionIntensity: shot.glassReflectionIntensity ?? params.runtime.glassReflectionIntensity,
      devices: shot.devices.map((dev) => ({
        id: dev.id,
        deviceId: dev.deviceId,
        zIndex: dev.zIndex,
        blurKeyframes: dev.blurKeyframes,
        opacityKeyframes: dev.opacityKeyframes,
        screenDimKeyframes: dev.screenDimKeyframes,
        screenBlurKeyframes: dev.screenBlurKeyframes,
        screenRedactRects: dev.screenRedactRects,
        screenPatchRects: dev.screenPatchRects,
        screenScrimKeyframes: dev.screenScrimKeyframes,
        screenScrimRgb: dev.screenScrimRgb,
        glassReflectionIntensity: dev.glassReflectionIntensity ?? shot.glassReflectionIntensity ?? params.runtime.glassReflectionIntensity,
      })),
    };
    }),
    screenClipHashes: params.screenClipHashes,
    bgImageHashes: params.bgImageHashes,
    footageHashes: params.footageHashes ?? [],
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

function deserializeCompressedFrame(buf: Buffer): CachedPass1Frame | null {
  if (buf.byteLength < 12) return null;
  if (!buf.subarray(0, 4).equals(CACHE_MAGIC)) return null;
  if (buf.readUInt32LE(4) !== CACHE_FORMAT_VERSION) return null;

  let raw: Buffer;
  try {
    raw = inflateSync(buf.subarray(8));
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

export interface CachedDeviceScreenFrameMeta {
  visible: boolean;
  h: number[];
  m?: number[];
  n?: number[];
}

export interface CachedDeviceScreenTrack {
  deviceId: string;
  screenDecodeW: number;
  screenDecodeH: number;
  frames: CachedDeviceScreenFrameMeta[];
}

export interface CachedSidecarShotBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface Step2ContextSidecar {
  v: 1 | 2;
  shots: Array<{
    shotIndex: number;
    devices: CachedDeviceScreenTrack[];
    deviceBbox?: CachedSidecarShotBounds;
    screenBbox?: CachedSidecarShotBounds;
  }>;
}

interface DiskCacheItem {
  kind: "step1" | "step2";
  key: string;
  fullPath: string;
  extraPaths?: string[];
  bytes: number;
  mtimeMs: number;
}

async function collectStep2Items(step2Dir: string): Promise<DiskCacheItem[]> {
  let files: string[];
  try {
    files = await readdir(step2Dir);
  } catch (err) {
    if (isEnoentError(err)) return [];
    throw err;
  }
  const items: DiskCacheItem[] = [];
  const pairedCtxNames = new Set<string>();
  for (const fileName of files) {
    if (!fileName.endsWith(".mp4") || fileName.includes(".tmp-")) continue;
    const fullPath = path.join(step2Dir, fileName);
    const key = fileName.slice(0, -4);
    const ctxName = `${key}.ctx.json`;
    const ctxPath = path.join(step2Dir, ctxName);
    try {
      const fileStat = await stat(fullPath);
      if (!fileStat.isFile()) continue;
      let bytes = fileStat.size;
      const extraPaths: string[] = [];
      try {
        const ctxStat = await stat(ctxPath);
        if (ctxStat.isFile()) {
          bytes += ctxStat.size;
          extraPaths.push(ctxPath);
          pairedCtxNames.add(ctxName);
        }
      } catch (err) {
        if (!isEnoentError(err)) throw err;
      }
      items.push({
        kind: "step2",
        key,
        fullPath,
        ...(extraPaths.length > 0 ? { extraPaths } : {}),
        bytes,
        mtimeMs: fileStat.mtimeMs,
      });
    } catch (err) {
      if (!isEnoentError(err)) throw err;
    }
  }
  for (const fileName of files) {
    if (!fileName.endsWith(".ctx.json") || fileName.includes(".tmp-") || pairedCtxNames.has(fileName)) continue;
    const ctxPath = path.join(step2Dir, fileName);
    const key = fileName.slice(0, -9);
    try {
      const ctxStat = await stat(ctxPath);
      if (!ctxStat.isFile()) continue;
      items.push({
        kind: "step2",
        key,
        fullPath: ctxPath,
        bytes: ctxStat.size,
        mtimeMs: 0,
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

/**
 * Enforces a single shared disk LRU budget (`maxDiskBytes`) across BOTH Step 1 bucket directories
 * and Step 2 intermediate MP4 files.
 */
export async function enforceSharedCacheDiskBudget(params: {
  cacheRootDir: string;
  maxDiskBytes: number;
  preserveStep1Keys?: Set<string>;
  preserveStep2Key?: string;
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
    const bucket = await collectStep1Bucket(fullPath, name);
    if (bucket) items.push(bucket);
  }

  let totalBytes = items.reduce((acc, item) => acc + item.bytes, 0);
  if (totalBytes <= params.maxDiskBytes) return;

  items.sort((a, b) => a.mtimeMs - b.mtimeMs);
  for (const item of items) {
    if (totalBytes <= params.maxDiskBytes) break;
    if (item.kind === "step1" && params.preserveStep1Keys?.has(item.key)) continue;
    if (item.kind === "step2" && params.preserveStep2Key === item.key) continue;
    await rm(item.fullPath, { recursive: true, force: true });
    if (item.extraPaths) {
      for (const extra of item.extraPaths) {
        await rm(extra, { force: true });
      }
    }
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

  ctxPathFor(step2Key: string): string {
    return path.join(this.cacheRootDir, STEP2_SUBDIR, `${step2Key}.ctx.json`);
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

  async writeCtxSidecar(step2Key: string, sidecar: Step2ContextSidecar): Promise<string> {
    await this.ensureDir();
    const targetPath = this.ctxPathFor(step2Key);
    const nonce = randomBytes(4).toString("hex");
    const tmpPath = path.join(this.cacheRootDir, STEP2_SUBDIR, `${step2Key}.tmp-${process.pid}-${nonce}.ctx.json`);
    try {
      await writeFile(tmpPath, JSON.stringify(sidecar), "utf8");
      await rename(tmpPath, targetPath);
      return targetPath;
    } catch (err) {
      await rm(tmpPath, { force: true });
      throw err;
    }
  }

  async getCtxSidecar(step2Key: string): Promise<Step2ContextSidecar | null> {
    if (this.maxDiskBytes <= 0) return null;
    const ctxPath = this.ctxPathFor(step2Key);
    try {
      const raw = await readFile(ctxPath, "utf8");
      const parsed = JSON.parse(raw) as Partial<Step2ContextSidecar>;
      if (parsed && (parsed.v === 1 || parsed.v === 2) && Array.isArray(parsed.shots)) {
        return parsed as Step2ContextSidecar;
      }
      console.warn(`[vita-mockup-3d] Ignoring malformed Step-2 sidecar "${ctxPath}"`);
      return null;
    } catch (err) {
      if (isEnoentError(err)) return null;
      console.warn(`[vita-mockup-3d] Failed reading Step-2 sidecar "${ctxPath}": ${err instanceof Error ? err.message : String(err)}`);
      return null;
    }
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
    preserveStep2Key?: string,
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

/**
 * Two-tier Step 1 cache storing fast-deflated frames in both bounded RAM LRU and disk cache.
 */
export class Pass1Cache {
  private readonly ram = new Map<string, Buffer>();
  private ramBytes = 0;

  constructor(
    private readonly diskDir: string,
    private readonly maxRamBytes: number,
    private readonly maxDiskBytes: number,
  ) {}

  get directory(): string {
    return this.diskDir;
  }

  private framePath(cacheKey: string, frameIndex: number): string {
    return path.join(this.diskDir, cacheKey, `f${String(frameIndex).padStart(5, "0")}.vp1c`);
  }

  private memKey(cacheKey: string, frameIndex: number): string {
    return `${cacheKey}:${frameIndex}`;
  }

  /** Fast presence check without reading or inflating `.vp1c` payloads twice. */
  async probe(cacheKey: string, frameIndex: number): Promise<"ram" | "disk" | null> {
    if (this.ram.has(this.memKey(cacheKey, frameIndex))) return "ram";
    if (this.maxDiskBytes <= 0) return null;
    try {
      const s = await stat(this.framePath(cacheKey, frameIndex));
      return s.isFile() && s.size > 12 ? "disk" : null;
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
      const parsed = deserializeCompressedFrame(inRam);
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
    const parsed = deserializeCompressedFrame(raw);
    if (!parsed) {
      await rm(filePath, { force: true });
      return null;
    }
    this.putRamEncoded(mk, raw);
    return { frame: parsed, source: "disk" };
  }

  async put(cacheKey: string, frameIndex: number, frame: CachedPass1Frame): Promise<void> {
    await this.putAliases(cacheKey, [frameIndex], frame);
  }

  /** Compresses once and writes the same rendered Pass 1 frame to all identical-pose frame indices. */
  async putAliases(cacheKey: string, frameIndices: number[], frame: CachedPass1Frame): Promise<void> {
    if (frameIndices.length === 0) return;
    const encoded = serializeCompressedFrame(frame);
    for (const idx of frameIndices) {
      this.putRamEncoded(this.memKey(cacheKey, idx), encoded);
    }
    if (this.maxDiskBytes <= 0) return;
    const dir = path.join(this.diskDir, cacheKey);
    await mkdir(dir, { recursive: true });
    for (const idx of frameIndices) {
      await writeFile(this.framePath(cacheKey, idx), encoded);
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
