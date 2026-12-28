import { createRequire } from "node:module";
import path from "node:path";
import { parentPort, workerData } from "node:worker_threads";
import type { DeviceScreens } from "../media/screen.js";
import { PACKAGE_ROOT } from "../package-root.js";
import { Pass1Cache } from "./cache.js";
import { createShotFrameComposer, type Pass2Bindings, type ShotFrameSetup } from "./compose-frame.js";

export interface Pass2WorkerInit {
  cacheDir: string;
}

/** A shot's setup comes once, before its first frame. */
export type Pass2WorkerRequest =
  | { type: "shot"; setup: ShotFrameSetup }
  | { type: "frame"; id: number; localFrame: number; screens: DeviceScreens[]; picture?: Uint8Array };

export type Pass2WorkerReply =
  | { id: number; frameRgb: Uint8Array; readMs: number; card?: boolean | undefined }
  | { id: number; error: string };

const port = parentPort!;
const wasm = createRequire(import.meta.url)(path.join(PACKAGE_ROOT, "pkg", "vita_mockup_wasm.js")) as Pass2Bindings;
// Reads only what Step 1 has already stored.
const cache = new Pass1Cache((workerData as Pass2WorkerInit).cacheDir, 0, Number.MAX_SAFE_INTEGER);
let compose: ReturnType<typeof createShotFrameComposer> | undefined;

async function draw(request: Extract<Pass2WorkerRequest, { type: "frame" }>): Promise<void> {
  try {
    const { frameRgb, readMs, card } = await compose!(request.localFrame, request.screens, request.picture);
    const reply: Pass2WorkerReply = { id: request.id, frameRgb, readMs, card };
    port.postMessage(reply, [frameRgb.buffer as ArrayBuffer]);
  } catch (err) {
    const reply: Pass2WorkerReply = { id: request.id, error: err instanceof Error ? err.stack ?? err.message : String(err) };
    port.postMessage(reply);
  }
}

let queue = Promise.resolve();
port.on("message", (request: Pass2WorkerRequest) => {
  queue = queue.then(() => {
    if (request.type === "frame") return draw(request);
    compose = createShotFrameComposer(wasm, cache, request.setup);
    return undefined;
  });
});
