import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { deflateSync, inflateSync } from "node:zlib";
import type { RuntimeConfig } from "./config.js";
import type { SceneConfig } from "./schema.js";

export interface CachedPass1Frame {
  metaJson: string;
  bodyRgba: Uint8Array;
  screenAlpha: Uint8Array;
  glassSpec: Uint8Array;
}

const CACHE_MAGIC = Buffer.from("VP1C", "ascii");
const CACHE_FORMAT_VERSION = 2;

/**
 * Computes the 7-factor SHA-256 Pass 1 cache key.
 *
 * Intentionally EXCLUDES `screenClip`, `background`, and `glassReflectionIntensity`
 * so swapping screen clips, backgrounds, or glass reflection hits 100% of Pass 1 frames.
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
    material: {
      mode: params.scene.materialMode,
    },
    raster: {
      width: params.scene.resolution.width,
      height: params.scene.resolution.height,
      msaaSamples: params.runtime.msaaSamples,
      tileSize: params.runtime.tileSize,
    },
    timeline: {
      fps: params.scene.fps,
      durationSec: params.scene.durationSec,
    },
    motion: params.scene.motion,
    lighting: {
      ...params.scene.lighting,
      hdrSha256: params.hdrBytesHash,
    },
    shadow: params.scene.shadow,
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

/**
 * Two-tier Pass 1 cache storing fast-deflated frames in both bounded RAM LRU and disk cache.
 * Compression shrinks 150 Full HD frames from ~730 MiB to ~16 MiB, avoiding LRU thrashing
 * and fitting comfortably inside tight sandbox RAM/disk budgets.
 */
export class Pass1Cache {
  private readonly ram = new Map<string, Buffer>();
  private ramBytes = 0;

  constructor(
    private readonly diskDir: string,
    private readonly maxRamBytes: number,
    private readonly maxDiskBytes: number,
  ) {}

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
      const parsed = deserializeCompressedFrame(inRam);
      if (parsed) {
        return { frame: parsed, source: "ram" };
      }
      this.ramBytes -= inRam.byteLength;
      this.ram.delete(mk);
    }

    const filePath = this.framePath(cacheKey, frameIndex);
    try {
      const raw = await readFile(filePath);
      const parsed = deserializeCompressedFrame(raw);
      if (!parsed) {
        await rm(filePath, { force: true });
        return null;
      }
      this.putRamEncoded(mk, raw);
      return { frame: parsed, source: "disk" };
    } catch {
      return null;
    }
  }

  async put(cacheKey: string, frameIndex: number, frame: CachedPass1Frame): Promise<void> {
    const encoded = serializeCompressedFrame(frame);
    const mk = this.memKey(cacheKey, frameIndex);
    this.putRamEncoded(mk, encoded);

    if (this.maxDiskBytes <= 0) {
      return;
    }
    const dir = path.join(this.diskDir, cacheKey);
    await mkdir(dir, { recursive: true });
    await writeFile(this.framePath(cacheKey, frameIndex), encoded);
  }

  async enforceDiskBudget(preserveKey?: string): Promise<void> {
    if (this.maxDiskBytes <= 0) return;
    let entries: string[];
    try {
      entries = await readdir(this.diskDir);
    } catch {
      return;
    }
    const buckets: Array<{ key: string; dir: string; bytes: number; mtimeMs: number }> = [];
    let totalBytes = 0;
    for (const key of entries) {
      const dir = path.join(this.diskDir, key);
      let bytes = 0;
      let mtimeMs = 0;
      try {
        const files = await readdir(dir);
        for (const f of files) {
          const st = await stat(path.join(dir, f));
          bytes += st.size;
          mtimeMs = Math.max(mtimeMs, st.mtimeMs);
        }
      } catch {
        continue;
      }
      buckets.push({ key, dir, bytes, mtimeMs });
      totalBytes += bytes;
    }
    if (totalBytes <= this.maxDiskBytes) return;

    buckets.sort((a, b) => a.mtimeMs - b.mtimeMs);
    for (const bucket of buckets) {
      if (totalBytes <= this.maxDiskBytes) break;
      if (bucket.key === preserveKey) continue;
      await rm(bucket.dir, { recursive: true, force: true });
      totalBytes -= bucket.bytes;
    }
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
      if (oldest) {
        this.ramBytes -= oldest.byteLength;
      }
      this.ram.delete(oldestKey);
    }
    this.ram.set(key, encoded);
    this.ramBytes += bytes;
  }
}
