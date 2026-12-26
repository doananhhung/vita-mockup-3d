/**
 * Brand-agnostic extra 3D commercial camera & device motion presets.
 *
 * Exports:
 * - `EXTRA_MOTION_PRESETS`: 4 commercial camera motion presets
 * - `isExtraMotionPreset`: strict runtime type guard
 * - `evaluateExtraCameraMotion`: pure deterministic pose evaluator returning
 *   `{ pos, rot, scale, camPos, camTarget, fovDeg }`
 */

import { resolveFocusZoomTarget } from "./presets.js";

export const EXTRA_MOTION_PRESETS = [
  "whip_orbit_reveal",
  "dolly_hotspot_zoom",
  "flat_lay_glide",
  "parallax_duo_stack",
] as const;

export type ExtraMotionPresetId = (typeof EXTRA_MOTION_PRESETS)[number];
export type Vec3 = [number, number, number];
export type FocusUvRect = readonly [number, number, number, number];

export interface EvaluatedCameraMotionPose {
  pos: Vec3;
  rot: Vec3;
  scale: number;
  camPos: Vec3;
  camTarget: Vec3;
  fovDeg: number;
}

export interface ExtraCameraMotionParams {
  /** Normalized shot time in [0, 1] (must be finite; clamped to [0, 1]). */
  t: number;
  /** Base device world-space offset in meters (default [0, 0, 0]). */
  deviceOffset?: readonly [number, number, number];
  /** Base camera look-at target offset in meters (default [0, 0, 0]). */
  targetOffset?: readonly [number, number, number];
  /** Base camera distance along +Z in meters (default 0.38). */
  baseCameraDistance?: number;
  /** Base camera vertical FOV in degrees (default 36). */
  baseFovDeg?: number;
  /** Optional base Euler pitch hint in degrees. */
  pitchDeg?: number;
  /** Optional start yaw hint in degrees. */
  yawStartDeg?: number;
  /** Optional end/settle yaw hint in degrees. */
  yawEndDeg?: number;
  /** Optional base roll hint in degrees. */
  rollDeg?: number;
  /** Subtle vertical float amplitude in meters (default 0.0025). */
  floatAmplitude?: number;
  /** Real-world device height in meters (default 0.1599, iPhone 15 Pro Max reference). */
  deviceHeightMeters?: number;
  /** Real-world display dimensions in meters (default 0.071438 x 0.154374). */
  screenSizeMeters?: { readonly widthMeters: number; readonly heightMeters: number };
  /** Target UI focus rect `[u, v, w, h]` in [0, 1] for `dolly_hotspot_zoom`. */
  focusRect?: FocusUvRect;
  /** Alias for `focusRect` for hotspot-driven UI shots. */
  hotspotUvRect?: FocusUvRect;
  /** Explicit lateral direction sign (+1 or -1) for whip arrival / glide direction. */
  directionSign?: 1 | -1;
  /** Depth stack layer index for `parallax_duo_stack` (0 = hero foreground, 1+ = rear companion). */
  deviceZIndex?: number;
  /** Fallback stack order index for `parallax_duo_stack` when `deviceZIndex` is omitted. */
  deviceIndex?: number;
  /** Total devices in multi-phone showcase (default 2). */
  deviceCount?: number;
  /** Output aspect ratio (`width / height`, default 9 / 16). */
  aspectRatio?: number;
  /** Whether normalized viewport placement is active (default false). */
  useViewport?: boolean;
}

const DEFAULT_DEVICE_HEIGHT_M = 0.1599;
const DEFAULT_SCREEN_SIZE_M = { widthMeters: 0.071438, heightMeters: 0.154374 } as const;
const DEFAULT_BASE_CAMERA_DIST_M = 0.38;
const DEFAULT_BASE_FOV_DEG = 36;
const DEFAULT_FLOAT_AMPLITUDE_M = 0.0025;
const MAX_READING_BEAT_YAW_DEG = 32;

export function isExtraMotionPreset(value: unknown): value is ExtraMotionPresetId {
  return (
    typeof value === "string" &&
    (EXTRA_MOTION_PRESETS as readonly string[]).includes(value)
  );
}

function clamp01(value: number): number {
  return value < 0 ? 0 : value > 1 ? 1 : value;
}

function clampRange(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  if (edge0 === edge1) return x < edge0 ? 0 : 1;
  const u = clamp01((x - edge0) / (edge1 - edge0));
  return u * u * (3 - 2 * u);
}

function easeOutQuint(t: number): number {
  const u = clamp01(t);
  return 1 - Math.pow(1 - u, 5);
}

function easeInOutCubic(t: number): number {
  const u = clamp01(t);
  return u < 0.5 ? 4 * u * u * u : 1 - Math.pow(-2 * u + 2, 3) / 2;
}

function easeInOutSine(t: number): number {
  const u = clamp01(t);
  return -(Math.cos(Math.PI * u) - 1) / 2;
}

function assertOptionalFinite(
  value: number | undefined,
  field: string,
  min?: number,
  max?: number,
): void {
  if (value === undefined) return;
  if (!Number.isFinite(value)) {
    throw new Error(`Invalid camera motion ${field}: ${String(value)} (must be finite).`);
  }
  if (min !== undefined && value < min) {
    throw new Error(`Invalid camera motion ${field}: ${value} (must be >= ${min}).`);
  }
  if (max !== undefined && value > max) {
    throw new Error(`Invalid camera motion ${field}: ${value} (must be <= ${max}).`);
  }
}

function assertOptionalVec3(
  vec: readonly [number, number, number] | undefined,
  field: string,
): [number, number, number] {
  if (vec === undefined) return [0, 0, 0];
  if (
    vec.length !== 3 ||
    !Number.isFinite(vec[0]) ||
    !Number.isFinite(vec[1]) ||
    !Number.isFinite(vec[2])
  ) {
    throw new Error(`Invalid camera motion ${field}: expected finite [x, y, z] tuple.`);
  }
  return [vec[0], vec[1], vec[2]];
}

function validateOptionalFocusRect(
  rect: FocusUvRect | undefined,
  field: string,
): [number, number, number, number] | undefined {
  if (rect === undefined) return undefined;
  const [u, v, w, h] = rect;
  if (!Number.isFinite(u) || !Number.isFinite(v) || !Number.isFinite(w) || !Number.isFinite(h)) {
    throw new Error(`Invalid camera motion ${field}: all coordinates must be finite.`);
  }
  if (u < -1e-6 || v < -1e-6 || w <= 0 || h <= 0 || u + w > 1 + 1e-6 || v + h > 1 + 1e-6) {
    throw new Error(
      `Invalid camera motion ${field} [${u}, ${v}, ${w}, ${h}]: must lie inside [0, 1] x [0, 1].`,
    );
  }
  return [clamp01(u), clamp01(v), Math.min(1 - clamp01(u), w), Math.min(1 - clamp01(v), h)];
}

/**
 * Pure deterministic evaluator for the 4 extra commercial 3D camera motions.
 */
export function evaluateExtraCameraMotion(
  preset: ExtraMotionPresetId,
  params: ExtraCameraMotionParams,
): EvaluatedCameraMotionPose {
  if (!isExtraMotionPreset(preset)) {
    throw new Error(
      `Invalid extra motion preset "${String(preset)}". Valid presets: ${EXTRA_MOTION_PRESETS.join(", ")}`,
    );
  }
  if (!Number.isFinite(params.t)) {
    throw new Error(`Invalid camera motion t: ${String(params.t)} (must be finite).`);
  }

  assertOptionalFinite(params.baseCameraDistance, "baseCameraDistance", 0.05);
  assertOptionalFinite(params.baseFovDeg, "baseFovDeg", 10, 120);
  assertOptionalFinite(params.pitchDeg, "pitchDeg", -89, 89);
  assertOptionalFinite(params.yawStartDeg, "yawStartDeg", -180, 180);
  assertOptionalFinite(params.yawEndDeg, "yawEndDeg", -180, 180);
  assertOptionalFinite(params.rollDeg, "rollDeg", -180, 180);
  assertOptionalFinite(params.floatAmplitude, "floatAmplitude", 0, 0.2);
  assertOptionalFinite(params.deviceHeightMeters, "deviceHeightMeters", 0.01);
  assertOptionalFinite(params.deviceZIndex, "deviceZIndex", -10, 20);
  assertOptionalFinite(params.deviceIndex, "deviceIndex", 0, 20);
  assertOptionalFinite(params.deviceCount, "deviceCount", 1, 20);
  assertOptionalFinite(params.aspectRatio, "aspectRatio", 0.1, 10);

  if (params.screenSizeMeters !== undefined) {
    assertOptionalFinite(params.screenSizeMeters.widthMeters, "screenSizeMeters.widthMeters", 0.005);
    assertOptionalFinite(params.screenSizeMeters.heightMeters, "screenSizeMeters.heightMeters", 0.005);
  }
  if (
    params.directionSign !== undefined &&
    params.directionSign !== 1 &&
    params.directionSign !== -1
  ) {
    throw new Error(`Invalid camera motion directionSign: ${String(params.directionSign)} (expected 1 or -1).`);
  }

  const deviceOffset = assertOptionalVec3(params.deviceOffset, "deviceOffset");
  const targetOffset = assertOptionalVec3(params.targetOffset, "targetOffset");
  const focusRect = validateOptionalFocusRect(
    params.focusRect ?? params.hotspotUvRect,
    params.focusRect !== undefined ? "focusRect" : "hotspotUvRect",
  );

  const t = clamp01(params.t);
  const deviceHeightMeters = params.deviceHeightMeters ?? DEFAULT_DEVICE_HEIGHT_M;
  const hScale = deviceHeightMeters / DEFAULT_DEVICE_HEIGHT_M;
  const baseDist = params.baseCameraDistance ?? DEFAULT_BASE_CAMERA_DIST_M * hScale;
  const baseFov = params.baseFovDeg ?? DEFAULT_BASE_FOV_DEG;
  const floatAmp = params.floatAmplitude ?? DEFAULT_FLOAT_AMPLITUDE_M * hScale;
  const floatWave = Math.sin(t * Math.PI * 2.0) * floatAmp;
  const dir: 1 | -1 =
    params.directionSign ?? (params.rollDeg !== undefined && params.rollDeg < 0 ? -1 : 1);
  const baseCamY = params.useViewport ? 0 : 0.018 * hScale;
  const screenSize = params.screenSizeMeters ?? DEFAULT_SCREEN_SIZE_M;

  switch (preset) {
    case "whip_orbit_reveal": {
      // High-velocity arrival sweep decelerating via ease_out_quint into crisp readable hero angle.
      const e = easeOutQuint(t);
      const settleDrift = smoothstep(0.35, 1.0, t);
      const yawStart = clampRange(params.yawStartDeg ?? -52 * dir, -90, 90);
      const heroYaw = clampRange(params.yawEndDeg ?? 10 * dir, -22, 22);
      const rawYaw = lerp(yawStart, heroYaw, e) - 5.5 * dir * settleDrift;
      // Reading beats (t >= 0.35) naturally and smoothly stay within |yaw| <= 32 deg.
      const yaw = t >= 0.35 ? clampRange(rawYaw, -MAX_READING_BEAT_YAW_DEG, MAX_READING_BEAT_YAW_DEG) : rawYaw;

      const pitch = lerp(-12, params.pitchDeg ?? -3, e);
      const roll = lerp(11 * dir, clampRange(params.rollDeg ?? 2 * dir, -12, 12), e);

      return {
        pos: [
          deviceOffset[0] + lerp(0.055 * dir * hScale, 0, e),
          deviceOffset[1] + lerp(-0.012 * hScale, 0, e) + floatWave * 0.65,
          deviceOffset[2] + lerp(-0.025 * hScale, 0, e),
        ],
        rot: [pitch, yaw, roll],
        scale: lerp(0.92, 1.0, e),
        camPos: [
          lerp(0.016 * dir * hScale, 0, e),
          lerp(baseCamY + 0.012 * hScale, baseCamY, e),
          lerp(baseDist * 1.08, baseDist * 0.98, e) - 0.012 * hScale * settleDrift,
        ],
        camTarget: [
          targetOffset[0] + lerp(0.014 * dir * hScale, 0, e),
          targetOffset[1],
          targetOffset[2],
        ],
        fovDeg: lerp(baseFov + 4, baseFov, e),
      };
    }

    case "dolly_hotspot_zoom": {
      // Smooth dolly-in + subtle parallax yaw tracking directly onto declared focusRect / hotspotUvRect.
      const dollyE = easeInOutCubic(clamp01(t / 0.55));
      const holdPush = smoothstep(0.55, 1.0, t);
      const focus = resolveFocusZoomTarget(focusRect, baseDist, screenSize);

      const hotspotYawBias = clampRange(
        (-focus.targetOffset[0] / Math.max(0.01, screenSize.widthMeters * 0.5)) * 8,
        -10,
        10,
      );
      const startYaw = clampRange(params.yawStartDeg ?? 14 * dir, -28, 28);
      const endYaw = clampRange(params.yawEndDeg ?? hotspotYawBias, -24, 24);
      const yaw = clampRange(
        lerp(startYaw, endYaw, dollyE) + Math.sin(holdPush * Math.PI) * 2.5 * dir,
        -MAX_READING_BEAT_YAW_DEG,
        MAX_READING_BEAT_YAW_DEG,
      );
      const pitch = lerp(params.pitchDeg ?? -5, -1.5, dollyE);
      const roll = lerp(clampRange(params.rollDeg ?? 0, -10, 10), 0, dollyE);

      const targetX = lerp(targetOffset[0], deviceOffset[0] + focus.targetOffset[0], dollyE);
      const targetY = lerp(targetOffset[1], deviceOffset[1] + focus.targetOffset[1], dollyE);
      const targetZ = targetOffset[2];

      const camX = lerp(0, deviceOffset[0] + focus.targetOffset[0] * 0.68, dollyE);
      const camY = lerp(baseCamY, deviceOffset[1] + focus.targetOffset[1] * 0.78 + baseCamY * 0.2, dollyE);
      const camZ = lerp(baseDist, focus.zoomDistance, dollyE) * (1 - 0.035 * holdPush);

      return {
        pos: [deviceOffset[0], deviceOffset[1] + floatWave * 0.35, deviceOffset[2]],
        rot: [pitch, yaw, roll],
        scale: 1.0,
        camPos: [camX, camY, camZ],
        camTarget: [targetX, targetY, targetZ],
        fovDeg: lerp(baseFov, Math.max(24, baseFov - 4), dollyE),
      };
    }

    case "flat_lay_glide": {
      // Elevated isometric angled sweeping glide over UI plane across a multi-row list (|yaw| <= 32 deg).
      const s = easeInOutSine(t);
      const yawStart = clampRange(params.yawStartDeg ?? 24 * dir, -30, 30);
      const yawEnd = clampRange(params.yawEndDeg ?? 14 * dir, -30, 30);
      const yaw = clampRange(
        lerp(yawStart, yawEnd, s),
        -MAX_READING_BEAT_YAW_DEG,
        MAX_READING_BEAT_YAW_DEG,
      );
      const pitch = lerp(params.pitchDeg ?? -36, (params.pitchDeg ?? -36) + 7, s);
      const roll = lerp(16 * dir, 10 * dir, s);

      const listTravelY = lerp(0.032, -0.034, s) * hScale;
      const listTravelX = lerp(-0.014 * dir, 0.014 * dir, s) * hScale;

      return {
        pos: [deviceOffset[0], deviceOffset[1] + floatWave * 0.25, deviceOffset[2]],
        rot: [pitch, yaw, roll],
        scale: 1.0,
        camPos: [
          deviceOffset[0] + listTravelX * 0.9,
          deviceOffset[1] + listTravelY + 0.042 * hScale,
          lerp(baseDist * 0.78, baseDist * 0.70, s),
        ],
        camTarget: [
          targetOffset[0] + deviceOffset[0] + listTravelX * 0.65,
          targetOffset[1] + deviceOffset[1] + listTravelY,
          targetOffset[2],
        ],
        fovDeg: lerp(baseFov + 2, baseFov, s),
      };
    }

    case "parallax_duo_stack": {
      // Layered depth motion offset by deviceZIndex / deviceIndex for multi-phone showcase shots.
      const layerIdx = params.deviceZIndex ?? params.deviceIndex ?? 0;
      const absLayer = Math.abs(layerIdx);
      const staggerDelay = Math.min(0.22, absLayer * 0.09);
      const layerEnter = easeOutQuint(clamp01((t - staggerDelay) / Math.max(0.25, 0.62 - staggerDelay)));
      const glide = easeInOutSine(t);

      // Alternating complementary side placement: layer 0 front-left, layer 1 rear-right, etc.
      const sideSign = layerIdx === 0 ? -1 : layerIdx % 2 === 1 ? 1 : -1;
      const parallaxRate = 1 / (1 + absLayer * 0.42);
      const spreadX =
        layerIdx === 0
          ? -0.022 * hScale
          : sideSign * (0.026 + Math.max(0, absLayer - 1) * 0.018) * hScale;
      const entrySlideX = lerp(
        spreadX * 0.35 + 0.032 * dir * parallaxRate * hScale,
        spreadX,
        layerEnter,
      );
      const driftX = lerp(-0.008, 0.008, glide) * dir * parallaxRate * hScale;

      const posX = deviceOffset[0] + entrySlideX + driftX;
      const posY =
        deviceOffset[1] +
        layerIdx * 0.014 * hScale +
        lerp(-0.026 * hScale, 0, layerEnter) +
        Math.sin(t * Math.PI * 2.0 + layerIdx * 0.85) * floatAmp;
      const posZ =
        deviceOffset[2] - layerIdx * 0.045 * hScale + lerp(-0.018 * hScale, 0, layerEnter);

      const scale = Math.max(0.75, 1.0 - Math.max(0, layerIdx) * 0.06) * lerp(0.95, 1.0, layerEnter);

      const defaultYawStart = clampRange(-sideSign * (20 + Math.min(2, absLayer) * 4), -28, 28);
      const defaultYawEnd = clampRange(-sideSign * (12 + Math.min(2, absLayer) * 4), -24, 24);
      const yaw = clampRange(
        lerp(
          params.yawStartDeg !== undefined ? clampRange(params.yawStartDeg, -30, 30) : defaultYawStart,
          params.yawEndDeg !== undefined ? clampRange(params.yawEndDeg, -30, 30) : defaultYawEnd,
          glide,
        ),
        -MAX_READING_BEAT_YAW_DEG,
        MAX_READING_BEAT_YAW_DEG,
      );
      const pitch = lerp(-6, params.pitchDeg ?? -2, layerEnter) + layerIdx * 1.5;
      const roll = lerp(sideSign * 3.5, sideSign * 1.5, layerEnter);

      // Shared coherent camera glide across all layers in the stack.
      return {
        pos: [posX, posY, posZ],
        rot: [pitch, yaw, roll],
        scale,
        camPos: [
          lerp(-0.012 * dir, 0.012 * dir, glide) * hScale,
          lerp(0.012, 0.004, glide) * hScale,
          lerp(baseDist * 1.12, baseDist * 1.02, glide),
        ],
        camTarget: [targetOffset[0], targetOffset[1], targetOffset[2]],
        fovDeg: baseFov,
      };
    }
  }
}
