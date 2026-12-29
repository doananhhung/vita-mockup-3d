import { mkdtemp, rm } from "node:fs/promises";
import { checkEmphasis, type EmphasisIssueCode } from "../render/card-check.js";
import { tmpdir } from "node:os";
import path from "node:path";
import { forgetContentHashes } from "../media/identity.js";
import { resolveRuntimeConfig, type RuntimeConfig } from "../config.js";
import {
  createOverlayMeasurer,
  findOverlayFontProblems,
  getSafeZoneRects,
  readImageRgba,
  type MeasuredOverlayPlacement,
  type PixelRect,
} from "../render/overlay.js";
import { computeReferenceScale } from "../scene/presets.js";
import { applyActions, checkMoments, checkStaging, listDevices, projectSceneCheckpoints, renderPreview, type ProjectedCheckpoint } from "../render/renderer.js";
import {
  normalizeScene,
  type AmbientOrbConfig,
  type AnySceneConfigInput,
  type BackgroundConfigV2,
  type EdgeScrimConfig,
  type NormalizedTimeline,
  hasStackedMarks,
  hasVietnameseMarks,
  isAllCapsText,
  type ResolvedOverlay,
  type ResolvedShot,
  type SafeZonePresetId,
} from "../scene/schema.js";
import { findWrongDuration, timingOf, type SceneTiming } from "./timing.js";
import { findUnstatedPurpose, type IssueFix, type MomentIssueCode } from "./moments.js";

export type CritiqueIssueCode =
  | EmphasisIssueCode
  | MomentIssueCode
  | "RECORDING_NOT_LISTED"
  | "TEXT_COVERS_APP"
  | "BUTTON_ON_APP"
  | "TEXT_LEAVES_FRAME"
  | "ACTION_TEXT_TOO_SMALL"
  | "RECORDING_TOO_SMALL"
  | "TEXT_OVERLAPS_SCREEN"
  | "TEXT_OVERLAPS_FOCUS_RECT"
  | "SAFE_ZONE_VIOLATION"
  | "LOW_TEXT_CONTRAST"
  | "DARK_PHONE_ON_DARK_BG"
  | "LOW_DEVICE_SEPARATION"
  | "STEEP_VIEWING_ANGLE"
  | "FLAT_CAMERA"
  | "SAME_FRAMING"
  | "LATE_PHONE"
  | "PHONES_OVERLAP_IN_FADE"
  | "EFFECT_TOO_SHORT"
  | "SMALL_PROJECTED_SCREEN"
  | "HEADLINE_TOO_LONG"
  | "TEXT_READING_SPEED_HIGH"
  | "TIGHT_VIETNAMESE_LINE_HEIGHT"
  | "FONT_NOT_INSTALLED"
  | "FONT_LACKS_CHARACTERS";

export interface CritiqueIssue {
  code: CritiqueIssueCode;
  severity: "error" | "warning";
  shotId?: string;
  overlayId?: string;
  momentId?: string;
  emphasisId?: string;
  timeSec?: number;
  measuredValue: string;
  threshold: string;
  message: string;
  suggestedFix: string;
  /** The same as numbers, when it is one change of numbers. `improve` uses it. */
  fix?: IssueFix;
}

export interface CritiqueSceneOptions {
  scene: AnySceneConfigInput;
  safeZone?: SafeZonePresetId;
  runtime?: Partial<RuntimeConfig>;
}

export interface CritiqueNote {
  code: "SAME_LAYOUT";
  shotIds: string[];
  message: string;
}

export interface CritiqueReport {
  ok: boolean;
  schemaVersion: "1.0" | "2.0";
  safeZoneChecked: SafeZonePresetId;
  /** A framing advisory, independent of platform safe zones and copy checks. */
  displayRisks?: { shotId: string; deviceId: string; display: string; message: string }[];
  /** The exact length of the video. */
  timing: SceneTiming;
  /** What the shots have in common. Facts for you to judge, not faults: nothing has to change because of them. */
  notes?: CritiqueNote[];
  sampledCheckpoints: number;
  elapsedMs: number;
  errorCount: number;
  warningCount: number;
  issues: CritiqueIssue[];
}

type Rgb = [number, number, number];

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

/** What the overlay's own box makes of the picture behind it: the colour directly behind its text. */
function paintOverlayBox(overlay: ResolvedOverlay, behindRgb: Rgb): Rgb {
  if (overlay.kind === "cta_pill") return overlay.accentRgb;
  if (overlay.kind === "donut_chart" && overlay.donut) return overlay.donut.centerFillRgb;
  if (overlay.kind === "callout" && overlay.text) {
    return lerpRgb(behindRgb, overlay.callout?.cardFillRgb ?? [255, 255, 255], overlay.callout?.cardOpacity ?? 0.96);
  }
  if (overlay.kind === "badge") return lerpRgb(behindRgb, overlay.accentRgb, 0.14);
  if (overlay.backdrop) return lerpRgb(behindRgb, overlay.backdrop.colorRgb, overlay.backdrop.opacity);
  return behindRgb;
}

/** Which fields change the contrast of this overlay. Some kinds paint their own box. */
function contrastFix(overlay: ResolvedOverlay): string {
  const { id, kind } = overlay;
  if (kind === "cta_pill") return `Text and button of "${id}" are too alike: colorRgb is the text, accentRgb fills the button. Change one of them.`;
  if (kind === "callout" && overlay.text) return `Change colorRgb of "${id}" (text) or callout.cardFillRgb (card).`;
  if (kind === "donut_chart") return `Change colorRgb of "${id}" (text) or donut.centerFillRgb.`;
  return `Change colorRgb of "${id}", move it, or put a backdrop, callout or edgeScrim behind it.`;
}

/** What the text is seen against, when that is not the picture. */
const boxName = (overlay: ResolvedOverlay): string | undefined => (overlay.kind === "cta_pill" ? "its own button (accentRgb)" : undefined);

function textContrast(overlay: ResolvedOverlay, behindRgb: Rgb): number {
  const boxRgb = paintOverlayBox(overlay, behindRgb);
  return computeWcagContrastRatio(lerpRgb(boxRgb, overlay.colorRgb, overlay.opacity), boxRgb);
}

function pushUniqueIssue(issues: CritiqueIssue[], seen: Set<string>, issue: CritiqueIssue): void {
  const key = `${issue.code}|${issue.shotId ?? ""}|${issue.overlayId ?? ""}`;
  if (seen.has(key)) return;
  seen.add(key);
  issues.push(issue);
}


function checkStaticOverlayCopy(overlays: ResolvedOverlay[], issues: CritiqueIssue[], seen: Set<string>): void {
  for (const item of overlays) {
    if (item.kind === "logo" || item.kind === "counter" || item.kind === "donut_chart" || !item.text) continue;
    const plain = item.text.replace(/\*/g, "").trim();
    const words = plain.split(/\s+/).filter(Boolean);
    if (item.kind === "headline" && words.length > 8) {
      pushUniqueIssue(issues, seen, {
        code: "HEADLINE_TOO_LONG", severity: "warning", overlayId: item.id, ...(item.shotId ? { shotId: item.shotId } : {}),
        measuredValue: `${words.length} words`, threshold: "<= 8 words",
        message: `Headline "${item.id}" has ${words.length} words, which hurts ad scannability.`,
        suggestedFix: `Shorten "${item.id}" to 5-8 concise words across at most 2 lines.`,
      });
    }
    const isAllCaps = item.uppercase || isAllCapsText(plain);
    const leastLineHeight = hasStackedMarks(plain) ? 1.24 : 1.16;
    if (isAllCaps && hasVietnameseMarks(plain) && (plain.includes("\n") || words.length >= 3) && item.lineHeight < leastLineHeight) {
      pushUniqueIssue(issues, seen, {
        code: "TIGHT_VIETNAMESE_LINE_HEIGHT", severity: "warning", overlayId: item.id, ...(item.shotId ? { shotId: item.shotId } : {}),
        measuredValue: `lineHeight=${item.lineHeight.toFixed(2)}`, threshold: `>= ${leastLineHeight} for these capitals`,
        message: `Uppercase Vietnamese text in "${item.id}" with lineHeight ${item.lineHeight.toFixed(2)} risks vertical diacritic collisions across lines.`,
        suggestedFix: `Remove lineHeight on "${item.id}" to use the default, or raise it to ${(leastLineHeight + 0.04).toFixed(2)}.`,
      });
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

async function checkOverlayFonts(overlays: ResolvedOverlay[], issues: CritiqueIssue[]): Promise<void> {
  for (const { overlayId, font, missingCharacters } of await findOverlayFontProblems(overlays)) {
    if (missingCharacters === undefined) {
      issues.push({
        code: "FONT_NOT_INSTALLED", severity: "warning", overlayId, measuredValue: font, threshold: "installed, or given as fontPath",
        message: `The font "${font}" of overlay "${overlayId}" is not installed; its text is drawn in Be Vietnam Pro.`,
        suggestedFix: `Set fontPath to the font file, or remove fontFamily to use Be Vietnam Pro.`,
      });
    } else {
      issues.push({
        code: "FONT_LACKS_CHARACTERS", severity: "warning", overlayId, measuredValue: missingCharacters, threshold: "all characters in the font",
        message: `The font "${font}" cannot draw "${missingCharacters}" in overlay "${overlayId}"; another font is used for that, or an empty box.`,
        suggestedFix: `Use a font that has these characters, or change the text of "${overlayId}".`,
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
  if (shot.kind === "graphic" || shot.devices.length === 0) return;
  for (const dev of shot.devices) {
    const bodyLum = bodyLumByDeviceId.get(dev.deviceId) ?? 0.03;
    const phoneNormY = dev.viewport ? dev.viewport.centerY : dev.framing === "bottom_peek" ? 0.65 : dev.framing === "top_heavy" ? 0.38 : 0.5;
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

/** 344 deg is the same view as -16 deg. */
function yawFromFrontDeg(yawDeg: number): number {
  return Math.abs(yawDeg - 360 * Math.round(yawDeg / 360));
}

function checkShotProjectionRules(
  shot: ResolvedShot,
  checkpoint: ProjectedCheckpoint,
  minScreenPx: number,
  issues: CritiqueIssue[],
  seen: Set<string>,
): void {
  const device = shot.devices.find((d) => d.id === checkpoint.deviceLayerId) ?? shot.devices[0];
  if (!device) return;
  if (device.screenSegment && device.motionPreset !== "turntable_360" && checkpoint.screenVisible && yawFromFrontDeg(checkpoint.yawDeg) > 35) {
    pushUniqueIssue(issues, seen, {
      code: "STEEP_VIEWING_ANGLE", severity: "warning", shotId: shot.id, timeSec: Number(checkpoint.timeSec.toFixed(2)),
      measuredValue: `${yawFromFrontDeg(checkpoint.yawDeg).toFixed(1)} deg`, threshold: "<= 35 deg",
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
}

/** From here on a phone looks like an object in space; below it, like a flat picture of a phone. */
const LATEST_PHONE_SEC = 2;
const LIVELY_ANGLE_DEG = 15;
/** An ad with fewer phone shots than this is too short to need a mix of angles. */
const MIN_SHOTS_FOR_ANGLE_MIX = 3;

/** Closer than this, two shots end on what looks like the same picture of a phone. */
const SAME_PLACE_RATIO = 0.04;
const SAME_HEIGHT_RATIO = 0.06;
const SAME_TURN_DEG = 10;

/** Whether the phone is at the same place and as large. */
function samePlace({ resolution: { width, height } }: NormalizedTimeline, a: ProjectedCheckpoint, b: ProjectedCheckpoint): boolean {
  const [p, q] = [a.deviceBbox, b.deviceBbox];
  return Math.abs(p.x + p.width / 2 - q.x - q.width / 2) <= SAME_PLACE_RATIO * width && Math.abs(p.y + p.height / 2 - q.y - q.height / 2) <= SAME_PLACE_RATIO * height &&
    Math.abs(p.height - q.height) <= SAME_HEIGHT_RATIO * height;
}

function sameViewport({ devices: [a] }: ResolvedShot, { devices: [b] }: ResolvedShot): boolean {
  const [p, q] = [a?.viewport, b?.viewport];
  return Boolean(p && q) && Math.abs(p!.centerX - q!.centerX) <= SAME_PLACE_RATIO && Math.abs(p!.centerY - q!.centerY) <= SAME_PLACE_RATIO && Math.abs(p!.heightRatio - q!.heightRatio) <= SAME_HEIGHT_RATIO;
}

const sameTurn = (a: ProjectedCheckpoint, b: ProjectedCheckpoint): boolean =>
  Math.abs(a.yawDeg - b.yawDeg) % 360 <= SAME_TURN_DEG && Math.abs(a.viewAngleDeg - b.viewAngleDeg) <= SAME_TURN_DEG;

/**
 * Says where phone shots in a row share place and size, however the phone is turned. It is a note and not a
 * warning: turning the phone until a warning goes away leaves the ad as it was, and a repeated layout can be the idea.
 */
function describeLayout(timeline: NormalizedTimeline, checkpoints: ProjectedCheckpoint[]): CritiqueNote[] {
  if (timeline.schemaVersion !== "2.0") return [];
  const phones = timeline.shots.filter((shot) => shot.kind === "device");
  const ends = phones.map((shot) => (shot.devices.length === 1 ? checkpoints.filter((c) => c.shotId === shot.id && c.deviceLayerId).at(-1) : undefined));
  const notes: CritiqueNote[] = [];
  for (let from = 0; from < ends.length; ) {
    let to = from + 1;
    // Turning a phone changes the box around it, so the place that was asked for counts too.
    while (ends[from] && ends[to] && (samePlace(timeline, ends[from]!, ends[to]!) || sameViewport(phones[from]!, phones[to]!))) to++;
    if (to - from >= MIN_SHOTS_FOR_ANGLE_MIX) {
      const shotIds = phones.slice(from, to).map((shot) => shot.id);
      const turned = ends.slice(from + 1, to).some((end) => !sameTurn(ends[from]!, end!));
      notes.push({
        code: "SAME_LAYOUT", shotIds,
        message: `${shotIds.length} phone shots in a row (${shotIds.join(", ")}) end with the phone at the same place and size${turned ? "; only its angle changes" : ""}. Does that serve the idea? If not, change what the viewer looks at: come close to the part that matters, give the phone another role, join shots into one move, or drop one. Another angle alone does not change it.`,
      });
    }
    from = to;
  }
  return notes;
}

/** Shorter fades are over before anyone sees two phones. */
const MIN_SEEN_FADE_SEC = 0.15;

/** While one phone fades into another at a different place, both are half there. */
function checkFadesBetweenPhones(timeline: NormalizedTimeline, checkpoints: ProjectedCheckpoint[], issues: CritiqueIssue[]): void {
  if (timeline.schemaVersion !== "2.0") return;
  timeline.shots.forEach((shot, i) => {
    const before = timeline.shots[i - 1];
    if (!before || shot.transitionIn.type !== "crossfade" || shot.transitionIn.durationSec < MIN_SEEN_FADE_SEC || before.devices.length !== 1 || shot.devices.length !== 1) return;
    const of = (id: string) => checkpoints.filter((c) => c.shotId === id && c.deviceLayerId);
    const [a, b] = [of(before.id).at(-1), of(shot.id)[0]];
    if (!a || !b || (samePlace(timeline, a, b) && sameTurn(a, b))) return;
    const timeSec = Number((shot.outputStartFrame / timeline.fps).toFixed(2));
    issues.push({
      code: "PHONES_OVERLAP_IN_FADE", severity: "warning", shotId: shot.id, timeSec,
      measuredValue: `a fade of ${shot.transitionIn.durationSec.toFixed(2)} s between two places`, threshold: "the phone in the same place on both sides, or a cut",
      message: `While "${before.id}" fades into "${shot.id}", two half transparent phones are on screen.`,
      suggestedFix: "Cut hard, start the shot where the last one ended, or fade through a shot without a phone. Look at it with contact-sheet --key-moments.",
    });
  });
}

/** A ring or card has to be complete for this long before a viewer has found it. */
const MIN_EFFECT_SEC = 0.5;

function checkEffectTime(timeline: NormalizedTimeline, issues: CritiqueIssue[]): void {
  for (const shot of timeline.shots) {
    for (const item of shot.emphasis ?? []) {
      // Another effect that takes over on the same part, as at the end of a shot, belongs to it.
      const same = shot.emphasis!.filter((other) => other.device === item.device && JSON.stringify(other.region) === JSON.stringify(item.region));
      const [from, to] = [Math.min(...same.map((o) => o.startSec + o.easeSec)), Math.max(...same.map((o) => o.endSec - o.easeSec))];
      const complete = Math.max(0, to - from);
      if (complete >= MIN_EFFECT_SEC - 1e-6 || item !== same[0]) continue;
      issues.push({
        code: "EFFECT_TOO_SHORT", severity: "warning", shotId: shot.id, emphasisId: item.id, timeSec: Number((shot.outputStartFrame / timeline.fps + item.startSec).toFixed(2)),
        measuredValue: `complete for ${complete.toFixed(2)} s`, threshold: `>= ${MIN_EFFECT_SEC} s`,
        message: `The ${item.type} "${item.id}" is gone before a viewer has found it.`,
        suggestedFix: `Start it earlier, make the shot longer, or set a shorter easeSec (now ${item.easeSec} s in and out).`,
      });
    }
  }
}

/**
 * Phone after phone at the same place and size looks like slides. Follows MONOTONOUS_SHOT_LAYOUT of 2.5.0 by
 * Hùng Đoàn (466d55f), but measures where the phone ends up instead of comparing preset names.
 */
function checkSameFraming(timeline: NormalizedTimeline, checkpoints: ProjectedCheckpoint[], issues: CritiqueIssue[]): void {
  if (timeline.schemaVersion !== "2.0") return;
  const ends = timeline.shots.map((shot) => (shot.kind === "device" && shot.devices.length === 1 ? checkpoints.filter((c) => c.shotId === shot.id && c.deviceLayerId).at(-1) : undefined));
  const alike = (a: ProjectedCheckpoint, b: ProjectedCheckpoint): boolean => samePlace(timeline, a, b) && sameTurn(a, b);
  for (let from = 0; from < ends.length; ) {
    let to = from + 1;
    while (ends[from] && ends[to] && alike(ends[from]!, ends[to]!)) to++;
    if (to - from >= MIN_SHOTS_FOR_ANGLE_MIX) {
      const ids = timeline.shots.slice(from, to).map((shot) => shot.id);
      issues.push({
        code: "SAME_FRAMING", severity: "warning", shotId: ids[1]!,
        measuredValue: `${ids.length} shots in a row end with the phone at the same place and size (${ids.join(", ")})`,
        threshold: `fewer than ${MIN_SHOTS_FOR_ANGLE_MIX}`,
        message: "The phone comes to rest the same way shot after shot, so the ad looks like slides.",
        suggestedFix: `Ask what "${ids[1]}" adds. Come close to the part that matters, give the phone another role, or join the shots into one move. Turning the phone only moves the problem.`,
      });
    }
    from = to;
  }
}

/** Flat close-ups are fine one at a time. An ad in which most phone shots are flat is not worth its 3D. */
function checkCameraVariety(timeline: NormalizedTimeline, checkpoints: ProjectedCheckpoint[], issues: CritiqueIssue[]): void {
  if (timeline.schemaVersion !== "2.0") return;
  const steepest = new Map<string, number>();
  for (const checkpoint of checkpoints) {
    if (checkpoint.deviceLayerId) steepest.set(checkpoint.shotId, Math.max(steepest.get(checkpoint.shotId) ?? 0, checkpoint.viewAngleDeg));
  }
  const flat = [...steepest].filter(([, angle]) => angle < LIVELY_ANGLE_DEG).map(([shotId]) => shotId);
  if (steepest.size < MIN_SHOTS_FOR_ANGLE_MIX || flat.length * 2 <= steepest.size) return;
  issues.push({
    code: "FLAT_CAMERA", severity: "warning",
    measuredValue: `${flat.length} of ${steepest.size} phone shots stay below ${LIVELY_ANGLE_DEG} deg (${flat.join(", ")})`,
    threshold: `at least half of the phone shots reach ${LIVELY_ANGLE_DEG} deg`,
    message: "Most shots show an upright phone from the front, so the ad looks like a flat picture instead of 3D.",
    suggestedFix: "Take camera moves from a storyboard (compose --blueprint kinetic_launch: reveal, detail, cards, trio), or use the presets low_angle_pitch_reveal and diagonal_macro_glide. Keep focus_zoom for one or two shots.",
  });
}

/** Many viewers scroll on within the first seconds, so the product should be there by then. */
function checkFirstPhone(timeline: NormalizedTimeline, issues: CritiqueIssue[]): void {
  const first = timeline.shots.find((shot) => shot.kind !== "graphic");
  const startSec = first ? first.outputStartFrame / timeline.fps : 0;
  if (!first || startSec <= LATEST_PHONE_SEC) return;
  issues.push({
    code: "LATE_PHONE", severity: "warning", shotId: first.id, timeSec: Number(startSec.toFixed(2)),
    measuredValue: `first phone at ${startSec.toFixed(1)} s`, threshold: `a phone within ${LATEST_PHONE_SEC} s`,
    message: "The ad opens with text only for too long; many viewers scroll on before they see the product.",
    suggestedFix: "Shorten the opening, or let a phone rise under one of its texts as in shot twist of compose --blueprint kinetic_launch.",
  });
}

function checkFocusRectOverlap(
  overlay: ResolvedOverlay,
  rect: PixelRect,
  shot: ResolvedShot,
  checkpoint: ProjectedCheckpoint,
  timeline: NormalizedTimeline,
  issues: CritiqueIssue[],
  seen: Set<string>,
): void {
  const device = shot.devices.find((d) => d.id === checkpoint.deviceLayerId) ?? shot.devices[0];
  if (!checkpoint.screenVisible || !device?.focusRect) return;
  const [fx, fy, fw, fh] = device.focusRect;
  const target = device.actionTarget;
  // A computed close-up knows its target exactly; a text may lie there before and after the action.
  const shotStartSec = shot.outputStartFrame / timeline.fps;
  if (target && (overlay.startSec >= shotStartSec + target.toSec || overlay.endSec <= shotStartSec + target.fromSec)) return;
  const focusPx: PixelRect = target ?? {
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
  shot: ResolvedShot,
  overlay: ResolvedOverlay,
  rect: PixelRect,
  checkpoint: ProjectedCheckpoint,
  timeline: NormalizedTimeline,
): boolean {
  if (overlay.allowScreenOverlap || overlay.kind === "callout" || overlay.kind === "donut_chart") return true;
  const minBlurPx = 4 * computeReferenceScale(timeline.resolution.width, timeline.resolution.height);
  if (checkpoint.effectiveBlurPx >= minBlurPx) return true;
  const hasBackdrop = Boolean(overlay.backdrop && overlay.backdrop.opacity >= 0.35);
  // The camera of an action is on its way in at first; the caption is meant for where it goes.
  if (shot.action && hasBackdrop) return true;
  if (checkpoint.projectedScreenWidthPx < timeline.resolution.width * 0.85) return false;
  if (hasBackdrop) return true;
  const normY = (rect.y + rect.height * 0.5) / Math.max(1, timeline.resolution.height);
  const covering = findCoveringEdgeScrim(timeline.edgeScrims, normY);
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
  if (
    checkpoint.screenVisible &&
    rectsIntersect(rect, checkpoint.screenBbox, 2) &&
    !isIntentionalMacroCaption(shot, overlay, rect, checkpoint, timeline)
  ) {
    pushUniqueIssue(issues, seen, {
      code: "TEXT_OVERLAPS_SCREEN", severity: "error", shotId: shot.id, overlayId: overlay.id, timeSec: Number(checkpoint.timeSec.toFixed(2)),
      measuredValue: `overlay(${rect.x},${rect.y},${rect.width}x${rect.height}) vs screen(${checkpoint.screenBbox.x},${checkpoint.screenBbox.y},${checkpoint.screenBbox.width}x${checkpoint.screenBbox.height})`,
      threshold: "0 px overlap",
      message: `Overlay "${overlay.id}" overlaps the phone display on shot "${shot.id}".`,
      suggestedFix: shot.action
        ? `The close-up of an action fills the frame: give "${overlay.id}" a backdrop (opacity 0.35 or more).`
        : `Pair shot "${shot.id}" framing ("bottom_peek"/"top_heavy") with the opposite slot ("top_safe"/"bottom_safe") or adjust offsetYPx.`,
    });
  }
  checkFocusRectOverlap(overlay, rect, shot, checkpoint, timeline, issues, seen);
  const { width, height } = timeline.resolution;
  const margin = 0.015 * Math.min(width, height);
  const over = Math.max(margin - rect.x, rect.x + rect.width - (width - margin), margin - rect.y, rect.y + rect.height - (height - margin));
  // Texts with keyframes fly in and out on purpose.
  if (over > 0 && !overlay.keyframes && overlay.kind !== "logo") {
    pushUniqueIssue(issues, seen, {
      code: "TEXT_LEAVES_FRAME", severity: "warning", shotId: shot.id, overlayId: overlay.id, timeSec: Number(checkpoint.timeSec.toFixed(2)),
      measuredValue: `${Math.round(over)} px too far out`, threshold: `${Math.round(margin)} px from every edge`,
      message: `"${overlay.id}" touches or leaves the edge of the frame.`,
      suggestedFix: `Move "${overlay.id}" inwards, or make it narrower with maxWidthRatio.`,
    });
  }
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

/** Contrast depends on luminance only, so these stand for every picture that could be behind a text. */
const EVERY_LUMINANCE: Rgb[] = Array.from({ length: 18 }, (_, i) => [i * 15, i * 15, i * 15]);
/** Text is certainly unreadable when this share of the area behind it is too close in luminance. */
const UNREADABLE_SHARE = 0.75;
const PARTLY_UNREADABLE_SHARE = 0.25;
const PROBE_SHORT_EDGE_PX = 270;
const MAX_PROBE_FRAMES = 24;

interface ProbeFrame {
  width: number;
  height: number;
  data: Uint8ClampedArray;
}

interface FrameProbe {
  /** The rendered picture without text, or the reason why there is none. */
  frameAt(timeSec: number, shotId: string): Promise<ProbeFrame | string>;
  close(): Promise<void>;
}

/** Renders small still frames of the scene without its text, only when asked for one. */
function createFrameProbe(options: CritiqueSceneOptions, timeline: NormalizedTimeline): FrameProbe {
  const scale = Math.min(1, PROBE_SHORT_EDGE_PX / Math.min(timeline.resolution.width, timeline.resolution.height));
  const even = (px: number) => Math.max(64, Math.round((px * scale) / 2) * 2);
  const textFreeSize = { width: even(timeline.resolution.width), height: even(timeline.resolution.height) };
  const frames = new Map<number, ProbeFrame>();
  const failedShots = new Map<string, string>();
  let folder: string | undefined;
  return {
    async frameAt(timeSec, shotId) {
      const frameIndex = Math.round(timeSec * timeline.fps);
      const known = frames.get(frameIndex) ?? failedShots.get(shotId);
      if (known !== undefined) return known;
      if (frames.size >= MAX_PROBE_FRAMES) return `only ${MAX_PROBE_FRAMES} frames are checked per scene`;
      try {
        folder ??= await mkdtemp(path.join(tmpdir(), "vita-critique-"));
        const outputPath = path.join(folder, `${frameIndex}.png`);
        await renderPreview({ scene: options.scene, textFreeSize, outputPath, frameIndex, transparent: false, runtime: { ...options.runtime, msaaSamples: 1 } });
        const frame = await readImageRgba(outputPath);
        frames.set(frameIndex, frame);
        return frame;
      } catch (err) {
        const reason = `the frame could not be rendered: ${err instanceof Error ? err.message : String(err)}`;
        failedShots.set(shotId, reason);
        return reason;
      }
    },
    async close() {
      if (folder) await rm(folder, { recursive: true, force: true });
    },
  };
}

function contrastsInFrame(overlay: ResolvedOverlay, rect: PixelRect, frame: ProbeFrame, resolution: { width: number; height: number }): number[] {
  const clampTo = (value: number, max: number) => Math.max(0, Math.min(max, Math.round(value)));
  const x0 = clampTo((rect.x * frame.width) / resolution.width, frame.width);
  const x1 = clampTo(((rect.x + rect.width) * frame.width) / resolution.width, frame.width);
  const y0 = clampTo((rect.y * frame.height) / resolution.height, frame.height);
  const y1 = clampTo(((rect.y + rect.height) * frame.height) / resolution.height, frame.height);
  const ratios: number[] = [];
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const i = (y * frame.width + x) * 4;
      ratios.push(textContrast(overlay, [frame.data[i]!, frame.data[i + 1]!, frame.data[i + 2]!]));
    }
  }
  return ratios;
}

/** True when another overlay with a box or picture of its own is drawn below this text. */
function liesOverAnotherOverlay(placement: MeasuredOverlayPlacement, placements: MeasuredOverlayPlacement[]): boolean {
  const index = placements.indexOf(placement);
  return placements.some((other, otherIndex) => {
    const below = other.overlay.zIndex !== placement.overlay.zIndex ? other.overlay.zIndex < placement.overlay.zIndex : otherIndex < index;
    const isPlainText = !other.overlay.backdrop && ["headline", "subheadline", "eyebrow", "counter"].includes(other.overlay.kind);
    return below && !isPlainText && rectsIntersect(placement.rect, other.rect);
  });
}

type ContrastFinding = Pick<CritiqueIssue, "severity" | "measuredValue" | "message" | "suggestedFix"> | null;

/** Checks one text at one moment. `devices` are the boxes of all phones near that moment. */
async function findContrastProblem(params: {
  placement: MeasuredOverlayPlacement;
  placements: MeasuredOverlayPlacement[];
  shot: ResolvedShot;
  devices: PixelRect[];
  timeline: NormalizedTimeline;
  timeSec: number;
  minRatio: number;
  probe: FrameProbe;
}): Promise<ContrastFinding> {
  const { placement, shot, timeline, timeSec, minRatio } = params;
  const { overlay, rect } = placement;
  const { width, height } = timeline.resolution;
  const suggestedFix = contrastFix(overlay);
  const unreadable = (ratio: number, behind: string): ContrastFinding => ({
    severity: "error", measuredValue: `${ratio.toFixed(2)}:1`, suggestedFix,
    message: `Overlay "${overlay.id}" has insufficient text contrast (${ratio.toFixed(2)}:1) against ${boxName(overlay) ?? behind}.`,
  });
  const unknown = (reason: string): ContrastFinding => ({
    severity: "warning", measuredValue: "not measured", suggestedFix: `Look at the frame with probe --time ${timeSec.toFixed(2)}. ${suggestedFix}`,
    message: `The contrast of overlay "${overlay.id}" is not known: ${reason}.`,
  });

  const normY = (rect.y + rect.height * 0.5) / height;
  const overDevice = params.devices.some((box) => rectsIntersect(rect, box));
  const overOverlay = liesOverAnotherOverlay(placement, params.placements);
  if (!overDevice && !overOverlay && shot.background.type !== "image") {
    const localTimeSec = Math.max(0, timeSec - shot.outputStartFrame / timeline.fps);
    const sampled = sampleBackgroundLuminanceAndRgb(shot.background, (rect.x + rect.width * 0.5) / width, normY, shot.backgroundOrbs, width / height, localTimeSec);
    if (!sampled) return null;
    const ratio = textContrast(overlay, applyEdgeScrimsToBg(sampled.rgb, timeline.edgeScrims, normY));
    return ratio < minRatio ? unreadable(ratio, "background") : null;
  }

  const possible = EVERY_LUMINANCE.map((rgb) => textContrast(overlay, rgb));
  if (possible.every((ratio) => ratio >= minRatio)) return null;
  if (possible.every((ratio) => ratio < minRatio)) return unreadable(Math.max(...possible), "any picture");
  if (overOverlay) return unknown("it lies over another overlay");

  const frame = await params.probe.frameAt(timeSec, shot.id);
  if (typeof frame !== "string") {
    const ratios = contrastsInFrame(overlay, rect, frame, timeline.resolution).sort((a, b) => a - b);
    const share = ratios.filter((ratio) => ratio < minRatio).length / Math.max(1, ratios.length);
    if (share < PARTLY_UNREADABLE_SHARE) return null;
    if (share >= UNREADABLE_SHARE) return unreadable(ratios[Math.floor(ratios.length / 2)]!, "the picture behind it");
    return {
      severity: "warning", measuredValue: `${Math.round(share * 100)}% of its area below ${minRatio.toFixed(1)}:1`, suggestedFix,
      message: `Overlay "${overlay.id}" is hard to read over part of the picture behind it.`,
    };
  }
  if (overDevice) return unknown(`it lies over the phone and ${frame}`);
  const covering = findCoveringEdgeScrim(timeline.edgeScrims, normY);
  if (covering && covering.effectiveAlpha >= 0.25) {
    const ratio = textContrast(overlay, covering.colorRgb);
    return ratio < minRatio ? unreadable(ratio, "its edgeScrim") : null;
  }
  return unknown(`it lies over an image without a covering edgeScrim or backdrop, and ${frame}`);
}

/** Where the phone may be: its screen with room for the bezel, or anywhere when the screen faces away. */
function phoneArea(checkpoint: ProjectedCheckpoint, resolution: { width: number; height: number }): PixelRect {
  if (!checkpoint.deviceLayerId) return { x: 0, y: 0, width: 0, height: 0 };
  if (!checkpoint.screenVisible) return { x: 0, y: 0, ...resolution };
  const { x, y, width, height } = checkpoint.screenBbox;
  const bezel = Math.round(Math.min(width, height) * 0.04);
  return { x: x - bezel, y: y - bezel, width: width + bezel * 2, height: height + bezel * 2 };
}

/** The checkpoints of the shot, and the middle of each text that is shown only between them. */
function contrastMoments(shot: ResolvedShot, timeline: NormalizedTimeline, checkpoints: ProjectedCheckpoint[]): number[] {
  const moments = new Set(checkpoints.map((c) => c.timeSec));
  const next = timeline.shots[shot.shotIndex + 1];
  const shotStart = shot.outputStartFrame / timeline.fps;
  const shotEnd = (next ? next.outputStartFrame : timeline.outputTotalFrames) / timeline.fps;
  for (const overlay of timeline.overlays) {
    const from = Math.max(shotStart, overlay.startSec);
    const to = Math.min(shotEnd, overlay.endSec);
    if (to <= from || [...moments].some((t) => t >= from && t < to)) continue;
    moments.add(Math.floor(((from + to) / 2) * timeline.fps) / timeline.fps);
  }
  return [...moments].sort((a, b) => a - b);
}

async function checkTextContrast(params: {
  timeline: NormalizedTimeline;
  checkpoints: ProjectedCheckpoint[];
  measureAtTime: (timeSec: number) => MeasuredOverlayPlacement[];
  probe: FrameProbe;
  issues: CritiqueIssue[];
}): Promise<void> {
  const { timeline, probe } = params;
  for (const shot of timeline.shots) {
    const checkpoints = params.checkpoints.filter((c) => c.shotIndex === shot.shotIndex);
    const findings = new Map<string, Array<{ finding: ContrastFinding; timeSec: number }>>();
    for (const timeSec of contrastMoments(shot, timeline, checkpoints)) {
      const nearest = Math.min(...checkpoints.map((c) => Math.abs(c.timeSec - timeSec)));
      const devices = checkpoints.filter((c) => Math.abs(c.timeSec - timeSec) <= nearest + 1e-6).map((c) => phoneArea(c, timeline.resolution));
      const placements = params.measureAtTime(timeSec);
      for (const placement of placements) {
        const { overlay } = placement;
        const hasText = overlay.kind === "donut_chart" ? overlay.donut?.centerCounter : overlay.kind !== "logo" && (overlay.kind !== "callout" || overlay.text);
        if (!hasText) continue;
        const finding = await findContrastProblem({ placement, placements, shot, devices, timeline, timeSec, minRatio: minContrastRatio(overlay), probe });
        findings.set(overlay.id, [...(findings.get(overlay.id) ?? []), { finding, timeSec }]);
      }
    }
    for (const [overlayId, moments] of findings) {
      const errors = moments.filter((m) => m.finding?.severity === "error");
      const shown = errors[0] ?? moments.find((m) => m.finding);
      if (!shown?.finding) continue;
      const overlay = timeline.overlays.find((o) => o.id === overlayId)!;
      params.issues.push({
        code: "LOW_TEXT_CONTRAST", shotId: shot.id, overlayId, timeSec: Number(shown.timeSec.toFixed(2)),
        threshold: `>= ${minContrastRatio(overlay).toFixed(1)}:1 (WCAG AA)`,
        ...shown.finding,
        // A text that becomes readable during the shot must not block a render.
        severity: errors.length === moments.length ? "error" : "warning",
      });
    }
  }
}

/** A step in brightness between neighbours that belongs to a letter, an icon or an edge of the interface. */
const DETAIL_STEP = 22;
/** From this share of such pixels on, something is written or drawn there. */
const DETAIL_SHARE = 0.04;

/** Counts of detail in a frame, summed so that any rectangle is read at once. */
function detailMap(frame: ProbeFrame): (rect: PixelRect) => number {
  const { width, height, data } = frame;
  const sums = new Uint32Array((width + 1) * (height + 1));
  const light = (x: number, y: number) => {
    const i = (y * width + x) * 4;
    return 0.2126 * data[i]! + 0.7152 * data[i + 1]! + 0.0722 * data[i + 2]!;
  };
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const here = light(x, y);
      const isDetail = (x + 1 < width && Math.abs(light(x + 1, y) - here) > DETAIL_STEP) || (y + 1 < height && Math.abs(light(x, y + 1) - here) > DETAIL_STEP);
      sums[(y + 1) * (width + 1) + x + 1] = sums[y * (width + 1) + x + 1]! + sums[(y + 1) * (width + 1) + x]! - sums[y * (width + 1) + x]! + Number(isDetail);
    }
  }
  return (rect) => {
    const clamp = (value: number, max: number) => Math.max(0, Math.min(max, Math.round(value)));
    const [x0, x1] = [clamp(rect.x, width), clamp(rect.x + rect.width, width)];
    const [y0, y1] = [clamp(rect.y, height), clamp(rect.y + rect.height, height)];
    const at = (x: number, y: number) => sums[y * (width + 1) + x]!;
    return x1 <= x0 || y1 <= y0 ? 0 : (at(x1, y1) - at(x0, y1) - at(x1, y0) + at(x0, y0)) / ((x1 - x0) * (y1 - y0));
  };
}

/**
 * Finds texts that lie on what the app shows although a free place is above or below. A backdrop makes such
 * a text readable, but hides the interface the video is about.
 */
async function checkTextOnApp(params: {
  timeline: NormalizedTimeline;
  checkpoints: ProjectedCheckpoint[];
  measureAtTime: (timeSec: number) => MeasuredOverlayPlacement[];
  probe: FrameProbe;
  safeRect: PixelRect;
  issues: CritiqueIssue[];
}): Promise<void> {
  const { timeline, probe, safeRect } = params;
  const { width, height } = timeline.resolution;
  const minBlurPx = 4 * computeReferenceScale(width, height);
  for (const checkpoint of params.checkpoints) {
    if (!checkpoint.screenVisible || checkpoint.effectiveBlurPx >= minBlurPx) continue;
    const shot = timeline.shots[checkpoint.shotIndex]!;
    for (const { overlay, rect } of params.measureAtTime(checkpoint.timeSec)) {
      // Also with allowScreenOverlap: that lets a text lie on the display, not on what is written there.
      if (overlay.kind === "callout" || overlay.kind === "donut_chart") continue;
      if (params.issues.some((issue) => issue.overlayId === overlay.id && (issue.code === "TEXT_COVERS_APP" || issue.code === "TEXT_OVERLAPS_SCREEN" || issue.code === "TEXT_OVERLAPS_FOCUS_RECT"))) continue;
      const screen = checkpoint.screenBbox;
      const covered: PixelRect = { x: Math.max(rect.x, screen.x), y: Math.max(rect.y, screen.y), width: 0, height: 0 };
      covered.width = Math.min(rect.x + rect.width, screen.x + screen.width) - covered.x;
      covered.height = Math.min(rect.y + rect.height, screen.y + screen.height) - covered.y;
      if (covered.width <= 0 || covered.height <= 0 || covered.width * covered.height < 0.25 * rect.width * rect.height) continue;
      const frame = await probe.frameAt(checkpoint.timeSec, shot.id);
      if (typeof frame === "string") continue;
      const detail = detailMap(frame);
      const share = (r: PixelRect) => detail({ x: (r.x * frame.width) / width, y: (r.y * frame.height) / height, width: (r.width * frame.width) / width, height: (r.height * frame.height) / height });
      const here = share(covered);
      if (here < DETAIL_SHARE) continue;
      const gap = 0.02 * height;
      let free: { y: number; share: number } | undefined;
      for (let y = safeRect.y; y + rect.height <= safeRect.y + safeRect.height; y += Math.max(1, Math.round(height / 80))) {
        const there = share({ ...rect, y: y - gap, height: rect.height + 2 * gap });
        if (there <= here / 4 && there < DETAIL_SHARE / 2 && (!free || Math.abs(y - rect.y) < Math.abs(free.y - rect.y))) free = { y, share: there };
      }
      if (!free) continue;
      const move = Math.round(free.y - rect.y);
      // As the layout scales it: by the height in a slot, by the short edge at an anchor.
      const offsetScale = overlay.anchor ? computeReferenceScale(width, height) : height / 1920;
      params.issues.push({
        code: "TEXT_COVERS_APP", severity: "warning", shotId: shot.id, overlayId: overlay.id, timeSec: Number(checkpoint.timeSec.toFixed(2)),
        measuredValue: `${Math.round(here * 100)}% of the pixels behind it are text or drawing`, threshold: `< ${DETAIL_SHARE * 100}%, or no free place`,
        message: `"${overlay.id}" lies on what the app shows in shot "${shot.id}", although the frame has a free place.`,
        fix: { offsetYPx: Math.round(overlay.offsetYPx + move / offsetScale) },
        suggestedFix: `Set offsetYPx to ${Math.round(overlay.offsetYPx + move / offsetScale)} (${Math.abs(move)} px ${move < 0 ? "higher" : "lower"}).${shot.action ? " The camera of a close-up makes room for its text, so it moves as well: check again, once. If the text still covers the app, use other words that need less room, or leave them out where the app says it itself." : ""}`,
      });
    }
  }
}

/** From this share of its area on, a button seems to be on the display. */
const ON_DISPLAY_SHARE = 0.5;

/** A button of the ad that lies on the display looks like one of the app. It is allowed, so allowScreenOverlap does not settle it. */
function checkButtonOnApp(timeline: NormalizedTimeline, checkpoints: ProjectedCheckpoint[], measureAtTime: (timeSec: number) => MeasuredOverlayPlacement[], issues: CritiqueIssue[]): void {
  if (!timeline.overlays.some(({ kind }) => kind === "cta_pill")) return;
  const minBlurPx = 4 * computeReferenceScale(timeline.resolution.width, timeline.resolution.height);
  for (const shot of timeline.shots) {
    const own = checkpoints.filter((c) => c.shotIndex === shot.shotIndex && c.deviceLayerId);
    if (own.length === 0) continue;
    for (const timeSec of contrastMoments(shot, timeline, own)) {
      const nearest = Math.min(...own.map((c) => Math.abs(c.timeSec - timeSec)));
      const screens = own.filter((c) => Math.abs(c.timeSec - timeSec) <= nearest + 1e-6 && c.screenVisible && c.effectiveBlurPx < minBlurPx).map((c) => c.screenBbox);
      for (const { overlay, rect } of measureAtTime(timeSec)) {
        if (overlay.kind !== "cta_pill" || issues.some((issue) => issue.overlayId === overlay.id && issue.shotId === shot.id && (issue.code === "BUTTON_ON_APP" || issue.code === "TEXT_OVERLAPS_SCREEN"))) continue;
        const share = Math.max(0, ...screens.map((s) =>
          (Math.max(0, Math.min(rect.x + rect.width, s.x + s.width) - Math.max(rect.x, s.x)) * Math.max(0, Math.min(rect.y + rect.height, s.y + s.height) - Math.max(rect.y, s.y))) / Math.max(1, rect.width * rect.height)));
        if (share < ON_DISPLAY_SHARE) continue;
        issues.push({
          code: "BUTTON_ON_APP", severity: "warning", shotId: shot.id, overlayId: overlay.id, timeSec: Number(timeSec.toFixed(2)),
          measuredValue: `${Math.round(share * 100)}% of the button lies on the phone display`, threshold: `< ${ON_DISPLAY_SHARE * 100}%`,
          message: `The button "${overlay.id}" lies on the display in shot "${shot.id}", so it looks like a button of the app.`,
          suggestedFix: "Put it above, below or beside the phone, make the phone smaller, or give the call to action a shot without a phone.",
        });
      }
    }
  }
}

function minContrastRatio(overlay: ResolvedOverlay): number {
  return (overlay.kind === "headline" || overlay.kind === "counter") && overlay.fontSizePx >= 48 ? 3.0 : 4.5;
}

/**
 * Runs fast 3D projection + exact Step 3 layout measurement to flag composition, safe-zone,
 * contrast, lighting separation, viewing-angle, and copy-length issues before full MP4 render.
 * Text over a phone or an image is compared with a small rendered frame, about a second each.
 */
export async function critiqueScene(options: CritiqueSceneOptions): Promise<CritiqueReport> {
  const t0 = performance.now();
  forgetContentHashes();
  const { timeline, warnings: actionWarnings } = await applyActions(normalizeScene(options.scene));
  const runtime = resolveRuntimeConfig(options.runtime);
  const safeZone: SafeZonePresetId = options.safeZone ?? timeline.safeZone;
  const projected = await projectSceneCheckpoints(timeline, runtime);
  const checkpoints = projected.filter(point => !point.cropOnly);
  const measurer = await createOverlayMeasurer({
    width: timeline.resolution.width,
    height: timeline.resolution.height,
    overlays: timeline.overlays,
    layoutSafeZone: timeline.safeZone,
  });
  const { obstructedRects: obstructedZones, safeRect } = getSafeZoneRects(safeZone, timeline.resolution.width, timeline.resolution.height);
  const issues: CritiqueIssue[] = actionWarnings.map((warning) => ({
    code: warning.code,
    severity: "warning",
    measuredValue: warning.message,
    threshold: "readable and sharp close-up",
    message: warning.message,
    suggestedFix: "Change action.rect, the frame shape or the recording size as the message says.",
  }));
  for (const issue of findWrongDuration(timeline)) issues.push({ ...issue, severity: "error" });
  for (const issue of (await checkMoments(timeline, options.runtime)).issues) issues.push({ ...issue, severity: "error" });
  for (const issue of await checkStaging(timeline, options.runtime)) issues.push({ ...issue, severity: "warning" });
  for (const { code, severity, shotId, timeSec, measured, limit, message, suggestedFix, emphasisId } of await checkEmphasis(timeline, runtime)) {
    issues.push({ code, severity, shotId, emphasisId, timeSec, measuredValue: measured === undefined ? message : String(measured), threshold: limit === undefined ? "the whole region in view" : String(limit), message, suggestedFix });
  }
  for (const issue of findUnstatedPurpose(timeline)) issues.push({ ...issue, severity: "error" });
  // Without a purpose it is an error already.
  const unlisted = timeline.recordings.length === 0 && timeline.purpose ? timeline.shots.find((shot) => shot.action) : undefined;
  if (unlisted) {
    issues.push({
      code: "RECORDING_NOT_LISTED", severity: "warning", shotId: unlisted.id,
      measuredValue: "no recordings in the scene", threshold: "the recording and its moments in recordings",
      message: `Shot "${unlisted.id}" zooms to a time and place of a recording, but nothing checks that it is still the right one or that its result is shown.`,
      suggestedFix: "List the recording in recordings with its action and result moments, then run moments <scene.json> --confirm.",
    });
  }
  const seen = new Set<string>();
  const aspectRatio = timeline.resolution.width / Math.max(1, timeline.resolution.height);
  const devicesMeta = await listDevices().catch(() => []);
  const bodyLumByDeviceId = new Map<string, number>(devicesMeta.map((m) => [m.deviceId, m.bodyLuminance]));
  checkStaticOverlayCopy(timeline.overlays, issues, seen);
  await checkOverlayFonts(timeline.overlays, issues);
  for (const shot of timeline.shots) checkDeviceBackgroundSeparation(shot, aspectRatio, bodyLumByDeviceId, issues, seen);
  for (const checkpoint of checkpoints) {
    const shot = timeline.shots[checkpoint.shotIndex]!;
    checkShotProjectionRules(shot, checkpoint, runtime.minScreenPx, issues, seen);
    const placements = measurer.measureAtTime(checkpoint.timeSec);
    for (const placement of placements) {
      checkPlacementOverlapAndSafeZone(placement, shot, checkpoint, timeline, obstructedZones, safeZone, issues, seen);
    }
  }
  checkCameraVariety(timeline, checkpoints, issues);
  checkSameFraming(timeline, checkpoints, issues);
  checkFirstPhone(timeline, issues);
  checkFadesBetweenPhones(timeline, checkpoints, issues);
  checkEffectTime(timeline, issues);
  const notes = describeLayout(timeline, checkpoints);
  const probe = createFrameProbe(options, timeline);
  try {
    const measureAtTime = (timeSec: number) => measurer.measureAtTime(timeSec);
    checkButtonOnApp(timeline, checkpoints, measureAtTime, issues);
    await checkTextContrast({ timeline, checkpoints, measureAtTime, probe, issues });
    await checkTextOnApp({ timeline, checkpoints, measureAtTime, probe, safeRect, issues });
  } finally {
    await probe.close();
  }
  const displayRisks = timeline.shots.flatMap(shot => shot.devices.flatMap(device =>
    ([["screen", device.screenSegment], ["cover", device.coverScreenSegment]] as const)
      .filter(([, segment]) => segment && segment.fit !== "safe")
      .map(([display]) => ({
        shotId: shot.id, deviceId: device.deviceId, display,
        message: 'Check the camera opening and rounded corners on a preview. For edge controls use fit "safe" and set padRgb to the app background.',
      }))));
  const reported = new Set<string>();
  for (const point of projected) {
    const device = timeline.shots[point.shotIndex]!.devices.find(d => d.id === point.deviceLayerId);
    if (!device) continue;
    for (const crop of point.displayCrops ?? []) {
      const key = JSON.stringify([point.shotId, device.id, crop.display, crop.edges]);
      if (reported.has(key)) continue;
      reported.add(key);
      displayRisks.push({ shotId: point.shotId, deviceId: device.deviceId,
        display: crop.display === "cover" ? "cover" : "screen",
        message: "Frame " + point.outputFrameIndex + " (" + point.timeSec.toFixed(3) + "s), layer " + device.id +
          ": projected UI bounds exceed " + crop.edges.join(", ") + ". Check required controls in preview. Recenter or pull back unless the crop is intentional." });
    }
  }
  const errorCount = issues.filter((item) => item.severity === "error").length;
  const warningCount = issues.length - errorCount;
  return {
    ok: errorCount === 0,
    schemaVersion: timeline.schemaVersion,
    timing: timingOf(timeline),
    errorCount,
    warningCount,
    issues,
    ...(notes.length > 0 ? { notes } : {}),
    safeZoneChecked: safeZone,
    ...(timeline.schemaVersion === "2.0" && displayRisks.length ? { displayRisks } : {}),
    sampledCheckpoints: checkpoints.length,
    elapsedMs: Number((performance.now() - t0).toFixed(1)),
  };
}
