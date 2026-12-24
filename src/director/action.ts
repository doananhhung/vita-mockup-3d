/**
 * Turns "the agent did X in this part of the recording" into ordinary camera keyframes for a still,
 * readable close-up. Pure: numbers in, keyframes out.
 *
 * World units are metres. The phone is not rotated, the camera looks straight down -Z and `cameraFovDeg`
 * is vertical, as in the renderer.
 */

export type ActionRect = [x: number, y: number, w: number, h: number];
type Vec3 = [number, number, number];

export interface ActionShotInput {
  shotId: string;
  frame: { width: number; height: number };
  cameraFovDeg: number;
  screen: { widthMeters: number; heightMeters: number };
  body: { heightMeters: number; depthMeters: number };
  /**
   * Centre of the visible screen surface from the model origin. Not every model has its screen at half
   * the body depth or exactly centred, so pass the measured point when it is known.
   */
  screenCentreMeters?: Vec3;
  /** Size of the recording as displayed (after rotation). */
  recording: { width: number; height: number };
  fit: "contain" | "cover";
  action: { startSec: number; endSec: number; rect: ActionRect; textPx?: number };
  /** `endSec` is the end of the segment, or the length of the recording when the segment has none. */
  segment: { startSec: number; endSec?: number; playbackRate: number };
  shotDurationSec: number;
  fps: number;
  viewport?: { centerX: number; centerY: number; heightRatio: number };
  /** Part of the frame free of platform UI and text slots, in pixels. A small margin is taken off here. */
  freeRegion: { x: number; y: number; width: number; height: number };
}

export interface ActionKeyframe {
  timeSec: number;
  easing: "linear" | "ease_in_out_sine";
  devicePosition: Vec3;
  deviceRotationDeg: Vec3;
  deviceScale: number;
  cameraPosition: Vec3;
  cameraTarget: Vec3;
  cameraFovDeg: number;
}

export interface ActionWarning {
  code: "ACTION_TEXT_TOO_SMALL" | "RECORDING_TOO_SMALL";
  message: string;
}

export interface ActionShot {
  keyframes: ActionKeyframe[];
  floatAmplitude: 0;
  /** The target as shares of the screen: [x, y, w, h]. */
  focusRect: ActionRect;
  /** Output pixels per recording pixel in the close view. */
  k: number;
  warnings: ActionWarning[];
}

/** The opening phone height when the shot has no viewport: the usual centred phone on a vertical frame. */
const DEFAULT_HEIGHT_RATIO = 0.72;
/** Absorbs the difference between the flat screen model and the rendered one, and keeps text off edges. */
const REGION_MARGIN = 0.02;
/** Smallest comfortable letter size on a phone, in pixels of a frame whose short side is 1080. */
const MIN_TEXT_PX = 30;
/** Typical UI text is about this share of the recording width; used when the author gives no size. */
const DEFAULT_TEXT_SHARE = 0.03;
/** A close-up keeps at least this share of the recording width and height, so the viewer keeps context. */
const CONTEXT_WIDTH_SHARE = 0.6;
const CONTEXT_HEIGHT_SHARE = 0.2;
/** Above this enlargement a recording looks soft. */
const MAX_SHARP_ENLARGEMENT = 1.75;
/** The camera stays this far out, to keep clear of the near plane and of the body. */
const MIN_CAMERA_DISTANCE = 0.12;
/** The camera arrives this long before the action, so the eye has settled when it starts. */
const SETTLE_SEC = 0.25;
/** A shorter move reads as a jump. */
const MIN_MOVE_SEC = 0.5;
/** Fastest comfortable travel of the target, in long frame sides per second. */
const MAX_PAN_PER_SEC = 0.25;
/** Fastest comfortable zoom, as change of ln(enlargement) per second. */
const MAX_ZOOM_PER_SEC = 1.2;
/** Peak speed of a sine ease-in-out relative to its average speed. */
const SINE_PEAK = Math.PI / 2;
/** Rounding noise allowed in comparisons. */
const EPS = 1e-9;

const fail = (shotId: string, field: string, value: unknown, fix: string): never => {
  throw new Error(`Shot "${shotId}": ${field} = ${JSON.stringify(value)} is not allowed. ${fix}`);
};

/**
 * Rejects `action` next to fields that would fight the computed camera. Takes the shot as the author
 * wrote it, before normalisation fills in `devices` and a default motion.
 */
export function assertActionAllowed(
  shot: {
    id: string;
    kind?: string | undefined;
    motion?: { preset?: string | undefined; keyframes?: unknown } | undefined;
    screenSegment?: unknown;
    devices?: unknown;
    focusRect?: unknown;
  },
  hasSceneClip: boolean,
): void {
  if (shot.kind === "graphic") fail(shot.id, "kind", shot.kind, "A graphic shot has no phone; remove action.");
  const preset = shot.motion?.preset;
  if (preset !== "focus_zoom") fail(shot.id, "motion.preset", preset ?? null, 'Set motion.preset to "focus_zoom" or remove action.');
  if (shot.devices !== undefined) fail(shot.id, "devices", "set", "Remove devices; action works on a single phone.");
  if (shot.focusRect !== undefined) fail(shot.id, "focusRect", shot.focusRect, "Remove focusRect; action computes it.");
  if (shot.motion?.keyframes !== undefined) fail(shot.id, "motion.keyframes", "set", "Remove the keyframes or remove action.");
  if (shot.screenSegment === undefined && !hasSceneClip) {
    fail(shot.id, "screenSegment", null, "Add a screenSegment to the shot, or a screenClip to the scene.");
  }
}

export function solveActionShot(input: ActionShotInput): ActionShot {
  const { shotId, frame, cameraFovDeg: fov, screen, body, recording, fit, action, segment, fps, freeRegion } = input;
  const positive = (field: string, value: number): void => {
    if (!(Number.isFinite(value) && value > 0)) fail(shotId, field, value, "Use a number above 0.");
  };
  positive("frame.width", frame.width);
  positive("frame.height", frame.height);
  positive("screen.widthMeters", screen.widthMeters);
  positive("screen.heightMeters", screen.heightMeters);
  positive("body.heightMeters", body.heightMeters);
  positive("body.depthMeters", body.depthMeters);
  positive("recording.width", recording.width);
  positive("recording.height", recording.height);
  positive("segment.playbackRate", segment.playbackRate);
  positive("durationSec", input.shotDurationSec);
  positive("fps", fps);
  positive("freeRegion.width", freeRegion.width);
  positive("freeRegion.height", freeRegion.height);
  if (!(fov > 1 && fov < 175)) fail(shotId, "cameraFovDeg", fov, "Use a value between 1 and 175.");

  const [x, y, w, h] = action.rect;
  const { width: sw, height: sh } = recording;
  if (!action.rect.every(Number.isFinite) || w <= 0 || h <= 0) {
    fail(shotId, "action.rect", action.rect, "Give [x, y, width, height] with width and height above 0.");
  }
  if (x < 0 || y < 0 || x + w > sw + EPS || y + h > sh + EPS) {
    fail(shotId, "action.rect", action.rect, `Keep it inside the ${sw}x${sh} recording.`);
  }
  // Metres per recording pixel.
  const m = (fit === "cover" ? Math.max : Math.min)(screen.widthMeters / sw, screen.heightMeters / sh);
  const visibleW = Math.min(sw, screen.widthMeters / m);
  const visibleH = Math.min(sh, screen.heightMeters / m);
  const cropX = (sw - visibleW) / 2;
  const cropY = (sh - visibleH) / 2;
  // Half a recording pixel: authors give whole pixels while the crop edge is usually fractional.
  if (x < cropX - 0.5 || y < cropY - 0.5 || x + w > sw - cropX + 0.5 || y + h > sh - cropY + 0.5) {
    const visible = [Math.ceil(cropX), Math.ceil(cropY), Math.floor(visibleW), Math.floor(visibleH)];
    fail(shotId, "action.rect", action.rect, `Fit "cover" crops it. Stay inside [${visible.join(", ")}] or use fit "contain".`);
  }

  if (!(action.endSec > action.startSec)) {
    fail(shotId, "action.endSec", action.endSec, `Make it later than action.startSec (${action.startSec}).`);
  }
  if (!(action.startSec >= segment.startSec - EPS)) {
    fail(shotId, "action.startSec", action.startSec, `The segment starts at ${segment.startSec}; start the action there or later.`);
  }
  if (segment.endSec !== undefined && !(action.endSec <= segment.endSec + EPS)) {
    fail(shotId, "action.endSec", action.endSec, `The segment ends at ${segment.endSec}; end the action there or earlier.`);
  }
  const start = (action.startSec - segment.startSec) / segment.playbackRate;
  const end = (action.endSec - segment.startSec) / segment.playbackRate;
  const duration = input.shotDurationSec;
  // Half a frame of slack: authors write rounded decimals.
  if (end > duration + 0.5 / fps) {
    const needed = Math.ceil(end * fps - EPS) / fps;
    fail(shotId, "action.endSec", action.endSec, `It ends ${end.toFixed(3)} s into a ${duration} s shot; set durationSec to at least ${Number(needed.toFixed(3))}.`);
  }
  const textPx = action.textPx ?? DEFAULT_TEXT_SHARE * sw;
  positive("action.textPx", textPx);

  const [centreX, centreY, surfaceZ] = input.screenCentreMeters ?? [0, 0, body.depthMeters / 2];
  const viewport = input.viewport ?? { centerX: 0.5, centerY: 0.5, heightRatio: DEFAULT_HEIGHT_RATIO };
  positive("viewport.heightRatio", viewport.heightRatio);
  const halfTan = Math.tan((fov * Math.PI) / 360);
  const focal = frame.height / (2 * halfTan);
  const openZ = body.heightMeters / (2 * viewport.heightRatio * halfTan);
  const devicePosition: Vec3 = [
    (viewport.centerX - 0.5) * 2 * openZ * halfTan * (frame.width / frame.height),
    (0.5 - viewport.centerY) * 2 * openZ * halfTan,
    0,
  ];
  // Target centre on the screen surface, in world metres.
  const worldX = devicePosition[0] + centreX + (x + w / 2 - sw / 2) * m;
  const worldY = devicePosition[1] + centreY - (y + h / 2 - sh / 2) * m;

  const rw = freeRegion.width * (1 - 2 * REGION_MARGIN);
  const rh = freeRegion.height * (1 - 2 * REGION_MARGIN);
  const rx = freeRegion.x + freeRegion.width * REGION_MARGIN;
  const ry = freeRegion.y + freeRegion.height * REGION_MARGIN;

  const enlargementAt = (z: number): number => (m * focal) / (z - surfaceZ);
  const kFit = Math.min(rw / w, rh / h);
  const kView = Math.min(rw / Math.max(w, CONTEXT_WIDTH_SHARE * sw), rh / Math.max(h, CONTEXT_HEIGHT_SHARE * sh));
  const kRead = (MIN_TEXT_PX * (Math.min(frame.width, frame.height) / 1080)) / textPx;
  const kWide = enlargementAt(openZ);
  const k = Math.min(kFit, enlargementAt(MIN_CAMERA_DISTANCE), Math.max(kRead, kWide, Math.min(kView, MAX_SHARP_ENLARGEMENT)));
  const closeZ = surfaceZ + (m * focal) / k;

  // Where a centred phone would put the target, moved as little as needed to keep all of it in the region.
  const clamp = (value: number, low: number, high: number): number => Math.min(high, Math.max(low, value));
  const tx = clamp(frame.width / 2 + (x + w / 2 - sw / 2) * k, rx + (w * k) / 2, rx + rw - (w * k) / 2);
  const ty = clamp(frame.height / 2 + (y + h / 2 - sh / 2) * k, ry + (h * k) / 2, ry + rh - (h * k) / 2);
  const camX = worldX - ((tx - frame.width / 2) * (closeZ - surfaceZ)) / focal;
  const camY = worldY + ((ty - frame.height / 2) * (closeZ - surfaceZ)) / focal;

  const pose = (timeSec: number, camera: Vec3, easing: ActionKeyframe["easing"] = "linear"): ActionKeyframe => ({
    timeSec,
    easing,
    devicePosition: [...devicePosition],
    deviceRotationDeg: [0, 0, 0],
    deviceScale: 1,
    cameraPosition: [...camera],
    cameraTarget: [camera[0], camera[1], 0],
    cameraFovDeg: fov,
  });
  const open: Vec3 = [0, 0, openZ];
  const close: Vec3 = [camX, camY, closeZ];

  const arrive = Math.floor((start - SETTLE_SEC) * fps + 1e-6) / fps;
  const openX = frame.width / 2 + (worldX * focal) / (openZ - surfaceZ);
  const openY = frame.height / 2 - (worldY * focal) / (openZ - surfaceZ);
  const move = Math.max(
    MIN_MOVE_SEC,
    (SINE_PEAK * Math.hypot(tx - openX, ty - openY)) / (MAX_PAN_PER_SEC * Math.max(frame.width, frame.height)),
    (SINE_PEAK * Math.abs(Math.log(k / kWide))) / MAX_ZOOM_PER_SEC,
  );
  // Without room for the move the shot opens on the close view, so the camera is never late.
  let keyframes: ActionKeyframe[];
  if (arrive >= move - EPS) {
    keyframes = [pose(0, open)];
    if (arrive - move > EPS) keyframes.push(pose(arrive - move, open));
    keyframes.push(pose(arrive, close, "ease_in_out_sine"));
    if (duration - arrive > EPS) keyframes.push(pose(duration, close));
  } else {
    // The renderer ignores a list with fewer than two keyframes.
    keyframes = [pose(0, close), pose(duration, close)];
  }

  const share = (start01: number, size01: number): [number, number] => {
    const from = clamp(start01, 0, 1);
    return [from, Math.min(1 - from, size01)];
  };
  const [fx, fw] = share(0.5 + ((x - sw / 2) * m) / screen.widthMeters, (w * m) / screen.widthMeters);
  const [fy, fh] = share(0.5 + ((y - sh / 2) * m) / screen.heightMeters, (h * m) / screen.heightMeters);

  const warnings: ActionWarning[] = [];
  if (k < kRead * (1 - EPS)) {
    warnings.push({
      code: "ACTION_TEXT_TOO_SMALL",
      message: `Shot "${shotId}": action.textPx = ${Number(textPx.toFixed(2))} renders at ${(textPx * k).toFixed(1)} px, below ${((kRead * textPx)).toFixed(1)} px. Use a smaller action.rect, show less text, or use a taller frame.`,
    });
  }
  if (k > MAX_SHARP_ENLARGEMENT * (1 + EPS)) {
    warnings.push({
      code: "RECORDING_TOO_SMALL",
      message: `Shot "${shotId}": recording width = ${sw} is enlarged ${k.toFixed(2)} times (limit ${MAX_SHARP_ENLARGEMENT}). Record at ${Math.ceil((sw * k) / MAX_SHARP_ENLARGEMENT)} px wide or more.`,
    });
  }
  return { keyframes, floatAmplitude: 0, focusRect: [fx, fy, fw, fh], k, warnings };
}
