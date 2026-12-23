import { createRequire } from "node:module";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parentPort, workerData } from "node:worker_threads";
import { Pass1Cache } from "./cache.js";

interface WorkerInitData {
  glbPath: string;
  hdrPath: string;
  cacheDir: string;
  cacheKey: string;
  setupJson: string;
  tasks: Array<{ frameIndex: number; poseJson: string }>;
}

interface WasmPass1Handle {
  readonly meta_json: string;
  body_rgba(): Uint8Array;
  screen_alpha(): Uint8Array;
  glass_spec(): Uint8Array;
  free(): void;
}

interface WasmSessionHandle {
  render_pass1_frame(setupJson: string, poseJson: string): WasmPass1Handle;
  free(): void;
}

interface WasmBindings {
  MockupSession: new (glbBytes: Uint8Array, hdrBytes?: Uint8Array) => WasmSessionHandle;
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PACKAGE_ROOT = path.resolve(__dirname, "..");

async function runWorker(): Promise<void> {
  const data = workerData as WorkerInitData;
  const require = createRequire(import.meta.url);
  const wasm = require(path.join(PACKAGE_ROOT, "pkg", "vita_mockup_wasm.js")) as WasmBindings;

  const [glbBytes, hdrBytes] = await Promise.all([
    readFile(data.glbPath),
    readFile(data.hdrPath),
  ]);

  // Write directly to disk cache (RAM cache is managed by main thread).
  const diskCache = new Pass1Cache(data.cacheDir, 0, Number.MAX_SAFE_INTEGER);
  const session = new wasm.MockupSession(glbBytes, hdrBytes);

  try {
    let completed = 0;
    for (const task of data.tasks) {
      const handle = session.render_pass1_frame(data.setupJson, task.poseJson);
      try {
        await diskCache.put(data.cacheKey, task.frameIndex, {
          metaJson: handle.meta_json,
          bodyRgba: handle.body_rgba(),
          screenAlpha: handle.screen_alpha(),
          glassSpec: handle.glass_spec(),
        });
      } finally {
        handle.free();
      }
      completed += 1;
    }
    parentPort?.postMessage({ ok: true, completed });
  } finally {
    session.free();
  }
}

runWorker().catch((err) => {
  parentPort?.postMessage({
    ok: false,
    error: err instanceof Error ? err.stack ?? err.message : String(err),
  });
  process.exitCode = 1;
});
