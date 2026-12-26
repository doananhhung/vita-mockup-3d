import { createRequire } from "node:module";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { parentPort, workerData } from "node:worker_threads";
import { PACKAGE_ROOT } from "../package-root.js";
import { Pass1Cache } from "./cache.js";

export interface WorkerShotGroup {
  hdrPath: string;
  cacheKey: string;
  setupJson: string;
  tasks: Array<{ frameIndex: number; poseJson: string }>;
}

interface WorkerInitData {
  glbPath: string;
  foldRigJson?: string;
  cacheDir: string;
  hdrPath?: string;
  cacheKey?: string;
  setupJson?: string;
  tasks?: Array<{ frameIndex: number; poseJson: string }>;
  groups?: WorkerShotGroup[];
  /** Set to 1 to end the work after the current frame, so that no half-written file stays behind. */
  stop?: SharedArrayBuffer;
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
  MockupSession: new (glbBytes: Uint8Array, hdrBytes?: Uint8Array, foldRigJson?: string) => WasmSessionHandle;
}


function resolveWorkerGroups(data: WorkerInitData): WorkerShotGroup[] {
  if (data.groups && data.groups.length > 0) {
    return data.groups;
  }
  if (data.hdrPath && data.cacheKey && data.setupJson && data.tasks) {
    return [
      {
        hdrPath: data.hdrPath,
        cacheKey: data.cacheKey,
        setupJson: data.setupJson,
        tasks: data.tasks,
      },
    ];
  }
  return [];
}

async function processShotGroup(
  session: WasmSessionHandle,
  diskCache: Pass1Cache,
  group: WorkerShotGroup,
  stop: Int32Array | undefined,
): Promise<number> {
  let completed = 0;
  for (const task of group.tasks) {
    if (stop && Atomics.load(stop, 0) !== 0) throw new Error("stopped");
    const handle = session.render_pass1_frame(group.setupJson, task.poseJson);
    try {
      await diskCache.put(group.cacheKey, task.frameIndex, {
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
  return completed;
}

async function runWorker(): Promise<void> {
  const data = workerData as WorkerInitData;
  const groups = resolveWorkerGroups(data);
  if (groups.length === 0) {
    parentPort?.postMessage({ ok: true, completed: 0 });
    return;
  }
  const require = createRequire(import.meta.url);
  const wasm = require(path.join(PACKAGE_ROOT, "pkg", "vita_mockup_wasm.js")) as WasmBindings;
  const glbBytes = await readFile(data.glbPath);
  const diskCache = new Pass1Cache(data.cacheDir, 0, Number.MAX_SAFE_INTEGER);
  const sessionsByHdr = new Map<string, WasmSessionHandle>();
  const stop = data.stop ? new Int32Array(data.stop) : undefined;

  try {
    let completed = 0;
    for (const group of groups) {
      let session = sessionsByHdr.get(group.hdrPath);
      if (!session) {
        const hdrBytes = await readFile(group.hdrPath);
        session = new wasm.MockupSession(glbBytes, hdrBytes, data.foldRigJson);
        sessionsByHdr.set(group.hdrPath, session);
      }
      completed += await processShotGroup(session, diskCache, group, stop);
    }
    parentPort?.postMessage({ ok: true, completed });
  } finally {
    for (const session of sessionsByHdr.values()) {
      session.free();
    }
  }
}

runWorker().catch((err) => {
  parentPort?.postMessage({
    ok: false,
    error: err instanceof Error ? err.stack ?? err.message : String(err),
  });
  process.exitCode = 1;
});
