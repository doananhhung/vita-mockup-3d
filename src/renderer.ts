import { mkdir, readdir, readFile, rm, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { Worker } from "node:worker_threads";
import { buildAudioFilterGraph, measureAudioLoudnormPass1, validateSceneAudioInputs, type FootageAudioSource } from "./audio.js";
import {
  applyOpticalBlurRgba,
  blendRgbaWithOpacityOverRgb24,
  blendRgbaWithOpacityOverRgba,
  evaluateScalarKeyframes,
  renderBackgroundFrameRgb24,
  renderBackgroundFrameRgba,
  renderBackgroundFromBaseRgb24,
  renderGraphicBackgroundRgb24,
  type PixelBbox,
} from "./blur.js";
import {
  computeDeviceStep1CacheKey,
  computePass1CacheKey,
  computeStep2CacheKey,
  Pass1Cache,
  sha256Hex,
  Step2Cache,
  type CachedDeviceScreenTrack,
  type CachedPass1Frame,
  type Step2ContextSidecar,
} from "./cache.js";
import { evaluateExtraCameraMotion, isExtraMotionPreset } from "./camera-motions.js";
import { resolveRuntimeConfig, type RuntimeConfig } from "./config.js";
import {
  checkBinaryVersion,
  decodeBackgroundImageRgb24,
  encodeRgbaToPng,
  inspectMedia,
  openFootageDecodePipe,
  openScreenDecodePipe,
  openVideoEncodePipe,
  remuxStep2Video,
  validateBackgroundImage,
  type DecodedFrameStream,
  type MediaInfo,
  type VideoEncoderPipe,
} from "./media.js";
import {
  blendRgbaOverRgba,
  createOverlaySession,
  probeCanvasSupport,
  validateOverlayAssets,
  type OverlaySession,
  type ShotDeviceBoundsWindow,
} from "./overlay.js";
import type { WorkerShotGroup } from "./pass1-worker.js";
import type {
  Pass2LayerFrameRef,
  Pass2ShotConfig,
  Pass2WorkerError,
  Pass2WorkerInitData,
  Pass2WorkerMessage,
  Pass2WorkerResult,
} from "./pass2-worker.js";
import type { OverlayScreenContext } from "./popout.js";
import { computeReferenceScale, resolveFocusZoomTarget, resolveFramingOffset, resolveFramingViewport, resolveViewportTransform } from "./presets.js";
import {
  DEFAULT_DEVICE_ID,
  deviceMetaSchema,
  normalizeScene,
  validateScene,
  type AnySceneConfigInput,
  type BackgroundConfigV2,
  type DeviceMeta,
  type FootageConfig,
  type MotionKeyframe,
  type NormalizedTimeline,
  type ResolvedDeviceLayer,
  type ResolvedShot,
  type SafeZonePresetId,
  type SceneConfig,
  type ScreenPatchRectConfig,
  type ScreenSegmentConfig,
} from "./schema.js";
import {
  buildShotEdgeScrimWindows,
  createInlineStep3Compositor,
  hasStep3Work,
  runStep3FromStep2File,
  type InlineStep3Compositor,
} from "./step3.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PACKAGE_ROOT = path.resolve(__dirname, "..");

interface WasmPass1ResultHandle {
  readonly meta_json: string;
  body_rgba(): Uint8Array;
  screen_alpha(): Uint8Array;
  glass_spec(): Uint8Array;
  free(): void;
}

interface WasmMockupSessionHandle {
  render_pass1_frame(setupJson: string, poseJson: string): WasmPass1ResultHandle;
  free(): void;
}

interface WasmVideoCompositorHandle {
  update_screen(rgb: Uint8Array, width: number, height: number): void;
  set_screen_fx?(screenDim: number, screenBlurPx: number, redactRectsJson?: string): void;
  set_screen_scrim?(opacity: number, r: number, g: number, b: number): void;
  composite_frame(
    metaJson: string,
    bodyRgba: Uint8Array,
    screenAlpha: Uint8Array,
    glassSpec: Uint8Array,
  ): Uint8Array;
  free(): void;
}

interface WasmModuleBindings {
  MockupSession: new (glbBytes: Uint8Array, hdrBytes?: Uint8Array) => WasmMockupSessionHandle;
  VideoCompositor?: new (
    width: number,
    height: number,
    paramsJson: string,
    bgRgb?: Uint8Array,
  ) => WasmVideoCompositorHandle;
  composite_pass2_frame(
    metaJson: string,
    bodyRgba: Uint8Array,
    screenAlpha: Uint8Array,
    glassSpec: Uint8Array,
    screenRgb: Uint8Array | undefined,
    screenWidth: number,
    screenHeight: number,
    paramsJson: string,
  ): Uint8Array;
  composite_pass2_frame_v2?(
    metaJson: string,
    bodyRgba: Uint8Array,
    screenAlpha: Uint8Array,
    glassSpec: Uint8Array,
    screenRgb: Uint8Array | undefined,
    screenWidth: number,
    screenHeight: number,
    bgRgb: Uint8Array | undefined,
    paramsJson: string,
  ): Uint8Array;
}

let cachedWasmBindings: WasmModuleBindings | null = null;

function loadWasmBindings(): WasmModuleBindings {
  if (cachedWasmBindings) return cachedWasmBindings;
  const require = createRequire(import.meta.url);
  const wasmEntryPath = path.join(PACKAGE_ROOT, "pkg", "vita_mockup_wasm.js");
  const mod = require(wasmEntryPath) as Partial<WasmModuleBindings>;
  if (typeof mod.MockupSession !== "function" || typeof mod.composite_pass2_frame !== "function") {
    throw new Error(`WASM module at ${wasmEntryPath} is missing expected exports`);
  }
  cachedWasmBindings = mod as WasmModuleBindings;
  return cachedWasmBindings;
}

function compositePass2(
  wasm: WasmModuleBindings,
  frame: CachedPass1Frame,
  screenRgb: Uint8Array | undefined,
  screenWidth: number,
  screenHeight: number,
  bgRgb: Uint8Array | undefined,
  paramsJson: string,
): Uint8Array {
  if (typeof wasm.composite_pass2_frame_v2 === "function") {
    return wasm.composite_pass2_frame_v2(
      frame.metaJson,
      frame.bodyRgba,
      frame.screenAlpha,
      frame.glassSpec,
      screenRgb,
      screenWidth,
      screenHeight,
      bgRgb,
      paramsJson,
    );
  }
  if (bgRgb) {
    throw new Error("WASM module missing composite_pass2_frame_v2 required for image backgrounds");
  }
  return wasm.composite_pass2_frame(
    frame.metaJson,
    frame.bodyRgba,
    frame.screenAlpha,
    frame.glassSpec,
    screenRgb,
    screenWidth,
    screenHeight,
    paramsJson,
  );
}

function detectWasmSimdSupport(): boolean {
  const simdProbe = new Uint8Array([
    0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253,
    15, 253, 98, 11,
  ]);
  return WebAssembly.validate(simdProbe);
}

export interface PreflightReport {
  ok: boolean;
  nodeVersion: string;
  wasmSimd: boolean;
  wasmLoaded: boolean;
  canvasAvailable: boolean;
  canvasFontCount: number;
  ffmpegVersion: string | null;
  ffprobeVersion: string | null;
  availableModels: string[];
  availableEnvPresets: string[];
  errors: string[];
}

export async function listDevices(): Promise<DeviceMeta[]> {
  const modelsDir = path.join(PACKAGE_ROOT, "assets", "models");
  const entries = await readdir(modelsDir);
  const metaFiles = entries.filter((name) => name.endsWith(".meta.json")).sort();
  const devices: DeviceMeta[] = [];
  for (const file of metaFiles) {
    const raw = JSON.parse(await readFile(path.join(modelsDir, file), "utf8")) as unknown;
    devices.push(deviceMetaSchema.parse(raw));
  }
  return devices;
}

export async function listEnvPresets(): Promise<string[]> {
  const envDir = path.join(PACKAGE_ROOT, "assets", "env");
  const entries = await readdir(envDir);
  return entries.filter((name) => name.endsWith(".hdr")).map((name) => name.slice(0, -4)).sort();
}

async function checkDeviceAsset(deviceId: string, errors: string[]): Promise<void> {
  try {
    const metaPath = path.join(PACKAGE_ROOT, "assets", "models", `${deviceId}.meta.json`);
    const rawMeta = JSON.parse(await readFile(metaPath, "utf8")) as unknown;
    deviceMetaSchema.parse(rawMeta);
    await readFile(path.join(PACKAGE_ROOT, "assets", "models", `${deviceId}.glb`));
  } catch (err) {
    errors.push(`Device asset "${deviceId}" invalid or missing: ${err instanceof Error ? err.message : String(err)}`);
  }
}

async function collectPreflightCatalogs(errors: string[]): Promise<{ availableModels: string[]; availableEnvPresets: string[] }> {
  let availableModels: string[] = [];
  try {
    availableModels = (await listDevices()).map((device) => device.deviceId);
  } catch (err) {
    errors.push(`Failed to list device models: ${err instanceof Error ? err.message : String(err)}`);
  }
  let availableEnvPresets: string[] = [];
  try {
    availableEnvPresets = await listEnvPresets();
  } catch (err) {
    errors.push(`Failed to list env presets: ${err instanceof Error ? err.message : String(err)}`);
  }
  return { availableModels, availableEnvPresets };
}

export async function preflight(deviceId = DEFAULT_DEVICE_ID): Promise<PreflightReport> {
  const errors: string[] = [];
  const wasmSimd = detectWasmSimdSupport();
  if (!wasmSimd) errors.push("WASM SIMD v128 is not supported by this Node runtime");
  let wasmLoaded = false;
  try {
    loadWasmBindings();
    wasmLoaded = true;
  } catch (err) {
    errors.push(`WASM bindings unavailable: ${err instanceof Error ? err.message : String(err)}`);
  }
  const [ffmpegVersion, ffprobeVersion, catalogs, canvasSupport] = await Promise.all([
    checkBinaryVersion("ffmpeg"),
    checkBinaryVersion("ffprobe"),
    collectPreflightCatalogs(errors),
    probeCanvasSupport(),
  ]);
  if (!ffmpegVersion) errors.push("ffmpeg binary not found in PATH");
  if (!ffprobeVersion) errors.push("ffprobe binary not found in PATH");
  await checkDeviceAsset(deviceId, errors);
  return {
    ok: errors.length === 0,
    nodeVersion: process.version,
    wasmSimd,
    wasmLoaded,
    canvasAvailable: canvasSupport.available,
    canvasFontCount: canvasSupport.fontCount,
    ffmpegVersion,
    ffprobeVersion,
    ...catalogs,
    errors,
  };
}

function applyEasing(t: number, easing: SceneConfig["motion"]["easing"]): number {
  const u = Math.max(0, Math.min(1, t));
  switch (easing) {
    case "linear":
      return u;
    case "ease_in_out_cubic":
      return u < 0.5 ? 4 * u * u * u : 1 - Math.pow(-2 * u + 2, 3) / 2;
    case "ease_out_cubic":
      return 1 - Math.pow(1 - u, 3);
    case "ease_out_quint":
      return 1 - Math.pow(1 - u, 5);
    case "ease_in_out_sine":
    case "smooth_spline":
      return -(Math.cos(Math.PI * u) - 1) / 2;
    case "ease_out_back": {
      const c1 = 1.70158;
      const c3 = c1 + 1;
      return 1 + c3 * Math.pow(u - 1, 3) + c1 * Math.pow(u - 1, 2);
    }
  }
}

function computeEffectiveDeviceBlurPx(
  device: ResolvedDeviceLayer,
  localFrame: number,
  fps: number,
  frameWidth: number,
  frameHeight: number,
): number {
  if (device.blurKeyframes.length === 0) return 0;
  const raw = evaluateScalarKeyframes(device.blurKeyframes, localFrame / Math.max(1, fps), 0);
  return Math.max(0, raw) * computeReferenceScale(frameWidth, frameHeight);
}

function computeEffectiveDeviceOpacity(
  device: ResolvedDeviceLayer,
  localFrame: number,
  fps: number,
): number {
  if (device.opacityKeyframes.length === 0) return 1;
  const raw = evaluateScalarKeyframes(device.opacityKeyframes, localFrame / Math.max(1, fps), 1);
  return Math.max(0, Math.min(1, raw));
}

function computeEffectiveScreenDim(
  device: ResolvedDeviceLayer,
  localFrame: number,
  fps: number,
): number {
  if (device.screenDimKeyframes.length === 0) return 0;
  const raw = evaluateScalarKeyframes(device.screenDimKeyframes, localFrame / Math.max(1, fps), 0);
  return Math.max(0, Math.min(1, raw));
}

function computeEffectiveScreenBlurPx(
  device: ResolvedDeviceLayer,
  localFrame: number,
  fps: number,
): number {
  if (device.screenBlurKeyframes.length === 0) return 0;
  const raw = evaluateScalarKeyframes(device.screenBlurKeyframes, localFrame / Math.max(1, fps), 0);
  return Math.max(0, raw);
}

function computeEffectiveScreenScrim(
  device: ResolvedDeviceLayer,
  localFrame: number,
  fps: number,
): number {
  if (device.screenScrimKeyframes.length === 0) return 0;
  const raw = evaluateScalarKeyframes(device.screenScrimKeyframes, localFrame / Math.max(1, fps), 0);
  return Math.max(0, Math.min(1, raw));
}

function deviceHasScreenFx(device: ResolvedDeviceLayer): boolean {
  return (
    device.screenDimKeyframes.length > 0 ||
    device.screenBlurKeyframes.length > 0 ||
    device.screenRedactRects.length > 0
  );
}

function buildPass2ParamsJsonWithScreenFx(params: {
  anisoMaxTaps: number;
  glassReflectionIntensity: number;
  background: Record<string, unknown>;
  rgbaOutput: boolean;
  device: ResolvedDeviceLayer;
  localFrame: number;
  fps: number;
}): string {
  const screenDim = computeEffectiveScreenDim(params.device, params.localFrame, params.fps);
  const screenBlurPx = computeEffectiveScreenBlurPx(params.device, params.localFrame, params.fps);
  const screenScrimOpacity = computeEffectiveScreenScrim(params.device, params.localFrame, params.fps);
  const payload: Record<string, unknown> = {
    anisoMaxTaps: params.anisoMaxTaps,
    glassReflectionIntensity: params.glassReflectionIntensity,
    background: params.background,
    rgbaOutput: params.rgbaOutput,
  };
  if (screenDim > 0) payload.screenDim = screenDim;
  if (screenBlurPx > 0) payload.screenBlurPx = screenBlurPx;
  if (params.device.screenRedactRects.length > 0) {
    payload.screenRedactRects = params.device.screenRedactRects;
  }
  if (screenScrimOpacity > 0) {
    payload.screenScrimOpacity = screenScrimOpacity;
    payload.screenScrimRgb = params.device.screenScrimRgb;
  }
  return JSON.stringify(payload);
}

type ScreenAwareOverlayRenderFn = (
  timeSec: number,
  screenContexts?: readonly OverlayScreenContext[],
) => Uint8Array | null;

function renderOverlayRgbaWithContext(
  session: OverlaySession,
  timeSec: number,
  screenContexts?: readonly OverlayScreenContext[],
): Uint8Array | null {
  const renderOverlay: ScreenAwareOverlayRenderFn = session.renderFrameRgba.bind(session);
  return screenContexts && screenContexts.length > 0
    ? renderOverlay(timeSec, screenContexts)
    : renderOverlay(timeSec);
}

function hasScreenAwareOverlays(timeline: NormalizedTimeline): boolean {
  return timeline.overlays.some(
    (overlay) =>
      overlay.kind === "ui_popout" ||
      overlay.kind === "lens_magnifier" ||
      overlay.kind === "route_trace" ||
      (overlay.kind === "callout_pointer" && overlay.calloutPointer?.targetUv !== undefined) ||
      overlay.screenUv !== undefined,
  );
}

/**
 * Patches normalized UV regions directly onto a decoded Pass-2 RGB24 screen buffer
 * before WASM compositing (supporting `"solid"` fills and `"edge_sample"` ring
 * reconstruction with optional outer feathering). Zero Step-1 or Rust impact.
 */
export function applyScreenPatchRectsRgb24(
  rgb: Uint8Array,
  width: number,
  height: number,
  rects: readonly ScreenPatchRectConfig[],
): Buffer {
  const asBuf = Buffer.isBuffer(rgb) ? rgb : Buffer.from(rgb.buffer, rgb.byteOffset, rgb.byteLength);
  if (!rects || rects.length === 0 || width <= 0 || height <= 0) return asBuf;
  const expected = width * height * 3;
  if (rgb.byteLength < expected) return asBuf;
  const out = Buffer.from(rgb);
  const ringDepth = 3;

  for (const rect of rects) {
    const x0 = Math.max(0, Math.min(width - 1, Math.floor(rect.u * width)));
    const y0 = Math.max(0, Math.min(height - 1, Math.floor(rect.v * height)));
    const x1 = Math.max(x0 + 1, Math.min(width, Math.ceil((rect.u + rect.w) * width)));
    const y1 = Math.max(y0 + 1, Math.min(height, Math.ceil((rect.v + rect.h) * height)));
    const featherPx = Math.max(0, Math.round(rect.featherPx ?? 2));
    const fx0 = Math.max(0, x0 - featherPx);
    const fy0 = Math.max(0, y0 - featherPx);
    const fx1 = Math.min(width, x1 + featherPx);
    const fy1 = Math.min(height, y1 + featherPx);

    if (rect.mode === "solid") {
      const solidRgb = rect.rgb;
      if (!solidRgb) continue;
      for (let y = fy0; y < fy1; y++) {
        const dyOut = y < y0 ? y0 - y : y >= y1 ? y - (y1 - 1) : 0;
        const rowBase = y * width;
        for (let x = fx0; x < fx1; x++) {
          const dxOut = x < x0 ? x0 - x : x >= x1 ? x - (x1 - 1) : 0;
          const distOut = dxOut === 0 && dyOut === 0 ? 0 : Math.hypot(dxOut, dyOut);
          if (featherPx > 0 && distOut > featherPx) continue;
          const alpha = distOut <= 0 ? 1 : Math.max(0, 1 - distOut / (featherPx + 1));
          const off = (rowBase + x) * 3;
          if (alpha >= 0.999) {
            out[off] = solidRgb[0];
            out[off + 1] = solidRgb[1];
            out[off + 2] = solidRgb[2];
          } else {
            const inv = 1 - alpha;
            out[off] = Math.round(out[off]! * inv + solidRgb[0] * alpha);
            out[off + 1] = Math.round(out[off + 1]! * inv + solidRgb[1] * alpha);
            out[off + 2] = Math.round(out[off + 2]! * inv + solidRgb[2] * alpha);
          }
        }
      }
      continue;
    }

    const src = Buffer.from(out);
    const hasLeft = fx0 > 0;
    const hasRight = fx1 < width;
    const hasTop = fy0 > 0;
    const hasBottom = fy1 < height;
    const patchH = fy1 - fy0;
    const patchW = fx1 - fx0;

    const leftRing = hasLeft ? new Float32Array(patchH * 3) : null;
    const rightRing = hasRight ? new Float32Array(patchH * 3) : null;
    const topRing = hasTop ? new Float32Array(patchW * 3) : null;
    const bottomRing = hasBottom ? new Float32Array(patchW * 3) : null;

    if (leftRing) {
      const lx0 = Math.max(0, fx0 - ringDepth);
      const count = fx0 - lx0;
      for (let ry = 0; ry < patchH; ry++) {
        const y = fy0 + ry;
        let rs = 0; let gs = 0; let bs = 0;
        for (let sx = lx0; sx < fx0; sx++) {
          const off = (y * width + sx) * 3;
          rs += src[off]!; gs += src[off + 1]!; bs += src[off + 2]!;
        }
        leftRing[ry * 3] = rs / count;
        leftRing[ry * 3 + 1] = gs / count;
        leftRing[ry * 3 + 2] = bs / count;
      }
    }
    if (rightRing) {
      const rx1 = Math.min(width, fx1 + ringDepth);
      const count = rx1 - fx1;
      for (let ry = 0; ry < patchH; ry++) {
        const y = fy0 + ry;
        let rs = 0; let gs = 0; let bs = 0;
        for (let sx = fx1; sx < rx1; sx++) {
          const off = (y * width + sx) * 3;
          rs += src[off]!; gs += src[off + 1]!; bs += src[off + 2]!;
        }
        rightRing[ry * 3] = rs / count;
        rightRing[ry * 3 + 1] = gs / count;
        rightRing[ry * 3 + 2] = bs / count;
      }
    }
    if (topRing) {
      const ty0 = Math.max(0, fy0 - ringDepth);
      const count = fy0 - ty0;
      for (let rx = 0; rx < patchW; rx++) {
        const x = fx0 + rx;
        let rs = 0; let gs = 0; let bs = 0;
        for (let sy = ty0; sy < fy0; sy++) {
          const off = (sy * width + x) * 3;
          rs += src[off]!; gs += src[off + 1]!; bs += src[off + 2]!;
        }
        topRing[rx * 3] = rs / count;
        topRing[rx * 3 + 1] = gs / count;
        topRing[rx * 3 + 2] = bs / count;
      }
    }
    if (bottomRing) {
      const by1 = Math.min(height, fy1 + ringDepth);
      const count = by1 - fy1;
      for (let rx = 0; rx < patchW; rx++) {
        const x = fx0 + rx;
        let rs = 0; let gs = 0; let bs = 0;
        for (let sy = fy1; sy < by1; sy++) {
          const off = (sy * width + x) * 3;
          rs += src[off]!; gs += src[off + 1]!; bs += src[off + 2]!;
        }
        bottomRing[rx * 3] = rs / count;
        bottomRing[rx * 3 + 1] = gs / count;
        bottomRing[rx * 3 + 2] = bs / count;
      }
    }

    const fallbackRgb: readonly [number, number, number] = rect.rgb ?? [0, 0, 0];
    for (let y = fy0; y < fy1; y++) {
      const ry = y - fy0;
      const dyOut = y < y0 ? y0 - y : y >= y1 ? y - (y1 - 1) : 0;
      const rowBase = y * width;
      for (let x = fx0; x < fx1; x++) {
        const dxOut = x < x0 ? x0 - x : x >= x1 ? x - (x1 - 1) : 0;
        const distOut = dxOut === 0 && dyOut === 0 ? 0 : Math.hypot(dxOut, dyOut);
        if (featherPx > 0 && distOut > featherPx) continue;
        const rx = x - fx0;
        let wSum = 0;
        let rSum = 0;
        let gSum = 0;
        let bSum = 0;
        if (leftRing) {
          const w = 1 / Math.max(1, rx + 1);
          wSum += w;
          rSum += leftRing[ry * 3]! * w;
          gSum += leftRing[ry * 3 + 1]! * w;
          bSum += leftRing[ry * 3 + 2]! * w;
        }
        if (rightRing) {
          const w = 1 / Math.max(1, patchW - rx);
          wSum += w;
          rSum += rightRing[ry * 3]! * w;
          gSum += rightRing[ry * 3 + 1]! * w;
          bSum += rightRing[ry * 3 + 2]! * w;
        }
        if (topRing) {
          const w = 1 / Math.max(1, ry + 1);
          wSum += w;
          rSum += topRing[rx * 3]! * w;
          gSum += topRing[rx * 3 + 1]! * w;
          bSum += topRing[rx * 3 + 2]! * w;
        }
        if (bottomRing) {
          const w = 1 / Math.max(1, patchH - ry);
          wSum += w;
          rSum += bottomRing[rx * 3]! * w;
          gSum += bottomRing[rx * 3 + 1]! * w;
          bSum += bottomRing[rx * 3 + 2]! * w;
        }
        const pr = wSum > 0 ? rSum / wSum : fallbackRgb[0];
        const pg = wSum > 0 ? gSum / wSum : fallbackRgb[1];
        const pb = wSum > 0 ? bSum / wSum : fallbackRgb[2];
        const alpha = distOut <= 0 ? 1 : Math.max(0, 1 - distOut / (featherPx + 1));
        const off = (rowBase + x) * 3;
        if (alpha >= 0.999) {
          out[off] = Math.max(0, Math.min(255, Math.round(pr)));
          out[off + 1] = Math.max(0, Math.min(255, Math.round(pg)));
          out[off + 2] = Math.max(0, Math.min(255, Math.round(pb)));
        } else {
          const inv = 1 - alpha;
          out[off] = Math.max(0, Math.min(255, Math.round(out[off]! * inv + pr * alpha)));
          out[off + 1] = Math.max(0, Math.min(255, Math.round(out[off + 1]! * inv + pg * alpha)));
          out[off + 2] = Math.max(0, Math.min(255, Math.round(out[off + 2]! * inv + pb * alpha)));
        }
      }
    }
  }
  return out;
}

interface ParsedPass1ScreenMeta {
  bboxX?: number;
  bboxY?: number;
  bboxW?: number;
  bboxH?: number;
  screens?: Array<{
    visible?: boolean;
    screen_bbox?: { x?: number; y?: number; w?: number; h?: number };
    homography_px_to_uv?: number[];
    screen_to_px_clip?: number[];
    normal_px_clip?: number[];
  }>;
}

function isFiniteNumberArray(arr: unknown, expectedLen: number): arr is number[] {
  return Array.isArray(arr) && arr.length === expectedLen && arr.every((v) => typeof v === "number" && Number.isFinite(v));
}

function extractOverlayScreenContextFromMeta(
  deviceLayerId: string,
  metaJson: string,
  screenRgb: Uint8Array | undefined,
  screenWidth: number,
  screenHeight: number,
): OverlayScreenContext {
  let visible = false;
  let homographyPxToUv: number[] = [];
  let screenToPxClip: number[] | undefined;
  let normalPxClip: number[] | undefined;
  try {
    const parsed = JSON.parse(metaJson) as ParsedPass1ScreenMeta;
    const scr = parsed.screens?.[0];
    if (scr && Array.isArray(scr.homography_px_to_uv) && scr.homography_px_to_uv.length === 9) {
      visible = Boolean(scr.visible);
      homographyPxToUv = scr.homography_px_to_uv;
    }
    if (scr && isFiniteNumberArray(scr.screen_to_px_clip, 9)) {
      screenToPxClip = scr.screen_to_px_clip;
    }
    if (scr && isFiniteNumberArray(scr.normal_px_clip, 3)) {
      normalPxClip = scr.normal_px_clip;
    }
  } catch {
    // Malformed Pass 1 metadata marks screen context invisible with empty homography.
  }
  return {
    deviceId: deviceLayerId,
    homographyPxToUv,
    visible,
    ...(screenToPxClip ? { screenToPxClip } : {}),
    ...(normalPxClip ? { normalPxClip } : {}),
    ...(screenRgb && screenWidth > 0 && screenHeight > 0 ? { screenRgb } : {}),
    screenWidth: screenRgb && screenWidth > 0 && screenHeight > 0 ? screenWidth : 0,
    screenHeight: screenRgb && screenWidth > 0 && screenHeight > 0 ? screenHeight : 0,
  };
}

interface BboxRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

function unionBbox(a: BboxRect | undefined, b: BboxRect | undefined): BboxRect | undefined {
  if (!b || b.width <= 0 || b.height <= 0) return a;
  if (!a || a.width <= 0 || a.height <= 0) return { x: b.x, y: b.y, width: b.width, height: b.height };
  const x0 = Math.min(a.x, b.x);
  const y0 = Math.min(a.y, b.y);
  const x1 = Math.max(a.x + a.width, b.x + b.width);
  const y1 = Math.max(a.y + a.height, b.y + b.height);
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
}

function buildShotDeviceBoundsFromCheckpoints(
  timeline: NormalizedTimeline,
  checkpoints: readonly ProjectedCheckpoint[],
): {
  windows: ShotDeviceBoundsWindow[];
  byShotIndex: Map<number, { deviceBbox: BboxRect; screenBbox?: BboxRect }>;
} {
  const byShotIndex = new Map<number, { deviceBbox: BboxRect; screenBbox?: BboxRect }>();
  for (const cp of checkpoints) {
    const devBbox = cp.deviceBbox.width > 0 && cp.deviceBbox.height > 0 ? cp.deviceBbox : undefined;
    const scrBbox = cp.screenVisible && cp.screenBbox.width > 0 && cp.screenBbox.height > 0 ? cp.screenBbox : undefined;
    if (!devBbox) continue;
    const prev = byShotIndex.get(cp.shotIndex);
    const nextDev = unionBbox(prev?.deviceBbox, devBbox)!;
    const nextScr = unionBbox(prev?.screenBbox, scrBbox);
    byShotIndex.set(cp.shotIndex, {
      deviceBbox: nextDev,
      ...(nextScr ? { screenBbox: nextScr } : {}),
    });
  }
  const safeFps = Math.max(1, timeline.fps);
  const windows: ShotDeviceBoundsWindow[] = [];
  for (const [shotIndex, entry] of byShotIndex.entries()) {
    const shot = timeline.shots[shotIndex];
    if (!shot) continue;
    const nextShot = timeline.shots[shotIndex + 1];
    windows.push({
      startSec: shot.outputStartFrame / safeFps,
      endSec: nextShot ? nextShot.outputStartFrame / safeFps : timeline.outputDurationSec,
      deviceBbox: entry.deviceBbox,
      ...(entry.screenBbox ? { screenBbox: entry.screenBbox } : {}),
    });
  }
  return { windows, byShotIndex };
}

async function readShotDeviceBoundsFromPass1Cache(params: {
  timeline: NormalizedTimeline;
  shotDeviceStep1Keys: string[][];
  cache: Pass1Cache;
}): Promise<{
  windows: ShotDeviceBoundsWindow[];
  byShotIndex: Map<number, { deviceBbox: BboxRect; screenBbox?: BboxRect }>;
}> {
  const byShotIndex = new Map<number, { deviceBbox: BboxRect; screenBbox?: BboxRect }>();
  for (let sIdx = 0; sIdx < params.timeline.shots.length; sIdx++) {
    const shot = params.timeline.shots[sIdx]!;
    if (shot.kind !== "device" || shot.devices.length === 0) continue;
    const keys = params.shotDeviceStep1Keys[sIdx] ?? [];
    const sampleFrames = [...new Set([Math.floor(shot.frameCount * 0.25), Math.floor(shot.frameCount * 0.65)])];
    let devUnion: BboxRect | undefined;
    let scrUnion: BboxRect | undefined;
    for (let dIdx = 0; dIdx < shot.devices.length; dIdx++) {
      const key = keys[dIdx];
      if (!key) continue;
      for (const lf of sampleFrames) {
        const clamped = Math.max(0, Math.min(shot.frameCount - 1, lf));
        const loaded = await params.cache.get(key, clamped);
        if (!loaded) continue;
        try {
          const parsed = JSON.parse(loaded.frame.metaJson) as ParsedPass1ScreenMeta;
          if (typeof parsed.bboxW === "number" && typeof parsed.bboxH === "number" && parsed.bboxW > 0 && parsed.bboxH > 0) {
            devUnion = unionBbox(devUnion, {
              x: Math.round(parsed.bboxX ?? 0),
              y: Math.round(parsed.bboxY ?? 0),
              width: Math.round(parsed.bboxW),
              height: Math.round(parsed.bboxH),
            });
          }
          const scr = parsed.screens?.[0];
          if (scr?.visible && scr.screen_bbox && typeof scr.screen_bbox.w === "number" && typeof scr.screen_bbox.h === "number") {
            scrUnion = unionBbox(scrUnion, {
              x: Math.round(scr.screen_bbox.x ?? 0),
              y: Math.round(scr.screen_bbox.y ?? 0),
              width: Math.round(scr.screen_bbox.w),
              height: Math.round(scr.screen_bbox.h),
            });
          }
        } catch {
          // Skip malformed checkpoint metadata.
        }
      }
    }
    if (devUnion) {
      byShotIndex.set(shot.shotIndex, {
        deviceBbox: devUnion,
        ...(scrUnion ? { screenBbox: scrUnion } : {}),
      });
    }
  }
  const safeFps = Math.max(1, params.timeline.fps);
  const windows: ShotDeviceBoundsWindow[] = [];
  for (const [shotIndex, entry] of byShotIndex.entries()) {
    const shot = params.timeline.shots[shotIndex];
    if (!shot) continue;
    const nextShot = params.timeline.shots[shotIndex + 1];
    windows.push({
      startSec: shot.outputStartFrame / safeFps,
      endSec: nextShot ? nextShot.outputStartFrame / safeFps : params.timeline.outputDurationSec,
      deviceBbox: entry.deviceBbox,
      ...(entry.screenBbox ? { screenBbox: entry.screenBbox } : {}),
    });
  }
  return { windows, byShotIndex };
}

function rgb24ToOpaqueRgba(rgb24: Uint8Array | undefined, width: number, height: number): Uint8Array {
  const rgba = new Uint8Array(width * height * 4);
  if (!rgb24) {
    for (let j = 3; j < rgba.byteLength; j += 4) rgba[j] = 255;
    return rgba;
  }
  for (let i = 0, j = 0; i < rgb24.byteLength; i += 3, j += 4) {
    rgba[j] = rgb24[i]!;
    rgba[j + 1] = rgb24[i + 1]!;
    rgba[j + 2] = rgb24[i + 2]!;
    rgba[j + 3] = 255;
  }
  return rgba;
}

function shotNeedsLayeredComposite(shot: ResolvedShot): boolean {
  if (shot.devices.length > 1 || shot.backgroundOrbs.length > 0) return true;
  return shot.devices.some((dev) => dev.blurKeyframes.length > 0 || dev.opacityKeyframes.length > 0);
}

function shotOrbsHaveDrift(shot: ResolvedShot): boolean {
  return shot.backgroundOrbs.some((o) => Math.abs(o.driftX) > 1e-5 || Math.abs(o.driftY) > 1e-5);
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function lerp3(
  a: [number, number, number],
  b: [number, number, number],
  t: number,
): [number, number, number] {
  return [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];
}

export interface FramePosePayload {
  devicePosition: [number, number, number];
  deviceRotationDeg: [number, number, number];
  deviceScale: number;
  cameraPosition: [number, number, number];
  cameraTarget: [number, number, number];
  cameraFovDeg: number;
  shadowOffsetY?: number;
  shadowScale?: number;
}

function catmullRom(p0: number, p1: number, p2: number, p3: number, t: number): number {
  const t2 = t * t;
  const t3 = t2 * t;
  return (
    0.5 *
    (2 * p1 +
      (-p0 + p2) * t +
      (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 +
      (-p0 + 3 * p1 - 3 * p2 + p3) * t3)
  );
}

function catmullRom3(
  p0: [number, number, number],
  p1: [number, number, number],
  p2: [number, number, number],
  p3: [number, number, number],
  t: number,
): [number, number, number] {
  return [
    catmullRom(p0[0], p1[0], p2[0], p3[0], t),
    catmullRom(p0[1], p1[1], p2[1], p3[1], t),
    catmullRom(p0[2], p1[2], p2[2], p3[2], t),
  ];
}

function findKeyframeSegment(
  sorted: MotionKeyframe[],
  timeSec: number,
): { idx: number; k0: MotionKeyframe; k1: MotionKeyframe; rawT: number; segT: number } {
  const first = sorted[0]!;
  const last = sorted[sorted.length - 1]!;
  if (timeSec <= first.timeSec) return { idx: 0, k0: first, k1: first, rawT: 0, segT: 0 };
  if (timeSec >= last.timeSec) return { idx: Math.max(0, sorted.length - 2), k0: last, k1: last, rawT: 1, segT: 1 };
  for (let i = 0; i < sorted.length - 1; i++) {
    const a = sorted[i]!;
    const b = sorted[i + 1]!;
    if (timeSec >= a.timeSec && timeSec <= b.timeSec) {
      const span = Math.max(1e-6, b.timeSec - a.timeSec);
      const rawT = (timeSec - a.timeSec) / span;
      return { idx: i, k0: a, k1: b, rawT, segT: applyEasing(rawT, b.easing) };
    }
  }
  return { idx: Math.max(0, sorted.length - 2), k0: last, k1: last, rawT: 1, segT: 1 };
}

function evaluateKeyframesPose(
  keyframes: MotionKeyframe[],
  timeSec: number,
  floatAmplitude: number,
  shadowOffsetY?: number,
): FramePosePayload {
  const sorted = [...keyframes].sort((a, b) => a.timeSec - b.timeSec);
  const { idx, k0, k1, rawT, segT } = findKeyframeSegment(sorted, timeSec);
  const useSpline = sorted.length >= 3 && k1.easing === "smooth_spline";
  const kPrev = sorted[Math.max(0, idx - 1)]!;
  const kNext = sorted[Math.min(sorted.length - 1, idx + 2)]!;
  const devPos = useSpline
    ? catmullRom3(kPrev.devicePosition, k0.devicePosition, k1.devicePosition, kNext.devicePosition, rawT)
    : lerp3(k0.devicePosition, k1.devicePosition, segT);
  const floatOffset = floatAmplitude !== 0 ? Math.sin(timeSec * Math.PI * 0.85) * floatAmplitude : 0;
  const posY = devPos[1] + floatOffset;

  return {
    devicePosition: [devPos[0], posY, devPos[2]],
    deviceRotationDeg: useSpline
      ? catmullRom3(kPrev.deviceRotationDeg, k0.deviceRotationDeg, k1.deviceRotationDeg, kNext.deviceRotationDeg, rawT)
      : lerp3(k0.deviceRotationDeg, k1.deviceRotationDeg, segT),
    deviceScale: useSpline
      ? catmullRom(kPrev.deviceScale, k0.deviceScale, k1.deviceScale, kNext.deviceScale, rawT)
      : lerp(k0.deviceScale, k1.deviceScale, segT),
    cameraPosition: useSpline
      ? catmullRom3(kPrev.cameraPosition, k0.cameraPosition, k1.cameraPosition, kNext.cameraPosition, rawT)
      : lerp3(k0.cameraPosition, k1.cameraPosition, segT),
    cameraTarget: useSpline
      ? catmullRom3(kPrev.cameraTarget, k0.cameraTarget, k1.cameraTarget, kNext.cameraTarget, rawT)
      : lerp3(k0.cameraTarget, k1.cameraTarget, segT),
    cameraFovDeg: useSpline
      ? catmullRom(kPrev.cameraFovDeg, k0.cameraFovDeg, k1.cameraFovDeg, kNext.cameraFovDeg, rawT)
      : lerp(k0.cameraFovDeg, k1.cameraFovDeg, segT),
    shadowScale: Math.max(0.45, 1.0 - posY * 5.0),
    ...(shadowOffsetY !== undefined ? { shadowOffsetY } : {}),
  };
}

interface PoseAccumulator {
  pos: [number, number, number];
  rot: [number, number, number];
  scale: number;
  camPos: [number, number, number];
  camTarget: [number, number, number];
  fovDeg: number;
}

function isViewportFramingPreset(framing: string): boolean {
  return framing === "hero_large" || framing === "top_bleed_macro" || framing === "bottom_bleed_hero";
}

function applyLegacyArchetypePose(
  pose: PoseAccumulator,
  motion: ResolvedShot["motion"],
  tLinear: number,
  te: number,
  useViewport = false,
): void {
  switch (motion.archetype) {
    case "hero_reveal":
      pose.pos[1] += Math.sin(tLinear * Math.PI * 2.0) * motion.floatAmplitude;
      pose.rot[0] = motion.pitchDeg * (1.0 - 0.35 * te);
      return;
    case "gentle_float":
      pose.rot[1] = motion.yawStartDeg + Math.sin(tLinear * Math.PI * 2.0) * (motion.yawEndDeg - motion.yawStartDeg) * 0.5;
      pose.pos[1] += Math.sin(tLinear * Math.PI * 2.0) * motion.floatAmplitude;
      return;
    case "turntable_360":
      pose.rot[1] = motion.yawStartDeg + 360.0 * tLinear;
      return;
    case "closeup_hold": {
      const zoom = tLinear < 0.45 ? applyEasing(tLinear / 0.45, motion.easing) : 1.0;
      pose.camPos[2] = useViewport ? pose.camPos[2] * (1.0 - 0.08 * zoom) : motion.cameraDistance * (1.0 - 0.25 * zoom);
      pose.pos[1] += Math.sin(tLinear * Math.PI * 2.0) * motion.floatAmplitude * 0.5;
      return;
    }
    default:
      return;
  }
}

function resolveCommercialEase(
  requested: SceneConfig["motion"]["easing"],
  presetDefault: SceneConfig["motion"]["easing"],
): SceneConfig["motion"]["easing"] {
  return requested === "ease_out_back" ? "ease_out_back" : presetDefault;
}

function applyFocusZoomMotion(
  pose: PoseAccumulator,
  device: ResolvedDeviceLayer,
  tLinear: number,
  deviceOffset: [number, number, number],
  targetOffset: [number, number, number],
  screenSizeMeters?: { widthMeters: number; heightMeters: number },
): void {
  const m = device.motion;
  const baseCamZ = pose.camPos[2];
  const baseCamY = pose.camPos[1];
  const baseTargetY = pose.camTarget[1];
  const zoom = tLinear < 0.4 ? applyEasing(tLinear / 0.4, resolveCommercialEase(m.easing, "ease_out_cubic")) : 1.0;
  const focus = resolveFocusZoomTarget(device.focusRect, baseCamZ, screenSizeMeters);
  pose.camPos = [lerp(0, focus.targetOffset[0] * 0.55, zoom), lerp(baseCamY, focus.targetOffset[1] * 0.65 + baseCamY * 0.33, zoom), lerp(baseCamZ, focus.zoomDistance, zoom)];
  pose.camTarget = [lerp(targetOffset[0], deviceOffset[0] + focus.targetOffset[0], zoom), lerp(baseTargetY, deviceOffset[1] + focus.targetOffset[1], zoom), targetOffset[2]];
  pose.rot = [lerp(m.pitchDeg, 2.0, zoom), lerp(m.yawStartDeg * 0.4, 0, zoom), m.rollDeg];
  pose.pos[1] += Math.sin(tLinear * Math.PI * 2.0) * m.floatAmplitude * 0.35;
}

function applyRiseOrTiltMotion(
  pose: PoseAccumulator,
  device: ResolvedDeviceLayer,
  tLinear: number,
  te: number,
  floatWave: number,
): boolean {
  const m = device.motion;
  if (device.motionPreset === "rise_in") {
    const enter = applyEasing(Math.min(1, tLinear / 0.5), resolveCommercialEase(m.easing, "ease_out_quint"));
    pose.pos[1] += lerp(-0.042, 0, enter) + floatWave;
    pose.rot = [lerp(m.pitchDeg + 10, m.pitchDeg, enter), lerp(m.yawStartDeg, m.yawEndDeg * 0.4, te), m.rollDeg];
    pose.scale = lerp(0.94, 1.0, enter);
    return true;
  }
  if (device.motionPreset === "tilt_settle") {
    const settle = applyEasing(Math.min(1, tLinear / 0.55), resolveCommercialEase(m.easing, "ease_out_quint"));
    pose.rot = [lerp(18, 2, settle), lerp(-34, 0, settle), lerp(-8, 0, settle)];
    pose.pos[1] += floatWave * 0.5;
    return true;
  }
  return false;
}

function applyCinema3DMotion(
  pose: PoseAccumulator,
  device: ResolvedDeviceLayer,
  tLinear: number,
  deviceHeightMeters: number,
): boolean {
  const m = device.motion;
  const hScale = Number.isFinite(deviceHeightMeters) && deviceHeightMeters > 0 ? deviceHeightMeters / 0.1599 : 1;
  if (device.motionPreset === "hero_three_quarter") {
    const s = applyEasing(tLinear, m.easing === "linear" ? "linear" : "ease_in_out_sine");
    const yaw0 = m.yawStartDeg !== -22 ? m.yawStartDeg : 24;
    const yaw1 = m.yawEndDeg !== 18 ? m.yawEndDeg : 14;
    const rollSign = m.rollDeg < 0 ? -1 : 1;
    pose.rot = [-2, lerp(yaw0, yaw1, s), lerp(5 * rollSign, 2.5 * rollSign, s)];
    if (!device.viewport) {
      pose.camPos = [0, 0, lerp(0.34, 0.328, s) * hScale];
      pose.camTarget = [0, 0, 0];
      pose.fovDeg = 36;
    }
    return true;
  }
  if (device.motionPreset === "low_angle_pitch_reveal") {
    const s = applyEasing(tLinear, m.easing === "linear" ? "linear" : "ease_out_cubic");
    pose.pos = [0, 0, 0];
    pose.rot = [lerp(-58, -10, s), lerp(m.rollDeg < 0 ? -4 : 0, 0, s), 0];
    pose.camPos = [0, lerp(0.056, 0.002, s) * hScale, lerp(0.132, 0.285, s) * hScale];
    pose.camTarget = [0, lerp(0.048, 0.0, s) * hScale, 0];
    pose.fovDeg = lerp(44, 38, s);
    return true;
  }
  if (device.motionPreset === "diagonal_macro_glide") {
    const s = applyEasing(tLinear, m.easing === "linear" ? "linear" : "ease_in_out_sine");
    const dir = m.rollDeg < 0 ? -1 : 1;
    pose.pos = [0, 0, 0];
    pose.rot = [lerp(-48, -30, s), lerp(28 * dir, 17 * dir, s), lerp(36 * dir, 32 * dir, s)];
    pose.camPos = [lerp(-0.012 * dir, 0.014 * dir, s) * hScale, lerp(0.018, -0.012, s) * hScale, lerp(0.168, 0.156, s) * hScale];
    pose.camTarget = [lerp(-0.006 * dir, 0.012 * dir, s) * hScale, lerp(0.008, -0.016, s) * hScale, 0];
    pose.fovDeg = 42;
    return true;
  }
  return false;
}

function applyCommercialShotMotion(
  pose: PoseAccumulator,
  device: ResolvedDeviceLayer,
  tLinear: number,
  te: number,
  deviceOffset: [number, number, number],
  targetOffset: [number, number, number],
  aspectRatio: number,
  deviceHeightMeters: number,
  screenSizeMeters?: { widthMeters: number; heightMeters: number },
  useViewport = false,
): void {
  if (applyCinema3DMotion(pose, device, tLinear, deviceHeightMeters)) return;
  const m = device.motion;
  const floatWave = Math.sin(tLinear * Math.PI * 2.0) * m.floatAmplitude;
  if (applyRiseOrTiltMotion(pose, device, tLinear, te, floatWave)) return;
  if (device.motionPreset === "orbit_showcase") {
    pose.rot = [m.pitchDeg + Math.sin(tLinear * Math.PI) * 5.0, lerp(m.yawStartDeg - 14, m.yawEndDeg + 16, te), m.rollDeg];
    pose.pos[1] += floatWave;
    pose.camPos[2] *= 1.0 - 0.06 * Math.sin(tLinear * Math.PI);
    return;
  }
  if (device.motionPreset === "focus_zoom") return applyFocusZoomMotion(pose, device, tLinear, deviceOffset, targetOffset, screenSizeMeters);
  if (device.motionPreset === "side_dock") {
    const dock = applyEasing(Math.min(1, tLinear / 0.5), resolveCommercialEase(m.easing, "ease_out_cubic"));
    const dockOffset = !device.viewport && device.framing === "center" ? resolveFramingOffset("left_third", aspectRatio, deviceHeightMeters).deviceOffset : deviceOffset;
    pose.pos = [lerp(0, dockOffset[0], dock), lerp(0, dockOffset[1], dock) + floatWave * 0.5, dockOffset[2]];
    pose.rot = [lerp(4, 3, dock), lerp(0, dockOffset[0] < 0 ? 14 : -14, dock), m.rollDeg];
    return;
  }
  if (device.motionPreset === "hero_outro") {
    const pull = applyEasing(tLinear, resolveCommercialEase(m.easing, "ease_out_cubic"));
    pose.camPos[2] = lerp(pose.camPos[2] * 0.92, pose.camPos[2] * 1.16, pull);
    pose.rot = [lerp(m.pitchDeg, 3, pull), lerp(m.yawStartDeg * 0.5, 0, pull), m.rollDeg];
    pose.pos[1] += lerp(0, -0.012, pull) + floatWave * 0.4;
    return;
  }
  applyLegacyArchetypePose(pose, m, tLinear, te, useViewport);
}

export function computeFramePose(scene: SceneConfig, frameIndex: number, totalFrames: number): FramePosePayload {
  const timeline = normalizeScene(scene);
  const shot = { ...timeline.shots[0]!, frameCount: totalFrames };
  return computeShotFramePose(shot, frameIndex, scene.fps, scene.resolution.width / scene.resolution.height);
}

function resolveDevicePlacement(
  device: ResolvedDeviceLayer,
  aspectRatio: number,
  deviceHeightMeters: number,
): { deviceOffset: [number, number, number]; targetOffset: [number, number, number]; camZ: number; useViewport: boolean } {
  const resolvedVp = device.viewport ?? (isViewportFramingPreset(device.framing) ? resolveFramingViewport(device.framing, aspectRatio) : undefined);
  if (resolvedVp) {
    const vp = resolveViewportTransform({ viewport: resolvedVp, deviceHeightMeters, cameraFovDeg: device.motion.cameraFovDeg, aspectRatio });
    return { deviceOffset: vp.deviceOffset, targetOffset: vp.targetOffset, camZ: vp.cameraDistance, useViewport: true };
  }
  const legacy = resolveFramingOffset(device.framing, aspectRatio, deviceHeightMeters);
  return { deviceOffset: legacy.deviceOffset, targetOffset: legacy.targetOffset, camZ: device.motion.cameraDistance, useViewport: false };
}

function applyPlacementToKeyframePose(
  base: FramePosePayload,
  device: ResolvedDeviceLayer,
  deviceOffset: [number, number, number],
  targetOffset: [number, number, number],
  deviceHeightMeters: number,
  aspectRatio: number,
): FramePosePayload {
  const resolvedVp = device.viewport ?? (isViewportFramingPreset(device.framing) ? resolveFramingViewport(device.framing, aspectRatio) : undefined);
  if (resolvedVp) {
    const vp = resolveViewportTransform({ viewport: resolvedVp, deviceHeightMeters, cameraFovDeg: base.cameraFovDeg, aspectRatio });
    return {
      ...base,
      devicePosition: [base.devicePosition[0] + vp.deviceOffset[0], base.devicePosition[1] + vp.deviceOffset[1], base.devicePosition[2] + vp.deviceOffset[2]],
      cameraPosition: [0, 0, vp.cameraDistance],
      cameraTarget: [...vp.targetOffset],
    };
  }
  return {
    ...base,
    devicePosition: [base.devicePosition[0] + deviceOffset[0], base.devicePosition[1] + deviceOffset[1], base.devicePosition[2] + deviceOffset[2]],
    cameraTarget: [base.cameraTarget[0] + targetOffset[0], base.cameraTarget[1] + targetOffset[1], base.cameraTarget[2] + targetOffset[2]],
  };
}

/**
 * Computes exact 3D pose for a single device layer at `localFrameIndex`, supporting
 * both normalized `viewport` placement and legacy `framing` presets.
 */
export function computeDeviceFramePose(
  device: ResolvedDeviceLayer,
  shotFrameCount: number,
  localFrameIndex: number,
  fps: number,
  aspectRatio: number,
  deviceHeightMeters = 0.1599,
  screenSizeMeters?: { widthMeters: number; heightMeters: number },
  deviceIndex?: number,
  deviceCount?: number,
): FramePosePayload {
  const { deviceOffset, targetOffset, camZ, useViewport } = resolveDevicePlacement(device, aspectRatio, deviceHeightMeters);
  if (device.motion.keyframes && device.motion.keyframes.length >= 2) {
    const base = evaluateKeyframesPose(device.motion.keyframes, localFrameIndex / fps, device.motion.floatAmplitude, device.shadow.offsetY);
    return applyPlacementToKeyframePose(base, device, deviceOffset, targetOffset, deviceHeightMeters, aspectRatio);
  }
  const tLinear = shotFrameCount <= 1 ? 0 : localFrameIndex / (shotFrameCount - 1);
  if (isExtraMotionPreset(device.motionPreset)) {
    const m = device.motion;
    const extra = evaluateExtraCameraMotion(device.motionPreset, {
      t: tLinear,
      deviceOffset,
      targetOffset,
      baseCameraDistance: camZ,
      baseFovDeg: m.cameraFovDeg,
      ...(m.pitchDeg !== 6 ? { pitchDeg: m.pitchDeg } : {}),
      ...(m.yawStartDeg !== -22 ? { yawStartDeg: m.yawStartDeg } : {}),
      ...(m.yawEndDeg !== 18 ? { yawEndDeg: m.yawEndDeg } : {}),
      ...(m.rollDeg !== 0 ? { rollDeg: m.rollDeg } : {}),
      floatAmplitude: m.floatAmplitude,
      deviceHeightMeters,
      ...(screenSizeMeters ? { screenSizeMeters } : {}),
      ...(device.focusRect ? { focusRect: device.focusRect } : {}),
      deviceZIndex: device.zIndex,
      ...(deviceIndex !== undefined ? { deviceIndex } : {}),
      ...(deviceCount !== undefined ? { deviceCount } : {}),
      aspectRatio,
      useViewport,
    });
    return {
      devicePosition: extra.pos,
      deviceRotationDeg: extra.rot,
      deviceScale: extra.scale,
      cameraPosition: extra.camPos,
      cameraTarget: extra.camTarget,
      cameraFovDeg: extra.fovDeg,
      shadowScale: Math.max(0.45, 1.0 - (extra.pos[1] - deviceOffset[1]) * 6.0),
      ...(device.shadow.offsetY !== undefined ? { shadowOffsetY: device.shadow.offsetY } : {}),
    };
  }
  const te = applyEasing(tLinear, device.motion.easing);
  const pose: PoseAccumulator = {
    pos: [...deviceOffset],
    rot: [device.motion.pitchDeg, lerp(device.motion.yawStartDeg, device.motion.yawEndDeg, te), device.motion.rollDeg],
    scale: 1.0,
    camPos: useViewport ? [0, 0, camZ] : [0, 0.045, camZ],
    camTarget: useViewport ? [...targetOffset] : [targetOffset[0], -0.008 + targetOffset[1], targetOffset[2]],
    fovDeg: device.motion.cameraFovDeg,
  };
  applyCommercialShotMotion(pose, device, tLinear, te, deviceOffset, targetOffset, aspectRatio, deviceHeightMeters, screenSizeMeters, useViewport);
  return {
    devicePosition: pose.pos, deviceRotationDeg: pose.rot, deviceScale: pose.scale,
    cameraPosition: pose.camPos, cameraTarget: pose.camTarget, cameraFovDeg: pose.fovDeg,
    shadowScale: Math.max(0.45, 1.0 - (pose.pos[1] - deviceOffset[1]) * 6.0),
    ...(device.shadow.offsetY !== undefined ? { shadowOffsetY: device.shadow.offsetY } : {}),
  };
}

export function computeShotFramePose(
  shot: ResolvedShot,
  localFrameIndex: number,
  fps: number,
  aspectRatio: number,
): FramePosePayload {
  const primary = shot.devices[0];
  if (!primary) {
    return { devicePosition: [0, 0, 0], deviceRotationDeg: [0, 0, 0], deviceScale: 1, cameraPosition: [0, 0, 0.42], cameraTarget: [0, 0, 0], cameraFovDeg: 34 };
  }
  return computeDeviceFramePose(primary, shot.frameCount, localFrameIndex, fps, aspectRatio);
}

function toRustBackground(bg: BackgroundConfigV2): Record<string, unknown> {
  switch (bg.type) {
    case "transparent":
      return { type: "transparent" };
    case "solid":
      return { type: "solid", rgb: bg.rgb };
    case "linear_gradient":
      return { type: "linear_gradient", top_rgb: bg.topRgb, bottom_rgb: bg.bottomRgb };
    case "radial_gradient":
      return { type: "radial_gradient", inner_rgb: bg.innerRgb, outer_rgb: bg.outerRgb, center_x: bg.centerX, center_y: bg.centerY, radius: bg.radius };
    case "mesh_gradient":
      return { type: "mesh_gradient", top_left_rgb: bg.topLeftRgb, top_right_rgb: bg.topRightRgb, bottom_left_rgb: bg.bottomLeftRgb, bottom_right_rgb: bg.bottomRightRgb };
    case "image":
      return { type: "image", dim: bg.dim, vignette: bg.vignette };
  }
}

function applyDraftTransform(
  timeline: NormalizedTimeline,
  runtime: RuntimeConfig,
  draft: boolean,
): { timeline: NormalizedTimeline; runtime: RuntimeConfig } {
  if (!draft) return { timeline, runtime };
  const width = Math.max(64, Math.round((timeline.resolution.width * runtime.draftScale) / 2) * 2);
  const height = Math.max(64, Math.round((timeline.resolution.height * runtime.draftScale) / 2) * 2);
  return {
    timeline: { ...timeline, resolution: { width, height } },
    runtime: { ...runtime, msaaSamples: 1 },
  };
}

interface LoadedModelAssets {
  modelPath: string;
  glbBytes: Uint8Array;
  modelBytesHash: string;
  meta: DeviceMeta;
}

interface LoadedHdrAsset {
  hdrPath: string;
  hdrBytes: Uint8Array;
  hdrBytesHash: string;
}

async function loadModelAssets(deviceId: string): Promise<LoadedModelAssets> {
  const modelPath = path.join(PACKAGE_ROOT, "assets", "models", `${deviceId}.glb`);
  const metaPath = path.join(PACKAGE_ROOT, "assets", "models", `${deviceId}.meta.json`);
  const [glbBytes, metaText] = await Promise.all([readFile(modelPath), readFile(metaPath, "utf8")]);
  return {
    modelPath,
    glbBytes,
    modelBytesHash: sha256Hex(glbBytes),
    meta: deviceMetaSchema.parse(JSON.parse(metaText) as unknown),
  };
}

async function loadModelAssetsForShots(
  defaultDeviceId: string,
  shots: ResolvedShot[],
): Promise<Map<string, LoadedModelAssets>> {
  const ids = new Set<string>([defaultDeviceId]);
  for (const shot of shots) {
    for (const dev of shot.devices) ids.add(dev.deviceId);
  }
  const map = new Map<string, LoadedModelAssets>();
  await Promise.all([...ids].map(async (id) => map.set(id, await loadModelAssets(id))));
  return map;
}

async function loadHdrAssetsForShots(shots: ResolvedShot[]): Promise<Map<string, LoadedHdrAsset>> {
  const presetSet = new Set<string>();
  for (const shot of shots) {
    presetSet.add(shot.lighting.envPreset);
    for (const dev of shot.devices) presetSet.add(dev.lighting.envPreset);
  }
  const uniquePresets = [...presetSet];
  const map = new Map<string, LoadedHdrAsset>();
  await Promise.all(
    uniquePresets.map(async (preset) => {
      const hdrPath = path.join(PACKAGE_ROOT, "assets", "env", `${preset}.hdr`);
      const hdrBytes = await readFile(hdrPath);
      map.set(preset, { hdrPath, hdrBytes, hdrBytesHash: sha256Hex(hdrBytes) });
    }),
  );
  return map;
}

async function validateAllBackgroundImages(timeline: NormalizedTimeline): Promise<void> {
  const uniquePaths = [
    ...new Set(
      timeline.shots
        .filter(
          (shot): shot is ResolvedShot & { background: { type: "image"; path: string } } =>
            shot.kind !== "footage" && shot.background.type === "image",
        )
        .map((shot) => shot.background.path),
    ),
  ];
  await Promise.all(uniquePaths.map((bgPath) => validateBackgroundImage(bgPath)));
}

async function fingerprintBackgroundImages(
  timeline: NormalizedTimeline,
): Promise<Array<{ shotIndex: number; path: string; size: number; mtimeMs: number }>> {
  const fingerprints: Array<{ shotIndex: number; path: string; size: number; mtimeMs: number }> = [];
  for (const shot of timeline.shots) {
    if (shot.kind === "footage" || shot.background.type !== "image") continue;
    const bgPath = shot.background.path;
    const fileStat = await stat(bgPath).catch(() => {
      throw new Error(`Background image file not found: "${bgPath}"`);
    });
    fingerprints.push({
      shotIndex: shot.shotIndex,
      path: path.resolve(bgPath),
      size: fileStat.size,
      mtimeMs: fileStat.mtimeMs,
    });
  }
  return fingerprints;
}

function buildDevicePass1SetupJson(
  timeline: NormalizedTimeline,
  device: ResolvedDeviceLayer,
  runtime: RuntimeConfig,
): string {
  const spotIntensity =
    device.lighting.spotIntensity ?? (device.lighting.envPreset === "studio_bright" ? 0.1 : 0.32);
  const payload: Record<string, unknown> = {
    width: timeline.resolution.width,
    height: timeline.resolution.height,
    msaaSamples: runtime.msaaSamples,
    tileSize: runtime.tileSize,
    exposure: device.lighting.exposure,
    toneMapping: device.lighting.toneMapping,
    materialMode: timeline.materialMode,
    shadowMode: device.shadow.mode,
    shadowOpacity: device.shadow.opacity,
    envIntensity: device.lighting.envIntensity,
    envRotationDeg: device.lighting.envRotationDeg,
    spotIntensity,
  };
  if (device.lighting.lights && device.lighting.lights.length > 0) {
    payload.customLights = device.lighting.lights;
  }
  return JSON.stringify(payload);
}

function locateShotForOutputFrame(
  timeline: NormalizedTimeline,
  outputFrameIndex: number,
): { shot: ResolvedShot; localFrameIndex: number } {
  const clamped = Math.max(0, Math.min(timeline.outputTotalFrames - 1, outputFrameIndex));
  for (let i = timeline.shots.length - 1; i >= 0; i--) {
    const shot = timeline.shots[i]!;
    if (clamped >= shot.outputStartFrame && clamped < shot.outputStartFrame + shot.frameCount) {
      return { shot, localFrameIndex: clamped - shot.outputStartFrame };
    }
  }
  const last = timeline.shots[timeline.shots.length - 1]!;
  return { shot: last, localFrameIndex: last.frameCount - 1 };
}

function distributeWorkerBuckets(groups: WorkerShotGroup[], workerCount: number): WorkerShotGroup[][] {
  const buckets: WorkerShotGroup[][] = Array.from({ length: workerCount }, () => []);
  for (const group of groups) {
    const perWorker: Array<Array<{ frameIndex: number; poseJson: string }>> = Array.from(
      { length: workerCount },
      () => [],
    );
    for (let i = 0; i < group.tasks.length; i++) {
      perWorker[i % workerCount]!.push(group.tasks[i]!);
    }
    for (let w = 0; w < workerCount; w++) {
      if (perWorker[w]!.length > 0) {
        buckets[w]!.push({ ...group, tasks: perWorker[w]! });
      }
    }
  }
  return buckets.filter((bucket) => bucket.length > 0);
}

function spawnPass1Worker(
  workerScriptUrl: URL,
  glbPath: string,
  cacheDir: string,
  groups: WorkerShotGroup[],
  workers: Worker[],
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const worker = new Worker(workerScriptUrl, { workerData: { glbPath, cacheDir, groups } });
    workers.push(worker);
    let settled = false;
    worker.on("message", (msg: { ok: boolean; error?: string }) => {
      if (settled) return;
      settled = true;
      if (msg.ok) resolve();
      else reject(new Error(`Pass 1 worker failed: ${msg.error ?? "unknown error"}`));
    });
    worker.on("error", (err) => {
      if (!settled) {
        settled = true;
        reject(err);
      }
    });
    worker.on("exit", (code) => {
      if (!settled && code !== 0) {
        settled = true;
        reject(new Error(`Pass 1 worker exited unexpectedly with code ${code}`));
      }
    });
  });
}

async function renderMissingPass1GroupsInWorkers(params: {
  glbPath: string;
  cacheDir: string;
  groups: WorkerShotGroup[];
  workerCount: number;
}): Promise<void> {
  const buckets = distributeWorkerBuckets(params.groups, params.workerCount);
  const workerScriptUrl = new URL("./pass1-worker.js", import.meta.url);
  const workers: Worker[] = [];
  try {
    await Promise.all(
      buckets.map((groups) =>
        spawnPass1Worker(workerScriptUrl, params.glbPath, params.cacheDir, groups, workers),
      ),
    );
  } finally {
    await Promise.all(workers.map((worker) => worker.terminate()));
  }
}

async function decodeSingleScreenFrame(
  segment: ScreenSegmentConfig,
  fps: number,
  meta: DeviceMeta,
  localFrameIndex: number,
): Promise<{ screenRgb?: Uint8Array; screenW: number; screenH: number }> {
  const targetW = Math.min(720, meta.screens[0]?.recommendedResolutionPx[0] ?? 540);
  const screenAspect = meta.screens[0]?.aspectRatio ?? 9 / 19.5;
  const targetH = Math.max(2, Math.round(targetW / screenAspect) & ~1);
  const decoder = openScreenDecodePipe(segment.path, fps, targetW, targetH, {
    startSec: segment.startSec,
    ...(segment.endSec !== undefined ? { endSec: segment.endSec } : {}),
    playbackRate: segment.playbackRate,
  });
  try {
    let last: Buffer | null = null;
    for (let i = 0; i <= localFrameIndex; i++) {
      const frame = await decoder.nextFrame();
      if (!frame) {
        last = segment.holdEndFrame === false ? null : last;
        break;
      }
      last = frame;
    }
    return last ? { screenRgb: last, screenW: targetW, screenH: targetH } : { screenW: 0, screenH: 0 };
  } finally {
    await decoder.close();
  }
}

async function decodeSingleFootageFrame(
  footage: FootageConfig,
  fps: number,
  width: number,
  height: number,
  localFrameIndex: number,
): Promise<Buffer | null> {
  const decoder = openFootageDecodePipe({
    path: footage.path,
    startSec: footage.startSec,
    ...(footage.endSec !== undefined ? { endSec: footage.endSec } : {}),
    playbackRate: footage.playbackRate,
    targetFps: fps,
    targetWidth: width,
    targetHeight: height,
    fit: footage.fit,
    holdEndFrame: footage.holdEndFrame,
    dim: footage.dim,
    vignette: footage.vignette,
    ...(footage.grade ? { grade: footage.grade } : {}),
  });
  try {
    let current: Buffer | null = null;
    for (let i = 0; i <= localFrameIndex; i++) {
      current = await decoder.nextFrame();
      if (!current) {
        if (i === 0) {
          throw new Error(`Footage clip "${footage.path}" yielded 0 decodable frames`);
        }
        return null;
      }
    }
    return current;
  } finally {
    await decoder.close();
  }
}

export interface RenderPreviewOptions {
  scene: AnySceneConfigInput;
  outputPath: string;
  progress?: number;
  frameIndex?: number;
  transparent?: boolean;
  draft?: boolean;
  safeZone?: SafeZonePresetId;
  runtime?: Partial<RuntimeConfig>;
  overlaySession?: OverlaySession;
}

export interface RenderPreviewResult {
  outputPath: string;
  width: number;
  height: number;
  pass1Ms: number;
  pass2Ms: number;
  screenProjectedWidthPx: number;
  draftMode: boolean;
  warnings: string[];
}

function renderSingleDeviceFramePass1(
  session: WasmMockupSessionHandle,
  timeline: NormalizedTimeline,
  shot: ResolvedShot,
  device: ResolvedDeviceLayer,
  localFrameIndex: number,
  runtime: RuntimeConfig,
  meta: DeviceMeta,
): { cachedFrame: CachedPass1Frame; pass1Ms: number; screenWidthPx: number } {
  const t0 = performance.now();
  const aspect = timeline.resolution.width / timeline.resolution.height;
  const screenDim = meta.screens[0] ? { widthMeters: meta.screens[0].widthMeters, heightMeters: meta.screens[0].heightMeters } : undefined;
  const devIdx = Math.max(0, shot.devices.indexOf(device));
  const handle = session.render_pass1_frame(
    buildDevicePass1SetupJson(timeline, device, runtime),
    JSON.stringify(computeDeviceFramePose(device, shot.frameCount, localFrameIndex, timeline.fps, aspect, meta.dimensionsMeters.height, screenDim, devIdx, shot.devices.length)),
  );
  const pass1Ms = performance.now() - t0;
  let cachedFrame: CachedPass1Frame;
  try {
    cachedFrame = {
      metaJson: handle.meta_json,
      bodyRgba: handle.body_rgba(),
      screenAlpha: handle.screen_alpha(),
      glassSpec: handle.glass_spec(),
    };
  } finally {
    handle.free();
  }
  const parsedMeta = JSON.parse(cachedFrame.metaJson) as { screens: Array<{ projected_width_px: number }> };
  return { cachedFrame, pass1Ms, screenWidthPx: parsedMeta.screens[0]?.projected_width_px ?? 0 };
}

export interface ProjectedCheckpoint {
  shotId: string;
  shotIndex: number;
  deviceLayerId?: string;
  outputFrameIndex: number;
  timeSec: number;
  yawDeg: number;
  effectiveBlurPx: number;
  screenVisible: boolean;
  screenBbox: { x: number; y: number; width: number; height: number };
  deviceBbox: { x: number; y: number; width: number; height: number };
  projectedScreenWidthPx: number;
}

interface ParsedPass1Meta {
  bboxX: number;
  bboxY: number;
  bboxW: number;
  bboxH: number;
  screens: Array<{
    visible: boolean;
    screen_bbox: { x: number; y: number; w: number; h: number };
    projected_width_px: number;
  }>;
}

function scaleBbox(box: { x: number; y: number; w: number; h: number } | undefined, sx: number, sy: number) {
  return {
    x: Math.round((box?.x ?? 0) * sx),
    y: Math.round((box?.y ?? 0) * sy),
    width: Math.round((box?.w ?? 0) * sx),
    height: Math.round((box?.h ?? 0) * sy),
  };
}

function projectSingleCheckpoint(
  session: WasmMockupSessionHandle,
  probeTimeline: NormalizedTimeline,
  shot: ResolvedShot,
  device: ResolvedDeviceLayer,
  localFrame: number,
  probeRuntime: RuntimeConfig,
  scaleX: number,
  scaleY: number,
  meta: DeviceMeta,
): ProjectedCheckpoint {
  const aspect = probeTimeline.resolution.width / probeTimeline.resolution.height;
  const screenDim = meta.screens[0] ? { widthMeters: meta.screens[0].widthMeters, heightMeters: meta.screens[0].heightMeters } : undefined;
  const devIdx = Math.max(0, shot.devices.indexOf(device));
  const pose = computeDeviceFramePose(device, shot.frameCount, localFrame, probeTimeline.fps, aspect, meta.dimensionsMeters.height, screenDim, devIdx, shot.devices.length);
  const handle = session.render_pass1_frame(buildDevicePass1SetupJson(probeTimeline, device, probeRuntime), JSON.stringify(pose));
  let parsed: ParsedPass1Meta;
  try {
    parsed = JSON.parse(handle.meta_json) as ParsedPass1Meta;
  } finally {
    handle.free();
  }
  const scr = parsed.screens[0];
  const outputFrameIndex = Math.min(probeTimeline.outputTotalFrames - 1, shot.outputStartFrame + localFrame);
  const fullWidth = Math.round(probeTimeline.resolution.width * scaleX);
  const fullHeight = Math.round(probeTimeline.resolution.height * scaleY);
  return {
    shotId: shot.id, shotIndex: shot.shotIndex, deviceLayerId: device.id, outputFrameIndex,
    timeSec: outputFrameIndex / probeTimeline.fps, yawDeg: pose.deviceRotationDeg[1],
    effectiveBlurPx: computeEffectiveDeviceBlurPx(device, localFrame, probeTimeline.fps, fullWidth, fullHeight),
    screenVisible: Boolean(scr?.visible),
    screenBbox: scaleBbox(scr?.screen_bbox, scaleX, scaleY),
    deviceBbox: scaleBbox(
      { x: parsed.bboxX, y: parsed.bboxY, w: parsed.bboxW, h: parsed.bboxH },
      scaleX,
      scaleY,
    ),
    projectedScreenWidthPx: (scr?.projected_width_px ?? 0) * scaleX,
  };
}

function makeGraphicCheckpoint(
  probeTimeline: NormalizedTimeline,
  shot: ResolvedShot,
  localFrame: number,
): ProjectedCheckpoint {
  const outputFrameIndex = Math.min(probeTimeline.outputTotalFrames - 1, shot.outputStartFrame + localFrame);
  return {
    shotId: shot.id, shotIndex: shot.shotIndex, outputFrameIndex,
    timeSec: outputFrameIndex / probeTimeline.fps, yawDeg: 0, effectiveBlurPx: 0, screenVisible: false,
    screenBbox: { x: 0, y: 0, width: 0, height: 0 }, deviceBbox: { x: 0, y: 0, width: 0, height: 0 },
    projectedScreenWidthPx: 0,
  };
}

function collectShotCheckpoints(params: {
  shot: ResolvedShot;
  probeTimeline: NormalizedTimeline;
  probeRuntime: RuntimeConfig;
  scaleX: number;
  scaleY: number;
  wasm: WasmModuleBindings | null;
  modelAssetsById: Map<string, LoadedModelAssets>;
  hdrMap: Map<string, LoadedHdrAsset>;
  sessionsByKey: Map<string, WasmMockupSessionHandle>;
}): ProjectedCheckpoint[] {
  const frames = [...new Set([Math.floor(params.shot.frameCount * 0.25), Math.floor(params.shot.frameCount * 0.65)])];
  if (params.shot.kind === "graphic" || params.shot.kind === "footage" || params.shot.devices.length === 0) {
    return frames.map((lf) => makeGraphicCheckpoint(params.probeTimeline, params.shot, lf));
  }
  const results: ProjectedCheckpoint[] = [];
  for (const device of params.shot.devices) {
    const modelAssets = params.modelAssetsById.get(device.deviceId)!;
    const hdrAsset = params.hdrMap.get(device.lighting.envPreset)!;
    const sKey = `${device.deviceId}|${hdrAsset.hdrPath}`;
    const session = params.sessionsByKey.get(sKey) ?? new params.wasm!.MockupSession(modelAssets.glbBytes, hdrAsset.hdrBytes);
    params.sessionsByKey.set(sKey, session);
    for (const lf of frames) {
      results.push(projectSingleCheckpoint(session, params.probeTimeline, params.shot, device, lf, params.probeRuntime, params.scaleX, params.scaleY, modelAssets.meta));
    }
  }
  return results;
}

/**
 * Rapidly projects Step 1 geometry at key checkpoints per shot (`1x MSAA`, low-res probe)
 * and rescales bounding boxes back into the target timeline resolution.
 */
export async function projectSceneCheckpoints(
  timeline: NormalizedTimeline,
  runtimeOverrides?: Partial<RuntimeConfig>,
): Promise<ProjectedCheckpoint[]> {
  const baseRuntime = resolveRuntimeConfig(runtimeOverrides);
  const probeW = Math.max(120, Math.min(360, timeline.resolution.width)) & ~1;
  const probeH = Math.max(120, Math.round(probeW / (timeline.resolution.width / timeline.resolution.height)) & ~1);
  const scaleX = timeline.resolution.width / probeW;
  const scaleY = timeline.resolution.height / probeH;
  const probeTimeline: NormalizedTimeline = { ...timeline, resolution: { width: probeW, height: probeH } };
  const probeRuntime: RuntimeConfig = { ...baseRuntime, msaaSamples: 1 };
  const deviceShots = timeline.shots.filter((shot) => shot.kind === "device");
  const hasDeviceShot = deviceShots.length > 0;
  const [modelAssetsById, hdrMap] = hasDeviceShot
    ? await Promise.all([loadModelAssetsForShots(timeline.deviceId, deviceShots), loadHdrAssetsForShots(deviceShots)])
    : [new Map<string, LoadedModelAssets>(), new Map<string, LoadedHdrAsset>()];
  const wasm = hasDeviceShot ? loadWasmBindings() : null;
  const sessionsByKey = new Map<string, WasmMockupSessionHandle>();
  const results: ProjectedCheckpoint[] = [];
  try {
    for (const shot of timeline.shots) {
      results.push(...collectShotCheckpoints({ shot, probeTimeline, probeRuntime, scaleX, scaleY, wasm, modelAssetsById, hdrMap, sessionsByKey }));
    }
  } finally {
    for (const session of sessionsByKey.values()) session.free();
  }
  return results;
}

async function renderGraphicPreviewPng(params: {
  timeline: NormalizedTimeline;
  shot: ResolvedShot;
  frameIndex: number;
  localFrameIndex: number;
  transparentBg: boolean;
  bgRgb?: Buffer;
  overlaySession: OverlaySession;
  outputPath: string;
  draftMode: boolean;
}): Promise<RenderPreviewResult> {
  const { width, height } = params.timeline.resolution;
  const t1 = performance.now();
  const rgba = params.transparentBg
    ? new Uint8Array(width * height * 4)
    : renderBackgroundFrameRgba(params.shot.background, width, height, params.shot.backgroundOrbs, params.localFrameIndex / params.timeline.fps, params.bgRgb);
  const overlayRgba = params.overlaySession.renderFrameRgba(params.frameIndex / params.timeline.fps);
  if (overlayRgba) blendRgbaOverRgba(rgba, overlayRgba);
  const pass2Ms = performance.now() - t1;
  await mkdir(path.dirname(path.resolve(params.outputPath)), { recursive: true });
  await encodeRgbaToPng(rgba, width, height, params.outputPath);
  return { outputPath: params.outputPath, width, height, pass1Ms: 0, pass2Ms, screenProjectedWidthPx: 0, draftMode: params.draftMode, warnings: [] };
}

async function renderFootagePreviewPng(params: {
  timeline: NormalizedTimeline;
  shot: ResolvedShot;
  frameIndex: number;
  localFrameIndex: number;
  overlaySession: OverlaySession;
  outputPath: string;
  draftMode: boolean;
}): Promise<RenderPreviewResult> {
  if (!params.shot.footage) {
    throw new Error(`Footage shot "${params.shot.id}" is missing footage config`);
  }
  const { width, height } = params.timeline.resolution;
  const t1 = performance.now();
  const rgb24 = await decodeSingleFootageFrame(
    params.shot.footage,
    params.timeline.fps,
    width,
    height,
    params.localFrameIndex,
  );
  const rgba = rgb24ToOpaqueRgba(rgb24 ?? undefined, width, height);
  const overlayRgba = renderOverlayRgbaWithContext(
    params.overlaySession,
    params.frameIndex / params.timeline.fps,
  );
  if (overlayRgba) blendRgbaOverRgba(rgba, overlayRgba);
  const pass2Ms = performance.now() - t1;
  await mkdir(path.dirname(path.resolve(params.outputPath)), { recursive: true });
  await encodeRgbaToPng(rgba, width, height, params.outputPath);
  return { outputPath: params.outputPath, width, height, pass1Ms: 0, pass2Ms, screenProjectedWidthPx: 0, draftMode: params.draftMode, warnings: [] };
}

async function renderPreviewDeviceLayer(params: {
  wasm: WasmModuleBindings;
  sessionsByKey: Map<string, WasmMockupSessionHandle>;
  timeline: NormalizedTimeline;
  shot: ResolvedShot;
  dev: ResolvedDeviceLayer;
  localFrameIndex: number;
  layered: boolean;
  bgRgb?: Buffer;
  modelAssetsById: Map<string, LoadedModelAssets>;
  hdrMap: Map<string, LoadedHdrAsset>;
  runtime: RuntimeConfig;
}): Promise<{
  devRgba: Uint8Array;
  pass1Ms: number;
  screenWidthPx: number;
  opacity: number;
  screenContext: OverlayScreenContext;
}> {
  const { width, height } = params.timeline.resolution;
  const modelAssets = params.modelAssetsById.get(params.dev.deviceId)!;
  const hdrAsset = params.hdrMap.get(params.dev.lighting.envPreset)!;
  const sKey = `${params.dev.deviceId}|${hdrAsset.hdrPath}`;
  const session = params.sessionsByKey.get(sKey) ?? new params.wasm.MockupSession(modelAssets.glbBytes, hdrAsset.hdrBytes);
  params.sessionsByKey.set(sKey, session);
  const { cachedFrame, pass1Ms, screenWidthPx } = renderSingleDeviceFramePass1(session, params.timeline, params.shot, params.dev, params.localFrameIndex, params.runtime, modelAssets.meta);
  const rawScreen = params.dev.screenSegment ? await decodeSingleScreenFrame(params.dev.screenSegment, params.timeline.fps, modelAssets.meta, params.localFrameIndex) : { screenRgb: undefined, screenW: 0, screenH: 0 };
  const screen =
    rawScreen.screenRgb && params.dev.screenPatchRects.length > 0
      ? {
          ...rawScreen,
          screenRgb: applyScreenPatchRectsRgb24(rawScreen.screenRgb, rawScreen.screenW, rawScreen.screenH, params.dev.screenPatchRects),
        }
      : rawScreen;
  const paramsJson = buildPass2ParamsJsonWithScreenFx({
    anisoMaxTaps: params.runtime.anisoMaxTaps,
    glassReflectionIntensity: params.dev.glassReflectionIntensity ?? params.shot.glassReflectionIntensity ?? params.runtime.glassReflectionIntensity,
    background: params.layered ? { type: "transparent" } : toRustBackground(params.shot.background),
    rgbaOutput: true,
    device: params.dev,
    localFrame: params.localFrameIndex,
    fps: params.timeline.fps,
  });
  let devRgba = compositePass2(params.wasm, cachedFrame, screen.screenRgb, screen.screenW, screen.screenH, params.layered ? undefined : params.bgRgb, paramsJson);
  const blurPx = computeEffectiveDeviceBlurPx(params.dev, params.localFrameIndex, params.timeline.fps, width, height);
  if (blurPx > 0.4) devRgba = applyOpticalBlurRgba(devRgba, width, height, blurPx);
  const screenContext = extractOverlayScreenContextFromMeta(
    params.dev.id,
    cachedFrame.metaJson,
    screen.screenRgb,
    screen.screenW,
    screen.screenH,
  );
  return {
    devRgba,
    pass1Ms,
    screenWidthPx,
    opacity: computeEffectiveDeviceOpacity(params.dev, params.localFrameIndex, params.timeline.fps),
    screenContext,
  };
}

interface DevicePreviewParams {
  timeline: NormalizedTimeline;
  shot: ResolvedShot;
  frameIndex: number;
  localFrameIndex: number;
  transparentBg: boolean;
  bgRgb?: Buffer;
  modelAssetsById: Map<string, LoadedModelAssets>;
  hdrMap: Map<string, LoadedHdrAsset>;
  overlaySession: OverlaySession;
  runtime: RuntimeConfig;
  outputPath: string;
  draftMode: boolean;
}

async function renderDevicePreviewPng(params: DevicePreviewParams): Promise<RenderPreviewResult> {
  const { width, height } = params.timeline.resolution;
  const wasm = loadWasmBindings();
  const sessionsByKey = new Map<string, WasmMockupSessionHandle>();
  let totalPass1Ms = 0;
  let maxScreenW = 0;
  const layered = params.transparentBg || shotNeedsLayeredComposite(params.shot);
  let finalRgba = layered
    ? (params.transparentBg ? new Uint8Array(width * height * 4) : renderBackgroundFrameRgba(params.shot.background, width, height, params.shot.backgroundOrbs, params.localFrameIndex / params.timeline.fps, params.bgRgb))
    : null;
  const screenContexts: OverlayScreenContext[] = [];
  const t2Start = performance.now();
  try {
    for (const dev of params.shot.devices) {
      const layer = await renderPreviewDeviceLayer({ wasm, sessionsByKey, timeline: params.timeline, shot: params.shot, dev, localFrameIndex: params.localFrameIndex, layered, ...(params.bgRgb ? { bgRgb: params.bgRgb } : {}), modelAssetsById: params.modelAssetsById, hdrMap: params.hdrMap, runtime: params.runtime });
      totalPass1Ms += layer.pass1Ms;
      maxScreenW = Math.max(maxScreenW, layer.screenWidthPx);
      screenContexts.push(layer.screenContext);
      if (finalRgba) blendRgbaWithOpacityOverRgba(finalRgba, layer.devRgba, layer.opacity);
      else finalRgba = layer.devRgba;
    }
    const rgba = finalRgba ?? new Uint8Array(width * height * 4);
    const warnings = maxScreenW > 0 && maxScreenW < params.runtime.minScreenPx ? [`Projected screen width (${Math.round(maxScreenW)}px) is below minScreenPx (${params.runtime.minScreenPx}px); UI text may look small.`] : [];
    const overlayRgba = renderOverlayRgbaWithContext(
      params.overlaySession,
      params.frameIndex / params.timeline.fps,
      screenContexts,
    );
    if (overlayRgba) blendRgbaOverRgba(rgba, overlayRgba);
    await mkdir(path.dirname(path.resolve(params.outputPath)), { recursive: true });
    await encodeRgbaToPng(rgba, width, height, params.outputPath);
    return { outputPath: params.outputPath, width, height, pass1Ms: totalPass1Ms, pass2Ms: Math.max(0, performance.now() - t2Start - totalPass1Ms), screenProjectedWidthPx: maxScreenW, draftMode: params.draftMode, warnings };
  } finally {
    for (const s of sessionsByKey.values()) s.free();
  }
}

export async function renderPreview(options: RenderPreviewOptions): Promise<RenderPreviewResult> {
  const draftMode = Boolean(options.draft);
  const safeZone: SafeZonePresetId = options.safeZone ?? "none";
  const { timeline, runtime } = applyDraftTransform(normalizeScene(options.scene), resolveRuntimeConfig(options.runtime), draftMode);
  const frameIndex = options.frameIndex !== undefined
    ? Math.max(0, Math.min(timeline.outputTotalFrames - 1, Math.round(options.frameIndex)))
    : Math.round(Math.max(0, Math.min(1, options.progress ?? 0.5)) * (timeline.outputTotalFrames - 1));
  const { shot, localFrameIndex } = locateShotForOutputFrame(timeline, frameIndex);
  await validateOverlayAssets(timeline.overlays);
  const isDeviceShot = shot.kind === "device" && shot.devices.length > 0;
  const [modelAssetsById, hdrMap] = await Promise.all([
    isDeviceShot ? loadModelAssetsForShots(timeline.deviceId, [shot]) : Promise.resolve(new Map<string, LoadedModelAssets>()),
    isDeviceShot ? loadHdrAssetsForShots([shot]) : Promise.resolve(new Map<string, LoadedHdrAsset>()),
  ]);
  let previewDeviceBounds: ShotDeviceBoundsWindow[] = [];
  if (!options.overlaySession && isDeviceShot && timeline.overlays.length > 0) {
    const probeW = Math.max(120, Math.min(360, timeline.resolution.width)) & ~1;
    const probeH = Math.max(120, Math.round(probeW / (timeline.resolution.width / timeline.resolution.height)) & ~1);
    const probeTimeline: NormalizedTimeline = { ...timeline, resolution: { width: probeW, height: probeH } };
    const probeRuntime: RuntimeConfig = { ...runtime, msaaSamples: 1 };
    const sessionsByKey = new Map<string, WasmMockupSessionHandle>();
    try {
      const cps = collectShotCheckpoints({
        shot,
        probeTimeline,
        probeRuntime,
        scaleX: timeline.resolution.width / probeW,
        scaleY: timeline.resolution.height / probeH,
        wasm: loadWasmBindings(),
        modelAssetsById,
        hdrMap,
        sessionsByKey,
      });
      previewDeviceBounds = buildShotDeviceBoundsFromCheckpoints(timeline, cps).windows;
    } finally {
      for (const s of sessionsByKey.values()) s.free();
    }
  }
  const overlaySession = options.overlaySession
    ? options.overlaySession
    : await createOverlaySession({
        width: timeline.resolution.width,
        height: timeline.resolution.height,
        overlays: timeline.overlays,
        edgeScrims: timeline.edgeScrims,
        shotEdgeScrims: buildShotEdgeScrimWindows(timeline),
        ...(previewDeviceBounds.length > 0 ? { shotDeviceBounds: previewDeviceBounds } : {}),
        safeZone,
        layoutSafeZone: timeline.safeZone,
      });
  if (shot.kind === "footage") {
    return renderFootagePreviewPng({ timeline, shot, frameIndex, localFrameIndex, overlaySession, outputPath: options.outputPath, draftMode });
  }
  const transparentBg = options.transparent !== false;
  const bgRgb = !transparentBg && shot.background.type === "image"
    ? await decodeBackgroundImageRgb24({ imagePath: shot.background.path, width: timeline.resolution.width, height: timeline.resolution.height, blur: shot.background.blur })
    : undefined;
  if (shot.kind === "graphic") {
    return renderGraphicPreviewPng({ timeline, shot, frameIndex, localFrameIndex, transparentBg, ...(bgRgb ? { bgRgb } : {}), overlaySession, outputPath: options.outputPath, draftMode });
  }
  return renderDevicePreviewPng({ timeline, shot, frameIndex, localFrameIndex, transparentBg, ...(bgRgb ? { bgRgb } : {}), modelAssetsById, hdrMap, overlaySession, runtime, outputPath: options.outputPath, draftMode });
}

export interface RenderContactSheetOptions {
  scene: AnySceneConfigInput;
  outputPath: string;
  cols?: number;
  rows?: number;
  cellWidth?: number;
  gapPx?: number;
  safeZone?: SafeZonePresetId;
  runtime?: Partial<RuntimeConfig>;
}

export interface RenderContactSheetResult {
  outputPath: string;
  width: number;
  height: number;
  cols: number;
  rows: number;
  cellWidth: number;
  cellHeight: number;
  sampledFrameIndices: number[];
  elapsedMs: number;
  warnings: string[];
}

interface SampledScreenEntry {
  buffer: Buffer;
  width: number;
  height: number;
}

function assignSampledFrame(
  wantedLocal: Map<number, number[]>,
  localFrame: number,
  frame: Buffer | null,
  deviceLayerId: string,
  width: number,
  height: number,
  screenFrames: Map<string, SampledScreenEntry>,
): void {
  if (!frame) return;
  const globals = wantedLocal.get(localFrame);
  if (!globals) return;
  for (const gf of globals) {
    screenFrames.set(`${gf}:${deviceLayerId}`, { buffer: Buffer.from(frame), width, height });
  }
}

interface ScreenPatchContext {
  width: number;
  height: number;
  rects: readonly ScreenPatchRectConfig[];
}

async function advanceScreenFrame(
  decoder: DecodedFrameStream | null,
  previousFrame: Buffer | undefined,
  holdEndFrame: boolean,
  patch?: ScreenPatchContext,
): Promise<Buffer | undefined> {
  if (!decoder) return previousFrame;
  const nextFrame = await decoder.nextFrame();
  if (nextFrame) {
    if (patch && patch.rects.length > 0 && patch.width > 0 && patch.height > 0) {
      return applyScreenPatchRectsRgb24(nextFrame, patch.width, patch.height, patch.rects);
    }
    return nextFrame;
  }
  return holdEndFrame ? previousFrame : undefined;
}

async function decodeDeviceSampledFrames(
  dev: ResolvedDeviceLayer,
  items: Array<{ globalFrame: number; localFrame: number }>,
  fps: number,
  screenW: number,
  screenH: number,
  screenFrames: Map<string, SampledScreenEntry>,
): Promise<void> {
  if (!dev.screenSegment) return;
  const wantedLocal = new Map<number, number[]>();
  let maxLocal = 0;
  for (const item of items) {
    maxLocal = Math.max(maxLocal, item.localFrame);
    const globals = wantedLocal.get(item.localFrame) ?? [];
    globals.push(item.globalFrame);
    wantedLocal.set(item.localFrame, globals);
  }
  const decoder = openScreenDecodePipe(dev.screenSegment.path, fps, screenW, screenH, {
    startSec: dev.screenSegment.startSec,
    ...(dev.screenSegment.endSec !== undefined ? { endSec: dev.screenSegment.endSec } : {}),
    playbackRate: dev.screenSegment.playbackRate,
  });
  const holdEndFrame = dev.screenSegment.holdEndFrame !== false;
  const patchCtx = dev.screenPatchRects.length > 0 ? { width: screenW, height: screenH, rects: dev.screenPatchRects } : undefined;
  try {
    let currentFrame: Buffer | undefined;
    for (let lf = 0; lf <= maxLocal; lf++) {
      currentFrame = await advanceScreenFrame(decoder, currentFrame, holdEndFrame, patchCtx);
      assignSampledFrame(wantedLocal, lf, currentFrame ?? null, dev.id, screenW, screenH, screenFrames);
    }
  } finally {
    await decoder.close();
  }
}

async function decodeSampledScreenFrames(
  timeline: NormalizedTimeline,
  sampledFrameIndices: number[],
  cellWidth: number,
  modelAssetsById: Map<string, LoadedModelAssets>,
): Promise<Map<string, SampledScreenEntry>> {
  const screenFrames = new Map<string, SampledScreenEntry>();
  const sampledByShot = new Map<number, Array<{ globalFrame: number; localFrame: number }>>();
  for (const globalFrame of sampledFrameIndices) {
    const { shot, localFrameIndex } = locateShotForOutputFrame(timeline, globalFrame);
    const list = sampledByShot.get(shot.shotIndex) ?? [];
    list.push({ globalFrame, localFrame: localFrameIndex });
    sampledByShot.set(shot.shotIndex, list);
  }
  const screenW = Math.min(540, Math.max(240, cellWidth)) & ~1;
  for (const [shotIdx, items] of sampledByShot.entries()) {
    for (const dev of timeline.shots[shotIdx]!.devices) {
      const devMeta = modelAssetsById.get(dev.deviceId)!.meta;
      const screenH = Math.max(2, Math.round(screenW / (devMeta.screens[0]?.aspectRatio ?? 9 / 19.5)) & ~1);
      await decodeDeviceSampledFrames(dev, items, timeline.fps, screenW, screenH, screenFrames);
    }
  }
  return screenFrames;
}

async function decodeSampledFootageFrames(
  timeline: NormalizedTimeline,
  sampledFrameIndices: number[],
  cellWidth: number,
  cellHeight: number,
): Promise<Map<number, Buffer>> {
  const footageFrames = new Map<number, Buffer>();
  const sampledByShot = new Map<number, Array<{ globalFrame: number; localFrame: number }>>();
  for (const globalFrame of sampledFrameIndices) {
    const { shot, localFrameIndex } = locateShotForOutputFrame(timeline, globalFrame);
    if (shot.kind !== "footage" || !shot.footage) continue;
    const list = sampledByShot.get(shot.shotIndex) ?? [];
    list.push({ globalFrame, localFrame: localFrameIndex });
    sampledByShot.set(shot.shotIndex, list);
  }
  for (const [shotIdx, items] of sampledByShot.entries()) {
    const shot = timeline.shots[shotIdx]!;
    const footage = shot.footage;
    if (!footage) continue;
    const wantedLocal = new Map<number, number[]>();
    let maxLocal = 0;
    for (const item of items) {
      maxLocal = Math.max(maxLocal, item.localFrame);
      const globals = wantedLocal.get(item.localFrame) ?? [];
      globals.push(item.globalFrame);
      wantedLocal.set(item.localFrame, globals);
    }
    const decoder = openFootageDecodePipe({
      path: footage.path,
      startSec: footage.startSec,
      ...(footage.endSec !== undefined ? { endSec: footage.endSec } : {}),
      playbackRate: footage.playbackRate,
      targetFps: timeline.fps,
      targetWidth: cellWidth,
      targetHeight: cellHeight,
      fit: footage.fit,
      holdEndFrame: footage.holdEndFrame,
      dim: footage.dim,
      vignette: footage.vignette,
      ...(footage.grade ? { grade: footage.grade } : {}),
    });
    try {
      for (let lf = 0; lf <= maxLocal; lf++) {
        const frame = await decoder.nextFrame();
        if (!frame) {
          if (lf === 0) {
            throw new Error(`Footage clip "${footage.path}" yielded 0 decodable frames`);
          }
          break;
        }
        const globals = wantedLocal.get(lf);
        if (globals) {
          for (const gf of globals) footageFrames.set(gf, Buffer.from(frame));
        }
      }
    } finally {
      await decoder.close();
    }
  }
  return footageFrames;
}

function createSheetCanvas(sheetW: number, sheetH: number): Uint8Array {
  const canvas = new Uint8Array(sheetW * sheetH * 4);
  for (let i = 0; i < canvas.length; i += 4) {
    canvas[i] = 18;
    canvas[i + 1] = 22;
    canvas[i + 2] = 30;
    canvas[i + 3] = 255;
  }
  return canvas;
}

function blitCellToSheet(
  canvas: Uint8Array,
  sheetW: number,
  cellRgba: Uint8Array,
  cellWidth: number,
  cellHeight: number,
  col: number,
  row: number,
  gapPx: number,
): void {
  const dstX0 = gapPx + col * (cellWidth + gapPx);
  const dstY0 = gapPx + row * (cellHeight + gapPx);
  const rowBytes = cellWidth * 4;
  for (let y = 0; y < cellHeight; y++) {
    canvas.set(cellRgba.subarray(y * rowBytes, (y + 1) * rowBytes), ((dstY0 + y) * sheetW + dstX0) * 4);
  }
}

interface SheetCellContext {
  wasm: WasmModuleBindings | null;
  cellTimeline: NormalizedTimeline;
  sampledFrameIndices: number[];
  modelAssetsById: Map<string, LoadedModelAssets>;
  hdrMap: Map<string, LoadedHdrAsset>;
  screenFrames: Map<string, SampledScreenEntry>;
  footageFrames: Map<number, Buffer>;
  overlaySession: OverlaySession;
  runtime: RuntimeConfig;
  canvas: Uint8Array;
  sheetW: number;
  cols: number;
  gapPx: number;
}

function renderSingleSheetCellRgba(
  params: SheetCellContext,
  shot: ResolvedShot,
  globalFrame: number,
  localFrameIndex: number,
  bgRgb: Buffer | undefined,
  sessionsByKey: Map<string, WasmMockupSessionHandle>,
): { rgba: Uint8Array; screenContexts: OverlayScreenContext[] } {
  const { width: cellWidth, height: cellHeight } = params.cellTimeline.resolution;
  const localSec = localFrameIndex / params.cellTimeline.fps;
  if (shot.kind === "footage") {
    return {
      rgba: rgb24ToOpaqueRgba(params.footageFrames.get(globalFrame), cellWidth, cellHeight),
      screenContexts: [],
    };
  }
  if (shot.kind === "graphic" || shot.devices.length === 0) {
    return {
      rgba: renderBackgroundFrameRgba(shot.background, cellWidth, cellHeight, shot.backgroundOrbs, localSec, bgRgb),
      screenContexts: [],
    };
  }
  if (!params.wasm) {
    throw new Error("WASM bindings unavailable for device shot contact sheet cell");
  }
  const layered = shotNeedsLayeredComposite(shot);
  let finalRgba = layered ? renderBackgroundFrameRgba(shot.background, cellWidth, cellHeight, shot.backgroundOrbs, localSec, bgRgb) : null;
  const screenContexts: OverlayScreenContext[] = [];
  for (const dev of shot.devices) {
    const modelAssets = params.modelAssetsById.get(dev.deviceId)!;
    const hdrAsset = params.hdrMap.get(dev.lighting.envPreset)!;
    const sKey = `${dev.deviceId}|${hdrAsset.hdrPath}`;
    const session = sessionsByKey.get(sKey) ?? new params.wasm.MockupSession(modelAssets.glbBytes, hdrAsset.hdrBytes);
    sessionsByKey.set(sKey, session);
    const { cachedFrame } = renderSingleDeviceFramePass1(session, params.cellTimeline, shot, dev, localFrameIndex, params.runtime, modelAssets.meta);
    const cellParams = buildPass2ParamsJsonWithScreenFx({
      anisoMaxTaps: params.runtime.anisoMaxTaps,
      glassReflectionIntensity: dev.glassReflectionIntensity ?? shot.glassReflectionIntensity ?? params.runtime.glassReflectionIntensity,
      background: layered ? { type: "transparent" } : toRustBackground(shot.background),
      rgbaOutput: true,
      device: dev,
      localFrame: localFrameIndex,
      fps: params.cellTimeline.fps,
    });
    const scrEntry = params.screenFrames.get(`${globalFrame}:${dev.id}`);
    screenContexts.push(
      extractOverlayScreenContextFromMeta(
        dev.id,
        cachedFrame.metaJson,
        scrEntry?.buffer,
        scrEntry?.width ?? 0,
        scrEntry?.height ?? 0,
      ),
    );
    let devRgba = compositePass2(params.wasm, cachedFrame, scrEntry?.buffer, scrEntry?.width ?? 0, scrEntry?.height ?? 0, layered ? undefined : bgRgb, cellParams);
    const blurPx = computeEffectiveDeviceBlurPx(dev, localFrameIndex, params.cellTimeline.fps, cellWidth, cellHeight);
    if (blurPx > 0.4) devRgba = applyOpticalBlurRgba(devRgba, cellWidth, cellHeight, blurPx);
    const op = computeEffectiveDeviceOpacity(dev, localFrameIndex, params.cellTimeline.fps);
    if (finalRgba) blendRgbaWithOpacityOverRgba(finalRgba, devRgba, op);
    else finalRgba = devRgba;
  }
  return { rgba: finalRgba ?? new Uint8Array(cellWidth * cellHeight * 4), screenContexts };
}

async function renderContactSheetCells(params: SheetCellContext): Promise<void> {
  const { width: cellWidth, height: cellHeight } = params.cellTimeline.resolution;
  const sessionsByHdr = new Map<string, WasmMockupSessionHandle>();
  const bgCacheByShot = new Map<number, Buffer>();
  try {
    for (let idx = 0; idx < params.sampledFrameIndices.length; idx++) {
      const globalFrame = params.sampledFrameIndices[idx]!;
      const { shot, localFrameIndex } = locateShotForOutputFrame(params.cellTimeline, globalFrame);
      if (shot.kind !== "footage" && shot.background.type === "image" && !bgCacheByShot.has(shot.shotIndex)) {
        bgCacheByShot.set(shot.shotIndex, await decodeBackgroundImageRgb24({ imagePath: shot.background.path, width: cellWidth, height: cellHeight, blur: shot.background.blur }));
      }
      const { rgba: cellRgba, screenContexts } = renderSingleSheetCellRgba(params, shot, globalFrame, localFrameIndex, bgCacheByShot.get(shot.shotIndex), sessionsByHdr);
      const overlayRgba = renderOverlayRgbaWithContext(
        params.overlaySession,
        globalFrame / params.cellTimeline.fps,
        screenContexts,
      );
      if (overlayRgba) blendRgbaOverRgba(cellRgba, overlayRgba);
      blitCellToSheet(params.canvas, params.sheetW, cellRgba, cellWidth, cellHeight, idx % params.cols, Math.floor(idx / params.cols), params.gapPx);
    }
  } finally {
    for (const session of sessionsByHdr.values()) session.free();
  }
}

export async function renderContactSheet(
  options: RenderContactSheetOptions,
): Promise<RenderContactSheetResult> {
  const t0 = performance.now();
  const baseTimeline = normalizeScene(options.scene);
  const runtime = resolveRuntimeConfig(options.runtime);
  const safeZone: SafeZonePresetId = options.safeZone ?? "none";
  const cols = Math.max(1, Math.min(6, Math.round(options.cols ?? 3)));
  const rows = Math.max(1, Math.min(6, Math.round(options.rows ?? 3)));
  const gapPx = Math.max(0, Math.min(32, Math.round(options.gapPx ?? 4)));
  const cellWidth = Math.max(120, Math.round((options.cellWidth ?? 360) / 2) * 2);
  const cellHeight = Math.max(120, Math.round(cellWidth / (baseTimeline.resolution.width / baseTimeline.resolution.height) / 2) * 2);
  const cellTimeline: NormalizedTimeline = { ...baseTimeline, resolution: { width: cellWidth, height: cellHeight } };
  const cellCount = cols * rows;
  const sampledFrameIndices = Array.from({ length: cellCount }, (_, idx) =>
    Math.round((cellCount <= 1 ? 0.5 : idx / (cellCount - 1)) * Math.max(0, cellTimeline.outputTotalFrames - 1)),
  );
  await validateOverlayAssets(cellTimeline.overlays);
  const deviceShots = cellTimeline.shots.filter((shot) => shot.kind === "device" && shot.devices.length > 0);
  const hasDeviceShot = deviceShots.length > 0;
  const [modelAssetsById, hdrMap] = await Promise.all([
    hasDeviceShot ? loadModelAssetsForShots(cellTimeline.deviceId, deviceShots) : Promise.resolve(new Map<string, LoadedModelAssets>()),
    hasDeviceShot ? loadHdrAssetsForShots(deviceShots) : Promise.resolve(new Map<string, LoadedHdrAsset>()),
  ]);
  let sheetDeviceBounds: ShotDeviceBoundsWindow[] = [];
  if (hasDeviceShot && cellTimeline.overlays.length > 0) {
    const probeW = Math.max(120, Math.min(360, cellWidth)) & ~1;
    const probeH = Math.max(120, Math.round(probeW / (cellWidth / cellHeight)) & ~1);
    const probeTimeline: NormalizedTimeline = { ...cellTimeline, resolution: { width: probeW, height: probeH } };
    const probeRuntime: RuntimeConfig = { ...runtime, msaaSamples: 1 };
    const sessionsByKey = new Map<string, WasmMockupSessionHandle>();
    const cps: ProjectedCheckpoint[] = [];
    try {
      for (const s of deviceShots) {
        cps.push(
          ...collectShotCheckpoints({
            shot: s,
            probeTimeline,
            probeRuntime,
            scaleX: cellWidth / probeW,
            scaleY: cellHeight / probeH,
            wasm: loadWasmBindings(),
            modelAssetsById,
            hdrMap,
            sessionsByKey,
          }),
        );
      }
      sheetDeviceBounds = buildShotDeviceBoundsFromCheckpoints(cellTimeline, cps).windows;
    } finally {
      for (const s of sessionsByKey.values()) s.free();
    }
  }
  const overlaySession = await createOverlaySession({
    width: cellWidth,
    height: cellHeight,
    overlays: cellTimeline.overlays,
    edgeScrims: cellTimeline.edgeScrims,
    shotEdgeScrims: buildShotEdgeScrimWindows(cellTimeline),
    ...(sheetDeviceBounds.length > 0 ? { shotDeviceBounds: sheetDeviceBounds } : {}),
    safeZone,
    layoutSafeZone: cellTimeline.safeZone,
  });
  const [screenFrames, footageFrames] = await Promise.all([
    decodeSampledScreenFrames(cellTimeline, sampledFrameIndices, cellWidth, modelAssetsById),
    decodeSampledFootageFrames(cellTimeline, sampledFrameIndices, cellWidth, cellHeight),
  ]);
  const sheetW = cols * cellWidth + (cols + 1) * gapPx;
  const sheetH = rows * cellHeight + (rows + 1) * gapPx;
  const canvas = createSheetCanvas(sheetW, sheetH);
  await renderContactSheetCells({ wasm: hasDeviceShot ? loadWasmBindings() : null, cellTimeline, sampledFrameIndices, modelAssetsById, hdrMap, screenFrames, footageFrames, overlaySession, runtime, canvas, sheetW, cols, gapPx });
  await mkdir(path.dirname(path.resolve(options.outputPath)), { recursive: true });
  await encodeRgbaToPng(canvas, sheetW, sheetH, options.outputPath);
  return { outputPath: options.outputPath, width: sheetW, height: sheetH, cols, rows, cellWidth, cellHeight, sampledFrameIndices, elapsedMs: performance.now() - t0, warnings: [] };
}

export interface RenderVideoOptions {
  scene: AnySceneConfigInput;
  outputPath: string;
  cacheDir?: string;
  cache?: Pass1Cache;
  draft?: boolean;
  runtime?: Partial<RuntimeConfig>;
  overlaySession?: OverlaySession;
}

export interface RenderVideoResult {
  outputPath: string;
  cacheKey: string;
  step2CacheKey?: string;
  step2CacheHit: boolean;
  step3Applied: boolean;
  draftMode: boolean;
  shotCount: number;
  totalFrames: number;
  outputTotalFrames: number;
  workerCountUsed: number;
  pass1RenderedFrames: number;
  pass1CacheHitsRam: number;
  pass1CacheHitsDisk: number;
  totalWallMs: number;
  pass1Ms: number;
  pass2AndEncodeMs: number;
  step3Ms: number;
  inputMediaInfo?: MediaInfo;
  warnings: string[];
}

interface ScreenProbeResult {
  mediaInfoByPath: Map<string, MediaInfo>;
  screenClipHashes: Array<{ shotIndex: number; deviceLayerId?: string; path: string; size: number; mtimeMs: number; segment: ScreenSegmentConfig }>;
  footageHashes: Array<{ shotIndex: number; path: string; size: number; mtimeMs: number }>;
  footageAudioSources: FootageAudioSource[];
  inputMediaInfo?: MediaInfo;
  audioSeg?: ScreenSegmentConfig;
}

async function probeSingleDeviceClip(
  shotIndex: number,
  dev: ResolvedDeviceLayer,
  fps: number,
  mediaInfoByPath: Map<string, MediaInfo>,
  screenClipHashes: ScreenProbeResult["screenClipHashes"],
  warnings: string[],
): Promise<MediaInfo | null> {
  const seg = dev.screenSegment;
  if (!seg) return null;
  const resolvedPath = path.resolve(seg.path);
  const fileStat = await stat(resolvedPath).catch(() => {
    throw new Error(`Screen clip file not found: "${seg.path}"`);
  });
  screenClipHashes.push({ shotIndex, deviceLayerId: dev.id, path: resolvedPath, size: fileStat.size, mtimeMs: fileStat.mtimeMs, segment: seg });
  const cached = mediaInfoByPath.get(resolvedPath);
  if (cached) return cached;
  const info = await inspectMedia(seg.path);
  mediaInfoByPath.set(resolvedPath, info);
  if (info.isVfr) {
    warnings.push(`Input clip "${path.basename(seg.path)}" is VFR (r=${info.rFrameRate.toFixed(2)}, avg=${info.avgFrameRate.toFixed(2)}); normalized to ${fps} fps CFR via true PTS.`);
  }
  return info;
}

async function probeSingleFootageShot(
  shot: ResolvedShot,
  fps: number,
  mediaInfoByPath: Map<string, MediaInfo>,
  footageHashes: ScreenProbeResult["footageHashes"],
  footageAudioSources: FootageAudioSource[],
  warnings: string[],
): Promise<MediaInfo | null> {
  const footage = shot.footage;
  if (shot.kind !== "footage" || !footage) return null;
  const resolvedPath = path.resolve(footage.path);
  const fileStat = await stat(resolvedPath).catch(() => {
    throw new Error(`Footage clip file not found: "${footage.path}"`);
  });
  footageHashes.push({ shotIndex: shot.shotIndex, path: resolvedPath, size: fileStat.size, mtimeMs: fileStat.mtimeMs });
  let info = mediaInfoByPath.get(resolvedPath);
  if (!info) {
    info = await inspectMedia(footage.path);
    mediaInfoByPath.set(resolvedPath, info);
    if (info.isVfr) {
      warnings.push(`Footage clip "${path.basename(footage.path)}" is VFR (r=${info.rFrameRate.toFixed(2)}, avg=${info.avgFrameRate.toFixed(2)}); normalized to ${fps} fps CFR via true PTS.`);
    }
  }
  if (footage.keepAudio !== false && info.hasAudio) {
    const trimmedOutDur =
      footage.endSec !== undefined
        ? Math.min(shot.durationSec, (footage.endSec - footage.startSec) / footage.playbackRate)
        : shot.durationSec;
    if (trimmedOutDur > 1e-4) {
      footageAudioSources.push({
        path: footage.path,
        sourceStartSec: footage.startSec,
        timelineStartSec: shot.outputStartFrame / fps,
        durationSec: trimmedOutDur,
        playbackRate: footage.playbackRate,
      });
    }
  }
  return info;
}

async function probeScreenClips(timeline: NormalizedTimeline, warnings: string[]): Promise<ScreenProbeResult> {
  const mediaInfoByPath = new Map<string, MediaInfo>();
  const screenClipHashes: ScreenProbeResult["screenClipHashes"] = [];
  const footageHashes: ScreenProbeResult["footageHashes"] = [];
  const footageAudioSources: FootageAudioSource[] = [];
  let firstSeg: ScreenSegmentConfig | undefined;
  let firstFootageInfo: MediaInfo | undefined;
  let audioSeg: ScreenSegmentConfig | undefined;
  for (const shot of timeline.shots) {
    if (shot.kind === "footage") {
      const fInfo = await probeSingleFootageShot(shot, timeline.fps, mediaInfoByPath, footageHashes, footageAudioSources, warnings);
      if (fInfo && !firstFootageInfo) firstFootageInfo = fInfo;
      continue;
    }
    for (const dev of shot.devices) {
      const info = await probeSingleDeviceClip(shot.shotIndex, dev, timeline.fps, mediaInfoByPath, screenClipHashes, warnings);
      if (!info || !dev.screenSegment) continue;
      if (!firstSeg) firstSeg = dev.screenSegment;
      if (!audioSeg && dev.screenSegment.keepAudio && info.hasAudio) audioSeg = dev.screenSegment;
    }
  }
  const inputMediaInfo = (firstSeg ? mediaInfoByPath.get(path.resolve(firstSeg.path)) : undefined) ?? firstFootageInfo;
  return {
    mediaInfoByPath,
    screenClipHashes,
    footageHashes,
    footageAudioSources,
    ...(inputMediaInfo ? { inputMediaInfo } : {}),
    ...(audioSeg ? { audioSeg } : {}),
  };
}

function resolveStep2CacheEnabled(
  timeline: NormalizedTimeline,
  runtime: RuntimeConfig,
  overrideEnable: boolean | undefined,
): boolean {
  if (runtime.maxCacheDiskBytes <= 0) return false;
  if (overrideEnable !== undefined) return overrideEnable;
  if (process.env.VITA_STEP2_CACHE?.trim()) return runtime.enableStep2Cache;
  return timeline.schemaVersion === "2.0" && runtime.enableStep2Cache;
}

function computeTimelineStep1Keys(
  rawScene: AnySceneConfigInput,
  timeline: NormalizedTimeline,
  modelAssetsById: Map<string, LoadedModelAssets>,
  hdrMap: Map<string, LoadedHdrAsset>,
  runtime: RuntimeConfig,
  draftMode: boolean,
): { shotDeviceStep1Keys: string[][]; flatStep1Keys: string[]; primaryCacheKey: string } {
  const shotDeviceStep1Keys = timeline.shots.map((shot) => {
    if (shot.kind === "footage") return ["footage-shot"];
    if (shot.kind === "graphic" || shot.devices.length === 0) return ["graphic-shot"];
    return shot.devices.map((device, dIdx) => {
      const modelAssets = modelAssetsById.get(device.deviceId)!;
      const hdrAsset = hdrMap.get(device.lighting.envPreset)!;
      if (timeline.schemaVersion === "1.0" && !draftMode && dIdx === 0) {
        return computePass1CacheKey({ modelBytesHash: modelAssets.modelBytesHash, hdrBytesHash: hdrAsset.hdrBytesHash, scene: validateScene(rawScene), runtime });
      }
      return computeDeviceStep1CacheKey({ modelBytesHash: modelAssets.modelBytesHash, hdrBytesHash: hdrAsset.hdrBytesHash, timeline, shot, device, deviceHeightMeters: modelAssets.meta.dimensionsMeters.height, runtime });
    });
  });
  const flatStep1Keys = shotDeviceStep1Keys.flat();
  const primaryCacheKey =
    flatStep1Keys.length === 1
      ? flatStep1Keys[0]!
      : sha256Hex(Buffer.from(flatStep1Keys.join("|"), "utf8")).slice(0, 24);
  return { shotDeviceStep1Keys, flatStep1Keys, primaryCacheKey };
}

async function renderAndStorePass1Task(
  session: WasmMockupSessionHandle,
  cache: Pass1Cache,
  cacheKey: string,
  setupJson: string,
  task: { frameIndex: number; aliasFrames?: number[]; poseJson: string },
): Promise<void> {
  const handle = session.render_pass1_frame(setupJson, task.poseJson);
  try {
    const targets = task.aliasFrames && task.aliasFrames.length > 0
      ? [task.frameIndex, ...task.aliasFrames]
      : [task.frameIndex];
    await cache.putAliases(cacheKey, targets, {
      metaJson: handle.meta_json,
      bodyRgba: handle.body_rgba(),
      screenAlpha: handle.screen_alpha(),
      glassSpec: handle.glass_spec(),
    });
  } finally {
    handle.free();
  }
}

async function renderMissingStep1Inline(
  wasm: WasmModuleBindings,
  glbBytes: Uint8Array,
  cache: Pass1Cache,
  missingGroups: WorkerShotGroup[],
): Promise<number> {
  const sessionsByHdr = new Map<string, WasmMockupSessionHandle>();
  let rendered = 0;
  try {
    for (const group of missingGroups) {
      let session = sessionsByHdr.get(group.hdrPath);
      if (!session) {
        session = new wasm.MockupSession(glbBytes, await readFile(group.hdrPath));
        sessionsByHdr.set(group.hdrPath, session);
      }
      for (const task of group.tasks) {
        await renderAndStorePass1Task(session, cache, group.cacheKey, group.setupJson, task);
        rendered += 1;
      }
    }
  } finally {
    for (const session of sessionsByHdr.values()) session.free();
  }
  return rendered;
}

async function collectDeviceMissingTasks(
  cache: Pass1Cache,
  key: string,
  shot: ResolvedShot,
  device: ResolvedDeviceLayer,
  fps: number,
  aspect: number,
  meta: DeviceMeta,
): Promise<{ tasks: Array<{ frameIndex: number; aliasFrames?: number[]; poseJson: string }>; ramHits: number; diskHits: number }> {
  const tasks: Array<{ frameIndex: number; aliasFrames?: number[]; poseJson: string }> = [];
  const byPose = new Map<string, { frameIndex: number; aliasFrames?: number[]; poseJson: string }>();
  let ramHits = 0;
  let diskHits = 0;
  const screenDim = meta.screens[0] ? { widthMeters: meta.screens[0].widthMeters, heightMeters: meta.screens[0].heightMeters } : undefined;
  const devIdx = Math.max(0, shot.devices.indexOf(device));
  for (let lf = 0; lf < shot.frameCount; lf++) {
    const existing = await cache.probe(key, lf);
    if (!existing) {
      const poseJson = JSON.stringify(computeDeviceFramePose(device, shot.frameCount, lf, fps, aspect, meta.dimensionsMeters.height, screenDim, devIdx, shot.devices.length));
      const dup = byPose.get(poseJson);
      if (dup) {
        if (!dup.aliasFrames) dup.aliasFrames = [];
        dup.aliasFrames.push(lf);
      } else {
        const entry = { frameIndex: lf, poseJson };
        byPose.set(poseJson, entry);
        tasks.push(entry);
      }
    } else if (existing === "ram") {
      ramHits += 1;
    } else {
      diskHits += 1;
    }
  }
  return { tasks, ramHits, diskHits };
}

async function collectMissingStep1Groups(params: {
  timeline: NormalizedTimeline;
  shotDeviceStep1Keys: string[][];
  modelAssetsById: Map<string, LoadedModelAssets>;
  hdrMap: Map<string, LoadedHdrAsset>;
  cache: Pass1Cache;
  runtime: RuntimeConfig;
}): Promise<{ groupsByDeviceId: Map<string, WorkerShotGroup[]>; missingCount: number; pass1CacheHitsRam: number; pass1CacheHitsDisk: number }> {
  const aspect = params.timeline.resolution.width / params.timeline.resolution.height;
  const groupsByDeviceId = new Map<string, WorkerShotGroup[]>();
  const scheduledKeys = new Set<string>();
  let pass1CacheHitsRam = 0;
  let pass1CacheHitsDisk = 0;
  let missingCount = 0;
  for (let sIdx = 0; sIdx < params.timeline.shots.length; sIdx++) {
    const shot = params.timeline.shots[sIdx]!;
    if (shot.kind === "graphic" || shot.kind === "footage") continue;
    const keys = params.shotDeviceStep1Keys[sIdx]!;
    for (let dIdx = 0; dIdx < shot.devices.length; dIdx++) {
      const dev = shot.devices[dIdx]!;
      const key = keys[dIdx]!;
      if (scheduledKeys.has(key)) continue;
      scheduledKeys.add(key);
      const devMeta = params.modelAssetsById.get(dev.deviceId)!.meta;
      const probe = await collectDeviceMissingTasks(params.cache, key, shot, dev, params.timeline.fps, aspect, devMeta);
      pass1CacheHitsRam += probe.ramHits;
      pass1CacheHitsDisk += probe.diskHits;
      if (probe.tasks.length > 0) {
        missingCount += probe.tasks.length;
        const list = groupsByDeviceId.get(dev.deviceId) ?? [];
        list.push({ hdrPath: params.hdrMap.get(dev.lighting.envPreset)!.hdrPath, cacheKey: key, setupJson: buildDevicePass1SetupJson(params.timeline, dev, params.runtime), tasks: probe.tasks });
        groupsByDeviceId.set(dev.deviceId, list);
      }
    }
  }
  return { groupsByDeviceId, missingCount, pass1CacheHitsRam, pass1CacheHitsDisk };
}

async function runStep1Phase(params: {
  wasm: WasmModuleBindings | null;
  timeline: NormalizedTimeline;
  shotDeviceStep1Keys: string[][];
  modelAssetsById: Map<string, LoadedModelAssets>;
  hdrMap: Map<string, LoadedHdrAsset>;
  cache: Pass1Cache;
  effectiveCacheDir: string;
  runtime: RuntimeConfig;
}): Promise<{ pass1RenderedFrames: number; pass1CacheHitsRam: number; pass1CacheHitsDisk: number; workerCountUsed: number; pass1Ms: number }> {
  const tStart = performance.now();
  const probe = await collectMissingStep1Groups(params);
  let pass1RenderedFrames = 0;
  let workerCountUsed = 1;
  for (const [deviceId, groups] of probe.groupsByDeviceId.entries()) {
    const modelAssets = params.modelAssetsById.get(deviceId)!;
    const groupFrames = groups.reduce((acc, g) => acc + g.tasks.length, 0);
    if (params.runtime.workerCount > 1 && groupFrames > 1 && params.runtime.maxCacheDiskBytes > 0) {
      const workers = Math.min(params.runtime.workerCount, groupFrames);
      workerCountUsed = Math.max(workerCountUsed, workers);
      await renderMissingPass1GroupsInWorkers({ glbPath: modelAssets.modelPath, cacheDir: params.effectiveCacheDir, groups, workerCount: workers });
      pass1RenderedFrames += groupFrames;
    } else {
      if (!params.wasm) throw new Error("WASM bindings unavailable for Step 1 rendering");
      pass1RenderedFrames += await renderMissingStep1Inline(params.wasm, modelAssets.glbBytes, params.cache, groups);
    }
  }
  return { pass1RenderedFrames, pass1CacheHitsRam: probe.pass1CacheHitsRam, pass1CacheHitsDisk: probe.pass1CacheHitsDisk, workerCountUsed, pass1Ms: performance.now() - tStart };
}

function openDeviceScreenDecoder(
  seg: ScreenSegmentConfig | undefined,
  fps: number,
  mediaInfoByPath: Map<string, MediaInfo>,
  screenAspect: number,
): { decoder: DecodedFrameStream | null; screenDecodeW: number; screenDecodeH: number } {
  if (!seg) return { decoder: null, screenDecodeW: 0, screenDecodeH: 0 };
  const info = mediaInfoByPath.get(path.resolve(seg.path));
  const screenDecodeW = Math.min(720, Math.max(360, info?.width ?? 540)) & ~1;
  const screenDecodeH = Math.max(2, Math.round(screenDecodeW / screenAspect) & ~1);
  const decoder = openScreenDecodePipe(seg.path, fps, screenDecodeW, screenDecodeH, {
    startSec: seg.startSec,
    ...(seg.endSec !== undefined ? { endSec: seg.endSec } : {}),
    playbackRate: seg.playbackRate,
  });
  return { decoder, screenDecodeW, screenDecodeH };
}

interface EncodeShotStep2Params {
  wasm: WasmModuleBindings | null;
  timeline: NormalizedTimeline;
  shot: ResolvedShot;
  deviceStep1Keys: string[];
  cache: Pass1Cache;
  useMainThreadRamCache?: boolean;
  mediaInfoByPath: Map<string, MediaInfo>;
  modelAssetsById: Map<string, LoadedModelAssets>;
  runtime: RuntimeConfig;
  encoder: VideoEncoderPipe;
  cacheTeeEncoder?: VideoEncoderPipe;
  inlineStep3?: InlineStep3Compositor;
  captureScreenContexts?: boolean;
  recordSidecarShot?: (devices: CachedDeviceScreenTrack[]) => void;
  persistentPool?: PersistentPass2WorkerPool;
}

interface PersistentPass2WorkerPool {
  readonly size: number;
  readonly workers: Worker[];
  configureShot(config: Pass2ShotConfig): void;
  releaseUnused(activeCount: number): void;
  setFrameHandler(fn: (msg: Pass2WorkerResult | Pass2WorkerError) => void): void;
  setErrorHandler(fn: (err: Error) => void): void;
  terminate(): Promise<void>;
}

function createPersistentPass2WorkerPool(
  cacheDir: string,
  size: number,
  maxCacheRamBytes: number,
): PersistentPass2WorkerPool {
  const workerScriptUrl = new URL("./pass2-worker.js", import.meta.url);
  const perWorkerRamBytes =
    maxCacheRamBytes > 0
      ? Math.min(32 * 1024 * 1024, Math.floor(maxCacheRamBytes / Math.max(1, size + 1)))
      : 0;
  const initData: Pass2WorkerInitData = {
    cacheDir,
    persistent: true,
    ramCacheBytes: perWorkerRamBytes,
    width: 1,
    height: 1,
    paramsJson: "{}",
  };
  let frameHandler: ((msg: Pass2WorkerResult | Pass2WorkerError) => void) | null = null;
  let errorHandler: ((err: Error) => void) | null = null;
  const workers: Worker[] = [];
  for (let i = 0; i < size; i++) {
    const w = new Worker(workerScriptUrl, { workerData: initData });
    w.on("message", (msg: Pass2WorkerResult | Pass2WorkerError) => {
      frameHandler?.(msg);
    });
    w.on("error", (err) => {
      errorHandler?.(err);
    });
    workers.push(w);
  }
  return {
    size,
    workers,
    configureShot(config: Pass2ShotConfig): void {
      const msg: Pass2WorkerMessage = { type: "configure_shot", config };
      for (const w of workers) {
        w.postMessage(msg);
      }
    },
    releaseUnused(activeCount: number): void {
      const msg: Pass2WorkerMessage = { type: "release_shot" };
      for (let i = Math.max(0, activeCount); i < workers.length; i++) {
        try {
          workers[i]!.postMessage(msg);
        } catch {
          // Ignore already-closed ports.
        }
      }
    },
    setFrameHandler(fn): void {
      frameHandler = fn;
    },
    setErrorHandler(fn): void {
      errorHandler = fn;
    },
    async terminate(): Promise<void> {
      frameHandler = null;
      errorHandler = null;
      const shutdownMsg: Pass2WorkerMessage = { type: "shutdown" };
      for (const w of workers) {
        try {
          w.postMessage(shutdownMsg);
        } catch {
          // Ignore already-closed ports.
        }
      }
      await Promise.all(workers.map((w) => w.terminate()));
    },
  };
}

async function emitShotFrame(
  params: EncodeShotStep2Params,
  localFrameIndex: number,
  frameRgb: Uint8Array,
  screenContexts?: readonly OverlayScreenContext[],
  isOwnedBuffer = false,
): Promise<void> {
  if (params.cacheTeeEncoder) {
    await params.cacheTeeEncoder.writeFrame(frameRgb);
  }
  if (params.inlineStep3) {
    await params.inlineStep3.pushShotFrame(
      params.shot.shotIndex,
      localFrameIndex,
      frameRgb,
      screenContexts,
      isOwnedBuffer && !params.cacheTeeEncoder,
    );
  } else {
    await params.encoder.writeFrame(frameRgb);
  }
}

async function encodeFootageShotFrames(
  params: EncodeShotStep2Params,
): Promise<{ readMs: number; compositeMs: number }> {
  const footage = params.shot.footage;
  if (!footage) {
    throw new Error(`Footage shot "${params.shot.id}" is missing footage config`);
  }
  const { width, height } = params.timeline.resolution;
  const t0 = performance.now();
  const nextShot = params.timeline.shots[params.shot.shotIndex + 1];
  const nextOverlap =
    params.timeline.transitionTimingMode === "preserve_total" &&
    nextShot &&
    nextShot.transitionIn.type !== "cut" &&
    nextShot.transitionIn.overlapFrames > 0
      ? nextShot.transitionIn.overlapFrames
      : 0;
  const decoder = openFootageDecodePipe({
    path: footage.path,
    startSec: footage.startSec,
    ...(footage.endSec !== undefined ? { endSec: footage.endSec } : {}),
    playbackRate: footage.playbackRate,
    targetFps: params.timeline.fps,
    targetWidth: width,
    targetHeight: height,
    fit: footage.fit,
    holdEndFrame: footage.holdEndFrame,
    dim: footage.dim,
    vignette: footage.vignette,
    ...(footage.grade ? { grade: footage.grade } : {}),
  });
  const blackFrame = new Uint8Array(width * height * 3);
  let lastValidFrame: Buffer | null = null;
  try {
    for (let lf = 0; lf < params.shot.frameCount; lf++) {
      const decoded = await decoder.nextFrame();
      if (!decoded && lf === 0) {
        throw new Error(`Footage clip "${footage.path}" yielded 0 decodable frames`);
      }
      let frameRgb: Uint8Array;
      if (decoded) {
        lastValidFrame = decoded;
        frameRgb = decoded;
      } else if (nextOverlap > 0 && lf >= params.shot.frameCount - nextOverlap && lastValidFrame !== null) {
        frameRgb = lastValidFrame;
      } else {
        frameRgb = blackFrame;
      }
      await emitShotFrame(params, lf, frameRgb);
    }
  } finally {
    await decoder.close();
  }
  return { readMs: 0, compositeMs: performance.now() - t0 };
}

async function encodeGraphicShotFrames(
  params: EncodeShotStep2Params,
  bgRgb?: Buffer,
): Promise<{ readMs: number; compositeMs: number }> {
  const { width, height } = params.timeline.resolution;
  const t0 = performance.now();
  const hasDrift = shotOrbsHaveDrift(params.shot);
  const staticRgb = hasDrift ? null : renderBackgroundFrameRgb24(params.shot.background, width, height, params.shot.backgroundOrbs, 0, bgRgb);
  const baseRgb = hasDrift ? renderGraphicBackgroundRgb24(params.shot.background, width, height, bgRgb) : null;
  for (let lf = 0; lf < params.shot.frameCount; lf++) {
    const frameRgb = staticRgb ?? renderBackgroundFromBaseRgb24(baseRgb!, width, height, params.shot.backgroundOrbs, lf / params.timeline.fps);
    await emitShotFrame(params, lf, frameRgb);
  }
  return { readMs: 0, compositeMs: performance.now() - t0 };
}

interface DeviceStreamState {
  device: ResolvedDeviceLayer;
  step1Key: string;
  decoder: DecodedFrameStream | null;
  screenDecodeW: number;
  screenDecodeH: number;
  holdEndFrame: boolean;
  lastScreenFrame?: Buffer | undefined;
  lastUploadedScreen?: Buffer | undefined;
  pass2ParamsJson: string;
  anisoMaxTaps: number;
  glassReflectionIntensity: number;
  rustBg: Record<string, unknown>;
  rgbaOutput: boolean;
  hasScreenFx: boolean;
  hasScreenScrim: boolean;
  screenRedactRectsJson: string | undefined;
  screenFxInitialized: boolean;
  screenScrimInitialized: boolean;
  lastScreenDim: number;
  lastScreenBlurPx: number;
  lastScreenScrim: number;
  compositor?: WasmVideoCompositorHandle | undefined;
}

function parsePass1BboxMeta(metaJson: string, width: number, height: number): PixelBbox {
  try {
    const parsed = JSON.parse(metaJson) as { bboxX?: number; bboxY?: number; bboxW?: number; bboxH?: number };
    if (
      typeof parsed.bboxX === "number" &&
      typeof parsed.bboxY === "number" &&
      typeof parsed.bboxW === "number" &&
      typeof parsed.bboxH === "number"
    ) {
      return { x: parsed.bboxX, y: parsed.bboxY, w: parsed.bboxW, h: parsed.bboxH };
    }
  } catch {
    // Fall back to full-frame bounds if metadata JSON is malformed.
  }
  return { x: 0, y: 0, w: width, h: height };
}

function expandBboxForBlurPx(bbox: PixelBbox, radiusPx: number, width: number, height: number): PixelBbox {
  const r = Math.min(40, Math.round(radiusPx));
  if (r <= 0) return bbox;
  const r2 = Math.max(1, Math.round(r * 0.7));
  const pad = r + r2 + 2;
  const x0 = Math.max(0, Math.floor(bbox.x - pad));
  const y0 = Math.max(0, Math.floor(bbox.y - pad));
  const x1 = Math.min(width, Math.ceil(bbox.x + bbox.w + pad));
  const y1 = Math.min(height, Math.ceil(bbox.y + bbox.h + pad));
  return { x: x0, y: y0, w: Math.max(0, x1 - x0), h: Math.max(0, y1 - y0) };
}

function buildDeviceStreamStates(
  params: EncodeShotStep2Params,
  layered: boolean,
  bgRgb?: Buffer,
  createLocalCompositors = true,
  overrideBackground?: Record<string, unknown>,
): DeviceStreamState[] {
  const { width, height } = params.timeline.resolution;
  return params.shot.devices.map((device, idx) => {
    const devMeta = params.modelAssetsById.get(device.deviceId)!.meta;
    const screenAspect = devMeta.screens[0]?.aspectRatio ?? 9 / 19.5;
    const opened = openDeviceScreenDecoder(device.screenSegment, params.timeline.fps, params.mediaInfoByPath, screenAspect);
    const glassRef = device.glassReflectionIntensity ?? params.shot.glassReflectionIntensity ?? params.runtime.glassReflectionIntensity;
    const rustBg = overrideBackground ?? (layered ? { type: "transparent" } : toRustBackground(params.shot.background));
    const pass2ParamsJson = JSON.stringify({
      anisoMaxTaps: params.runtime.anisoMaxTaps,
      glassReflectionIntensity: glassRef,
      background: rustBg,
      rgbaOutput: layered,
    });
    const compositor = createLocalCompositors && params.wasm?.VideoCompositor
      ? new params.wasm.VideoCompositor(width, height, pass2ParamsJson, layered ? undefined : bgRgb)
      : undefined;
    const hasFx = deviceHasScreenFx(device);
    const screenRedactRectsJson =
      device.screenRedactRects.length > 0 ? JSON.stringify(device.screenRedactRects) : undefined;
    return {
      device,
      step1Key: params.deviceStep1Keys[idx]!,
      ...opened,
      holdEndFrame: device.screenSegment?.holdEndFrame !== false,
      pass2ParamsJson,
      anisoMaxTaps: params.runtime.anisoMaxTaps,
      glassReflectionIntensity: glassRef,
      rustBg,
      rgbaOutput: layered,
      hasScreenFx: hasFx,
      hasScreenScrim: device.screenScrimKeyframes.length > 0,
      screenRedactRectsJson,
      screenFxInitialized: false,
      screenScrimInitialized: false,
      lastScreenDim: 0,
      lastScreenBlurPx: 0,
      lastScreenScrim: 0,
      compositor,
    };
  });
}

function syncDeviceStreamScreenFx(
  state: DeviceStreamState,
  localFrame: number,
  fps: number,
): void {
  if (!state.compositor) return;
  if (state.hasScreenFx) {
    const dim = computeEffectiveScreenDim(state.device, localFrame, fps);
    const blur = computeEffectiveScreenBlurPx(state.device, localFrame, fps);
    if (
      !state.screenFxInitialized ||
      Math.abs(dim - state.lastScreenDim) > 1e-5 ||
      Math.abs(blur - state.lastScreenBlurPx) > 1e-5
    ) {
      if (typeof state.compositor.set_screen_fx !== "function") {
        throw new Error("WASM VideoCompositor is missing set_screen_fx required for per-screen Pass 2 FX");
      }
      state.compositor.set_screen_fx(dim, blur, state.screenRedactRectsJson);
      state.screenFxInitialized = true;
      state.lastScreenDim = dim;
      state.lastScreenBlurPx = blur;
    }
  }
  if (state.hasScreenScrim) {
    const scrim = computeEffectiveScreenScrim(state.device, localFrame, fps);
    if (!state.screenScrimInitialized || Math.abs(scrim - state.lastScreenScrim) > 1e-5) {
      if (typeof state.compositor.set_screen_scrim !== "function") {
        throw new Error(
          "WASM VideoCompositor is missing set_screen_scrim required for perceptual Pass 2 screen scrim",
        );
      }
      const rgb = state.device.screenScrimRgb;
      state.compositor.set_screen_scrim(scrim, rgb[0], rgb[1], rgb[2]);
      state.screenScrimInitialized = true;
      state.lastScreenScrim = scrim;
    }
  }
}

function compositeDeviceViaState(
  wasm: WasmModuleBindings,
  state: DeviceStreamState,
  frame: CachedPass1Frame,
  localFrame: number,
  fps: number,
  bgRgb?: Buffer,
): Uint8Array {
  if (state.compositor) {
    if (state.lastScreenFrame !== state.lastUploadedScreen) {
      if (state.lastScreenFrame && state.screenDecodeW > 0 && state.screenDecodeH > 0) {
        state.compositor.update_screen(state.lastScreenFrame, state.screenDecodeW, state.screenDecodeH);
      } else {
        state.compositor.update_screen(new Uint8Array(0), 0, 0);
      }
      state.lastUploadedScreen = state.lastScreenFrame;
    }
    syncDeviceStreamScreenFx(state, localFrame, fps);
    return state.compositor.composite_frame(frame.metaJson, frame.bodyRgba, frame.screenAlpha, frame.glassSpec);
  }
  const paramsJson = state.hasScreenFx || state.hasScreenScrim
    ? buildPass2ParamsJsonWithScreenFx({
        anisoMaxTaps: state.anisoMaxTaps,
        glassReflectionIntensity: state.glassReflectionIntensity,
        background: state.rustBg,
        rgbaOutput: state.rgbaOutput,
        device: state.device,
        localFrame,
        fps,
      })
    : state.pass2ParamsJson;
  return compositePass2(wasm, frame, state.lastScreenFrame, state.screenDecodeW, state.screenDecodeH, bgRgb, paramsJson);
}

async function compositeLayeredShotFrame(params: {
  wasm: WasmModuleBindings;
  cache: Pass1Cache;
  shot: ResolvedShot;
  states: DeviceStreamState[];
  localFrame: number;
  fps: number;
  width: number;
  height: number;
  staticBg: Uint8Array | null;
  baseBg: Uint8Array | null;
  bgRgb?: Buffer;
  captureScreenContexts?: boolean;
}): Promise<{ frameRgb: Uint8Array; readMs: number; screenContexts?: OverlayScreenContext[] }> {
  const frameRgb = params.staticBg
    ? Uint8Array.from(params.staticBg)
    : params.baseBg
      ? renderBackgroundFromBaseRgb24(params.baseBg, params.width, params.height, params.shot.backgroundOrbs, params.localFrame / params.fps)
      : renderBackgroundFrameRgb24(params.shot.background, params.width, params.height, params.shot.backgroundOrbs, params.localFrame / params.fps, params.bgRgb);
  const screenContexts: OverlayScreenContext[] | undefined = params.captureScreenContexts ? [] : undefined;
  let readMs = 0;
  for (const st of params.states) {
    const tRead = performance.now();
    const loaded = await params.cache.get(st.step1Key, params.localFrame);
    if (!loaded) throw new Error(`Missing Step 1 cache entry for key=${st.step1Key} frame=${params.localFrame}`);
    readMs += performance.now() - tRead;
    st.lastScreenFrame = await advanceScreenFrame(
      st.decoder,
      st.lastScreenFrame,
      st.holdEndFrame,
      st.device.screenPatchRects.length > 0
        ? { width: st.screenDecodeW, height: st.screenDecodeH, rects: st.device.screenPatchRects }
        : undefined,
    );
    if (screenContexts) {
      screenContexts.push(
        extractOverlayScreenContextFromMeta(
          st.device.id,
          loaded.frame.metaJson,
          st.lastScreenFrame,
          st.screenDecodeW,
          st.screenDecodeH,
        ),
      );
    }
    const opacity = computeEffectiveDeviceOpacity(st.device, params.localFrame, params.fps);
    if (opacity <= 1e-4) continue;
    let devRgba = compositeDeviceViaState(params.wasm, st, loaded.frame, params.localFrame, params.fps, undefined);
    const bbox = parsePass1BboxMeta(loaded.frame.metaJson, params.width, params.height);
    const blurPx = computeEffectiveDeviceBlurPx(st.device, params.localFrame, params.fps, params.width, params.height);
    let blendBbox = bbox;
    if (blurPx > 0.4) {
      devRgba = applyOpticalBlurRgba(devRgba, params.width, params.height, blurPx, bbox);
      blendBbox = expandBboxForBlurPx(bbox, blurPx, params.width, params.height);
    }
    blendRgbaWithOpacityOverRgb24(frameRgb, devRgba, opacity, params.width, blendBbox);
  }
  return { frameRgb, readMs, ...(screenContexts ? { screenContexts } : {}) };
}

async function compositeSingleFastShotFrame(
  wasm: WasmModuleBindings,
  cache: Pass1Cache,
  state: DeviceStreamState,
  localFrame: number,
  fps: number,
  bgRgb?: Buffer,
  captureScreenContexts?: boolean,
): Promise<{ frameRgb: Uint8Array; readMs: number; screenContexts?: OverlayScreenContext[] }> {
  const tRead = performance.now();
  const loaded = await cache.get(state.step1Key, localFrame);
  if (!loaded) throw new Error(`Missing Step 1 cache entry for key=${state.step1Key} frame=${localFrame}`);
  const readMs = performance.now() - tRead;
  state.lastScreenFrame = await advanceScreenFrame(
    state.decoder,
    state.lastScreenFrame,
    state.holdEndFrame,
    state.device.screenPatchRects.length > 0
      ? { width: state.screenDecodeW, height: state.screenDecodeH, rects: state.device.screenPatchRects }
      : undefined,
  );
  const frameRgb = compositeDeviceViaState(wasm, state, loaded.frame, localFrame, fps, bgRgb);
  if (!captureScreenContexts) {
    return { frameRgb, readMs };
  }
  const screenContexts = [
    extractOverlayScreenContextFromMeta(
      state.device.id,
      loaded.frame.metaJson,
      state.lastScreenFrame,
      state.screenDecodeW,
      state.screenDecodeH,
    ),
  ];
  return { frameRgb, readMs, screenContexts };
}

async function encodeSingleFastShotParallel(
  params: EncodeShotStep2Params,
  state: DeviceStreamState,
  bgRgb?: Buffer,
): Promise<{ readMs: number; compositeMs: number }> {
  const { width, height } = params.timeline.resolution;
  const totalFrames = params.shot.frameCount;
  const usePersistent = Boolean(params.persistentPool);
  const poolSize = params.persistentPool
    ? Math.min(params.persistentPool.size, Math.max(2, Math.floor(totalFrames / 2)))
    : Math.max(2, Math.min(params.runtime.workerCount, 6, Math.floor(totalFrames / 2)));
  const maxInFlight = poolSize * 2;
  const workerScriptUrl = new URL("./pass2-worker.js", import.meta.url);
  const needSidecar = Boolean(params.recordSidecarShot);
  const captureContexts = Boolean((params.captureScreenContexts && params.inlineStep3) || needSidecar);
  const shotConfig: Pass2ShotConfig = {
    width,
    height,
    fps: params.timeline.fps,
    paramsJson: state.pass2ParamsJson,
    ...(bgRgb ? { bgRgb } : {}),
    ...(state.device.screenDimKeyframes.length > 0 ? { screenDimKeyframes: state.device.screenDimKeyframes } : {}),
    ...(state.device.screenBlurKeyframes.length > 0 ? { screenBlurKeyframes: state.device.screenBlurKeyframes } : {}),
    ...(state.device.screenRedactRects.length > 0 ? { screenRedactRects: state.device.screenRedactRects } : {}),
    ...(state.device.screenScrimKeyframes.length > 0
      ? {
          screenScrimKeyframes: state.device.screenScrimKeyframes,
          screenScrimRgb: state.device.screenScrimRgb,
        }
      : {}),
    ...(captureContexts ? { includeMetaJson: true } : {}),
  };
  const workers: Worker[] = params.persistentPool ? params.persistentPool.workers.slice(0, poolSize) : [];
  const workerLastScreenId = new Array<number>(poolSize).fill(-2);
  const readyFrames = new Map<number, { frameRgb: Uint8Array; metaJson?: string }>();
  const dispatchedScreens = params.captureScreenContexts && params.inlineStep3
    ? new Map<number, Buffer | undefined>()
    : null;
  const sidecarFrames: Array<{ visible: boolean; h: number[]; m?: number[]; n?: number[] }> | null = needSidecar ? [] : null;
  let totalReadMs = 0;
  let inFlight = 0;
  let workerErr: Error | null = null;
  let wakeResolve: (() => void) | null = null;
  const notify = (): void => {
    const fn = wakeResolve;
    wakeResolve = null;
    if (fn) fn();
  };
  const waitWake = (): Promise<void> =>
    new Promise((resolve) => {
      wakeResolve = resolve;
    });

  const t0 = performance.now();
  try {
    if (params.persistentPool) {
      params.persistentPool.setFrameHandler((msg) => {
        inFlight -= 1;
        if (!msg.ok) {
          workerErr = new Error(msg.error);
        } else {
          totalReadMs += msg.readMs;
          readyFrames.set(msg.localFrame, {
            frameRgb: msg.frameRgb,
            ...(msg.metaJson !== undefined ? { metaJson: msg.metaJson } : {}),
          });
        }
        notify();
      });
      params.persistentPool.setErrorHandler((err) => {
        workerErr = err;
        notify();
      });
      const cfgMsg: Pass2WorkerMessage = { type: "configure_shot", config: shotConfig };
      for (const w of workers) {
        w.postMessage(cfgMsg);
      }
      params.persistentPool.releaseUnused(poolSize);
    } else {
      const initData: Pass2WorkerInitData = {
        cacheDir: params.cache.directory,
        ...shotConfig,
      };
      for (let i = 0; i < poolSize; i++) {
        const w = new Worker(workerScriptUrl, { workerData: initData });
        w.on("message", (msg: Pass2WorkerResult | Pass2WorkerError) => {
          inFlight -= 1;
          if (!msg.ok) {
            workerErr = new Error(msg.error);
          } else {
            totalReadMs += msg.readMs;
            readyFrames.set(msg.localFrame, {
              frameRgb: msg.frameRgb,
              ...(msg.metaJson !== undefined ? { metaJson: msg.metaJson } : {}),
            });
          }
          notify();
        });
        w.on("error", (err) => {
          workerErr = err;
          notify();
        });
        workers.push(w);
      }
    }

    let nextDispatch = 0;
    let nextWrite = 0;
    let currentScreenId = -1;
    let lastScreenRef: Buffer | undefined;

    while (nextWrite < totalFrames) {
      if (workerErr) throw workerErr;
      while (nextDispatch < totalFrames && inFlight < maxInFlight) {
        const nextFrame = await advanceScreenFrame(
          state.decoder,
          lastScreenRef,
          state.holdEndFrame,
          state.device.screenPatchRects.length > 0
            ? { width: state.screenDecodeW, height: state.screenDecodeH, rects: state.device.screenPatchRects }
            : undefined,
        );
        if (nextFrame !== lastScreenRef) {
          lastScreenRef = nextFrame;
          currentScreenId += 1;
        }
        if (dispatchedScreens) {
          dispatchedScreens.set(nextDispatch, lastScreenRef);
        }
        const wIdx = nextDispatch % poolSize;
        const needScreen = workerLastScreenId[wIdx] !== currentScreenId;
        workerLastScreenId[wIdx] = currentScreenId;
        let pass1Frame: CachedPass1Frame | undefined;
        if (params.useMainThreadRamCache) {
          const loaded = await params.cache.get(state.step1Key, nextDispatch);
          if (!loaded) throw new Error(`Missing Step 1 cache entry for key=${state.step1Key} frame=${nextDispatch}`);
          pass1Frame = loaded.frame;
        }
        const msg: Pass2WorkerMessage = {
          type: "frame",
          localFrame: nextDispatch,
          step1Key: state.step1Key,
          ...(pass1Frame ? { pass1: pass1Frame } : {}),
          screenId: currentScreenId,
          ...(needScreen && lastScreenRef ? { screenRgb: lastScreenRef } : {}),
          screenW: state.screenDecodeW,
          screenH: state.screenDecodeH,
        };
        workers[wIdx]!.postMessage(msg);
        inFlight += 1;
        nextDispatch += 1;
      }
      while (readyFrames.has(nextWrite)) {
        const ready = readyFrames.get(nextWrite)!;
        readyFrames.delete(nextWrite);
        let screenContexts: OverlayScreenContext[] | undefined;
        if (ready.metaJson !== undefined && (dispatchedScreens || sidecarFrames)) {
          const rawScreen = dispatchedScreens ? dispatchedScreens.get(nextWrite) : undefined;
          if (dispatchedScreens) dispatchedScreens.delete(nextWrite);
          const ctx = extractOverlayScreenContextFromMeta(
            state.device.id,
            ready.metaJson,
            rawScreen,
            state.screenDecodeW,
            state.screenDecodeH,
          );
          if (sidecarFrames) {
            sidecarFrames.push({
              visible: ctx.visible,
              h: [...ctx.homographyPxToUv],
              ...(ctx.screenToPxClip ? { m: [...ctx.screenToPxClip] } : {}),
              ...(ctx.normalPxClip ? { n: [...ctx.normalPxClip] } : {}),
            });
          }
          if (dispatchedScreens) {
            screenContexts = [ctx];
          }
        }
        await emitShotFrame(params, nextWrite, ready.frameRgb, screenContexts, true);
        nextWrite += 1;
      }
      if (nextWrite < totalFrames && !readyFrames.has(nextWrite)) {
        if (workerErr) throw workerErr;
        if (inFlight >= maxInFlight || nextDispatch >= totalFrames) {
          await waitWake();
        }
      }
    }
    if (sidecarFrames && params.recordSidecarShot) {
      params.recordSidecarShot([
        {
          deviceId: state.device.id,
          screenDecodeW: state.screenDecodeW,
          screenDecodeH: state.screenDecodeH,
          frames: sidecarFrames,
        },
      ]);
    }
    void totalReadMs;
    return { readMs: 0, compositeMs: performance.now() - t0 };
  } finally {
    if (usePersistent && params.persistentPool) {
      params.persistentPool.setFrameHandler(() => {});
      params.persistentPool.setErrorHandler(() => {});
    } else {
      const shutdownMsg: Pass2WorkerMessage = { type: "shutdown" };
      for (const w of workers) {
        try {
          w.postMessage(shutdownMsg);
        } catch {
          // Ignore already-closed worker ports.
        }
      }
      await Promise.all(workers.map((w) => w.terminate()));
    }
  }
}

async function encodeLayeredShotParallel(
  params: EncodeShotStep2Params,
  states: DeviceStreamState[],
  staticBg: Uint8Array | undefined,
  baseBg: Uint8Array | undefined,
): Promise<{ readMs: number; compositeMs: number }> {
  const { width, height } = params.timeline.resolution;
  const totalFrames = params.shot.frameCount;
  const usePersistent = Boolean(params.persistentPool);
  const poolSize = params.persistentPool
    ? Math.min(params.persistentPool.size, Math.max(2, Math.floor(totalFrames / 2)))
    : Math.max(2, Math.min(params.runtime.workerCount, 6, Math.floor(totalFrames / 2)));
  const maxInFlight = poolSize * 2;
  const workerScriptUrl = new URL("./pass2-worker.js", import.meta.url);
  const needSidecar = Boolean(params.recordSidecarShot);
  const captureContexts = Boolean((params.captureScreenContexts && params.inlineStep3) || needSidecar);
  const fastSingleParamsJson = states.length === 1 && staticBg
    ? JSON.stringify({
        anisoMaxTaps: params.runtime.anisoMaxTaps,
        glassReflectionIntensity: states[0]!.device.glassReflectionIntensity ?? params.shot.glassReflectionIntensity ?? params.runtime.glassReflectionIntensity,
        background: { type: "image", dim: 0, vignette: 0 },
        rgbaOutput: false,
      })
    : undefined;
  const shotConfig: Pass2ShotConfig = {
    width,
    height,
    fps: params.timeline.fps,
    paramsJson: states[0]!.pass2ParamsJson,
    ...(captureContexts ? { includeMetaJson: true } : {}),
    layered: {
      fps: params.timeline.fps,
      backgroundOrbs: params.shot.backgroundOrbs,
      ...(staticBg ? { staticBgRgb: staticBg } : {}),
      ...(baseBg ? { baseBgRgb: baseBg } : {}),
      ...(fastSingleParamsJson ? { fastSingleParamsJson } : {}),
      devices: states.map((st) => ({
        pass2ParamsJson: st.pass2ParamsJson,
        blurKeyframes: st.device.blurKeyframes,
        opacityKeyframes: st.device.opacityKeyframes,
        ...(st.device.screenDimKeyframes.length > 0 ? { screenDimKeyframes: st.device.screenDimKeyframes } : {}),
        ...(st.device.screenBlurKeyframes.length > 0 ? { screenBlurKeyframes: st.device.screenBlurKeyframes } : {}),
        ...(st.device.screenRedactRects.length > 0 ? { screenRedactRects: st.device.screenRedactRects } : {}),
        ...(st.device.screenScrimKeyframes.length > 0
          ? {
              screenScrimKeyframes: st.device.screenScrimKeyframes,
              screenScrimRgb: st.device.screenScrimRgb,
            }
          : {}),
      })),
    },
  };
  const workers: Worker[] = params.persistentPool ? params.persistentPool.workers.slice(0, poolSize) : [];
  const workerLastScreenIds = Array.from({ length: poolSize }, () => new Array<number>(states.length).fill(-2));
  const currentScreenIds = new Array<number>(states.length).fill(-1);
  const lastScreenRefs: Array<Buffer | undefined> = new Array<Buffer | undefined>(states.length).fill(undefined);
  const readyFrames = new Map<number, { frameRgb: Uint8Array; layerMetaJsons?: string[] }>();
  const dispatchedScreens = params.captureScreenContexts && params.inlineStep3
    ? new Map<number, Array<Buffer | undefined>>()
    : null;
  const sidecarTracks: CachedDeviceScreenTrack[] | null = needSidecar
    ? states.map((st) => ({
        deviceId: st.device.id,
        screenDecodeW: st.screenDecodeW,
        screenDecodeH: st.screenDecodeH,
        frames: [],
      }))
    : null;
  let inFlight = 0;
  let workerErr: Error | null = null;
  let wakeResolve: (() => void) | null = null;
  const notify = (): void => {
    const fn = wakeResolve;
    wakeResolve = null;
    if (fn) fn();
  };
  const waitWake = (): Promise<void> =>
    new Promise((resolve) => {
      wakeResolve = resolve;
    });

  const t0 = performance.now();
  try {
    if (params.persistentPool) {
      params.persistentPool.setFrameHandler((msg) => {
        inFlight -= 1;
        if (!msg.ok) {
          workerErr = new Error(msg.error);
        } else {
          readyFrames.set(msg.localFrame, {
            frameRgb: msg.frameRgb,
            ...(msg.layerMetaJsons !== undefined ? { layerMetaJsons: msg.layerMetaJsons } : {}),
          });
        }
        notify();
      });
      params.persistentPool.setErrorHandler((err) => {
        workerErr = err;
        notify();
      });
      const cfgMsg: Pass2WorkerMessage = { type: "configure_shot", config: shotConfig };
      for (const w of workers) {
        w.postMessage(cfgMsg);
      }
      params.persistentPool.releaseUnused(poolSize);
    } else {
      const initData: Pass2WorkerInitData = {
        cacheDir: params.cache.directory,
        ...shotConfig,
      };
      for (let i = 0; i < poolSize; i++) {
        const w = new Worker(workerScriptUrl, { workerData: initData });
        w.on("message", (msg: Pass2WorkerResult | Pass2WorkerError) => {
          inFlight -= 1;
          if (!msg.ok) {
            workerErr = new Error(msg.error);
          } else {
            readyFrames.set(msg.localFrame, {
              frameRgb: msg.frameRgb,
              ...(msg.layerMetaJsons !== undefined ? { layerMetaJsons: msg.layerMetaJsons } : {}),
            });
          }
          notify();
        });
        w.on("error", (err) => {
          workerErr = err;
          notify();
        });
        workers.push(w);
      }
    }

    let nextDispatch = 0;
    let nextWrite = 0;
    while (nextWrite < totalFrames) {
      if (workerErr) throw workerErr;
      while (nextDispatch < totalFrames && inFlight < maxInFlight) {
        const wIdx = nextDispatch % poolSize;
        const layers: Pass2LayerFrameRef[] = [];
        for (let dIdx = 0; dIdx < states.length; dIdx++) {
          const st = states[dIdx]!;
          const nextFrame = await advanceScreenFrame(
            st.decoder,
            lastScreenRefs[dIdx],
            st.holdEndFrame,
            st.device.screenPatchRects.length > 0
              ? { width: st.screenDecodeW, height: st.screenDecodeH, rects: st.device.screenPatchRects }
              : undefined,
          );
          if (nextFrame !== lastScreenRefs[dIdx]) {
            lastScreenRefs[dIdx] = nextFrame;
            currentScreenIds[dIdx] = currentScreenIds[dIdx]! + 1;
          }
          const needScreen = workerLastScreenIds[wIdx]![dIdx] !== currentScreenIds[dIdx];
          workerLastScreenIds[wIdx]![dIdx] = currentScreenIds[dIdx]!;
          let pass1Frame: CachedPass1Frame | undefined;
          if (params.useMainThreadRamCache) {
            const loaded = await params.cache.get(st.step1Key, nextDispatch);
            if (!loaded) throw new Error(`Missing Step 1 cache entry for key=${st.step1Key} frame=${nextDispatch}`);
            pass1Frame = loaded.frame;
          }
          layers.push({
            step1Key: st.step1Key,
            ...(pass1Frame ? { pass1: pass1Frame } : {}),
            screenId: currentScreenIds[dIdx]!,
            ...(needScreen && lastScreenRefs[dIdx] ? { screenRgb: lastScreenRefs[dIdx]! } : {}),
            screenW: st.screenDecodeW,
            screenH: st.screenDecodeH,
          });
        }
        if (dispatchedScreens) {
          dispatchedScreens.set(nextDispatch, [...lastScreenRefs]);
        }
        const msg: Pass2WorkerMessage = { type: "layered_frame", localFrame: nextDispatch, layers };
        workers[wIdx]!.postMessage(msg);
        inFlight += 1;
        nextDispatch += 1;
      }
      while (readyFrames.has(nextWrite)) {
        const ready = readyFrames.get(nextWrite)!;
        readyFrames.delete(nextWrite);
        let screenContexts: OverlayScreenContext[] | undefined;
        if (ready.layerMetaJsons && (dispatchedScreens || sidecarTracks)) {
          const rawScreens = dispatchedScreens ? dispatchedScreens.get(nextWrite) : undefined;
          if (dispatchedScreens) dispatchedScreens.delete(nextWrite);
          const ctxs = states.map((st, dIdx) =>
            extractOverlayScreenContextFromMeta(
              st.device.id,
              ready.layerMetaJsons![dIdx] ?? "",
              rawScreens?.[dIdx],
              st.screenDecodeW,
              st.screenDecodeH,
            ),
          );
          if (sidecarTracks) {
            for (let dIdx = 0; dIdx < ctxs.length; dIdx++) {
              const ctx = ctxs[dIdx]!;
              sidecarTracks[dIdx]!.frames.push({
                visible: ctx.visible,
                h: [...ctx.homographyPxToUv],
                ...(ctx.screenToPxClip ? { m: [...ctx.screenToPxClip] } : {}),
                ...(ctx.normalPxClip ? { n: [...ctx.normalPxClip] } : {}),
              });
            }
          }
          if (dispatchedScreens) {
            screenContexts = ctxs;
          }
        }
        await emitShotFrame(params, nextWrite, ready.frameRgb, screenContexts, true);
        nextWrite += 1;
      }
      if (nextWrite < totalFrames && !readyFrames.has(nextWrite)) {
        if (workerErr) throw workerErr;
        if (inFlight >= maxInFlight || nextDispatch >= totalFrames) {
          await waitWake();
        }
      }
    }
    if (sidecarTracks && params.recordSidecarShot) {
      params.recordSidecarShot(sidecarTracks);
    }
    return { readMs: 0, compositeMs: performance.now() - t0 };
  } finally {
    if (usePersistent && params.persistentPool) {
      params.persistentPool.setFrameHandler(() => {});
      params.persistentPool.setErrorHandler(() => {});
    } else {
      const shutdownMsg: Pass2WorkerMessage = { type: "shutdown" };
      for (const w of workers) {
        try {
          w.postMessage(shutdownMsg);
        } catch {
          // Ignore already-closed worker ports.
        }
      }
      await Promise.all(workers.map((w) => w.terminate()));
    }
  }
}

async function encodeShotStep2Frames(params: EncodeShotStep2Params): Promise<{ readMs: number; compositeMs: number }> {
  if (params.shot.kind === "footage") {
    return encodeFootageShotFrames(params);
  }
  const { width, height } = params.timeline.resolution;
  const bgRgb = params.shot.background.type === "image"
    ? await decodeBackgroundImageRgb24({ imagePath: params.shot.background.path, width, height, blur: params.shot.background.blur })
    : undefined;
  if (params.shot.kind === "graphic" || params.shot.devices.length === 0) return encodeGraphicShotFrames(params, bgRgb);
  if (!params.wasm) {
    throw new Error(`WASM bindings unavailable for device shot "${params.shot.id}"`);
  }
  const wasm = params.wasm;
  const orbsDrift = shotOrbsHaveDrift(params.shot);
  const hasStaticOrbsOnly =
    params.shot.devices.length === 1 &&
    !orbsDrift &&
    params.shot.backgroundOrbs.length > 0 &&
    params.shot.background.type !== "transparent" &&
    params.shot.devices[0]!.blurKeyframes.length === 0 &&
    params.shot.devices[0]!.opacityKeyframes.length === 0;
  const effectiveBgRgb = hasStaticOrbsOnly
    ? Buffer.from(renderBackgroundFrameRgb24(params.shot.background, width, height, params.shot.backgroundOrbs, 0, bgRgb))
    : bgRgb;
  const layered = hasStaticOrbsOnly ? false : shotNeedsLayeredComposite(params.shot);
  const primaryDev = params.shot.devices[0]!;
  const primaryMotion = primaryDev.motion;
  const hasAnimatedScreenFx =
    primaryDev.screenDimKeyframes.length > 0 ||
    primaryDev.screenBlurKeyframes.length > 0 ||
    primaryDev.screenScrimKeyframes.length > 0;
  const held =
    !layered &&
    !hasAnimatedScreenFx &&
    params.shot.devices.length === 1 &&
    primaryDev.motionPreset === "gentle_float" &&
    !primaryMotion.keyframes?.length &&
    primaryMotion.floatAmplitude === 0 &&
    primaryMotion.yawStartDeg === primaryMotion.yawEndDeg &&
    (!primaryDev.screenSegment || /\.(png|webp|jpe?g)$/i.test(primaryDev.screenSegment.path));
  const canUseWorkers =
    Boolean(wasm.VideoCompositor) &&
    params.runtime.workerCount > 1 &&
    params.shot.frameCount >= 4 &&
    params.runtime.maxCacheDiskBytes > 0;
  const useParallelFast = !held && !layered && canUseWorkers;
  const useParallelLayered = layered && canUseWorkers;
  const states = buildDeviceStreamStates(
    params,
    layered,
    effectiveBgRgb,
    !useParallelFast && !useParallelLayered,
    hasStaticOrbsOnly ? { type: "image", dim: 0, vignette: 0 } : undefined,
  );
  const staticBg = layered && !orbsDrift
    ? renderBackgroundFrameRgb24(params.shot.background, width, height, params.shot.backgroundOrbs, 0, bgRgb)
    : undefined;
  const baseBg = layered && orbsDrift
    ? renderGraphicBackgroundRgb24(params.shot.background, width, height, bgRgb)
    : undefined;
  let readMs = 0;
  let compositeMs = 0;
  try {
    if (held) {
      const state = states[0]!;
      const start = performance.now();
      const loaded = await params.cache.get(state.step1Key, 0);
      if (!loaded) throw new Error(`Missing Step 1 cache entry for ${state.step1Key}`);
      readMs = performance.now() - start;
      let rgb: Uint8Array | undefined;
      const sidecarFrames: Array<{ visible: boolean; h: number[]; m?: number[]; n?: number[] }> | null = params.recordSidecarShot ? [] : null;
      for (let lf = 0; lf < params.shot.frameCount; lf++) {
        const prev = state.lastScreenFrame;
        const next = await advanceScreenFrame(
          state.decoder,
          prev,
          state.holdEndFrame,
          state.device.screenPatchRects.length > 0
            ? { width: state.screenDecodeW, height: state.screenDecodeH, rects: state.device.screenPatchRects }
            : undefined,
        );
        state.lastScreenFrame = next;
        if (!rgb || (prev !== next && !(prev && next && prev.equals(next)))) {
          rgb = compositeDeviceViaState(wasm, state, loaded.frame, lf, params.timeline.fps, effectiveBgRgb);
        }
        let screenContexts: OverlayScreenContext[] | undefined;
        if (params.captureScreenContexts || sidecarFrames) {
          const ctx = extractOverlayScreenContextFromMeta(
            state.device.id,
            loaded.frame.metaJson,
            state.lastScreenFrame,
            state.screenDecodeW,
            state.screenDecodeH,
          );
          if (sidecarFrames) {
            sidecarFrames.push({
              visible: ctx.visible,
              h: [...ctx.homographyPxToUv],
              ...(ctx.screenToPxClip ? { m: [...ctx.screenToPxClip] } : {}),
              ...(ctx.normalPxClip ? { n: [...ctx.normalPxClip] } : {}),
            });
          }
          if (params.captureScreenContexts) {
            screenContexts = [ctx];
          }
        }
        await emitShotFrame(params, lf, rgb, screenContexts);
      }
      if (sidecarFrames && params.recordSidecarShot) {
        params.recordSidecarShot([
          {
            deviceId: state.device.id,
            screenDecodeW: state.screenDecodeW,
            screenDecodeH: state.screenDecodeH,
            frames: sidecarFrames,
          },
        ]);
      }
      return { readMs, compositeMs: performance.now() - start - readMs };
    }
    if (useParallelFast) {
      return await encodeSingleFastShotParallel(params, states[0]!, effectiveBgRgb);
    }
    if (useParallelLayered) {
      return await encodeLayeredShotParallel(params, states, staticBg, baseBg);
    }
    const wantCtx = Boolean(params.captureScreenContexts || params.recordSidecarShot);
    const sidecarTracks: CachedDeviceScreenTrack[] | null = params.recordSidecarShot
      ? states.map((st) => ({
          deviceId: st.device.id,
          screenDecodeW: st.screenDecodeW,
          screenDecodeH: st.screenDecodeH,
          frames: [],
        }))
      : null;
    for (let lf = 0; lf < params.shot.frameCount; lf++) {
      const tP2 = performance.now();
      const frameOut = layered
        ? await compositeLayeredShotFrame({
            wasm,
            cache: params.cache,
            shot: params.shot,
            states,
            localFrame: lf,
            fps: params.timeline.fps,
            width,
            height,
            staticBg: staticBg ?? null,
            baseBg: baseBg ?? null,
            ...(bgRgb ? { bgRgb } : {}),
            ...(wantCtx ? { captureScreenContexts: true } : {}),
          })
        : await compositeSingleFastShotFrame(
            wasm,
            params.cache,
            states[0]!,
            lf,
            params.timeline.fps,
            effectiveBgRgb,
            wantCtx,
          );
      readMs += frameOut.readMs;
      if (sidecarTracks && frameOut.screenContexts) {
        for (let dIdx = 0; dIdx < frameOut.screenContexts.length; dIdx++) {
          const ctx = frameOut.screenContexts[dIdx]!;
          sidecarTracks[dIdx]!.frames.push({
            visible: ctx.visible,
            h: [...ctx.homographyPxToUv],
            ...(ctx.screenToPxClip ? { m: [...ctx.screenToPxClip] } : {}),
            ...(ctx.normalPxClip ? { n: [...ctx.normalPxClip] } : {}),
          });
        }
      }
      await emitShotFrame(params, lf, frameOut.frameRgb, params.captureScreenContexts ? frameOut.screenContexts : undefined, true);
      compositeMs += performance.now() - tP2;
    }
    if (sidecarTracks && params.recordSidecarShot) {
      params.recordSidecarShot(sidecarTracks);
    }
  } finally {
    for (const st of states) {
      st.compositor?.free();
      if (st.decoder) await st.decoder.close();
    }
  }
  return { readMs, compositeMs };
}

interface Step2PipelineParams {
  wasm: WasmModuleBindings | null;
  timeline: NormalizedTimeline;
  shotDeviceStep1Keys: string[][];
  cache: Pass1Cache;
  useMainThreadRamCache?: boolean;
  step2Cache: Step2Cache;
  step2CacheKey?: string;
  mediaInfoByPath: Map<string, MediaInfo>;
  modelAssetsById: Map<string, LoadedModelAssets>;
  audioSeg?: ScreenSegmentConfig;
  footageAudioSources: FootageAudioSource[];
  overlaySession?: OverlaySession;
  shotDeviceBounds?: readonly ShotDeviceBoundsWindow[];
  shotDeviceBoundsByShot?: ReadonlyMap<number, { deviceBbox: BboxRect; screenBbox?: BboxRect }>;
  captureScreenContexts?: boolean;
  outputPath: string;
  runtime: RuntimeConfig;
  warnings: string[];
}

async function finalizeStep2Output(params: {
  step2Cache: Step2Cache;
  tempStep2Path: string;
  step2CacheKey: string;
  outputPath: string;
  timeline: NormalizedTimeline;
  runtime: RuntimeConfig;
  audioSeg?: ScreenSegmentConfig;
  footageAudioSources: FootageAudioSource[];
  screenContextSidecar?: Step2ContextSidecar;
  warnings: string[];
}): Promise<{ remuxMs: number; step3Ms: number; step3Applied: boolean }> {
  const committedPath = await params.step2Cache.commitTemp(params.tempStep2Path, params.step2CacheKey);
  if (hasStep3Work(params.timeline) || params.footageAudioSources.length > 0) {
    const step3Res = await runStep3FromStep2File({
      step2VideoPath: committedPath,
      outputPath: params.outputPath,
      timeline: params.timeline,
      ...(params.audioSeg ? { clipAudioSource: { path: params.audioSeg.path, startSec: params.audioSeg.startSec } } : {}),
      ...(params.footageAudioSources.length > 0 ? { footageAudioSources: params.footageAudioSources } : {}),
      ...(params.screenContextSidecar ? { screenContextSidecar: params.screenContextSidecar } : {}),
      onWarning: (msg) => params.warnings.push(msg),
      runtime: params.runtime,
    });
    return { remuxMs: 0, step3Ms: step3Res.step3Ms, step3Applied: step3Res.step3Applied };
  }
  const tRemux = performance.now();
  await remuxStep2Video({
    step2VideoPath: committedPath,
    outputPath: params.outputPath,
    ...(params.audioSeg ? { audioSourcePath: params.audioSeg.path, audioStartSec: params.audioSeg.startSec } : {}),
  });
  return { remuxMs: performance.now() - tRemux, step3Ms: 0, step3Applied: false };
}

async function openStep2OrInlineEncoder(
  params: Step2PipelineParams,
  tempStep2Path?: string,
): Promise<{ encoder: VideoEncoderPipe; cacheTeeEncoder?: VideoEncoderPipe; useInlineStep3: boolean }> {
  const needsStep3 =
    hasStep3Work(params.timeline) || params.footageAudioSources.length > 0 || Boolean(params.overlaySession);
  const teeToStep2Cache = Boolean(tempStep2Path) && needsStep3;
  const cachingOnlyStep2 = Boolean(tempStep2Path) && !needsStep3;
  const useInlineStep3 = teeToStep2Cache || (!tempStep2Path && needsStep3);
  const loudnormMeasured =
    useInlineStep3 && params.timeline.audio?.normalizeLoudness
      ? await measureAudioLoudnormPass1({
          outputDurationSec: params.timeline.outputDurationSec,
          ...(params.audioSeg ? { clipAudioSource: { path: params.audioSeg.path, startSec: params.audioSeg.startSec } } : {}),
          ...(params.timeline.audio ? { audioConfig: params.timeline.audio } : {}),
          ...(params.footageAudioSources.length > 0 ? { footageAudioSources: params.footageAudioSources } : {}),
          onWarning: (msg) => params.warnings.push(msg),
        })
      : null;
  const inlineAudio = useInlineStep3
    ? buildAudioFilterGraph({
        outputDurationSec: params.timeline.outputDurationSec,
        ...(params.audioSeg ? { clipAudioSource: { path: params.audioSeg.path, startSec: params.audioSeg.startSec } } : {}),
        ...(params.timeline.audio ? { audioConfig: params.timeline.audio } : {}),
        ...(params.footageAudioSources.length > 0 ? { footageAudioSources: params.footageAudioSources } : {}),
        ...(loudnormMeasured ? { loudnormMeasured } : {}),
        baseInputIndex: 1,
      })
    : null;
  const encoder = openVideoEncodePipe({
    outputPath: cachingOnlyStep2 ? tempStep2Path! : params.outputPath,
    width: params.timeline.resolution.width,
    height: params.timeline.resolution.height,
    fps: params.timeline.fps,
    crf: cachingOnlyStep2 ? params.runtime.step2CacheCrf : params.runtime.videoCrf,
    preset: params.runtime.videoPreset,
    ...(inlineAudio?.mapAudioLabel
      ? { extraAudioInputArgs: inlineAudio.inputArgs, audioFilterParts: inlineAudio.filterParts, audioMapLabel: inlineAudio.mapAudioLabel }
      : !cachingOnlyStep2 && !useInlineStep3 && params.audioSeg
        ? { audioSourcePath: params.audioSeg.path, audioStartSec: params.audioSeg.startSec }
        : {}),
  });
  const cacheTeeEncoder = teeToStep2Cache
    ? openVideoEncodePipe({
        outputPath: tempStep2Path!,
        width: params.timeline.resolution.width,
        height: params.timeline.resolution.height,
        fps: params.timeline.fps,
        crf: params.runtime.step2CacheCrf,
        preset: params.runtime.videoPreset,
      })
    : undefined;
  return { encoder, ...(cacheTeeEncoder ? { cacheTeeEncoder } : {}), useInlineStep3 };
}

async function runStep2EncodePipeline(
  params: Step2PipelineParams,
): Promise<{ extraPass1ReadMs: number; pass2AndEncodeMs: number; step3Ms: number; step3Applied: boolean }> {
  await mkdir(path.dirname(path.resolve(params.outputPath)), { recursive: true });
  let tempStep2Path: string | undefined;
  if (params.step2CacheKey) {
    await params.step2Cache.ensureDir();
    tempStep2Path = params.step2Cache.tempPathFor(params.step2CacheKey);
  }
  let encoder: VideoEncoderPipe | undefined;
  let cacheTeeEncoder: VideoEncoderPipe | undefined;
  let persistentPool: PersistentPass2WorkerPool | undefined;
  let sidecarWritten = false;
  let step2Committed = false;
  const sidecarShots: Step2ContextSidecar["shots"] = [];
  let extraPass1ReadMs = 0;
  let pass2AndEncodeMs = 0;
  let step3Ms = 0;
  let step3Applied = false;
  try {
    const opened = await openStep2OrInlineEncoder(params, tempStep2Path);
    encoder = opened.encoder;
    cacheTeeEncoder = opened.cacheTeeEncoder;
    step3Applied = opened.useInlineStep3;
    const inlineStep3 = opened.useInlineStep3
      ? await createInlineStep3Compositor({
          timeline: params.timeline,
          encoder,
          ...(params.overlaySession ? { overlaySession: params.overlaySession } : {}),
          ...(params.shotDeviceBounds && params.shotDeviceBounds.length > 0
            ? { shotDeviceBounds: params.shotDeviceBounds }
            : {}),
        })
      : undefined;
    const shouldCreatePersistentPool =
      Boolean(params.wasm?.VideoCompositor) &&
      params.runtime.workerCount > 1 &&
      params.runtime.maxCacheDiskBytes > 0 &&
      params.timeline.shots.some((s) => s.kind === "device" && s.devices.length > 0 && s.frameCount >= 4);
    const poolSize = shouldCreatePersistentPool
      ? Math.max(2, Math.min(params.runtime.workerCount, 8))
      : 0;
    persistentPool = shouldCreatePersistentPool
      ? createPersistentPass2WorkerPool(params.cache.directory, poolSize, params.runtime.maxCacheRamBytes)
      : undefined;
    for (let sIdx = 0; sIdx < params.timeline.shots.length; sIdx++) {
      const shot = params.timeline.shots[sIdx]!;
      const shotTiming = await encodeShotStep2Frames({
        wasm: params.wasm,
        timeline: params.timeline,
        shot,
        deviceStep1Keys: params.shotDeviceStep1Keys[sIdx]!,
        cache: params.cache,
        ...(params.useMainThreadRamCache ? { useMainThreadRamCache: true } : {}),
        mediaInfoByPath: params.mediaInfoByPath,
        modelAssetsById: params.modelAssetsById,
        runtime: params.runtime,
        encoder,
        ...(cacheTeeEncoder ? { cacheTeeEncoder } : {}),
        ...(inlineStep3 ? { inlineStep3 } : {}),
        ...(params.captureScreenContexts ? { captureScreenContexts: true } : {}),
        ...(params.step2CacheKey && shot.kind === "device"
          ? {
              recordSidecarShot: (devices: CachedDeviceScreenTrack[]) => {
                sidecarShots.push({ shotIndex: shot.shotIndex, devices });
              },
            }
          : {}),
        ...(persistentPool ? { persistentPool } : {}),
      });
      extraPass1ReadMs += shotTiming.readMs;
      pass2AndEncodeMs += shotTiming.compositeMs;
    }
    if (inlineStep3 && inlineStep3.outputFramesWritten !== params.timeline.outputTotalFrames) {
      throw new Error(
        `Inline Step 3 output frame count mismatch: wrote ${inlineStep3.outputFramesWritten}, expected ${params.timeline.outputTotalFrames}`,
      );
    }
    const mergedSidecarShots: Step2ContextSidecar["shots"] = sidecarShots.map((s) => {
      const b = params.shotDeviceBoundsByShot?.get(s.shotIndex);
      return b
        ? {
            ...s,
            deviceBbox: b.deviceBbox,
            ...(b.screenBbox ? { screenBbox: b.screenBbox } : {}),
          }
        : s;
    });
    const sidecarPayload: Step2ContextSidecar | undefined =
      mergedSidecarShots.length > 0 ? { v: 2, shots: mergedSidecarShots } : undefined;
    if (cacheTeeEncoder) {
      await Promise.all([encoder.finish(), cacheTeeEncoder.finish()]);
      if (tempStep2Path && params.step2CacheKey) {
        if (sidecarPayload) {
          await params.step2Cache.writeCtxSidecar(params.step2CacheKey, sidecarPayload);
          sidecarWritten = true;
        }
        await params.step2Cache.commitTemp(tempStep2Path, params.step2CacheKey);
        step2Committed = true;
      }
    } else {
      await encoder.finish();
      if (tempStep2Path && params.step2CacheKey) {
        if (sidecarPayload) {
          await params.step2Cache.writeCtxSidecar(params.step2CacheKey, sidecarPayload);
          sidecarWritten = true;
        }
        const fin = await finalizeStep2Output({
          step2Cache: params.step2Cache,
          tempStep2Path,
          step2CacheKey: params.step2CacheKey,
          outputPath: params.outputPath,
          timeline: params.timeline,
          runtime: params.runtime,
          ...(params.audioSeg ? { audioSeg: params.audioSeg } : {}),
          footageAudioSources: params.footageAudioSources,
          ...(sidecarPayload ? { screenContextSidecar: sidecarPayload } : {}),
          warnings: params.warnings,
        });
        step2Committed = true;
        pass2AndEncodeMs += fin.remuxMs;
        step3Ms = fin.step3Ms;
        step3Applied = fin.step3Applied;
      }
    }
  } catch (err) {
    await Promise.allSettled([
      ...(encoder ? [encoder.abort()] : []),
      ...(cacheTeeEncoder ? [cacheTeeEncoder.abort()] : []),
    ]);
    if (tempStep2Path && !step2Committed) {
      await rm(tempStep2Path, { force: true });
    }
    if (sidecarWritten && !step2Committed && params.step2CacheKey) {
      await rm(params.step2Cache.ctxPathFor(params.step2CacheKey), { force: true });
    }
    throw err;
  } finally {
    if (persistentPool) {
      await persistentPool.terminate();
    }
  }
  return { extraPass1ReadMs, pass2AndEncodeMs, step3Ms, step3Applied };
}

interface Step2HitParams {
  step2Cache: Step2Cache;
  step2CacheKey?: string;
  shotStep1Keys: string[];
  primaryCacheKey: string;
  timeline: NormalizedTimeline;
  runtime: RuntimeConfig;
  draftMode: boolean;
  outputPath: string;
  screenProbe: ScreenProbeResult;
  wallStart: number;
  warnings: string[];
}

async function tryServeStep2CacheHit(params: Step2HitParams): Promise<RenderVideoResult | null> {
  if (!params.step2CacheKey) return null;
  const cachedStep2Path = await params.step2Cache.get(params.step2CacheKey);
  if (!cachedStep2Path) return null;
  const needsScreenCtx = hasScreenAwareOverlays(params.timeline);
  const loadedSidecar = await params.step2Cache.getCtxSidecar(params.step2CacheKey);
  if (needsScreenCtx && !loadedSidecar) return null;
  const screenContextSidecar: Step2ContextSidecar | undefined = loadedSidecar ?? undefined;
  await mkdir(path.dirname(path.resolve(params.outputPath)), { recursive: true });
  let pass2AndEncodeMs = 0;
  let step3Ms = 0;
  let step3Applied = false;
  if (hasStep3Work(params.timeline) || params.screenProbe.footageAudioSources.length > 0) {
    const step3Res = await runStep3FromStep2File({
      step2VideoPath: cachedStep2Path,
      outputPath: params.outputPath,
      timeline: params.timeline,
      ...(params.screenProbe.audioSeg ? { clipAudioSource: { path: params.screenProbe.audioSeg.path, startSec: params.screenProbe.audioSeg.startSec } } : {}),
      ...(params.screenProbe.footageAudioSources.length > 0 ? { footageAudioSources: params.screenProbe.footageAudioSources } : {}),
      ...(screenContextSidecar ? { screenContextSidecar } : {}),
      mediaInfoByPath: params.screenProbe.mediaInfoByPath,
      applyScreenPatchRects: applyScreenPatchRectsRgb24,
      onWarning: (msg) => params.warnings.push(msg),
      runtime: params.runtime,
    });
    step3Ms = step3Res.step3Ms;
    step3Applied = step3Res.step3Applied;
  } else {
    const tRemux = performance.now();
    await remuxStep2Video({
      step2VideoPath: cachedStep2Path,
      outputPath: params.outputPath,
      ...(params.screenProbe.audioSeg ? { audioSourcePath: params.screenProbe.audioSeg.path, audioStartSec: params.screenProbe.audioSeg.startSec } : {}),
    });
    pass2AndEncodeMs = performance.now() - tRemux;
  }
  await params.step2Cache.touchAndEnforceBudget(params.step2CacheKey, new Set(params.shotStep1Keys));
  return {
    outputPath: params.outputPath, cacheKey: params.primaryCacheKey, step2CacheKey: params.step2CacheKey, step2CacheHit: true,
    step3Applied, draftMode: params.draftMode, shotCount: params.timeline.shots.length, totalFrames: params.timeline.totalFrames,
    outputTotalFrames: params.timeline.outputTotalFrames, workerCountUsed: 1, pass1RenderedFrames: 0, pass1CacheHitsRam: 0,
    pass1CacheHitsDisk: 0, totalWallMs: performance.now() - params.wallStart, pass1Ms: 0, pass2AndEncodeMs, step3Ms,
    ...(params.screenProbe.inputMediaInfo ? { inputMediaInfo: params.screenProbe.inputMediaInfo } : {}),
    warnings: params.warnings,
  };
}

function buildRenderVideoResult(params: {
  outputPath: string;
  primaryCacheKey: string;
  step2CacheKey?: string;
  draftMode: boolean;
  timeline: NormalizedTimeline;
  step1Stats: { workerCountUsed: number; pass1RenderedFrames: number; pass1CacheHitsRam: number; pass1CacheHitsDisk: number; pass1Ms: number };
  step2Timing: { extraPass1ReadMs: number; pass2AndEncodeMs: number; step3Ms: number; step3Applied: boolean };
  wallStart: number;
  inputMediaInfo?: MediaInfo;
  warnings: string[];
}): RenderVideoResult {
  return {
    outputPath: params.outputPath, cacheKey: params.primaryCacheKey,
    ...(params.step2CacheKey ? { step2CacheKey: params.step2CacheKey } : {}),
    step2CacheHit: false, step3Applied: params.step2Timing.step3Applied, draftMode: params.draftMode,
    shotCount: params.timeline.shots.length, totalFrames: params.timeline.totalFrames, outputTotalFrames: params.timeline.outputTotalFrames,
    workerCountUsed: params.step1Stats.workerCountUsed, pass1RenderedFrames: params.step1Stats.pass1RenderedFrames,
    pass1CacheHitsRam: params.step1Stats.pass1CacheHitsRam, pass1CacheHitsDisk: params.step1Stats.pass1CacheHitsDisk,
    totalWallMs: performance.now() - params.wallStart, pass1Ms: params.step1Stats.pass1Ms + params.step2Timing.extraPass1ReadMs,
    pass2AndEncodeMs: params.step2Timing.pass2AndEncodeMs, step3Ms: params.step2Timing.step3Ms,
    ...(params.inputMediaInfo ? { inputMediaInfo: params.inputMediaInfo } : {}),
    warnings: params.warnings,
  };
}

export async function renderVideo(options: RenderVideoOptions): Promise<RenderVideoResult> {
  const wallStart = performance.now();
  const draftMode = Boolean(options.draft);
  const { timeline, runtime } = applyDraftTransform(normalizeScene(options.scene), resolveRuntimeConfig(options.runtime), draftMode);
  const warnings: string[] = [];
  await Promise.all([validateSceneAudioInputs(timeline), validateOverlayAssets(timeline.overlays)]);
  const deviceShots = timeline.shots.filter((shot) => shot.kind === "device" && shot.devices.length > 0);
  const hasDeviceShot = deviceShots.length > 0;
  const [modelAssetsById, hdrMap, bgImageHashes, screenProbe] = await Promise.all([
    hasDeviceShot ? loadModelAssetsForShots(timeline.deviceId, deviceShots) : Promise.resolve(new Map<string, LoadedModelAssets>()),
    hasDeviceShot ? loadHdrAssetsForShots(deviceShots) : Promise.resolve(new Map<string, LoadedHdrAsset>()),
    fingerprintBackgroundImages(timeline),
    probeScreenClips(timeline, warnings),
  ]);
  const effectiveCacheDir = options.cache ? options.cache.directory : (options.cacheDir ?? runtime.cacheDir);
  const cache = options.cache ?? new Pass1Cache(effectiveCacheDir, runtime.maxCacheRamBytes, runtime.maxCacheDiskBytes);
  const step2Cache = new Step2Cache(effectiveCacheDir, runtime.maxCacheDiskBytes);
  const { shotDeviceStep1Keys, flatStep1Keys, primaryCacheKey } = computeTimelineStep1Keys(options.scene, timeline, modelAssetsById, hdrMap, runtime, draftMode);
  const screenAwareOverlays = hasScreenAwareOverlays(timeline);
  const captureScreenContexts = screenAwareOverlays || Boolean(options.overlaySession);
  const useStep2Cache =
    !options.overlaySession &&
    resolveStep2CacheEnabled(timeline, runtime, options.runtime?.enableStep2Cache);
  const step2CacheKey = useStep2Cache
    ? computeStep2CacheKey({
        step1Keys: flatStep1Keys,
        timeline,
        screenClipHashes: screenProbe.screenClipHashes,
        bgImageHashes,
        footageHashes: screenProbe.footageHashes,
        runtime,
      })
    : undefined;

  const hitResult = await tryServeStep2CacheHit({
    step2Cache, ...(step2CacheKey ? { step2CacheKey } : {}), shotStep1Keys: flatStep1Keys, primaryCacheKey, timeline, runtime, draftMode, outputPath: options.outputPath, screenProbe, wallStart, warnings,
  });
  if (hitResult) return hitResult;

  await validateAllBackgroundImages(timeline);
  const wasm = hasDeviceShot ? loadWasmBindings() : null;
  const step1Stats = await runStep1Phase({ wasm, timeline, shotDeviceStep1Keys, modelAssetsById, hdrMap, cache, effectiveCacheDir, runtime });
  const shotDeviceBoundsInfo =
    hasDeviceShot && (timeline.overlays.length > 0 || Boolean(step2CacheKey))
      ? await readShotDeviceBoundsFromPass1Cache({ timeline, shotDeviceStep1Keys, cache })
      : { windows: [], byShotIndex: new Map<number, { deviceBbox: BboxRect; screenBbox?: BboxRect }>() };
  const step2Timing = await runStep2EncodePipeline({
    wasm,
    timeline,
    shotDeviceStep1Keys,
    cache,
    ...(options.cache ? { useMainThreadRamCache: true } : {}),
    step2Cache,
    ...(step2CacheKey ? { step2CacheKey } : {}),
    mediaInfoByPath: screenProbe.mediaInfoByPath,
    modelAssetsById,
    ...(screenProbe.audioSeg ? { audioSeg: screenProbe.audioSeg } : {}),
    footageAudioSources: screenProbe.footageAudioSources,
    ...(options.overlaySession ? { overlaySession: options.overlaySession } : {}),
    ...(shotDeviceBoundsInfo.windows.length > 0
      ? {
          shotDeviceBounds: shotDeviceBoundsInfo.windows,
          shotDeviceBoundsByShot: shotDeviceBoundsInfo.byShotIndex,
        }
      : {}),
    ...(captureScreenContexts ? { captureScreenContexts: true } : {}),
    outputPath: options.outputPath,
    runtime,
    warnings,
  });
  await step2Cache.touchAndEnforceBudget(step2CacheKey, new Set(flatStep1Keys));
  return buildRenderVideoResult({
    outputPath: options.outputPath, primaryCacheKey, ...(step2CacheKey ? { step2CacheKey } : {}), draftMode, timeline, step1Stats, step2Timing, wallStart,
    ...(screenProbe.inputMediaInfo ? { inputMediaInfo: screenProbe.inputMediaInfo } : {}), warnings,
  });
}
