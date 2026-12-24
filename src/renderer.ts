import { mkdir, readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { Worker } from "node:worker_threads";
import {
  computePass1CacheKey,
  Pass1Cache,
  sha256Hex,
  type CachedPass1Frame,
} from "./cache.js";
import { resolveRuntimeConfig, type RuntimeConfig } from "./config.js";
import {
  checkBinaryVersion,
  encodeRgbaToPng,
  inspectMedia,
  openScreenDecodePipe,
  openVideoEncodePipe,
  type DecodedFrameStream,
  type MediaInfo,
} from "./media.js";
import {
  DEFAULT_DEVICE_ID,
  deviceMetaSchema,
  validateScene,
  type DeviceMeta,
  type MotionKeyframe,
  type SceneConfig,
  type SceneConfigInput,
} from "./schema.js";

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

interface VideoCompositor {
  set_body(meta: string, rgba: Uint8Array, alpha: Uint8Array, spec: Uint8Array): void;
  update_screen(rgb: Uint8Array, width: number, height: number, row: number): void;
  render(): Uint8Array;
  free(): void;
}

interface WasmModuleBindings {
  VideoCompositor: new (params: string) => VideoCompositor;
  MockupSession: new (glbBytes: Uint8Array, hdrBytes?: Uint8Array) => WasmMockupSessionHandle;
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
}

let cachedWasmBindings: WasmModuleBindings | null = null;

function loadWasmBindings(): WasmModuleBindings {
  if (cachedWasmBindings) {
    return cachedWasmBindings;
  }
  const require = createRequire(import.meta.url);
  const wasmEntryPath = path.join(PACKAGE_ROOT, "pkg", "vita_mockup_wasm.js");
  const mod = require(wasmEntryPath) as Partial<WasmModuleBindings>;
  if (typeof mod.VideoCompositor !== "function" || typeof mod.MockupSession !== "function" || typeof mod.composite_pass2_frame !== "function") {
    throw new Error(`WASM module at ${wasmEntryPath} is missing expected exports`);
  }
  cachedWasmBindings = mod as WasmModuleBindings;
  return cachedWasmBindings;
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
  ffmpegVersion: string | null;
  ffprobeVersion: string | null;
  availableModels: string[];
  availableEnvPresets: string[];
  errors: string[];
}

/**
 * Lists all bundled 3D device models validated against `deviceMetaSchema`.
 */
export async function listDevices(): Promise<DeviceMeta[]> {
  const modelsDir = path.join(PACKAGE_ROOT, "assets", "models");
  const entries = await readdir(modelsDir);
  const metaFiles = entries.filter((f) => f.endsWith(".meta.json")).sort();
  const devices: DeviceMeta[] = [];
  for (const file of metaFiles) {
    const raw = JSON.parse(await readFile(path.join(modelsDir, file), "utf8")) as unknown;
    devices.push(deviceMetaSchema.parse(raw));
  }
  return devices;
}

/**
 * Lists all bundled studio HDRI environment presets (filenames without `.hdr`).
 */
export async function listEnvPresets(): Promise<string[]> {
  const envDir = path.join(PACKAGE_ROOT, "assets", "env");
  const entries = await readdir(envDir);
  return entries
    .filter((f) => f.endsWith(".hdr"))
    .map((f) => f.slice(0, -4))
    .sort();
}

/**
 * Verifies sandbox runtime readiness (Node, WASM SIMD, FFmpeg/FFprobe, models, HDRIs) before rendering.
 */
export async function preflight(deviceId = DEFAULT_DEVICE_ID): Promise<PreflightReport> {
  const errors: string[] = [];
  const wasmSimd = detectWasmSimdSupport();
  if (!wasmSimd) {
    errors.push("WASM SIMD v128 is not supported by this Node runtime");
  }

  let wasmLoaded = false;
  try {
    loadWasmBindings();
    wasmLoaded = true;
  } catch (err) {
    errors.push(`WASM bindings unavailable: ${err instanceof Error ? err.message : String(err)}`);
  }

  const [ffmpegVersion, ffprobeVersion] = await Promise.all([
    checkBinaryVersion("ffmpeg"),
    checkBinaryVersion("ffprobe"),
  ]);
  if (!ffmpegVersion) errors.push("ffmpeg binary not found in PATH");
  if (!ffprobeVersion) errors.push("ffprobe binary not found in PATH");

  let availableModels: string[] = [];
  try {
    const all = await listDevices();
    availableModels = all.map((d) => d.deviceId);
  } catch (err) {
    errors.push(`Failed to list device models: ${err instanceof Error ? err.message : String(err)}`);
  }

  let availableEnvPresets: string[] = [];
  try {
    availableEnvPresets = await listEnvPresets();
  } catch (err) {
    errors.push(`Failed to list env presets: ${err instanceof Error ? err.message : String(err)}`);
  }

  try {
    const metaPath = path.join(PACKAGE_ROOT, "assets", "models", `${deviceId}.meta.json`);
    const rawMeta = JSON.parse(await readFile(metaPath, "utf8")) as unknown;
    deviceMetaSchema.parse(rawMeta);
    await readFile(path.join(PACKAGE_ROOT, "assets", "models", `${deviceId}.glb`));
  } catch (err) {
    errors.push(`Device asset "${deviceId}" invalid or missing: ${err instanceof Error ? err.message : String(err)}`);
  }

  return {
    ok: errors.length === 0,
    nodeVersion: process.version,
    wasmSimd,
    wasmLoaded,
    ffmpegVersion,
    ffprobeVersion,
    availableModels,
    availableEnvPresets,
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
      return -(Math.cos(Math.PI * u) - 1) / 2;
  }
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

function evaluateKeyframesPose(
  keyframes: MotionKeyframe[],
  timeSec: number,
  floatAmplitude: number,
  shadowOffsetY?: number,
): FramePosePayload {
  const sorted = [...keyframes].sort((a, b) => a.timeSec - b.timeSec);
  const first = sorted[0]!;
  const last = sorted[sorted.length - 1]!;

  let k0 = first;
  let k1 = first;
  let segT = 0;

  if (timeSec <= first.timeSec) {
    k0 = first;
    k1 = first;
    segT = 0;
  } else if (timeSec >= last.timeSec) {
    k0 = last;
    k1 = last;
    segT = 1;
  } else {
    for (let i = 0; i < sorted.length - 1; i++) {
      const a = sorted[i]!;
      const b = sorted[i + 1]!;
      if (timeSec >= a.timeSec && timeSec <= b.timeSec) {
        k0 = a;
        k1 = b;
        const span = Math.max(1e-6, b.timeSec - a.timeSec);
        segT = applyEasing((timeSec - a.timeSec) / span, b.easing);
        break;
      }
    }
  }

  const devPos = lerp3(k0.devicePosition, k1.devicePosition, segT);
  const floatOffset = floatAmplitude !== 0 ? Math.sin(timeSec * Math.PI * 0.85) * floatAmplitude : 0;
  const posY = devPos[1] + floatOffset;

  const pose: FramePosePayload = {
    devicePosition: [devPos[0], posY, devPos[2]],
    deviceRotationDeg: lerp3(k0.deviceRotationDeg, k1.deviceRotationDeg, segT),
    deviceScale: lerp(k0.deviceScale, k1.deviceScale, segT),
    cameraPosition: lerp3(k0.cameraPosition, k1.cameraPosition, segT),
    cameraTarget: lerp3(k0.cameraTarget, k1.cameraTarget, segT),
    cameraFovDeg: lerp(k0.cameraFovDeg, k1.cameraFovDeg, segT),
    shadowScale: Math.max(0.45, 1.0 - posY * 5.0),
  };
  if (shadowOffsetY !== undefined) {
    pose.shadowOffsetY = shadowOffsetY;
  }
  return pose;
}

export function computeFramePose(scene: SceneConfig, frameIndex: number, totalFrames: number): FramePosePayload {
  const m = scene.motion;
  if (m.keyframes && m.keyframes.length >= 2) {
    const timeSec = frameIndex / scene.fps;
    return evaluateKeyframesPose(m.keyframes, timeSec, m.floatAmplitude, scene.shadow.offsetY);
  }

  const tLinear = totalFrames <= 1 ? 0 : frameIndex / (totalFrames - 1);
  const te = applyEasing(tLinear, m.easing);

  let yawDeg = m.yawStartDeg + (m.yawEndDeg - m.yawStartDeg) * te;
  let pitchDeg = m.pitchDeg;
  let rollDeg = m.rollDeg;
  let posY = 0;
  let camZ = m.cameraDistance;

  switch (m.archetype) {
    case "hero_reveal": {
      posY = Math.sin(tLinear * Math.PI * 2.0) * m.floatAmplitude;
      pitchDeg = m.pitchDeg * (1.0 - 0.35 * te);
      break;
    }
    case "gentle_float": {
      yawDeg = m.yawStartDeg + Math.sin(tLinear * Math.PI * 2.0) * (m.yawEndDeg - m.yawStartDeg) * 0.5;
      posY = Math.sin(tLinear * Math.PI * 2.0) * m.floatAmplitude;
      break;
    }
    case "turntable_360": {
      yawDeg = m.yawStartDeg + 360.0 * tLinear;
      break;
    }
    case "closeup_hold": {
      const zoom = tLinear < 0.45 ? applyEasing(tLinear / 0.45, m.easing) : 1.0;
      camZ = m.cameraDistance * (1.0 - 0.25 * zoom);
      posY = Math.sin(tLinear * Math.PI * 2.0) * m.floatAmplitude * 0.5;
      break;
    }
    case "keyframes": {
      break;
    }
  }

  const pose: FramePosePayload = {
    devicePosition: [0, posY, 0],
    deviceRotationDeg: [pitchDeg, yawDeg, rollDeg],
    deviceScale: 1.0,
    cameraPosition: [0, 0.045, camZ],
    cameraTarget: [0, -0.008, 0],
    cameraFovDeg: m.cameraFovDeg,
    shadowScale: 1.0 - posY * 6.0,
  };
  if (scene.shadow.offsetY !== undefined) {
    pose.shadowOffsetY = scene.shadow.offsetY;
  }
  return pose;
}

function toRustBackground(bg: SceneConfig["background"]): Record<string, unknown> {
  switch (bg.type) {
    case "transparent":
      return { type: "transparent" };
    case "solid":
      return { type: "solid", rgb: bg.rgb };
    case "linear_gradient":
      return { type: "linear_gradient", top_rgb: bg.topRgb, bottom_rgb: bg.bottomRgb };
  }
}

async function loadDeviceAssets(scene: SceneConfig): Promise<{
  modelPath: string;
  hdrPath: string;
  glbBytes: Uint8Array;
  hdrBytes: Uint8Array;
  meta: DeviceMeta;
}> {
  const modelPath = path.join(PACKAGE_ROOT, "assets", "models", `${scene.deviceId}.glb`);
  const metaPath = path.join(PACKAGE_ROOT, "assets", "models", `${scene.deviceId}.meta.json`);
  const hdrPath = path.join(PACKAGE_ROOT, "assets", "env", `${scene.lighting.envPreset}.hdr`);

  const [glbBuf, metaText, hdrBuf] = await Promise.all([
    readFile(modelPath),
    readFile(metaPath, "utf8"),
    readFile(hdrPath),
  ]);
  const meta = deviceMetaSchema.parse(JSON.parse(metaText) as unknown);
  return { modelPath, hdrPath, glbBytes: glbBuf, hdrBytes: hdrBuf, meta };
}

function resolveSpotIntensity(scene: SceneConfig): number {
  if (scene.lighting.spotIntensity !== undefined) {
    return scene.lighting.spotIntensity;
  }
  return scene.lighting.envPreset === "studio_bright" ? 0.1 : 0.32;
}

function buildPass1SetupJson(scene: SceneConfig, runtime: RuntimeConfig): string {
  return JSON.stringify({
    width: scene.resolution.width,
    height: scene.resolution.height,
    msaaSamples: runtime.msaaSamples,
    tileSize: runtime.tileSize,
    exposure: scene.lighting.exposure,
    toneMapping: scene.lighting.toneMapping,
    materialMode: scene.materialMode,
    shadowMode: scene.shadow.mode,
    shadowOpacity: scene.shadow.opacity,
    envIntensity: scene.lighting.envIntensity,
    envRotationDeg: scene.lighting.envRotationDeg,
    spotIntensity: resolveSpotIntensity(scene),
  });
}

async function renderMissingPass1InWorkers(params: {
  glbPath: string;
  hdrPath: string;
  cacheDir: string;
  cacheKey: string;
  setupJson: string;
  tasks: Array<{ frameIndex: number; poseJson: string }>;
  workerCount: number;
}): Promise<void> {
  const count = Math.min(params.workerCount, params.tasks.length);
  const buckets: Array<Array<{ frameIndex: number; poseJson: string }>> = Array.from(
    { length: count },
    () => [],
  );
  // Interleave frames round-robin across workers so heavy close-up angles balance evenly.
  for (let i = 0; i < params.tasks.length; i++) {
    buckets[i % count]!.push(params.tasks[i]!);
  }

  const workerScriptUrl = new URL("./pass1-worker.js", import.meta.url);
  const workers: Worker[] = [];

  try {
    await Promise.all(
      buckets.map(
        (bucket) =>
          new Promise<void>((resolve, reject) => {
            const worker = new Worker(workerScriptUrl, {
              workerData: {
                glbPath: params.glbPath,
                hdrPath: params.hdrPath,
                cacheDir: params.cacheDir,
                cacheKey: params.cacheKey,
                setupJson: params.setupJson,
                tasks: bucket,
              },
            });
            workers.push(worker);
            let settled = false;
            worker.on("message", (msg: { ok: boolean; error?: string }) => {
              if (settled) return;
              settled = true;
              if (msg.ok) resolve();
              else reject(new Error(`Pass 1 worker failed: ${msg.error ?? "unknown error"}`));
            });
            worker.on("error", (err) => {
              if (settled) return;
              settled = true;
              reject(err);
            });
            worker.on("exit", (code) => {
              if (!settled && code !== 0) {
                settled = true;
                reject(new Error(`Pass 1 worker exited unexpectedly with code ${code}`));
              }
            });
          }),
      ),
    );
  } finally {
    await Promise.all(workers.map((w) => w.terminate()));
  }
}

export interface RenderPreviewOptions {
  scene: SceneConfigInput;
  outputPath: string;
  progress?: number;
  /** Exact 0-based frame index to render (overrides `progress` when provided). */
  frameIndex?: number;
  transparent?: boolean;
  runtime?: Partial<RuntimeConfig>;
}

export interface RenderPreviewResult {
  outputPath: string;
  width: number;
  height: number;
  pass1Ms: number;
  pass2Ms: number;
  screenProjectedWidthPx: number;
  warnings: string[];
}

/**
 * Renders a single PNG still frame (transparent by default) for rapid visual inspection.
 */
export async function renderPreview(options: RenderPreviewOptions): Promise<RenderPreviewResult> {
  const scene = validateScene(options.scene);
  const runtime = resolveRuntimeConfig(options.runtime);
  const wasm = loadWasmBindings();
  const { glbBytes, hdrBytes, meta } = await loadDeviceAssets(scene);

  const totalFrames = Math.max(1, Math.round(scene.durationSec * scene.fps));
  const frameIndex =
    options.frameIndex !== undefined
      ? Math.max(0, Math.min(totalFrames - 1, Math.round(options.frameIndex)))
      : Math.round(Math.max(0, Math.min(1, options.progress ?? 0.5)) * (totalFrames - 1));

  const session = new wasm.MockupSession(glbBytes, hdrBytes);
  const warnings: string[] = [];

  try {
    const t0 = performance.now();
    const setupJson = buildPass1SetupJson(scene, runtime);
    const poseJson = JSON.stringify(computeFramePose(scene, frameIndex, totalFrames));
    const p1Handle = session.render_pass1_frame(setupJson, poseJson);
    const pass1Ms = performance.now() - t0;

    let cachedFrame: CachedPass1Frame;
    try {
      cachedFrame = {
        metaJson: p1Handle.meta_json,
        bodyRgba: p1Handle.body_rgba(),
        screenAlpha: p1Handle.screen_alpha(),
        glassSpec: p1Handle.glass_spec(),
      };
    } finally {
      p1Handle.free();
    }

    const parsedMeta = JSON.parse(cachedFrame.metaJson) as {
      screens: Array<{ projected_width_px: number; visible: boolean }>;
    };
    const screenWidthPx = parsedMeta.screens[0]?.projected_width_px ?? 0;
    if (screenWidthPx > 0 && screenWidthPx < runtime.minScreenPx) {
      warnings.push(
        `Projected screen width (${Math.round(screenWidthPx)}px) is below minScreenPx (${runtime.minScreenPx}px); UI text may look small.`,
      );
    }

    let screenRgb: Uint8Array | undefined;
    let screenW = 0;
    let screenH = 0;
    if (scene.screenClip) {
      const targetScreenW = Math.min(runtime.maxScreenWidth, meta.screens[0]?.recommendedResolutionPx[0] ?? 540);
      const aspect = meta.screens[0]?.aspectRatio ?? 9 / 19.5;
      const targetScreenH = Math.max(2, Math.round(targetScreenW / aspect) & ~1);
      const decoder = openScreenDecodePipe(
        scene.screenClip.path,
        scene.fps,
        targetScreenW,
        targetScreenH,
      );
      try {
        let last: Buffer | null = null;
        for (let i = 0; i <= frameIndex; i++) {
          const f = await decoder.nextFrame();
          if (!f) break;
          last = f;
        }
        if (last) {
          screenRgb = last;
          screenW = targetScreenW;
          screenH = targetScreenH;
        }
      } finally {
        await decoder.close();
      }
    }

    const t1 = performance.now();
    const bg = options.transparent !== false ? { type: "transparent" } : toRustBackground(scene.background);
    const rgba = wasm.composite_pass2_frame(
      cachedFrame.metaJson,
      cachedFrame.bodyRgba,
      cachedFrame.screenAlpha,
      cachedFrame.glassSpec,
      screenRgb,
      screenW,
      screenH,
      JSON.stringify({
        anisoMaxTaps: runtime.anisoMaxTaps,
        glassReflectionIntensity: scene.glassReflectionIntensity ?? runtime.glassReflectionIntensity,
        background: bg,
        rgbaOutput: true,
      }),
    );
    const pass2Ms = performance.now() - t1;

    await mkdir(path.dirname(path.resolve(options.outputPath)), { recursive: true });
    await encodeRgbaToPng(rgba, scene.resolution.width, scene.resolution.height, options.outputPath);

    return {
      outputPath: options.outputPath,
      width: scene.resolution.width,
      height: scene.resolution.height,
      pass1Ms,
      pass2Ms,
      screenProjectedWidthPx: screenWidthPx,
      warnings,
    };
  } finally {
    session.free();
  }
}

export interface RenderContactSheetOptions {
  scene: SceneConfigInput;
  outputPath: string;
  /** Number of columns in the contact sheet grid (default `3`). */
  cols?: number;
  /** Number of rows in the contact sheet grid (default `3`). */
  rows?: number;
  /** Width of each cell in pixels; height preserves scene aspect ratio (default `360`). */
  cellWidth?: number;
  /** Divider border between cells in pixels (default `4`). */
  gapPx?: number;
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

/**
 * Renders a `cols x rows` (default 3x3) contact sheet PNG sampled evenly across the scene
 * timeline so an agent or reviewer can visually verify camera framing, motion, lighting, and
 * screen readability in ~2 seconds before committing to a full video render.
 */
export async function renderContactSheet(
  options: RenderContactSheetOptions,
): Promise<RenderContactSheetResult> {
  const t0 = performance.now();
  const baseScene = validateScene(options.scene);
  const runtime = resolveRuntimeConfig(options.runtime);
  const cols = Math.max(1, Math.min(6, Math.round(options.cols ?? 3)));
  const rows = Math.max(1, Math.min(6, Math.round(options.rows ?? 3)));
  const gapPx = Math.max(0, Math.min(32, Math.round(options.gapPx ?? 4)));
  const cellWidth = Math.max(120, Math.round((options.cellWidth ?? 360) / 2) * 2);
  const aspect = baseScene.resolution.width / baseScene.resolution.height;
  const cellHeight = Math.max(120, Math.round(cellWidth / aspect / 2) * 2);

  const cellScene: SceneConfig = {
    ...baseScene,
    resolution: { width: cellWidth, height: cellHeight },
  };
  const totalFrames = Math.max(1, Math.round(baseScene.durationSec * baseScene.fps));
  const cellCount = cols * rows;
  const sampledFrameIndices: number[] = [];
  for (let i = 0; i < cellCount; i++) {
    const progress = cellCount <= 1 ? 0.5 : i / (cellCount - 1);
    sampledFrameIndices.push(Math.round(progress * Math.max(0, totalFrames - 1)));
  }

  const wasm = loadWasmBindings();
  const { glbBytes, hdrBytes, meta } = await loadDeviceAssets(cellScene);
  const session = new wasm.MockupSession(glbBytes, hdrBytes);
  const warnings: string[] = [];

  // Pre-decode screen frames only for the sampled indices in one sequential FFmpeg pass.
  const screenFrames = new Map<number, Buffer>();
  let screenW = 0;
  let screenH = 0;
  if (cellScene.screenClip) {
    const screenAspect = meta.screens[0]?.aspectRatio ?? 9 / 19.5;
    screenW = Math.min(540, Math.max(240, cellWidth)) & ~1;
    screenH = Math.max(2, Math.round(screenW / screenAspect) & ~1);
    const wanted = new Set(sampledFrameIndices);
    const maxWanted = Math.max(...sampledFrameIndices);
    const decoder = openScreenDecodePipe(
      cellScene.screenClip.path,
      cellScene.fps,
      screenW,
      screenH,
    );
    try {
      let last: Buffer | null = null;
      for (let f = 0; f <= maxWanted; f++) {
        const buf = await decoder.nextFrame();
        if (buf) last = buf;
        if (wanted.has(f) && last) {
          screenFrames.set(f, Buffer.from(last));
        }
      }
    } finally {
      await decoder.close();
    }
  }

  const sheetW = cols * cellWidth + (cols + 1) * gapPx;
  const sheetH = rows * cellHeight + (rows + 1) * gapPx;
  const canvas = new Uint8Array(sheetW * sheetH * 4);
  // Fill subtle dark charcoal grid divider background (opaque RGBA).
  for (let i = 0; i < canvas.length; i += 4) {
    canvas[i] = 18;
    canvas[i + 1] = 22;
    canvas[i + 2] = 30;
    canvas[i + 3] = 255;
  }

  const setupJson = buildPass1SetupJson(cellScene, runtime);
  const pass2ParamsJson = JSON.stringify({
    anisoMaxTaps: runtime.anisoMaxTaps,
    glassReflectionIntensity: cellScene.glassReflectionIntensity ?? runtime.glassReflectionIntensity,
    background: toRustBackground(cellScene.background),
    rgbaOutput: true,
  });

  try {
    for (let idx = 0; idx < sampledFrameIndices.length; idx++) {
      const frameIndex = sampledFrameIndices[idx]!;
      const poseJson = JSON.stringify(computeFramePose(cellScene, frameIndex, totalFrames));
      const handle = session.render_pass1_frame(setupJson, poseJson);
      let cellRgba: Uint8Array;
      try {
        cellRgba = wasm.composite_pass2_frame(
          handle.meta_json,
          handle.body_rgba(),
          handle.screen_alpha(),
          handle.glass_spec(),
          screenFrames.get(frameIndex),
          screenW,
          screenH,
          pass2ParamsJson,
        );
      } finally {
        handle.free();
      }

      const col = idx % cols;
      const row = Math.floor(idx / cols);
      const dstX0 = gapPx + col * (cellWidth + gapPx);
      const dstY0 = gapPx + row * (cellHeight + gapPx);
      const rowBytes = cellWidth * 4;
      for (let y = 0; y < cellHeight; y++) {
        const srcOff = y * rowBytes;
        const dstOff = ((dstY0 + y) * sheetW + dstX0) * 4;
        canvas.set(cellRgba.subarray(srcOff, srcOff + rowBytes), dstOff);
      }
    }
  } finally {
    session.free();
  }

  await mkdir(path.dirname(path.resolve(options.outputPath)), { recursive: true });
  await encodeRgbaToPng(canvas, sheetW, sheetH, options.outputPath);

  return {
    outputPath: options.outputPath,
    width: sheetW,
    height: sheetH,
    cols,
    rows,
    cellWidth,
    cellHeight,
    sampledFrameIndices,
    elapsedMs: performance.now() - t0,
    warnings,
  };
}

export interface RenderVideoOptions {
  scene: SceneConfigInput;
  outputPath: string;
  cacheDir?: string;
  cache?: Pass1Cache;
  runtime?: Partial<RuntimeConfig>;
}

export interface RenderVideoResult {
  outputPath: string;
  cacheKey: string;
  totalFrames: number;
  workerCountUsed: number;
  pass1RenderedFrames: number;
  pass1ReusedFrames: number;
  pass2ReusedFrames: number;
  screenRowsUploaded: number;
  pass1CacheHitsRam: number;
  pass1CacheHitsDisk: number;
  totalWallMs: number;
  pass1Ms: number;
  pass2AndEncodeMs: number;
  inputMediaInfo?: MediaInfo;
  warnings: string[];
}

/**
 * Renders a full H.264 MP4 video using 2-Pass split, parallel Pass 1 worker pool,
 * 7-factor compressed Pass 1 cache, and FFmpeg Double-Pipe.
 */
export async function renderVideo(options: RenderVideoOptions): Promise<RenderVideoResult> {
  const wallStart = performance.now();
  const scene = validateScene(options.scene);
  const runtime = resolveRuntimeConfig(options.runtime);
  const wasm = loadWasmBindings();
  const { modelPath, hdrPath, glbBytes, hdrBytes, meta } = await loadDeviceAssets(scene);

  const cacheDir = options.cacheDir ?? runtime.cacheDir;
  const cache =
    options.cache ?? new Pass1Cache(cacheDir, runtime.maxCacheRamBytes, runtime.maxCacheDiskBytes);

  const cacheKey = computePass1CacheKey({
    modelBytesHash: sha256Hex(glbBytes),
    hdrBytesHash: sha256Hex(hdrBytes),
    scene,
    runtime,
  });

  const totalFrames = Math.max(1, Math.round(scene.durationSec * scene.fps));
  const warnings: string[] = [];

  // Phase A: Probe cache for missing Pass 1 frames and render missing ones in parallel worker_threads.
  const tPass1Start = performance.now();
  const setupJson = buildPass1SetupJson(scene, runtime);
  const missingTasks: Array<{ frameIndex: number; poseJson: string }> = [];
  const preCachedSources = new Map<number, "ram" | "disk">();

  // Pass 1 depends only on the fixed setup and pose. Keep the first index for
  // each exact pose so old cache files and worker output remain compatible.
  const firstByPose = new Map<string, number>();
  const bodyIndices: number[] = [];
  for (let i = 0; i < totalFrames; i++) {
    const poseJson = JSON.stringify(computeFramePose(scene, i, totalFrames));
    const first = firstByPose.get(poseJson);
    bodyIndices.push(first ?? i);
    if (first !== undefined) continue;
    firstByPose.set(poseJson, i);
    const existing = await cache.probe(cacheKey, i);
    if (existing) {
      preCachedSources.set(i, existing);
    } else {
      missingTasks.push({ frameIndex: i, poseJson });
    }
  }

  // Keep a single newly rendered pose alive through its first composite.
  // Its compressed copy still serves subsequent videos.
  let singleBody: CachedPass1Frame | undefined;
  async function renderAndStore(session: WasmMockupSessionHandle, index: number, pose: string) {
    const handle = session.render_pass1_frame(setupJson, pose);
    let frame: CachedPass1Frame;
    try {
      frame = {
        metaJson: handle.meta_json,
        bodyRgba: handle.body_rgba(),
        screenAlpha: handle.screen_alpha(),
        glassSpec: handle.glass_spec(),
      };
    } finally {
      handle.free();
    }
    await cache.put(cacheKey, index, frame);
    return frame;
  }

  let pass1RenderedFrames = 0;
  let workerCountUsed = 1;

  if (missingTasks.length > 0) {
    if (runtime.workerCount > 1 && missingTasks.length > 1 && runtime.maxCacheDiskBytes > 0) {
      workerCountUsed = Math.min(runtime.workerCount, missingTasks.length);
      await renderMissingPass1InWorkers({
        glbPath: modelPath,
        hdrPath,
        cacheDir,
        cacheKey,
        setupJson,
        tasks: missingTasks,
        workerCount: workerCountUsed,
      });
      pass1RenderedFrames = missingTasks.length;
    } else {
      const session = new wasm.MockupSession(glbBytes, hdrBytes);
      try {
        for (const task of missingTasks) {
          const frame = await renderAndStore(session, task.frameIndex, task.poseJson);
          if (firstByPose.size === 1) singleBody = frame;
          pass1RenderedFrames += 1;
        }
      } finally {
        session.free();
      }
    }
  }

  let pass1CacheHitsRam = 0;
  let pass1CacheHitsDisk = 0;
  for (const src of preCachedSources.values()) {
    if (src === "ram") pass1CacheHitsRam += 1;
    else pass1CacheHitsDisk += 1;
  }
  let pass1Ms = performance.now() - tPass1Start;

  // Phase B: Open FFmpeg Double-Pipe (PTS-locked VFR->CFR screen decode + H.264/AAC encode).
  let inputMediaInfo: MediaInfo | undefined;
  let decoder: DecodedFrameStream | null = null;
  let screenDecodeW = 0;
  let screenDecodeH = 0;

  if (scene.screenClip) {
    inputMediaInfo = await inspectMedia(scene.screenClip.path);
    if (inputMediaInfo.isVfr) {
      warnings.push(
        `Input clip is VFR (r=${inputMediaInfo.rFrameRate.toFixed(2)}, avg=${inputMediaInfo.avgFrameRate.toFixed(2)}); normalized to ${scene.fps} fps CFR via true PTS.`,
      );
    }
    const aspect = meta.screens[0]?.aspectRatio ?? 9 / 19.5;
    screenDecodeW = Math.min(runtime.maxScreenWidth, Math.max(360, inputMediaInfo.width)) & ~1;
    screenDecodeH = Math.max(2, Math.round(screenDecodeW / aspect) & ~1);
    decoder = openScreenDecodePipe(
      scene.screenClip.path,
      scene.fps,
      screenDecodeW,
      screenDecodeH,
    );
  }

  await mkdir(path.dirname(path.resolve(options.outputPath)), { recursive: true });
  const encodeOpts: Parameters<typeof openVideoEncodePipe>[0] = {
    outputPath: options.outputPath,
    width: scene.resolution.width,
    height: scene.resolution.height,
    fps: scene.fps,
    crf: runtime.videoCrf,
    preset: runtime.videoPreset,
  };
  if (scene.screenClip?.keepAudio && inputMediaInfo?.hasAudio) {
    encodeOpts.audioSourcePath = scene.screenClip.path;
  }
  const encoder = openVideoEncodePipe(encodeOpts);

  const pass2ParamsJson = JSON.stringify({
    anisoMaxTaps: runtime.anisoMaxTaps,
    glassReflectionIntensity: scene.glassReflectionIntensity ?? runtime.glassReflectionIntensity,
    background: toRustBackground(scene.background),
    rgbaOutput: false,
  });

  let pass2AndEncodeMs = 0;
  let lastScreenFrame: Buffer | undefined;

  const compositor = new wasm.VideoCompositor(pass2ParamsJson);
  let pass2ReusedFrames = 0;
  let screenRowsUploaded = 0;
  let uploaded: Buffer | undefined;
  let rgb24: Uint8Array | undefined;
  let visible = false;
  try {
    for (let i = 0; i < totalFrames; i++) {
      const tRead = performance.now();
      const index = bodyIndices[i]!;
      const changedPose = index !== bodyIndices[i - 1];
      if (changedPose) {
        let body = singleBody ?? (await cache.get(cacheKey, index))?.frame;
        singleBody = undefined;
        if (!body) {
          // A disk entry can be corrupt or evicted between probe and consumption.
          const repair = new wasm.MockupSession(glbBytes, hdrBytes);
          try {
            const pose = JSON.stringify(computeFramePose(scene, index, totalFrames));
            body = await renderAndStore(repair, index, pose);
          } finally {
            repair.free();
          }
          const hit = preCachedSources.get(index);
          if (hit === "disk") pass1CacheHitsDisk--;
          if (hit === "ram") pass1CacheHitsRam--;
          pass1RenderedFrames++;
        }
        visible = Boolean(JSON.parse(body.metaJson).screens[0]?.visible);
        compositor.set_body(body.metaJson, body.bodyRgba, body.screenAlpha, body.glassSpec);
      }
      pass1Ms += performance.now() - tRead;

      const tP2 = performance.now();
      // Advance PTS even behind the phone. Compare against the last upload,
      // not the preceding decoded frame, when the display becomes visible.
      if (decoder) lastScreenFrame = (await decoder.nextFrame()) ?? lastScreenFrame;
      let changedUI = false;
      if (visible && lastScreenFrame && lastScreenFrame !== uploaded) {
        const next = lastScreenFrame;
        if (!uploaded || !uploaded.equals(next)) {
          const stride = screenDecodeW * 3;
          let start = 0, end = next.length;
          if (uploaded) {
            const block = 8 * stride;
            while (start + block <= end && next.compare(uploaded, start, start + block, start, start + block) === 0) start += block;
            while (end - block >= start && next.compare(uploaded, end - block, end, end - block, end) === 0) end -= block;
          }
          compositor.update_screen(next.subarray(start, end), screenDecodeW, screenDecodeH, start / stride);
          screenRowsUploaded += (end - start) / stride;
          changedUI = true;
        }
        uploaded = next;
      }
      if (changedPose || changedUI || !rgb24) {
        rgb24 = compositor.render();
      } else {
        pass2ReusedFrames++;
      }

      await encoder.writeFrame(rgb24);
      pass2AndEncodeMs += performance.now() - tP2;
    }

    await encoder.finish();
    await cache.enforceDiskBudget(cacheKey);
  } finally {
    compositor.free();
    if (decoder) await decoder.close();
  }

  const result: RenderVideoResult = {
    outputPath: options.outputPath,
    cacheKey,
    totalFrames,
    workerCountUsed,
    pass1RenderedFrames,
    pass2ReusedFrames,
    screenRowsUploaded,
    pass1ReusedFrames: totalFrames - firstByPose.size,
    pass1CacheHitsRam,
    pass1CacheHitsDisk,
    totalWallMs: performance.now() - wallStart,
    pass1Ms,
    pass2AndEncodeMs,
    warnings,
  };
  if (inputMediaInfo) {
    result.inputMediaInfo = inputMediaInfo;
  }
  return result;
}
