import { createRequire } from "node:module";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parentPort, workerData } from "node:worker_threads";
import { Pass1Cache } from "./cache.js";

export interface WorkerShotGroup {
  hdrPath: string;
  cacheKey: string;
  setupJson: string;
  tasks: Array<{ frameIndex: number; aliasFrames?: number[]; poseJson: string }>;
}

interface WorkerInitData {
  glbPath: string;
  cacheDir: string;
  hdrPath?: string;
  cacheKey?: string;
  setupJson?: string;
  tasks?: Array<{ frameIndex: number; poseJson: string }>;
  groups?: WorkerShotGroup[];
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
): Promise<number> {
  let completed = 0;
  for (const task of group.tasks) {
    const handle = session.render_pass1_frame(group.setupJson, task.poseJson);
    try {
      const targets = task.aliasFrames && task.aliasFrames.length > 0
        ? [task.frameIndex, ...task.aliasFrames]
        : [task.frameIndex];
      await diskCache.putAliases(group.cacheKey, targets, {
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

  try {
    let completed = 0;
    for (const group of groups) {
      let session = sessionsByHdr.get(group.hdrPath);
      if (!session) {
        const hdrBytes = await readFile(group.hdrPath);
        session = new wasm.MockupSession(glbBytes, hdrBytes);
        sessionsByHdr.set(group.hdrPath, session);
      }
      completed += await processShotGroup(session, diskCache, group);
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
