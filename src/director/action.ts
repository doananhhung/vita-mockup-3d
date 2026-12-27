import { SAFE_SCREEN_SCALE } from "../media/clip.js";
/**
 * Turns "the agent did X in this part of the recording" into ordinary camera keyframes for a still,
 * readable close-up. Pure: numbers in, keyframes out.
 *
 * World units are metres. The camera looks straight down -Z and `cameraFovDeg` is vertical, as in the
 * renderer. With a `tilt` the phone turns about the target, so the target stays where it was framed.
 */

export type ActionRect = [x: number, y: number, w: number, h: number];
type Vec3 = [number, number, number];
export type ActionTilt = "left" | "right" | "none";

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
  fit: "contain" | "cover" | "safe";
  action: { startSec: number; endSec: number; rect: ActionRect; textPx?: number; tilt?: ActionTilt };
  /** `endSec` is the end of the segment, or the length of the recording when the segment has none. */
  segment: { startSec: number; endSec?: number; playAtSec?: number | undefined; playbackRate: number };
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
  /** Where the target is in the close view, in pixels of the frame, and when the shot holds it (seconds of the shot). */
  target: { x: number; y: number; width: number; height: number; fromSec: number; toSec: number };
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
/** How the phone leans in a tilted close-up: enough to show its depth, with text still easy to read. */
const TILT_DEG: Vec3 = [-12, 16, 9];
/** Weaker tilts to try when the full one would make the text too small. */
const TILT_STRENGTHS = [1, 0.6, 0.3];
/** A shot that opens on the close view starts this much more tilted and settles. */
const OPENING_TILT = 1.7;
/** A shorter settling reads as a twitch. */
const MIN_SETTLE_SEC = 0.3;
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

/** Turns a vector the way the renderer turns the phone: about x, then y, then z. */
function rotate([x, y, z]: Vec3, rotationDeg: Vec3): Vec3 {
  const [a, b, c] = rotationDeg.map((deg) => (deg * Math.PI) / 180) as Vec3;
  const [x1, y1] = [x * Math.cos(c) - y * Math.sin(c), x * Math.sin(c) + y * Math.cos(c)];
  const [x2, z2] = [x1 * Math.cos(b) + z * Math.sin(b), z * Math.cos(b) - x1 * Math.sin(b)];
  return [x2, y1 * Math.cos(a) - z2 * Math.sin(a), y1 * Math.sin(a) + z2 * Math.cos(a)];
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
  const m = (fit === "cover" ? Math.max : Math.min)(screen.widthMeters / sw, screen.heightMeters / sh) * (fit === "safe" ? SAFE_SCREEN_SCALE : 1);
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
  const outputSec = (sourceSec: number) => (segment.playAtSec ?? 0) + (sourceSec - segment.startSec) / segment.playbackRate;
  const start = outputSec(action.startSec);
  const end = outputSec(action.endSec);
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
  let k = Math.min(kFit, enlargementAt(MIN_CAMERA_DISTANCE), Math.max(kRead, kWide, Math.min(kView, MAX_SHARP_ENLARGEMENT)));
  let closeZ = surfaceZ + (m * focal) / k;

  // Where a centred phone would put the target, moved as little as needed to keep all of it in the region.
  const clamp = (value: number, low: number, high: number): number => Math.min(high, Math.max(low, value));
  let tx = clamp(frame.width / 2 + (x + w / 2 - sw / 2) * k, rx + (w * k) / 2, rx + rw - (w * k) / 2);
  let ty = clamp(frame.height / 2 + (y + h / 2 - sh / 2) * k, ry + (h * k) / 2, ry + rh - (h * k) / 2);
  let target = { x: tx - (w * k) / 2, y: ty - (h * k) / 2, width: w * k, height: h * k };
  let closeRotation: Vec3 = [0, 0, 0];
  const tilt = action.tilt ?? "none";
  const mirror = tilt === "right" ? -1 : 1;
  for (const strength of tilt === "none" ? [] : TILT_STRENGTHS) {
    const rotation: Vec3 = [TILT_DEG[0] * strength, TILT_DEG[1] * strength * mirror, TILT_DEG[2] * strength * mirror];
    const corners = [[-1, -1], [1, -1], [-1, 1], [1, 1]].map(([sx, sy]) => rotate([(sx! * w * m) / 2, (sy! * h * m) / 2, 0], rotation));
    // Perspective makes the near corners larger, so pull back and shift until all four are in the region.
    let [tk, px, py] = [k, tx, ty];
    let box = target;
    let inside = false;
    for (let i = 0; i < 60 && !inside; i++) {
      const distance = (m * focal) / tk;
      const at = corners.map(([cx, cy, cz]) => {
        const scale = distance / (distance - cz);
        return [frame.width / 2 + (px - frame.width / 2 + cx * (focal / distance)) * scale, frame.height / 2 + (py - frame.height / 2 - cy * (focal / distance)) * scale] as const;
      });
      const [left, right] = [Math.min(...at.map((p) => p[0])), Math.max(...at.map((p) => p[0]))];
      const [top, bottom] = [Math.min(...at.map((p) => p[1])), Math.max(...at.map((p) => p[1]))];
      box = { x: left, y: top, width: right - left, height: bottom - top };
      inside = left >= rx - 0.5 && right <= rx + rw + 0.5 && top >= ry - 0.5 && bottom <= ry + rh + 0.5;
      if (inside) break;
      tk *= Math.min(1, rw / box.width, rh / box.height);
      px += clamp(left, rx, Math.max(rx, rx + rw - box.width)) - left;
      py += clamp(top, ry, Math.max(ry, ry + rh - box.height)) - top;
    }
    if (!inside || tk < Math.min(k, kRead) * (1 - EPS)) continue;
    [k, tx, ty, target, closeRotation] = [tk, px, py, box, rotation];
    closeZ = surfaceZ + (m * focal) / k;
    break;
  }
  const camX = worldX - ((tx - frame.width / 2) * (closeZ - surfaceZ)) / focal;
  const camY = worldY + ((ty - frame.height / 2) * (closeZ - surfaceZ)) / focal;

  /** Where the phone must be so that turning it leaves the target in place. */
  const turnedAboutTarget = (rotation: Vec3): Vec3 => {
    const arm: Vec3 = [worldX - devicePosition[0], worldY - devicePosition[1], surfaceZ];
    const turned = rotate(arm, rotation);
    return devicePosition.map((value, i) => value + arm[i]! - turned[i]!) as Vec3;
  };
  const pose = (timeSec: number, camera: Vec3, easing: ActionKeyframe["easing"] = "linear", rotation: Vec3 = [0, 0, 0]): ActionKeyframe => ({
    timeSec,
    easing,
    devicePosition: turnedAboutTarget(rotation),
    deviceRotationDeg: [...rotation],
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
    keyframes.push(pose(arrive, close, "ease_in_out_sine", closeRotation));
    if (duration - arrive > EPS) keyframes.push(pose(duration, close, "linear", closeRotation));
  } else {
    // The renderer ignores a list with fewer than two keyframes.
    const settles = arrive >= MIN_SETTLE_SEC && closeRotation.some((deg) => deg !== 0);
    keyframes = settles
      ? [pose(0, close, "linear", closeRotation.map((deg) => deg * OPENING_TILT) as Vec3), pose(arrive, close, "ease_in_out_sine", closeRotation), pose(duration, close, "linear", closeRotation)]
      : [pose(0, close, "linear", closeRotation), pose(duration, close, "linear", closeRotation)];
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
      message: `Shot "${shotId}": action.textPx = ${Number(textPx.toFixed(2))} renders at ${(textPx * k).toFixed(1)} px, below ${((kRead * textPx)).toFixed(1)} px. ${action.textPx === undefined ? "That letter height is an estimate; measure the capital letters in the recording and set action.textPx first. " : ""}Use a smaller action.rect, show less text, or use a taller frame.`,
    });
  }
  if (k > MAX_SHARP_ENLARGEMENT * (1 + EPS)) {
    warnings.push({
      code: "RECORDING_TOO_SMALL",
      message: `Shot "${shotId}": recording width = ${sw} is enlarged ${k.toFixed(2)} times (limit ${MAX_SHARP_ENLARGEMENT}). Record at ${Math.ceil((sw * k) / MAX_SHARP_ENLARGEMENT)} px wide or more.`,
    });
  }
  return { keyframes, floatAmplitude: 0, focusRect: [fx, fy, fw, fh], target: { ...target, fromSec: Math.max(0, start), toSec: end }, k, warnings };
}
