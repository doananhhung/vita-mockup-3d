import { hashContent } from "../media/identity.js";
import { resolveRuntimeConfig, type RuntimeConfig } from "../config.js";
import { createLayerClips, prepareDeviceClip, type LayerClip } from "../media/screen.js";
import type { NormalizedTimeline, ResolvedDeviceLayer, ResolvedShot } from "../scene/schema.js";
import { createOverlayMeasurer } from "./overlay.js";
import { cutSides, isReplaced, readGrey, uncutRegion, type Grey } from "./effect-content.js";
import { computeEffectiveDeviceOpacity } from "./compose-frame.js";
import { placeEmphasis, placeRing, type PlacedEmphasis } from "./emphasis.js";
import { normalizeScene } from "../scene/schema.js";
import type { AnySceneConfigInput } from "../scene/schema.js";
import type { Popout } from "../sequence/schema.js";
import {
  describeMiss,
  placePopout,
  project as projectPoint,
  regionAt,
  surfaceOf,
  type CardMiss,
  type CardSurface,
  type LiveCard,
  type ProjectedCard,
} from "../sequence/popout.js";
import {
  applyActions,
  buildDevicePass1SetupJson,
  computeDeviceFramePose,
  foldRigJson,
  loadHdrAssetsForShots,
  loadModelAssets,
  loadWasmBindings,
  projectedCard,
} from "./renderer.js";

/** Fractions of the recording to take off the left, top, right and bottom of a region. */
export type Inset = [number, number, number, number];
export interface CardCheck {
  shown: number;
  missed: number;
  /** The first frame of the shot in which the card cannot be drawn. */
  first?: { frame: number; timeSec: number; miss: CardMiss };
}
export interface CardFix {
  inset: Inset;
  width?: number;
}

const PROBE_PIXELS = 360 * 640;
/** Insets tried for a repair. More than this would change what the card shows. */
const INSET_STEP = 0.0025,
  INSET_MAX = 0.1;

function gcd(a: number, b: number): number {
  return b ? gcd(b, a % b) : a;
}
/** A smaller size with exactly the same shape, or the size itself. */
function probeSize(width: number, height: number) {
  const unit = gcd(width, height);
  const k = Math.min(unit, Math.max(1, Math.floor(Math.sqrt((PROBE_PIXELS / (width * height)) * unit * unit))));
  return { width: (width / unit) * k, height: (height / unit) * k };
}

/** Projections do not depend on the size, coverage does: near an edge the small picture has no answer. */
function enlarge(small: CardSurface, factor: number): CardSurface {
  return {
    screens: small.screens.map((s) => ({
      ...s,
      homography_px_to_uv: s.homography_px_to_uv.map((v, i) => (i % 3 === 2 ? v : v / factor)) as typeof s.homography_px_to_uv,
    })),
    coverage(x, y) {
      const cx = Math.floor((x + 0.5) / factor),
        cy = Math.floor((y + 0.5) / factor),
        value = small.coverage(cx, cy);
      if (value !== 0 && value !== 255) return undefined;
      for (let j = -1; j <= 1; j++)
        for (let i = -1; i <= 1; i++) if (small.coverage(cx + i, cy + j) !== value) return undefined;
      return value;
    },
  };
}

export function insetCard<T extends LiveCard | Popout>(card: T, [l, t, r, b]: Inset): T {
  const cut = ([x, y, w, h]: Popout["rect"]): Popout["rect"] => [x + l, y + t, w - l - r, h - t - b];
  if (!("effect" in card)) return { ...card, rect: cut(card.rect) };
  return {
    ...card,
    effect: { ...card.effect, rect: cut(card.effect.rect) },
    ...(card.track ? { track: card.track.map((p) => ({ ...p, rect: cut(p.rect) })) } : {}),
    ...(card.rows ? { rows: Object.fromEntries(Object.entries(card.rows).map(([i, y]) => [i, y + t])) } : {}),
  };
}

/**
 * Checks the card of a one-shot scene in every frame, with the renderer's own decision and without
 * drawing or decoding pictures. A small picture settles most frames, a full-size one the others.
 */
export async function openCardCheck(scene: AnySceneConfigInput, options?: Partial<RuntimeConfig>) {
  const { timeline } = await applyActions(normalizeScene(scene));
  return openShotCheck(timeline, timeline.shots[0]!, resolveRuntimeConfig(options));
}

/** The same for one shot of a prepared scene. `known`: recordings that are open already. */
async function openShotCheck(timeline: NormalizedTimeline, shot: ResolvedShot, runtime: RuntimeConfig, known?: ReadonlyMap<ResolvedDeviceLayer, LayerClip>) {
  const { width, height } = timeline.resolution,
    { fps } = timeline;
  const small = probeSize(width, height),
    factor = width / small.width;
  const prepare = createLayerClips(fps, runtime, []);
  const clips = new Map<ResolvedDeviceLayer, LayerClip>();
  const models = new Map<ResolvedDeviceLayer, Awaited<ReturnType<typeof loadModelAssets>>>();
  for (const device of shot.devices) {
    const model = await loadModelAssets(device.deviceId);
    models.set(device, model);
    const clip = known?.get(device) ?? await prepareDeviceClip(prepare, device, model.meta, shot.frameCount, 'shot "' + shot.id + '"');
    if (clip) clips.set(device, clip);
  }
  const hdr = await loadHdrAssetsForShots([shot]);
  const wasm = loadWasmBindings();
  type Session = InstanceType<typeof wasm.MockupSession>;
  const sessions = new Map<ResolvedDeviceLayer, Session>();
  const surfaces = new Map<string, CardSurface>();

  function surface(device: ResolvedDeviceLayer, frame: number, full: boolean): CardSurface {
    const { meta, glbBytes } = models.get(device)!;
    const main = meta.screens[0];
    const pose = JSON.stringify(
      computeDeviceFramePose(
        device, shot.frameCount, frame, fps, width / height, meta.dimensionsMeters.height,
        main ? { widthMeters: main.widthMeters, heightMeters: main.heightMeters } : undefined,
      ),
    );
    const key = shot.devices.indexOf(device) + (full ? "f" : "s") + pose;
    const known = surfaces.get(key);
    if (known) return known;
    let session = sessions.get(device);
    if (!session) {
      session = new wasm.MockupSession(glbBytes, hdr.get(device.lighting.envPreset)!.hdrBytes, foldRigJson(meta));
      sessions.set(device, session);
    }
    // Shadows change neither the projection nor the visible glass.
    const setup = buildDevicePass1SetupJson(
      { ...timeline, resolution: full ? timeline.resolution : small },
      { ...device, shadow: { ...device.shadow, mode: "none" } },
      full ? runtime : { ...runtime, msaaSamples: 1 },
    );
    const handle = session.render_pass1_frame(setup, pose);
    try {
      const found = surfaceOf({
        metaJson: handle.meta_json,
        screenAlpha: handle.screen_alpha(),
        bodyRgba: new Uint8Array(),
        glassSpec: new Uint8Array(),
      });
      const result = full || factor === 1 ? found : enlarge(found, factor);
      surfaces.set(key, result);
      return result;
    } finally {
      handle.free();
    }
  }
  function project(card: LiveCard | Popout): { card: ProjectedCard; device: ResolvedDeviceLayer; clip: LayerClip } {
    const live = "effect" in card;
    const device = live ? shot.devices.find((d) => d.id === card.device) : shot.devices[0];
    const clip = device && clips.get(device);
    if (!clip) throw Error('Shot "' + shot.id + '": the card needs a screen recording');
    return { device, clip, card: live ? projectedCard(shot, card, clips) : { effect: card, fit: clip.fit } };
  }
  function place({ card, device, clip }: ReturnType<typeof project>, frame: number, exact: boolean) {
    const has = clip.frames[frame]!.hold !== "after" || clip.segment.holdEndFrame;
    const at = (full: boolean) => placePopout(card, frame / fps, surface(device, frame, full), Boolean(has), width, height, frame);
    const quick = at(false);
    return quick.state === "unsure" && exact ? at(true) : quick;
  }
  function framesOf(card: ProjectedCard) {
    return Array.from({ length: shot.frameCount }, (_, i) => i).filter(
      (i) => i / fps >= card.effect.startSec && i / fps < card.effect.endSec,
    );
  }
  return {
    clips,
    /** Where the display of a phone is in one frame. Exact places; near an edge of the glass only `full` knows what shows. */
    surface,
    /** With `firstOnly`, stops at the first miss. */
    check(input: LiveCard | Popout, firstOnly = false): CardCheck {
      const target = project(input);
      const result: CardCheck = { shown: 0, missed: 0 };
      for (const frame of framesOf(target.card)) {
        const p = place(target, frame, true);
        if (p.state === "shown") result.shown++;
        if (p.state !== "miss") continue;
        result.missed++;
        result.first ??= { frame, timeSec: frame / fps, miss: p };
        if (firstOnly) break;
      }
      return result;
    },
    /** The smallest change of region, and of width if needed, with which every frame clearly works. */
    repair(input: LiveCard | Popout): CardFix | undefined {
      let base = input,
        width: number | undefined;
      const target = project(input);
      const frames = framesOf(target.card);
      if ("effect" in input) {
        let widest = 0;
        for (const f of frames) {
          const p = place(target, f, false);
          if (p.state === "miss" && p.reason === "TOO_WIDE") widest = Math.max(widest, p.measured!);
        }
        if (widest) {
          width = Math.min(1, Math.ceil(widest * 1000 + 1) / 1000);
          base = { ...input, width };
        }
      }
      const works = (inset: Inset) => {
        const trial = project(insetCard(base, inset));
        const { rect } = trial.card.effect;
        if (rect[2] <= 0 || rect[3] <= 0) return false;
        for (const [i, f] of frames.entries()) {
          const { state } = place(trial, f, false);
          if (state === "idle" || state === "shown") continue;
          // The next trial most likely fails here as well.
          frames.splice(i, 1);
          frames.unshift(f);
          return false;
        }
        return true;
      };
      const found = (inset: Inset): CardFix => ({ inset, ...(width === undefined ? {} : { width }) });
      if (works([0, 0, 0, 0])) return found([0, 0, 0, 0]);
      const [, , w, h] = target.card.effect.rect;
      const loss = ([l, t, r, b]: Inset) => 1 - ((w - l - r) * (h - t - b)) / (w * h);
      for (let n = 1; n * INSET_STEP <= INSET_MAX + 1e-9; n++) {
        const d = n * INSET_STEP;
        const inset = Array.from({ length: 15 }, (_, i) => [1, 2, 4, 8].map((bit) => ((i + 1) & bit ? d : 0)) as Inset)
          .sort((a, b) => loss(a) - loss(b))
          .find(works);
        if (inset) return found(inset);
      }
      return undefined;
    },
    close() {
      for (const s of sessions.values()) s.free();
      sessions.clear();
    },
  };
}

export type EmphasisIssueCode =
  | "EMPHASIS_NOT_VISIBLE"
  | "EMPHASIS_LOST"
  | "EMPHASIS_CUT_OFF"
  | "EMPHASIS_REPEATS_UI"
  | "EMPHASIS_CUTS_UI"
  | "EMPHASIS_UI_CHANGED"
  | "EMPHASIS_COVERED"
  | "EMPHASIS_UNDER_TEXT";
export interface EmphasisIssue {
  code: EmphasisIssueCode;
  severity: "error" | "warning";
  shotId: string;
  emphasisId: string;
  /** Second of the shot, and of the finished video, at which it is seen first. */
  shotSec: number;
  timeSec: number;
  measured?: number;
  limit?: number;
  message: string;
  suggestedFix: string;
}

type Bounds = [number, number, number, number];
const boundsOf = (points: ReadonlyArray<readonly [number, number]>): Bounds => {
  const [xs, ys] = [points.map((p) => p[0]), points.map((p) => p[1])];
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
};
/** Share of `a` that lies under `b`. */
const covered = (a: Bounds, b: Bounds) =>
  (Math.max(0, Math.min(a[2], b[2]) - Math.max(a[0], b[0])) * Math.max(0, Math.min(a[3], b[3]) - Math.max(a[1], b[1]))) / Math.max(1e-6, (a[2] - a[0]) * (a[3] - a[1]));
const seconds = (value: number) => String(Number(value.toFixed(2)));

/** More of the source than this next to its lifted copy reads as the same control twice. */
const REPEAT_SHARE = 0.35;
/** A phone fainter than this no longer shows a second control. */
const FAINT = 0.35;

/** A page that changes this shortly before an effect is half gone is not noticed under it. */
const STAYS_SEC = 0.1;
/** A shorter effect is gone before a viewer has found it. */
const LEAST_SEC = 0.5;

interface ContentLook {
  item: PlacedEmphasis;
  clip: LayerClip;
  /** The frames of the shot in which it is on, and those looked at closely. */
  frames: readonly number[];
  close: readonly number[];
  report: (issue: Pick<EmphasisIssue, "code" | "severity" | "message" | "suggestedFix"> & { measured?: number; limit?: number }, frame: number) => void;
}
type Pictures = ReadonlyMap<number, Grey>;

/** Reads each recording once for all effects: a file is decoded from its start every time. */
async function lookAtContents(looks: readonly ContentLook[], fps: number): Promise<void> {
  const byClip = new Map<string, ContentLook[]>();
  for (const look of looks) byClip.set(look.clip.segment.path, [...(byClip.get(look.clip.segment.path) ?? []), look]);
  for (const same of byClip.values()) {
    const { clip } = same[0]!;
    const indices = (framesOf: (look: ContentLook) => readonly number[]) =>
      [...new Set(same.flatMap((look) => framesOf(look).map((frame) => look.clip.frames[frame]!.sourceIndex)))].sort((a, b) => a - b);
    const sharp = await readGrey(clip, indices(({ item, close }) => (item.spec.type === "card" ? close : [])), "read");
    const coarse = await readGrey(clip, indices((look) => (staysInPlace(look) ? look.frames : [])), "compare");
    for (const look of same) lookAtContent(look, sharp, coarse, fps);
  }
}

/** A region that moves is looked for in every picture already. */
const staysInPlace = ({ item: { spec }, clip }: ContentLook) => !spec.follow && !spec.track && !clip.probe.timeline.still;

/** Looks at the recording under an effect: letters cut by the edge of a card, and a page that is replaced while the effect stays. */
function lookAtContent(look: ContentLook, sharp: Pictures, coarse: Pictures, fps: number): void {
  const { item: { spec, card }, clip, frames, close, report } = look;
  const sourceOf = (frame: number) => clip.frames[frame]!.sourceIndex;
  const unique = (list: readonly number[]) => [...new Set(list.map(sourceOf))].sort((a, b) => a - b);
  if (spec.type === "card" && close.length > 0) {
    const seen = close.filter((frame) => regionAt(card, frame));
    const cuts = seen.map((frame) => cutSides([sharp.get(sourceOf(frame))!], regionAt(card, frame)!));
    const sides = (["left", "top", "right", "bottom"] as const).filter((side) => cuts.filter((cut) => cut.includes(side)).length > seen.length / 2);
    if (sides.length > 0) {
      const fixed = spec.follow || spec.track ? undefined : uncutRegion(unique(seen).map((index) => sharp.get(index)!), spec.region);
      report({
        code: "EMPHASIS_CUTS_UI", severity: "warning",
        message: `the ${sides.join(" and ")} ${sides.length > 1 ? "edges go" : "edge goes"} through text or controls of the app, so the card shows them cut in half`,
        suggestedFix: fixed ? `Try region ${JSON.stringify(fixed)}, which cuts nothing, then validate and look again.` : "Make the region end between two lines or controls.",
      }, seen[cuts.findIndex((cut) => cut.includes(sides[0]!))]!);
    }
  }
  if (!staysInPlace(look) || frames.length < 2) return;
  const middle = frames[frames.length >> 1]!;
  const other = (frame: number) => isReplaced(coarse.get(sourceOf(middle))!, coarse.get(sourceOf(frame))!, spec.region);
  const after = frames.find((frame) => frame > middle && other(frame));
  const before = frames.filter((frame) => frame < middle && other(frame)).at(-1);
  const [from, to] = [spec.startSec + spec.easeSec / 2, spec.endSec - spec.easeSec / 2];
  const late = after !== undefined && to - after / fps >= STAYS_SEC - 1e-6 ? after : undefined;
  const early = before !== undefined && (before + 1) / fps - from >= STAYS_SEC - 1e-6 ? before : undefined;
  if (late === undefined && early === undefined) return;
  const start = early === undefined ? spec.startSec : Math.ceil(((early + 1) / fps) * 100 - 1e-6) / 100;
  const end = late === undefined ? spec.endSec : Math.floor((late / fps) * 100 + 1e-6) / 100;
  const change = late === undefined ? `only appears at ${seconds(start)} s of the shot, ${seconds(start - spec.startSec)} s after it starts` : `is replaced at ${seconds(end)} s of the shot, but it stays ${seconds(spec.endSec - end)} s longer`;
  report({
    code: "EMPHASIS_UI_CHANGED", severity: "warning", measured: Number((late === undefined ? start - spec.startSec : spec.endSec - end).toFixed(2)), limit: STAYS_SEC,
    message: `the page it points at ${change}${late !== undefined && early !== undefined ? `, and it starts before the page is there (${seconds(start)} s)` : ""}`,
    suggestedFix: end - start < LEAST_SEC
      ? `That page is on for ${seconds(end - start)} s only: show it for longer (a slower or earlier part of the recording), use follow if it scrolls, or leave the effect out.`
      : `Set ${[...(early === undefined ? [] : [`startSec ${seconds(start)}`]), ...(late === undefined ? [] : [`endSec ${seconds(end)}`])].join(" and ")}, or use follow if the page scrolls.`,
  }, late ?? spec.startSec * fps);
}

/**
 * Looks at every ring and card of a scene in the frames in which it is shown, with the decisions of the
 * renderer and before anything is rendered. It reports all problems at once. Every tenth of a second is looked at,
 * because placing a phone takes about 50 ms; a card that fails between two looks still stops the render.
 * Shots in `drawn` were rendered before, so only what text and other effects do to them is looked at.
 */
export async function checkEmphasis(
  timeline: NormalizedTimeline,
  runtime: RuntimeConfig,
  ready: { clips?: ReadonlyMap<ResolvedDeviceLayer, LayerClip>; placed?: ReadonlyMap<ResolvedShot, PlacedEmphasis[]>; drawn?: ReadonlySet<ResolvedShot> } = {},
): Promise<EmphasisIssue[]> {
  if (!timeline.shots.some((shot) => shot.emphasis)) return [];
  const clips = new Set(timeline.shots.flatMap((shot) => shot.devices.flatMap((device) => (device.screenSegment ? [device.screenSegment.path] : []))));
  const files = await Promise.all([...clips].map((file) => hashContent(file).catch(() => null)));
  const key = JSON.stringify([timeline.fps, timeline.resolution, timeline.safeZone, timeline.shots, timeline.overlays, files]);
  // The critique and the render that follows it ask the same.
  if (last?.key !== key || (last.partly && !ready.drawn?.size)) {
    const issues = lookAtEmphasis(timeline, runtime, ready);
    last = { key, partly: Boolean(ready.drawn?.size), issues };
    issues.catch(() => { last = undefined; });
  }
  return last.issues;
}

let last: { key: string; partly: boolean; issues: Promise<EmphasisIssue[]> } | undefined;

async function lookAtEmphasis(timeline: NormalizedTimeline, runtime: RuntimeConfig, ready: Parameters<typeof checkEmphasis>[2] & {}): Promise<EmphasisIssue[]> {
  const issues: EmphasisIssue[] = [];
  const contents: ContentLook[] = [];
  const { fps, resolution: { width, height } } = timeline;
  const measurer = await createOverlayMeasurer({ width, height, overlays: timeline.overlays, layoutSafeZone: timeline.safeZone });
  for (const shot of timeline.shots) {
    if (!shot.emphasis) continue;
    const check = await openShotCheck(timeline, shot, runtime, ready.clips);
    try {
      const items = ready.placed?.get(shot) ?? await placeEmphasis(shot, check.clips, fps);
      /** Boxes of what is drawn, by effect, in the frames looked at more closely. */
      const drawn: Array<{ item: PlacedEmphasis; at: Map<number, { box: Bounds; target: Bounds }> }> = [];
      for (const item of items) {
        const { spec, card, index } = item;
        const device = shot.devices[index]!;
        const clip = check.clips.get(device)!;
        const name = `Shot "${shot.id}", ${spec.type} "${spec.id}"`;
        const report = (issue: Pick<EmphasisIssue, "code" | "severity" | "message" | "suggestedFix"> & { measured?: number; limit?: number }, frame: number) =>
          issues.push({ shotId: shot.id, emphasisId: spec.id, shotSec: frame / fps, timeSec: (shot.outputStartFrame + frame) / fps, ...issue, message: `${name}: ${issue.message}` });
        const frames = Array.from({ length: shot.frameCount }, (_, i) => i).filter((i) => i / fps >= spec.startSec && i / fps < spec.endSec);
        const boxes = new Map<number, { box: Bounds; target: Bounds }>();
        const look = (frame: number) => {
          const has = clip.frames[frame]!.hold !== "after" || Boolean(clip.segment.holdEndFrame);
          if (spec.type === "ring") return placeRing(card, frame, check.surface(device, frame, false), has, width, height);
          if (!regionAt(card, frame)) return { state: "lost" as const };
          const quick = placePopout(card, frame / fps, check.surface(device, frame, false), has, width, height, frame);
          return quick.state === "unsure" ? placePopout(card, frame / fps, check.surface(device, frame, true), has, width, height, frame) : quick;
        };
        const settled = (frame: number) => frame / fps >= spec.startSec + spec.easeSec && frame / fps <= spec.endSec - spec.easeSec;
        const calm = frames.filter(settled);
        const close = new Set([0.05, 0.5, 0.95].flatMap((p) => { const f = calm[Math.floor(p * calm.length)]; return f === undefined ? [] : [f]; }));
        const lost = frames.filter((frame) => !regionAt(card, frame));
        const step = Math.max(1, Math.round(fps / 10));
        const sampled = frames.filter((frame, i) => close.has(frame) || (!ready.drawn?.has(shot) && (i % step === 0 || i === frames.length - 1)));
        let missed: { frame: number; miss: CardMiss } | undefined;
        let misses = 0, shown = 0, faint = 0;
        let cut: number | undefined;
        let repeated: { frame: number; share: number } | undefined;
        for (const frame of sampled) {
          const opacity = computeEffectiveDeviceOpacity(device, frame, fps);
          if (opacity < 0.05) faint++;
          const place = look(frame);
          if (place.state === "miss") {
            misses++;
            missed ??= { frame, miss: place };
          } else if (place.state === "shown") {
            shown++;
            if ("corners" in place) {
              if (place.cut) cut ??= frame;
              if (close.has(frame)) boxes.set(frame, { box: boundsOf(place.corners), target: boundsOf(place.corners) });
            } else if (close.has(frame)) {
              const { inv, matrix, left, right, top, bottom, cx, cy, dx, dy, scale } = place;
              const target = boundsOf(([[left, top], [right, top], [right, bottom], [left, bottom]] as const).map(([u, v]) => projectPoint(inv, u, v)));
              boxes.set(frame, { box: [place.l, place.a, place.endX, place.endY], target });
              // The part of the source that the lifted copy leaves in view.
              let seen = 0;
              const steps = 12;
              for (let j = 0; j < steps; j++) for (let i = 0; i < steps; i++) {
                const [px, py] = projectPoint(inv, left + ((right - left) * (i + 0.5)) / steps, top + ((bottom - top) * (j + 0.5)) / steps);
                if (px < 0 || py < 0 || px > width || py > height) continue;
                const [u, v] = projectPoint(matrix, cx + (px - cx - dx) / scale, cy + (py - cy - dy) / scale);
                if (!(u >= left && u <= right && v >= top && v <= bottom)) seen++;
              }
              const share = seen / steps ** 2;
              if (opacity >= FAINT && share > REPEAT_SHARE && share > (repeated?.share ?? 0)) repeated = { frame, share };
            }
          }
        }
        drawn.push({ item, at: boxes });
        const soft = spec.whenHidden === "hide";
        const all = sampled.length === 0 || shown === 0;
        if (frames.length === 0) report({ code: "EMPHASIS_NOT_VISIBLE", severity: "error", message: `no frame lies between ${seconds(spec.startSec)} and ${seconds(spec.endSec)} s`, suggestedFix: "Make it last longer." }, 0);
        else if (sampled.length > 0 && faint === sampled.length) report({ code: "EMPHASIS_NOT_VISIBLE", severity: "error", message: "its phone is invisible the whole time", suggestedFix: "Change its time, or the opacity of the phone." }, frames[0]!);
        if (lost.length > 0) {
          const first = lost[0]!, back = frames.find((f) => f > first && !lost.includes(f));
          report({
            code: "EMPHASIS_LOST", severity: soft && !all ? "warning" : "error", measured: lost.length, limit: 0,
            message: `the followed region is hidden or could not be told from a similar one in ${lost.length} of ${frames.length} frames, first at ${seconds(first / fps)} s of the shot${back === undefined ? "" : `, back at ${seconds(back / fps)} s`}`,
            suggestedFix: soft && !all ? "It is left out in those frames, as whenHidden says." : "End or start it at that time, set follow.region to a larger patch that moves with the region, give a track, or accept the gap with whenHidden \"hide\".",
          }, first);
        }
        if (missed) {
          const { frame, miss } = missed;
          let fix = miss.reason === "OFF_OUTPUT" || miss.reason === "OUTSIDE_PICTURE" ? "Keep the region in the picture: change the camera or viewport, the region, or its time." : "Change the region, the pose of the phone, or the time.";
          if (spec.type === "card" && card.live) {
            // A region that is both cut off and wider than the card needs both changed.
            const wider = () => { const fix = check.repair({ ...card.live!, width: 1 }); return fix && { ...fix, width: 1 }; };
            const repair = check.repair(card.live) ?? wider();
            if (repair) {
              const parts = [
                ...(repair.inset.some(Boolean) ? [spec.track || spec.follow ? `make the region smaller by ${JSON.stringify(repair.inset)} (left, top, right, bottom)` : `region ${JSON.stringify(insetCard(card.live, repair.inset).effect.rect.map((v) => Number(v.toFixed(4))))}`] : []),
                ...(repair.width === undefined ? [] : [`width ${repair.width}`]),
              ];
              if (parts.length > 0) fix = `This works in every frame: ${parts.join(", ")}.`;
            }
          }
          report({
            code: "EMPHASIS_NOT_VISIBLE", severity: soft && !all ? "warning" : "error",
            ...(miss.measured === undefined ? {} : { measured: miss.measured }), ...(miss.limit === undefined ? {} : { limit: miss.limit }),
            message: `${misses} of ${sampled.length} frames looked at cannot show it, first at ${seconds(frame / fps)} s of the shot: ${describeMiss(miss)} [${miss.reason}]`,
            suggestedFix: soft && !all ? "It is left out in those frames, as whenHidden says." : `${fix}${spec.type === "ring" ? " Or accept the gap with whenHidden \"hide\"." : ""}`,
          }, frame);
        }
        if (cut !== undefined) report({ code: "EMPHASIS_CUT_OFF", severity: "warning", message: `part of the region is outside the frame at ${seconds(cut / fps)} s of the shot`, suggestedFix: "Move the phone or the camera if the whole target should be seen." }, cut);
        if (repeated && spec.type === "card" && !spec.allowDuplicate) {
          report({
            code: "EMPHASIS_REPEATS_UI", severity: "warning", measured: Number(repeated.share.toFixed(2)), limit: REPEAT_SHARE,
            message: `the card and ${Math.round(repeated.share * 100)}% of the same part on the phone are in view together, so the control seems to be there twice`,
            suggestedFix: "Let the card lie over its source (a larger area), use a ring, bring the camera closer with action, or fade the phone. If it is wanted, set allowDuplicate true.",
          }, repeated.frame);
        }
        // What was drawn before has been looked at before.
        if (shown > 0 && !ready.drawn?.has(shot)) contents.push({ item, clip, frames, close: [...close].sort((a, b) => a - b), report });
        const text = [...boxes].flatMap(([frame, { box, target }]) =>
          measurer.measureAtTime((shot.outputStartFrame + frame) / fps)
            .filter((placement) => !placement.overlay.allowScreenOverlap)
            .map(({ overlay, rect }) => ({ frame, id: overlay.id, share: covered(spec.type === "card" ? box : target, [rect.x, rect.y, rect.x + rect.width, rect.y + rect.height]) }))
            .filter(({ share }) => share > 0.05))[0];
        if (text) report({ code: "EMPHASIS_UNDER_TEXT", severity: "warning", measured: Number(text.share.toFixed(2)), limit: 0.05, message: `text "${text.id}" covers ${Math.round(text.share * 100)}% of it`, suggestedFix: "Move the text or the phone, or give them different times." }, text.frame);
      }
      for (const [i, below] of drawn.entries()) for (const above of drawn.slice(i + 1)) {
        if (above.item.spec.type !== "card" || above.item.index < below.item.index) continue;
        for (const [frame, { box, target }] of below.at) {
          const t = frame / fps;
          if (t < above.item.spec.startSec || t >= above.item.spec.endSec) continue;
          const over = above.at.get(frame) ?? [...above.at.values()][0];
          const share = over ? covered(below.item.spec.type === "card" ? box : target, over.box) : 0;
          if (share <= 0.2) continue;
          issues.push({
            code: "EMPHASIS_COVERED", severity: "warning", shotId: shot.id, emphasisId: below.item.spec.id, shotSec: t, timeSec: (shot.outputStartFrame + frame) / fps, measured: Number(share.toFixed(2)), limit: 0.2,
            message: `Shot "${shot.id}", ${below.item.spec.type} "${below.item.spec.id}": the card "${above.item.spec.id}" covers ${Math.round(share * 100)}% of it`,
            suggestedFix: "Give them different times or places, or change their order.",
          });
          break;
        }
      }
    } finally {
      check.close();
    }
  }
  await lookAtContents(contents, fps);
  return issues;
}
