import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parentPort, workerData } from "node:worker_threads";
import { Pass1Cache, type CachedPass1Frame } from "./cache.js";

export interface Pass2WorkerInitData {
  cacheDir: string;
  width: number;
  height: number;
  paramsJson: string;
  bgRgb?: Uint8Array;
}

export type Pass2WorkerMessage =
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
  | { type: "shutdown" };

export interface Pass2WorkerResult {
  ok: true;
  localFrame: number;
  frameRgb: Uint8Array;
  readMs: number;
}

export interface Pass2WorkerError {
  ok: false;
  localFrame: number;
  error: string;
}

interface WasmVideoCompositorHandle {
  update_screen(rgb: Uint8Array, width: number, height: number): void;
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

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PACKAGE_ROOT = path.resolve(__dirname, "..");

function runPass2Worker(): void {
  const port = parentPort;
  if (!port) return;
  const init = workerData as Pass2WorkerInitData;
  const require = createRequire(import.meta.url);
  const wasm = require(path.join(PACKAGE_ROOT, "pkg", "vita_mockup_wasm.js")) as WasmPass2Bindings;
  const diskCache = new Pass1Cache(init.cacheDir, 0, Number.MAX_SAFE_INTEGER);
  const compositor = new wasm.VideoCompositor(init.width, init.height, init.paramsJson, init.bgRgb);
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
        if (msg.screenId !== lastScreenId) {
          if (msg.screenRgb && msg.screenW > 0 && msg.screenH > 0) {
            compositor.update_screen(msg.screenRgb, msg.screenW, msg.screenH);
          } else {
            compositor.update_screen(new Uint8Array(0), 0, 0);
          }
          lastScreenId = msg.screenId;
        }
        const frameRgb = compositor.composite_frame(
          frame.metaJson,
          frame.bodyRgba,
          frame.screenAlpha,
          frame.glassSpec,
        );
        const payload: Pass2WorkerResult = { ok: true, localFrame: msg.localFrame, frameRgb, readMs };
        if (frameRgb.buffer instanceof ArrayBuffer) {
          port.postMessage(payload, [frameRgb.buffer]);
        } else {
          port.postMessage(payload);
        }
      } catch (err) {
        const payload: Pass2WorkerError = {
          ok: false,
          localFrame: msg.localFrame,
          error: err instanceof Error ? err.stack ?? err.message : String(err),
        };
        port.postMessage(payload);
      }
    });
  });
}

runPass2Worker();
