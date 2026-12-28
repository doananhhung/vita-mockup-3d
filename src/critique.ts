import { access } from "node:fs/promises";
import { inspectAudioStream } from "./audio.js";
import { resolveRuntimeConfig, type RuntimeConfig } from "./config.js";
import { inspectMedia, inspectFootageMotion, type MediaInfo } from "./media.js";
import {
  createOverlayMeasurer,
  getSafeZoneRects,
  resolveGlassPillFillRgb,
  resolveVisualDeviceVerticalBounds,
  type MeasuredOverlayPlacement,
  type PixelRect,
  type ShotDeviceBoundsWindow,
} from "./overlay.js";
import { computeReferenceScale, resolveFramingViewport } from "./presets.js";
import { listDevices, projectSceneCheckpoints, type ProjectedCheckpoint } from "./renderer.js";
import {
  buildTimelineSummary,
  normalizeScene,
  type AmbientOrbConfig,
  type AnySceneConfigInput,
  type BackgroundConfigV2,
  type EdgeScrimConfig,
  type NormalizedTimeline,
  type ResolvedOverlay,
  type ResolvedShot,
  type SafeZonePresetId,
  type TimelineSummary,
} from "./schema.js";

export type CritiqueIssueCode =
  | "TEXT_OVERLAPS_SCREEN"
  | "TEXT_OVERLAPS_FOCUS_RECT"
  | "SAFE_ZONE_VIOLATION"
  | "LOW_TEXT_CONTRAST"
  | "DARK_PHONE_ON_DARK_BG"
  | "LOW_DEVICE_SEPARATION"
  | "STEEP_VIEWING_ANGLE"
  | "SMALL_PROJECTED_SCREEN"
  | "HEADLINE_TOO_LONG"
  | "TEXT_READING_SPEED_HIGH"
  | "TIGHT_VIETNAMESE_LINE_HEIGHT"
  | "LOW_BOTTOM_MARGIN"
  | "MACRO_BACKDROP_OVER_SCREEN"
  | "MONOTONOUS_SHOT_LAYOUT"
  | "REPETITIVE_MOTION_PRESET"
  | "MISSING_VISUAL_VARIETY"
  | "TEXT_ON_EVERY_SHOT"
  | "REPETITIVE_OVERLAY_ANIMATION"
  | "OVERLAY_OUTSIDE_SHOT_WINDOW"
  | "FOOTAGE_TEXT_NO_CONTRAST_GUARD"
  | "FOOTAGE_PILLARBOX_OR_BLUR_PAD"
  | "FOOTAGE_LOW_RESOLUTION"
  | "FOOTAGE_SUSPECTED_STATIC_PAN"
  | "AUDIO_EXCEEDS_VIDEO_DURATION"
  | "OPAQUE_LOGO_ON_COLORED_BG"
  | "SEGMENT_SHORTER_THAN_PADDED_SHOT"
  | "EXCESSIVE_TEXT_STACK_GAP"
  | "TEXT_DEVICE_TOO_FAR";

export interface CritiqueIssue {
  code: CritiqueIssueCode;
  severity: "error" | "warning";
  shotId?: string;
  overlayId?: string;
  timeSec?: number;
  measuredValue: string;
  threshold: string;
  message: string;
  suggestedFix: string;
}

export interface CritiqueSceneOptions {
  scene: AnySceneConfigInput;
  safeZone?: SafeZonePresetId;
  runtime?: Partial<RuntimeConfig>;
  strict?: boolean;
}

export interface CritiqueReport {
  ok: boolean;
  schemaVersion: "1.0" | "2.0";
  safeZoneChecked: SafeZonePresetId;
  sampledCheckpoints: number;
  elapsedMs: number;
  errorCount: number;
  warningCount: number;
  issues: CritiqueIssue[];
  timelineSummary: TimelineSummary;
}

function srgbToLinearChannel(channel8: number): number {
  const norm = Math.max(0, Math.min(255, channel8)) / 255;
  return norm <= 0.03928 ? norm / 12.92 : Math.pow((norm + 0.055) / 1.055, 2.4);
}

function relativeLuminance(rgb: [number, number, number]): number {
  return (
    0.2126 * srgbToLinearChannel(rgb[0]) +
    0.7152 * srgbToLinearChannel(rgb[1]) +
    0.0722 * srgbToLinearChannel(rgb[2])
  );
}

export function computeWcagContrastRatio(
  fg: [number, number, number],
  bg: [number, number, number],
): number {
  const lumA = relativeLuminance(fg);
  const lumB = relativeLuminance(bg);
  const lighter = Math.max(lumA, lumB);
  const darker = Math.min(lumA, lumB);
  return (lighter + 0.05) / (darker + 0.05);
}

function lerpRgb(
  a: [number, number, number],
  b: [number, number, number],
  t: number,
): [number, number, number] {
  const u = Math.max(0, Math.min(1, t));
  return [
    Math.round(a[0] + (b[0] - a[0]) * u),
    Math.round(a[1] + (b[1] - a[1]) * u),
    Math.round(a[2] + (b[2] - a[2]) * u),
  ];
}

function blendOrbsAtPoint(
  baseRgb: [number, number, number],
  normX: number,
  normY: number,
  orbs: readonly AmbientOrbConfig[] | undefined,
  aspectRatio = 1,
  timeSec = 0,
): [number, number, number] {
  if (!orbs || orbs.length === 0) return baseRgb;
  const safeAspect = Number.isFinite(aspectRatio) && aspectRatio > 0 ? aspectRatio : 1;
  const safeTime = Number.isFinite(timeSec) ? timeSec : 0;
  const scaleX = safeAspect >= 1 ? 1 : safeAspect;
  const scaleY = safeAspect >= 1 ? 1 / safeAspect : 1;
  let current: [number, number, number] = [...baseRgb];
  for (const orb of orbs) {
    if (orb.opacity <= 0) continue;
    const cx = orb.centerX + (orb.driftX !== 0 ? Math.sin(safeTime * 0.9) * orb.driftX : 0);
    const cy = orb.centerY + (orb.driftY !== 0 ? Math.sin(safeTime * 0.75) * orb.driftY : 0);
    const dx = (normX - cx) * scaleX;
    const dy = (normY - cy) * scaleY;
    const dist = Math.hypot(dx, dy) / Math.max(0.05, orb.radius);
    if (dist >= 1) continue;
    const f = 1 - dist;
    const alpha = orb.opacity * f * f * (3 - 2 * f);
    current = lerpRgb(current, orb.colorRgb, alpha);
  }
  return current;
}

function sampleBaseBackgroundRgb(
  bg: BackgroundConfigV2,
  x: number,
  y: number,
): [number, number, number] | null {
  switch (bg.type) {
    case "solid":
      return [...bg.rgb];
    case "linear_gradient":
      return lerpRgb(bg.topRgb, bg.bottomRgb, y);
    case "radial_gradient": {
      const dist = Math.hypot(x - bg.centerX, y - bg.centerY) / Math.max(0.05, bg.radius);
      return lerpRgb(bg.innerRgb, bg.outerRgb, dist);
    }
    case "mesh_gradient":
      return lerpRgb(lerpRgb(bg.topLeftRgb, bg.topRightRgb, x), lerpRgb(bg.bottomLeftRgb, bg.bottomRightRgb, x), y);
    default:
      return null;
  }
}

export function sampleBackgroundLuminanceAndRgb(
  bg: BackgroundConfigV2,
  normX: number,
  normY: number,
  orbs?: readonly AmbientOrbConfig[],
  aspectRatio = 1,
  timeSec = 0,
): { rgb: [number, number, number]; luminance: number } | null {
  const x = Math.max(0, Math.min(1, normX));
  const y = Math.max(0, Math.min(1, normY));
  const base = sampleBaseBackgroundRgb(bg, x, y);
  if (!base) return null;
  const rgb = blendOrbsAtPoint(base, x, y, orbs, aspectRatio, timeSec);
  return { rgb, luminance: relativeLuminance(rgb) };
}

function rectsIntersect(a: PixelRect, b: PixelRect, padPx = 2): boolean {
  if (a.width <= 0 || a.height <= 0 || b.width <= 0 || b.height <= 0) return false;
  return (
    a.x + padPx < b.x + b.width &&
    a.x + a.width - padPx > b.x &&
    a.y + padPx < b.y + b.height &&
    a.y + a.height - padPx > b.y
  );
}

function findCoveringEdgeScrim(
  scrims: EdgeScrimConfig[],
  normY: number,
): { colorRgb: [number, number, number]; effectiveAlpha: number } | null {
  let strongest: { colorRgb: [number, number, number]; effectiveAlpha: number } | null = null;
  for (const scrim of scrims) {
    let alpha = 0;
    if (scrim.position === "top" && normY <= scrim.heightRatio) {
      alpha = scrim.opacity * (1 - normY / scrim.heightRatio);
    } else if (scrim.position === "bottom" && normY >= 1 - scrim.heightRatio) {
      alpha = scrim.opacity * (1 - (1 - normY) / scrim.heightRatio);
    }
    if (alpha > (strongest?.effectiveAlpha ?? 0)) {
      strongest = { colorRgb: [...scrim.colorRgb], effectiveAlpha: alpha };
    }
  }
  return strongest;
}

function applyEdgeScrimsToBg(
  baseRgb: [number, number, number],
  scrims: EdgeScrimConfig[],
  normY: number,
): [number, number, number] {
  let current: [number, number, number] = [...baseRgb];
  for (const scrim of scrims) {
    if (scrim.position === "top" && normY <= scrim.heightRatio) {
      const alpha = scrim.opacity * (1 - normY / scrim.heightRatio);
      current = lerpRgb(current, scrim.colorRgb, alpha);
    } else if (scrim.position === "bottom" && normY >= 1 - scrim.heightRatio) {
      const alpha = scrim.opacity * (1 - (1 - normY) / scrim.heightRatio);
      current = lerpRgb(current, scrim.colorRgb, alpha);
    }
  }
  return current;
}

function effectiveBackgroundForOverlay(
  overlay: ResolvedOverlay,
  shotBg: BackgroundConfigV2,
  shotOrbs: readonly AmbientOrbConfig[],
  scrims: EdgeScrimConfig[],
  normX: number,
  normY: number,
  aspectRatio: number,
  localTimeSec = 0,
): [number, number, number] | null {
  if (overlay.kind === "cta_pill") return [...overlay.accentRgb];
  if (overlay.kind === "donut_chart" && overlay.donut) return [...overlay.donut.centerFillRgb];
  const isTextCallout = overlay.kind === "callout" && Boolean(overlay.text);
  const isCalloutPointer = overlay.kind === "callout_pointer" && Boolean(overlay.calloutPointer);
  const calloutFill: [number, number, number] = isCalloutPointer
    ? [...overlay.calloutPointer!.cardFillRgb]
    : overlay.callout
      ? [...overlay.callout.cardFillRgb]
      : [255, 255, 255];
  const calloutOp = isCalloutPointer
    ? overlay.calloutPointer!.cardOpacity
    : (overlay.callout?.cardOpacity ?? 0.96);
  const sampled = sampleBackgroundLuminanceAndRgb(shotBg, normX, normY, shotOrbs, aspectRatio, localTimeSec);
  if (!sampled) {
    if ((isTextCallout || isCalloutPointer) && calloutOp >= 0.85) return calloutFill;
    const covering = findCoveringEdgeScrim(scrims, normY);
    if (overlay.kind === "badge" && overlay.badgeStyle === "glass_pill") {
      const fillRgb = resolveGlassPillFillRgb(overlay);
      const fillOp = overlay.backdrop?.opacity ?? 0.62;
      if (covering && covering.effectiveAlpha >= 0.25) {
        return lerpRgb(covering.colorRgb, fillRgb, fillOp);
      }
      return fillOp >= 0.55 ? fillRgb : null;
    }
    if (overlay.backdrop && overlay.backdrop.opacity >= 0.35) return [...overlay.backdrop.colorRgb];
    if (covering && covering.effectiveAlpha >= 0.25) {
      return isTextCallout || isCalloutPointer ? lerpRgb(covering.colorRgb, calloutFill, calloutOp) : covering.colorRgb;
    }
    return null;
  }
  let bgRgb = applyEdgeScrimsToBg(sampled.rgb, scrims, normY);
  if (isTextCallout || isCalloutPointer) return lerpRgb(bgRgb, calloutFill, calloutOp);
  if (overlay.kind === "badge") {
    if (overlay.badgeStyle === "glass_pill") {
      bgRgb = lerpRgb(bgRgb, resolveGlassPillFillRgb(overlay), overlay.backdrop?.opacity ?? 0.62);
    } else if (overlay.backdrop) {
      bgRgb = lerpRgb(bgRgb, overlay.backdrop.colorRgb, overlay.backdrop.opacity);
    } else {
      bgRgb = lerpRgb(bgRgb, overlay.accentRgb, 0.14);
    }
  } else if (overlay.backdrop) {
    bgRgb = lerpRgb(bgRgb, overlay.backdrop.colorRgb, overlay.backdrop.opacity);
  }
  return bgRgb;
}

function pushUniqueIssue(issues: CritiqueIssue[], seen: Set<string>, issue: CritiqueIssue): void {
  const key = `${issue.code}|${issue.shotId ?? ""}|${issue.overlayId ?? ""}`;
  if (seen.has(key)) return;
  seen.add(key);
  issues.push(issue);
}

const VIETNAMESE_DIACRITIC_RE = /[À-ỹĂăĐđĨĩŨũƠơƯưẠ-ỹ]/;
const VIETNAMESE_STACKED_DIACRITIC_RE = /[ẤẦẨẪẬẮẰẲẴẶẾỀỂỄỆỐỒỔỖỘỚỜỞỠỢỨỪỬỮỰấầẩẫậắằẳẵặếềểễệốồổỗộớờởỡợứừửữự]/;

const NON_TEXT_FX_OVERLAY_KINDS: ReadonlySet<ResolvedOverlay["kind"]> = new Set([
  "ui_popout",
  "tap_ripple",
  "shockwave_ring",
  "motion_asset",
  "lens_magnifier",
  "route_trace",
  "pulse_beacon",
]);

function checkStaticOverlayCopy(overlays: ResolvedOverlay[], issues: CritiqueIssue[], seen: Set<string>): void {
  for (const item of overlays) {
    const rawCopy = item.kind === "callout_pointer" ? (item.calloutPointer?.title ?? item.text) : item.text;
    if (
      item.kind === "logo" ||
      item.kind === "counter" ||
      item.kind === "donut_chart" ||
      NON_TEXT_FX_OVERLAY_KINDS.has(item.kind) ||
      !rawCopy
    ) {
      continue;
    }
    const plain = rawCopy.replace(/\*/g, "").trim();
    const words = plain.split(/\s+/).filter(Boolean);
    if (item.kind === "headline" && words.length > 8) {
      pushUniqueIssue(issues, seen, {
        code: "HEADLINE_TOO_LONG", severity: "warning", overlayId: item.id, ...(item.shotId ? { shotId: item.shotId } : {}),
        measuredValue: `${words.length} words`, threshold: "<= 8 words",
        message: `Headline "${item.id}" has ${words.length} words, which hurts ad scannability.`,
        suggestedFix: `Shorten "${item.id}" to 5-8 concise words across at most 2 lines.`,
      });
    }
    const isAllCaps = item.uppercase || (plain.length >= 4 && plain === plain.toUpperCase() && plain !== plain.toLowerCase());
    if (isAllCaps && VIETNAMESE_DIACRITIC_RE.test(plain) && (plain.includes("\n") || words.length >= 3)) {
      const hasStacked = VIETNAMESE_STACKED_DIACRITIC_RE.test(plain);
      const minLh = hasStacked ? 1.24 : 1.20;
      if (item.lineHeight < minLh) {
        pushUniqueIssue(issues, seen, {
          code: "TIGHT_VIETNAMESE_LINE_HEIGHT", severity: "warning", overlayId: item.id, ...(item.shotId ? { shotId: item.shotId } : {}),
          measuredValue: `lineHeight=${item.lineHeight.toFixed(2)}`, threshold: `>= ${minLh.toFixed(2)} for uppercase Vietnamese`,
          message: `Uppercase Vietnamese text in "${item.id}" with lineHeight ${item.lineHeight.toFixed(2)} risks vertical diacritic collisions across lines.`,
          suggestedFix: `Raise lineHeight on "${item.id}" to 1.26-1.30.`,
        });
      }
    }
    const spanSec = Math.max(0.1, item.endSec - item.startSec);
    const wps = words.length / spanSec;
    if (words.length >= 4 && wps > 4.0) {
      pushUniqueIssue(issues, seen, {
        code: "TEXT_READING_SPEED_HIGH", severity: "warning", overlayId: item.id, ...(item.shotId ? { shotId: item.shotId } : {}),
        measuredValue: `${wps.toFixed(1)} words/s (${words.length}w in ${spanSec.toFixed(2)}s)`, threshold: "<= 4.0 words/s",
        message: `Overlay "${item.id}" displays too briefly for its word count.`,
        suggestedFix: `Trim text in "${item.id}" or extend its duration to at least ${(words.length / 3.5).toFixed(1)}s.`,
      });
    }
  }
}

function checkDeviceBackgroundSeparation(
  shot: ResolvedShot,
  aspectRatio: number,
  bodyLumByDeviceId: Map<string, number>,
  issues: CritiqueIssue[],
  seen: Set<string>,
): void {
  if (shot.kind === "graphic" || shot.kind === "footage" || shot.devices.length === 0) return;
  for (const dev of shot.devices) {
    const bodyLum = bodyLumByDeviceId.get(dev.deviceId) ?? 0.03;
    const phoneNormY = dev.viewport
      ? dev.viewport.centerY
      : dev.framing === "bottom_peek"
        ? 0.60
        : dev.framing === "hero_large"
          ? 0.615
          : dev.framing === "bottom_bleed_hero"
            ? 0.72
            : dev.framing === "top_bleed_macro"
              ? 0.20
              : dev.framing === "top_heavy"
                ? 0.34
                : 0.5;
    const phoneNormX = dev.viewport ? dev.viewport.centerX : 0.5;
    const centerSample = sampleBackgroundLuminanceAndRgb(shot.background, phoneNormX, phoneNormY, shot.backgroundOrbs, aspectRatio);
    if (!centerSample) continue;
    if (bodyLum <= 0.15) {
      if (centerSample.luminance >= 0.08) continue;
      const rimTotal = (dev.lighting.lights ?? []).filter((l) => l.role === "rim").reduce((acc, l) => acc + l.intensity, 0);
      const effectiveRim = dev.lighting.lights ? rimTotal : dev.lighting.envPreset === "studio" ? 0.07 : 0.25;
      if (centerSample.luminance >= 0.03 && effectiveRim >= 0.3) continue;
      pushUniqueIssue(issues, seen, {
        code: "DARK_PHONE_ON_DARK_BG", severity: "warning", shotId: shot.id,
        measuredValue: `bodyLum=${bodyLum.toFixed(2)}, bgLum=${centerSample.luminance.toFixed(3)}, rim=${effectiveRim.toFixed(2)}`,
        threshold: "bgLum >= 0.08, or bgLum >= 0.03 with rim >= 0.30",
        message: `Dark device "${dev.id}" (${dev.deviceId}) on shot "${shot.id}" lacks silhouette separation against the dark backdrop.`,
        suggestedFix: `Use a lighter backdrop or place a radial_gradient spotlight halo behind the device (innerRgb luminance >= 0.04) paired with dramatic_rim.`,
      });
    } else if (bodyLum >= 0.7 && centerSample.luminance >= 0.85 && dev.shadow.mode === "none") {
      pushUniqueIssue(issues, seen, {
        code: "LOW_DEVICE_SEPARATION", severity: "warning", shotId: shot.id,
        measuredValue: `bodyLum=${bodyLum.toFixed(2)}, bgLum=${centerSample.luminance.toFixed(3)}, shadow=none`,
        threshold: "bgLum < 0.85 or floating/contact shadow enabled",
        message: `Light-chassis device "${dev.id}" (${dev.deviceId}) on shot "${shot.id}" blends into bright background without shadow.`,
        suggestedFix: `Enable floating/contact shadow or add a subtle darker gradient/orb behind "${dev.id}".`,
      });
    }
  }
}

function checkShotProjectionRules(
  shot: ResolvedShot,
  checkpoint: ProjectedCheckpoint,
  minScreenPx: number,
  frameWidth: number,
  frameHeight: number,
  issues: CritiqueIssue[],
  seen: Set<string>,
): void {
  const device = shot.devices.find((d) => d.id === checkpoint.deviceLayerId) ?? shot.devices[0];
  if (!device) return;
  if (device.screenSegment && device.motionPreset !== "turntable_360" && checkpoint.screenVisible && Math.abs(checkpoint.yawDeg) > 35) {
    pushUniqueIssue(issues, seen, {
      code: "STEEP_VIEWING_ANGLE", severity: "warning", shotId: shot.id, timeSec: Number(checkpoint.timeSec.toFixed(2)),
      measuredValue: `${Math.abs(checkpoint.yawDeg).toFixed(1)} deg`, threshold: "<= 35 deg",
      message: `Device "${device.id}" on shot "${shot.id}" tilts screen past 35 deg, reducing UI text legibility.`,
      suggestedFix: `Keep yawStartDeg/yawEndDeg within [-35, 35] degrees on shot "${shot.id}" during UI reading beats.`,
    });
  }
  if (checkpoint.screenVisible && checkpoint.projectedScreenWidthPx > 0 && checkpoint.projectedScreenWidthPx < minScreenPx) {
    pushUniqueIssue(issues, seen, {
      code: "SMALL_PROJECTED_SCREEN", severity: "warning", shotId: shot.id, timeSec: Number(checkpoint.timeSec.toFixed(2)),
      measuredValue: `${Math.round(checkpoint.projectedScreenWidthPx)} px`, threshold: `>= ${minScreenPx} px`,
      message: `Projected screen width on shot "${shot.id}" (${device.id}) is below minScreenPx (${minScreenPx}px).`,
      suggestedFix: `Reduce cameraDistance (e.g. 0.34-0.40) or increase viewport.heightRatio on shot "${shot.id}".`,
    });
  }
  const isVertical = frameHeight > frameWidth * 1.2;
  const isMacroPreset =
    device.motionPreset === "low_angle_pitch_reveal" ||
    device.motionPreset === "diagonal_macro_glide" ||
    device.motionPreset === "focus_zoom" ||
    device.motionPreset === "dolly_hotspot_zoom" ||
    device.motionPreset === "flat_lay_glide" ||
    device.motionPreset === "keyframes";
  const isBoldOrBleedFraming =
    device.framing === "hero_large" ||
    device.framing === "top_bleed_macro" ||
    device.framing === "bottom_bleed_hero";
  const bottomRatio = (checkpoint.screenBbox.y + checkpoint.screenBbox.height) / Math.max(1, frameHeight);
  const topRatio = checkpoint.screenBbox.y / Math.max(1, frameHeight);
  const widthRatio = checkpoint.screenBbox.width / Math.max(1, frameWidth);
  const isIntentionalBleed = topRatio < 0.02 || bottomRatio > 1.015;
  if (
    isVertical &&
    !isMacroPreset &&
    !isBoldOrBleedFraming &&
    !isIntentionalBleed &&
    checkpoint.screenVisible &&
    topRatio >= 0.34 &&
    widthRatio < 0.85 &&
    bottomRatio > 0.955 &&
    bottomRatio <= 1.015
  ) {
    pushUniqueIssue(issues, seen, {
      code: "LOW_BOTTOM_MARGIN", severity: "warning", shotId: shot.id, timeSec: Number(checkpoint.timeSec.toFixed(2)),
      measuredValue: `screenTop=${(topRatio * 100).toFixed(1)}%, screenBottom=${(bottomRatio * 100).toFixed(1)}%`,
      threshold: "hero heightRatio 0.72-0.78 (or intentional bleed framing)",
      message: `Device "${device.id}" on shot "${shot.id}" is small and sunk near the bottom edge, leaving excess empty space at top.`,
      suggestedFix: `Enlarge viewport.heightRatio to 0.72-0.78, pick a bold framing preset (hero_large, bottom_bleed_hero, top_bleed_macro) or angled 3D macro/multi-device layout, or raise centerY.`,
    });
  }
}

function checkFocusRectOverlap(
  overlay: ResolvedOverlay,
  rect: PixelRect,
  shot: ResolvedShot,
  checkpoint: ProjectedCheckpoint,
  issues: CritiqueIssue[],
  seen: Set<string>,
): void {
  const device = shot.devices.find((d) => d.id === checkpoint.deviceLayerId) ?? shot.devices[0];
  if (!checkpoint.screenVisible || !device?.focusRect) return;
  const [fx, fy, fw, fh] = device.focusRect;
  const focusPx: PixelRect = {
    x: Math.round(checkpoint.screenBbox.x + fx * checkpoint.screenBbox.width),
    y: Math.round(checkpoint.screenBbox.y + fy * checkpoint.screenBbox.height),
    width: Math.round(fw * checkpoint.screenBbox.width),
    height: Math.round(fh * checkpoint.screenBbox.height),
  };
  if (!rectsIntersect(rect, focusPx, 1)) return;
  pushUniqueIssue(issues, seen, {
    code: "TEXT_OVERLAPS_FOCUS_RECT", severity: "error", shotId: shot.id, overlayId: overlay.id, timeSec: Number(checkpoint.timeSec.toFixed(2)),
    measuredValue: `overlay intersects focusRect [${device.focusRect.join(",")}] on device "${device.id}"`, threshold: "0 px overlap",
    message: `Overlay "${overlay.id}" covers the declared focusRect on shot "${shot.id}" (${device.id}).`,
    suggestedFix: `Move overlay "${overlay.id}" to a non-overlapping slot or shift framing/viewport away from the focus area.`,
  });
}

function isIntentionalMacroCaption(
  overlay: ResolvedOverlay,
  rect: PixelRect,
  shot: ResolvedShot,
  checkpoint: ProjectedCheckpoint,
  timeline: NormalizedTimeline,
): boolean {
  if (
    overlay.allowScreenOverlap ||
    overlay.kind === "callout" ||
    overlay.kind === "callout_pointer" ||
    overlay.kind === "donut_chart" ||
    NON_TEXT_FX_OVERLAY_KINDS.has(overlay.kind)
  ) {
    return true;
  }
  const minBlurPx = 4 * computeReferenceScale(timeline.resolution.width, timeline.resolution.height);
  if (checkpoint.effectiveBlurPx >= minBlurPx) return true;
  if (checkpoint.projectedScreenWidthPx < timeline.resolution.width * 0.85) return false;
  if (overlay.backdrop && overlay.backdrop.opacity >= 0.35) return true;
  const normY = (rect.y + rect.height * 0.5) / Math.max(1, timeline.resolution.height);
  const covering = findCoveringEdgeScrim(shot.edgeScrims, normY);
  return Boolean(covering && covering.effectiveAlpha >= 0.25);
}

function checkPlacementOverlapAndSafeZone(
  placement: MeasuredOverlayPlacement,
  shot: ResolvedShot,
  checkpoint: ProjectedCheckpoint,
  timeline: NormalizedTimeline,
  obstructedZones: PixelRect[],
  safeZone: SafeZonePresetId,
  issues: CritiqueIssue[],
  seen: Set<string>,
): void {
  const { overlay, rect } = placement;
  if (NON_TEXT_FX_OVERLAY_KINDS.has(overlay.kind)) return;
  if (checkpoint.screenVisible && rectsIntersect(rect, checkpoint.screenBbox, 2)) {
    const isTextOverlay = overlay.kind === "headline" || overlay.kind === "subheadline" || overlay.kind === "eyebrow";
    const minBlurPx = 4 * computeReferenceScale(timeline.resolution.width, timeline.resolution.height);
    if (isTextOverlay && overlay.backdrop && overlay.backdrop.opacity >= 0.20 && checkpoint.effectiveBlurPx < minBlurPx) {
      const device = shot.devices.find((d) => d.id === checkpoint.deviceLayerId) ?? shot.devices[0];
      const isCinemaMacro =
        device?.motionPreset === "diagonal_macro_glide" ||
        device?.motionPreset === "low_angle_pitch_reveal" ||
        device?.motionPreset === "dolly_hotspot_zoom" ||
        device?.motionPreset === "flat_lay_glide";
      pushUniqueIssue(issues, seen, {
        code: "MACRO_BACKDROP_OVER_SCREEN",
        severity: isCinemaMacro ? "error" : "warning",
        shotId: shot.id,
        overlayId: overlay.id,
        timeSec: Number(checkpoint.timeSec.toFixed(2)),
        measuredValue: `backdropOpacity=${overlay.backdrop.opacity.toFixed(2)}, blurPx=${checkpoint.effectiveBlurPx.toFixed(1)}`,
        threshold: "no opaque backdrop over sharp cinema macro screen",
        message: `Overlay "${overlay.id}" places a backdrop box over the sharp phone display on shot "${shot.id}", obscuring UI details.`,
        suggestedFix: `Remove the backdrop box on cinema macro shots (keep the screen clean, place text in a clear edgeScrim/opposite shot, or add DOF blurKeyframes >= 6px).`,
      });
    }
    if (!isIntentionalMacroCaption(overlay, rect, shot, checkpoint, timeline)) {
      pushUniqueIssue(issues, seen, {
        code: "TEXT_OVERLAPS_SCREEN", severity: "error", shotId: shot.id, overlayId: overlay.id, timeSec: Number(checkpoint.timeSec.toFixed(2)),
        measuredValue: `overlay(${rect.x},${rect.y},${rect.width}x${rect.height}) vs screen(${checkpoint.screenBbox.x},${checkpoint.screenBbox.y},${checkpoint.screenBbox.width}x${checkpoint.screenBbox.height})`,
        threshold: "0 px overlap",
        message: `Overlay "${overlay.id}" overlaps the phone display on shot "${shot.id}".`,
        suggestedFix: `Pair shot "${shot.id}" framing with a contrasting clear text slot (top_safe, bottom_safe, left_col/right_col), add DOF blurKeyframes, or adjust viewport/offsetYPx.`,
      });
    }
  }
  checkFocusRectOverlap(overlay, rect, shot, checkpoint, issues, seen);
  const hitZone = obstructedZones.find((zone) => rectsIntersect(rect, zone, 2));
  if (hitZone) {
    pushUniqueIssue(issues, seen, {
      code: "SAFE_ZONE_VIOLATION", severity: "error", shotId: shot.id, overlayId: overlay.id, timeSec: Number(checkpoint.timeSec.toFixed(2)),
      measuredValue: `intersects ${hitZone.label ?? safeZone} zone`, threshold: `inside ${safeZone} safeRect`,
      message: `Overlay "${overlay.id}" falls into ${safeZone} obstructed UI zone (${hitZone.label ?? "chrome"}).`,
      suggestedFix: `Keep "${overlay.id}" inside top_safe/bottom_safe margins and avoid large offsetXPx/offsetYPx pushing into ${safeZone} chrome.`,
    });
  }
}

function checkPlacementContrast(
  placement: MeasuredOverlayPlacement,
  shot: ResolvedShot,
  timeline: NormalizedTimeline,
  timeSec: number,
  issues: CritiqueIssue[],
  seen: Set<string>,
): void {
  const { overlay, rect } = placement;
  if (
    overlay.kind === "logo" ||
    NON_TEXT_FX_OVERLAY_KINDS.has(overlay.kind) ||
    (overlay.kind === "callout" && !overlay.text)
  ) {
    return;
  }
  if (overlay.kind === "donut_chart" && !overlay.donut?.centerCounter) return;
  const normX = (rect.x + rect.width * 0.5) / Math.max(1, timeline.resolution.width);
  const normY = (rect.y + rect.height * 0.5) / Math.max(1, timeline.resolution.height);
  const aspectRatio = timeline.resolution.width / Math.max(1, timeline.resolution.height);
  const localTimeSec = Math.max(0, timeSec - shot.outputStartFrame / Math.max(1, timeline.fps));
  let bgRgb: [number, number, number] | null;
  if (shot.kind === "footage") {
    const isTextKind = overlay.kind === "eyebrow" || overlay.kind === "headline" || overlay.kind === "subheadline";
    const hasBackdropGuard = Boolean(overlay.backdrop && overlay.backdrop.opacity >= 0.35);
    const covering = findCoveringEdgeScrim(shot.edgeScrims, normY);
    const hasScrimGuard = Boolean(covering && covering.effectiveAlpha >= 0.25);
    if (isTextKind && !hasScrimGuard && !hasBackdropGuard && overlay.textShadow !== true) {
      pushUniqueIssue(issues, seen, {
        code: "FOOTAGE_TEXT_NO_CONTRAST_GUARD",
        severity: "warning",
        shotId: shot.id,
        overlayId: overlay.id,
        timeSec: Number(timeSec.toFixed(2)),
        measuredValue: `scrimAlpha=${(covering?.effectiveAlpha ?? 0).toFixed(2)}, backdropOpacity=${(overlay.backdrop?.opacity ?? 0).toFixed(2)}, textShadow=${String(overlay.textShadow)}`,
        threshold: "covering edgeScrim (alpha >= 0.25), backdrop (opacity >= 0.35), or textShadow: true",
        message: `Text overlay "${overlay.id}" sits on footage shot "${shot.id}" with no contrast guard.`,
        suggestedFix: `Add a covering edgeScrim (opacity >= 0.55) on shot "${shot.id}", add backdrop (opacity >= 0.35), or enable textShadow: true on "${overlay.id}".`,
      });
    }
    if (overlay.kind === "cta_pill") {
      bgRgb = [...overlay.accentRgb];
    } else if (overlay.kind === "donut_chart" && overlay.donut) {
      bgRgb = [...overlay.donut.centerFillRgb];
    } else if (overlay.kind === "callout" && overlay.text) {
      bgRgb = overlay.callout ? [...overlay.callout.cardFillRgb] : [255, 255, 255];
    } else if (overlay.kind === "callout_pointer" && overlay.calloutPointer) {
      bgRgb = [...overlay.calloutPointer.cardFillRgb];
    } else if (overlay.kind === "badge" && overlay.badgeStyle === "glass_pill") {
      const fillRgb = resolveGlassPillFillRgb(overlay);
      const fillOp = overlay.backdrop?.opacity ?? 0.62;
      if (hasScrimGuard && covering) {
        bgRgb = lerpRgb(covering.colorRgb, fillRgb, fillOp);
      } else {
        bgRgb = fillOp >= 0.55 ? fillRgb : null;
      }
    } else if (hasBackdropGuard && overlay.backdrop) {
      bgRgb = [...overlay.backdrop.colorRgb];
    } else {
      bgRgb = hasScrimGuard && covering ? covering.colorRgb : null;
    }
  } else {
    bgRgb = effectiveBackgroundForOverlay(overlay, shot.background, shot.backgroundOrbs, shot.edgeScrims, normX, normY, aspectRatio, localTimeSec);
  }
  if (!bgRgb) {
    if (shot.kind !== "footage" && shot.background.type === "image") {
      const recPos = overlay.slot === "bottom_safe" ? "bottom" : "top";
      pushUniqueIssue(issues, seen, {
        code: "LOW_TEXT_CONTRAST", severity: "warning", shotId: shot.id, overlayId: overlay.id, timeSec: Number(timeSec.toFixed(2)),
        measuredValue: "unverified image background (no covering scrim/backdrop)", threshold: "covering edgeScrim (alpha >= 0.25) or backdrop (opacity >= 0.35)",
        message: `Overlay "${overlay.id}" sits over an image background without a covering edgeScrim or backdrop at its vertical position.`,
        suggestedFix: `Add edgeScrims: [{ position: "${recPos}", opacity: 0.60, heightRatio: 0.50 }] or backdrop (opacity >= 0.35) covering "${overlay.slot}".`,
      });
    }
    return;
  }
  const rawFgRgb: [number, number, number] =
    overlay.kind === "callout_pointer" && overlay.calloutPointer?.titleColorRgb
      ? [...overlay.calloutPointer.titleColorRgb]
      : overlay.colorRgb;
  const effectiveOpacity =
    overlay.kind === "callout_pointer" && overlay.calloutPointer?.opacity !== undefined
      ? overlay.opacity * overlay.calloutPointer.opacity
      : overlay.opacity;
  const effectiveFg: [number, number, number] =
    effectiveOpacity < 1 ? lerpRgb(bgRgb, rawFgRgb, effectiveOpacity) : rawFgRgb;
  const ratio = computeWcagContrastRatio(effectiveFg, bgRgb);
  const minRatio = (overlay.kind === "headline" || overlay.kind === "counter") && overlay.fontSizePx >= 48 ? 3.0 : 4.5;
  if (ratio < minRatio) {
    pushUniqueIssue(issues, seen, {
      code: "LOW_TEXT_CONTRAST", severity: "error", shotId: shot.id, overlayId: overlay.id, timeSec: Number(timeSec.toFixed(2)),
      measuredValue: `${ratio.toFixed(2)}:1`, threshold: `>= ${minRatio.toFixed(1)}:1 (WCAG AA)`,
      message: `Overlay "${overlay.id}" has insufficient text contrast (${ratio.toFixed(2)}:1) against background.`,
      suggestedFix: `Increase luminance contrast or opacity on "${overlay.id}" (adjust colorRgb/opacity, darken background, or add covering edgeScrims).`,
    });
  }
  if (
    overlay.enterAnimation === "highlight_sweep" &&
    overlay.highlightSweep?.highlightRgb &&
    overlay.highlightSweep?.highlightTextRgb
  ) {
    const hiRatio = computeWcagContrastRatio(
      overlay.highlightSweep.highlightTextRgb,
      overlay.highlightSweep.highlightRgb,
    );
    if (hiRatio < minRatio) {
      pushUniqueIssue(issues, seen, {
        code: "LOW_TEXT_CONTRAST", severity: "error", shotId: shot.id, overlayId: overlay.id, timeSec: Number(timeSec.toFixed(2)),
        measuredValue: `highlightSweep ${hiRatio.toFixed(2)}:1`, threshold: `>= ${minRatio.toFixed(1)}:1 (WCAG AA)`,
        message: `Overlay "${overlay.id}" highlightSweep text/ribbon contrast (${hiRatio.toFixed(2)}:1) is below WCAG AA.`,
        suggestedFix: `Adjust highlightSweep.highlightTextRgb or omit it to auto-pick WCAG AA contrasting ink.`,
      });
    }
  }
}

const CINEMA_CLOSEUP_PRESETS: ReadonlySet<string> = new Set([
  "low_angle_pitch_reveal",
  "diagonal_macro_glide",
  "focus_zoom",
  "whip_orbit_reveal",
  "dolly_hotspot_zoom",
  "flat_lay_glide",
  "parallax_duo_stack",
  "keyframes",
]);

function getActiveShotTextOverlays(shot: ResolvedShot, overlays: ResolvedOverlay[], fps: number): ResolvedOverlay[] {
  const safeFps = Math.max(1, fps);
  const startSec = shot.outputStartFrame / safeFps;
  const endSec = (shot.outputStartFrame + shot.frameCount) / safeFps;
  const midSec = (startSec + endSec) * 0.5;
  return overlays.filter((ov) => {
    if (ov.kind !== "headline" && ov.kind !== "subheadline" && ov.kind !== "eyebrow") return false;
    if (ov.shotId) return ov.shotId === shot.id;
    return ov.startSec <= midSec && ov.endSec >= midSec;
  });
}

function checkSceneChoreographyAndPacing(
  timeline: NormalizedTimeline,
  issues: CritiqueIssue[],
  seen: Set<string>,
): void {
  const aspectRatio = timeline.resolution.width / Math.max(1, timeline.resolution.height);
  const deviceShots = timeline.shots.filter((s) => s.kind === "device" && s.devices.length > 0);
  const hasFootageShot = timeline.shots.some((s) => s.kind === "footage");

  // 1. MONOTONOUS_SHOT_LAYOUT: >= 3 consecutive standard single-device shots with nearly identical framing & same text slot
  let monoStreak: Array<{ id: string; slot: string }> = [];
  let prevCenterY = Number.NaN;
  let prevHeightRatio = Number.NaN;
  let prevSlot = "";
  const flushMono = (): void => {
    if (monoStreak.length >= 3) {
      pushUniqueIssue(issues, seen, {
        code: "MONOTONOUS_SHOT_LAYOUT",
        severity: "warning",
        shotId: monoStreak[0]!.id,
        measuredValue: `${monoStreak.length} consecutive shots (${monoStreak.map((m) => m.id).join(" -> ")}) in slot "${monoStreak[0]!.slot}"`,
        threshold: "< 3 consecutive identical upright layouts",
        message: `${monoStreak.length} consecutive device shots reuse the same single-device viewport and "${monoStreak[0]!.slot}" text layout, creating a slide-deck feel.`,
        suggestedFix: `Vary visual scale and composition across shots: mix full-body framing, edge-bleed macros, angled 3D sweeps (diagonal_macro_glide / flat_lay_glide / low_angle_pitch_reveal), DOF blurKeyframes + data/callout overlays, multi-device fan-outs, and opposing text slots.`,
      });
    }
    monoStreak = [];
    prevCenterY = Number.NaN;
    prevHeightRatio = Number.NaN;
    prevSlot = "";
  };
  for (const shot of timeline.shots) {
    if (shot.kind !== "device" || shot.devices.length !== 1) {
      flushMono();
      continue;
    }
    const dev = shot.devices[0]!;
    if (CINEMA_CLOSEUP_PRESETS.has(dev.motionPreset)) {
      flushMono();
      continue;
    }
    const vp = dev.viewport ?? resolveFramingViewport(dev.framing, aspectRatio);
    const texts = getActiveShotTextOverlays(shot, timeline.overlays, timeline.fps);
    const primarySlot = texts[0]?.slot ?? "";
    if (!primarySlot) {
      flushMono();
      continue;
    }
    if (
      monoStreak.length > 0 &&
      Math.abs(vp.centerY - prevCenterY) <= 0.05 &&
      Math.abs(vp.heightRatio - prevHeightRatio) <= 0.06 &&
      primarySlot === prevSlot
    ) {
      monoStreak.push({ id: shot.id, slot: primarySlot });
    } else {
      flushMono();
      monoStreak = [{ id: shot.id, slot: primarySlot }];
    }
    prevCenterY = vp.centerY;
    prevHeightRatio = vp.heightRatio;
    prevSlot = primarySlot;
  }
  flushMono();

  // 2. REPETITIVE_MOTION_PRESET: adjacent same non-keyframes preset OR > 60% of >= 4 device shots
  for (let i = 1; i < deviceShots.length; i++) {
    const prevPreset = deviceShots[i - 1]!.devices[0]!.motionPreset;
    const curPreset = deviceShots[i]!.devices[0]!.motionPreset;
    if (prevPreset !== "keyframes" && prevPreset === curPreset) {
      pushUniqueIssue(issues, seen, {
        code: "REPETITIVE_MOTION_PRESET",
        severity: "warning",
        shotId: deviceShots[i]!.id,
        measuredValue: `"${curPreset}" repeated on "${deviceShots[i - 1]!.id}" -> "${deviceShots[i]!.id}"`,
        threshold: "distinct motion.preset on adjacent device shots",
        message: `Adjacent device shots "${deviceShots[i - 1]!.id}" and "${deviceShots[i]!.id}" both use motion preset "${curPreset}".`,
        suggestedFix: `Change "${deviceShots[i]!.id}" to a contrasting preset (e.g. low_angle_pitch_reveal, diagonal_macro_glide, hero_three_quarter, or tilt_settle).`,
      });
    }
  }
  if (deviceShots.length >= 4) {
    const counts = new Map<string, number>();
    for (const s of deviceShots) {
      const p = s.devices[0]!.motionPreset;
      if (p === "keyframes") continue;
      counts.set(p, (counts.get(p) ?? 0) + 1);
    }
    for (const [preset, count] of counts.entries()) {
      if (count / deviceShots.length > 0.6) {
        pushUniqueIssue(issues, seen, {
          code: "REPETITIVE_MOTION_PRESET",
          severity: "warning",
          measuredValue: `"${preset}" used in ${count}/${deviceShots.length} device shots (${Math.round((count / deviceShots.length) * 100)}%)`,
          threshold: "<= 60% of device shots sharing one preset",
          message: `Motion preset "${preset}" dominates ${count} of ${deviceShots.length} device shots.`,
          suggestedFix: `Replace 1-2 shots with contrasting 3D camera angles (low_angle_pitch_reveal, diagonal_macro_glide, hero_three_quarter) or DOF blur shots.`,
        });
      }
    }
  }

  // 3. MISSING_VISUAL_VARIETY: >= 4 device shots & >= 10s with no footage, cinema close-up, DOF blur, or multi-device shot
  if (deviceShots.length >= 4 && timeline.outputDurationSec >= 10) {
    const hasVariety = hasFootageShot || deviceShots.some((shot) => {
      if (shot.devices.length >= 2) return true;
      return shot.devices.some((d) => {
        if (CINEMA_CLOSEUP_PRESETS.has(d.motionPreset)) return true;
        return d.blurKeyframes.some((kf) => kf.value > 4);
      });
    });
    if (!hasVariety) {
      pushUniqueIssue(issues, seen, {
        code: "MISSING_VISUAL_VARIETY",
        severity: "warning",
        measuredValue: `${deviceShots.length} device shots (${timeline.outputDurationSec.toFixed(1)}s), 0 cinema/DOF/multi-device shots`,
        threshold: ">= 1 close-up (low_angle_pitch_reveal/diagonal_macro_glide/focus_zoom), DOF blur (>4px), or multi-device shot",
        message: `Commercial has ${deviceShots.length} device shots across ${timeline.outputDurationSec.toFixed(1)}s without any scale/depth contrast or multi-device choreography.`,
        suggestedFix: `Turn the highest-activity UI moment into diagonal_macro_glide or low_angle_pitch_reveal, add a blurKeyframes DOF callout/donut_chart shot, or add a 2-3 phone fan-out.`,
      });
    }
  }

  // 4. TEXT_ON_EVERY_SHOT: >= 5 total shots & >= 4 device shots where 100% of device shots carry text overlays
  if (timeline.shots.length >= 5 && deviceShots.length >= 4) {
    const deviceShotsWithText = deviceShots.filter((s) => getActiveShotTextOverlays(s, timeline.overlays, timeline.fps).length > 0).length;
    if (deviceShotsWithText === deviceShots.length) {
      pushUniqueIssue(issues, seen, {
        code: "TEXT_ON_EVERY_SHOT",
        severity: "warning",
        measuredValue: `${deviceShotsWithText}/${deviceShots.length} device shots have text overlays`,
        threshold: ">= 1 clean text-free device shot in ads with >= 5 shots",
        message: `Every device shot carries text overlays, leaving no visual breathing room for the product UI or 3D craft.`,
        suggestedFix: `Remove headline/subheadline overlays from at least 1 cinema 3D or macro close-up shot so the UI motion speaks on its own.`,
      });
    }
  }

  // 5. REPETITIVE_OVERLAY_ANIMATION: >= 4 headlines all sharing the exact same non-none enterAnimation
  const headlines = timeline.overlays.filter(
    (ov) => ov.kind === "headline" && ov.enterAnimation !== "none" && (ov.keyframes?.length ?? 0) < 2,
  );
  if (headlines.length >= 4) {
    const animSet = new Set(headlines.map((h) => h.enterAnimation));
    if (animSet.size === 1) {
      const onlyAnim = [...animSet][0]!;
      pushUniqueIssue(issues, seen, {
        code: "REPETITIVE_OVERLAY_ANIMATION",
        severity: "warning",
        measuredValue: `All ${headlines.length} headlines use "${onlyAnim}"`,
        threshold: ">= 2 distinct enterAnimation styles across >= 4 headlines",
        message: `Every headline uses the exact same "${onlyAnim}" enter animation, flattening typographic rhythm.`,
        suggestedFix: `Vary headline entrances by role (e.g. highlight_sweep or word_stagger for hooks, split_curtain or blur_in for hero reveals, fade_up for calm benefits, char_blur_in for brand endcards).`,
      });
    }
  }
}

/**
 * Runs fast 3D projection + exact Step 3 layout measurement to flag composition, safe-zone,
 * contrast, lighting separation, viewing-angle, copy-length, and choreography issues before full MP4 render.
 */
async function isFileReadable(filePath: string): Promise<boolean> {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

function checkOverlayShotWindows(
  timeline: NormalizedTimeline,
  issues: CritiqueIssue[],
  seen: Set<string>,
): void {
  const safeFps = Math.max(1, timeline.fps);
  const shotsById = new Map(timeline.shots.map((s) => [s.id, s]));
  for (const overlay of timeline.overlays) {
    if (overlay.shotId === undefined || !overlay.hasExplicitAbsoluteWindow) continue;
    const shot = shotsById.get(overlay.shotId);
    if (!shot) continue;
    const shotStartSec = shot.outputStartFrame / safeFps;
    const shotEndSec = (shot.outputStartFrame + shot.frameCount) / safeFps;
    if (
      overlay.endSec <= shotStartSec + 0.05 ||
      overlay.startSec >= shotEndSec - 0.05 ||
      overlay.startSec < shotStartSec - 0.05 ||
      overlay.endSec > shotEndSec + 0.05
    ) {
      pushUniqueIssue(issues, seen, {
        code: "OVERLAY_OUTSIDE_SHOT_WINDOW",
        severity: "error",
        shotId: shot.id,
        overlayId: overlay.id,
        timeSec: Number(overlay.startSec.toFixed(2)),
        measuredValue: `overlay=[${overlay.startSec.toFixed(2)}, ${overlay.endSec.toFixed(2)}]s vs shot=[${shotStartSec.toFixed(2)}, ${shotEndSec.toFixed(2)}]s`,
        threshold: "overlay within shot window (+/- 0.05s)",
        message: `Overlay "${overlay.id}" has explicit absolute timestamps outside anchored shot "${shot.id}".`,
        suggestedFix: `Use localStartSec/localEndSec relative to "${shot.id}" or adjust startSec/endSec to fit inside [${shotStartSec.toFixed(2)}, ${shotEndSec.toFixed(2)}]s.`,
      });
    }
  }
}

async function checkAudioDuration(
  timeline: NormalizedTimeline,
  issues: CritiqueIssue[],
  seen: Set<string>,
): Promise<void> {
  const vo = timeline.audio?.voiceover;
  if (!vo || !(await isFileReadable(vo.path))) return;
  const voInfo = await inspectAudioStream(vo.path);
  const voEndSec = vo.startSec + voInfo.durationSec;
  if (voEndSec > timeline.outputDurationSec + 0.5) {
    pushUniqueIssue(issues, seen, {
      code: "AUDIO_EXCEEDS_VIDEO_DURATION",
      severity: "warning",
      measuredValue: `voiceoverEnd=${voEndSec.toFixed(2)}s (start=${vo.startSec.toFixed(2)}s + dur=${voInfo.durationSec.toFixed(2)}s) vs video=${timeline.outputDurationSec.toFixed(2)}s`,
      threshold: `<= ${(timeline.outputDurationSec + 0.5).toFixed(2)}s (video + 0.5s)`,
      message: `Voiceover "${vo.path}" extends ${(voEndSec - timeline.outputDurationSec).toFixed(2)}s past the end of the video.`,
      suggestedFix: `Trim the voiceover audio, move voiceover.startSec earlier, or extend shot durations to at least ${voEndSec.toFixed(2)}s.`,
    });
  }
}

async function checkOpaqueLogoPlacement(
  placement: MeasuredOverlayPlacement,
  shot: ResolvedShot,
  timeline: NormalizedTimeline,
  timeSec: number,
  logoMediaCache: Map<string, MediaInfo | null>,
  issues: CritiqueIssue[],
  seen: Set<string>,
): Promise<void> {
  const { overlay, rect } = placement;
  if (overlay.kind !== "logo" || !overlay.imagePath) return;
  let info = logoMediaCache.get(overlay.imagePath);
  if (info === undefined) {
    if (!(await isFileReadable(overlay.imagePath))) {
      logoMediaCache.set(overlay.imagePath, null);
      return;
    }
    info = await inspectMedia(overlay.imagePath);
    logoMediaCache.set(overlay.imagePath, info);
  }
  if (!info || info.likelyOpaqueCard !== true || !info.cornerRgb) return;
  const [cr, cg, cb] = info.cornerRgb;
  if (shot.kind === "footage") {
    pushUniqueIssue(issues, seen, {
      code: "OPAQUE_LOGO_ON_COLORED_BG",
      severity: "warning",
      shotId: shot.id,
      overlayId: overlay.id,
      timeSec: Number(timeSec.toFixed(2)),
      measuredValue: `likelyOpaqueCard=true, cornerRgb=[${cr},${cg},${cb}] on footage`,
      threshold: "transparent PNG or matching solid background",
      message: `Logo "${overlay.id}" appears to have an opaque rectangular background placed over footage shot "${shot.id}".`,
      suggestedFix: `Use a transparent PNG/WebP logo for "${overlay.id}".`,
    });
    return;
  }
  const normX = (rect.x + rect.width * 0.5) / Math.max(1, timeline.resolution.width);
  const normY = (rect.y + rect.height * 0.5) / Math.max(1, timeline.resolution.height);
  const aspectRatio = timeline.resolution.width / Math.max(1, timeline.resolution.height);
  const localTimeSec = Math.max(0, timeSec - shot.outputStartFrame / Math.max(1, timeline.fps));
  const sampled = sampleBackgroundLuminanceAndRgb(shot.background, normX, normY, shot.backgroundOrbs, aspectRatio, localTimeSec);
  if (!sampled) return;
  const bgRgb = applyEdgeScrimsToBg(sampled.rgb, shot.edgeScrims, normY);
  const dist = Math.hypot(bgRgb[0] - cr, bgRgb[1] - cg, bgRgb[2] - cb);
  if (dist > 35) {
    pushUniqueIssue(issues, seen, {
      code: "OPAQUE_LOGO_ON_COLORED_BG",
      severity: "warning",
      shotId: shot.id,
      overlayId: overlay.id,
      timeSec: Number(timeSec.toFixed(2)),
      measuredValue: `dist=${dist.toFixed(1)}, cornerRgb=[${cr},${cg},${cb}], bgRgb=[${bgRgb[0]},${bgRgb[1]},${bgRgb[2]}]`,
      threshold: "Euclidean RGB distance <= 35 (or transparent logo)",
      message: `Opaque logo card "${overlay.id}" contrasts sharply against the background on shot "${shot.id}".`,
      suggestedFix: `Provide a transparent PNG/WebP logo or match the shot background to cornerRgb [${cr},${cg},${cb}].`,
    });
  }
}

async function checkFootageForensics(
  timeline: NormalizedTimeline,
  issues: CritiqueIssue[],
  seen: Set<string>,
): Promise<void> {
  const minTargetDim = Math.min(timeline.resolution.width, timeline.resolution.height);
  for (const shot of timeline.shots) {
    if (shot.kind !== "footage" || !shot.footage) continue;
    const footagePath = shot.footage.path;
    if (!(await isFileReadable(footagePath))) continue;
    let forensics;
    try {
      forensics = await inspectFootageMotion(footagePath, timeline.resolution);
    } catch {
      continue;
    }
    if (forensics.hasBlurredPillarbox || (shot.footage.fit === "contain" && forensics.cropLossRatio > 0.25)) {
      pushUniqueIssue(issues, seen, {
        code: "FOOTAGE_PILLARBOX_OR_BLUR_PAD",
        severity: "warning",
        shotId: shot.id,
        measuredValue: `blurredPillarbox=${String(forensics.hasBlurredPillarbox)}, fit=${shot.footage.fit}, cropLoss=${(forensics.cropLossRatio * 100).toFixed(1)}%, seam=${forensics.seamStrength.toFixed(2)}`,
        threshold: "no solid/blurred pillarbox and no contain cropLoss > 25%",
        message: `Footage shot "${shot.id}" uses pillarbox/blurred backdrop padding or excessive contain letterboxing.`,
        suggestedFix:
          "Do NOT place a landscape still on a blurred vertical backdrop. Recompose the reference photo to native 9:16 with generate_image (role: 'subject to preserve'), inspect via view, then animate with generate_video (firstFrame).",
      });
    }
    if (minTargetDim >= 720 && (forensics.shortEdgePx < 720 || (shot.footage.fit === "cover" && forensics.cropLossRatio > 0.48))) {
      pushUniqueIssue(issues, seen, {
        code: "FOOTAGE_LOW_RESOLUTION",
        severity: "warning",
        shotId: shot.id,
        measuredValue: `src=${forensics.width}x${forensics.height} (shortEdge=${forensics.shortEdgePx}px), cropLoss=${(forensics.cropLossRatio * 100).toFixed(1)}%`,
        threshold: "shortEdge >= 720px and cover cropLoss <= 48% on >=720p canvas",
        message: `Footage shot "${shot.id}" is low resolution or loses over 48% of its frame under cover crop.`,
        suggestedFix:
          "Regenerate this clip at >= 720p in native target aspect ratio via generate_video (recompose landscape stills to 9:16 via generate_image first).",
      });
    }
    if (shot.footage.sourceKind !== "still_motion" && forensics.suspectedStaticPan) {
      pushUniqueIssue(issues, seen, {
        code: "FOOTAGE_SUSPECTED_STATIC_PAN",
        severity: "warning",
        shotId: shot.id,
        measuredValue: `nonAffine=${forensics.nonAffineMotionScore.toFixed(2)}, residualRatio=${forensics.alignedResidualRatio.toFixed(2)}`,
        threshold: "real parallax/object motion (nonAffine >= 3.5 and residualRatio >= 0.25)",
        message: `Footage shot "${shot.id}" appears to be a 2D pan/zoompan synthesized from a static image.`,
        suggestedFix:
          "Footage looks like a 2D pan/zoompan on a static image. Replace with a real AI Diffusion video via generate_video using firstFrame / subject to preserve (e.g., Seedance 2.0, Veo 3.1 Fast, Wan 3.0 Prime, FLUX 3.1 Video). Set footage.sourceKind='still_motion' ONLY if static photo motion was explicitly requested.",
      });
    }
  }
}

async function checkPaddedSegmentCoverage(
  timeline: NormalizedTimeline,
  issues: CritiqueIssue[],
  seen: Set<string>,
): Promise<void> {
  const safeFps = Math.max(1, timeline.fps);
  const mediaDurCache = new Map<string, number | null>();
  const getDuration = async (filePath: string): Promise<number | null> => {
    if (mediaDurCache.has(filePath)) return mediaDurCache.get(filePath)!;
    if (!(await isFileReadable(filePath))) {
      mediaDurCache.set(filePath, null);
      return null;
    }
    try {
      const info = await inspectMedia(filePath);
      const dur = info.isImage ? null : info.durationSec;
      mediaDurCache.set(filePath, dur);
      return dur;
    } catch {
      mediaDurCache.set(filePath, null);
      return null;
    }
  };
  const checkSeg = async (
    shot: ResolvedShot,
    label: string,
    segPath: string,
    startSec: number,
    endSec: number | undefined,
    playbackRate: number,
    holdEndFrame: boolean,
  ): Promise<void> => {
    const requiredSourceSec = (shot.frameCount / safeFps) * playbackRate;
    let availSec: number | null = null;
    if (endSec !== undefined) {
      availSec = endSec - startSec;
    } else {
      const totalDur = await getDuration(segPath);
      if (totalDur !== null && totalDur > 0) {
        availSec = totalDur - startSec;
      }
    }
    if (availSec === null) return;
    if (availSec < requiredSourceSec - 0.1 && !holdEndFrame) {
      pushUniqueIssue(issues, seen, {
        code: "SEGMENT_SHORTER_THAN_PADDED_SHOT",
        severity: "warning",
        shotId: shot.id,
        measuredValue: `${label} avail=${availSec.toFixed(2)}s < required=${requiredSourceSec.toFixed(2)}s (holdEndFrame=false)`,
        threshold: `>= ${requiredSourceSec.toFixed(2)}s or holdEndFrame: true`,
        message: `${label} on shot "${shot.id}" ends ${(requiredSourceSec - availSec).toFixed(2)}s early with holdEndFrame=false, risking dark frames during transition.`,
        suggestedFix: `Set holdEndFrame: true on ${label} or extend endSec to at least ${(startSec + requiredSourceSec).toFixed(2)}s.`,
      });
    } else if (
      timeline.transitionTimingMode === "preserve_total" &&
      endSec !== undefined &&
      shot.kind === "footage" &&
      availSec < requiredSourceSec - 0.35
    ) {
      pushUniqueIssue(issues, seen, {
        code: "SEGMENT_SHORTER_THAN_PADDED_SHOT",
        severity: "warning",
        shotId: shot.id,
        measuredValue: `${label} avail=${availSec.toFixed(2)}s < padded=${requiredSourceSec.toFixed(2)}s (preserve_total)`,
        threshold: `>= ${requiredSourceSec.toFixed(2)}s`,
        message: `preserve_total pads shot "${shot.id}" with the next transition overlap, so ${label} ends ${(requiredSourceSec - availSec).toFixed(2)}s early and holds the final frame.`,
        suggestedFix: `Extend ${label}.endSec to at least ${(startSec + requiredSourceSec).toFixed(2)}s to keep motion continuous across the transition.`,
      });
    }
  };
  for (const shot of timeline.shots) {
    if (shot.kind === "footage" && shot.footage) {
      await checkSeg(
        shot,
        "footage",
        shot.footage.path,
        shot.footage.startSec,
        shot.footage.endSec,
        shot.footage.playbackRate,
        shot.footage.holdEndFrame,
      );
    } else if (shot.kind === "device") {
      for (const dev of shot.devices) {
        if (!dev.screenSegment) continue;
        await checkSeg(
          shot,
          `screenSegment(${dev.id})`,
          dev.screenSegment.path,
          dev.screenSegment.startSec,
          dev.screenSegment.endSec,
          dev.screenSegment.playbackRate,
          dev.screenSegment.holdEndFrame,
        );
      }
    }
  }
}

const TEXT_STACK_KINDS: ReadonlySet<ResolvedOverlay["kind"]> = new Set([
  "eyebrow",
  "headline",
  "subheadline",
  "counter",
  "badge",
]);

function buildShotDeviceBoundsForCritique(
  timeline: NormalizedTimeline,
  checkpoints: readonly ProjectedCheckpoint[],
): {
  windows: ShotDeviceBoundsWindow[];
  byShotIndex: Map<number, ShotDeviceBoundsWindow>;
} {
  const byShot = new Map<
    number,
    {
      dev: { x0: number; y0: number; x1: number; y1: number };
      scr?: { x0: number; y0: number; x1: number; y1: number };
    }
  >();
  for (const cp of checkpoints) {
    if (cp.deviceBbox.width <= 0 || cp.deviceBbox.height <= 0) continue;
    const prev = byShot.get(cp.shotIndex);
    const dx0 = cp.deviceBbox.x;
    const dy0 = cp.deviceBbox.y;
    const dx1 = dx0 + cp.deviceBbox.width;
    const dy1 = dy0 + cp.deviceBbox.height;
    const dev = prev
      ? { x0: Math.min(prev.dev.x0, dx0), y0: Math.min(prev.dev.y0, dy0), x1: Math.max(prev.dev.x1, dx1), y1: Math.max(prev.dev.y1, dy1) }
      : { x0: dx0, y0: dy0, x1: dx1, y1: dy1 };
    let scr = prev?.scr;
    if (cp.screenVisible && cp.screenBbox.width > 0 && cp.screenBbox.height > 0) {
      const sx0 = cp.screenBbox.x;
      const sy0 = cp.screenBbox.y;
      const sx1 = sx0 + cp.screenBbox.width;
      const sy1 = sy0 + cp.screenBbox.height;
      scr = scr
        ? { x0: Math.min(scr.x0, sx0), y0: Math.min(scr.y0, sy0), x1: Math.max(scr.x1, sx1), y1: Math.max(scr.y1, sy1) }
        : { x0: sx0, y0: sy0, x1: sx1, y1: sy1 };
    }
    byShot.set(cp.shotIndex, { dev, ...(scr ? { scr } : {}) });
  }
  const safeFps = Math.max(1, timeline.fps);
  const windows: ShotDeviceBoundsWindow[] = [];
  const byShotIndex = new Map<number, ShotDeviceBoundsWindow>();
  for (const [shotIndex, entry] of byShot.entries()) {
    const shot = timeline.shots[shotIndex];
    if (!shot) continue;
    const nextShot = timeline.shots[shotIndex + 1];
    const win: ShotDeviceBoundsWindow = {
      startSec: shot.outputStartFrame / safeFps,
      endSec: nextShot ? nextShot.outputStartFrame / safeFps : timeline.outputDurationSec,
      deviceBbox: {
        x: entry.dev.x0,
        y: entry.dev.y0,
        width: entry.dev.x1 - entry.dev.x0,
        height: entry.dev.y1 - entry.dev.y0,
      },
      ...(entry.scr
        ? {
            screenBbox: {
              x: entry.scr.x0,
              y: entry.scr.y0,
              width: entry.scr.x1 - entry.scr.x0,
              height: entry.scr.y1 - entry.scr.y0,
            },
          }
        : {}),
    };
    windows.push(win);
    byShotIndex.set(shotIndex, win);
  }
  return { windows, byShotIndex };
}

function checkLayoutCohesion(
  placements: readonly MeasuredOverlayPlacement[],
  shot: ResolvedShot,
  checkpoint: ProjectedCheckpoint,
  timeline: NormalizedTimeline,
  shotBounds: ShotDeviceBoundsWindow | undefined,
  issues: CritiqueIssue[],
  seen: Set<string>,
): void {
  const refScale = computeReferenceScale(timeline.resolution.width, timeline.resolution.height);
  const bySlot = new Map<ResolvedOverlay["slot"], MeasuredOverlayPlacement[]>();
  for (const p of placements) {
    if (p.overlay.anchor || NON_TEXT_FX_OVERLAY_KINDS.has(p.overlay.kind) || p.overlay.kind === "callout_pointer") continue;
    const list = bySlot.get(p.overlay.slot) ?? [];
    list.push(p);
    bySlot.set(p.overlay.slot, list);
  }
  for (const [slot, items] of bySlot.entries()) {
    if (items.length < 2) continue;
    const sorted = [...items].sort((a, b) => a.rect.y - b.rect.y);
    for (let i = 0; i < sorted.length - 1; i++) {
      const a = sorted[i]!;
      const b = sorted[i + 1]!;
      const gapPx = b.rect.y - (a.rect.y + a.rect.height);
      const isTextPair = TEXT_STACK_KINDS.has(a.overlay.kind) && TEXT_STACK_KINDS.has(b.overlay.kind);
      const thresholdPx = (isTextPair ? 110 : 155) * refScale;
      if (gapPx > thresholdPx) {
        pushUniqueIssue(issues, seen, {
          code: "EXCESSIVE_TEXT_STACK_GAP",
          severity: "warning",
          shotId: shot.id,
          overlayId: b.overlay.id,
          timeSec: Number(checkpoint.timeSec.toFixed(2)),
          measuredValue: `gap=${Math.round(gapPx)}px between "${a.overlay.id}" and "${b.overlay.id}" (slot=${slot})`,
          threshold: `<= ${Math.round(thresholdPx)}px`,
          message: `Vertical gap between "${a.overlay.id}" and "${b.overlay.id}" is ${Math.round(gapPx)}px, making the stack feel disconnected.`,
          suggestedFix: `Remove stacked offsetYPx overrides on "${a.overlay.id}" / "${b.overlay.id}" and rely on optical auto-stacking.`,
        });
      }
    }
  }
  const isVertical = timeline.resolution.height > timeline.resolution.width * 1.1;
  if (
    !isVertical ||
    !checkpoint.screenVisible ||
    checkpoint.deviceBbox.width <= 0 ||
    checkpoint.deviceBbox.height <= 0 ||
    checkpoint.effectiveBlurPx > 0.4
  ) {
    return;
  }
  const refDeviceBbox = shotBounds ? shotBounds.deviceBbox : checkpoint.deviceBbox;
  const refScreenBbox = shotBounds?.screenBbox ?? (checkpoint.screenVisible ? checkpoint.screenBbox : undefined);
  const { topY: devTopY, bottomY: devBottomY } = resolveVisualDeviceVerticalBounds(
    refDeviceBbox,
    refScreenBbox,
  );
  const maxDeviceGapPx = 190 * refScale;
  const topItems = bySlot.get("top_safe");
  if (topItems && topItems.length > 0) {
    const nearest = [...topItems].sort((a, b) => b.rect.y + b.rect.height - (a.rect.y + a.rect.height))[0]!;
    const gapPx = devTopY - (nearest.rect.y + nearest.rect.height);
    if (gapPx > maxDeviceGapPx) {
      pushUniqueIssue(issues, seen, {
        code: "TEXT_DEVICE_TOO_FAR",
        severity: "warning",
        shotId: shot.id,
        overlayId: nearest.overlay.id,
        timeSec: Number(checkpoint.timeSec.toFixed(2)),
        measuredValue: `gap=${Math.round(gapPx)}px above device (top_safe)`,
        threshold: `<= ${Math.round(maxDeviceGapPx)}px`,
        message: `Top text stack ending at "${nearest.overlay.id}" sits ${Math.round(gapPx)}px above the phone, disconnecting copy from device.`,
        suggestedFix: `Increase device framing height/scale or remove upward offsetYPx on "${nearest.overlay.id}".`,
      });
    }
  }
  const bottomItems = bySlot.get("bottom_safe");
  if (bottomItems && bottomItems.length > 0) {
    const nearest = [...bottomItems].sort((a, b) => a.rect.y - b.rect.y)[0]!;
    const gapPx = nearest.rect.y - devBottomY;
    if (gapPx > maxDeviceGapPx) {
      pushUniqueIssue(issues, seen, {
        code: "TEXT_DEVICE_TOO_FAR",
        severity: "warning",
        shotId: shot.id,
        overlayId: nearest.overlay.id,
        timeSec: Number(checkpoint.timeSec.toFixed(2)),
        measuredValue: `gap=${Math.round(gapPx)}px below device (bottom_safe)`,
        threshold: `<= ${Math.round(maxDeviceGapPx)}px`,
        message: `Bottom text stack starting at "${nearest.overlay.id}" sits ${Math.round(gapPx)}px below the phone, disconnecting copy from device.`,
        suggestedFix: `Increase device framing height/scale or remove downward offsetYPx on "${nearest.overlay.id}".`,
      });
    }
  }
}

export async function critiqueScene(options: CritiqueSceneOptions): Promise<CritiqueReport> {
  const t0 = performance.now();
  const timeline = normalizeScene(options.scene);
  const runtime = resolveRuntimeConfig(options.runtime);
  const safeZone: SafeZonePresetId = options.safeZone ?? timeline.safeZone;
  const checkpoints = await projectSceneCheckpoints(timeline, runtime);
  const { windows: shotDeviceBounds, byShotIndex: shotDeviceBoundsByShot } =
    buildShotDeviceBoundsForCritique(timeline, checkpoints);
  const measurer = await createOverlayMeasurer({
    width: timeline.resolution.width,
    height: timeline.resolution.height,
    overlays: timeline.overlays,
    layoutSafeZone: timeline.safeZone,
    ...(shotDeviceBounds.length > 0 ? { shotDeviceBounds } : {}),
  });
  const obstructedZones = getSafeZoneRects(safeZone, timeline.resolution.width, timeline.resolution.height).obstructedRects;
  const issues: CritiqueIssue[] = [];
  const seen = new Set<string>();
  const logoMediaCache = new Map<string, MediaInfo | null>();
  const aspectRatio = timeline.resolution.width / Math.max(1, timeline.resolution.height);
  const devicesMeta = await listDevices().catch(() => []);
  const bodyLumByDeviceId = new Map<string, number>(devicesMeta.map((m) => [m.deviceId, m.bodyLuminance]));
  checkStaticOverlayCopy(timeline.overlays, issues, seen);
  checkOverlayShotWindows(timeline, issues, seen);
  checkSceneChoreographyAndPacing(timeline, issues, seen);
  await checkPaddedSegmentCoverage(timeline, issues, seen);
  await checkAudioDuration(timeline, issues, seen);
  await checkFootageForensics(timeline, issues, seen);
  for (const shot of timeline.shots) checkDeviceBackgroundSeparation(shot, aspectRatio, bodyLumByDeviceId, issues, seen);
  for (const checkpoint of checkpoints) {
    const shot = timeline.shots[checkpoint.shotIndex]!;
    checkShotProjectionRules(shot, checkpoint, runtime.minScreenPx, timeline.resolution.width, timeline.resolution.height, issues, seen);
    const placements = measurer.measureAtTime(checkpoint.timeSec);
    checkLayoutCohesion(placements, shot, checkpoint, timeline, shotDeviceBoundsByShot.get(checkpoint.shotIndex), issues, seen);
    for (const placement of placements) {
      checkPlacementOverlapAndSafeZone(placement, shot, checkpoint, timeline, obstructedZones, safeZone, issues, seen);
      checkPlacementContrast(placement, shot, timeline, checkpoint.timeSec, issues, seen);
      await checkOpaqueLogoPlacement(placement, shot, timeline, checkpoint.timeSec, logoMediaCache, issues, seen);
    }
  }
  const errorCount = issues.filter((item) => item.severity === "error").length;
  const warningCount = issues.length - errorCount;
  return {
    ok: options.strict ? errorCount === 0 && warningCount === 0 : errorCount === 0,
    schemaVersion: timeline.schemaVersion,
    safeZoneChecked: safeZone,
    sampledCheckpoints: checkpoints.length,
    elapsedMs: Number((performance.now() - t0).toFixed(1)),
    errorCount,
    warningCount,
    issues,
    timelineSummary: buildTimelineSummary(timeline),
  };
}
