/** Pass 2 of one frame: phones, their screens and the background. Shared by the main thread and the workers. */
import type { CachedPass1Frame, Pass1Cache } from "./cache.js";
import type { DeviceScreens } from "../media/screen.js";
import type { ResolvedDeviceLayer, ResolvedShot } from "../scene/schema.js";
import { computeReferenceScale } from "../scene/presets.js";
import { applyDepthOfField, createExposure, drawShotEffects, shotHasEffects, type ScreenPlane } from "./effects.js";
import type { ScreenFit } from "../media/clip.js";
import { applyOpticalBlurRgba, blendRgbaWithOpacityOverRgb24, blurredArea, createBackgroundPainter, evaluateScalarKeyframes, type LayerArea } from "./blur.js";

/** The part of the WebAssembly module that Pass 2 needs. */
export interface Pass2Bindings {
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
    coverRgb?: Uint8Array,
    coverWidth?: number,
    coverHeight?: number,
  ): Uint8Array;
}

export function compositePass2(
  wasm: Pass2Bindings,
  frame: CachedPass1Frame,
  { main, cover }: DeviceScreens,
  bgRgb: Uint8Array | undefined,
  paramsJson: string,
): Uint8Array {
  if (typeof wasm.composite_pass2_frame_v2 === "function") {
    return wasm.composite_pass2_frame_v2(
      frame.metaJson,
      frame.bodyRgba,
      frame.screenAlpha,
      frame.glassSpec,
      main?.buffer,
      main?.width ?? 0,
      main?.height ?? 0,
      bgRgb,
      paramsJson,
      cover?.buffer,
      cover?.width,
      cover?.height,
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
    main?.buffer,
    main?.width ?? 0,
    main?.height ?? 0,
    paramsJson,
  );
}

export function computeEffectiveDeviceBlurPx(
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

export function computeEffectiveDeviceOpacity(
  device: ResolvedDeviceLayer,
  localFrame: number,
  fps: number,
): number {
  if (device.opacityKeyframes.length === 0) return 1;
  const raw = evaluateScalarKeyframes(device.opacityKeyframes, localFrame / Math.max(1, fps), 1);
  return Math.max(0, Math.min(1, raw));
}

export function shotNeedsLayeredComposite(shot: ResolvedShot): boolean {
  if (shot.devices.length !== 1 || shot.backgroundOrbs.length > 0) return true;
  if (shot.background.type === "video" || shot.motionBlur || shot.depthOfField || shotHasEffects(shot)) return true;
  return shot.devices.some((dev) => dev.blurKeyframes.length > 0 || dev.opacityKeyframes.length > 0);
}

export function shotOrbsHaveDrift(shot: ResolvedShot): boolean {
  return shot.backgroundOrbs.some((o) => Math.abs(o.driftX) > 1e-5 || Math.abs(o.driftY) > 1e-5);
}

/** The pixels that Pass 1 drew: the phone and its shadow. */
function phoneArea(frame: CachedPass1Frame): LayerArea {
  const { bboxX, bboxY, bboxW, bboxH } = JSON.parse(frame.metaJson) as Record<"bboxX" | "bboxY" | "bboxW" | "bboxH", number>;
  return { x: bboxX, y: bboxY, w: bboxW, h: bboxH };
}

/** What stays the same for every frame of a shot. Plain data, so it can be sent to a worker. */
import { drawPopout, type ProjectedCard } from "../sequence/popout.js";
export interface ShotFrameSetup {
  popout?: ProjectedCard;
  heldLimit?: number;
  shot: ResolvedShot;
  fps: number;
  width: number;
  height: number;
  /** Phones are drawn one by one over the background, with their own blur and opacity. */
  layered: boolean;
  /** `bodyFrames`: for each frame of the shot, the frame under which Pass 1 stored that pose. */
  devices: Array<{
    step1Key: string;
    bodyFrames: number[];
    /** For frames with motion blur, the stored poses to average. */
    exposures?: Array<number[] | undefined>;
    /** How the recording lies on the display, for cards and taps. */
    fit?: ScreenFit | undefined;
    pass2ParamsJson: string;
  }>;
  bgRgb?: Uint8Array;
}

function samePicture(a: DeviceScreens["main"], b: DeviceScreens["main"]): boolean {
  return a === b || (a !== undefined && b !== undefined && a.width === b.width && a.height === b.height && Buffer.compare(a.buffer, b.buffer) === 0);
}

/** Draws the frames of one shot, in any order. */
export function createShotFrameComposer(wasm: Pass2Bindings, cache: Pass1Cache, setup: ShotFrameSetup) {
  const { shot, fps, width, height, bgRgb } = setup;
  let paint: ((timeSec: number) => Uint8Array) | undefined;
  const moving = shot.background?.type === "video";
  /** A frame that shows something new even when the phone and its screen stand still. */
  const live = moving || shotHasEffects(shot);
  const background = (localFrame: number, picture?: Uint8Array) => {
    if (moving) return createBackgroundPainter(shot.background, width, height, shot.backgroundOrbs, picture)(localFrame / fps);
    paint ??= createBackgroundPainter(shot.background, width, height, shot.backgroundOrbs, bgRgb);
    return paint(localFrame / fps);
  };
  let still: Uint8Array | undefined;
  /** A background without motion is drawn once. */
  const backgroundCopy = (localFrame: number, picture?: Uint8Array) => {
    if (moving || shotOrbsHaveDrift(shot)) return background(localFrame, picture);
    still ??= background(0);
    return Uint8Array.from(still);
  };
  /** All but the screens that decides what a frame looks like. */
  const lookOf = (localFrame: number): string =>
    JSON.stringify([
      shotOrbsHaveDrift(shot) ? localFrame : 0,
      ...shot.devices.map((device, index) => [setup.devices[index]!.bodyFrames[localFrame], setup.devices[index]!.exposures?.[localFrame], computeEffectiveDeviceOpacity(device, localFrame, fps), computeEffectiveDeviceBlurPx(device, localFrame, fps, width, height)]),
    ]);
  // One body per composer for a held pose.
  let held: { key: string; index: number; frame: CachedPass1Frame } | undefined;
  let last: { look: string; screens: readonly DeviceScreens[]; frameRgb: Uint8Array } | undefined;
  /** A frame like the one before is copied. The caller may give the copy away. */
  return async (localFrame: number, screens: readonly DeviceScreens[], picture?: Uint8Array): Promise<{ frameRgb: Uint8Array; readMs: number; card?: boolean | undefined }> => {
    const look = lookOf(localFrame);
    const before = last;
    if (!live && !setup.popout && before?.look === look && before.screens.every((shown, index) => samePicture(shown.main, screens[index]?.main) && samePicture(shown.cover, screens[index]?.cover))) {
      return { frameRgb: Uint8Array.from(before.frameRgb), readMs: 0 };
    }
    const drawn = await draw(localFrame, screens, picture);
    // Only a phone that stands still can repeat a frame; for the others the copy would be wasted.
    last = !live && localFrame > 0 && look === lookOf(localFrame - 1) ? { look, screens, frameRgb: Uint8Array.from(drawn.frameRgb) } : undefined;
    return drawn;
  };

  async function draw(localFrame: number, screens: readonly DeviceScreens[], picture?: Uint8Array): Promise<{ frameRgb: Uint8Array; readMs: number; card?: boolean | undefined }> {
    let readMs = 0;
    const pass1 = async (index: number, pose = setup.devices[index]!.bodyFrames[localFrame]!): Promise<CachedPass1Frame> => {
      const start = performance.now();
      const key = setup.devices[index]!.step1Key;
      const bodyFrame = pose;
      if (held?.key === key && held.index === bodyFrame) return held.frame;
      held = undefined;
      const loaded = await cache.get(key, bodyFrame);
      if (!loaded) throw new Error(`Missing Step 1 cache entry for key=${key} frame=${bodyFrame}`);
      readMs += performance.now() - start;
      const poses = setup.devices[index]!.bodyFrames;
      if (setup.devices.length === 1 && (poses[localFrame + 1] === bodyFrame || poses[localFrame - 1] === bodyFrame)
          && loaded.frame.bodyRgba.buffer.byteLength + 2 * loaded.frame.metaJson.length <= (setup.heldLimit ?? 0)) {
        held = { key, index: bodyFrame, frame: loaded.frame };
      }
      return loaded.frame;
    };
    if (!setup.layered) {
      const body = await pass1(0);
      const frameRgb = compositePass2(wasm, body, screens[0] ?? {}, bgRgb, setup.devices[0]!.pass2ParamsJson);
      const card = setup.popout ? drawPopout(setup.popout, localFrame / fps, body, screens[0]?.main, frameRgb, width, height) : undefined;
      return { frameRgb, readMs, card };
    }
    let card: boolean | undefined;
    const frameRgb = backgroundCopy(localFrame, picture);
    const planes: Array<ScreenPlane | undefined> = [];
    for (const [index, device] of shot.devices.entries()) {
      const opacity = computeEffectiveDeviceOpacity(device, localFrame, fps);
      if (opacity <= 1e-4) continue;
      const frame = await pass1(index);
      planes[index] = { metaJson: frame.metaJson, picture: screens[index]?.main, fit: setup.devices[index]!.fit };
      const composite = (body: CachedPass1Frame) => compositePass2(wasm, body, screens[index] ?? {}, undefined, setup.devices[index]!.pass2ParamsJson);
      let area = phoneArea(frame);
      let rgba: Uint8Array;
      const poses = setup.devices[index]!.exposures?.[localFrame];
      if (poses) {
        const exposure = createExposure(width, height);
        for (const pose of poses) {
          const body = pose === setup.devices[index]!.bodyFrames[localFrame] ? frame : await pass1(index, pose);
          const part = phoneArea(body);
          exposure.add(part.w > 0 ? composite(body) : new Uint8Array(0), part);
        }
        ({ rgba, area } = exposure.finish());
      } else {
        // Out of the frame.
        if (area.w === 0 || area.h === 0) continue;
        rgba = composite(frame);
      }
      if (shot.depthOfField) ({ rgba, area } = applyDepthOfField(rgba, width, height, frame.metaJson, shot.depthOfField, area));
      const blurPx = computeEffectiveDeviceBlurPx(device, localFrame, fps, width, height);
      if (blurPx > 0.4) {
        rgba = applyOpticalBlurRgba(rgba, width, height, blurPx, area);
        area = blurredArea(area, blurPx, width, height);
      }
      blendRgbaWithOpacityOverRgb24(frameRgb, rgba, opacity, width, area);
      if (setup.popout) card = drawPopout(setup.popout, localFrame / fps, frame, screens[index]?.main, frameRgb, width, height);
    }
    if (shotHasEffects(shot)) drawShotEffects({ data: frameRgb, width, height, channels: 3 }, shot, planes, localFrame / fps);
    return { frameRgb, readMs, card };
  }
}
