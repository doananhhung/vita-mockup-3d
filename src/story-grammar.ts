import path from "node:path";
import {
  computeWcagContrastRatio,
  sampleBackgroundLuminanceAndRgb,
} from "./critique.js";
import type { AspectRatioId } from "./guide.js";
import type { LightingPresetId, TypographyPresetId } from "./presets.js";
import {
  normalizeScene,
  type AmbientOrbConfig,
  type AudioConfigV2,
  type BackgroundConfigV2,
  type EdgeScrimConfig,
  type OverlayAnimationId,
  type OverlayButtonShape,
  type OverlaySlotId,
  type SafeZonePresetId,
  type SceneConfigV2Input,
  type ScreenPatchRectConfig,
  type ScreenSegmentConfig,
  type SfxTrackConfig,
  type ShotTransitionConfig,
  type ViewportPlacementConfig,
} from "./schema.js";
import type {
  AppRecommendedPalette,
  DetectedStatusBarArtifact,
  UiRgbTuple,
  UiStoryboardMap,
  UiStoryboardSegment,
  UiUvRect,
} from "./ui-analyzer.js";

type ShotInput = SceneConfigV2Input["shots"][number];
type OverlayInput = NonNullable<SceneConfigV2Input["overlays"]>[number];
type RgbTuple = [number, number, number];

export const STORY_STYLE_IDS = [
  "kinetic_mobility",
  "minimal_swiss",
  "dark_neon_pulse",
  "tactile_loupe",
  "editorial_warm",
] as const;
export type StoryStyleId = (typeof STORY_STYLE_IDS)[number];

export const CAMERA_PACK_IDS = [
  "dynamic_whip",
  "precision_dolly",
  "isometric_editorial",
  "cinema_macro",
] as const;
export type CameraPackId = (typeof CAMERA_PACK_IDS)[number];

export const TEXT_PACK_IDS = [
  "highlight_editorial",
  "split_bold",
  "pointer_annotated",
  "minimal_kinetic",
] as const;
export type TextPackId = (typeof TEXT_PACK_IDS)[number];

export const FX_PACK_IDS = [
  "diagonal_loupe",
  "curtain_beacon",
  "light_trace",
  "whip_clean",
] as const;
export type FxPackId = (typeof FX_PACK_IDS)[number];

export interface StoryGrammarAxisOption<T extends string> {
  id: T;
  displayName: string;
  description: string;
  signaturePrimitives: readonly string[];
}

export interface StoryGrammarCatalog {
  selectionPrinciple: string;
  axes: {
    style: StoryGrammarAxisOption<StoryStyleId>[];
    cameraPack: StoryGrammarAxisOption<CameraPackId>[];
    textPack: StoryGrammarAxisOption<TextPackId>[];
    fxPack: StoryGrammarAxisOption<FxPackId>[];
  };
}

export interface StoryCopyOverrides {
  hookHeadline?: string;
  hookEyebrow?: string;
  hookBadge?: string;
  establishHeadline?: string;
  establishSubheadline?: string;
  hotspotLabel?: string;
  hotspotSubtitle?: string;
  featureHeadline?: string;
  proofHeadline?: string;
  proofSubheadline?: string;
  proofMetricValue?: number;
  proofMetricSuffix?: string;
  proofMetricUnit?: string;
  proofMetricCaption?: string;
  closingHeadline?: string;
}

export type NarrativeArcId =
  | "auto"
  | "hook_demo_proof"
  | "pov_journey"
  | "problem_relief"
  | "editorial_montage"
  | "feature_escalation";

export const NARRATIVE_ARC_IDS: readonly NarrativeArcId[] = [
  "auto",
  "hook_demo_proof",
  "pov_journey",
  "problem_relief",
  "editorial_montage",
  "feature_escalation",
] as const;

export interface ComposeFromAppOptions {
  uiMap: UiStoryboardMap;
  style?: StoryStyleId;
  cameraPack?: CameraPackId;
  textPack?: TextPackId;
  fxPack?: FxPackId;
  diffusionHookPath?: string;
  diffusionHookDurationSec?: number;
  diffusionCutawayPaths?: string[];
  diffusionClosingPath?: string;
  narrativeArc?: NarrativeArcId;
  voiceoverPath?: string;
  bgmPath?: string;
  brand?: string;
  cta?: string;
  logoPath?: string;
  copy?: StoryCopyOverrides;
  aspectRatio?: AspectRatioId;
  fps?: number;
  resolution?: { width: number; height: number };
  safeZone?: SafeZonePresetId;
  deviceId?: string;
}

const ASPECT_RESOLUTIONS: Readonly<Record<AspectRatioId, { width: number; height: number }>> = {
  "9:16": { width: 1080, height: 1920 },
  "4:5": { width: 1080, height: 1350 },
  "1:1": { width: 1080, height: 1080 },
  "16:9": { width: 1920, height: 1080 },
};

const GRAMMAR_CATALOG: StoryGrammarCatalog = {
  selectionPrinciple:
    "Pure orthogonal 4-axis composition directly from measured UI geometry, luminance, palette saturation, and interaction events (zero preset brand templates). Omit any axis in composeFromApp() to select it deterministically via resolveAdaptiveStoryAxes(uiMap).",
  axes: {
    style: [
      {
        id: "kinetic_mobility",
        displayName: "Kinetic Mobility Studio",
        description:
          "Bright studio radial canvas harmonized with app accents, bold campaign type, floating shadows, and dynamic corner orbs.",
        signaturePrimitives: ["studio_bright", "bold_campaign", "radial_gradient", "backgroundOrbs"],
      },
      {
        id: "minimal_swiss",
        displayName: "Minimal Swiss Grid",
        description:
          "Pure architectural off-white solid backdrop, zero ambient clutter, centered keynote display type, and grounded floor shadows.",
        signaturePrimitives: ["soft_editorial", "minimal_keynote", "solid", "floor_shadow"],
      },
      {
        id: "dark_neon_pulse",
        displayName: "Dark Neon Pulse",
        description:
          "High-contrast nocturnal mesh backdrop with dual-color rim separation, luminous orbs, and crisp editorial sans typography.",
        signaturePrimitives: ["dual_color_accent", "editorial_clean", "mesh_gradient", "neon_rim"],
      },
      {
        id: "tactile_loupe",
        displayName: "Tactile Studio Loupe",
        description:
          "Sculpted silver-slate linear gradient with dramatic rim highlights, editorial serif headlines, and precision square CTA geometry.",
        signaturePrimitives: ["dramatic_rim", "editorial_serif", "linear_gradient", "square_cta"],
      },
      {
        id: "editorial_warm",
        displayName: "Editorial Warm Sand",
        description:
          "Sunlit warm sand radial canvas with golden studio key light, editorial serif voice, and restrained amber atmosphere.",
        signaturePrimitives: ["warm_golden", "editorial_serif", "radial_gradient", "warm_orb"],
      },
    ],
    cameraPack: [
      {
        id: "dynamic_whip",
        displayName: "Dynamic Whip & Duo Stack",
        description:
          "High-energy arrival sweep, balanced showcase orbit, multi-device depth stack, and clean pull-back outro.",
        signaturePrimitives: ["whip_orbit_reveal", "orbit_showcase", "parallax_duo_stack", "hero_outro"],
      },
      {
        id: "precision_dolly",
        displayName: "Precision Dolly & Rack DOF",
        description:
          "Measured rise-in, direct hotspot dolly zoom, optical DOF rack-focus settle, and calm floating finish.",
        signaturePrimitives: ["rise_in", "dolly_hotspot_zoom", "tilt_settle", "gentle_float", "blurKeyframes"],
      },
      {
        id: "isometric_editorial",
        displayName: "Isometric Editorial",
        description:
          "Three-quarter studio hero, angled flat-lay sweep over UI lists, asymmetric side dock, and poised reveal.",
        signaturePrimitives: ["hero_three_quarter", "flat_lay_glide", "side_dock", "hero_reveal"],
      },
      {
        id: "cinema_macro",
        displayName: "Cinema Macro Showcase",
        description:
          "Tight close-up framing, specular diagonal macro glass glide, direct hotspot focus zoom, and low-angle hero pitch.",
        signaturePrimitives: ["closeup_hold", "diagonal_macro_glide", "focus_zoom", "low_angle_pitch_reveal"],
      },
    ],
    textPack: [
      {
        id: "highlight_editorial",
        displayName: "Highlight Editorial",
        description:
          "Eyebrow + highlighter ribbon sweep headlines, refined blur-in transitions, editorial subheadlines, and spring CTA.",
        signaturePrimitives: ["eyebrow", "highlight_sweep", "blur_in", "subheadline", "spring_pop"],
      },
      {
        id: "split_bold",
        displayName: "Split Bold Odometer",
        description:
          "Badge callouts, center split-curtain headlines, rolling odometer stat counter, and crisp line-stagger beats.",
        signaturePrimitives: ["badge", "split_curtain", "odometer_roll", "line_stagger", "scale_pop"],
      },
      {
        id: "pointer_annotated",
        displayName: "Pointer Annotated",
        description:
          "Live callout pointers anchored directly onto measured UI hotspots, editorial proof cards, and clean mask/slide reveals.",
        signaturePrimitives: ["callout_pointer", "callout", "mask_reveal", "slide_in"],
      },
      {
        id: "minimal_kinetic",
        displayName: "Minimal Kinetic",
        description:
          "Restrained word-stagger headlines, radial donut proof chart, and character-blur brand endcard.",
        signaturePrimitives: ["word_stagger", "donut_chart", "char_blur_in", "fade_up"],
      },
    ],
    fxPack: [
      {
        id: "diagonal_loupe",
        displayName: "Diagonal Loupe",
        description:
          "Dual-tone diagonal wipe & parallax push cuts paired with an optical lens magnifier and tap ripple on the active hotspot.",
        signaturePrimitives: ["diagonal_wipe", "parallax_push", "lens_magnifier", "tap_ripple"],
      },
      {
        id: "curtain_beacon",
        displayName: "Curtain Beacon",
        description:
          "Horizontal & vertical split-curtain transitions paired with radar pulse beacons and shockwave rings on UI controls.",
        signaturePrimitives: ["split_curtain_h", "split_curtain_v", "pulse_beacon", "shockwave_ring"],
      },
      {
        id: "light_trace",
        displayName: "Light Trace & Popout",
        description:
          "Additive light-sweep & iris transitions paired with glowing multi-hotspot route traces and live perspective UI pop-outs.",
        signaturePrimitives: ["light_sweep", "circle_iris_out", "route_trace", "ui_popout"],
      },
      {
        id: "whip_clean",
        displayName: "Whip Clean",
        description:
          "Fast whip-pan, whip-zoom, and hard studio cuts with minimal screen clutter and a crisp procedural trust emblem.",
        signaturePrimitives: ["whip_pan", "whip_zoom", "cut", "motion_asset"],
      },
    ],
  },
};

export function listStoryGrammars(): StoryGrammarCatalog {
  return structuredClone(GRAMMAR_CATALOG);
}

function rgbRelativeLuminance(rgb: RgbTuple): number {
  const channel = (c: number): number => {
    const s = clamp01(c / 255);
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * channel(rgb[0]) + 0.7152 * channel(rgb[1]) + 0.0722 * channel(rgb[2]);
}

/**
 * Deterministically selects all 4 orthogonal story grammar axes directly from measured
 * UI geometry, luminance, palette saturation, and interaction event distribution.
 */
export function resolveAdaptiveStoryAxes(uiMap: UiStoryboardMap): {
  style: StoryStyleId;
  cameraPack: CameraPackId;
  textPack: TextPackId;
  fxPack: FxPackId;
} {
  const palette = uiMap.recommendedPalette;
  const cleanSegments = uiMap.segments.filter(
    (seg) => !seg.isOsArtifact && seg.eventKind !== "os_chrome_artifact",
  );
  const avgLum =
    cleanSegments.length > 0
      ? cleanSegments.reduce((sum, seg) => sum + seg.avgLuminance, 0) / cleanSegments.length
      : rgbRelativeLuminance(palette.dominantRgb);
  const domRgb: RgbTuple = [
    clampByte(palette.dominantRgb[0]),
    clampByte(palette.dominantRgb[1]),
    clampByte(palette.dominantRgb[2]),
  ];
  const domSat = colorSaturation(domRgb);
  const accentSat = palette.accentPalette.reduce(
    (maxSat, rgb) => Math.max(maxSat, colorSaturation([rgb[0], rgb[1], rgb[2]])),
    domSat,
  );
  const warmDom = domRgb[0] - domRgb[2] >= 18;
  const coolDom = domRgb[2] - domRgb[0] >= 14;

  let modalCount = 0;
  let scrollCount = 0;
  let tapCount = 0;
  let transitionCount = 0;
  let eventCountSeen = 0;
  for (const seg of cleanSegments) {
    for (const ev of seg.events) {
      eventCountSeen += 1;
      if (ev.eventKind === "modal_popup") modalCount += 1;
      else if (ev.eventKind === "scroll_feed") scrollCount += 1;
      else if (ev.eventKind === "tap_control") tapCount += 1;
      else if (ev.eventKind === "screen_transition") transitionCount += 1;
    }
  }
  if (eventCountSeen === 0) {
    for (const seg of cleanSegments) {
      if (seg.eventKind === "modal_popup") modalCount += 1;
      else if (seg.eventKind === "scroll_feed") scrollCount += 1;
      else if (seg.eventKind === "tap_control") tapCount += 1;
      else if (seg.eventKind === "screen_transition") transitionCount += 1;
    }
  }
  const totalEvents = modalCount + scrollCount + tapCount + transitionCount;
  const avgActivity =
    cleanSegments.length > 0
      ? cleanSegments.reduce((sum, seg) => sum + seg.activityScore, 0) / cleanSegments.length
      : 0;

  let style: StoryStyleId;
  if (palette.recommendedTheme === "midnight_dark" || palette.mode === "dark" || avgLum < 0.34) {
    style = "dark_neon_pulse";
  } else if (palette.recommendedTheme === "fintech_ice" || (coolDom && avgLum >= 0.55)) {
    style = "tactile_loupe";
  } else if (warmDom && avgLum >= 0.45) {
    style = "editorial_warm";
  } else if (accentSat >= 0.45 || domSat >= 0.3) {
    style = "kinetic_mobility";
  } else {
    style = "minimal_swiss";
  }

  let cameraPack: CameraPackId;
  if (modalCount >= 2 || (modalCount > 0 && modalCount >= scrollCount && modalCount >= tapCount)) {
    cameraPack = "cinema_macro";
  } else if (scrollCount >= 2 || (scrollCount > 0 && scrollCount > tapCount)) {
    cameraPack = "isometric_editorial";
  } else if (tapCount >= 3 || avgActivity >= 0.52) {
    cameraPack = "dynamic_whip";
  } else {
    cameraPack = "precision_dolly";
  }

  let textPack: TextPackId;
  if (tapCount >= 2 && modalCount >= 1) {
    textPack = "pointer_annotated";
  } else if (palette.recommendedTheme === "midnight_dark" || avgLum < 0.34 || totalEvents >= 6) {
    textPack = "split_bold";
  } else if (scrollCount > tapCount || accentSat < 0.25) {
    textPack = "minimal_kinetic";
  } else {
    textPack = "highlight_editorial";
  }

  let fxPack: FxPackId;
  if (style === "dark_neon_pulse" || transitionCount >= 2) {
    fxPack = "light_trace";
  } else if (modalCount > 0 && tapCount > 0) {
    fxPack = "diagonal_loupe";
  } else if (scrollCount > 0) {
    fxPack = "curtain_beacon";
  } else {
    fxPack = "whip_clean";
  }

  return { style, cameraPack, textPack, fxPack };
}

// ---------------------------------------------------------------------------
// Color & WCAG AA Brand Contrast Protection Helpers
// ---------------------------------------------------------------------------

function clampByte(v: number): number {
  return Math.max(0, Math.min(255, Math.round(v)));
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function round4(v: number): number {
  return Number(v.toFixed(4));
}

function round3(v: number): number {
  return Number(v.toFixed(3));
}

function tintRgb(base: RgbTuple, tint: RgbTuple, weight: number): RgbTuple {
  const w = clamp01(weight);
  return [
    clampByte(base[0] + (tint[0] - base[0]) * w),
    clampByte(base[1] + (tint[1] - base[1]) * w),
    clampByte(base[2] + (tint[2] - base[2]) * w),
  ];
}

function colorSaturation(rgb: RgbTuple): number {
  const maxC = Math.max(rgb[0], rgb[1], rgb[2]);
  const minC = Math.min(rgb[0], rgb[1], rgb[2]);
  return maxC > 0 ? (maxC - minC) / maxC : 0;
}

function rgbDist(a: RgbTuple, b: RgbTuple): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

function extractHarmonizedAccents(palette: AppRecommendedPalette): {
  primary: RgbTuple;
  secondary: RgbTuple;
} {
  const candidates: RgbTuple[] = palette.accentPalette
    .filter((c): c is UiRgbTuple => Array.isArray(c) && c.length === 3)
    .map((c) => [clampByte(c[0]), clampByte(c[1]), clampByte(c[2])] as RgbTuple)
    .filter((c) => colorSaturation(c) >= 0.18);

  const primary: RgbTuple = candidates[0] ?? [14, 165, 233];
  const secondaryCandidate =
    candidates.find((c, idx) => idx > 0 && rgbDist(c, primary) >= 65) ??
    candidates[1] ??
    tintRgb([37, 99, 235], primary, 0.25);

  return { primary, secondary: secondaryCandidate };
}

function pickContrastingInk(bgRgb: RgbTuple): RgbTuple {
  const darkInk: RgbTuple = [12, 16, 26];
  const lightInk: RgbTuple = [248, 250, 252];
  return computeWcagContrastRatio(darkInk, bgRgb) >= computeWcagContrastRatio(lightInk, bgRgb)
    ? darkInk
    : lightInk;
}

function ensureWcagContrast(fgRgb: RgbTuple, bgRgb: RgbTuple, minRatio: number): RgbTuple {
  if (computeWcagContrastRatio(fgRgb, bgRgb) >= minRatio) {
    return [...fgRgb];
  }
  const target = pickContrastingInk(bgRgb);
  for (let step = 1; step <= 20; step++) {
    const candidate = tintRgb(fgRgb, target, step / 20);
    if (computeWcagContrastRatio(candidate, bgRgb) >= minRatio) {
      return candidate;
    }
  }
  return target;
}

function estimateBgAtPoint(
  bg: BackgroundConfigV2,
  orbs: readonly AmbientOrbConfig[],
  scrims: readonly EdgeScrimConfig[],
  normX: number,
  normY: number,
  aspectRatio: number,
): RgbTuple {
  const sampled = sampleBackgroundLuminanceAndRgb(bg, normX, normY, orbs, aspectRatio, 0);
  let cur: RgbTuple = sampled ? [...sampled.rgb] : [20, 26, 38];
  for (const scrim of scrims) {
    if (scrim.position === "top" && normY <= scrim.heightRatio) {
      const alpha = scrim.opacity * (1 - normY / scrim.heightRatio);
      cur = tintRgb(cur, scrim.colorRgb, alpha);
    } else if (scrim.position === "bottom" && normY >= 1 - scrim.heightRatio) {
      const alpha = scrim.opacity * (1 - (1 - normY) / scrim.heightRatio);
      cur = tintRgb(cur, scrim.colorRgb, alpha);
    }
  }
  return cur;
}

interface ResolvedStyleTokens {
  id: StoryStyleId;
  lightingPreset: LightingPresetId;
  typographyPreset: TypographyPresetId;
  background: BackgroundConfigV2;
  metricBackground: BackgroundConfigV2;
  backgroundOrbs: AmbientOrbConfig[];
  edgeScrims: EdgeScrimConfig[];
  shadow: { mode: "floating" | "floor" | "none"; opacity: number };
  buttonShape: OverlayButtonShape;
  primaryAccent: RgbTuple;
  secondaryAccent: RgbTuple;
  inkRgb: RgbTuple;
  mutedRgb: RgbTuple;
  accentInkRgb: RgbTuple;
  metricInkRgb: RgbTuple;
  metricMutedRgb: RgbTuple;
  metricAccentInkRgb: RgbTuple;
  highlightFillRgb: RgbTuple;
  highlightTextRgb: RgbTuple;
  ctaFillRgb: RgbTuple;
  ctaTextRgb: RgbTuple;
  calloutCardFillRgb: RgbTuple;
  calloutTitleRgb: RgbTuple;
  calloutSubtitleRgb: RgbTuple;
  calloutLineRgb: RgbTuple;
  fxPrimaryRgb: RgbTuple;
  fxSecondaryRgb: RgbTuple;
}

function buildStyleTokens(
  style: StoryStyleId,
  palette: AppRecommendedPalette,
  aspectRatio: number,
): ResolvedStyleTokens {
  const { primary, secondary } = extractHarmonizedAccents(palette);

  let lightingPreset: LightingPresetId;
  let typographyPreset: TypographyPresetId;
  let background: BackgroundConfigV2;
  let metricBackground: BackgroundConfigV2;
  let backgroundOrbs: AmbientOrbConfig[];
  let edgeScrims: EdgeScrimConfig[];
  let shadow: { mode: "floating" | "floor" | "none"; opacity: number };
  let buttonShape: OverlayButtonShape;
  let rawInk: RgbTuple;
  let rawMuted: RgbTuple;
  let rawMetricInk: RgbTuple;
  let rawMetricMuted: RgbTuple;
  let rawCtaFill: RgbTuple;
  let calloutCardFillRgb: RgbTuple;
  let calloutLineRgb: RgbTuple;

  switch (style) {
    case "kinetic_mobility": {
      lightingPreset = "studio_bright";
      typographyPreset = "bold_campaign";
      const inner = tintRgb([252, 254, 255], primary, 0.05);
      const outer = tintRgb([220, 232, 240], primary, 0.14);
      background = {
        type: "radial_gradient",
        innerRgb: inner,
        outerRgb: outer,
        centerX: 0.5,
        centerY: 0.58,
        radius: 0.88,
      };
      metricBackground = {
        type: "radial_gradient",
        innerRgb: tintRgb([238, 248, 250], primary, 0.14),
        outerRgb: tintRgb([214, 232, 240], secondary, 0.16),
        centerX: 0.5,
        centerY: 0.5,
        radius: 0.9,
      };
      backgroundOrbs = [
        { colorRgb: primary, opacity: 0.14, centerX: 0.14, centerY: 0.12, radius: 0.36, driftX: 0.015, driftY: 0.012 },
        { colorRgb: secondary, opacity: 0.12, centerX: 0.86, centerY: 0.84, radius: 0.4, driftX: -0.015, driftY: 0.012 },
      ];
      edgeScrims = [];
      shadow = { mode: "floating", opacity: 0.44 };
      buttonShape = "pill";
      rawInk = [11, 17, 28];
      rawMuted = [50, 64, 84];
      rawMetricInk = [11, 17, 28];
      rawMetricMuted = [46, 60, 78];
      rawCtaFill = ensureWcagContrast(tintRgb(primary, [8, 24, 38], 0.52), outer, 4.6);
      calloutCardFillRgb = [255, 255, 255];
      calloutLineRgb = ensureWcagContrast(primary, outer, 4.6);
      break;
    }

    case "minimal_swiss": {
      lightingPreset = "soft_editorial";
      typographyPreset = "minimal_keynote";
      const solidBg = tintRgb([245, 246, 248], primary, 0.03);
      background = { type: "solid", rgb: solidBg };
      metricBackground = { type: "solid", rgb: [236, 239, 244] };
      backgroundOrbs = [];
      edgeScrims = [];
      shadow = { mode: "floor", opacity: 0.34 };
      buttonShape = "square";
      rawInk = [14, 16, 20];
      rawMuted = [62, 70, 82];
      rawMetricInk = [14, 16, 20];
      rawMetricMuted = [56, 64, 76];
      rawCtaFill = [14, 16, 20];
      calloutCardFillRgb = [253, 254, 255];
      calloutLineRgb = [24, 30, 40];
      break;
    }

    case "dark_neon_pulse": {
      lightingPreset = "dual_color_accent";
      typographyPreset = "editorial_clean";
      // Keep base luminance safely >= 0.055 around device center so Black Titanium separates cleanly with dual rim.
      background = {
        type: "mesh_gradient",
        topLeftRgb: tintRgb([46, 62, 96], primary, 0.2),
        topRightRgb: tintRgb([54, 52, 102], secondary, 0.2),
        bottomLeftRgb: tintRgb([40, 68, 98], primary, 0.18),
        bottomRightRgb: tintRgb([48, 56, 92], secondary, 0.18),
      };
      metricBackground = {
        type: "mesh_gradient",
        topLeftRgb: tintRgb([32, 46, 78], primary, 0.18),
        topRightRgb: tintRgb([42, 38, 82], secondary, 0.2),
        bottomLeftRgb: tintRgb([24, 52, 76], primary, 0.16),
        bottomRightRgb: tintRgb([34, 42, 72], secondary, 0.16),
      };
      backgroundOrbs = [
        { colorRgb: primary, opacity: 0.14, centerX: 0.16, centerY: 0.18, radius: 0.42, driftX: 0.018, driftY: 0.012 },
        { colorRgb: secondary, opacity: 0.13, centerX: 0.84, centerY: 0.8, radius: 0.44, driftX: -0.018, driftY: 0.012 },
      ];
      edgeScrims = [{ position: "top", colorRgb: [16, 22, 38], opacity: 0.42, heightRatio: 0.26 }];
      shadow = { mode: "floating", opacity: 0.54 };
      buttonShape = "pill";
      rawInk = [248, 251, 255];
      rawMuted = [204, 218, 236];
      rawMetricInk = [248, 251, 255];
      rawMetricMuted = [198, 214, 234];
      rawCtaFill = ensureWcagContrast(tintRgb(primary, [255, 255, 255], 0.3), [28, 38, 64], 4.6);
      calloutCardFillRgb = [18, 26, 44];
      calloutLineRgb = [232, 244, 255];
      break;
    }

    case "tactile_loupe": {
      lightingPreset = "dramatic_rim";
      typographyPreset = "editorial_serif";
      const topRgb = tintRgb([236, 241, 246], primary, 0.07);
      const bottomRgb = tintRgb([204, 215, 228], secondary, 0.1);
      background = {
        type: "linear_gradient",
        topRgb,
        bottomRgb,
      };
      metricBackground = {
        type: "linear_gradient",
        topRgb: tintRgb([232, 238, 245], primary, 0.1),
        bottomRgb: tintRgb([206, 218, 232], secondary, 0.12),
      };
      backgroundOrbs = [
        { colorRgb: primary, opacity: 0.1, centerX: 0.82, centerY: 0.22, radius: 0.4, driftX: -0.01, driftY: 0.01 },
      ];
      edgeScrims = [];
      shadow = { mode: "floating", opacity: 0.48 };
      buttonShape = "square";
      rawInk = [14, 20, 32];
      rawMuted = [46, 56, 72];
      rawMetricInk = [14, 20, 32];
      rawMetricMuted = [44, 54, 70];
      rawCtaFill = [18, 26, 40];
      calloutCardFillRgb = [250, 252, 255];
      calloutLineRgb = [20, 30, 48];
      break;
    }

    case "editorial_warm": {
      lightingPreset = "warm_golden";
      typographyPreset = "editorial_serif";
      const inner = tintRgb([252, 246, 236], primary, 0.04);
      const outer = tintRgb([226, 214, 198], secondary, 0.07);
      background = {
        type: "radial_gradient",
        innerRgb: inner,
        outerRgb: outer,
        centerX: 0.5,
        centerY: 0.56,
        radius: 0.86,
      };
      metricBackground = {
        type: "radial_gradient",
        innerRgb: [248, 240, 226],
        outerRgb: [224, 210, 192],
        centerX: 0.5,
        centerY: 0.5,
        radius: 0.88,
      };
      backgroundOrbs = [
        { colorRgb: [245, 185, 92], opacity: 0.11, centerX: 0.2, centerY: 0.16, radius: 0.42, driftX: 0.012, driftY: 0.01 },
      ];
      edgeScrims = [];
      shadow = { mode: "floor", opacity: 0.38 };
      buttonShape = "pill";
      rawInk = [28, 20, 14];
      rawMuted = [74, 58, 46];
      rawMetricInk = [28, 20, 14];
      rawMetricMuted = [72, 56, 44];
      rawCtaFill = [32, 22, 16];
      calloutCardFillRgb = [254, 250, 244];
      calloutLineRgb = [52, 34, 22];
      break;
    }
  }

  // Verify contrast against worst-case sampled regions (top_safe, center, left_col)
  const bgTop = estimateBgAtPoint(background, backgroundOrbs, edgeScrims, 0.5, 0.16, aspectRatio);
  const bgCenter = estimateBgAtPoint(background, backgroundOrbs, edgeScrims, 0.5, 0.5, aspectRatio);
  const bgMetric = estimateBgAtPoint(metricBackground, [], edgeScrims, 0.5, 0.5, aspectRatio);

  const inkRgb = ensureWcagContrast(ensureWcagContrast(rawInk, bgTop, 5.2), bgCenter, 5.2);
  const mutedRgb = ensureWcagContrast(ensureWcagContrast(rawMuted, bgTop, 4.8), bgCenter, 4.8);
  const accentInkRgb = ensureWcagContrast(ensureWcagContrast(primary, bgTop, 4.8), bgCenter, 4.8);

  const metricInkRgb = ensureWcagContrast(rawMetricInk, bgMetric, 5.2);
  const metricMutedRgb = ensureWcagContrast(rawMetricMuted, bgMetric, 4.8);
  const metricAccentInkRgb = ensureWcagContrast(primary, bgMetric, 4.8);

  const highlightFillRgb: RgbTuple =
    style === "dark_neon_pulse" ? tintRgb(primary, [255, 255, 255], 0.18) : primary;
  const highlightTextRgb = ensureWcagContrast(pickContrastingInk(highlightFillRgb), highlightFillRgb, 5.0);

  const ctaFillRgb: RgbTuple = rawCtaFill;
  const ctaTextRgb = ensureWcagContrast(pickContrastingInk(ctaFillRgb), ctaFillRgb, 5.2);

  const calloutTitleRgb = ensureWcagContrast(pickContrastingInk(calloutCardFillRgb), calloutCardFillRgb, 6.0);
  const calloutSubtitleRgb = ensureWcagContrast(
    tintRgb(calloutTitleRgb, calloutCardFillRgb, 0.25),
    calloutCardFillRgb,
    4.8,
  );

  const fxPrimaryRgb: RgbTuple =
    style === "dark_neon_pulse" ? tintRgb(primary, [255, 255, 255], 0.22) : primary;
  const fxSecondaryRgb: RgbTuple =
    style === "dark_neon_pulse" ? tintRgb(secondary, [255, 255, 255], 0.28) : secondary;

  return {
    id: style,
    lightingPreset,
    typographyPreset,
    background,
    metricBackground,
    backgroundOrbs,
    edgeScrims,
    shadow,
    buttonShape,
    primaryAccent: primary,
    secondaryAccent: secondary,
    inkRgb,
    mutedRgb,
    accentInkRgb,
    metricInkRgb,
    metricMutedRgb,
    metricAccentInkRgb,
    highlightFillRgb,
    highlightTextRgb,
    ctaFillRgb,
    ctaTextRgb,
    calloutCardFillRgb,
    calloutTitleRgb,
    calloutSubtitleRgb,
    calloutLineRgb,
    fxPrimaryRgb,
    fxSecondaryRgb,
  };
}

// ---------------------------------------------------------------------------
// Data-Driven UI Segment Selection, Clean Trim & Hotspot Extraction
// ---------------------------------------------------------------------------

interface SelectedNarrativeBeats {
  establish: UiStoryboardSegment;
  interaction: UiStoryboardSegment;
  hero: UiStoryboardSegment;
  closing: UiStoryboardSegment;
  establishHotspot: UiUvRect;
  interactionHotspot: UiUvRect;
  heroHotspot: UiUvRect;
  closingHotspot: UiUvRect;
  routeWaypointsUv: Array<[number, number]>;
  statusBarPatches: ScreenPatchRectConfig[];
}

function buildStatusBarPatches(artifacts: readonly DetectedStatusBarArtifact[]): ScreenPatchRectConfig[] {
  const patches: ScreenPatchRectConfig[] = [];
  for (const art of artifacts) {
    const [u0, v0, w0, h0] = art.uvRect;
    const padU = 0.012;
    const padV = 0.008;
    const u = clamp01(u0 - padU);
    const v = clamp01(v0 - padV);
    const u1 = clamp01(u0 + w0 + padU);
    const v1 = Math.min(0.08, clamp01(v0 + h0 + padV));
    const w = Math.max(0.01, Math.min(1 - u, u1 - u));
    const h = Math.max(0.008, Math.min(1 - v, v1 - v));
    patches.push({
      u: round4(u),
      v: round4(v),
      w: round4(w),
      h: round4(h),
      mode: "edge_sample",
      featherPx: 2,
    });
  }
  return patches;
}

function normalizeHotspotRect(rect: UiUvRect): UiUvRect {
  const rawU = clamp01(rect[0]);
  const rawV = Math.max(0.08, clamp01(rect[1]));
  const rawU1 = clamp01(rect[0] + rect[2]);
  const rawV1 = Math.min(0.95, clamp01(rect[1] + rect[3]));
  let w = Math.max(0.14, Math.min(0.84, rawU1 - rawU));
  let h = Math.max(0.10, Math.min(0.56, rawV1 - rawV));
  const cx = clamp01((rawU + rawU1) * 0.5);
  const cy = Math.max(0.14, Math.min(0.88, (rawV + rawV1) * 0.5));
  let u = cx - w * 0.5;
  let v = cy - h * 0.5;
  if (u < 0.04) u = 0.04;
  if (v < 0.08) v = 0.08;
  if (u + w > 0.96) u = Math.max(0.04, 0.96 - w);
  if (v + h > 0.94) v = Math.max(0.08, 0.94 - h);
  w = Math.min(w, 0.96 - u);
  h = Math.min(h, 0.94 - v);
  return [round4(u), round4(v), round4(w), round4(h)];
}

function resolveSegmentHotspotUv(seg: UiStoryboardSegment): UiUvRect {
  const localizedEvents = seg.events
    .filter((ev) => ev.eventKind === "tap_control" || ev.eventKind === "modal_popup")
    .map((ev) => ({
      rect: ev.hotspotUvRect,
      area: ev.hotspotUvRect[2] * ev.hotspotUvRect[3],
      score: ev.confidence * (ev.eventKind === "tap_control" ? 1.2 : 1.0),
    }))
    .filter((item) => item.area >= 0.004 && item.area <= 0.65)
    .sort((a, b) => {
      const aTight = a.area <= 0.35 ? 1 : 0;
      const bTight = b.area <= 0.35 ? 1 : 0;
      if (aTight !== bTight) return bTight - aTight;
      return b.score - a.score;
    });

  if (seg.hotspotUvRect) {
    const segArea = seg.hotspotUvRect[2] * seg.hotspotUvRect[3];
    if (segArea <= 0.55) {
      return normalizeHotspotRect(seg.hotspotUvRect);
    }
    if (localizedEvents[0]) {
      return normalizeHotspotRect(localizedEvents[0].rect);
    }
    return normalizeHotspotRect(seg.hotspotUvRect);
  }
  if (localizedEvents[0]) {
    return normalizeHotspotRect(localizedEvents[0].rect);
  }
  return normalizeHotspotRect(seg.recommendedFocusUvRect);
}

function hotspotCenterUv(rect: UiUvRect): [number, number] {
  return [
    round4(Math.max(0.10, Math.min(0.90, rect[0] + rect[2] * 0.5))),
    round4(Math.max(0.12, Math.min(0.90, rect[1] + rect[3] * 0.5))),
  ];
}

function selectNarrativeBeats(uiMap: UiStoryboardMap): SelectedNarrativeBeats {
  const cleanSegments: UiStoryboardSegment[] = uiMap.segments
    .filter(
      (seg) =>
        !seg.isOsArtifact &&
        seg.eventKind !== "os_chrome_artifact" &&
        seg.startSec < uiMap.cleanEndSec - 0.05,
    )
    .map((seg) => {
      const startSec = Math.max(uiMap.cleanStartSec, seg.startSec);
      const endSec = Math.min(uiMap.cleanEndSec, seg.endSec);
      const durationSec = Math.max(0, round3(endSec - startSec));
      return {
        ...seg,
        startSec: round3(startSec),
        endSec: round3(endSec),
        durationSec,
        midSec: round3((startSec + endSec) * 0.5),
      };
    })
    .filter((seg) => seg.durationSec >= 0.15);

  if (cleanSegments.length === 0) {
    throw new Error(
      `UiStoryboardMap contains no clean non-OS segments within [${uiMap.cleanStartSec}, ${uiMap.cleanEndSec}]s.`,
    );
  }

  // 1. Hero beat: use analyzer's heroSegmentIndex if clean, else highest-activity modal/tap segment
  const hero =
    cleanSegments.find((s) => s.index === uiMap.heroSegmentIndex) ??
    [...cleanSegments].sort((a, b) => {
      const bonusA = a.eventKind === "modal_popup" ? 0.25 : 0;
      const bonusB = b.eventKind === "modal_popup" ? 0.25 : 0;
      return b.activityScore + bonusB - (a.activityScore + bonusA);
    })[0]!;

  // 2. Establish beat: early clean segment (first 40% of timeline) distinct from hero when available
  const earlyPool = cleanSegments.filter(
    (s) => s.index !== hero.index && s.startSec <= uiMap.cleanStartSec + (uiMap.cleanEndSec - uiMap.cleanStartSec) * 0.42,
  );
  const establishCandidates = earlyPool.length > 0 ? earlyPool : cleanSegments.filter((s) => s.index !== hero.index);
  const establish =
    [...establishCandidates].sort((a, b) => {
      const durBonusA = a.durationSec >= 1.2 ? 0.2 : 0;
      const durBonusB = b.durationSec >= 1.2 ? 0.2 : 0;
      return b.activityScore + durBonusB - (a.activityScore + durBonusA);
    })[0] ?? hero;

  // 3. Localized interaction beat: tight hotspot tap_control distinct from hero & establish
  const remainingForInteraction = cleanSegments.filter(
    (s) => s.index !== hero.index && s.index !== establish.index,
  );
  const interactionPool = remainingForInteraction.length > 0 ? remainingForInteraction : cleanSegments;
  const interaction = [...interactionPool].sort((a, b) => {
    const scoreSeg = (seg: UiStoryboardSegment): number => {
      const hs = seg.hotspotUvRect ?? seg.recommendedFocusUvRect;
      const area = hs[2] * hs[3];
      const tightBonus = area >= 0.01 && area <= 0.35 ? 0.55 : area <= 0.55 ? 0.25 : 0;
      const tapBonus = seg.eventKind === "tap_control" ? 0.35 : 0;
      const durBonus = Math.min(0.25, seg.durationSec * 0.06);
      return tightBonus + tapBonus + durBonus + seg.activityScore * 0.4;
    };
    return scoreSeg(b) - scoreSeg(a);
  })[0]!;

  // 4. Closing flow beat: distinct later clean segment (preferring scroll_feed or late active tap)
  const usedIds = new Set<number>([hero.index, establish.index, interaction.index]);
  const unused = cleanSegments.filter((s) => !usedIds.has(s.index));
  const closingPool = unused.length > 0 ? unused : cleanSegments;
  const closing = [...closingPool].sort((a, b) => {
    const scoreClose = (seg: UiStoryboardSegment): number => {
      const scrollBonus = seg.eventKind === "scroll_feed" ? 0.25 : 0;
      const lateBonus = (seg.startSec / Math.max(1, uiMap.cleanEndSec)) * 0.35;
      const durBonus = Math.min(0.3, seg.durationSec * 0.08);
      return scrollBonus + lateBonus + durBonus + seg.activityScore * 0.3;
    };
    return scoreClose(b) - scoreClose(a);
  })[0]!;

  const establishHotspot = resolveSegmentHotspotUv(establish);
  const interactionHotspot = resolveSegmentHotspotUv(interaction);
  const heroHotspot = resolveSegmentHotspotUv(hero);
  const closingHotspot = resolveSegmentHotspotUv(closing);

  // Build route waypoints from measured distinct segment hotspots
  const rawCenters: Array<[number, number]> = [
    hotspotCenterUv(establishHotspot),
    hotspotCenterUv(interactionHotspot),
    hotspotCenterUv(heroHotspot),
    hotspotCenterUv(closingHotspot),
  ];
  const dedupWaypoints: Array<[number, number]> = [];
  for (const pt of rawCenters) {
    const prev = dedupWaypoints[dedupWaypoints.length - 1];
    if (!prev || Math.hypot(pt[0] - prev[0], pt[1] - prev[1]) >= 0.08) {
      dedupWaypoints.push(pt);
    }
  }
  if (dedupWaypoints.length < 2) {
    const base = dedupWaypoints[0] ?? [0.5, 0.5];
    dedupWaypoints.push([
      round4(base[0] < 0.5 ? Math.min(0.84, base[0] + 0.24) : Math.max(0.16, base[0] - 0.24)),
      round4(base[1] < 0.5 ? Math.min(0.82, base[1] + 0.22) : Math.max(0.18, base[1] - 0.22)),
    ]);
  }

  return {
    establish,
    interaction,
    hero,
    closing,
    establishHotspot,
    interactionHotspot,
    heroHotspot,
    closingHotspot,
    routeWaypointsUv: dedupWaypoints,
    statusBarPatches: buildStatusBarPatches(uiMap.detectedStatusBarArtifacts),
  };
}

function buildClampedScreenSegment(
  seg: UiStoryboardSegment,
  targetDurationSec: number,
  uiMap: UiStoryboardMap,
): ScreenSegmentConfig {
  const clipPath = path.resolve(uiMap.media.path);
  const cleanMin = Math.max(0, uiMap.cleanStartSec);
  const cleanMax = Math.max(cleanMin + 0.1, uiMap.cleanEndSec);

  const segStart = Math.max(cleanMin, seg.startSec);
  const segEnd = Math.min(cleanMax, seg.endSec);
  const segSpan = Math.max(0.1, segEnd - segStart);

  // Anchor playback window around peak interaction event when segment is wider than target duration.
  const keyEvent =
    seg.events.find((e) => e.eventKind === "tap_control" || e.eventKind === "modal_popup") ??
    seg.events[0];
  const anchorSec = keyEvent
    ? Math.max(segStart, Math.min(segEnd, keyEvent.startSec))
    : (segStart + segEnd) * 0.5;

  let startSec: number;
  let endSec: number;

  if (segSpan >= targetDurationSec) {
    startSec = Math.max(segStart, Math.min(segEnd - targetDurationSec, anchorSec - targetDurationSec * 0.35));
    endSec = Math.min(segEnd, startSec + targetDurationSec);
  } else {
    startSec = segStart;
    endSec = Math.min(cleanMax, Math.max(segEnd, startSec + Math.min(targetDurationSec, cleanMax - startSec)));
  }

  // Absolute guardrail: never exceed uiMap.cleanEndSec (exposes zero OS Control Center frames).
  endSec = Math.min(cleanMax, endSec);
  startSec = Math.max(cleanMin, Math.min(startSec, Math.max(cleanMin, endSec - 0.1)));

  return {
    path: clipPath,
    startSec: round3(startSec),
    endSec: round3(endSec),
    playbackRate: 1.0,
    holdEndFrame: true,
    keepAudio: false,
  };
}

// ---------------------------------------------------------------------------
// Axis 4: Transitions & Micro-FX Builders
// ---------------------------------------------------------------------------

function buildTransitionForBeat(
  fxPack: FxPackId,
  beatIndex: number,
  tokens: ResolvedStyleTokens,
  isCompact: boolean,
): ShotTransitionConfig {
  switch (fxPack) {
    case "diagonal_loupe":
      return beatIndex % 2 === 0
        ? {
            type: "diagonal_wipe",
            durationSec: 0.34,
            angleDeg: 24,
            bandWidthPx: isCompact ? 18 : 44,
            colorRgb: [...tokens.fxPrimaryRgb],
            accentRgb: [...tokens.fxSecondaryRgb],
            direction: "left",
          }
        : {
            type: "parallax_push",
            durationSec: 0.34,
            direction: beatIndex === 3 ? "up" : "left",
            recedeDim: 0.34,
            recedeScaleDelta: 0.07,
          };

    case "curtain_beacon":
      return beatIndex % 2 === 0
        ? {
            type: "split_curtain_h",
            durationSec: 0.34,
            seamWidthPx: isCompact ? 3 : 6,
            seamRgb: [...tokens.fxPrimaryRgb],
          }
        : {
            type: "split_curtain_v",
            durationSec: 0.34,
            seamWidthPx: isCompact ? 3 : 6,
            seamRgb: [...tokens.fxSecondaryRgb],
          };

    case "light_trace":
      return beatIndex % 2 === 0
        ? {
            type: "light_sweep",
            durationSec: 0.36,
            angleDeg: 18,
            lightColorRgb: [...tokens.fxPrimaryRgb],
            accentRgb: [255, 255, 255],
            intensity: 0.9,
          }
        : {
            type: "circle_iris_out",
            durationSec: 0.36,
            colorRgb: [...tokens.fxPrimaryRgb],
            accentRgb: [...tokens.fxSecondaryRgb],
            centerX: 0.5,
            centerY: 0.54,
          };

    case "whip_clean":
      if (beatIndex === 1 || beatIndex === 4) {
        return { type: "whip_pan", durationSec: 0.28, direction: beatIndex === 1 ? "left" : "right" };
      }
      if (beatIndex === 2 || beatIndex === 5) {
        return { type: "whip_zoom", durationSec: 0.28 };
      }
      return { type: "cut" };
  }
}

function buildFxOverlays(params: {
  fxPack: FxPackId;
  tokens: ResolvedStyleTokens;
  beats: SelectedNarrativeBeats;
  isVertical: boolean;
  hotspotShotId: string;
  closingShotId: string;
  proofShotId: string;
}): OverlayInput[] {
  const { fxPack, tokens, beats, isVertical, hotspotShotId, closingShotId, proofShotId } = params;
  const interactionCenter = hotspotCenterUv(beats.interactionHotspot);
  const closingCenter = hotspotCenterUv(beats.closingHotspot);
  const loupeAnchor = isVertical
    ? { xRatio: interactionCenter[0] < 0.5 ? 0.74 : 0.26, yRatio: 0.22 }
    : { xRatio: 0.26, yRatio: 0.5 };

  switch (fxPack) {
    case "diagonal_loupe":
      return [
        {
          id: "fx-loupe-hotspot",
          kind: "lens_magnifier",
          shotId: hotspotShotId,
          enterAnimation: "none",
          exitAnimation: "none",
          enterDurationSec: 0.42,
          lensMagnifier: {
            sourceUvRect: [...beats.interactionHotspot],
            anchor: loupeAnchor,
            radiusPx: 106,
            zoomFactor: 2.0,
            shape: "circle",
            rimColorRgb: [255, 255, 255],
            accentRgb: [...tokens.fxPrimaryRgb],
            dropShadow: true,
            showConnector: true,
            connectorColorRgb: [...tokens.fxPrimaryRgb],
          },
        },
        {
          id: "fx-tap-hotspot",
          kind: "tap_ripple",
          shotId: hotspotShotId,
          screenUv: interactionCenter,
          colorRgb: [...tokens.fxPrimaryRgb],
          enterAnimation: "none",
          exitAnimation: "none",
          tapRipple: {
            radiusPx: 72,
            colorRgb: [...tokens.fxPrimaryRgb],
            ringCount: 2,
            opacity: 0.9,
          },
        },
      ];

    case "curtain_beacon":
      return [
        {
          id: "fx-beacon-hotspot",
          kind: "pulse_beacon",
          shotId: hotspotShotId,
          screenUv: interactionCenter,
          colorRgb: [...tokens.fxPrimaryRgb],
          enterAnimation: "none",
          exitAnimation: "none",
          pulseBeacon: {
            coreRadiusPx: 10,
            maxRadiusPx: 70,
            ringCount: 3,
            colorRgb: [...tokens.fxPrimaryRgb],
            coreColorRgb: [255, 255, 255],
            softGlow: true,
            glowBlurPx: 16,
            opacity: 0.95,
          },
        },
        {
          id: "fx-shockwave-closing",
          kind: "shockwave_ring",
          shotId: closingShotId,
          screenUv: closingCenter,
          colorRgb: [...tokens.fxSecondaryRgb],
          enterAnimation: "none",
          exitAnimation: "none",
          shockwave: {
            startRadiusPx: 16,
            endRadiusPx: 150,
            colorRgb: [...tokens.fxSecondaryRgb],
            ringCount: 2,
            lineWidthPx: 4,
            glowBlurPx: 14,
            opacity: 0.9,
          },
        },
      ];

    case "light_trace":
      return [
        {
          id: "fx-route-trace",
          kind: "route_trace",
          shotId: hotspotShotId,
          colorRgb: [...tokens.fxPrimaryRgb],
          accentRgb: [255, 255, 255],
          enterAnimation: "none",
          exitAnimation: "none",
          routeTrace: {
            waypointsUv: beats.routeWaypointsUv.map((pt) => [pt[0], pt[1]] as [number, number]),
            lineStyle: "dashed",
            curveMode: "bezier",
            colorRgb: [...tokens.fxPrimaryRgb],
            headColorRgb: [255, 255, 255],
            lineWidthPx: 5,
            glowBlurPx: 12,
            showWaypoints: true,
            opacity: 0.96,
          },
        },
        {
          id: "fx-ui-popout",
          kind: "ui_popout",
          shotId: hotspotShotId,
          enterAnimation: "none",
          exitAnimation: "none",
          enterDurationSec: 0.45,
          uiPopout: {
            sourceUvRect: [...beats.heroHotspot],
            mode: "perspective_match",
            style: "tactile_card",
            popScale: 1.07,
            liftXPx: 0,
            liftYPx: -6,
            radiusPx: 20,
            elevationShadow: true,
            shadowStrength: 1.0,
            shadowOffsetXPx: 12,
            shadowOffsetYPx: 28,
            shadowBlurPx: 52,
          },
        },
        {
          id: "fx-tap-popout",
          kind: "tap_ripple",
          shotId: hotspotShotId,
          screenUv: hotspotCenterUv(beats.heroHotspot),
          colorRgb: [...tokens.fxPrimaryRgb],
          enterAnimation: "none",
          exitAnimation: "none",
          tapRipple: {
            followPopoutId: "fx-ui-popout",
            radiusPx: 72,
            colorRgb: [...tokens.fxPrimaryRgb],
            ringCount: 2,
            opacity: 0.92,
          },
        },
      ];

    case "whip_clean":
      return [
        {
          id: "fx-trust-shield",
          kind: "motion_asset",
          shotId: proofShotId,
          anchor: isVertical ? { xRatio: 0.5, yRatio: 0.80 } : { xRatio: 0.84, yRatio: 0.5 },
          enterAnimation: "none",
          exitAnimation: "none",
          motionAsset: {
            kind: "shield_check",
            sizePx: 112,
            colorRgb: [...tokens.fxPrimaryRgb],
            accentRgb: [...tokens.fxSecondaryRgb],
            checkRgb: [255, 255, 255],
            sparkle: true,
          },
        },
      ];
  }
}

// ---------------------------------------------------------------------------
// Axis 2: Camera Pack Shot Builder
// ---------------------------------------------------------------------------

interface CameraBuildResult {
  shots: ShotInput[];
  textSafeDeviceShotIds: {
    establish: boolean;
    hotspot: boolean;
    feature: boolean;
    closing: boolean;
  };
  deviceTextSlots: {
    establish: OverlaySlotId;
    hotspot: OverlaySlotId;
    feature: OverlaySlotId;
    closing: OverlaySlotId;
  };
}

function buildCameraShots(params: {
  cameraPack: CameraPackId;
  fxPack: FxPackId;
  tokens: ResolvedStyleTokens;
  beats: SelectedNarrativeBeats;
  uiMap: UiStoryboardMap;
  isStackedVertical: boolean;
  isFourFive: boolean;
  hasSocialSafeZone: boolean;
  isCompact: boolean;
  diffusionHookPath?: string;
  diffusionHookDurationSec?: number;
}): CameraBuildResult {
  const {
    cameraPack,
    fxPack,
    tokens,
    beats,
    uiMap,
    isStackedVertical,
    isFourFive,
    hasSocialSafeZone,
    isCompact,
    diffusionHookPath,
  } = params;
  const patches = beats.statusBarPatches;
  const patchField = patches.length > 0 ? { screenPatchRects: patches.map((p) => ({ ...p })) } : {};

  // Bold calibrated viewports across 9:16 (hero_large + top_bleed_macro alternating), 4:5 / 1:1 / 16:9 (split), and social safe-zones.
  const defaultDeviceSlot: OverlaySlotId = isStackedVertical ? "top_safe" : "left_col";
  const bleedDeviceSlot: OverlaySlotId = isStackedVertical ? "bottom_safe" : "left_col";
  const stdVp: ViewportPlacementConfig = isStackedVertical
    ? hasSocialSafeZone
      ? { centerX: 0.5, centerY: 0.625, heightRatio: 0.64 }
      : { centerX: 0.5, centerY: 0.62, heightRatio: 0.71 }
    : isFourFive
      ? { centerX: 0.72, centerY: 0.50, heightRatio: 0.68 }
      : { centerX: 0.70, centerY: 0.50, heightRatio: 0.78 };
  const topBleedMacroVp: ViewportPlacementConfig = isStackedVertical
    ? hasSocialSafeZone
      ? { centerX: 0.5, centerY: 0.08, heightRatio: 0.88 }
      : { centerX: 0.5, centerY: 0.14, heightRatio: 0.94 }
    : stdVp;
  const closeHoldVp: ViewportPlacementConfig = isStackedVertical
    ? hasSocialSafeZone
      ? { centerX: 0.5, centerY: 0.615, heightRatio: 0.66 }
      : { centerX: 0.5, centerY: 0.60, heightRatio: 0.74 }
    : { centerX: 0.70, centerY: 0.50, heightRatio: 0.72 };
  const dockVp: ViewportPlacementConfig = isStackedVertical
    ? hasSocialSafeZone
      ? { centerX: 0.52, centerY: 0.62, heightRatio: 0.64 }
      : { centerX: 0.52, centerY: 0.61, heightRatio: 0.70 }
    : { centerX: 0.72, centerY: 0.50, heightRatio: isFourFive ? 0.68 : 0.76 };
  const duoLeftVp: ViewportPlacementConfig = isStackedVertical
    ? { centerX: 0.34, centerY: 0.62, heightRatio: 0.58 }
    : { centerX: 0.72, centerY: 0.52, heightRatio: 0.84 };
  const duoRightVp: ViewportPlacementConfig = isStackedVertical
    ? { centerX: 0.66, centerY: 0.59, heightRatio: 0.62 }
    : { centerX: 0.78, centerY: 0.50, heightRatio: 0.92 };
  const deviceTextSlots: CameraBuildResult["deviceTextSlots"] = {
    establish: defaultDeviceSlot,
    hotspot: defaultDeviceSlot,
    feature: defaultDeviceSlot,
    closing: defaultDeviceSlot,
  };

  const hookDuration = Math.max(1.4, Math.min(5.0, params.diffusionHookDurationSec ?? 2.0));
  const hookShot: ShotInput = diffusionHookPath
    ? {
        id: "hook",
        kind: "footage",
        durationSec: hookDuration,
        edgeScrims: [{ position: "top", colorRgb: [10, 14, 24], opacity: 0.62, heightRatio: 0.36 }],
        footage: {
          path: path.resolve(diffusionHookPath),
          startSec: 0,
          playbackRate: 1.0,
          fit: "cover",
          keepAudio: false,
          holdEndFrame: true,
          dim: 0.22,
          vignette: 0.24,
          sourceKind: "diffusion",
        },
      }
    : {
        id: "hook",
        kind: "graphic",
        durationSec: 2.0,
      };

  const establishSeg = buildClampedScreenSegment(beats.establish, 2.6, uiMap);
  const interactionSeg = buildClampedScreenSegment(beats.interaction, 2.6, uiMap);
  const heroSeg = buildClampedScreenSegment(beats.hero, 2.6, uiMap);
  const closingSeg = buildClampedScreenSegment(beats.closing, 2.4, uiMap);

  let establishShot: ShotInput;
  let hotspotShot: ShotInput;
  let featureShot: ShotInput;
  let closingShot: ShotInput;
  let textSafe = { establish: true, hotspot: false, feature: true, closing: true };

  switch (cameraPack) {
    case "dynamic_whip": {
      establishShot = {
        id: "establish",
        kind: "device",
        durationSec: 2.6,
        viewport: stdVp,
        shadow: { ...tokens.shadow },
        motion: { preset: "whip_orbit_reveal", floatAmplitude: 0.002 },
        screenSegment: establishSeg,
        ...patchField,
        transitionIn: buildTransitionForBeat(fxPack, 1, tokens, isCompact),
      };
      hotspotShot = {
        id: "hotspot_hero",
        kind: "device",
        durationSec: 2.6,
        viewport: isStackedVertical
          ? { centerX: 0.5, centerY: 0.58, heightRatio: 0.74 }
          : { centerX: 0.56, centerY: 0.5, heightRatio: 0.82 },
        shadow: { ...tokens.shadow },
        focusRect: [...beats.interactionHotspot],
        motion: {
          preset: "orbit_showcase",
          yawStartDeg: -8,
          yawEndDeg: 8,
          pitchDeg: 2,
          floatAmplitude: 0.002,
        },
        screenSegment: interactionSeg,
        ...patchField,
        transitionIn: buildTransitionForBeat(fxPack, 2, tokens, isCompact),
      };
      featureShot = {
        id: "feature_depth",
        kind: "device",
        durationSec: 2.6,
        shadow: { ...tokens.shadow },
        devices: [
          {
            id: "stack-rear",
            zIndex: 0,
            viewport: duoLeftVp,
            motion: { preset: "parallax_duo_stack", floatAmplitude: 0.0015 },
            screenSegment: establishSeg,
            ...patchField,
          },
          {
            id: "stack-front",
            zIndex: 1,
            viewport: duoRightVp,
            motion: { preset: "parallax_duo_stack", floatAmplitude: 0.0015 },
            screenSegment: heroSeg,
            ...patchField,
          },
        ],
        transitionIn: buildTransitionForBeat(fxPack, 3, tokens, isCompact),
      };
      closingShot = {
        id: "closing_flow",
        kind: "device",
        durationSec: 2.4,
        viewport: topBleedMacroVp,
        shadow: { ...tokens.shadow },
        motion: { preset: "hero_outro", yawStartDeg: -10, yawEndDeg: 0, floatAmplitude: 0.0015 },
        screenSegment: closingSeg,
        ...patchField,
        transitionIn: buildTransitionForBeat(fxPack, 5, tokens, isCompact),
      };
      deviceTextSlots.closing = bleedDeviceSlot;
      break;
    }

    case "precision_dolly": {
      establishShot = {
        id: "establish",
        kind: "device",
        durationSec: 2.6,
        viewport: stdVp,
        shadow: { ...tokens.shadow },
        motion: { preset: "rise_in", easing: "ease_out_back", yawStartDeg: -12, yawEndDeg: 4, floatAmplitude: 0.0018 },
        screenSegment: establishSeg,
        ...patchField,
        transitionIn: buildTransitionForBeat(fxPack, 1, tokens, isCompact),
      };
      hotspotShot = {
        id: "hotspot_hero",
        kind: "device",
        durationSec: 2.6,
        viewport: isStackedVertical
          ? { centerX: 0.5, centerY: 0.58, heightRatio: 0.72 }
          : { centerX: 0.56, centerY: 0.5, heightRatio: 0.8 },
        shadow: { ...tokens.shadow },
        focusRect: [...beats.interactionHotspot],
        motion: { preset: "dolly_hotspot_zoom", floatAmplitude: 0.001 },
        screenSegment: interactionSeg,
        ...patchField,
        transitionIn: buildTransitionForBeat(fxPack, 2, tokens, isCompact),
      };
      featureShot = {
        id: "feature_depth",
        kind: "device",
        durationSec: 2.6,
        viewport: topBleedMacroVp,
        shadow: { ...tokens.shadow },
        blurKeyframes: [
          { timeSec: 0, value: 10, easing: "linear" },
          { timeSec: 0.5, value: 0, easing: "ease_out_cubic" },
        ],
        motion: { preset: "tilt_settle", easing: "ease_out_cubic", floatAmplitude: 0.0012 },
        screenSegment: heroSeg,
        ...patchField,
        transitionIn: buildTransitionForBeat(fxPack, 3, tokens, isCompact),
      };
      deviceTextSlots.feature = bleedDeviceSlot;
      closingShot = {
        id: "closing_flow",
        kind: "device",
        durationSec: 2.4,
        viewport: stdVp,
        shadow: { ...tokens.shadow },
        motion: {
          preset: "gentle_float",
          easing: "ease_in_out_sine",
          yawStartDeg: -4,
          yawEndDeg: 4,
          pitchDeg: 1,
          floatAmplitude: 0.002,
        },
        screenSegment: closingSeg,
        ...patchField,
        transitionIn: buildTransitionForBeat(fxPack, 5, tokens, isCompact),
      };
      break;
    }

    case "isometric_editorial": {
      establishShot = {
        id: "establish",
        kind: "device",
        durationSec: 2.6,
        viewport: stdVp,
        shadow: { ...tokens.shadow },
        motion: { preset: "hero_three_quarter", yawStartDeg: 20, yawEndDeg: 10, floatAmplitude: 0.0015 },
        screenSegment: establishSeg,
        ...patchField,
        transitionIn: buildTransitionForBeat(fxPack, 1, tokens, isCompact),
      };
      hotspotShot = {
        id: "hotspot_hero",
        kind: "device",
        durationSec: 2.6,
        viewport: isStackedVertical
          ? { centerX: 0.5, centerY: 0.56, heightRatio: 0.76 }
          : { centerX: 0.56, centerY: 0.5, heightRatio: 0.82 },
        shadow: { ...tokens.shadow },
        focusRect: [...beats.interactionHotspot],
        motion: { preset: "flat_lay_glide", floatAmplitude: 0.001 },
        screenSegment: interactionSeg,
        ...patchField,
        transitionIn: buildTransitionForBeat(fxPack, 2, tokens, isCompact),
      };
      featureShot = {
        id: "feature_depth",
        kind: "device",
        durationSec: 2.6,
        viewport: dockVp,
        shadow: { ...tokens.shadow },
        motion: { preset: "side_dock", easing: "ease_out_cubic", floatAmplitude: 0.0015 },
        screenSegment: heroSeg,
        ...patchField,
        transitionIn: buildTransitionForBeat(fxPack, 3, tokens, isCompact),
      };
      closingShot = {
        id: "closing_flow",
        kind: "device",
        durationSec: 2.4,
        viewport: topBleedMacroVp,
        shadow: { ...tokens.shadow },
        motion: {
          preset: "hero_reveal",
          easing: "ease_in_out_cubic",
          yawStartDeg: -10,
          yawEndDeg: 6,
          pitchDeg: 3,
          floatAmplitude: 0.002,
        },
        screenSegment: closingSeg,
        ...patchField,
        transitionIn: buildTransitionForBeat(fxPack, 5, tokens, isCompact),
      };
      deviceTextSlots.closing = bleedDeviceSlot;
      break;
    }

    case "cinema_macro": {
      textSafe = { establish: true, hotspot: false, feature: false, closing: false };
      establishShot = {
        id: "establish",
        kind: "device",
        durationSec: 2.6,
        viewport: closeHoldVp,
        shadow: { ...tokens.shadow },
        motion: {
          preset: "closeup_hold",
          easing: "ease_out_cubic",
          yawStartDeg: -8,
          yawEndDeg: 4,
          pitchDeg: 2,
          cameraDistance: isStackedVertical ? 0.58 : 0.48,
          floatAmplitude: 0.0015,
        },
        screenSegment: establishSeg,
        ...patchField,
        transitionIn: buildTransitionForBeat(fxPack, 1, tokens, isCompact),
      };
      hotspotShot = {
        id: "hotspot_hero",
        kind: "device",
        durationSec: 2.6,
        shadow: { mode: "none", opacity: 0 },
        glassReflectionIntensity: 1.35,
        focusRect: [...beats.interactionHotspot],
        motion: { preset: "diagonal_macro_glide", easing: "ease_in_out_sine", floatAmplitude: 0 },
        screenSegment: interactionSeg,
        ...patchField,
        transitionIn: buildTransitionForBeat(fxPack, 2, tokens, isCompact),
      };
      featureShot = {
        id: "feature_depth",
        kind: "device",
        durationSec: 2.6,
        viewport: isStackedVertical
          ? { centerX: 0.5, centerY: 0.56, heightRatio: 0.62 }
          : { centerX: 0.55, centerY: 0.5, heightRatio: 0.8 },
        shadow: { ...tokens.shadow },
        focusRect: [...beats.heroHotspot],
        motion: { preset: "focus_zoom", easing: "ease_out_cubic", yawStartDeg: -6, yawEndDeg: 0, floatAmplitude: 0.001 },
        screenSegment: heroSeg,
        ...patchField,
        transitionIn: buildTransitionForBeat(fxPack, 3, tokens, isCompact),
      };
      closingShot = {
        id: "closing_flow",
        kind: "device",
        durationSec: 2.4,
        shadow: { mode: "none", opacity: 0 },
        glassReflectionIntensity: 0.85,
        motion: { preset: "low_angle_pitch_reveal", easing: "ease_out_cubic", floatAmplitude: 0 },
        screenSegment: closingSeg,
        ...patchField,
        transitionIn: buildTransitionForBeat(fxPack, 5, tokens, isCompact),
      };
      break;
    }
  }

  const proofShot: ShotInput = {
    id: "proof_metric",
    kind: "graphic",
    durationSec: 2.2,
    background: structuredClone(tokens.metricBackground),
    backgroundOrbs: [],
    transitionIn: buildTransitionForBeat(fxPack, 4, tokens, isCompact),
  };

  const endcardShot: ShotInput = {
    id: "endcard",
    kind: "graphic",
    durationSec: 2.2,
    transitionIn: buildTransitionForBeat(fxPack, 6, tokens, isCompact),
  };

  return {
    shots: [hookShot, establishShot, hotspotShot, featureShot, proofShot, closingShot, endcardShot],
    textSafeDeviceShotIds: textSafe,
    deviceTextSlots,
  };
}

// ---------------------------------------------------------------------------
// Axis 3: Text Pack Overlay Builder
// ---------------------------------------------------------------------------

function buildTextOverlays(params: {
  textPack: TextPackId;
  tokens: ResolvedStyleTokens;
  beats: SelectedNarrativeBeats;
  textSafe: CameraBuildResult["textSafeDeviceShotIds"];
  deviceTextSlots: CameraBuildResult["deviceTextSlots"];
  isStackedVertical: boolean;
  hasSocialSafeZone: boolean;
  hasDiffusionHook: boolean;
  brand: string;
  cta: string;
  logoPath?: string;
  copy?: StoryCopyOverrides;
}): OverlayInput[] {
  const {
    textPack,
    tokens,
    beats,
    textSafe,
    deviceTextSlots,
    isStackedVertical,
    hasSocialSafeZone,
    hasDiffusionHook,
    brand,
    cta,
    logoPath,
    copy,
  } = params;
  const overlays: OverlayInput[] = [];

  const hookHeadline = copy?.hookHeadline ?? "Mọi thao tác\n*mượt hơn hẳn*";
  const hookEyebrow = copy?.hookEyebrow ?? "TRẢI NGHIỆM THÔNG MINH";
  const hookBadge = copy?.hookBadge ?? "GIAO DIỆN MỚI";
  const establishHeadline = copy?.establishHeadline ?? "Chạm nhẹ là\n*rõ từng bước*";
  const establishSub = copy?.establishSubheadline ?? "Gọn gàng ngay trên màn hình chính.";
  const hotspotTitle = copy?.hotspotLabel ?? "Thao tác trực tiếp";
  const hotspotSub = copy?.hotspotSubtitle ?? "Phản hồi chính xác";
  const featureHeadline = copy?.featureHeadline ?? "Thông tin nổi bật\n*ngay tầm mắt*";
  const proofHeadline = copy?.proofHeadline ?? "Nhanh hơn *mỗi ngày*";
  const proofSub = copy?.proofSubheadline ?? "Tối ưu cho thao tác một tay.";
  const closingHeadline = copy?.closingHeadline ?? "Sẵn sàng cho\n*nhịp sống mới*";
  const metricValue = copy?.proofMetricValue ?? 98;
  const metricSuffix = copy?.proofMetricSuffix ?? "%";
  const metricUnit = copy?.proofMetricUnit ?? "mượt mà";
  const metricCaption = copy?.proofMetricCaption ?? "tác vụ một chạm";

  const hookTextColor: RgbTuple = hasDiffusionHook ? [248, 250, 252] : [...tokens.inkRgb];
  const hookHeadlineSlot = hasDiffusionHook ? "top_safe" : "center";

  const hookHeadlineFont = isStackedVertical ? 96 : 82;
  const deviceHeadlineFont = isStackedVertical ? 70 : 56;
  const deviceSubFont = isStackedVertical ? 30 : 26;
  const endcardHeadlineFont = isStackedVertical ? 92 : 80;

  const calloutCardAnchor = isStackedVertical
    ? { xRatio: 0.44, yRatio: 0.19 }
    : { xRatio: 0.25, yRatio: 0.48 };
  const closingCalloutCardAnchor = isStackedVertical && deviceTextSlots.closing === "bottom_safe"
    ? { xRatio: hasSocialSafeZone ? 0.44 : 0.50, yRatio: hasSocialSafeZone ? 0.65 : 0.78 }
    : calloutCardAnchor;

  const addLogoIfPresent = (anim: OverlayAnimationId): void => {
    if (!logoPath) return;
    overlays.push({
      id: "ov-end-logo",
      kind: "logo",
      shotId: "endcard",
      slot: "top_safe",
      imagePath: path.resolve(logoPath),
      maxHeightPx: 92,
      enterAnimation: anim,
      exitAnimation: "none",
    });
  };

  switch (textPack) {
    case "highlight_editorial": {
      overlays.push({
        id: "ov-hook-eyebrow",
        kind: "eyebrow",
        shotId: "hook",
        slot: "top_safe",
        text: hookEyebrow,
        fontSizePx: 24,
        fontWeight: 600,
        lineHeight: 1.3,
        uppercase: true,
        colorRgb: hasDiffusionHook ? [232, 240, 250] : [...tokens.accentInkRgb],
        ...(hasDiffusionHook ? { textShadow: true } : {}),
        enterAnimation: "blur_in",
        exitAnimation: "none",
      });
      overlays.push({
        id: "ov-hook-headline",
        kind: "headline",
        shotId: "hook",
        slot: hookHeadlineSlot,
        text: hookHeadline,
        fontSizePx: hookHeadlineFont,
        fontWeight: 800,
        lineHeight: 1.28,
        colorRgb: hookTextColor,
        accentRgb: [...tokens.highlightFillRgb],
        ...(hasDiffusionHook ? { textShadow: true } : {}),
        enterAnimation: "highlight_sweep",
        enterDurationSec: 0.55,
        exitAnimation: "none",
        highlightSweep: {
          highlightRgb: [...tokens.highlightFillRgb],
          highlightTextRgb: [...tokens.highlightTextRgb],
          direction: "left_to_right",
          padXPx: 10,
          padYPx: 4,
          radiusPx: 10,
        },
      });
      if (textSafe.establish) {
        overlays.push({
          id: "ov-establish-headline",
          kind: "headline",
          shotId: "establish",
          slot: deviceTextSlots.establish,
          text: establishHeadline,
          fontSizePx: deviceHeadlineFont,
          fontWeight: 700,
          lineHeight: 1.28,
          colorRgb: [...tokens.inkRgb],
          accentRgb: [...tokens.highlightFillRgb],
          enterAnimation: "highlight_sweep",
          enterDurationSec: 0.5,
          exitAnimation: "none",
          highlightSweep: {
            highlightRgb: [...tokens.highlightFillRgb],
            highlightTextRgb: [...tokens.highlightTextRgb],
            direction: "left_to_right",
            padXPx: 8,
            padYPx: 4,
            radiusPx: 8,
          },
        });
        overlays.push({
          id: "ov-establish-sub",
          kind: "subheadline",
          shotId: "establish",
          slot: deviceTextSlots.establish,
          text: establishSub,
          fontSizePx: deviceSubFont,
          fontWeight: 500,
          lineHeight: 1.36,
          colorRgb: [...tokens.mutedRgb],
          enterAnimation: "blur_in",
          exitAnimation: "none",
        });
      }
      if (textSafe.feature) {
        overlays.push({
          id: "ov-feature-headline",
          kind: "headline",
          shotId: "feature_depth",
          slot: deviceTextSlots.feature,
          text: featureHeadline,
          fontSizePx: deviceHeadlineFont,
          fontWeight: 700,
          lineHeight: 1.28,
          colorRgb: [...tokens.inkRgb],
          accentRgb: [...tokens.accentInkRgb],
          enterAnimation: "blur_in",
          exitAnimation: "none",
        });
      }
      overlays.push({
        id: "ov-proof-headline",
        kind: "headline",
        shotId: "proof_metric",
        slot: "center",
        text: proofHeadline,
        fontSizePx: isStackedVertical ? 88 : 76,
        fontWeight: 800,
        lineHeight: 1.28,
        colorRgb: [...tokens.metricInkRgb],
        accentRgb: [...tokens.highlightFillRgb],
        enterAnimation: "highlight_sweep",
        enterDurationSec: 0.5,
        exitAnimation: "none",
        highlightSweep: {
          highlightRgb: [...tokens.highlightFillRgb],
          highlightTextRgb: [...tokens.highlightTextRgb],
          direction: "left_to_right",
          padXPx: 8,
          padYPx: 4,
          radiusPx: 8,
        },
      });
      overlays.push({
        id: "ov-proof-sub",
        kind: "subheadline",
        shotId: "proof_metric",
        slot: "center",
        text: proofSub,
        fontSizePx: 32,
        fontWeight: 500,
        lineHeight: 1.36,
        colorRgb: [...tokens.metricMutedRgb],
        enterAnimation: "blur_in",
        exitAnimation: "none",
      });
      if (textSafe.closing) {
        overlays.push({
          id: "ov-closing-headline",
          kind: "headline",
          shotId: "closing_flow",
          slot: deviceTextSlots.closing,
          text: closingHeadline,
          fontSizePx: deviceHeadlineFont,
          fontWeight: 700,
          lineHeight: 1.28,
          colorRgb: [...tokens.inkRgb],
          accentRgb: [...tokens.accentInkRgb],
          enterAnimation: "blur_in",
          exitAnimation: "none",
        });
      }
      addLogoIfPresent("blur_in");
      overlays.push({
        id: "ov-end-brand",
        kind: "headline",
        shotId: "endcard",
        slot: "center",
        text: brand,
        fontSizePx: endcardHeadlineFont,
        fontWeight: 800,
        lineHeight: 1.28,
        colorRgb: [...tokens.inkRgb],
        accentRgb: [...tokens.accentInkRgb],
        enterAnimation: "blur_in",
        exitAnimation: "none",
      });
      overlays.push({
        id: "ov-end-cta",
        kind: "cta_pill",
        shotId: "endcard",
        slot: "center",
        text: cta,
        fontSizePx: 40,
        fontWeight: 700,
        buttonShape: tokens.buttonShape,
        accentRgb: [...tokens.ctaFillRgb],
        colorRgb: [...tokens.ctaTextRgb],
        elevationShadow: true,
        enterAnimation: "spring_pop",
        exitAnimation: "none",
      });
      break;
    }

    case "split_bold": {
      overlays.push({
        id: "ov-hook-badge",
        kind: "badge",
        shotId: "hook",
        slot: "top_safe",
        text: hookBadge,
        fontSizePx: 24,
        fontWeight: 700,
        lineHeight: 1.28,
        uppercase: true,
        colorRgb: hasDiffusionHook ? [248, 250, 252] : [...tokens.inkRgb],
        accentRgb: [...tokens.primaryAccent],
        ...(hasDiffusionHook ? { textShadow: true } : {}),
        enterAnimation: "scale_pop",
        exitAnimation: "none",
      });
      overlays.push({
        id: "ov-hook-headline",
        kind: "headline",
        shotId: "hook",
        slot: hookHeadlineSlot,
        text: hookHeadline,
        fontSizePx: hookHeadlineFont,
        fontWeight: 800,
        lineHeight: 1.28,
        colorRgb: hookTextColor,
        accentRgb: hasDiffusionHook ? [...tokens.fxPrimaryRgb] : [...tokens.accentInkRgb],
        ...(hasDiffusionHook ? { textShadow: true } : {}),
        enterAnimation: "split_curtain",
        enterDurationSec: 0.55,
        exitAnimation: "none",
        splitCurtain: {
          direction: "center_h",
          lineStaggerSec: 0.08,
        },
      });
      if (textSafe.establish) {
        overlays.push({
          id: "ov-establish-headline",
          kind: "headline",
          shotId: "establish",
          slot: deviceTextSlots.establish,
          text: establishHeadline,
          fontSizePx: deviceHeadlineFont,
          fontWeight: 700,
          lineHeight: 1.28,
          colorRgb: [...tokens.inkRgb],
          accentRgb: [...tokens.accentInkRgb],
          enterAnimation: "split_curtain",
          enterDurationSec: 0.5,
          exitAnimation: "none",
          splitCurtain: {
            direction: "baseline_up",
            lineStaggerSec: 0.08,
          },
        });
      }
      if (textSafe.feature) {
        overlays.push({
          id: "ov-feature-headline",
          kind: "headline",
          shotId: "feature_depth",
          slot: deviceTextSlots.feature,
          text: featureHeadline,
          fontSizePx: deviceHeadlineFont,
          fontWeight: 700,
          lineHeight: 1.28,
          colorRgb: [...tokens.inkRgb],
          accentRgb: [...tokens.accentInkRgb],
          enterAnimation: "line_stagger",
          exitAnimation: "none",
        });
      }
      overlays.push({
        id: "ov-proof-headline",
        kind: "headline",
        shotId: "proof_metric",
        slot: "top_safe",
        text: proofHeadline,
        fontSizePx: isStackedVertical ? 70 : 62,
        fontWeight: 700,
        lineHeight: 1.28,
        colorRgb: [...tokens.metricInkRgb],
        accentRgb: [...tokens.metricAccentInkRgb],
        enterAnimation: "split_curtain",
        enterDurationSec: 0.48,
        exitAnimation: "none",
        splitCurtain: {
          direction: "center_v",
          lineStaggerSec: 0.06,
        },
      });
      overlays.push({
        id: "ov-proof-odometer",
        kind: "counter",
        shotId: "proof_metric",
        slot: "center",
        fontSizePx: isStackedVertical ? 144 : 124,
        fontWeight: 800,
        colorRgb: [...tokens.metricInkRgb],
        accentRgb: [...tokens.metricAccentInkRgb],
        enterAnimation: "scale_pop",
        exitAnimation: "none",
        counter: {
          from: 0,
          to: metricValue,
          decimals: 0,
          suffix: metricSuffix,
          unit: metricUnit,
          caption: metricCaption,
          locale: "vi-VN",
          countDurationSec: 1.1,
          style: "odometer_roll",
          odometer: { rollCycles: 1 },
        },
      });
      if (textSafe.closing) {
        overlays.push({
          id: "ov-closing-headline",
          kind: "headline",
          shotId: "closing_flow",
          slot: deviceTextSlots.closing,
          text: closingHeadline,
          fontSizePx: deviceHeadlineFont,
          fontWeight: 700,
          lineHeight: 1.28,
          colorRgb: [...tokens.inkRgb],
          accentRgb: [...tokens.accentInkRgb],
          enterAnimation: "line_stagger",
          exitAnimation: "none",
        });
      }
      addLogoIfPresent("scale_pop");
      overlays.push({
        id: "ov-end-brand",
        kind: "headline",
        shotId: "endcard",
        slot: "center",
        text: brand,
        fontSizePx: endcardHeadlineFont,
        fontWeight: 800,
        lineHeight: 1.28,
        colorRgb: [...tokens.inkRgb],
        accentRgb: [...tokens.accentInkRgb],
        enterAnimation: "line_stagger",
        exitAnimation: "none",
      });
      overlays.push({
        id: "ov-end-cta",
        kind: "cta_pill",
        shotId: "endcard",
        slot: "center",
        text: cta,
        fontSizePx: 40,
        fontWeight: 700,
        buttonShape: tokens.buttonShape,
        accentRgb: [...tokens.ctaFillRgb],
        colorRgb: [...tokens.ctaTextRgb],
        elevationShadow: true,
        enterAnimation: "scale_pop",
        exitAnimation: "none",
      });
      break;
    }

    case "pointer_annotated": {
      overlays.push({
        id: "ov-hook-headline",
        kind: "headline",
        shotId: "hook",
        slot: hookHeadlineSlot,
        text: hookHeadline,
        fontSizePx: hookHeadlineFont,
        fontWeight: 800,
        lineHeight: 1.28,
        colorRgb: hookTextColor,
        accentRgb: hasDiffusionHook ? [...tokens.fxPrimaryRgb] : [...tokens.accentInkRgb],
        ...(hasDiffusionHook ? { textShadow: true } : {}),
        enterAnimation: "mask_reveal",
        exitAnimation: "none",
      });
      if (textSafe.establish) {
        overlays.push({
          id: "ov-establish-pointer",
          kind: "callout_pointer",
          shotId: "establish",
          enterAnimation: "none",
          exitAnimation: "none",
          enterDurationSec: 0.45,
          calloutPointer: {
            title: hotspotTitle,
            subtitle: hotspotSub,
            targetUv: hotspotCenterUv(beats.establishHotspot),
            cardAnchor: calloutCardAnchor,
            lineStyle: "elbow",
            cardFillRgb: [...tokens.calloutCardFillRgb],
            cardOpacity: 0.96,
            cardRadiusPx: 16,
            accentRgb: [...tokens.primaryAccent],
            accentStripeSide: "left",
            titleColorRgb: [...tokens.calloutTitleRgb],
            subtitleColorRgb: [...tokens.calloutSubtitleRgb],
            lineColorRgb: [...tokens.calloutLineRgb],
            anchorColorRgb: [...tokens.primaryAccent],
            elevationShadow: true,
          },
        });
      }
      if (textSafe.feature) {
        overlays.push({
          id: "ov-feature-headline",
          kind: "headline",
          shotId: "feature_depth",
          slot: deviceTextSlots.feature,
          text: featureHeadline,
          fontSizePx: deviceHeadlineFont,
          fontWeight: 700,
          lineHeight: 1.28,
          colorRgb: [...tokens.inkRgb],
          accentRgb: [...tokens.accentInkRgb],
          enterAnimation: "slide_in",
          exitAnimation: "none",
        });
      }
      overlays.push({
        id: "ov-proof-headline",
        kind: "headline",
        shotId: "proof_metric",
        slot: "top_safe",
        text: proofHeadline,
        fontSizePx: isStackedVertical ? 70 : 62,
        fontWeight: 700,
        lineHeight: 1.28,
        colorRgb: [...tokens.metricInkRgb],
        accentRgb: [...tokens.metricAccentInkRgb],
        enterAnimation: "slide_in",
        exitAnimation: "none",
      });
      overlays.push({
        id: "ov-proof-callout",
        kind: "callout",
        shotId: "proof_metric",
        slot: "center",
        text: hotspotTitle,
        fontSizePx: 30,
        fontWeight: 700,
        colorRgb: [...tokens.calloutTitleRgb],
        accentRgb: [...tokens.primaryAccent],
        enterAnimation: "mask_reveal",
        exitAnimation: "none",
        callout: {
          subtitle: proofSub,
          badgeText: "ĐO THỰC TẾ",
          metaRightText: `${metricValue}${metricSuffix}`,
          cardFillRgb: [...tokens.calloutCardFillRgb],
          cardOpacity: 0.98,
          radiusPx: 22,
          minWidthRatio: isStackedVertical ? 0.80 : 0.56,
        },
      });
      if (textSafe.closing) {
        overlays.push({
          id: "ov-closing-pointer",
          kind: "callout_pointer",
          shotId: "closing_flow",
          enterAnimation: "none",
          exitAnimation: "none",
          enterDurationSec: 0.45,
          calloutPointer: {
            title: "Chuyển cảnh mượt",
            subtitle: "Không gián đoạn",
            targetUv: hotspotCenterUv(beats.closingHotspot),
            cardAnchor: closingCalloutCardAnchor,
            lineStyle: "elbow",
            cardFillRgb: [...tokens.calloutCardFillRgb],
            cardOpacity: 0.96,
            cardRadiusPx: 16,
            accentRgb: [...tokens.secondaryAccent],
            accentStripeSide: "top",
            titleColorRgb: [...tokens.calloutTitleRgb],
            subtitleColorRgb: [...tokens.calloutSubtitleRgb],
            lineColorRgb: [...tokens.calloutLineRgb],
            anchorColorRgb: [...tokens.secondaryAccent],
            elevationShadow: true,
          },
        });
      }
      addLogoIfPresent("mask_reveal");
      overlays.push({
        id: "ov-end-brand",
        kind: "headline",
        shotId: "endcard",
        slot: "center",
        text: brand,
        fontSizePx: endcardHeadlineFont,
        fontWeight: 800,
        lineHeight: 1.28,
        colorRgb: [...tokens.inkRgb],
        accentRgb: [...tokens.accentInkRgb],
        enterAnimation: "slide_in",
        exitAnimation: "none",
      });
      overlays.push({
        id: "ov-end-cta",
        kind: "cta_pill",
        shotId: "endcard",
        slot: "center",
        text: cta,
        fontSizePx: 40,
        fontWeight: 700,
        buttonShape: tokens.buttonShape,
        accentRgb: [...tokens.ctaFillRgb],
        colorRgb: [...tokens.ctaTextRgb],
        elevationShadow: true,
        enterAnimation: "mask_reveal",
        exitAnimation: "none",
      });
      break;
    }

    case "minimal_kinetic": {
      overlays.push({
        id: "ov-hook-headline",
        kind: "headline",
        shotId: "hook",
        slot: hookHeadlineSlot,
        text: hookHeadline,
        fontSizePx: hookHeadlineFont,
        fontWeight: 800,
        lineHeight: 1.28,
        colorRgb: hookTextColor,
        accentRgb: hasDiffusionHook ? [...tokens.fxPrimaryRgb] : [...tokens.accentInkRgb],
        ...(hasDiffusionHook ? { textShadow: true } : {}),
        enterAnimation: "word_stagger",
        exitAnimation: "none",
      });
      if (textSafe.establish) {
        overlays.push({
          id: "ov-establish-headline",
          kind: "headline",
          shotId: "establish",
          slot: deviceTextSlots.establish,
          text: establishHeadline,
          fontSizePx: deviceHeadlineFont,
          fontWeight: 700,
          lineHeight: 1.28,
          colorRgb: [...tokens.inkRgb],
          accentRgb: [...tokens.accentInkRgb],
          enterAnimation: "word_stagger",
          exitAnimation: "none",
        });
      }
      if (textSafe.feature) {
        overlays.push({
          id: "ov-feature-headline",
          kind: "headline",
          shotId: "feature_depth",
          slot: deviceTextSlots.feature,
          text: featureHeadline,
          fontSizePx: deviceHeadlineFont,
          fontWeight: 700,
          lineHeight: 1.28,
          colorRgb: [...tokens.inkRgb],
          accentRgb: [...tokens.accentInkRgb],
          enterAnimation: "fade_up",
          exitAnimation: "none",
        });
      }
      overlays.push({
        id: "ov-proof-headline",
        kind: "headline",
        shotId: "proof_metric",
        slot: "top_safe",
        text: proofHeadline,
        fontSizePx: isStackedVertical ? 70 : 62,
        fontWeight: 700,
        lineHeight: 1.28,
        colorRgb: [...tokens.metricInkRgb],
        accentRgb: [...tokens.metricAccentInkRgb],
        enterAnimation: "fade_up",
        exitAnimation: "none",
      });
      const donutCenterFill = [...tokens.calloutCardFillRgb] as RgbTuple;
      const donutInk = ensureWcagContrast(pickContrastingInk(donutCenterFill), donutCenterFill, 5.5);
      overlays.push({
        id: "ov-proof-donut",
        kind: "donut_chart",
        shotId: "proof_metric",
        slot: "center",
        fontSizePx: 54,
        fontWeight: 700,
        colorRgb: donutInk,
        enterAnimation: "fade_up",
        exitAnimation: "none",
        donut: {
          sizePx: isStackedVertical ? 360 : 310,
          thicknessRatio: 0.22,
          startAngleDeg: -90,
          sweepDurationSec: 1.0,
          gapDeg: 3,
          centerFillRgb: donutCenterFill,
          slices: [
            { value: Math.max(1, Math.min(99, metricValue)), colorRgb: [...tokens.primaryAccent] },
            { value: Math.max(1, 100 - Math.min(99, metricValue)), colorRgb: [...tokens.secondaryAccent] },
          ],
          centerCounter: {
            from: 0,
            to: metricValue,
            decimals: 0,
            suffix: metricSuffix,
            unit: metricUnit,
            locale: "vi-VN",
            countDurationSec: 1.0,
          },
        },
      });
      if (textSafe.closing) {
        overlays.push({
          id: "ov-closing-headline",
          kind: "headline",
          shotId: "closing_flow",
          slot: deviceTextSlots.closing,
          text: closingHeadline,
          fontSizePx: deviceHeadlineFont,
          fontWeight: 700,
          lineHeight: 1.28,
          colorRgb: [...tokens.inkRgb],
          accentRgb: [...tokens.accentInkRgb],
          enterAnimation: "word_stagger",
          exitAnimation: "none",
        });
      }
      addLogoIfPresent("fade_up");
      overlays.push({
        id: "ov-end-brand",
        kind: "headline",
        shotId: "endcard",
        slot: "center",
        text: brand,
        fontSizePx: endcardHeadlineFont,
        fontWeight: 800,
        lineHeight: 1.28,
        colorRgb: [...tokens.inkRgb],
        accentRgb: [...tokens.accentInkRgb],
        enterAnimation: "char_blur_in",
        exitAnimation: "none",
      });
      overlays.push({
        id: "ov-end-cta",
        kind: "cta_pill",
        shotId: "endcard",
        slot: "center",
        text: cta,
        fontSizePx: 40,
        fontWeight: 700,
        buttonShape: tokens.buttonShape,
        accentRgb: [...tokens.ctaFillRgb],
        colorRgb: [...tokens.ctaTextRgb],
        elevationShadow: true,
        enterAnimation: "fade_up",
        exitAnimation: "none",
      });
      break;
    }
  }

  return overlays;
}

// ---------------------------------------------------------------------------
// Audio Track Builder (Optional VO/BGM + Built-In SFX Cues)
// ---------------------------------------------------------------------------

function buildAudioConfig(params: {
  shots: readonly ShotInput[];
  fxPack: FxPackId;
  transitionTimingMode: "overlap" | "preserve_total";
  voiceoverPath?: string;
  bgmPath?: string;
}): AudioConfigV2 {
  const { shots, fxPack, transitionTimingMode, voiceoverPath, bgmPath } = params;
  // Compute approximate output cut boundaries for crisp SFX cue sync.
  const sfx: SfxTrackConfig[] = [];
  let cursor = 0;
  for (let i = 0; i < shots.length; i++) {
    const shot = shots[i]!;
    if (i > 0) {
      const overlap =
        shot.transitionIn && shot.transitionIn.type !== "cut"
          ? (shot.transitionIn.durationSec ?? 0.32)
          : 0;
      const boundarySec =
        transitionTimingMode === "preserve_total"
          ? Math.max(0, round3(cursor))
          : Math.max(0, round3(cursor - overlap * 0.5));
      if (i === 1) {
        sfx.push({
          preset: fxPack === "curtain_beacon" ? "shutter_close" : "whoosh_short",
          startSec: boundarySec,
          volumeDb: -8,
          fadeInSec: 0.01,
          fadeOutSec: 0.04,
        });
      } else if (i === 2) {
        sfx.push({
          preset: fxPack === "diagonal_loupe" ? "tap_soft" : "pop_elevate",
          startSec: round3(boundarySec + 0.35),
          volumeDb: -7,
          fadeInSec: 0.01,
          fadeOutSec: 0.04,
        });
      } else if (i === shots.length - 1) {
        sfx.push({
          preset: "brand_chime",
          startSec: boundarySec,
          volumeDb: -6,
          fadeInSec: 0.01,
          fadeOutSec: 0.05,
        });
      }
      cursor =
        transitionTimingMode === "preserve_total"
          ? cursor + shot.durationSec
          : Math.max(0, cursor - overlap) + shot.durationSec;
    } else {
      cursor += shot.durationSec;
    }
  }

  return {
    clipAudio: { enabled: false, volumeDb: 0, fadeInSec: 0, fadeOutSec: 0 },
    ...(bgmPath
      ? {
          bgm: {
            path: path.resolve(bgmPath),
            startSec: 0,
            volumeDb: voiceoverPath ? -14 : -10,
            fadeInSec: 0.4,
            fadeOutSec: 0.8,
            loop: true,
          },
        }
      : {}),
    ...(voiceoverPath
      ? {
          voiceover: {
            path: path.resolve(voiceoverPath),
            startSec: 0,
            volumeDb: 0,
            fadeInSec: 0.05,
            fadeOutSec: 0.1,
          },
        }
      : {}),
    ...(voiceoverPath && bgmPath
      ? {
          ducking: {
            enabled: true,
            thresholdDb: -26,
            ratio: 6,
            attackMs: 25,
            releaseMs: 280,
          },
        }
      : {}),
    sfx,
    normalizeLoudness: Boolean(voiceoverPath || bgmPath),
  };
}

// ---------------------------------------------------------------------------
// Public Entry Point
// ---------------------------------------------------------------------------

function assertValidAxis<T extends string>(value: string, valid: readonly T[], name: string): T {
  if (!(valid as readonly string[]).includes(value)) {
    throw new Error(`Unknown ${name} "${value}". Valid options: ${valid.join(", ")}`);
  }
  return value as T;
}

function resolveEffectiveNarrativeArc(
  requested: NarrativeArcId | undefined,
  uiMap: UiStoryboardMap,
  cutawayCount: number,
): Exclude<NarrativeArcId, "auto"> {
  if (requested && requested !== "auto") {
    return assertValidAxis(requested, NARRATIVE_ARC_IDS, "narrativeArc") as Exclude<NarrativeArcId, "auto">;
  }
  if (cutawayCount >= 2) return "editorial_montage";
  if (cutawayCount === 1) return "pov_journey";
  if (uiMap.events.some((ev) => ev.eventKind === "modal_popup")) return "problem_relief";
  if (uiMap.events.length >= 4) return "feature_escalation";
  return "hook_demo_proof";
}

function makeCutawayFootageShot(params: {
  id: string;
  clipPath: string;
  durationSec: number;
  fxPack: FxPackId;
  beatIndex: number;
  tokens: ResolvedStyleTokens;
  isCompact: boolean;
}): ShotInput {
  return {
    id: params.id,
    kind: "footage",
    durationSec: params.durationSec,
    edgeScrims: [
      { position: "top", colorRgb: [10, 14, 24], opacity: 0.48, heightRatio: 0.34 },
      { position: "bottom", colorRgb: [10, 14, 24], opacity: 0.42, heightRatio: 0.28 },
    ],
    footage: {
      path: path.resolve(params.clipPath),
      startSec: 0,
      playbackRate: 1.0,
      fit: "cover",
      keepAudio: false,
      holdEndFrame: true,
      dim: 0.14,
      vignette: 0.22,
      sourceKind: "diffusion",
    },
    transitionIn: buildTransitionForBeat(params.fxPack, params.beatIndex, params.tokens, params.isCompact),
  };
}

function applyNarrativeArcAndFootage(params: {
  shots: ShotInput[];
  overlays: OverlayInput[];
  arc: Exclude<NarrativeArcId, "auto">;
  cutawayPaths: readonly string[];
  closingPath?: string;
  fxPack: FxPackId;
  tokens: ResolvedStyleTokens;
  isCompact: boolean;
}): { shots: ShotInput[]; overlays: OverlayInput[] } {
  const byId = new Map<string, ShotInput>(params.shots.map((s) => [s.id, s]));
  const hook = byId.get("hook")!;
  const establish = byId.get("establish")!;
  const hotspot = byId.get("hotspot_hero")!;
  const feature = byId.get("feature_depth")!;
  const proof = byId.get("proof_metric")!;
  const closing = byId.get("closing_flow")!;
  const endcard = byId.get("endcard")!;

  let ordered: ShotInput[];
  switch (params.arc) {
    case "pov_journey":
      ordered = [hook, establish, hotspot, feature, proof, closing, endcard];
      establish.durationSec = 2.4;
      hotspot.durationSec = 2.8;
      break;
    case "problem_relief":
      ordered = [hook, proof, establish, hotspot, feature, closing, endcard];
      proof.durationSec = 2.4;
      feature.durationSec = 2.8;
      break;
    case "editorial_montage":
      ordered = [hook, hotspot, establish, proof, feature, closing, endcard];
      hook.durationSec = Math.max(hook.durationSec, 2.2);
      break;
    case "feature_escalation":
      ordered = [hook, establish, feature, hotspot, closing, proof, endcard];
      hotspot.durationSec = 2.9;
      break;
    case "hook_demo_proof":
    default:
      ordered = [hook, establish, hotspot, feature, proof, closing, endcard];
      break;
  }

  const clippedCutaways = params.cutawayPaths.slice(0, 3).map((clipPath, idx) =>
    makeCutawayFootageShot({
      id: `cutaway_${idx + 1}`,
      clipPath,
      durationSec: 2.4,
      fxPack: params.fxPack,
      beatIndex: idx + 2,
      tokens: params.tokens,
      isCompact: params.isCompact,
    }),
  );

  if (clippedCutaways.length > 0) {
    const result: ShotInput[] = [];
    // Interleave Diffusion cutaways naturally between 3D device beats for dynamic hybrid pacing.
    const insertAfterIndices = [1, 3, 5];
    let cIdx = 0;
    for (let i = 0; i < ordered.length; i++) {
      result.push(ordered[i]!);
      if (cIdx < clippedCutaways.length && insertAfterIndices.includes(i)) {
        result.push(clippedCutaways[cIdx]!);
        cIdx += 1;
      }
    }
    while (cIdx < clippedCutaways.length) {
      result.splice(Math.max(1, result.length - 1), 0, clippedCutaways[cIdx]!);
      cIdx += 1;
    }
    ordered = result;
  }

  // Ensure first shot never carries a transitionIn.
  if (ordered[0] && ordered[0].transitionIn) {
    delete ordered[0].transitionIn;
  }

  let updatedOverlays = params.overlays;
  if (params.closingPath) {
    const endIdx = ordered.findIndex((s) => s.id === "endcard");
    if (endIdx >= 0) {
      const upgradedEndcard: ShotInput = {
        id: "endcard",
        kind: "footage",
        durationSec: Math.max(2.6, endcard.durationSec),
        edgeScrims: [
          { position: "top", colorRgb: [10, 14, 24], opacity: 0.62, heightRatio: 0.48 },
          { position: "bottom", colorRgb: [10, 14, 24], opacity: 0.66, heightRatio: 0.52 },
        ],
        footage: {
          path: path.resolve(params.closingPath),
          startSec: 0,
          playbackRate: 1.0,
          fit: "cover",
          keepAudio: false,
          holdEndFrame: true,
          dim: 0.28,
          vignette: 0.26,
          sourceKind: "diffusion",
        },
        ...(endcard.transitionIn ? { transitionIn: endcard.transitionIn } : {}),
      };
      ordered[endIdx] = upgradedEndcard;
      updatedOverlays = params.overlays.map((ov) => {
        if (ov.shotId !== "endcard") return ov;
        if (ov.kind === "headline" || ov.kind === "subheadline" || ov.kind === "eyebrow") {
          return {
            ...ov,
            colorRgb: [248, 250, 252] as RgbTuple,
            textShadow: true,
          };
        }
        return ov;
      });
    }
  }

  // Avoid duplicate adjacent motion presets if reordering caused two device shots with same preset to touch.
  let prevDevicePreset: string | undefined;
  const fallbackRotation = ["hero_three_quarter", "orbit_showcase", "tilt_settle", "focus_zoom"] as const;
  let fbIdx = 0;
  for (const shot of ordered) {
    if (shot.kind !== "device" || !shot.motion) continue;
    const curPreset = shot.motion.preset;
    if (curPreset && curPreset === prevDevicePreset) {
      const nextPreset = fallbackRotation.find((p) => p !== curPreset) ?? fallbackRotation[fbIdx % fallbackRotation.length]!;
      fbIdx += 1;
      shot.motion = { ...shot.motion, preset: nextPreset };
    }
    prevDevicePreset = shot.motion.preset;
  }

  return { shots: ordered, overlays: updatedOverlays };
}

/**
 * Generates a complete, strict-critique-clean (`0 errors`, `0 warnings`) `schemaVersion: "2.0"`
 * commercial scene from a measured `UiStoryboardMap`, 4 orthogonal creative axes
 * (`style` x `cameraPack` x `textPack` x `fxPack`), and optional multi-clip Diffusion
 * footage interleaved via `narrativeArc`.
 */
export function composeFromApp(options: ComposeFromAppOptions): SceneConfigV2Input {
  if (!options || !options.uiMap || !options.uiMap.media || !options.uiMap.media.path.trim()) {
    throw new Error("composeFromApp requires a valid UiStoryboardMap produced by analyzeAppDeep().");
  }
  const { uiMap } = options;
  if (!Number.isFinite(uiMap.cleanEndSec) || uiMap.cleanEndSec <= uiMap.cleanStartSec) {
    throw new Error(
      `Invalid UiStoryboardMap clean bounds [${String(uiMap.cleanStartSec)}, ${String(uiMap.cleanEndSec)}].`,
    );
  }

  const adaptiveAxes = resolveAdaptiveStoryAxes(uiMap);
  const style = assertValidAxis(options.style ?? adaptiveAxes.style, STORY_STYLE_IDS, "style");
  const cameraPack = assertValidAxis(
    options.cameraPack ?? adaptiveAxes.cameraPack,
    CAMERA_PACK_IDS,
    "cameraPack",
  );
  const textPack = assertValidAxis(
    options.textPack ?? adaptiveAxes.textPack,
    TEXT_PACK_IDS,
    "textPack",
  );
  const fxPack = assertValidAxis(options.fxPack ?? adaptiveAxes.fxPack, FX_PACK_IDS, "fxPack");
  const cutawayPaths = (options.diffusionCutawayPaths ?? []).filter((p) => p.trim().length > 0);
  const effectiveArc = resolveEffectiveNarrativeArc(options.narrativeArc, uiMap, cutawayPaths.length);
  const hasMultiFootage =
    Boolean(options.diffusionHookPath) || cutawayPaths.length > 0 || Boolean(options.diffusionClosingPath);

  const aspectRatio: AspectRatioId = options.aspectRatio ?? "9:16";
  if (!Object.hasOwn(ASPECT_RESOLUTIONS, aspectRatio)) {
    throw new Error(
      `Invalid aspectRatio "${String(aspectRatio)}". Valid options: ${Object.keys(ASPECT_RESOLUTIONS).join(", ")}`,
    );
  }
  const resolution = options.resolution
    ? { width: Math.round(options.resolution.width), height: Math.round(options.resolution.height) }
    : { ...ASPECT_RESOLUTIONS[aspectRatio] };
  if (
    !Number.isInteger(resolution.width) ||
    !Number.isInteger(resolution.height) ||
    resolution.width < 64 ||
    resolution.width > 3840 ||
    resolution.height < 64 ||
    resolution.height > 3840
  ) {
    throw new Error(`Invalid resolution ${resolution.width}x${resolution.height} (expected 64..3840).`);
  }

  const fps = options.fps ?? 30;
  if (!Number.isInteger(fps) || fps < 1 || fps > 60) {
    throw new Error(`Invalid fps "${String(fps)}" (expected integer in 1..60).`);
  }

  const safeZone: SafeZonePresetId = options.safeZone ?? "none";
  const aspectNum = resolution.width / resolution.height;
  const isStackedVertical = resolution.height >= resolution.width * 1.45;
  const isFourFive = resolution.height > resolution.width * 1.1 && !isStackedVertical;
  const hasSocialSafeZone = safeZone !== "none";
  const isCompact = Math.min(resolution.width, resolution.height) < 600;

  const tokens = buildStyleTokens(style, uiMap.recommendedPalette, aspectNum);
  const beats = selectNarrativeBeats(uiMap);

  const { shots: baseShots, textSafeDeviceShotIds, deviceTextSlots } = buildCameraShots({
    cameraPack,
    fxPack,
    tokens,
    beats,
    uiMap,
    isStackedVertical,
    isFourFive,
    hasSocialSafeZone,
    isCompact,
    ...(options.diffusionHookPath ? { diffusionHookPath: options.diffusionHookPath } : {}),
    ...(options.diffusionHookDurationSec !== undefined
      ? { diffusionHookDurationSec: options.diffusionHookDurationSec }
      : {}),
  });

  const textOverlays = buildTextOverlays({
    textPack,
    tokens,
    beats,
    textSafe: textSafeDeviceShotIds,
    deviceTextSlots,
    isStackedVertical,
    hasSocialSafeZone,
    hasDiffusionHook: Boolean(options.diffusionHookPath),
    brand: options.brand?.trim() || "Trải nghiệm ngay",
    cta: options.cta?.trim() || "Khám phá ngay",
    ...(options.logoPath ? { logoPath: options.logoPath } : {}),
    ...(options.copy ? { copy: options.copy } : {}),
  });

  const fxOverlays = buildFxOverlays({
    fxPack,
    tokens,
    beats,
    isVertical: isStackedVertical,
    hotspotShotId: "hotspot_hero",
    closingShotId: "closing_flow",
    proofShotId: "proof_metric",
  });

  const { shots, overlays } = applyNarrativeArcAndFootage({
    shots: baseShots,
    overlays: [...textOverlays, ...fxOverlays],
    arc: effectiveArc,
    cutawayPaths,
    ...(options.diffusionClosingPath ? { closingPath: options.diffusionClosingPath } : {}),
    fxPack,
    tokens,
    isCompact,
  });

  const transitionTimingMode = options.voiceoverPath || hasMultiFootage ? "preserve_total" : "overlap";

  const audio = buildAudioConfig({
    shots,
    fxPack,
    transitionTimingMode,
    ...(options.voiceoverPath ? { voiceoverPath: options.voiceoverPath } : {}),
    ...(options.bgmPath ? { bgmPath: options.bgmPath } : {}),
  });

  const scene: SceneConfigV2Input = {
    schemaVersion: "2.0",
    ...(options.deviceId ? { deviceId: options.deviceId } : {}),
    resolution,
    fps,
    safeZone,
    transitionTimingMode,
    lighting: { preset: tokens.lightingPreset },
    shadow: { ...tokens.shadow },
    typographyPreset: tokens.typographyPreset,
    background: structuredClone(tokens.background),
    backgroundOrbs: tokens.backgroundOrbs.map((o) => ({
      ...o,
      colorRgb: [...o.colorRgb] as RgbTuple,
    })),
    edgeScrims: tokens.edgeScrims.map((s) => ({
      ...s,
      colorRgb: [...s.colorRgb] as RgbTuple,
    })),
    shots,
    overlays,
    audio,
  };

  // Validate full schema + normalization invariants before returning.
  normalizeScene(scene);
  return scene;
}
