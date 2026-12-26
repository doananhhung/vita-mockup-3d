/**
 * Renders version 1.0 scenes: one device and one screen recording. It keeps one `VideoCompositor` for
 * the video, reuses unchanged poses and frames, repairs broken cache entries, maps the clip by its own
 * timestamps without stretching it, and publishes only a checked file. Multi-shot scenes are in
 * `renderer.ts`, which does not have these yet.
 */
import path from "node:path";
import { throwIfCancelled } from "../cancel.js";
import { computePass1CacheKey, Pass1Cache, type CachedPass1Frame } from "./cache.js";
import type { RenderWarning } from "../media/clip.js";
import { resolveRuntimeConfig, type RuntimeConfig } from "../config.js";
import {
  encodeRgbaToPng,
  openVideoEncodePipe,
  resolveMediaSource,
  verifyOutput,
  type MediaSource,
  type SourceFrameReader,
  type VideoEncoderPipe,
} from "../media/ffmpeg.js";
import { prepareOutput, type PendingOutput } from "../media/publish.js";
import {
  buildDevicePass1SetupJson,
  computeDeviceFramePose,
  foldRigJson,
  loadHdrAssetsForShots,
  loadModelAssets,
  loadWasmBindings,
  renderMissingPass1GroupsInWorkers,
  toRustBackground,
  type RenderContactSheetOptions,
  type RenderContactSheetResult,
  type RenderPreviewOptions,
  type RenderPreviewResult,
  type RenderVideoOptions,
  type RenderVideoResult,
  type VideoCompositor,
  type WasmMockupSessionHandle,
} from "./renderer.js";
import { normalizeScene, type DeviceMeta, type SceneConfig } from "../scene/schema.js";
import { prepareScreenClip } from "../media/screen.js";

async function loadSceneAssets(scene: SceneConfig) {
  const [model, hdrs] = await Promise.all([
    loadModelAssets(scene.deviceId),
    loadHdrAssetsForShots(normalizeScene(scene).shots),
  ]);
  return { ...model, ...hdrs.get(scene.lighting.envPreset)! };
}

/** Pass 1 inputs, built like the multi-shot renderer's because both share cache entries. */
function planPass1(
  scene: SceneConfig,
  meta: DeviceMeta,
  runtime: RuntimeConfig,
): { setupJson: string; poseJson: (frameIndex: number) => string } {
  const timeline = normalizeScene(scene);
  const shot = timeline.shots[0]!;
  const device = shot.devices[0]!;
  const aspect = scene.resolution.width / scene.resolution.height;
  return {
    setupJson: buildDevicePass1SetupJson(timeline, device, runtime),
    poseJson: (frameIndex) =>
      JSON.stringify(
        computeDeviceFramePose(device, shot.frameCount, frameIndex, scene.fps, aspect, meta.dimensionsMeters.height, meta.screens[0]),
      ),
  };
}

/** Containers whose frame count and rate read back exactly, so the finished file can be checked. */
const VIDEO_EXTENSIONS = [".mp4", ".mov", ".mkv"];

/** Rejects a video that could only fail after rendering, before anything is created. */
export function assertEncodable(scene: { resolution: SceneConfig["resolution"] }, outputPath: string): void {
  if (!VIDEO_EXTENSIONS.includes(path.extname(outputPath).toLowerCase())) {
    throw new Error(`outputPath: "${outputPath}" must end in .mp4, .mov or .mkv.`);
  }
  // H.264 yuv420p needs even dimensions; FFmpeg would only report this after Pass 1.
  for (const side of ["width", "height"] as const) {
    const value = scene.resolution[side];
    if (value % 2 !== 0) {
      throw new Error(
        `resolution.${side} (${value}) must be even for H.264 yuv420p video; use ${value - 1} or ${value + 1}.`,
      );
    }
  }
}

/**
 * Resolves the screen clip and refuses a bad destination before any rendering; the clip is never a
 * valid destination.
 */
async function openFiles(
  options: { outputPath: string; overwrite?: boolean },
  scene: SceneConfig,
): Promise<{ media: MediaSource | null; output: PendingOutput }> {
  const media = scene.screenClip ? await resolveMediaSource(scene.screenClip.path) : null;
  const inputs = media?.localPath ? [media.localPath] : [];
  return { media, output: await prepareOutput(options.outputPath, options.overwrite, inputs) };
}

async function writePng(output: PendingOutput, rgba: Uint8Array, width: number, height: number): Promise<void> {
  try {
    await encodeRgbaToPng(rgba, width, height, output.tempPath);
    await verifyOutput(output.tempPath, { width, height, frames: 1 });
    await output.publish();
  } finally {
    await output.discard();
  }
}

/**
 * Renders a single PNG still frame (transparent by default) for rapid visual inspection.
 */
export async function renderSinglePreview(options: RenderPreviewOptions, scene: SceneConfig): Promise<RenderPreviewResult> {
  const { media, output } = await openFiles(options, scene);
  const runtime = resolveRuntimeConfig(options.runtime);
  const wasm = loadWasmBindings();
  const { glbBytes, hdrBytes, meta } = await loadSceneAssets(scene);

  const totalFrames = Math.max(1, Math.round(scene.durationSec * scene.fps));
  const frameIndex =
    options.frameIndex !== undefined
      ? Math.max(0, Math.min(totalFrames - 1, Math.round(options.frameIndex)))
      : Math.round(Math.max(0, Math.min(1, options.progress ?? 0.5)) * (totalFrames - 1));

  const clip = await prepareScreenClip(scene, meta, runtime, totalFrames, media);
  const warningDetails: RenderWarning[] = [...(clip?.warnings ?? [])];
  const session = new wasm.MockupSession(glbBytes, hdrBytes, foldRigJson(meta));

  try {
    const t0 = performance.now();
    const { setupJson, poseJson } = planPass1(scene, meta, runtime);
    const p1Handle = session.render_pass1_frame(setupJson, poseJson(frameIndex));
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
      warningDetails.push({
        code: "SCREEN_SMALL",
        message: `Projected screen width (${Math.round(screenWidthPx)}px) is below minScreenPx (${runtime.minScreenPx}px); UI text may look small.`,
      });
    }

    let screenRgb: Uint8Array | undefined;
    if (clip) {
      const reader = clip.openReader([frameIndex]);
      try {
        screenRgb = await reader.frame(clip.frames[frameIndex]!.sourceIndex);
      } finally {
        await reader.close();
      }
    }
    const screenW = clip?.fit.texture.width ?? 0;
    const screenH = clip?.fit.texture.height ?? 0;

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

    await writePng(output, rgba, scene.resolution.width, scene.resolution.height);

    return {
      outputPath: options.outputPath,
      width: scene.resolution.width,
      height: scene.resolution.height,
      pass1Ms,
      pass2Ms,
      screenProjectedWidthPx: screenWidthPx,
      draftMode: false,
      warnings: warningDetails.map((w) => w.message),
      warningDetails,
    };
  } finally {
    session.free();
  }
}

/**
 * Renders a `cols x rows` (default 3x3) contact sheet PNG sampled evenly across the scene
 * timeline so an agent or reviewer can visually verify camera framing, motion, lighting, and
 * screen readability in ~2 seconds before committing to a full video render.
 */
export async function renderSingleContactSheet(
  options: RenderContactSheetOptions,
  baseScene: SceneConfig,
): Promise<RenderContactSheetResult> {
  const t0 = performance.now();
  const { media, output } = await openFiles(options, baseScene);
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
  const { glbBytes, hdrBytes, meta } = await loadSceneAssets(cellScene);
  const clip = await prepareScreenClip(cellScene, meta, runtime, totalFrames, media);
  const warningDetails: RenderWarning[] = [...(clip?.warnings ?? [])];
  const session = new wasm.MockupSession(glbBytes, hdrBytes, foldRigJson(meta));

  // Pre-decode screen frames only for the sampled indices in one sequential FFmpeg pass.
  const screenFrames = new Map<number, Buffer>();
  const screenW = clip?.fit.texture.width ?? 0;
  const screenH = clip?.fit.texture.height ?? 0;
  if (clip) {
    const reader = clip.openReader(sampledFrameIndices);
    try {
      for (const frameIndex of sampledFrameIndices) {
        screenFrames.set(frameIndex, await reader.frame(clip.frames[frameIndex]!.sourceIndex));
      }
    } finally {
      await reader.close();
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

  const { setupJson, poseJson } = planPass1(cellScene, meta, runtime);
  const pass2ParamsJson = JSON.stringify({
    anisoMaxTaps: runtime.anisoMaxTaps,
    glassReflectionIntensity: cellScene.glassReflectionIntensity ?? runtime.glassReflectionIntensity,
    background: toRustBackground(cellScene.background),
    rgbaOutput: true,
  });

  try {
    for (let idx = 0; idx < sampledFrameIndices.length; idx++) {
      const frameIndex = sampledFrameIndices[idx]!;
      const handle = session.render_pass1_frame(setupJson, poseJson(frameIndex));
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

  await writePng(output, canvas, sheetW, sheetH);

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
    warnings: warningDetails.map((w) => w.message),
    warningDetails,
  };
}

/**
 * Renders a full H.264 MP4 video using 2-Pass split, parallel Pass 1 worker pool,
 * 7-factor compressed Pass 1 cache, and FFmpeg Double-Pipe.
 */
export async function renderSingleVideo(options: RenderVideoOptions, scene: SceneConfig): Promise<RenderVideoResult> {
  const wallStart = performance.now();
  assertEncodable(scene, options.outputPath);
  const { media, output } = await openFiles(options, scene);
  const runtime = resolveRuntimeConfig(options.runtime);
  const wasm = loadWasmBindings();
  const { modelPath, hdrPath, glbBytes, hdrBytes, modelBytesHash, hdrBytesHash, meta } = await loadSceneAssets(scene);
  const { setupJson, poseJson } = planPass1(scene, meta, runtime);

  const cacheDir = options.cache?.directory ?? options.cacheDir ?? runtime.cacheDir;
  const cache =
    options.cache ?? new Pass1Cache(cacheDir, runtime.maxCacheRamBytes, runtime.maxCacheDiskBytes);

  const cacheKey = computePass1CacheKey({
    modelBytesHash,
    hdrBytesHash,
    scene,
    runtime,
  });

  const totalFrames = Math.max(1, Math.round(scene.durationSec * scene.fps));
  const clip = await prepareScreenClip(scene, meta, runtime, totalFrames, media);

  // Phase A: Probe cache for missing Pass 1 frames and render missing ones in parallel worker_threads.
  const tPass1Start = performance.now();
  const missingTasks: Array<{ frameIndex: number; poseJson: string }> = [];
  const preCachedSources = new Map<number, "ram" | "disk">();

  // Pass 1 depends only on the fixed setup and pose. Keep the first index for
  // each exact pose so old cache files and worker output remain compatible.
  const firstByPose = new Map<string, number>();
  const bodyIndices: number[] = [];
  for (let i = 0; i < totalFrames; i++) {
    const pose = poseJson(i);
    const first = firstByPose.get(pose);
    bodyIndices.push(first ?? i);
    if (first !== undefined) continue;
    firstByPose.set(pose, i);
    const existing = await cache.probe(cacheKey, i);
    if (existing) {
      preCachedSources.set(i, existing);
    } else {
      missingTasks.push({ frameIndex: i, poseJson: pose });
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
      await renderMissingPass1GroupsInWorkers({
        glbPath: modelPath,
        foldRigJson: foldRigJson(meta),
        cacheDir,
        groups: [{ hdrPath, cacheKey, setupJson, tasks: missingTasks }],
        workerCount: workerCountUsed,
      });
      pass1RenderedFrames = missingTasks.length;
    } else {
      const session = new wasm.MockupSession(glbBytes, hdrBytes, foldRigJson(meta));
      try {
        for (const task of missingTasks) {
          throwIfCancelled();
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

  // Phase B: Open FFmpeg Double-Pipe (timestamp-mapped screen decode + H.264/AAC encode).
  const encodeOpts: Parameters<typeof openVideoEncodePipe>[0] = {
    outputPath: output.tempPath,
    width: scene.resolution.width,
    height: scene.resolution.height,
    fps: scene.fps,
    crf: runtime.videoCrf,
    preset: runtime.videoPreset,
  };
  if (scene.screenClip?.keepAudio && media && clip?.probe.audio) {
    const { videoStartTime, audio } = clip.probe;
    encodeOpts.audio = {
      path: media.input,
      startSec: videoStartTime + clip.range.sourceStartSec,
      endSec: videoStartTime + clip.range.sourceEndSec,
      delaySec: clip.range.playAtSec,
      durationSec: totalFrames / scene.fps,
      ...audio,
    };
  }
  let encoder: VideoEncoderPipe | null = null;

  const pass2ParamsJson = JSON.stringify({
    anisoMaxTaps: runtime.anisoMaxTaps,
    glassReflectionIntensity: scene.glassReflectionIntensity ?? runtime.glassReflectionIntensity,
    background: toRustBackground(scene.background),
    rgbaOutput: false,
  });

  let pass2AndEncodeMs = 0;
  const screenDecodeW = clip?.fit.texture.width ?? 0;
  const screenDecodeH = clip?.fit.texture.height ?? 0;
  let reader: SourceFrameReader | null = null;

  let pass2ReusedFrames = 0;
  let screenRowsUploaded = 0;
  let uploaded: Buffer | undefined;
  let rgb24: Uint8Array | undefined;
  let visible = false;
  let compositor: VideoCompositor | null = null;
  // One session renders any cache entries found broken; it parses the model once.
  let repair: WasmMockupSessionHandle | null = null;
  try {
    compositor = new wasm.VideoCompositor(pass2ParamsJson); // before any FFmpeg process
    encoder = openVideoEncodePipe(encodeOpts);
    if (clip) reader = clip.openReader(clip.frames.map((_, i) => i));
    for (let i = 0; i < totalFrames; i++) {
      throwIfCancelled();
      const tRead = performance.now();
      const index = bodyIndices[i]!;
      const changedPose = index !== bodyIndices[i - 1];
      if (changedPose) {
        let body = singleBody ?? (await cache.get(cacheKey, index))?.frame;
        singleBody = undefined;
        if (!body) {
          // A disk entry can be corrupt or evicted between probe and consumption.
          repair ??= new wasm.MockupSession(glbBytes, hdrBytes, foldRigJson(meta));
          body = await renderAndStore(repair, index, poseJson(index));
          const hit = preCachedSources.get(index);
          preCachedSources.delete(index); // a pose can stop being a hit only once
          if (hit === "disk") pass1CacheHitsDisk--;
          if (hit === "ram") pass1CacheHitsRam--;
          pass1RenderedFrames++;
        }
        visible = Boolean(JSON.parse(body.metaJson).screens[0]?.visible);
        compositor.set_body(body.metaJson, body.bodyRgba, body.screenAlpha, body.glassSpec);
      }
      pass1Ms += performance.now() - tRead;

      const tP2 = performance.now();
      // Decode every output frame, also behind the phone. Compare with the last upload, not the
      // previous frame, so a change made while the screen was hidden shows when it turns back.
      const screenFrame = clip ? await reader!.frame(clip.frames[i]!.sourceIndex) : undefined;
      let changedUI = false;
      if (visible && screenFrame && screenFrame !== uploaded) {
        if (!uploaded || !uploaded.equals(screenFrame)) {
          const stride = screenDecodeW * 3;
          let start = 0, end = screenFrame.length;
          if (uploaded) {
            const block = 8 * stride;
            while (start + block <= end && screenFrame.compare(uploaded, start, start + block, start, start + block) === 0) start += block;
            while (end - block >= start && screenFrame.compare(uploaded, end - block, end, end - block, end) === 0) end -= block;
          }
          compositor.update_screen(screenFrame.subarray(start, end), screenDecodeW, screenDecodeH, start / stride);
          screenRowsUploaded += (end - start) / stride;
          changedUI = true;
        }
        uploaded = screenFrame;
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
    await verifyOutput(output.tempPath, {
      width: scene.resolution.width,
      height: scene.resolution.height,
      frames: totalFrames,
      fps: scene.fps,
      hasAudio: encodeOpts.audio !== undefined,
    });
    throwIfCancelled();
    await output.publish();
    // The video is in place; failing to trim the cache must not report it as failed.
    await cache.enforceDiskBudget(cacheKey).catch(() => {});
  } finally {
    // After a successful finish() FFmpeg has already exited and abort() does nothing. A cleanup
    // failure must not replace the outcome.
    await encoder?.abort().catch(() => {});
    await reader?.close().catch(() => {});
    await output.discard();
    // Last: after a trap the handles are still borrowed, and free() throws.
    for (const handle of [compositor, repair]) {
      try {
        handle?.free();
      } catch {}
    }
  }

  const result: RenderVideoResult = {
    outputPath: options.outputPath,
    cacheKey,
    step2CacheHit: false,
    step3Applied: false,
    draftMode: false,
    shotCount: 1,
    totalFrames,
    outputTotalFrames: totalFrames,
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
    step3Ms: 0,
    warnings: clip?.warnings.map((w) => w.message) ?? [],
    warningDetails: clip?.warnings ?? [],
  };
  if (clip) {
    result.inputMediaInfo = clip.probe.info;
  }
  return result;
}
