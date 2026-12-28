/** Moves the phones of a shot in the frame without touching how they turn. */
import { resolveFramingViewport } from "../scene/presets.js";
import type { SceneConfigV2Input } from "../scene/schema.js";

type Shot = SceneConfigV2Input["shots"][number];
type Size = { width: number; height: number };
type Vec3 = [number, number, number];
const clamp = (value: number, low: number, high: number): number => Math.min(high, Math.max(low, value));

/** Makes a phone `scale` times as big and moves its picture by `shift` frame heights, without touching how it turns. */
function movePhone<T extends Pick<Shot, "viewport" | "framing" | "motion">>(layer: T, scale: number, shift: [number, number], from: Size, to: Size): T {
  const keyframes = layer.motion?.keyframes;
  if (keyframes && keyframes.length >= 2 && !layer.viewport) {
    return {
      ...layer,
      motion: {
        ...layer.motion,
        keyframes: keyframes.map((keyframe) => {
          const target = (keyframe.cameraTarget ?? [0, 0, 0]) as Vec3;
          const camera = (keyframe.cameraPosition ?? [0, 0.045, 0.42]) as Vec3;
          const back = camera.map((n, i) => (n - target[i]!) / scale) as Vec3;
          const distance = Math.hypot(...back);
          const [x, y, z] = back.map((n) => n / distance) as Vec3;
          // The camera stands upright: right is level, up is square to both.
          const level = Math.hypot(x, z) || 1;
          const right: Vec3 = [z / level, 0, -x / level];
          const up: Vec3 = [y * right[2], z * right[0] - x * right[2], -y * right[0]];
          const frameHeight = 2 * distance * Math.tan(((keyframe.cameraFovDeg ?? 34) * Math.PI) / 360);
          const move = right.map((r, i) => (-shift[0] * r + shift[1] * up[i]!) * frameHeight) as Vec3;
          return { ...keyframe, cameraTarget: target.map((n, i) => n + move[i]!) as Vec3, cameraPosition: target.map((n, i) => n + back[i]! + move[i]!) as Vec3 };
        }),
      },
    };
  }
  const old = layer.viewport ?? resolveFramingViewport(layer.framing ?? "center", from.width / from.height);
  const { framing: _framing, ...rest } = layer;
  return {
    ...(rest as T),
    viewport: {
      ...old,
      centerX: clamp(0.5 + (((old.centerX ?? 0.5) - 0.5) * (from.width / from.height) * scale + shift[0]) / (to.width / to.height), -0.5, 1.5),
      centerY: clamp(0.5 + ((old.centerY ?? 0.5) - 0.5) * scale + shift[1], -0.5, 1.5),
      heightRatio: clamp((old.heightRatio ?? 0.72) * scale, 0.15, 1.5),
    },
  };
}

/** The same for every phone of a shot. */
export const moveShot = <T extends Pick<Shot, "viewport" | "framing" | "motion" | "devices">>(shot: T, scale: number, shift: [number, number], from: Size, to: Size): T =>
  shot.devices ? { ...shot, devices: shot.devices.map((device) => movePhone(device, scale, shift, from, to)) } : movePhone(shot, scale, shift, from, to);
