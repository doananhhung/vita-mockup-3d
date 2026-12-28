import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parentPort, workerData } from "node:worker_threads";
import {
  applyOpticalBlurRgba,
  blendRgbaWithOpacityOverRgb24,
  evaluateScalarKeyframes,
  renderBackgroundFromBaseRgb24,
  type PixelBbox,
} from "./blur.js";
import { Pass1Cache, type CachedPass1Frame } from "./cache.js";
import { computeReferenceScale } from "./presets.js";
import type { AmbientOrbConfig, ScalarKeyframe, ScreenRedactRectConfig } from "./schema.js";

export interface Pass2LayeredDeviceInit {
  pass2ParamsJson: string;
  blurKeyframes: ScalarKeyframe[];
  opacityKeyframes: ScalarKeyframe[];
  screenDimKeyframes?: ScalarKeyframe[];
  screenBlurKeyframes?: ScalarKeyframe[];
  screenRedactRects?: ScreenRedactRectConfig[];
  screenScrimKeyframes?: ScalarKeyframe[];
  screenScrimRgb?: [number, number, number];
}

export interface Pass2LayeredWorkerConfig {
  fps: number;
  backgroundOrbs: AmbientOrbConfig[];
  staticBgRgb?: Uint8Array;
  baseBgRgb?: Uint8Array;
  fastSingleParamsJson?: string;
  devices: Pass2LayeredDeviceInit[];
}

export interface Pass2ShotConfig {
  width: number;
  height: number;
  fps?: number;
  paramsJson: string;
  bgRgb?: Uint8Array;
  screenDimKeyframes?: ScalarKeyframe[];
  screenBlurKeyframes?: ScalarKeyframe[];
  screenRedactRects?: ScreenRedactRectConfig[];
  screenScrimKeyframes?: ScalarKeyframe[];
  screenScrimRgb?: [number, number, number];
  includeMetaJson?: boolean;
  layered?: Pass2LayeredWorkerConfig;
}

export interface Pass2WorkerInitData {
  cacheDir: string;
  persistent?: boolean;
  ramCacheBytes?: number;
  width: number;
  height: number;
  fps?: number;
  paramsJson: string;
  bgRgb?: Uint8Array;
  screenDimKeyframes?: ScalarKeyframe[];
  screenBlurKeyframes?: ScalarKeyframe[];
  screenRedactRects?: ScreenRedactRectConfig[];
  screenScrimKeyframes?: ScalarKeyframe[];
  screenScrimRgb?: [number, number, number];
  includeMetaJson?: boolean;
  layered?: Pass2LayeredWorkerConfig;
}

export interface Pass2LayerFrameRef {
  step1Key: string;
  pass1?: CachedPass1Frame;
  screenId: number;
  screenRgb?: Uint8Array;
  screenW: number;
  screenH: number;
}

export type Pass2WorkerMessage =
  | {
      type: "configure_shot";
      config: Pass2ShotConfig;
    }
  | {
      type: "frame";
      localFrame: number;
      step1Key: string;
      pass1?: CachedPass1Frame;
      screenId: number;
      screenRgb?: Uint8Array;
      screenW: number;
      screenH: number;
    }
  | {
      type: "layered_frame";
      localFrame: number;
      layers: Pass2LayerFrameRef[];
    }
  | { type: "release_shot" }
  | { type: "shutdown" };

export interface Pass2WorkerResult {
  ok: true;
  localFrame: number;
  frameRgb: Uint8Array;
  readMs: number;
  metaJson?: string;
  layerMetaJsons?: string[];
}

export interface Pass2WorkerError {
  ok: false;
  localFrame: number;
  error: string;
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

interface WasmPass2Bindings {
  VideoCompositor: new (
    width: number,
    height: number,
    paramsJson: string,
    bgRgb?: Uint8Array,
  ) => WasmVideoCompositorHandle;
}

interface ParsedMetaBbox {
  bboxX?: number;
  bboxY?: number;
  bboxW?: number;
  bboxH?: number;
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PACKAGE_ROOT = path.resolve(__dirname, "..");

function parsePass1Bbox(metaJson: string, width: number, height: number): PixelBbox {
  try {
    const parsed = JSON.parse(metaJson) as ParsedMetaBbox;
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

function expandBboxForBlur(bbox: PixelBbox, radiusPx: number, width: number, height: number): PixelBbox {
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

interface ScreenFxTracker {
  readonly hasFx: boolean;
  readonly hasScrim: boolean;
  readonly dimKeyframes: readonly ScalarKeyframe[];
  readonly blurKeyframes: readonly ScalarKeyframe[];
  readonly redactJson: string | undefined;
  readonly scrimKeyframes: readonly ScalarKeyframe[];
  readonly scrimRgb: readonly [number, number, number];
  initialized: boolean;
  scrimInitialized: boolean;
  lastDim: number;
  lastBlur: number;
  lastScrim: number;
}

function createScreenFxTracker(
  dimKeyframes: readonly ScalarKeyframe[] | undefined,
  blurKeyframes: readonly ScalarKeyframe[] | undefined,
  redactRects: readonly ScreenRedactRectConfig[] | undefined,
  scrimKeyframes: readonly ScalarKeyframe[] | undefined,
  scrimRgb: readonly [number, number, number] | undefined,
): ScreenFxTracker {
  const dims = dimKeyframes ?? [];
  const blurs = blurKeyframes ?? [];
  const rects = redactRects ?? [];
  const scrims = scrimKeyframes ?? [];
  const hasFx = dims.length > 0 || blurs.length > 0 || rects.length > 0;
  const hasScrim = scrims.length > 0;
  return {
    hasFx,
    hasScrim,
    dimKeyframes: dims,
    blurKeyframes: blurs,
    redactJson: rects.length > 0 ? JSON.stringify(rects) : undefined,
    scrimKeyframes: scrims,
    scrimRgb: scrimRgb ?? [0, 0, 0],
    initialized: false,
    scrimInitialized: false,
    lastDim: 0,
    lastBlur: 0,
    lastScrim: 0,
  };
}

function syncScreenFx(
  compositor: WasmVideoCompositorHandle,
  tracker: ScreenFxTracker,
  localSec: number,
): void {
  if (tracker.hasFx) {
    const dim =
      tracker.dimKeyframes.length > 0
        ? Math.max(0, Math.min(1, evaluateScalarKeyframes(tracker.dimKeyframes, localSec, 0)))
        : 0;
    const blur =
      tracker.blurKeyframes.length > 0
        ? Math.max(0, evaluateScalarKeyframes(tracker.blurKeyframes, localSec, 0))
        : 0;
    if (
      !tracker.initialized ||
      Math.abs(dim - tracker.lastDim) > 1e-5 ||
      Math.abs(blur - tracker.lastBlur) > 1e-5
    ) {
      if (typeof compositor.set_screen_fx !== "function") {
        throw new Error("WASM VideoCompositor is missing set_screen_fx required for per-screen Pass 2 FX");
      }
      compositor.set_screen_fx(dim, blur, tracker.redactJson);
      tracker.initialized = true;
      tracker.lastDim = dim;
      tracker.lastBlur = blur;
    }
  }
  if (tracker.hasScrim) {
    const scrim = Math.max(
      0,
      Math.min(1, evaluateScalarKeyframes(tracker.scrimKeyframes, localSec, 0)),
    );
    if (!tracker.scrimInitialized || Math.abs(scrim - tracker.lastScrim) > 1e-5) {
      if (typeof compositor.set_screen_scrim !== "function") {
        throw new Error(
          "WASM VideoCompositor is missing set_screen_scrim required for perceptual Pass 2 screen scrim",
        );
      }
      compositor.set_screen_scrim(
        scrim,
        tracker.scrimRgb[0],
        tracker.scrimRgb[1],
        tracker.scrimRgb[2],
      );
      tracker.scrimInitialized = true;
      tracker.lastScrim = scrim;
    }
  }
}

function syncScreenTexture(
  compositor: WasmVideoCompositorHandle,
  lastScreenId: number,
  nextScreenId: number,
  screenRgb: Uint8Array | undefined,
  screenW: number,
  screenH: number,
): number {
  if (nextScreenId === lastScreenId) return lastScreenId;
  if (screenRgb && screenW > 0 && screenH > 0) {
    compositor.update_screen(screenRgb, screenW, screenH);
  } else {
    compositor.update_screen(new Uint8Array(0), 0, 0);
  }
  return nextScreenId;
}

function postFrameResult(
  port: NonNullable<typeof parentPort>,
  localFrame: number,
  frameRgb: Uint8Array,
  readMs: number,
  extra?: { metaJson?: string; layerMetaJsons?: string[] },
): void {
  const payload: Pass2WorkerResult = {
    ok: true,
    localFrame,
    frameRgb,
    readMs,
    ...(extra?.metaJson !== undefined ? { metaJson: extra.metaJson } : {}),
    ...(extra?.layerMetaJsons !== undefined ? { layerMetaJsons: extra.layerMetaJsons } : {}),
  };
  if (frameRgb.buffer instanceof ArrayBuffer) {
    port.postMessage(payload, [frameRgb.buffer]);
  } else {
    port.postMessage(payload);
  }
}

function postFrameError(port: NonNullable<typeof parentPort>, localFrame: number, err: unknown): void {
  const payload: Pass2WorkerError = {
    ok: false,
    localFrame,
    error: err instanceof Error ? err.stack ?? err.message : String(err),
  };
  port.postMessage(payload);
}

function runFastWorkerLoop(
  port: NonNullable<typeof parentPort>,
  wasm: WasmPass2Bindings,
  init: Pass2WorkerInitData,
  diskCache: Pass1Cache,
): void {
  const compositor = new wasm.VideoCompositor(init.width, init.height, init.paramsJson, init.bgRgb);
  const screenFxTracker = createScreenFxTracker(
    init.screenDimKeyframes,
    init.screenBlurKeyframes,
    init.screenRedactRects,
    init.screenScrimKeyframes,
    init.screenScrimRgb,
  );
  const fps = Math.max(1, init.fps ?? 30);
  let lastScreenId = -1;
  let queue: Promise<void> = Promise.resolve();

  port.on("message", (msg: Pass2WorkerMessage) => {
    if (msg.type === "shutdown") {
      queue = queue.finally(() => {
        compositor.free();
        port.close();
      });
      return;
    }
    if (msg.type !== "frame") return;
    queue = queue.then(async () => {
      try {
        const tRead = performance.now();
        let frame = msg.pass1;
        if (!frame) {
          const loaded = await diskCache.get(msg.step1Key, msg.localFrame);
          if (!loaded) {
            throw new Error(`Missing Step 1 cache entry for key=${msg.step1Key} frame=${msg.localFrame}`);
          }
          frame = loaded.frame;
        }
        const readMs = performance.now() - tRead;
        lastScreenId = syncScreenTexture(compositor, lastScreenId, msg.screenId, msg.screenRgb, msg.screenW, msg.screenH);
        syncScreenFx(compositor, screenFxTracker, msg.localFrame / fps);
        const frameRgb = compositor.composite_frame(
          frame.metaJson,
          frame.bodyRgba,
          frame.screenAlpha,
          frame.glassSpec,
        );
        postFrameResult(
          port,
          msg.localFrame,
          frameRgb,
          readMs,
          init.includeMetaJson ? { metaJson: frame.metaJson } : undefined,
        );
      } catch (err) {
        postFrameError(port, msg.localFrame, err);
      }
    });
  });
}

interface CachedWorkerScreen {
  screenId: number;
  screenRgb?: Uint8Array | undefined;
  screenW: number;
  screenH: number;
}

function runLayeredWorkerLoop(
  port: NonNullable<typeof parentPort>,
  wasm: WasmPass2Bindings,
  init: Pass2WorkerInitData,
  layered: Pass2LayeredWorkerConfig,
  diskCache: Pass1Cache,
): void {
  const deviceCompositors: InstanceType<WasmPass2Bindings["VideoCompositor"]>[] = [];
  let fastSingleCompositor: InstanceType<WasmPass2Bindings["VideoCompositor"]> | null = null;
  try {
    for (const d of layered.devices) {
      deviceCompositors.push(new wasm.VideoCompositor(init.width, init.height, d.pass2ParamsJson));
    }
    fastSingleCompositor =
      layered.fastSingleParamsJson && layered.staticBgRgb && layered.devices.length === 1
        ? new wasm.VideoCompositor(init.width, init.height, layered.fastSingleParamsJson, layered.staticBgRgb)
        : null;
  } catch (err) {
    for (const comp of deviceCompositors) {
      try {
        comp.free();
      } catch {
        // Ignore cleanup failure while propagating construction error.
      }
    }
    if (fastSingleCompositor) {
      try {
        fastSingleCompositor.free();
      } catch {
        // Ignore cleanup failure while propagating construction error.
      }
    }
    throw err;
  }
  const deviceScreenFxTrackers = layered.devices.map((d) =>
    createScreenFxTracker(
      d.screenDimKeyframes,
      d.screenBlurKeyframes,
      d.screenRedactRects,
      d.screenScrimKeyframes,
      d.screenScrimRgb,
    ),
  );
  const fastSingleScreenFxTracker =
    fastSingleCompositor && layered.devices[0]
      ? createScreenFxTracker(
          layered.devices[0].screenDimKeyframes,
          layered.devices[0].screenBlurKeyframes,
          layered.devices[0].screenRedactRects,
          layered.devices[0].screenScrimKeyframes,
          layered.devices[0].screenScrimRgb,
        )
      : null;
  const cachedScreens: CachedWorkerScreen[] = layered.devices.map(() => ({
    screenId: -2,
    screenW: 0,
    screenH: 0,
  }));
  const lastScreenIds = new Array<number>(layered.devices.length).fill(-2);
  let fastLastScreenId = -2;
  const refScale = computeReferenceScale(init.width, init.height);
  let queue: Promise<void> = Promise.resolve();

  port.on("message", (msg: Pass2WorkerMessage) => {
    if (msg.type === "shutdown") {
      queue = queue.finally(() => {
        for (const comp of deviceCompositors) comp.free();
        fastSingleCompositor?.free();
        port.close();
      });
      return;
    }
    if (msg.type !== "layered_frame") return;
    queue = queue.then(async () => {
      try {
        const localSec = msg.localFrame / Math.max(1, layered.fps);
        const tRead = performance.now();
        const frames: CachedPass1Frame[] = [];
        for (let i = 0; i < layered.devices.length; i++) {
          const ref = msg.layers[i]!;
          // Preserve latest screen buffer per device BEFORE fast-path or opacity<=0 branches
          // so switching between deviceCompositors[0] and fastSingleCompositor (or fading in
          // from opacity=0) never drops a held/static screen texture.
          const cached = cachedScreens[i]!;
          if (ref.screenRgb !== undefined) {
            cached.screenId = ref.screenId;
            cached.screenRgb = ref.screenRgb;
            cached.screenW = ref.screenW;
            cached.screenH = ref.screenH;
          } else if (ref.screenId !== cached.screenId) {
            cached.screenId = ref.screenId;
            cached.screenRgb = undefined;
            cached.screenW = 0;
            cached.screenH = 0;
          }
          let frame = ref.pass1;
          if (!frame) {
            const loaded = await diskCache.get(ref.step1Key, msg.localFrame);
            if (!loaded) {
              throw new Error(`Missing Step 1 cache entry for key=${ref.step1Key} frame=${msg.localFrame}`);
            }
            frame = loaded.frame;
          }
          frames.push(frame);
        }
        const readMs = performance.now() - tRead;
        const layerMetaExtra = init.includeMetaJson
          ? { layerMetaJsons: frames.map((f) => f.metaJson) }
          : undefined;

        if (fastSingleCompositor) {
          const dev = layered.devices[0]!;
          const cached0 = cachedScreens[0]!;
          const opacity = dev.opacityKeyframes.length > 0
            ? Math.max(0, Math.min(1, evaluateScalarKeyframes(dev.opacityKeyframes, localSec, 1)))
            : 1;
          const blurPx = dev.blurKeyframes.length > 0
            ? Math.max(0, evaluateScalarKeyframes(dev.blurKeyframes, localSec, 0)) * refScale
            : 0;
          if (opacity >= 0.9999 && blurPx <= 0.4) {
            fastLastScreenId = syncScreenTexture(
              fastSingleCompositor,
              fastLastScreenId,
              cached0.screenId,
              cached0.screenRgb,
              cached0.screenW,
              cached0.screenH,
            );
            if (fastSingleScreenFxTracker) {
              syncScreenFx(fastSingleCompositor, fastSingleScreenFxTracker, localSec);
            }
            const fastRgb = fastSingleCompositor.composite_frame(
              frames[0]!.metaJson,
              frames[0]!.bodyRgba,
              frames[0]!.screenAlpha,
              frames[0]!.glassSpec,
            );
            postFrameResult(port, msg.localFrame, fastRgb, readMs, layerMetaExtra);
            return;
          }
        }

        const frameRgb = layered.staticBgRgb
          ? Uint8Array.from(layered.staticBgRgb)
          : renderBackgroundFromBaseRgb24(layered.baseBgRgb!, init.width, init.height, layered.backgroundOrbs, localSec);

        for (let i = 0; i < layered.devices.length; i++) {
          const dev = layered.devices[i]!;
          const cached = cachedScreens[i]!;
          const opacity = dev.opacityKeyframes.length > 0
            ? Math.max(0, Math.min(1, evaluateScalarKeyframes(dev.opacityKeyframes, localSec, 1)))
            : 1;
          if (opacity <= 1e-4) continue;
          const comp = deviceCompositors[i]!;
          lastScreenIds[i] = syncScreenTexture(
            comp,
            lastScreenIds[i]!,
            cached.screenId,
            cached.screenRgb,
            cached.screenW,
            cached.screenH,
          );
          syncScreenFx(comp, deviceScreenFxTrackers[i]!, localSec);
          const frame = frames[i]!;
          let devRgba = comp.composite_frame(
            frame.metaJson,
            frame.bodyRgba,
            frame.screenAlpha,
            frame.glassSpec,
          );
          const bbox = parsePass1Bbox(frame.metaJson, init.width, init.height);
          const blurPx = dev.blurKeyframes.length > 0
            ? Math.max(0, evaluateScalarKeyframes(dev.blurKeyframes, localSec, 0)) * refScale
            : 0;
          let blendBbox = bbox;
          if (blurPx > 0.4) {
            devRgba = applyOpticalBlurRgba(devRgba, init.width, init.height, blurPx, bbox);
            blendBbox = expandBboxForBlur(bbox, blurPx, init.width, init.height);
          }
          blendRgbaWithOpacityOverRgb24(frameRgb, devRgba, opacity, init.width, blendBbox);
        }
        postFrameResult(port, msg.localFrame, frameRgb, readMs, layerMetaExtra);
      } catch (err) {
        postFrameError(port, msg.localFrame, err);
      }
    });
  });
}

interface ActiveShotState {
  cfg: Pass2ShotConfig;
  free(): void;
  processFrame(msg: Extract<Pass2WorkerMessage, { type: "frame" }>): Promise<void>;
  processLayeredFrame(msg: Extract<Pass2WorkerMessage, { type: "layered_frame" }>): Promise<void>;
}

function createFastShotState(
  port: NonNullable<typeof parentPort>,
  wasm: WasmPass2Bindings,
  cfg: Pass2ShotConfig,
  diskCache: Pass1Cache,
): ActiveShotState {
  const compositor = new wasm.VideoCompositor(cfg.width, cfg.height, cfg.paramsJson, cfg.bgRgb);
  const screenFxTracker = createScreenFxTracker(
    cfg.screenDimKeyframes,
    cfg.screenBlurKeyframes,
    cfg.screenRedactRects,
    cfg.screenScrimKeyframes,
    cfg.screenScrimRgb,
  );
  const fps = Math.max(1, cfg.fps ?? 30);
  let lastScreenId = -1;
  return {
    cfg,
    free(): void {
      compositor.free();
    },
    async processFrame(msg): Promise<void> {
      try {
        const tRead = performance.now();
        let frame = msg.pass1;
        if (!frame) {
          const loaded = await diskCache.get(msg.step1Key, msg.localFrame);
          if (!loaded) {
            throw new Error(`Missing Step 1 cache entry for key=${msg.step1Key} frame=${msg.localFrame}`);
          }
          frame = loaded.frame;
        }
        const readMs = performance.now() - tRead;
        lastScreenId = syncScreenTexture(compositor, lastScreenId, msg.screenId, msg.screenRgb, msg.screenW, msg.screenH);
        syncScreenFx(compositor, screenFxTracker, msg.localFrame / fps);
        const frameRgb = compositor.composite_frame(
          frame.metaJson,
          frame.bodyRgba,
          frame.screenAlpha,
          frame.glassSpec,
        );
        postFrameResult(
          port,
          msg.localFrame,
          frameRgb,
          readMs,
          cfg.includeMetaJson ? { metaJson: frame.metaJson } : undefined,
        );
      } catch (err) {
        postFrameError(port, msg.localFrame, err);
      }
    },
    async processLayeredFrame(msg): Promise<void> {
      postFrameError(port, msg.localFrame, new Error("Received layered_frame while worker is configured for fast single-device shot"));
    },
  };
}

function createLayeredShotState(
  port: NonNullable<typeof parentPort>,
  wasm: WasmPass2Bindings,
  cfg: Pass2ShotConfig,
  layered: Pass2LayeredWorkerConfig,
  diskCache: Pass1Cache,
): ActiveShotState {
  const deviceCompositors: WasmVideoCompositorHandle[] = [];
  let fastSingleCompositor: WasmVideoCompositorHandle | null = null;
  try {
    for (const d of layered.devices) {
      deviceCompositors.push(new wasm.VideoCompositor(cfg.width, cfg.height, d.pass2ParamsJson));
    }
    fastSingleCompositor =
      layered.fastSingleParamsJson && layered.staticBgRgb && layered.devices.length === 1
        ? new wasm.VideoCompositor(cfg.width, cfg.height, layered.fastSingleParamsJson, layered.staticBgRgb)
        : null;
  } catch (err) {
    for (const c of deviceCompositors) {
      try {
        c.free();
      } catch {
        // Ignore cleanup failure while unwinding partial initialization error.
      }
    }
    if (fastSingleCompositor) {
      try {
        fastSingleCompositor.free();
      } catch {
        // Ignore cleanup failure while unwinding partial initialization error.
      }
    }
    throw err;
  }
  const deviceScreenFxTrackers = layered.devices.map((d) =>
    createScreenFxTracker(
      d.screenDimKeyframes,
      d.screenBlurKeyframes,
      d.screenRedactRects,
      d.screenScrimKeyframes,
      d.screenScrimRgb,
    ),
  );
  const fastSingleScreenFxTracker =
    fastSingleCompositor && layered.devices[0]
      ? createScreenFxTracker(
          layered.devices[0].screenDimKeyframes,
          layered.devices[0].screenBlurKeyframes,
          layered.devices[0].screenRedactRects,
          layered.devices[0].screenScrimKeyframes,
          layered.devices[0].screenScrimRgb,
        )
      : null;
  const cachedScreens: CachedWorkerScreen[] = layered.devices.map(() => ({
    screenId: -2,
    screenW: 0,
    screenH: 0,
  }));
  const lastScreenIds = new Array<number>(layered.devices.length).fill(-2);
  let fastLastScreenId = -2;
  const refScale = computeReferenceScale(cfg.width, cfg.height);
  return {
    cfg,
    free(): void {
      for (const comp of deviceCompositors) comp.free();
      fastSingleCompositor?.free();
    },
    async processFrame(msg): Promise<void> {
      postFrameError(port, msg.localFrame, new Error("Received fast frame while worker is configured for layered shot"));
    },
    async processLayeredFrame(msg): Promise<void> {
      try {
        const localSec = msg.localFrame / Math.max(1, layered.fps);
        const tRead = performance.now();
        const frames: CachedPass1Frame[] = [];
        for (let i = 0; i < layered.devices.length; i++) {
          const ref = msg.layers[i]!;
          const cached = cachedScreens[i]!;
          if (ref.screenRgb !== undefined) {
            cached.screenId = ref.screenId;
            cached.screenRgb = ref.screenRgb;
            cached.screenW = ref.screenW;
            cached.screenH = ref.screenH;
          } else if (ref.screenId !== cached.screenId) {
            cached.screenId = ref.screenId;
            cached.screenRgb = undefined;
            cached.screenW = 0;
            cached.screenH = 0;
          }
          let frame = ref.pass1;
          if (!frame) {
            const loaded = await diskCache.get(ref.step1Key, msg.localFrame);
            if (!loaded) {
              throw new Error(`Missing Step 1 cache entry for key=${ref.step1Key} frame=${msg.localFrame}`);
            }
            frame = loaded.frame;
          }
          frames.push(frame);
        }
        const readMs = performance.now() - tRead;
        const layerMetaExtra = cfg.includeMetaJson
          ? { layerMetaJsons: frames.map((f) => f.metaJson) }
          : undefined;

        if (fastSingleCompositor) {
          const dev = layered.devices[0]!;
          const cached0 = cachedScreens[0]!;
          const opacity = dev.opacityKeyframes.length > 0
            ? Math.max(0, Math.min(1, evaluateScalarKeyframes(dev.opacityKeyframes, localSec, 1)))
            : 1;
          const blurPx = dev.blurKeyframes.length > 0
            ? Math.max(0, evaluateScalarKeyframes(dev.blurKeyframes, localSec, 0)) * refScale
            : 0;
          if (opacity >= 0.9999 && blurPx <= 0.4) {
            fastLastScreenId = syncScreenTexture(
              fastSingleCompositor,
              fastLastScreenId,
              cached0.screenId,
              cached0.screenRgb,
              cached0.screenW,
              cached0.screenH,
            );
            if (fastSingleScreenFxTracker) {
              syncScreenFx(fastSingleCompositor, fastSingleScreenFxTracker, localSec);
            }
            const fastRgb = fastSingleCompositor.composite_frame(
              frames[0]!.metaJson,
              frames[0]!.bodyRgba,
              frames[0]!.screenAlpha,
              frames[0]!.glassSpec,
            );
            postFrameResult(port, msg.localFrame, fastRgb, readMs, layerMetaExtra);
            return;
          }
        }

        const frameRgb = layered.staticBgRgb
          ? Uint8Array.from(layered.staticBgRgb)
          : renderBackgroundFromBaseRgb24(layered.baseBgRgb!, cfg.width, cfg.height, layered.backgroundOrbs, localSec);

        for (let i = 0; i < layered.devices.length; i++) {
          const dev = layered.devices[i]!;
          const cached = cachedScreens[i]!;
          const opacity = dev.opacityKeyframes.length > 0
            ? Math.max(0, Math.min(1, evaluateScalarKeyframes(dev.opacityKeyframes, localSec, 1)))
            : 1;
          if (opacity <= 1e-4) continue;
          const comp = deviceCompositors[i]!;
          lastScreenIds[i] = syncScreenTexture(
            comp,
            lastScreenIds[i]!,
            cached.screenId,
            cached.screenRgb,
            cached.screenW,
            cached.screenH,
          );
          syncScreenFx(comp, deviceScreenFxTrackers[i]!, localSec);
          const frame = frames[i]!;
          let devRgba = comp.composite_frame(
            frame.metaJson,
            frame.bodyRgba,
            frame.screenAlpha,
            frame.glassSpec,
          );
          const bbox = parsePass1Bbox(frame.metaJson, cfg.width, cfg.height);
          const blurPx = dev.blurKeyframes.length > 0
            ? Math.max(0, evaluateScalarKeyframes(dev.blurKeyframes, localSec, 0)) * refScale
            : 0;
          let blendBbox = bbox;
          if (blurPx > 0.4) {
            devRgba = applyOpticalBlurRgba(devRgba, cfg.width, cfg.height, blurPx, bbox);
            blendBbox = expandBboxForBlur(bbox, blurPx, cfg.width, cfg.height);
          }
          blendRgbaWithOpacityOverRgb24(frameRgb, devRgba, opacity, cfg.width, blendBbox);
        }
        postFrameResult(port, msg.localFrame, frameRgb, readMs, layerMetaExtra);
      } catch (err) {
        postFrameError(port, msg.localFrame, err);
      }
    },
  };
}

function runPersistentWorkerLoop(
  port: NonNullable<typeof parentPort>,
  wasm: WasmPass2Bindings,
  diskCache: Pass1Cache,
): void {
  let active: ActiveShotState | null = null;
  let configErr: string | null = null;
  let queue: Promise<void> = Promise.resolve();

  port.on("message", (msg: Pass2WorkerMessage) => {
    if (msg.type === "shutdown") {
      queue = queue.finally(() => {
        active?.free();
        active = null;
        configErr = null;
        port.close();
      });
      return;
    }
    if (msg.type === "release_shot") {
      queue = queue.then(() => {
        active?.free();
        active = null;
        configErr = null;
      });
      return;
    }
    if (msg.type === "configure_shot") {
      queue = queue.then(() => {
        active?.free();
        active = null;
        configErr = null;
        try {
          active = msg.config.layered
            ? createLayeredShotState(port, wasm, msg.config, msg.config.layered, diskCache)
            : createFastShotState(port, wasm, msg.config, diskCache);
        } catch (err) {
          active?.free();
          active = null;
          configErr = err instanceof Error ? err.message : String(err);
        }
      });
      return;
    }
    if (msg.type === "frame") {
      queue = queue.then(async () => {
        if (configErr !== null) {
          postFrameError(port, msg.localFrame, new Error(`Pass 2 configure_shot failed: ${configErr}`));
          return;
        }
        if (!active) {
          postFrameError(port, msg.localFrame, new Error("Pass 2 persistent worker received frame before configure_shot"));
          return;
        }
        await active.processFrame(msg);
      });
      return;
    }
    if (msg.type === "layered_frame") {
      queue = queue.then(async () => {
        if (configErr !== null) {
          postFrameError(port, msg.localFrame, new Error(`Pass 2 configure_shot failed: ${configErr}`));
          return;
        }
        if (!active) {
          postFrameError(port, msg.localFrame, new Error("Pass 2 persistent worker received layered_frame before configure_shot"));
          return;
        }
        await active.processLayeredFrame(msg);
      });
    }
  });
}

function runPass2Worker(): void {
  const port = parentPort;
  if (!port) return;
  const init = workerData as Pass2WorkerInitData;
  const require = createRequire(import.meta.url);
  const wasm = require(path.join(PACKAGE_ROOT, "pkg", "vita_mockup_wasm.js")) as WasmPass2Bindings;
  const ramBytes = init.ramCacheBytes ?? (init.persistent ? 32 * 1024 * 1024 : 0);
  const diskCache = new Pass1Cache(init.cacheDir, ramBytes, Number.MAX_SAFE_INTEGER);
  if (init.persistent) {
    runPersistentWorkerLoop(port, wasm, diskCache);
    return;
  }
  if (init.layered) {
    runLayeredWorkerLoop(port, wasm, init, init.layered, diskCache);
  } else {
    runFastWorkerLoop(port, wasm, init, diskCache);
  }
}

runPass2Worker();
