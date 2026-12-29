import { describeMiss, drawPopout, placePopout, surfaceOf, type LiveCard, type ProjectedCard } from "../sequence/popout.js";
import { mkdir, mkdtemp, readdir, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { Worker } from "node:worker_threads";
import { PACKAGE_ROOT } from "../package-root.js";
import { buildAudioFilterGraph, validateSceneAudioInputs } from "../media/audio.js";
import {
  applyOpticalBlurRgba,
  blendRgbaWithOpacityOverRgb24,
  blendRgbaWithOpacityOverRgba,
  evaluateScalarKeyframes,
  renderBackgroundFrameRgb24,
  renderBackgroundFrameRgba,
} from "./blur.js";
import {
  computeDeviceStep1CacheKey,
  computePass1CacheKey,
  computeShotStep2CacheKey,
  explainFullDisk,
  Pass1Cache,
  splitBodyCache,
  sha256Hex,
  Step2Cache,
  type CachedPass1Frame,
  type FileFingerprint,
} from "./cache.js";
import { findWrongDuration, timingOf, type SceneTiming } from "../director/timing.js";
import { findKeyMoments, type KeyMoment, type LeftOutMoment } from "../director/key-moments.js";
import type { RecordingEvent } from "../director/recording.js";
import { drawSheet, type SheetCell } from "../director/sheet.js";
import { forgetContentHashes, hashContent } from "../media/identity.js";
import {
  compositePass2,
  computeEffectiveDeviceBlurPx,
  computeEffectiveDeviceOpacity,
  createShotFrameComposer,
  shotNeedsLayeredComposite,
  type Pass2Bindings,
  type ShotFrameSetup,
} from "./compose-frame.js";
import { drawEmphasis, EMPHASIS_VERSION, placeEmphasis, type PlacedEmphasis } from "./emphasis.js";
import { joinShots } from "./parts.js";
import { Pass2Pool, type ComposedFrame } from "./pass2-pool.js";
import type { RenderWarning } from "../media/clip.js";
import { resolveRuntimeConfig, type RuntimeConfig } from "../config.js";
import {
  checkBinaryVersion,
  decodeBackgroundImageRgb24,
  encodeRgbaToPng,
  probeClip,
  resolveMediaSource,
  openVideoEncodePipe,
  validateBackgroundImage,
  type MediaInfo,
  type VideoEncoderPipe,
  verifyOutput,
} from "../media/ffmpeg.js";
import { renderClipSoundBed } from "../media/clip-sound.js";
import { solveActionShot, type ActionWarning } from "../director/action.js";
import { onCancel, throwIfCancelled, withCancel } from "../cancel.js";
import { changesOf, checkSceneMoments, findDoubtfulMoments, findRepeatedParts, findUnsaid, findTextsCrossingPhones, screenLocator, type MomentIssue, type MomentReport, type MomentScene, type MomentSighting } from "../director/moments.js";
import { prepareOutput, publishOutput } from "../media/publish.js";
import { createLayerClips, openScreenFrames, prepareDeviceClip, type DeviceScreens, type LayerClip, type ScreenFrames } from "../media/screen.js";
import {
  blendRgbaOverRgba,
  createOverlayMeasurer,
  createOverlaySession,
  probeCanvasSupport,
  validateOverlayAssets,
  findOverlayFontProblems,
  getOverlaySlotBounds,
  getSafeZoneRects,
  measureOverlayRectsAtTime,
  type OverlaySession,
} from "./overlay.js";
import type { WorkerShotGroup } from "./pass1-worker.js";
import { computeReferenceScale, resolveFocusZoomTarget, resolveFramingOffset, resolveViewportTransform } from "../scene/presets.js";
import {
  DEFAULT_DEVICE_ID,
  deviceMetaSchema,
  normalizeScene,
  validateScene,
  validateSceneAny,
  type AnySceneConfigInput,
  type BackgroundConfigV2,
  type DeviceMeta,
  type MotionKeyframe,
  type NormalizedTimeline,
  type ResolvedDeviceLayer,
  type ResolvedShot,
  type SafeZonePresetId,
  type SceneConfig,
  type ScreenSegmentConfig,
} from "../scene/schema.js";
import { assertEncodable, renderSingleContactSheet, renderSinglePreview, renderSingleVideo } from "./single-scene.js";
import {
  createInlineStep3Compositor,
  hasStep3Work,
  runStep3FromStep2File,
  type InlineStep3Compositor,
} from "./step3.js";


interface WasmPass1ResultHandle {
  readonly meta_json: string;
  body_rgba(): Uint8Array;
  screen_alpha(): Uint8Array;
  glass_spec(): Uint8Array;
  free(): void;
}

export interface WasmMockupSessionHandle {
  render_pass1_frame(setupJson: string, poseJson: string): WasmPass1ResultHandle;
  free(): void;
}

export interface VideoCompositor {
  set_body(meta: string, rgba: Uint8Array, alpha: Uint8Array, spec: Uint8Array): void;
  update_screen(rgb: Uint8Array, width: number, height: number, row: number): void;
  render(): Uint8Array;
  free(): void;
}

export interface WasmModuleBindings extends Pass2Bindings {
  VideoCompositor: new (params: string) => VideoCompositor;
  MockupSession: new (glbBytes: Uint8Array, hdrBytes?: Uint8Array, foldRigJson?: string) => WasmMockupSessionHandle;
}

/** The hinge of a foldable phone for `MockupSession`, or `undefined` for other phones. */
export function foldRigJson(meta: DeviceMeta): string | undefined {
  return meta.fold ? JSON.stringify(meta.fold) : undefined;
}

let cachedWasmBindings: WasmModuleBindings | null = null;

export function loadWasmBindings(): WasmModuleBindings {
  if (cachedWasmBindings) return cachedWasmBindings;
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
  /** 0 is open and 1 is shut. Only for foldable phones. */
  fold?: number;
}

function findKeyframeSegment(
  sorted: MotionKeyframe[],
  timeSec: number,
): { k0: MotionKeyframe; k1: MotionKeyframe; segT: number } {
  const first = sorted[0]!;
  const last = sorted[sorted.length - 1]!;
  if (timeSec <= first.timeSec) return { k0: first, k1: first, segT: 0 };
  if (timeSec >= last.timeSec) return { k0: last, k1: last, segT: 1 };
  for (let i = 0; i < sorted.length - 1; i++) {
    const a = sorted[i]!;
    const b = sorted[i + 1]!;
    if (timeSec >= a.timeSec && timeSec <= b.timeSec) {
      const span = Math.max(1e-6, b.timeSec - a.timeSec);
      return { k0: a, k1: b, segT: applyEasing((timeSec - a.timeSec) / span, b.easing) };
    }
  }
  return { k0: last, k1: last, segT: 1 };
}

/**
 * The keyframes as one continuous movement. `smooth_spline` passes through a keyframe without stopping,
 * at a speed that fits the keyframes around it and the time between them.
 */
function keyframeBlend(sorted: MotionKeyframe[], timeSec: number): <T extends number | [number, number, number]>(of: (k: MotionKeyframe) => T) => T {
  const { k0, k1, segT } = findKeyframeSegment(sorted, timeSec);
  if (k0 === k1 || k1.easing !== "smooth_spline") {
    return ((of) => {
      const [a, b] = [of(k0), of(k1)];
      return typeof a === "number" ? lerp(a, b as number, segT) : lerp3(a, b as [number, number, number], segT);
    }) as ReturnType<typeof keyframeBlend>;
  }
  const at = sorted.indexOf(k0);
  const before = sorted[at - 1];
  const after = sorted[at + 2];
  const span = Math.max(1e-6, k1.timeSec - k0.timeSec);
  const t = Math.max(0, Math.min(1, (timeSec - k0.timeSec) / span));
  const [t2, t3] = [t * t, t * t * t];
  const blend = (get: (k: MotionKeyframe) => number) => {
    // The path rests at its first and last keyframe.
    const speed = (from: MotionKeyframe | undefined, to: MotionKeyframe | undefined) =>
      from && to ? ((get(to) - get(from)) / Math.max(1e-6, to.timeSec - from.timeSec)) * span : 0;
    return (2 * t3 - 3 * t2 + 1) * get(k0) + (t3 - 2 * t2 + t) * speed(before, k1) + (3 * t2 - 2 * t3) * get(k1) + (t3 - t2) * speed(k0, after);
  };
  return ((of) => {
    if (typeof of(k0) === "number") return blend(of as (k: MotionKeyframe) => number);
    return [0, 1, 2].map((axis) => blend((k) => (of(k) as [number, number, number])[axis]!));
  }) as ReturnType<typeof keyframeBlend>;
}

function evaluateKeyframesPose(
  keyframes: MotionKeyframe[],
  timeSec: number,
  floatAmplitude: number,
  shadowOffsetY?: number,
): FramePosePayload {
  const sorted = [...keyframes].sort((a, b) => a.timeSec - b.timeSec);
  const blend = keyframeBlend(sorted, timeSec);
  const devPos = blend((k) => k.devicePosition);
  const floatOffset = floatAmplitude !== 0 ? Math.sin(timeSec * Math.PI * 0.85) * floatAmplitude : 0;
  const posY = devPos[1] + floatOffset;

  return {
    devicePosition: [devPos[0], posY, devPos[2]],
    deviceRotationDeg: blend((k) => k.deviceRotationDeg),
    deviceScale: blend((k) => k.deviceScale),
    cameraPosition: blend((k) => k.cameraPosition),
    cameraTarget: blend((k) => k.cameraTarget),
    cameraFovDeg: blend((k) => k.cameraFovDeg),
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

interface CameraMoveKey {
  rotationDeg: [number, number, number];
  camera: [number, number, number];
  target: [number, number, number];
  fovDeg: number;
}

/** Camera moves for a 0.16 m tall phone, from the first to the last frame. The last one sets the framing. */
const CAMERA_MOVES: Partial<Record<ResolvedDeviceLayer["motionPreset"], { ease: SceneConfig["motion"]["easing"]; from: CameraMoveKey; to: CameraMoveKey }>> = {
  hero_three_quarter: {
    ease: "ease_in_out_sine",
    from: { rotationDeg: [-2, 24, 5], camera: [0, 0, 0.34], target: [0, 0, 0], fovDeg: 36 },
    to: { rotationDeg: [-2, 14, 2.5], camera: [0, 0, 0.328], target: [0, 0, 0], fovDeg: 36 },
  },
  low_angle_pitch_reveal: {
    ease: "ease_out_cubic",
    from: { rotationDeg: [-58, 0, 0], camera: [0, 0.056, 0.132], target: [0, 0.048, 0], fovDeg: 44 },
    to: { rotationDeg: [-10, 0, 0], camera: [0, 0.002, 0.285], target: [0, 0, 0], fovDeg: 38 },
  },
  diagonal_macro_glide: {
    ease: "ease_in_out_sine",
    from: { rotationDeg: [-48, 28, 36], camera: [-0.012, 0.018, 0.168], target: [-0.006, 0.008, 0], fovDeg: 42 },
    to: { rotationDeg: [-30, 17, 32], camera: [0.014, -0.012, 0.156], target: [0.012, -0.016, 0], fovDeg: 42 },
  },
};

/** Plays a camera move. A negative `rollDeg` mirrors it; a `viewport` sets where the phone is and how big it ends. */
function applyCameraMove(pose: PoseAccumulator, device: ResolvedDeviceLayer, tLinear: number, deviceHeightMeters: number): boolean {
  const move = CAMERA_MOVES[device.motionPreset];
  if (!move) return false;
  const t = applyEasing(tLinear, device.motion.easing === "linear" ? "linear" : move.ease);
  const side = device.motion.rollDeg < 0 ? -1 : 1;
  const { from, to } = move;
  const reach = device.viewport ? pose.camPos[2] / to.camera[2] : deviceHeightMeters / 0.1599;
  const [pitch, yaw, roll] = lerp3(from.rotationDeg, to.rotationDeg, t);
  // With a viewport the phone is in its place at the end, so the sideways part counts from there.
  const [restX, restY] = device.viewport ? to.target : [0, 0];
  const at = (a: [number, number, number], b: [number, number, number]): [number, number, number] => {
    const [x, y, z] = lerp3(a, b, t);
    return [(x - restX) * side * reach, (y - restY) * reach, z * reach];
  };
  const target = at(from.target, to.target);
  pose.rot = [pitch, yaw * side, roll * side];
  pose.camPos = at(from.camera, to.camera);
  pose.camTarget = [pose.camTarget[0] + target[0], pose.camTarget[1] + target[1], pose.camTarget[2] + target[2]];
  if (!device.viewport) pose.fovDeg = lerp(from.fovDeg, to.fovDeg, t);
  return true;
}

function applyLegacyArchetypePose(
  pose: PoseAccumulator,
  motion: ResolvedShot["motion"],
  tLinear: number,
  te: number,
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
      pose.camPos[2] = motion.cameraDistance * (1.0 - 0.25 * zoom);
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
): void {
  if (applyCameraMove(pose, device, tLinear, deviceHeightMeters)) return;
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
  applyLegacyArchetypePose(pose, m, tLinear, te);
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
  if (device.viewport) {
    const vp = resolveViewportTransform({ viewport: device.viewport, deviceHeightMeters, cameraFovDeg: device.motion.cameraFovDeg, aspectRatio });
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
  if (device.viewport) {
    const vp = resolveViewportTransform({ viewport: device.viewport, deviceHeightMeters, cameraFovDeg: base.cameraFovDeg, aspectRatio });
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
): FramePosePayload {
  const pose = computeRigidPose(device, shotFrameCount, localFrameIndex, fps, aspectRatio, deviceHeightMeters, screenSizeMeters);
  if (!device.foldKeyframes) return pose;
  const fold = evaluateScalarKeyframes(device.foldKeyframes, localFrameIndex / Math.max(1, fps), 0);
  return { ...pose, fold: Math.max(0, Math.min(1, fold)) };
}

function computeRigidPose(
  device: ResolvedDeviceLayer,
  shotFrameCount: number,
  localFrameIndex: number,
  fps: number,
  aspectRatio: number,
  deviceHeightMeters: number,
  screenSizeMeters: { widthMeters: number; heightMeters: number } | undefined,
): FramePosePayload {
  const { deviceOffset, targetOffset, camZ, useViewport } = resolveDevicePlacement(device, aspectRatio, deviceHeightMeters);
  if (device.motion.keyframes && device.motion.keyframes.length >= 2) {
    const base = evaluateKeyframesPose(device.motion.keyframes, localFrameIndex / fps, device.motion.floatAmplitude, device.shadow.offsetY);
    return applyPlacementToKeyframePose(base, device, deviceOffset, targetOffset, deviceHeightMeters, aspectRatio);
  }
  const tLinear = shotFrameCount <= 1 ? 0 : localFrameIndex / (shotFrameCount - 1);
  const te = applyEasing(tLinear, device.motion.easing);
  const pose: PoseAccumulator = {
    pos: [...deviceOffset],
    rot: [device.motion.pitchDeg, lerp(device.motion.yawStartDeg, device.motion.yawEndDeg, te), device.motion.rollDeg],
    scale: 1.0,
    camPos: useViewport ? [0, 0, camZ] : [0, 0.045, camZ],
    camTarget: useViewport ? [...targetOffset] : [targetOffset[0], -0.008 + targetOffset[1], targetOffset[2]],
    fovDeg: device.motion.cameraFovDeg,
  };
  applyCommercialShotMotion(pose, device, tLinear, te, deviceOffset, targetOffset, aspectRatio, deviceHeightMeters, screenSizeMeters);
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

export function toRustBackground(bg: BackgroundConfigV2): Record<string, unknown> {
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

export async function loadModelAssets(deviceId: string): Promise<LoadedModelAssets> {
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
  for (const shot of shots) {
    for (const dev of shot.devices) {
      if ((dev.foldKeyframes || dev.coverScreenSegment) && !map.get(dev.deviceId)!.meta.fold) {
        throw new Error(`Shot "${shot.id}": "${dev.deviceId}" does not fold, so foldKeyframes and coverScreenSegment have no use. Pick a device with "fold" in the \`devices\` list.`);
      }
    }
  }
  return map;
}

export async function loadHdrAssetsForShots(shots: ResolvedShot[]): Promise<Map<string, LoadedHdrAsset>> {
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
        .filter((shot): shot is ResolvedShot & { background: { type: "image"; path: string } } => shot.background.type === "image")
        .map((shot) => shot.background.path),
    ),
  ];
  await Promise.all(uniquePaths.map((bgPath) => validateBackgroundImage(bgPath)));
}

async function fingerprintBackgroundImages(
  timeline: NormalizedTimeline,
): Promise<Array<{ shotIndex: number } & FileFingerprint>> {
  const fingerprints: Array<{ shotIndex: number } & FileFingerprint> = [];
  for (const shot of timeline.shots) {
    if (shot.background.type !== "image") continue;
    const bgPath = shot.background.path;
    const sha256 = await hashContent(bgPath).catch(() => {
      throw new Error(`Background image file not found: "${bgPath}"`);
    });
    fingerprints.push({ shotIndex: shot.shotIndex, path: path.resolve(bgPath), sha256 });
  }
  return fingerprints;
}

export function buildDevicePass1SetupJson(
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
    deviceId: device.deviceId,
    ...device.lighting.effects,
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
  model: { glbPath: string; foldRigJson?: string | undefined },
  cacheDir: string,
  groups: WorkerShotGroup[],
  workers: Worker[],
  stop: SharedArrayBuffer,
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const worker = new Worker(workerScriptUrl, { workerData: { ...model, cacheDir, groups, stop } });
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

const WORKER_EXIT_MS = 5000;

async function endWorker(worker: Worker): Promise<void> {
  if (worker.threadId === -1) return;
  let timer: NodeJS.Timeout | undefined;
  await Promise.race([
    new Promise<void>((resolve) => worker.once("exit", () => resolve())),
    new Promise<void>((resolve) => { timer = setTimeout(resolve, WORKER_EXIT_MS); }),
  ]);
  clearTimeout(timer);
  await worker.terminate();
}

export async function renderMissingPass1GroupsInWorkers(params: {
  glbPath: string;
  foldRigJson?: string | undefined;
  cacheDir: string;
  groups: WorkerShotGroup[];
  workerCount: number;
}): Promise<void> {
  const buckets = distributeWorkerBuckets(params.groups, params.workerCount);
  const workerScriptUrl = new URL("./pass1-worker.js", import.meta.url);
  const workers: Worker[] = [];
  const stop = new SharedArrayBuffer(4);
  const stopWorkers = () => Atomics.store(new Int32Array(stop), 0, 1);
  const forget = onCancel(stopWorkers);
  try {
    await Promise.all(
      buckets.map((groups) =>
        spawnPass1Worker(workerScriptUrl, { glbPath: params.glbPath, foldRigJson: params.foldRigJson }, params.cacheDir, groups, workers, stop),
      ),
    );
  } finally {
    forget();
    // They end after their current frame. Ending them at once would leave half-written files in the cache.
    stopWorkers();
    await Promise.all(workers.map((worker) => endWorker(worker)));
  }
}

type Region = { x: number; y: number; width: number; height: number };

/** A text that would leave less than this share of the region is overlapped instead: the action must stay readable. */
const MIN_REGION_SHARE = 0.4;

/** The largest part of `region` beside, above or below `rect`. */
function regionBeside(region: Region, rect: Region): Region {
  const [right, bottom] = [region.x + region.width, region.y + region.height];
  if (rect.x >= right || rect.y >= bottom || rect.x + rect.width <= region.x || rect.y + rect.height <= region.y) return region;
  const parts: Region[] = [
    { ...region, height: rect.y - region.y },
    { ...region, y: rect.y + rect.height, height: bottom - rect.y - rect.height },
    { ...region, width: rect.x - region.x },
    { ...region, x: rect.x + rect.width, width: right - rect.x - rect.width },
  ];
  const area = (part: Region): number => Math.max(0, part.width) * Math.max(0, part.height);
  return parts.reduce((best, part) => (area(part) > area(best) ? part : best));
}

/** The part of the frame clear of platform UI and of the texts shown during the shot. */
async function actionFreeRegion(timeline: NormalizedTimeline, shot: ResolvedShot): Promise<Region> {
  const { width, height } = timeline.resolution;
  const safe = getSafeZoneRects(timeline.safeZone, width, height).safeRect;
  const from = shot.outputStartFrame / timeline.fps;
  const to = from + shot.frameCount / timeline.fps;
  const slotBounds = (slot: "top_safe" | "bottom_safe") => {
    const used = timeline.overlays.some(
      (o) => o.slot === slot && !o.anchor && (o.text || o.counter || o.donut || o.callout) && o.startSec < to && o.endSec > from,
    );
    return used ? getOverlaySlotBounds(slot, width, height, timeline.safeZone) : undefined;
  };
  const top = slotBounds("top_safe");
  const bottom = slotBounds("bottom_safe");
  const y = top ? top.y + top.height : safe.y;
  let region: Region = { x: safe.x, y, width: safe.width, height: (bottom ? bottom.y : safe.y + safe.height) - y };
  const smallest = region.width * region.height * MIN_REGION_SHARE;
  // Titles placed freely. Floating cards belong on top of the phone, so they do not push it away.
  for (const overlay of timeline.overlays) {
    if (!overlay.anchor || !overlay.text || overlay.kind === "callout" || overlay.startSec >= to || overlay.endSec <= from) continue;
    const timeSec = (Math.max(from, overlay.startSec) + Math.min(to, overlay.endSec)) / 2;
    for (const { rect } of await measureOverlayRectsAtTime({ width, height, overlays: [overlay], timeSec })) {
      const rest = regionBeside(region, rect);
      if (rest.width * rest.height >= smallest) region = rest;
    }
  }
  return region;
}

/**
 * Turns each shot's `action` into camera keyframes. Call it on the authored resolution, so that
 * drafts, previews and the final video frame the action the same way.
 */
export async function applyActions(
  timeline: NormalizedTimeline,
): Promise<{ timeline: NormalizedTimeline; warnings: ActionWarning[] }> {
  const actionShots = timeline.shots.filter((shot) => shot.action);
  if (actionShots.length === 0) return { timeline, warnings: [] };
  const assets = await loadModelAssetsForShots(timeline.deviceId, actionShots);
  const warnings: ActionWarning[] = [];
  const shots: ResolvedShot[] = [];
  for (const shot of timeline.shots) {
    if (!shot.action) {
      shots.push(shot);
      continue;
    }
    // The schema allows an action only with one phone and a recording.
    const device = shot.devices[0]!;
    const segment = device.screenSegment!;
    const meta = assets.get(device.deviceId)!.meta;
    const screen = meta.screens[0]!;
    // The probe the frames are mapped with, so both agree on the length. A still image has none.
    const { info, timeline: clip } = await probeClip(await resolveMediaSource(segment.path));
    const endSec = segment.endSec ?? (clip.still ? undefined : clip.endSec);
    const solved = solveActionShot({
      shotId: shot.id,
      frame: timeline.resolution,
      cameraFovDeg: device.motion.cameraFovDeg,
      screen,
      body: { heightMeters: meta.dimensionsMeters.height, depthMeters: meta.dimensionsMeters.depth },
      ...(screen.centreMeters ? { screenCentreMeters: screen.centreMeters } : {}),
      recording: { width: info.displayWidth, height: info.displayHeight },
      fit: segment.fit,
      action: {
        startSec: shot.action.startSec,
        endSec: shot.action.endSec,
        rect: shot.action.rect,
        ...(shot.action.textPx !== undefined ? { textPx: shot.action.textPx } : {}),
        tilt: shot.action.tilt,
      },
      segment: { startSec: segment.startSec, playAtSec: segment.playAtSec, playbackRate: segment.playbackRate, ...(endSec !== undefined ? { endSec } : {}) },
      shotDurationSec: shot.frameCount / timeline.fps,
      fps: timeline.fps,
      ...(device.viewport ? { viewport: device.viewport } : {}),
      freeRegion: await actionFreeRegion(timeline, shot),
    });
    warnings.push(...solved.warnings);
    const framed = <T extends ResolvedShot | ResolvedDeviceLayer>(target: T): T => {
      const { viewport: _viewport, ...rest } = target;
      return {
        ...(rest as T),
        motion: { ...target.motion, keyframes: solved.keyframes, floatAmplitude: solved.floatAmplitude },
        framing: "center",
        focusRect: solved.focusRect,
      };
    };
    shots.push({ ...framed(shot), devices: [{ ...framed(device), actionTarget: solved.target }] });
  }
  return { timeline: { ...timeline, shots }, warnings };
}

/** The files a multi-shot scene reads, which the output must never replace. */
export function sceneInputs(timeline: NormalizedTimeline): string[] {
  const { audio } = timeline;
  const files = [
    ...timeline.shots.flatMap((shot) => [
      ...shot.devices.flatMap((device) => [device.screenSegment?.path, device.coverScreenSegment?.path]),
      shot.background.type === "image" ? shot.background.path : undefined,
    ]),
    ...timeline.overlays.flatMap((overlay) => [overlay.imagePath, overlay.fontPath, overlay.callout?.iconPath]),
    ...[audio?.bgm, audio?.voiceover, ...(audio?.sfx ?? [])].map((track) => track?.path),
  ];
  // A clip may be written "file:path", which names the same file.
  return files.flatMap((file) => (file ? [file.replace(/^file:/i, "")] : []));
}
function clipLabel(shot: ResolvedShot, device: ResolvedDeviceLayer): string {
  return `shot "${shot.id}", device "${device.id}" screen clip`;
}

/** The screen picture of one layer for a single still. */
async function readScreenStill(clip: LayerClip, localFrameIndex: number): Promise<DeviceScreens> {
  const screen = openScreenFrames(clip, [localFrameIndex]);
  try {
    return await screen.at(localFrameIndex);
  } finally {
    await screen.close();
  }
}

/**
 * The version 1.0 scene when the single-scene renderer handles it, else `null`. Draft mode and
 * safe-zone guides exist only in the multi-shot renderer. The Step 2 cache is only for multi-shot
 * scenes, whatever the settings say.
 */
function asSingleScene(
  input: AnySceneConfigInput,
  options: { draft?: boolean; safeZone?: SafeZonePresetId },
): SceneConfig | null {
  const scene = validateSceneAny(input);
  if (scene.schemaVersion === "2.0") return null;
  return options.draft || (options.safeZone && options.safeZone !== "none") ? null : scene;
}

export interface RenderPreviewOptions {
  scene: AnySceneConfigInput;
  /**
   * Draw a small picture of this size without any text, framed as in the full-size video. Used by the
   * critique to see what is behind text.
   */
  textFreeSize?: { width: number; height: number };
  outputPath: string;
  /** Replace an existing file at `outputPath`, which is otherwise an error. */
  overwrite?: boolean;
  progress?: number;
  frameIndex?: number;
  transparent?: boolean;
  draft?: boolean;
  safeZone?: SafeZonePresetId;
  runtime?: Partial<RuntimeConfig>;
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
  /** The same warnings with a stable `code`. Only for version 1.0 scenes. */
  warningDetails?: RenderWarning[];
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
  const handle = session.render_pass1_frame(
    buildDevicePass1SetupJson(timeline, device, runtime),
    JSON.stringify(computeDeviceFramePose(device, shot.frameCount, localFrameIndex, timeline.fps, aspect, meta.dimensionsMeters.height, screenDim)),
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

/** Project a guarded UV rectangle on each visible planar piece, before raster clipping. */
export function croppedEdges(matrix: number[], range: [number, number], inset: number, width: number, height: number): string[] {
  const m = invert3(matrix);
  const edges = new Set<string>();
  const left = Math.max(inset, range[0]), right = Math.min(1 - inset, range[1]);
  if (left >= right) return [];
  if (!m) return ["unprojectable"];
  for (const u of [left, right]) for (const v of [inset, 1 - inset]) {
    const w = m[6]! * u + m[7]! * v + m[8]!;
    if (w <= 1e-5) return ["unprojectable"];
    const x = (m[0]! * u + m[1]! * v + m[2]!) / w;
    const y = (m[3]! * u + m[4]! * v + m[5]!) / w;
    if (x < 0) edges.add("left");
    if (x > width) edges.add("right");
    if (y < 0) edges.add("top");
    if (y > height) edges.add("bottom");
  }
  return [...edges];
}

export interface ProjectedCheckpoint {
  displayCrops?: { display: string; edges: string[] }[];
  cropOnly?: boolean;
  shotId: string;
  shotIndex: number;
  deviceLayerId?: string;
  outputFrameIndex: number;
  timeSec: number;
  yawDeg: number;
  /** How far the phone is turned away from upright and facing the camera, whichever of the two moves. 0 for a graphic shot. */
  viewAngleDeg: number;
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
    /** 0: the main display, in several pieces when it bends. 1: the outer display. */
    screen_id: number;
    visible: boolean;
    screen_bbox: { x: number; y: number; w: number; h: number };
    projected_width_px: number;
    homography_px_to_uv: number[];
    u_range: [number, number];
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

function viewAngleDeg(pose: ReturnType<typeof computeDeviceFramePose>): number {
  const [sx, sy, sz] = pose.deviceRotationDeg.map((deg) => Math.sin((deg * Math.PI) / 180)) as [number, number, number];
  const [cx, cy, cz] = pose.deviceRotationDeg.map((deg) => Math.cos((deg * Math.PI) / 180)) as [number, number, number];
  // The phone's own axes in the world; the renderer turns it about x, then y, then z.
  const phone = [
    [cy * cz, cx * sz + sx * sy * cz, sx * sz - cx * sy * cz],
    [-cy * sz, cx * cz - sx * sy * sz, sx * cz + cx * sy * sz],
    [sy, -sx * cy, cx * cy],
  ];
  const unit = (v: number[]) => v.map((n) => n / Math.max(1e-9, Math.hypot(...v)));
  const back = unit(pose.cameraPosition.map((n, i) => n - pose.cameraTarget[i]!));
  const right = unit([back[2]!, 0, -back[0]!]);
  const up = [back[1]! * right[2]! - back[2]! * right[1]!, back[2]! * right[0]! - back[0]! * right[2]!, back[0]! * right[1]! - back[1]! * right[0]!];
  const trace = [right, up, back].reduce((sum, axis, i) => sum + axis.reduce((dot, n, j) => dot + n * phone[i]![j]!, 0), 0);
  return (Math.acos(Math.max(-1, Math.min(1, (trace - 1) / 2))) * 180) / Math.PI;
}

/** Draws one phone small and quickly, to learn where its displays are in the frame. */
function probePass1(
  session: WasmMockupSessionHandle,
  probeTimeline: NormalizedTimeline,
  shot: ResolvedShot,
  device: ResolvedDeviceLayer,
  localFrame: number,
  probeRuntime: RuntimeConfig,
  meta: DeviceMeta,
): { pose: ReturnType<typeof computeDeviceFramePose>; parsed: ParsedPass1Meta } {
  const aspect = probeTimeline.resolution.width / probeTimeline.resolution.height;
  const screenDim = meta.screens[0] ? { widthMeters: meta.screens[0].widthMeters, heightMeters: meta.screens[0].heightMeters } : undefined;
  const pose = computeDeviceFramePose(device, shot.frameCount, localFrame, probeTimeline.fps, aspect, meta.dimensionsMeters.height, screenDim);
  const handle = session.render_pass1_frame(buildDevicePass1SetupJson(probeTimeline, device, probeRuntime), JSON.stringify(pose));
  try {
    const parsed = JSON.parse(handle.meta_json) as ParsedPass1Meta;
    // From behind, a few pixels of the display can show through gaps of the model. Then its picture is mirrored.
    for (const screen of parsed.screens) screen.visible &&= determinant3(screen.homography_px_to_uv) > 0;
    return { pose, parsed };
  } finally {
    handle.free();
  }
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
  const { pose, parsed } = probePass1(session, probeTimeline, shot, device, localFrame, probeRuntime, meta);
  const scr = parsed.screens[0];
  const outputFrameIndex = Math.min(probeTimeline.outputTotalFrames - 1, shot.outputStartFrame + localFrame);
  const fullWidth = Math.round(probeTimeline.resolution.width * scaleX);
  const fullHeight = Math.round(probeTimeline.resolution.height * scaleY);
  return {
    shotId: shot.id, shotIndex: shot.shotIndex, deviceLayerId: device.id, outputFrameIndex,
    timeSec: outputFrameIndex / probeTimeline.fps, yawDeg: pose.deviceRotationDeg[1], viewAngleDeg: viewAngleDeg(pose),
    effectiveBlurPx: computeEffectiveDeviceBlurPx(device, localFrame, probeTimeline.fps, fullWidth, fullHeight),
    displayCrops: parsed.screens.flatMap(screen => {
      const cover = screen.screen_id === 1;
      const segment = cover ? device.coverScreenSegment ?? device.screenSegment : device.screenSegment;
      if (!screen.visible || !segment) return [];
      const edges = croppedEdges(screen.homography_px_to_uv, screen.u_range, segment.fit === "safe" ? 0.07 : 0,
        probeTimeline.resolution.width, probeTimeline.resolution.height);
      return edges.length ? [{ display: cover ? "cover" : "screen", edges }] : [];
    }),
    screenVisible: Boolean(scr?.visible),
    screenBbox: scaleBbox(scr?.screen_bbox, scaleX, scaleY),
    deviceBbox: scaleBbox({ x: parsed.bboxX, y: parsed.bboxY, w: parsed.bboxW, h: parsed.bboxH }, scaleX, scaleY),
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
    timeSec: outputFrameIndex / probeTimeline.fps, yawDeg: 0, viewAngleDeg: 0, effectiveBlurPx: 0, screenVisible: false,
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
  if (params.shot.kind === "graphic" || params.shot.devices.length === 0) {
    return frames.map((lf) => makeGraphicCheckpoint(params.probeTimeline, params.shot, lf));
  }
  const results: ProjectedCheckpoint[] = [];
  for (const device of params.shot.devices) {
    const modelAssets = params.modelAssetsById.get(device.deviceId)!;
    const hdrAsset = params.hdrMap.get(device.lighting.envPreset)!;
    const sKey = `${device.deviceId}|${hdrAsset.hdrPath}`;
    const session = params.sessionsByKey.get(sKey) ?? new params.wasm!.MockupSession(modelAssets.glbBytes, hdrAsset.hdrBytes, foldRigJson(modelAssets.meta));
    params.sessionsByKey.set(sKey, session);
    const samples = new Set(frames);
    if (params.probeTimeline.schemaVersion === "2.0" && (device.screenSegment || device.coverScreenSegment)) {
      const last = params.shot.frameCount - 1;
      samples.add(0).add(last).add(Math.floor(last / 2));
      for (const key of device.motion.keyframes ?? []) {
        samples.add(Math.min(last, Math.max(0, Math.round(key.timeSec * params.probeTimeline.fps))));
      }
    }
    for (const lf of samples) {
      const point = projectSingleCheckpoint(session, params.probeTimeline, params.shot, device, lf, params.probeRuntime, params.scaleX, params.scaleY, modelAssets.meta);
      if (!frames.includes(lf)) point.cropOnly = true;
      results.push(point);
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

/** Row-major 3x3 inverse, or `null` for a display seen exactly from its edge. */
function determinant3([a, b, c, d, e, f, g, h, i]: number[]): number {
  return a! * (e! * i! - f! * h!) + b! * (f! * g! - d! * i!) + c! * (d! * h! - e! * g!);
}

function invert3([a, b, c, d, e, f, g, h, i]: number[]): number[] | null {
  const [A, B, C] = [e! * i! - f! * h!, f! * g! - d! * i!, d! * h! - e! * g!];
  const det = a! * A + b! * B + c! * C;
  if (!Number.isFinite(1 / det)) return null;
  return [A, c! * h! - b! * i!, b! * f! - c! * e!, B, a! * i! - c! * g!, c! * d! - a! * f!, C, b! * g! - a! * h!, a! * e! - b! * d!].map((n) => n / det);
}

/**
 * Checks what a finished video must get right about its content: template text, and the moments the scene
 * names in `recordings`. Takes the timeline of `applyActions`.
 */
export async function checkMoments(timeline: NormalizedTimeline, runtimeOverrides?: Partial<RuntimeConfig>): Promise<MomentReport> {
  if (timeline.recordings.length === 0) return { issues: findUnsaid(timeline), sightings: [] };
  return withMomentScene(timeline, runtimeOverrides, checkSceneMoments);
}

/** Parts of a recording that play in more than one shot, texts that a moving phone passes under, and moments that do not fit their recording. Takes seconds, so only `critique` asks. */
export async function checkStaging(timeline: NormalizedTimeline, runtimeOverrides?: Partial<RuntimeConfig>): Promise<MomentIssue[]> {
  if (timeline.shots.every((shot) => shot.kind !== "device")) return [];
  return withMomentScene(timeline, runtimeOverrides, async (scene) => [...(await findRepeatedParts(scene)), ...findTextsCrossingPhones(scene), ...(await findDoubtfulMoments(timeline))]);
}

async function withMomentScene<T>(timeline: NormalizedTimeline, runtimeOverrides: Partial<RuntimeConfig> | undefined, use: (scene: MomentScene) => Promise<T>): Promise<T> {
  const runtime: RuntimeConfig = { ...resolveRuntimeConfig(runtimeOverrides), msaaSamples: 1 };
  const { width, height } = timeline.resolution;
  const probeW = Math.max(120, Math.min(180, width)) & ~1;
  const probeH = Math.max(120, Math.round((probeW * height) / width) & ~1);
  const probeTimeline: NormalizedTimeline = { ...timeline, resolution: { width: probeW, height: probeH } };
  const deviceShots = timeline.shots.filter((shot) => shot.kind === "device");
  const [assets, hdrMap, measurer] = await Promise.all([
    loadModelAssetsForShots(timeline.deviceId, deviceShots),
    loadHdrAssetsForShots(deviceShots),
    createOverlayMeasurer({ width, height, overlays: timeline.overlays, layoutSafeZone: timeline.safeZone }),
  ]);
  const prepareClip = createLayerClips(timeline.fps, runtime, []);
  const wasm = loadWasmBindings();
  const sessions = new Map<string, WasmMockupSessionHandle>();
  const projected = new Map<string, ParsedPass1Meta["screens"]>();
  const screensAt = (shot: ResolvedShot, deviceIndex: number, localFrame: number): ParsedPass1Meta["screens"] => {
    const key = `${shot.shotIndex}|${deviceIndex}|${localFrame}`;
    let screens = projected.get(key);
    if (!screens) {
      const device = shot.devices[deviceIndex]!;
      const model = assets.get(device.deviceId)!;
      const hdr = hdrMap.get(device.lighting.envPreset)!;
      const sessionKey = `${device.deviceId}|${hdr.hdrPath}`;
      const session = sessions.get(sessionKey) ?? new wasm.MockupSession(model.glbBytes, hdr.hdrBytes, foldRigJson(model.meta));
      sessions.set(sessionKey, session);
      screens = probePass1(session, probeTimeline, shot, device, localFrame, runtime, model.meta).parsed.screens;
      projected.set(key, screens);
    }
    return screens;
  };
  const place = (m: number[] | null, u: number, v: number): [number, number] | null => {
    const w = m ? m[6]! * u + m[7]! * v + m[8]! : 0;
    if (!m || w <= 1e-5) return null;
    return [((m[0]! * u + m[1]! * v + m[2]!) / w) * (width / probeW), ((m[3]! * u + m[4]! * v + m[5]!) / w) * (height / probeH)];
  };
  /** Whether a phone, seen from any side, lies at a point of the frame. */
  const bodyAt = (shot: ResolvedShot, deviceIndex: number, localFrame: number): ((x: number, y: number) => boolean) => {
    const { dimensionsMeters: body, screens: displays } = assets.get(shot.devices[deviceIndex]!.deviceId)!.meta;
    const main = displays[0];
    const pieces = screensAt(shot, deviceIndex, localFrame).map(({ screen_id, homography_px_to_uv, u_range }) => {
      const own = displays[screen_id];
      // The body reaches beyond a display by the bezel. The back is nearer to the camera when it is seen, so it looks larger.
      const parallax = determinant3(homography_px_to_uv) > 0 ? 0 : body.depth * 0.3;
      const rim = (side: "width" | "height", key: "widthMeters" | "heightMeters") => (main && own ? (Math.max(0, body[side] - main[key]) / 2 + parallax) / own[key] : 0);
      return { locate: screenLocator(homography_px_to_uv), toPixel: invert3(homography_px_to_uv), u_range, rimU: rim("width", "widthMeters"), rimV: rim("height", "heightMeters") };
    });
    return (x, y) => pieces.some(({ locate, toPixel, u_range, rimU, rimV }) => {
      const uv = locate((x * probeW) / width, (y * probeH) / height);
      return uv !== null && uv[0] >= u_range[0] - rimU && uv[0] <= u_range[1] + rimU && uv[1] >= -rimV && uv[1] <= 1 + rimV && place(toPixel, ...uv) !== null;
    });
  };
  try {
    return await use({
      timeline,
      clipsOf: async (shot, deviceIndex) => {
        const device = shot.devices[deviceIndex]!;
        return prepareDeviceClip(prepareClip, device, assets.get(device.deviceId)!.meta, shot.frameCount, clipLabel(shot, device));
      },
      viewAt: (shot, deviceIndex, localFrame, display) => {
        const device = shot.devices[deviceIndex]!;
        const pieces = screensAt(shot, deviceIndex, localFrame)
          .filter((screen) => screen.screen_id === (display === "cover" ? 1 : 0))
          .map((screen) => ({ ...screen, toPixel: invert3(screen.homography_px_to_uv) }));
        return {
          toFrame: (u, v) => {
            const piece = pieces.find(({ visible, u_range }) => visible && u >= u_range[0] - 1e-6 && u <= u_range[1] + 1e-6);
            return piece ? place(piece.toPixel, u, v) : null;
          },
          covers: bodyAt(shot, deviceIndex, localFrame),
          inFront: shot.devices.slice(deviceIndex + 1).map((_, i) => bodyAt(shot, deviceIndex + 1 + i, localFrame)),
          blurPx: computeEffectiveDeviceBlurPx(device, localFrame, timeline.fps, width, height),
          opacity: computeEffectiveDeviceOpacity(device, localFrame, timeline.fps),
        };
      },
      overlaysAt: (timeSec) => measurer.measureAtTime(timeSec),
    });
  } finally {
    for (const session of sessions.values()) session.free();
  }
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
  clip?: LayerClip;
}): Promise<{ devRgba: Uint8Array; body: CachedPass1Frame; picture: DeviceScreens["main"]; pass1Ms: number; screenWidthPx: number; opacity: number }> {
  const { width, height } = params.timeline.resolution;
  const modelAssets = params.modelAssetsById.get(params.dev.deviceId)!;
  const hdrAsset = params.hdrMap.get(params.dev.lighting.envPreset)!;
  const sKey = `${params.dev.deviceId}|${hdrAsset.hdrPath}`;
  const session = params.sessionsByKey.get(sKey) ?? new params.wasm.MockupSession(modelAssets.glbBytes, hdrAsset.hdrBytes, foldRigJson(modelAssets.meta));
  params.sessionsByKey.set(sKey, session);
  const { cachedFrame, pass1Ms, screenWidthPx } = renderSingleDeviceFramePass1(session, params.timeline, params.shot, params.dev, params.localFrameIndex, params.runtime, modelAssets.meta);
  const screen = params.clip ? await readScreenStill(params.clip, params.localFrameIndex) : {};
  const paramsJson = JSON.stringify({ anisoMaxTaps: params.runtime.anisoMaxTaps, glassReflectionIntensity: params.dev.glassReflectionIntensity ?? params.shot.glassReflectionIntensity ?? params.runtime.glassReflectionIntensity, background: params.layered ? { type: "transparent" } : toRustBackground(params.shot.background), rgbaOutput: true });
  let devRgba = compositePass2(params.wasm, cachedFrame, screen, params.layered ? undefined : params.bgRgb, paramsJson);
  const blurPx = computeEffectiveDeviceBlurPx(params.dev, params.localFrameIndex, params.timeline.fps, width, height);
  if (blurPx > 0.4) devRgba = applyOpticalBlurRgba(devRgba, width, height, blurPx);
  return { devRgba, body: cachedFrame, picture: screen.main, pass1Ms, screenWidthPx, opacity: computeEffectiveDeviceOpacity(params.dev, params.localFrameIndex, params.timeline.fps) };
}

interface DevicePreviewParams {
  card?: ProjectedCard["effect"] | undefined;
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
  const t2Start = performance.now();
  const clipWarnings: string[] = [];
  const prepareClip = createLayerClips(params.timeline.fps, params.runtime, clipWarnings);
  const clips = new Map<ResolvedDeviceLayer, LayerClip>();
  try {
    for (const dev of params.shot.devices) {
      const clip = await prepareDeviceClip(prepareClip, dev, params.modelAssetsById.get(dev.deviceId)!.meta, params.shot.frameCount, clipLabel(params.shot, dev));
      const layer = await renderPreviewDeviceLayer({ ...(clip ? { clip } : {}), wasm, sessionsByKey, timeline: params.timeline, shot: params.shot, dev, localFrameIndex: params.localFrameIndex, layered, ...(params.bgRgb ? { bgRgb: params.bgRgb } : {}), modelAssetsById: params.modelAssetsById, hdrMap: params.hdrMap, runtime: params.runtime });
      totalPass1Ms += layer.pass1Ms;
      maxScreenW = Math.max(maxScreenW, layer.screenWidthPx);
      if (finalRgba) blendRgbaWithOpacityOverRgba(finalRgba, layer.devRgba, layer.opacity);
      else finalRgba = layer.devRgba;
      const { body, picture, opacity } = layer;
      const index = params.shot.devices.indexOf(dev);
      if (params.card && clip) {
        const card = { effect: params.card, fit: clip.fit };
        const timeSec = params.localFrameIndex / params.timeline.fps;
        if (drawPopout(card, timeSec, body, picture, finalRgba, width, height, 4) === false) {
          const place = placePopout(card, timeSec, surfaceOf(body), !!picture, width, height);
          throw Error(`Preview popout outside visible area: shot "${params.shot.id}", frame ${params.localFrameIndex}` + (place.state === "miss" ? `: ${describeMiss(place)} [${place.reason}]` : ""));
        }
      }
      if (clip) clips.set(dev, clip);
      if (params.shot.emphasis?.some((item) => item.device === dev.id)) {
        const items = await placeEmphasis({ ...params.shot, emphasis: params.shot.emphasis.filter((item) => item.device === dev.id) }, clips, params.timeline.fps);
        drawEmphasis({ items, index, localFrame: params.localFrameIndex, fps: params.timeline.fps, body, picture, out: finalRgba, width, height, stride: 4, opacity });
      }
    }
    const rgba = finalRgba ?? new Uint8Array(width * height * 4);
    const warnings = maxScreenW > 0 && maxScreenW < params.runtime.minScreenPx ? [`Projected screen width (${Math.round(maxScreenW)}px) is below minScreenPx (${params.runtime.minScreenPx}px); UI text may look small.`] : [];
    const overlayRgba = params.overlaySession.renderFrameRgba(params.frameIndex / params.timeline.fps);
    if (overlayRgba) blendRgbaOverRgba(rgba, overlayRgba);
    await mkdir(path.dirname(path.resolve(params.outputPath)), { recursive: true });
    await encodeRgbaToPng(rgba, width, height, params.outputPath);
    return { outputPath: params.outputPath, width, height, pass1Ms: totalPass1Ms, pass2Ms: Math.max(0, performance.now() - t2Start - totalPass1Ms), screenProjectedWidthPx: maxScreenW, draftMode: params.draftMode, warnings: [...clipWarnings, ...warnings] };
  } finally {
    for (const s of sessionsByKey.values()) s.free();
  }
}

export async function renderPreview(options: RenderPreviewOptions): Promise<RenderPreviewResult> {
  return renderSequenceStill(options);
}
/** A still draws one shot. During a transition the video shows two, so the picture must not be judged alone. */
export function describeTransitionFrame(timeline: NormalizedTimeline, frame: number): string | undefined {
  const { shot, localFrameIndex } = locateShotForOutputFrame(timeline, frame);
  const { type, overlapFrames } = shot.transitionIn;
  const before = timeline.shots[shot.shotIndex - 1];
  if (!before || type === "cut" || localFrameIndex >= overlapFrames) return undefined;
  const see = type === "crossfade" ? "contact-sheet --key-moments draws both" : "no still draws this movement: look at a render, for example with --draft";
  return `This frame lies in the ${type} from "${before.id}" to "${shot.id}", and only "${shot.id}" is drawn here. The video shows both; ${see}.`;
}

export async function renderSequenceStill(options:RenderPreviewOptions,card?:ProjectedCard["effect"]):Promise<RenderPreviewResult>{
  const single = card?undefined:asSingleScene(options.scene, options);
  if (single) return renderSinglePreview(options, single);
  const draftMode = Boolean(options.draft);
  const safeZone: SafeZonePresetId = options.safeZone ?? "none";
  const actions = await applyActions(normalizeScene(options.scene));
  const drafted = applyDraftTransform(actions.timeline, resolveRuntimeConfig(options.runtime), draftMode);
  const { runtime } = drafted;
  const timeline = options.textFreeSize
    ? { ...drafted.timeline, resolution: options.textFreeSize, overlays: [] }
    : drafted.timeline;
  const frameIndex = options.frameIndex !== undefined
    ? Math.max(0, Math.min(timeline.outputTotalFrames - 1, Math.round(options.frameIndex)))
    : Math.round(Math.max(0, Math.min(1, options.progress ?? 0.5)) * (timeline.outputTotalFrames - 1));
  const { shot, localFrameIndex } = locateShotForOutputFrame(timeline, frameIndex);
  const halfDrawn = describeTransitionFrame(timeline, frameIndex);
  return publishOutput(options.outputPath, options.overwrite, sceneInputs(timeline), async (tempPath) => {
  await validateOverlayAssets(timeline.overlays);
  const [modelAssetsById, hdrMap, overlaySession] = await Promise.all([
    loadModelAssetsForShots(timeline.deviceId, [shot]),
    loadHdrAssetsForShots([shot]),
    createOverlaySession({ width: timeline.resolution.width, height: timeline.resolution.height, overlays: timeline.overlays, edgeScrims: timeline.edgeScrims, safeZone, layoutSafeZone: timeline.safeZone }),
  ]);
  const transparentBg = options.transparent !== false;
  const bgRgb = !transparentBg && shot.background.type === "image"
    ? await decodeBackgroundImageRgb24({ imagePath: shot.background.path, width: timeline.resolution.width, height: timeline.resolution.height, blur: shot.background.blur })
    : undefined;
  const result = shot.kind === "graphic"
    ? await renderGraphicPreviewPng({ timeline, shot, frameIndex, localFrameIndex, transparentBg, ...(bgRgb ? { bgRgb } : {}), overlaySession, outputPath: tempPath, draftMode })
    : await renderDevicePreviewPng({ card, timeline, shot, frameIndex, localFrameIndex, transparentBg, ...(bgRgb ? { bgRgb } : {}), modelAssetsById, hdrMap, overlaySession, runtime, outputPath: tempPath, draftMode });
  await verifyOutput(tempPath, { ...timeline.resolution, frames: 1 });
  return { ...result, ...withActionWarnings([...result.warnings, ...(halfDrawn ? [halfDrawn] : [])], actions.warnings), outputPath: options.outputPath };
  });
}

/** Adds the camera warnings of `action` shots to a result. */
function withActionWarnings(warnings: string[] | undefined, action: ActionWarning[]): { warnings?: string[]; warningDetails?: RenderWarning[] } {
  if (action.length === 0) return warnings ? { warnings } : {};
  return { warnings: [...(warnings ?? []), ...action.map((w) => w.message)], warningDetails: action };
}

export interface RenderContactSheetOptions {
  scene: AnySceneConfigInput;
  outputPath: string;
  /** Replace an existing file at `outputPath`. Only for version 1.0 scenes, where an existing file is
   * otherwise an error; version 2.0 scenes always replace it. */
  overwrite?: boolean;
  cols?: number;
  rows?: number;
  cellWidth?: number;
  gapPx?: number;
  /**
   * Instead of frames at even distances: those where a text, an effect, the app or the shot changes, with
   * labels. Only for version 2.0 scenes; `cols` and `rows` do not apply.
   */
  keyMoments?: boolean;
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
  /** With `keyMoments`: what each picture shows, in the order of the sheet. */
  keyMoments?: KeyMoment[];
  /** What changes too, but has no picture: the sheet holds 30, and three unnamed changes of the app for each shot. */
  keyMomentsLeftOut?: LeftOutMoment[];
  elapsedMs: number;
  warnings: string[];
  /** The same warnings with a stable `code`. Only for version 1.0 scenes. */
  warningDetails?: RenderWarning[];
}

/** One shot in one frame. A frame inside a crossfade has two. */
interface SheetSample {
  id: string;
  shot: ResolvedShot;
  localFrame: number;
}

interface SheetFrame {
  frame: number;
  shown: SheetSample;
  /** The shot that is fading out, and how much of the new one covers it. */
  leaving?: { sample: SheetSample; covered: number };
}

function sheetFrame(timeline: NormalizedTimeline, frame: number): SheetFrame {
  const { shot, localFrameIndex } = locateShotForOutputFrame(timeline, frame);
  const shown = { id: String(frame), shot, localFrame: localFrameIndex };
  const { type, overlapFrames } = shot.transitionIn;
  const before = timeline.shots[shot.shotIndex - 1];
  if (type !== "crossfade" || localFrameIndex >= overlapFrames || !before) return { frame, shown };
  const localFrame = Math.min(before.frameCount - 1, frame - before.outputStartFrame);
  return { frame, shown, leaving: { sample: { id: `${frame}-leaving`, shot: before, localFrame }, covered: (localFrameIndex + 1) / (overlapFrames + 1) } };
}

async function decodeSampledScreenFrames(
  timeline: NormalizedTimeline,
  samples: readonly SheetSample[],
  modelAssetsById: Map<string, LoadedModelAssets>,
  runtime: RuntimeConfig,
  warnings: string[],
  emphasis?: Map<ResolvedShot, PlacedEmphasis[]>,
): Promise<Map<string, DeviceScreens>> {
  const screenFrames = new Map<string, DeviceScreens>();
  const sampledByShot = new Map<number, SheetSample[]>();
  for (const sample of samples) sampledByShot.set(sample.shot.shotIndex, [...(sampledByShot.get(sample.shot.shotIndex) ?? []), sample]);
  const prepareClip = createLayerClips(timeline.fps, runtime, warnings);
  for (const [shotIdx, items] of sampledByShot.entries()) {
    const shot = timeline.shots[shotIdx]!;
    const ordered = [...items].sort((a, b) => a.localFrame - b.localFrame);
    const clips = new Map<ResolvedDeviceLayer, LayerClip>();
    for (const dev of shot.devices) {
      const clip = await prepareDeviceClip(prepareClip, dev, modelAssetsById.get(dev.deviceId)!.meta, shot.frameCount, clipLabel(shot, dev));
      if (!clip) continue;
      clips.set(dev, clip);
      const screen = openScreenFrames(clip, ordered.map((item) => item.localFrame));
      try {
        for (const item of ordered) {
          screenFrames.set(`${item.id}:${dev.id}`, await screen.at(item.localFrame));
        }
      } finally {
        await screen.close();
      }
    }
    if (emphasis && shot.emphasis) emphasis.set(shot, await placeEmphasis(shot, clips, timeline.fps));
  }
  return screenFrames;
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
  wasm: WasmModuleBindings;
  cellTimeline: NormalizedTimeline;
  frames: SheetFrame[];
  modelAssetsById: Map<string, LoadedModelAssets>;
  hdrMap: Map<string, LoadedHdrAsset>;
  screenFrames: Map<string, DeviceScreens>;
  emphasis: Map<ResolvedShot, PlacedEmphasis[]>;
  overlaySession: OverlaySession;
  runtime: RuntimeConfig;
}

function renderSingleSheetCellRgba(
  params: SheetCellContext,
  { id, shot, localFrame: localFrameIndex }: SheetSample,
  bgRgb: Buffer | undefined,
  sessionsByKey: Map<string, WasmMockupSessionHandle>,
): Uint8Array {
  const { width: cellWidth, height: cellHeight } = params.cellTimeline.resolution;
  const localSec = localFrameIndex / params.cellTimeline.fps;
  if (shot.kind === "graphic" || shot.devices.length === 0) {
    return renderBackgroundFrameRgba(shot.background, cellWidth, cellHeight, shot.backgroundOrbs, localSec, bgRgb);
  }
  const layered = shotNeedsLayeredComposite(shot);
  let finalRgba = layered ? renderBackgroundFrameRgba(shot.background, cellWidth, cellHeight, shot.backgroundOrbs, localSec, bgRgb) : null;
  for (const dev of shot.devices) {
    const modelAssets = params.modelAssetsById.get(dev.deviceId)!;
    const hdrAsset = params.hdrMap.get(dev.lighting.envPreset)!;
    const sKey = `${dev.deviceId}|${hdrAsset.hdrPath}`;
    const session = sessionsByKey.get(sKey) ?? new params.wasm.MockupSession(modelAssets.glbBytes, hdrAsset.hdrBytes, foldRigJson(modelAssets.meta));
    sessionsByKey.set(sKey, session);
    const { cachedFrame } = renderSingleDeviceFramePass1(session, params.cellTimeline, shot, dev, localFrameIndex, params.runtime, modelAssets.meta);
    const cellParams = JSON.stringify({ anisoMaxTaps: params.runtime.anisoMaxTaps, glassReflectionIntensity: dev.glassReflectionIntensity ?? shot.glassReflectionIntensity ?? params.runtime.glassReflectionIntensity, background: layered ? { type: "transparent" } : toRustBackground(shot.background), rgbaOutput: true });
    const scrEntry = params.screenFrames.get(`${id}:${dev.id}`);
    let devRgba = compositePass2(params.wasm, cachedFrame, scrEntry ?? {}, layered ? undefined : bgRgb, cellParams);
    const blurPx = computeEffectiveDeviceBlurPx(dev, localFrameIndex, params.cellTimeline.fps, cellWidth, cellHeight);
    if (blurPx > 0.4) devRgba = applyOpticalBlurRgba(devRgba, cellWidth, cellHeight, blurPx);
    const op = computeEffectiveDeviceOpacity(dev, localFrameIndex, params.cellTimeline.fps);
    if (finalRgba) blendRgbaWithOpacityOverRgba(finalRgba, devRgba, op);
    else finalRgba = devRgba;
    const items = params.emphasis.get(shot);
    if (items) drawEmphasis({ items, index: shot.devices.indexOf(dev), localFrame: localFrameIndex, fps: params.cellTimeline.fps, body: cachedFrame, picture: scrEntry?.main, out: finalRgba, width: cellWidth, height: cellHeight, stride: 4, opacity: op, lenient: true });
  }
  return finalRgba ?? new Uint8Array(cellWidth * cellHeight * 4);
}

async function renderContactSheetCells(params: SheetCellContext, use: (rgba: Uint8Array, index: number) => void): Promise<void> {
  const { width: cellWidth, height: cellHeight } = params.cellTimeline.resolution;
  const sessionsByHdr = new Map<string, WasmMockupSessionHandle>();
  const bgCacheByShot = new Map<number, Buffer>();
  try {
    const draw = async (sample: SheetSample) => {
      const { shot } = sample;
      if (shot.background.type === "image" && !bgCacheByShot.has(shot.shotIndex)) {
        bgCacheByShot.set(shot.shotIndex, await decodeBackgroundImageRgb24({ imagePath: shot.background.path, width: cellWidth, height: cellHeight, blur: shot.background.blur }));
      }
      return renderSingleSheetCellRgba(params, sample, bgCacheByShot.get(shot.shotIndex), sessionsByHdr);
    };
    for (const [index, { frame, shown, leaving }] of params.frames.entries()) {
      let cellRgba = await draw(shown);
      if (leaving) {
        const below = await draw(leaving.sample);
        cellRgba = cellRgba.map((value, i) => Math.round(below[i]! + (value - below[i]!) * leaving.covered));
      }
      const overlayRgba = params.overlaySession.renderFrameRgba(frame / params.cellTimeline.fps);
      if (overlayRgba) blendRgbaOverRgba(cellRgba, overlayRgba);
      use(cellRgba, index);
    }
  } finally {
    for (const session of sessionsByHdr.values()) session.free();
  }
}

function dropAlpha(rgba: Uint8Array): Uint8Array {
  const rgb = new Uint8Array((rgba.length / 4) * 3);
  for (let from = 0, to = 0; from < rgba.length; from += 4) for (let c = 0; c < 3; c++) rgb[to++] = rgba[from + c]!;
  return rgb;
}

/** The changes of each recording the shots play. A picture has none, and a file that cannot be read is reported by the render. */
async function changesByFile(timeline: NormalizedTimeline): Promise<Map<string, RecordingEvent[]>> {
  const files = new Set(timeline.shots.flatMap((shot) => shot.devices.flatMap(({ screenSegment }) => (screenSegment ? [screenSegment.path] : []))));
  return new Map(await Promise.all([...files].map(async (file) => [file, (await changesOf(file).catch(() => undefined))?.events ?? []] as const)));
}

export async function renderContactSheet(
  options: RenderContactSheetOptions,
): Promise<RenderContactSheetResult> {
  const single = asSingleScene(options.scene, options);
  if (single && options.keyMoments) throw new Error('keyMoments needs a scene with schemaVersion "2.0".');
  if (single) return renderSingleContactSheet(options, single);
  const t0 = performance.now();
  const actions = await applyActions(normalizeScene(options.scene));
  const baseTimeline = actions.timeline;
  const content = await checkMoments(baseTimeline, options.runtime);
  const runtime = resolveRuntimeConfig(options.runtime);
  const safeZone: SafeZonePresetId = options.safeZone ?? "none";
  const cols = Math.max(1, Math.min(6, Math.round(options.cols ?? 3)));
  const rows = Math.max(1, Math.min(6, Math.round(options.rows ?? 3)));
  const gapPx = Math.max(0, Math.min(32, Math.round(options.gapPx ?? 4)));
  const cellWidth = Math.max(120, Math.round((options.cellWidth ?? (options.keyMoments ? 240 : 360)) / 2) * 2);
  const cellHeight = Math.max(120, Math.round(cellWidth / (baseTimeline.resolution.width / baseTimeline.resolution.height) / 2) * 2);
  const cellTimeline: NormalizedTimeline = { ...baseTimeline, resolution: { width: cellWidth, height: cellHeight } };
  const cellCount = cols * rows;
  const key = options.keyMoments ? findKeyMoments(baseTimeline, await changesByFile(baseTimeline), content.sightings) : undefined;
  const sampledFrameIndices = key ? key.moments.map(({ frame }) => frame) : Array.from({ length: cellCount }, (_, idx) =>
    Math.round((cellCount <= 1 ? 0.5 : idx / (cellCount - 1)) * Math.max(0, cellTimeline.outputTotalFrames - 1)),
  );
  const frames = sampledFrameIndices.map((frame) => sheetFrame(cellTimeline, frame));
  const samples = frames.flatMap(({ shown, leaving }) => (leaving ? [leaving.sample, shown] : [shown]));
  return publishOutput(options.outputPath, options.overwrite, sceneInputs(cellTimeline), async (tempPath) => {
  await validateOverlayAssets(cellTimeline.overlays);
  const [modelAssetsById, hdrMap, overlaySession] = await Promise.all([
    loadModelAssetsForShots(cellTimeline.deviceId, cellTimeline.shots),
    loadHdrAssetsForShots(cellTimeline.shots),
    createOverlaySession({ width: cellWidth, height: cellHeight, overlays: cellTimeline.overlays, edgeScrims: cellTimeline.edgeScrims, safeZone, layoutSafeZone: cellTimeline.safeZone }),
  ]);
  const warnings: string[] = [];
  const emphasis = new Map<ResolvedShot, PlacedEmphasis[]>();
  const screenFrames = await decodeSampledScreenFrames(cellTimeline, samples, modelAssetsById, runtime, warnings, emphasis);
  const context: SheetCellContext = { wasm: loadWasmBindings(), cellTimeline, frames, modelAssetsById, hdrMap, screenFrames, emphasis, overlaySession, runtime };
  const result = { outputPath: options.outputPath, cellWidth, cellHeight, sampledFrameIndices, ...withActionWarnings(warnings, actions.warnings), warnings: [...warnings, ...[...actions.warnings, ...content.issues].map((w) => w.message)] };
  if (key) {
    const cells: SheetCell[] = [];
    await renderContactSheetCells(context, (rgba, i) => {
      const { timeSec, shotId, why } = key.moments[i]!;
      const note = why.length > 2 ? `${why.slice(0, 2).join(", ")} +${why.length - 2}` : why.join(", ");
      cells.push({ label: `${i + 1}. ${timeSec.toFixed(2)} s, ${shotId}`, note, width: cellWidth, height: cellHeight, rgb: dropAlpha(rgba) });
    });
    const columns = Math.max(3, Math.min(8, Math.round(6 * (240 / cellWidth))));
    const size = await drawSheet({ rows: [], cells, columns, outputPath: tempPath, overwrite: true, inputs: [] });
    return { ...result, ...size, cols: columns, rows: Math.ceil(cells.length / columns), keyMoments: key.moments, ...(key.leftOut.length > 0 ? { keyMomentsLeftOut: key.leftOut } : {}), elapsedMs: performance.now() - t0 };
  }
  const sheetW = cols * cellWidth + (cols + 1) * gapPx;
  const sheetH = rows * cellHeight + (rows + 1) * gapPx;
  const canvas = createSheetCanvas(sheetW, sheetH);
  await renderContactSheetCells(context, (rgba, i) => blitCellToSheet(canvas, sheetW, rgba, cellWidth, cellHeight, i % cols, Math.floor(i / cols), gapPx));
  await encodeRgbaToPng(canvas, sheetW, sheetH, tempPath);
  await verifyOutput(tempPath, { width: sheetW, height: sheetH, frames: 1 });
  return { ...result, width: sheetW, height: sheetH, cols, rows, elapsedMs: performance.now() - t0 };
  });
}

type Highlights = Record<string, LiveCard>;
export interface RenderVideoOptions {
  highlights?: Highlights;
  scene: AnySceneConfigInput;
  outputPath: string;
  /** Replace an existing file at `outputPath`, which is otherwise an error. */
  overwrite?: boolean;
  cacheDir?: string;
  cache?: Pass1Cache;
  draft?: boolean;
  /**
   * Render although template text is left or a moment named in `recordings` is not shown, and report it
   * as warnings. Drafts always do.
   */
  allowContentProblems?: boolean;
  runtime?: Partial<RuntimeConfig>;
  /** Stops the render: its processes and workers end, and no output or temporary file is left. */
  signal?: AbortSignal;
}

export interface RenderVideoResult {
  outputPath: string;
  /** The exact length. Not for version 1.0 scenes. */
  timing?: SceneTiming;
  cacheKey: string;
  step2CacheKey?: string;
  step2CacheHit: boolean;
  /** Shots whose pictures were drawn again. The others came from the cache. Only with the shot cache. */
  shotsRendered?: string[];
  /** Stretches between hard cuts whose finished pictures were used unchanged, of how many. */
  partsReused?: { reused: number; total: number };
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
  /** Where the moments named in `recordings` are in the video. */
  moments?: MomentSighting[];
  /** The same warnings with a stable `code`. Only for version 1.0 scenes. */
  warningDetails?: RenderWarning[];
  /** Reuse counts of the single-scene renderer. Only for version 1.0 scenes. */
  pass1ReusedFrames?: number;
  pass2ReusedFrames?: number;
  screenRowsUploaded?: number;
}

interface ScreenProbeResult {
  clips: Map<ResolvedDeviceLayer, LayerClip>;
  screenClipHashes: Array<{ shotIndex: number; deviceLayerId?: string; path: string; sha256: string; segment: ScreenSegmentConfig }>;
  inputMediaInfo?: MediaInfo;
}

async function probeScreenClips(
  timeline: NormalizedTimeline,
  modelAssetsById: Map<string, LoadedModelAssets>,
  runtime: RuntimeConfig,
  warnings: string[],
): Promise<ScreenProbeResult> {
  const prepareClip = createLayerClips(timeline.fps, runtime, warnings);
  const clips = new Map<ResolvedDeviceLayer, LayerClip>();
  const screenClipHashes: ScreenProbeResult["screenClipHashes"] = [];
  let inputMediaInfo: MediaInfo | undefined;
  for (const shot of timeline.shots) {
    for (const dev of shot.devices) {
      for (const segment of [dev.screenSegment, dev.coverScreenSegment]) {
        if (!segment) continue;
        const resolvedPath = path.resolve(segment.path);
        const sha256 = await hashContent(resolvedPath).catch(() => {
          throw new Error(`Screen clip file not found: "${segment.path}"`);
        });
        screenClipHashes.push({ shotIndex: shot.shotIndex, deviceLayerId: dev.id, path: resolvedPath, sha256, segment });
      }
      const clip = await prepareDeviceClip(prepareClip, dev, modelAssetsById.get(dev.deviceId)!.meta, shot.frameCount, clipLabel(shot, dev));
      if (!clip) continue;
      clips.set(dev, clip);
      inputMediaInfo ??= clip.probe.info;
    }
  }
  return {
    clips,
    screenClipHashes,
    ...(inputMediaInfo ? { inputMediaInfo } : {}),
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
    if (shot.kind === "graphic" || shot.devices.length === 0) return ["graphic-shot"];
    return shot.devices.map((device, dIdx) => {
      const modelAssets = modelAssetsById.get(device.deviceId)!;
      const hdrAsset = hdrMap.get(device.lighting.envPreset)!;
      if (timeline.schemaVersion === "1.0" && !draftMode && dIdx === 0) {
        return computePass1CacheKey({ modelBytesHash: modelAssets.modelBytesHash, hdrBytesHash: hdrAsset.hdrBytesHash, scene: validateScene(rawScene), runtime });
      }
      return computeDeviceStep1CacheKey({ modelBytesHash: modelAssets.modelBytesHash, hdrBytesHash: hdrAsset.hdrBytesHash, timeline, shot, device, deviceHeightMeters: modelAssets.meta.dimensionsMeters.height, foldRig: modelAssets.meta.fold, runtime });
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
  task: { frameIndex: number; poseJson: string },
): Promise<void> {
  const handle = session.render_pass1_frame(setupJson, task.poseJson);
  try {
    await cache.put(cacheKey, task.frameIndex, {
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
  model: LoadedModelAssets,
  cache: Pass1Cache,
  missingGroups: WorkerShotGroup[],
): Promise<number> {
  const sessionsByHdr = new Map<string, WasmMockupSessionHandle>();
  let rendered = 0;
  try {
    for (const group of missingGroups) {
      let session = sessionsByHdr.get(group.hdrPath);
      if (!session) {
        session = new wasm.MockupSession(model.glbBytes, await readFile(group.hdrPath), foldRigJson(model.meta));
        sessionsByHdr.set(group.hdrPath, session);
      }
      for (const task of group.tasks) {
        throwIfCancelled();
        await renderAndStorePass1Task(session, cache, group.cacheKey, group.setupJson, task);
        rendered += 1;
      }
    }
  } finally {
    for (const session of sessionsByHdr.values()) session.free();
  }
  return rendered;
}

/**
 * Each frame of a phone's pose, and the first frame with the same pose. Pass 1 depends on nothing else, so a
 * phone that stands still is drawn once. The idea is from the held poses of AI Director (22dfc65).
 */
function bodyFramesOf(shot: ResolvedShot, device: ResolvedDeviceLayer, fps: number, aspect: number, meta: DeviceMeta): { poses: Map<number, string>; bodyFrames: number[] } {
  const screenDim = meta.screens[0] ? { widthMeters: meta.screens[0].widthMeters, heightMeters: meta.screens[0].heightMeters } : undefined;
  const firstByPose = new Map<string, number>();
  const poses = new Map<number, string>();
  const bodyFrames = Array.from({ length: shot.frameCount }, (_, frame) => {
    const pose = JSON.stringify(computeDeviceFramePose(device, shot.frameCount, frame, fps, aspect, meta.dimensionsMeters.height, screenDim));
    const first = firstByPose.get(pose);
    if (first !== undefined) return first;
    firstByPose.set(pose, frame);
    poses.set(frame, pose);
    return frame;
  });
  return { poses, bodyFrames };
}

async function collectDeviceMissingTasks(
  cache: Pass1Cache,
  key: string,
  shot: ResolvedShot,
  device: ResolvedDeviceLayer,
  fps: number,
  aspect: number,
  meta: DeviceMeta,
): Promise<{ tasks: Array<{ frameIndex: number; poseJson: string }>; ramHits: number; diskHits: number }> {
  const tasks: Array<{ frameIndex: number; poseJson: string }> = [];
  let ramHits = 0;
  let diskHits = 0;
  for (const [lf, poseJson] of bodyFramesOf(shot, device, fps, aspect, meta).poses) {
    const existing = await cache.get(key, lf);
    if (!existing) {
      tasks.push({ frameIndex: lf, poseJson });
    } else if (existing.source === "ram") {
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
  /** Places of the shots to look at. Default: all. */
  only?: ReadonlySet<number>;
}): Promise<{ groupsByDeviceId: Map<string, WorkerShotGroup[]>; missingCount: number; pass1CacheHitsRam: number; pass1CacheHitsDisk: number }> {
  const aspect = params.timeline.resolution.width / params.timeline.resolution.height;
  const groupsByDeviceId = new Map<string, WorkerShotGroup[]>();
  const scheduledKeys = new Set<string>();
  let pass1CacheHitsRam = 0;
  let pass1CacheHitsDisk = 0;
  let missingCount = 0;
  for (let sIdx = 0; sIdx < params.timeline.shots.length; sIdx++) {
    const shot = params.timeline.shots[sIdx]!;
    if (shot.kind === "graphic" || (params.only && !params.only.has(sIdx))) continue;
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
  wasm: WasmModuleBindings;
  timeline: NormalizedTimeline;
  shotDeviceStep1Keys: string[][];
  modelAssetsById: Map<string, LoadedModelAssets>;
  hdrMap: Map<string, LoadedHdrAsset>;
  cache: Pass1Cache;
  effectiveCacheDir: string;
  runtime: RuntimeConfig;
  only?: ReadonlySet<number>;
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
      await renderMissingPass1GroupsInWorkers({ glbPath: modelAssets.modelPath, foldRigJson: foldRigJson(modelAssets.meta), cacheDir: params.effectiveCacheDir, groups, workerCount: workers });
      pass1RenderedFrames += groupFrames;
    } else {
      pass1RenderedFrames += await renderMissingStep1Inline(params.wasm, modelAssets, params.cache, groups);
    }
  }
  return { pass1RenderedFrames, pass1CacheHitsRam: probe.pass1CacheHitsRam, pass1CacheHitsDisk: probe.pass1CacheHitsDisk, workerCountUsed, pass1Ms: performance.now() - tStart };
}

/** Internal adapter for independent cuts. Not part of the scene renderer API. */
export interface CutPipeline {
  outputFrames: number;
  encoder(path: string): VideoEncoderPipe;
  sound: boolean;
  popouts: Map<number, import("../sequence/schema.js").Popout>;
  stream(index: number, draw: () => AsyncGenerator<ComposedFrame>): AsyncGenerator<ComposedFrame>;
}
interface EncodeShotStep2Params {
  emphasis?: ReadonlyMap<ResolvedShot, PlacedEmphasis[]> | undefined;
  highlights?: Highlights | undefined;
  cuts?: CutPipeline | undefined;
  wasm: WasmModuleBindings;
  timeline: NormalizedTimeline;
  shot: ResolvedShot;
  deviceStep1Keys: string[];
  cache: Pass1Cache;
  clips: Map<ResolvedDeviceLayer, LayerClip>;
  modelAssetsById: Map<string, LoadedModelAssets>;
  runtime: RuntimeConfig;
  encoder: VideoEncoderPipe;
  inlineStep3?: InlineStep3Compositor;
  pool?: Pass2Pool;
}

function shotFrameSetup(params: EncodeShotStep2Params, bgRgb: Buffer | undefined): ShotFrameSetup {
  const { shot, runtime } = params;
  const { width, height } = params.timeline.resolution;
  const layered = shot.devices.length === 0 || shotNeedsLayeredComposite(shot);
  return {
    shot,
    fps: params.timeline.fps,
    ...params.timeline.resolution,
    layered,
    devices: shot.devices.map((device, idx) => ({
      step1Key: params.deviceStep1Keys[idx]!,
      bodyFrames: bodyFramesOf(shot, device, params.timeline.fps, width / height, params.modelAssetsById.get(device.deviceId)!.meta).bodyFrames,
      pass2ParamsJson: JSON.stringify({
        anisoMaxTaps: runtime.anisoMaxTaps,
        glassReflectionIntensity: device.glassReflectionIntensity ?? shot.glassReflectionIntensity ?? runtime.glassReflectionIntensity,
        background: layered ? { type: "transparent" } : toRustBackground(shot.background),
        rgbaOutput: layered,
      }),
    })),
    ...(bgRgb ? { bgRgb } : {}),
    ...(params.emphasis?.get(shot) ? { emphasis: params.emphasis.get(shot)! } : {}),
  };
}

/**
 * The frames of a shot in order. With a pool, some frames ahead are drawn at the same time; without
 * one, each is drawn when it is asked for.
 */
async function* composeShotFrames(params: EncodeShotStep2Params, setup: ShotFrameSetup): AsyncGenerator<ComposedFrame> {
  const { shot, pool } = params;
  setup.heldLimit = params.cache.heldLimit ?? 0;
  const screens = shot.devices.map((device) => {
    const clip = params.clips.get(device);
    return clip ? openScreenFrames(clip, Array.from({ length: shot.frameCount }, (_, i) => i)) : undefined;
  });
  const screensAt = (localFrame: number) => Promise.all(screens.map(async (frames) => (await frames?.at(localFrame)) ?? {}));
  try {
    if (!pool) {
      const compose = createShotFrameComposer(params.wasm, params.cache, setup);
      for (let lf = 0; lf < shot.frameCount; lf++) yield await compose(lf, await screensAt(lf));
      return;
    }
    for (const { step1Key } of setup.devices) await params.cache.restoreToDisk(step1Key, shot.frameCount);
    pool.startShot(setup);
    const ahead: Array<Promise<ComposedFrame>> = [];
    for (let lf = 0; lf < shot.frameCount; lf++) {
      const frame = pool.draw(lf, await screensAt(lf));
      frame.catch(() => {}); // Reported when its turn comes; until then it must not count as unhandled.
      ahead.push(frame);
      if (ahead.length > 2 * pool.size) yield await ahead.shift()!;
    }
    for (const frame of ahead) yield await frame;
  } finally {
    await Promise.all(screens.map((frames) => frames?.close()));
  }
}

/** A live card with the picture times of the recording it is cut from. */
export function projectedCard(shot: ResolvedShot, live: LiveCard, clips: Map<ResolvedDeviceLayer, LayerClip>): ProjectedCard & { index: number } {
  const index = shot.devices.findIndex((d) => d.id === live.device);
  const clip = index >= 0 ? clips.get(shot.devices[index]!) : undefined;
  if (!clip) throw Error("Unknown screen " + live.device);
  return { shot: shot.id, effect: live.effect, fit: clip.fit, live, index, indices: clip.frames.map((f) => f.sourceIndex), clock: clip.frames.map((f) => clip.probe.timeline.frameTimesSec[f.sourceIndex]!) };
}

async function encodeShotStep2Frames(params: EncodeShotStep2Params): Promise<{ readMs: number; compositeMs: number }> {
  const start = performance.now();
  const { background } = params.shot;
  const bgRgb = background.type === "image"
    ? await decodeBackgroundImageRgb24({ imagePath: background.path, ...params.timeline.resolution, blur: background.blur })
    : undefined;
  let readMs = 0;
  let localFrame = 0;
  const draw = () => {
    const setup = shotFrameSetup(params, bgRgb);
    const live = params.highlights?.[params.shot.id];
    if(live){
      setup.popout=projectedCard(params.shot,live,params.clips);
    }
    const effect = params.cuts?.popouts.get(params.shot.shotIndex);
    if (effect) {
      const fit = params.clips.get(params.shot.devices[0]!)?.fit;
      if (!fit) throw new Error("Popout requires a screen recording");
      setup.popout = { effect, fit };
    }
    return composeShotFrames(params, setup);
  };
  const source = params.cuts ? params.cuts.stream(params.shot.shotIndex, draw) : draw();
  for await (const frame of source) {
    throwIfCancelled();
    readMs += frame.readMs;
    if (params.inlineStep3) await params.inlineStep3.pushShotFrame(params.shot.shotIndex, localFrame, frame.frameRgb);
    else await params.encoder.writeFrame(frame.frameRgb);
    localFrame += 1;
  }
  return { readMs, compositeMs: performance.now() - start };
}

interface Step2PipelineParams {
  emphasis?: ReadonlyMap<ResolvedShot, PlacedEmphasis[]> | undefined;
  highlights?: Highlights | undefined;
  cuts?: CutPipeline | undefined;
  wasm: WasmModuleBindings;
  timeline: NormalizedTimeline;
  shotDeviceStep1Keys: string[][];
  cache: Pass1Cache;
  clips: Map<ResolvedDeviceLayer, LayerClip>;
  modelAssetsById: Map<string, LoadedModelAssets>;
  clipSound?: string;
  outputPath: string;
  runtime: RuntimeConfig;
}

function openInlineEncoder(params: Step2PipelineParams): { encoder: VideoEncoderPipe; useInlineStep3: boolean } {
  const useInlineStep3 = hasStep3Work(params.timeline);
  const inlineAudio = useInlineStep3
    ? buildAudioFilterGraph({
        outputDurationSec: params.timeline.outputDurationSec,
        ...(params.clipSound ? { clipAudioSource: { path: params.clipSound, startSec: 0 } } : {}),
        ...(params.timeline.audio ? { audioConfig: params.timeline.audio } : {}),
        baseInputIndex: 1,
      })
    : null;
  const encoder = params.cuts?.encoder(params.outputPath) ?? openVideoEncodePipe({
    outputPath: params.outputPath,
    width: params.timeline.resolution.width,
    height: params.timeline.resolution.height,
    fps: params.timeline.fps,
    crf: params.runtime.videoCrf,
    preset: params.runtime.videoPreset,
    ...(inlineAudio?.mapAudioLabel
      ? { extraAudioInputArgs: inlineAudio.inputArgs, audioFilterParts: inlineAudio.filterParts, audioMapLabel: inlineAudio.mapAudioLabel }
      : !useInlineStep3 && params.clipSound
        ? { audioSourcePath: params.clipSound }
        : {}),
  });
  return { encoder, useInlineStep3 };
}

async function runStep2EncodePipeline(
  params: Step2PipelineParams,
): Promise<{ extraPass1ReadMs: number; pass2AndEncodeMs: number; step3Ms: number; step3Applied: boolean }> {
  const { encoder, useInlineStep3 } = openInlineEncoder(params);
  let extraPass1ReadMs = 0;
  let pass2AndEncodeMs = 0;
  // Workers read the 3D frames from disk. Below about a second of video, starting them costs more than it saves.
  const workers = params.cache.keepsOnDisk ? Math.min(params.runtime.workerCount, Math.floor(params.timeline.outputTotalFrames / 15)) : 0;
  const pool = workers > 1 ? new Pass2Pool(params.cache.directory, workers) : undefined;
  try {
    const inlineStep3 = useInlineStep3 ? await createInlineStep3Compositor({ timeline: params.timeline, encoder }) : undefined;
    for (let sIdx = 0; sIdx < params.timeline.shots.length; sIdx++) {
      const shotTiming = await encodeShotStep2Frames({ emphasis: params.emphasis, highlights: params.highlights, cuts: params.cuts, wasm: params.wasm, timeline: params.timeline, shot: params.timeline.shots[sIdx]!, deviceStep1Keys: params.shotDeviceStep1Keys[sIdx]!, cache: params.cache, clips: params.clips, modelAssetsById: params.modelAssetsById, runtime: params.runtime, encoder, ...(inlineStep3 ? { inlineStep3 } : {}), ...(pool ? { pool } : {}) });
      extraPass1ReadMs += shotTiming.readMs;
      pass2AndEncodeMs += shotTiming.compositeMs;
    }
    await encoder.finish();
  } catch (err) {
    await encoder.abort();
    throw err;
  } finally {
    await pool?.close();
  }
  return { extraPass1ReadMs, pass2AndEncodeMs, step3Ms: 0, step3Applied: useInlineStep3 };
}

/** Draws shots into one file each. Two shots that look the same share a file. */
async function renderShotFiles(params: Step2PipelineParams, shotKeys: string[], missing: number[], store: Step2Cache): Promise<{ readMs: number; ms: number }> {
  const start = performance.now();
  await store.ensureDir();
  const { width, height } = params.timeline.resolution;
  const frames = missing.reduce((sum, index) => sum + params.timeline.shots[index]!.frameCount, 0);
  const workers = params.cache.keepsOnDisk ? Math.min(params.runtime.workerCount, Math.floor(frames / 15)) : 0;
  const pool = workers > 1 ? new Pass2Pool(params.cache.directory, workers) : undefined;
  let readMs = 0;
  try {
    for (const index of missing) {
      const key = shotKeys[index]!;
      const temp = store.tempPathFor(key);
      const encoder = openVideoEncodePipe({ outputPath: temp, width, height, fps: params.timeline.fps, crf: params.runtime.step2CacheCrf, preset: params.runtime.videoPreset });
      try {
        const timing = await encodeShotStep2Frames({ ...params, shot: params.timeline.shots[index]!, deviceStep1Keys: params.shotDeviceStep1Keys[index]!, encoder, ...(pool ? { pool } : {}) });
        readMs += timing.readMs;
        await encoder.finish();
        await store.commitTemp(temp, key);
      } catch (err) {
        await encoder.abort();
        await rm(temp, { force: true });
        throw err;
      }
    }
  } finally {
    await pool?.close();
  }
  return { readMs, ms: performance.now() - start - readMs };
}

function buildRenderVideoResult(params: {
  outputPath: string;
  primaryCacheKey: string;
  step2CacheKey?: string;
  step2CacheHit?: boolean;
  shotsRendered?: string[];
  partsReused?: { reused: number; total: number };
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
    step2CacheHit: params.step2CacheHit ?? false, step3Applied: params.step2Timing.step3Applied, draftMode: params.draftMode,
    ...(params.shotsRendered ? { shotsRendered: params.shotsRendered } : {}),
    ...(params.partsReused ? { partsReused: params.partsReused } : {}),
    shotCount: params.timeline.shots.length, totalFrames: params.timeline.totalFrames, outputTotalFrames: params.timeline.outputTotalFrames,
    workerCountUsed: params.step1Stats.workerCountUsed, pass1RenderedFrames: params.step1Stats.pass1RenderedFrames,
    pass1CacheHitsRam: params.step1Stats.pass1CacheHitsRam, pass1CacheHitsDisk: params.step1Stats.pass1CacheHitsDisk,
    totalWallMs: performance.now() - params.wallStart, pass1Ms: params.step1Stats.pass1Ms + params.step2Timing.extraPass1ReadMs,
    pass2AndEncodeMs: params.step2Timing.pass2AndEncodeMs, step3Ms: params.step2Timing.step3Ms,
    ...(params.inputMediaInfo ? { inputMediaInfo: params.inputMediaInfo } : {}),
    warnings: params.warnings,
  };
}

/**
 * Renders a scene and refuses one whose content is not ready. It does not run `critiqueScene` and knows of no
 * approval; `renderFinal` does both and says whether the video may be called finished.
 */
export function renderVideo(options: RenderVideoOptions): Promise<RenderVideoResult> {
  return withCancel(options.signal, () =>
    renderSceneVideo(options).catch(async (err: unknown) => {
      throw await explainFullDisk(err, options.outputPath, options.cache?.directory ?? options.cacheDir ?? resolveRuntimeConfig(options.runtime).cacheDir);
    }),
  );
}

export async function renderSceneVideo(options: RenderVideoOptions, cuts?: CutPipeline): Promise<RenderVideoResult> {
  forgetContentHashes();
  const single = asSingleScene(options.scene, options);
  if (single && options.highlights) throw new Error("highlights need a scene with schemaVersion \"2.0\"; put them in shots[].emphasis there");
  if (single) return renderSingleVideo(options, single);
  const wallStart = performance.now();
  const draftMode = Boolean(options.draft);
  const actions = await applyActions(normalizeScene(options.scene));
  const content = await checkMoments(actions.timeline, options.runtime);
  content.issues.unshift(...findWrongDuration(actions.timeline));
  if (content.issues.length > 0 && !draftMode && !options.allowContentProblems) {
    throw new Error(
      `The scene is not ready for a final video:\n${content.issues.map((issue) => `- ${issue.code}: ${issue.message} ${issue.suggestedFix}`).join("\n")}\n` +
        "Render a draft to look at it as it is.",
    );
  }
  const timing = timingOf(actions.timeline);
  const moments = content.sightings.length > 0 ? { moments: content.sightings } : {};
  const { timeline, runtime } = applyDraftTransform(actions.timeline, resolveRuntimeConfig(options.runtime), draftMode);
  for (const id of Object.keys(options.highlights ?? {})) {
    const shot = timeline.shots.find((candidate) => candidate.id === id);
    if (!shot) throw new Error(`highlights: there is no shot "${id}". Shots: ${timeline.shots.map((s) => s.id).join(", ")}`);
    if (shot.emphasis) throw new Error(`Shot "${id}" has emphasis in the scene and an entry in highlights; use one of them`);
  }
  const warnings: string[] = [...actions.warnings, ...content.issues].map((w) => w.message);
  const actionDetails = actions.warnings.length > 0 ? { warningDetails: actions.warnings } : {};
  assertEncodable(timeline, options.outputPath);
  // Refuses a bad destination before any rendering.
  const output = await prepareOutput(options.outputPath, options.overwrite, sceneInputs(timeline));
  try {
  await Promise.all([validateSceneAudioInputs(timeline), validateOverlayAssets(timeline.overlays)]);
  for (const { overlayId, font, missingCharacters } of await findOverlayFontProblems(timeline.overlays)) {
    warnings.push(
      missingCharacters === undefined
        ? `Overlay "${overlayId}": the font "${font}" is not installed; another font draws its text.`
        : `Overlay "${overlayId}": the font "${font}" cannot draw "${missingCharacters}".`,
    );
  }
  const [modelAssetsById, hdrMap, bgImageHashes] = await Promise.all([
    loadModelAssetsForShots(timeline.deviceId, timeline.shots), loadHdrAssetsForShots(timeline.shots),
    fingerprintBackgroundImages(timeline),
  ]);
  const screenProbe = await probeScreenClips(timeline, modelAssetsById, runtime, warnings);
  const effectiveCacheDir = options.cache ? options.cache.directory : (options.cacheDir ?? runtime.cacheDir);
  const slots = Math.max(1, Math.min(runtime.workerCount, Math.floor(timeline.outputTotalFrames / 15)));
  const budget = splitBodyCache(runtime.maxCacheRamBytes, slots, runtime.maxCacheDiskBytes > 0);
  const cache = options.cache ?? new Pass1Cache(effectiveCacheDir, budget.compressed, runtime.maxCacheDiskBytes, budget.perWorker);
  const step2Cache = new Step2Cache(effectiveCacheDir, runtime.maxCacheDiskBytes);
  const { shotDeviceStep1Keys, flatStep1Keys, primaryCacheKey } = computeTimelineStep1Keys(options.scene, timeline, modelAssetsById, hdrMap, runtime, draftMode);
  const emphasis = new Map<ResolvedShot, PlacedEmphasis[]>();
  for (const shot of timeline.shots) if (shot.emphasis) emphasis.set(shot, await placeEmphasis(shot, screenProbe.clips, timeline.fps));
  const useStep2Cache = resolveStep2CacheEnabled(timeline, runtime, options.runtime?.enableStep2Cache);
  // The compositor that works without files can only fade between shots.
  const slides = timeline.shots.some((shot) => shot.transitionIn.overlapFrames > 0 && !["cut", "crossfade"].includes(shot.transitionIn.type));
  const scratch = !useStep2Cache && !cuts && slides ? await mkdtemp(path.join(tmpdir(), "vita-shots-")) : undefined;
  const store = useStep2Cache ? step2Cache : scratch ? new Step2Cache(scratch, 0) : undefined;
  const shotKeys = store
    ? timeline.shots.map((shot, shotIndex) => {
        const drawn = { ...(emphasis.has(shot) ? { emphasis: [EMPHASIS_VERSION, emphasis.get(shot)] } : options.highlights?.[shot.id] ? { emphasis: ["card", options.highlights[shot.id]] } : {}) };
        return computeShotStep2CacheKey({ shotIndex, step1Keys: shotDeviceStep1Keys[shotIndex]!, timeline, screenClipHashes: screenProbe.screenClipHashes, bgImageHashes, runtime, ...drawn });
      })
    : [];
  const step2CacheKey = !useStep2Cache ? undefined : shotKeys.length === 1 ? shotKeys[0]! : sha256Hex(Buffer.from(shotKeys.join("|"), "utf8")).slice(0, 24);
  if (emphasis.size > 0) {
    const { checkEmphasis } = await import("./card-check.js");
    const cached = useStep2Cache ? await Promise.all(shotKeys.map((key) => step2Cache.get(key))) : [];
    const drawn = new Set(timeline.shots.filter((_, index) => cached[index]));
    const found = await checkEmphasis(timeline, runtime, { clips: screenProbe.clips, placed: emphasis, drawn });
    const errors = found.filter((issue) => issue.severity === "error");
    if (errors.length > 0) throw new Error(`The emphasis cannot be drawn as written:\n${errors.map((issue) => `- ${issue.code}: ${issue.message} ${issue.suggestedFix}`).join("\n")}`);
    warnings.push(...found.map((issue) => `${issue.message} ${issue.suggestedFix}`));
  }

  const bed = await renderClipSoundBed(timeline, screenProbe.clips);
  const clipSound = bed ? { clipSound: bed.path } : {};
  const { audio } = timeline;
  const hasAudio = Boolean(cuts?.sound || bed || audio?.bgm || audio?.voiceover || audio?.sfx?.length);
  const verify = () =>
    verifyOutput(output.tempPath, { ...timeline.resolution, frames: cuts?.outputFrames ?? timeline.outputTotalFrames, fps: timeline.fps, hasAudio });
  const kept = new Set(shotKeys);
  const publish = async () => {
    throwIfCancelled();
    await output.publish();
    // The video is in place; failing to trim the cache must not report it as failed.
    await step2Cache.touchAndEnforceBudget(kept, new Set(flatStep1Keys)).catch(() => {});
  };
  try {
  await validateAllBackgroundImages(timeline);
  const wasm = loadWasmBindings();
  const pipeline: Step2PipelineParams = { emphasis, highlights: options.highlights, cuts, wasm, timeline, shotDeviceStep1Keys, cache, clips: screenProbe.clips, modelAssetsById, ...clipSound, outputPath: output.tempPath, runtime };
  const step1 = (only?: ReadonlySet<number>) => runStep1Phase({ wasm, timeline, shotDeviceStep1Keys, modelAssetsById, hdrMap, cache, effectiveCacheDir, runtime, ...(only ? { only } : {}) });
  if (store) {
    const fromShots = async (reuse: boolean) => {
      const cached = await Promise.all(shotKeys.map((key) => (reuse ? store.get(key) : null)));
      const missing = shotKeys.flatMap((key, index) => (cached[index] || shotKeys.indexOf(key) !== index ? [] : [index]));
      const step1Stats = await step1(new Set(missing));
      const drawn = missing.length > 0 ? await renderShotFiles(pipeline, shotKeys, missing, store) : { readMs: 0, ms: 0 };
      const joined = await joinShots({ files: shotKeys.map((key) => store.filePathFor(key)), shotKeys, timeline, outputPath: output.tempPath, ...clipSound, runtime, ...(useStep2Cache ? { store } : {}), used: kept });
      await verify();
      return buildRenderVideoResult({
        outputPath: options.outputPath, primaryCacheKey, ...(step2CacheKey ? { step2CacheKey } : {}), draftMode, timeline, step1Stats, wallStart, warnings,
        step2Timing: { extraPass1ReadMs: drawn.readMs, pass2AndEncodeMs: drawn.ms, step3Ms: joined.ms, step3Applied: joined.step3Applied },
        ...(useStep2Cache ? { step2CacheHit: missing.length === 0, shotsRendered: missing.map((index) => timeline.shots[index]!.id) } : {}),
        ...(joined.parts > 0 ? { partsReused: { reused: joined.reused, total: joined.parts } } : {}),
        ...(screenProbe.inputMediaInfo ? { inputMediaInfo: screenProbe.inputMediaInfo } : {}),
      });
    };
    const before = useStep2Cache && (await Promise.all(shotKeys.map((key) => store.get(key)))).some(Boolean);
    const result = await fromShots(true).catch(async (err: unknown) => {
      throwIfCancelled(); // Then nothing is wrong with the cached videos.
      if (!before) throw err;
      // A cached file may be damaged. Drop what was used and draw it again, once.
      await Promise.all([...kept].map((key) => rm(store.filePathFor(key), { force: true })));
      return fromShots(false);
    });
    await publish();
    return { timing, ...actionDetails, ...moments, ...result };
  }
  const step1Stats = await step1();
  const step2Timing = await runStep2EncodePipeline(pipeline);
  await verify();
  await publish();
  return { timing, ...actionDetails, ...moments, ...buildRenderVideoResult({
    outputPath: options.outputPath, primaryCacheKey, draftMode, timeline, step1Stats, step2Timing, wallStart,
    ...(screenProbe.inputMediaInfo ? { inputMediaInfo: screenProbe.inputMediaInfo } : {}), warnings,
  }) };
  } finally {
    await bed?.dispose();
    if (scratch) await rm(scratch, { recursive: true, force: true });
  }
  } finally {
    await output.discard();
  }
}
