/**
 * Complete storyboards for ads of 14 to 19 seconds. Cuts fall on half seconds, the beat of 120 bpm music.
 * The camera is set with keyframes, so every shot has its own angle and never stands still.
 */
import { DEFAULT_DEVICE_ID, type SceneConfigV2Input } from "../scene/schema.js";
import type { ThemePresetDefinition } from "./guide.js";

type Shot = SceneConfigV2Input["shots"][number];
type Overlay = NonNullable<SceneConfigV2Input["overlays"]>[number];
type Rgb = [number, number, number];
type Vec3 = [number, number, number];
type Easing = "linear" | "ease_in_out_cubic" | "ease_out_cubic" | "ease_in_out_sine" | "ease_out_back";

export type StoryboardId = "kinetic_launch" | "fold_reveal" | "guided_tour";

export const STORYBOARDS: readonly { id: StoryboardId; displayName: string; targetDurationSec: number; summary: string }[] = [
  {
    id: "kinetic_launch", displayName: "Kinetic Launch", targetDurationSec: 19,
    summary: "Fast words on the beat -> back of the phone rises under a question -> phone spins from its back to its screen -> tilted close-up that pulls back -> feature cards over a blurred phone -> two colour flips -> three phones -> endcard. For most apps.",
  },
  {
    id: "fold_reveal", displayName: "Foldable Reveal", targetDurationSec: 14.5,
    summary: "A shut foldable phone opens onto the wide layout -> sweep across the open display -> the same app on a phone -> endcard. For apps with a tablet or dashboard layout. Needs iphone-duo.",
  },
  {
    id: "guided_tour", displayName: "Guided Tour", targetDurationSec: 16,
    summary: "One phone, one camera move without cuts: arrives, leans left, leans right, dives into a detail, returns. Calm; for finance, health and work apps.",
  },
];

export const FOLDABLE_DEVICE_ID = "iphone-duo";

export interface Look {
  theme: ThemePresetDefinition;
  deviceId: string;
  /** Portrait formats have titles above the phone; the others beside it. */
  portrait: boolean;
  /** Width over height of the video. */
  aspect: number;
}

const FOV_DEG = 34;

/**
 * A 9:16 video is made for TikTok, Reels and Shorts, whose own buttons and captions cover the top 13%, the
 * bottom 24% and a strip at the right. Texts stand where all three leave them free, on the axis of the phone.
 */
export const isTall = (look: Look): boolean => look.aspect < 0.6;
const TALL_TITLE = { slot: undefined, anchor: { xRatio: 0.5, yRatio: 0.198 }, align: "center" as const, fontSizePx: 104, maxWidthRatio: 0.9 };
/** In the middle of the free area, and narrow enough to stay clear of the buttons at the right. */
const TALL_BIG_WORD = { slot: undefined, anchor: { xRatio: 0.5, yRatio: 0.44 }, align: "center" as const, fontSizePx: 150, maxWidthRatio: 0.7 };

/** A camera that looks straight at `target`; `distance` in metres (0.38 shows a whole phone, 0.18 is a close-up). */
export function view(timeSec: number, rotation: Vec3, distance: number, target: [number, number], easing: Easing, position: Vec3 = [0, 0, 0]) {
  const [x, y] = target;
  return {
    timeSec, easing, devicePosition: position, deviceRotationDeg: rotation, deviceScale: 1,
    cameraPosition: [x, y, distance] as Vec3, cameraTarget: [x, y, 0] as Vec3, cameraFovDeg: FOV_DEG,
  };
}

export function camera(...keyframes: ReturnType<typeof view>[]): NonNullable<Shot["motion"]> {
  return { preset: "keyframes", floatAmplitude: 0, keyframes };
}

/** Where a camera at `distance` looks so that the phone leaves room for the title. */
export function besideTitle(look: Look, distance: number): [number, number] {
  const height = 2 * distance * Math.tan((FOV_DEG * Math.PI) / 360);
  // Two lines of text take a larger share of a 4:5 picture than of a 9:16 one.
  return look.portrait ? [0, height * (look.aspect > 0.9 ? 0.25 : look.aspect > 0.7 ? 0.2 : 0.15)] : [-height * look.aspect * 0.2, 0];
}

export const NO_SHADOW = { mode: "none" as const, opacity: 0 };

export function title(look: Look, shotId: string, text: string, extra: Partial<Overlay> = {}): Overlay {
  return {
    id: `${shotId}-title`, kind: "headline", slot: look.portrait ? "top_safe" : "left_col", shotId, text,
    fontSizePx: look.portrait ? 116 : 96, fontWeight: 800, lineHeight: 1.14, letterSpacingEm: -0.04,
    colorRgb: [...look.theme.inkRgb], accentRgb: [...look.theme.accentRgb],
    enterAnimation: "word_stagger", enterDurationSec: 0.5, exitAnimation: "none", ...(isTall(look) ? TALL_TITLE : {}), ...extra,
  };
}

/** Text on a card, for shots where the screen fills the frame. */
export function caption(look: Look, shotId: string, text: string): Overlay {
  return title(look, shotId, text, {
    ...(isTall(look) ? { anchor: { xRatio: 0.5, yRatio: 0.215 } } : { slot: "bottom_safe" as const }), fontSizePx: 96, colorRgb: [...look.theme.ctaTextRgb], accentRgb: [...look.theme.ctaTextRgb],
    backdrop: { colorRgb: [...look.theme.ctaFillRgb], opacity: 1, radiusPx: 44, paddingPx: 40 },
    allowScreenOverlap: true, enterAnimation: "spring_pop",
  });
}

export function wordShot(id: string, durationSec: number, rgb: Rgb): Shot {
  return { id, kind: "graphic", durationSec, background: { type: "solid", rgb: [...rgb] }, backgroundOrbs: [] };
}

/** Words over the back of a phone that rises from below, so the product is there before the reveal. */
export function risingPhoneShot(look: Look, id: string, durationSec: number, rgb: Rgb): Shot {
  const distance = 0.3;
  const height = 2 * distance * Math.tan((FOV_DEG * Math.PI) / 360);
  // The top of the phone stops below the words, which stand higher in a 9:16 picture.
  const top = height * (0.5 - (isTall(look) ? 0.58 : 0.74));
  const centre = top - 0.082;
  return {
    id, durationSec, shadow: NO_SHADOW, background: { type: "solid", rgb: [...rgb] }, backgroundOrbs: [], motion: camera(
      view(0, [8, 206, 8], distance, [0, 0], "linear", [0, centre - 0.05, 0]),
      view(0.45, [6, 194, 4], distance, [0, 0], "ease_out_cubic", [0, centre, 0]),
      view(durationSec, [5, 190, 3], distance, [0, 0], "ease_in_out_sine", [0, centre + 0.002, 0]),
    ),
  };
}

export function bigWord(look: Look, shotId: string, text: string, colorRgb: Rgb, extra: Partial<Overlay> = {}): Overlay {
  return title(look, shotId, text, {
    ...(isTall(look) ? TALL_BIG_WORD : { slot: "center" as const, fontSizePx: 164, maxWidthRatio: 0.92 }), colorRgb: [...colorRgb], accentRgb: [...colorRgb],
    enterAnimation: "scale_pop", enterDurationSec: 0.16, ...extra,
  });
}

export function endcard(look: Look): { shot: Shot; overlays: Overlay[] } {
  const { theme } = look;
  return {
    shot: { id: "endcard", kind: "graphic", durationSec: 3 },
    overlays: [
      title(look, "endcard", "[Tên ứng dụng]", { slot: undefined, anchor: { xRatio: 0.5, yRatio: look.portrait ? 0.42 : 0.38 }, align: "center", ...(isTall(look) ? { fontSizePx: 132, maxWidthRatio: 0.7 } : { fontSizePx: 150 }), enterAnimation: "char_blur_in" }),
      {
        id: "endcard-cta", kind: "cta_pill", shotId: "endcard", text: "[Lời kêu gọi]", anchor: { xRatio: 0.5, yRatio: look.portrait ? 0.62 : 0.7 },
        fontSizePx: 56, fontWeight: 700, buttonShape: "pill", accentRgb: [...theme.ctaFillRgb], colorRgb: [...theme.ctaTextRgb], elevationShadow: true, enterAnimation: "spring_pop", enterDurationSec: 0.6,
      },
    ],
  };
}

function kineticLaunch(look: Look): { shots: Shot[]; overlays: Overlay[] } {
  const { theme } = look;
  const at = (distance: number) => besideTitle(look, distance);
  const short = look.portrait && look.aspect > 0.7;
  const square = !look.portrait && look.aspect < 1.3;
  // A tilted phone needs more width, which a square picture does not have.
  const aside: Vec3 = [square ? 0.024 : 0, 0, 0];
  const [flipBack, flipInk] = [theme.ctaFillRgb, theme.ctaTextRgb];
  const end = endcard(look);
  const side = (id: string, sign: 1 | -1) => ({
    id, zIndex: 0,
    viewport: look.portrait ? { centerX: 0.5 - sign * 0.24, centerY: short ? 0.74 : 0.65, heightRatio: short ? 0.5 : 0.56 } : { centerX: square ? 0.75 - sign * 0.14 : 0.7 - sign * 0.14, centerY: 0.54, heightRatio: square ? 0.48 : 0.72 },
    motion: camera(
      view(0, [4, sign * 40, sign * 16], 0.4, [0, 0], "linear", [-sign * 0.12, -0.05, 0]),
      view(0.6, [3, sign * 20, sign * 8], 0.4, [0, 0], "ease_out_back"),
      view(2.5, [3, sign * 14, sign * 6], 0.4, [0, 0], "ease_in_out_sine"),
    ),
  });
  return {
    shots: [
      wordShot("word-a", 0.5, flipBack), wordShot("word-b", 0.5, flipBack), wordShot("word-c", 0.5, flipBack),
      risingPhoneShot(look, "twist", 1, flipInk),
      {
        id: "reveal", durationSec: 2.5, shadow: NO_SHADOW, motion: camera(
          view(0, [14, 128, 16], 0.19, [0.014, 0.05], "linear"),
          view(0.8, [6, 168, 5], 0.24, [0.004, 0.04], "ease_out_cubic"),
          view(1.6, [3, 344, -3], 0.4, at(0.4), "ease_in_out_cubic"),
          view(2.5, [2, 353, -1], 0.385, at(0.385), "ease_in_out_sine"),
        ),
      },
      {
        id: "detail", durationSec: 2, shadow: NO_SHADOW, motion: camera(
          view(0, [-12, 16, 9], 0.185, [0.008, -0.016], "linear"),
          view(2, [-10, 9, 6], 0.172, [0.008, -0.034], "ease_in_out_sine"),
        ),
      },
      {
        id: "whole", durationSec: 1.5, shadow: NO_SHADOW, motion: camera(
          view(0, [-10, 9, 6], 0.24, [0.006, 0], "linear"),
          view(0.7, [2, -9, 0], 0.39, at(0.39), "ease_out_cubic"),
          view(1.5, [2, 2, 0], 0.382, at(0.382), "ease_in_out_sine"),
        ),
      },
      {
        id: "cards", durationSec: 3, shadow: NO_SHADOW,
        blurKeyframes: [{ timeSec: 0, value: 10 }, { timeSec: 0.3, value: 0 }, { timeSec: 1.15, value: 0 }, { timeSec: 1.5, value: 14 }],
        motion: camera(
          view(0, [-44, 14, 40], 0.36, at(0.36), "linear", [0.05, -0.06, 0]),
          view(0.55, [-38, 12, 30], 0.33, at(0.33), "ease_out_cubic", aside),
          view(1.15, [-34, 10, 25], 0.32, at(0.32), "ease_in_out_sine", aside),
          view(1.7, [0, -6, 0], 0.385, at(0.385), "ease_in_out_cubic"),
          view(3, [0, 4, 0], 0.375, at(0.375), "ease_in_out_sine"),
        ),
      },
      wordShot("flip-a", 1, flipBack), wordShot("flip-b", 1, flipInk),
      {
        id: "trio", durationSec: 2.5, shadow: NO_SHADOW, devices: [side("left", 1), side("right", -1), {
          id: "center", zIndex: 1,
          viewport: look.portrait ? { centerX: 0.5, centerY: short ? 0.73 : 0.64, heightRatio: short ? 0.57 : 0.64 } : { centerX: square ? 0.75 : 0.7, centerY: 0.52, heightRatio: square ? 0.56 : 0.82 },
          motion: camera(
            // No overshoot: it would push the phone into the title for a moment.
            view(0, [14, 0, 0], 0.4, [0, 0], "linear", [0, -0.2, 0]),
            view(0.5, [3, 0, 0], 0.4, [0, 0], "ease_out_cubic"),
            view(2.5, [0, 0, 0], 0.4, [0, 0], "ease_in_out_sine"),
          ),
        }],
      },
      end.shot,
    ],
    overlays: [
      bigWord(look, "word-a", "[Việc một]", flipInk, { enterAnimation: "none" }), // the first frame is the cover picture
      bigWord(look, "word-b", "[Việc hai]", flipInk), bigWord(look, "word-c", "[Việc ba]", flipInk),
      bigWord(look, "twist", "[Nỗi khó chịu]", flipBack, { enterAnimation: "word_stagger", enterDurationSec: 0.45 }),
      title(look, "reveal", "[Lợi ích\n*chính*]", { startSec: 3.9, endSec: 5 }),
      caption(look, "detail", "[Thao tác trong clip]"),
      title(look, "whole", "[Kết quả\n*nhìn thấy*]", { startSec: 7.3, endSec: 8.5 }), // when the phone has left its place
      title(look, "cards", "[Tính năng\n*thứ hai*]", square ? { startSec: 8.5, endSec: 9.9 } : {}),
      {
        id: "card-main", kind: "callout", shotId: "cards", text: "[Thông tin thật]", startSec: 10, endSec: 11.5,
        anchor: look.portrait ? { xRatio: 0.5, yRatio: 0.62 } : { xRatio: square ? 0.5 : 0.7, yRatio: 0.5 }, fontSizePx: 44, ...(look.portrait || square ? {} : { maxWidthRatio: 0.44 }), elevationShadow: true, allowScreenOverlap: true,
        enterAnimation: "none", exitAnimation: "none", keyframes: [
          { timeSec: 0, offsetYPx: 120, scale: 0.55, rotationDeg: -6, opacity: 0 },
          { timeSec: 0.22, opacity: 1 },
          { timeSec: 0.5, offsetYPx: 0, scale: 1, rotationDeg: -2, easing: "ease_out_back" },
        ],
      },
      bigWord(look, "flip-a", "[Điểm mạnh]", flipInk), bigWord(look, "flip-b", "[Điểm khác]", flipBack),
      title(look, "trio", "[Các màn hình\n*chính*]", look.portrait || square ? {} : { startSec: 13.7, endSec: 16 }),
      ...end.overlays,
    ],
  };
}

function foldReveal(format: Look): { shots: Shot[]; overlays: Overlay[] } {
  // The open phone is wide, so a square picture also has the title above it.
  const look = { ...format, portrait: format.aspect < 1.3 };
  const wide = look.portrait ? Math.min(0.62, (look.aspect > 0.9 ? 0.37 : 0.3) / look.aspect) : 0.3;
  const at = (distance: number) => besideTitle(look, distance);
  const middle: [number, number] = look.portrait ? [0, wide * (look.aspect > 0.9 ? 0.1 : 0.05)] : at(0.44);
  const far = look.portrait ? wide : 0.44;
  const end = endcard(format);
  return {
    shots: [
      {
        id: "open", durationSec: 4, shadow: NO_SHADOW,
        devices: [{
          id: "duo", deviceId: FOLDABLE_DEVICE_ID, shadow: NO_SHADOW,
          foldKeyframes: [{ timeSec: 0.75, value: 1 }, { timeSec: 2, value: 0, easing: "ease_in_out_sine" }],
          motion: camera(
            view(0, [16, 38, -10], 0.21, [0.01, 0.012], "linear"),
            view(0.9, [10, 24, -6], 0.27, [0.004, 0.01], "ease_out_cubic"),
            view(2, [6, -10, -2], far * 1.06, middle, "ease_in_out_cubic"),
            view(4, [3, 6, 0], far, middle, "ease_in_out_sine"),
          ),
        }],
      },
      {
        id: "sweep", durationSec: 3, shadow: NO_SHADOW,
        devices: [{
          id: "duo", deviceId: FOLDABLE_DEVICE_ID, shadow: NO_SHADOW,
          motion: camera(
            view(0, [-14, 24, 8], 0.17, [-0.038, 0.012], "linear"),
            view(3, [-10, -12, -3], 0.17, [0.038, 0], "ease_in_out_sine"),
          ),
        }],
      },
      {
        id: "phone", durationSec: 3.5, shadow: NO_SHADOW, devices: [{
          id: "phone", deviceId: look.deviceId, shadow: NO_SHADOW, motion: camera(
            view(0, [8, 150, 8], 0.24, [0, 0.036], "linear"),
            view(1.3, [3, 346, -3], 0.4, at(0.4), "ease_in_out_cubic"),
            view(3.5, [2, 366, 0], 0.38, at(0.38), "ease_in_out_sine"),
          ),
        }],
      },
      wordShot("flip", 1, look.theme.ctaFillRgb),
      end.shot,
    ],
    overlays: [
      title(look, "open", "[Lợi ích chính\n*trên màn rộng*]", { startSec: 2, endSec: 4 }),
      caption(look, "sweep", "[Thao tác trong clip]"),
      title(look, "phone", "[Cùng ứng dụng\n*trên điện thoại*]", { startSec: 8, endSec: 10.5 }),
      bigWord(look, "flip", "[Điểm mạnh]", look.theme.ctaTextRgb),
      ...end.overlays,
    ],
  };
}

function guidedTour(look: Look): { shots: Shot[]; overlays: Overlay[] } {
  const at = (distance: number) => besideTitle(look, distance);
  const end = endcard(look);
  // Each shot starts exactly where the one before it ends, so the cuts between them cannot be seen.
  const stops = {
    arrive: view(0, [4, -14, 0], 0.4, at(0.4), "linear"),
    left: view(0, [6, 26, 5], 0.35, at(0.35), "linear"),
    right: view(0, [6, -26, -5], 0.35, at(0.35), "linear"),
    detail: view(0, [-16, 10, 8], 0.18, [0.006, 0], "linear"),
  };
  const move = (from: keyof typeof stops, to: ReturnType<typeof view>, sec: number, hold: Vec3) => {
    const drift = { ...to, deviceRotationDeg: to.deviceRotationDeg.map((v, i) => v + hold[i]!) as Vec3 };
    return camera(stops[from], { ...drift, timeSec: 1.1, easing: "ease_in_out_cubic" as const }, { ...to, timeSec: sec, easing: "ease_in_out_sine" as const });
  };
  return {
    shots: [
      {
        id: "arrive", durationSec: 3, shadow: NO_SHADOW, blurKeyframes: [{ timeSec: 0, value: 6 }, { timeSec: 0.4, value: 0 }],
        motion: camera(
          view(0, [24, -50, -12], 0.46, at(0.46), "linear", [0, -0.05, 0]),
          view(1.2, [5, -22, -1], 0.41, at(0.41), "ease_out_cubic"),
          { ...stops.arrive, timeSec: 3, easing: "ease_in_out_sine" },
        ),
      },
      { id: "first", durationSec: 3, shadow: NO_SHADOW, motion: move("arrive", stops.left, 3, [0, -6, 0]) },
      { id: "second", durationSec: 3, shadow: NO_SHADOW, motion: move("left", stops.right, 3, [0, 6, 0]) },
      { id: "detail", durationSec: 4, shadow: NO_SHADOW, motion: move("right", stops.detail, 4, [-3, 5, 2]) },
      end.shot,
    ],
    overlays: [
      title(look, "arrive", "[Lợi ích\n*chính*]", { startSec: 0.8, endSec: 3 }),
      title(look, "first", "[Tính năng\n*thứ nhất*]", { startSec: 3.5, endSec: 6 }),
      title(look, "second", "[Tính năng\n*thứ hai*]", { startSec: 6.5, endSec: 9 }),
      { ...caption(look, "detail", "[Thao tác trong clip]"), startSec: 10, endSec: 13 },
      ...end.overlays,
    ],
  };
}

export function buildStoryboard(
  id: StoryboardId,
  options: { theme: ThemePresetDefinition; width: number; height: number; deviceId?: string | undefined },
): { shots: Shot[]; overlays: Overlay[] } {
  const look: Look = {
    theme: options.theme, deviceId: options.deviceId ?? DEFAULT_DEVICE_ID,
    portrait: options.height > options.width * 1.1, aspect: options.width / options.height,
  };
  const build = { kinetic_launch: kineticLaunch, fold_reveal: foldReveal, guided_tour: guidedTour }[id];
  return build(look);
}
