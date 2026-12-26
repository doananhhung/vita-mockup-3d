/**
 * The same ad in another frame shape. Copy, recording, moments, order and times stay; only where things stand
 * and how big they are is worked out again. Each shot gets several layouts, and the one the critique has the
 * least against is kept.
 */
import { createOverlayMeasurer } from "../render/overlay.js";
import { applyActions, projectSceneCheckpoints } from "../render/renderer.js";
import { computeReferenceScale, resolveFramingViewport } from "../scene/presets.js";
import { normalizeScene, type NormalizedTimeline, type ResolvedOverlay, type SafeZonePresetId, type SceneConfigV2Input } from "../scene/schema.js";
import { approveScene, compareWithApproval, type ApprovalChange } from "./approved.js";
import { critiqueScene, type CritiqueIssue } from "./critique.js";

export interface ReformatOptions {
  scene: SceneConfigV2Input;
  resolution: { width: number; height: number };
  /** Default: the one of the scene when the shape stays tall, else "none". */
  safeZone?: SafeZonePresetId;
}

export interface ReformatResult {
  ok: boolean;
  scene: SceneConfigV2Input;
  /** The layouts tried for each shot, with the errors and warnings that the given scene does not have, and the one that was kept. */
  shots: Array<{ shotId: string; layout: string; tried: Array<{ layout: string; errors: number; warnings: number }> }>;
  issues: CritiqueIssue[];
  /** Changes other than the frame, camera and text placement. Always empty for `ok`. */
  unexpected: ApprovalChange[];
}

type Shot = SceneConfigV2Input["shots"][number];
type Overlay = NonNullable<SceneConfigV2Input["overlays"]>[number];
type Vec3 = [number, number, number];
interface Box { left: number; top: number; right: number; bottom: number }
interface Size { width: number; height: number }

/** Lengths in the layout are shares of the height of the frame, so that a phone keeps its proportions. */
interface Layout {
  name: string;
  /** Where the block of texts goes: its middle across, its room, and which edge it is held by. */
  text: { centerX: number; width: number; top: number; bottom: number; hold: "top" | "middle" | "bottom" };
  /** Height of the phone and its middle across; its place down follows from the text, or is given. */
  phone?: { height: number; centerX: number; beside: "text" | "centre" };
}

const MARGIN = 0.055;
const GAP = 0.035;

const joined = (boxes: Box[]): Box => ({
  left: Math.min(...boxes.map((b) => b.left)), top: Math.min(...boxes.map((b) => b.top)),
  right: Math.max(...boxes.map((b) => b.right)), bottom: Math.max(...boxes.map((b) => b.bottom)),
});
const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(Math.max(low, high), value));

/** Where every overlay rests, in shares of the frame height. */
async function overlayBoxes(timeline: NormalizedTimeline): Promise<Array<Box | undefined>> {
  const { resolution: { width, height }, overlays, safeZone } = timeline;
  const measurer = await createOverlayMeasurer({ width, height, overlays, layoutSafeZone: safeZone });
  return overlays.map((overlay) => {
    const rect = measurer.measureAtTime(restSec(overlay)).find((placement) => placement.overlay === overlay)?.rect;
    return rect && { left: rect.x / height, top: rect.y / height, right: (rect.x + rect.width) / height, bottom: (rect.y + rect.height) / height };
  });
}

const restSec = (overlay: ResolvedOverlay) => Math.min(Math.max(overlay.startSec + overlay.enterDurationSec, (overlay.startSec + overlay.endSec) / 2), overlay.endSec - 1e-3);

/** Where the phones of each shot rest, in shares of the frame height. */
async function phoneBoxes(timeline: NormalizedTimeline): Promise<Map<string, Box>> {
  const boxes = new Map<string, Box[]>();
  const { height } = timeline.resolution;
  const latest = new Map<string, number>();
  const checkpoints = (await projectSceneCheckpoints(timeline)).filter((checkpoint) => checkpoint.deviceLayerId && checkpoint.deviceBbox.height > 0);
  for (const { shotId, timeSec } of checkpoints) latest.set(shotId, Math.max(latest.get(shotId) ?? 0, timeSec));
  for (const { shotId, timeSec, deviceBbox: { x, y, width, height: h } } of checkpoints) {
    if (timeSec !== latest.get(shotId)) continue;
    boxes.set(shotId, [...(boxes.get(shotId) ?? []), { left: x / height, top: y / height, right: (x + width) / height, bottom: (y + h) / height }]);
  }
  return new Map([...boxes].map(([shotId, list]) => [shotId, joined(list)]));
}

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

const moveShot = (shot: Shot, scale: number, shift: [number, number], from: Size, to: Size): Shot =>
  shot.devices ? { ...shot, devices: shot.devices.map((device) => movePhone(device, scale, shift, from, to)) } : movePhone(shot, scale, shift, from, to);

/** The layouts worth trying for a shot, the most usual first. */
function layoutsFor(kind: "graphic" | "phone" | "phone and text" | "close-up", aspect: number, phone: Box | undefined, textBelow: boolean): Layout[] {
  const inner = 1 - 2 * MARGIN;
  const across = { centerX: aspect / 2, width: aspect * 0.86 };
  const whole = { ...across, top: MARGIN, bottom: 1 - MARGIN };
  if (kind === "graphic") return [{ name: "centred", text: { ...whole, hold: "middle" } }];
  const left = { centerX: aspect * 0.27, width: aspect * 0.45, top: MARGIN, bottom: 1 - MARGIN, hold: "middle" as const };
  if (kind === "close-up") {
    const layouts: Layout[] = [{ name: "text above", text: { ...whole, hold: "top" } }, { name: "text below", text: { ...whole, hold: "bottom" } }];
    return aspect >= 1.2 ? [{ name: "text at the left", text: left }, ...layouts] : textBelow ? layouts.reverse() : layouts;
  }
  const height = phone ? phone.bottom - phone.top : 0.7;
  if (kind === "phone") return [1, 0.88, 0.76].map((share) => ({ name: `phone ${Math.round(height * share * 100)}%`, text: { ...whole, hold: "top" }, phone: { height: height * share, centerX: aspect / 2, beside: "centre" } }));
  const beside = [0.9, 0.8, 1.05, 0.7].map((share): Layout => ({ name: `text left, phone ${share * 100}%`, text: left, phone: { height: share, centerX: aspect * 0.74, beside: "centre" } }));
  if (aspect >= 1.2) return beside;
  // A height of 0 stands for "what is left beside the text"; the phone may also run out of the frame.
  const stacked = [1, 1.25, 1.5].map((share): Layout => ({ name: `text ${textBelow ? "below" : "above"}, phone ${share === 1 ? "whole" : `cut to ${Math.round(100 / share)}%`}`, text: { ...whole, bottom: MARGIN + inner, hold: textBelow ? "bottom" : "top" }, phone: { height: -share, centerX: aspect / 2, beside: "text" } }));
  return aspect >= 0.9 ? [...stacked, ...beside.slice(0, 2)] : stacked;
}

interface ShotParts { shot: Shot; index: number; phone?: Box; texts: number[]; cards: number[] }

/** Which overlays belong to a shot: those named for it, and those that are on mostly during it. */
function partsOf(scene: SceneConfigV2Input, timeline: NormalizedTimeline, phones: Map<string, Box>, boxes: Array<Box | undefined>): ShotParts[] {
  const owner = timeline.overlays.map((overlay) => {
    const shared = timeline.shots.map((shot) => {
      const from = shot.outputStartFrame / timeline.fps;
      return Math.min(overlay.endSec, from + shot.frameCount / timeline.fps) - Math.max(overlay.startSec, from);
    });
    return shared.indexOf(Math.max(...shared));
  });
  return scene.shots.map((shot, index) => {
    const phone = phones.get(shot.id);
    const own = owner.flatMap((shotIndex, i) => (shotIndex === index && boxes[i] ? [i] : []));
    // A card lies on the phone on purpose and moves with it. In a close-up the phone is everywhere.
    const isCard = (i: number) => Boolean(phone) && !shot.action && timeline.overlays[i]!.allowScreenOverlap;
    return { shot, index, ...(phone ? { phone } : {}), texts: own.filter((i) => !isCard(i)), cards: own.filter(isCard) };
  });
}

/** Sets the size of an overlay by its resolved values, so that a default of the old shape cannot change it. */
function resize(overlay: Overlay, resolved: ResolvedOverlay, factor: number, maxWidth: number, frame: Size): Overlay {
  const widthOf = (resolved.maxWidthRatio ?? 0.86) as number;
  return {
    ...overlay,
    ...(overlay.kind === "logo" ? {} : { fontSizePx: Math.round(resolved.fontSizePx * factor * 10) / 10 }),
    ...(resolved.maxHeightPx !== undefined ? { maxHeightPx: resolved.maxHeightPx * factor } : {}),
    ...(overlay.kind === "logo" && overlay.maxWidthRatio === undefined ? {} : { maxWidthRatio: clamp(Math.min(widthOf * factor, maxWidth / (frame.width / frame.height)), 0.1, 0.95) }),
  };
}

const place = (overlay: Overlay, x: number, y: number, aspect: number): Overlay => ({ ...overlay, anchor: { xRatio: x / aspect, yRatio: y }, offsetXPx: 0, offsetYPx: 0 });

/**
 * Lays the texts of one shot out in the new frame. Their order and gaps stay; a text that takes more lines
 * pushes the next one on, and only a block that does not fit becomes smaller.
 */
async function layTexts(input: { overlays: Overlay[]; before: NormalizedTimeline; old: Array<Box | undefined>; parts: ShotParts; layout: Layout; scene: (overlays: Overlay[]) => SceneConfigV2Input; from: Size; to: Size }): Promise<Box | undefined> {
  const { overlays, before, old, parts, layout, from, to } = input;
  if (parts.texts.length === 0) return undefined;
  const aspect = to.width / to.height;
  const { text: room } = layout;
  // Of frame heights: the same size in pixels is another share of the new height.
  const unit = (from.height / computeReferenceScale(from.width, from.height)) / (to.height / computeReferenceScale(to.width, to.height));
  const order = [...parts.texts].sort((a, b) => old[a]!.top - old[b]!.top);
  const block = joined(order.map((i) => old[i]!));
  const centre = from.width / from.height / 2;
  let factor = 1;
  let result: Box | undefined;
  for (let round = 0; round < 3; round++) {
    for (const i of order) {
      const box = old[i]!;
      const sideways = layout.phone?.beside === "centre" ? 0 : ((box.left + box.right) / 2 - centre) * unit;
      overlays[i] = place(resize(input.overlays[i]!, before.overlays[i]!, factor, room.width, to), room.centerX + sideways, 0.5, aspect);
    }
    const sizes = await overlayBoxes(normalizeScene(input.scene(overlays)));
    const tops: number[] = [];
    for (const [at, i] of order.entries()) {
      let top = (old[i]!.top - block.top) * unit * factor;
      for (const [earlier, j] of order.slice(0, at).entries()) {
        const together = before.overlays[i]!.startSec < before.overlays[j]!.endSec && before.overlays[j]!.startSec < before.overlays[i]!.endSec;
        if (together) top = Math.max(top, tops[earlier]! + (sizes[j]!.bottom - sizes[j]!.top) + Math.max(0, Math.min(0.06, (old[i]!.top - old[j]!.bottom) * unit * factor)));
      }
      tops[at] = top;
    }
    const total = Math.max(...order.map((i, at) => tops[at]! + sizes[i]!.bottom - sizes[i]!.top));
    const space = room.bottom - room.top;
    const oldMiddle = (block.top + block.bottom) / 2;
    const start = room.hold === "top" ? room.top : room.hold === "bottom" ? room.bottom - total
      : clamp((parts.phone ? 0.5 : oldMiddle) - total / 2, room.top, room.bottom - total);
    const placed = order.map((i, at): Box => {
      const { left, right, top, bottom } = sizes[i]!;
      const half = (right - left) / 2;
      const x = clamp((left + right) / 2, half + 0.03, aspect - half - 0.03);
      const y = start + tops[at]! + (bottom - top) / 2;
      overlays[i] = place(overlays[i]!, x, y, aspect);
      return { left: x - half, right: x + half, top: y - (bottom - top) / 2, bottom: y + (bottom - top) / 2 };
    });
    result = joined(placed);
    const limit = layout.phone?.beside === "text" ? space * 0.42 : space;
    if (total <= limit || factor <= 0.55) break;
    factor = Math.max(0.55, factor * (limit / total) * 0.98);
  }
  return result;
}

/** Reformats a scene. Throws when the scene has another schema version. */
export async function reformatScene({ scene, resolution, safeZone }: ReformatOptions): Promise<ReformatResult> {
  if (scene.schemaVersion !== "2.0") throw new Error('Only scenes with schemaVersion "2.0" can be reformatted.');
  const from = scene.resolution ?? { width: 1080, height: 1920 };
  const to = resolution;
  const aspect = to.width / to.height;
  const { timeline: before } = await applyActions(normalizeScene(scene));
  const [old, phones] = await Promise.all([overlayBoxes(before), phoneBoxes(before)]);
  const shell: SceneConfigV2Input = { ...structuredClone(scene), resolution: { ...to }, safeZone: safeZone ?? (aspect < 0.6 ? before.safeZone : "none") };
  const all = partsOf(scene, before, phones, old);
  const choices = all.map(({ shot, phone, texts }): Layout[] => {
    if (!phone) return layoutsFor("graphic", aspect, undefined, false);
    const below = texts.length > 0 && Math.min(...texts.map((i) => old[i]!.top)) > (phone.top + phone.bottom) / 2;
    if (shot.action) return layoutsFor("close-up", aspect, phone, below);
    return layoutsFor(texts.length > 0 ? "phone and text" : "phone", aspect, phone, below);
  });

  /** The scene with one layout for each shot. */
  const build = async (picked: Layout[]): Promise<SceneConfigV2Input> => {
    const next = structuredClone(shell);
    const overlays = next.overlays ?? [];
    const withOverlays = (list: Overlay[]) => ({ ...next, overlays: list });
    const wanted = new Map<number, Box>();
    for (const parts of all) {
      const layout = picked[parts.index]!;
      const text = await layTexts({ overlays, before, old, parts, layout, scene: withOverlays, from, to });
      if (!parts.phone || !layout.phone || parts.shot.action) continue;
      const proportion = (parts.phone.right - parts.phone.left) / (parts.phone.bottom - parts.phone.top);
      const above = layout.text.hold === "bottom";
      const edge = text ? (above ? text.top - GAP : text.bottom + GAP) : MARGIN;
      const rest = above ? edge - 0.03 : 1 - 0.03 - edge;
      const widest = (layout.phone.beside === "centre" && parts.texts.length > 0 ? aspect * 0.5 : aspect * 0.94) / proportion;
      const height = Math.min(widest, layout.phone.height < 0 ? rest * -layout.phone.height : layout.phone.height);
      const middle = layout.phone.beside === "centre" ? (parts.texts.length > 0 ? 0.5 : 0.5 + ((parts.phone.top + parts.phone.bottom) / 2 - 0.5)) : above ? edge - height / 2 : edge + height / 2;
      const centerX = layout.phone.centerX + (parts.texts.length > 0 ? 0 : (parts.phone.left + parts.phone.right) / 2 - from.width / from.height / 2);
      wanted.set(parts.index, { left: centerX - (height * proportion) / 2, right: centerX + (height * proportion) / 2, top: middle - height / 2, bottom: middle + height / 2 });
    }
    // Some camera moves have a size of their own, so the phone is measured and set right once more.
    for (let round = 0; round < 2; round++) {
      const found = round === 0 ? phones : await phoneBoxes((await applyActions(normalizeScene(next))).timeline);
      const [oldFrame, newFrame] = [round === 0 ? from : to, to];
      for (const [index, want] of wanted) {
        const now = found.get(scene.shots[index]!.id);
        // A phone that is cut by the frame shows only a part of its size.
        const cut = (box: Box, frame: Size) => box.top <= 0.002 || box.bottom >= 0.998 || box.left <= 0.002 || box.right >= frame.width / frame.height - 0.002;
        if (!now || (round === 1 && (cut(now, newFrame) || cut(want, newFrame)))) continue;
        const scale = (want.bottom - want.top) / (now.bottom - now.top);
        const [halfOld, halfNew] = [oldFrame.width / oldFrame.height / 2, aspect / 2];
        const shift: [number, number] = [
          (want.left + want.right) / 2 - halfNew - ((now.left + now.right) / 2 - halfOld) * scale,
          (want.top + want.bottom) / 2 - 0.5 - ((now.top + now.bottom) / 2 - 0.5) * scale,
        ];
        next.shots[index] = moveShot(next.shots[index]!, scale, shift, oldFrame, newFrame);
      }
    }
    for (const { index, phone, cards } of all) {
      const want = wanted.get(index);
      if (!phone || !want) continue;
      const scale = (want.bottom - want.top) / (phone.bottom - phone.top);
      const unit = (from.height / computeReferenceScale(from.width, from.height)) / (to.height / computeReferenceScale(to.width, to.height));
      for (const i of cards) {
        const box = old[i]!;
        const half = { x: ((box.right - box.left) / 2) * scale, y: ((box.bottom - box.top) / 2) * scale };
        const x = (want.left + want.right) / 2 + ((box.left + box.right) / 2 - (phone.left + phone.right) / 2) * scale;
        const y = (want.top + want.bottom) / 2 + ((box.top + box.bottom) / 2 - (phone.top + phone.bottom) / 2) * scale;
        const sized = resize(overlays[i]!, before.overlays[i]!, scale / unit, aspect, to);
        overlays[i] = place({ ...sized, maxWidthRatio: clamp((2 * half.x) / aspect + 0.01, 0.1, 0.95) }, clamp(x, half.x + 0.02, aspect - half.x - 0.02), clamp(y, half.y + 0.02, 1 - half.y - 0.02), aspect);
      }
    }
    return withOverlays(overlays);
  };

  // What was already so in the approved shape is not the fault of a layout.
  const nameOf = (issue: CritiqueIssue) => [issue.code, issue.shotId, issue.overlayId].join("|");
  const known = new Set((await critiqueScene({ scene })).issues.map(nameOf));
  const scores = all.map((): Array<{ layout: string; errors: number; warnings: number }> => []);
  for (let round = 0; round < Math.max(...choices.map((list) => list.length)); round++) {
    const report = await critiqueScene({ scene: await build(choices.map((list) => list[Math.min(round, list.length - 1)]!)) });
    for (const { index, shot } of all) {
      const layout = choices[index]![round];
      if (!layout) continue;
      const names = new Set([...all[index]!.texts, ...all[index]!.cards].map((i) => before.overlays[i]!.id));
      const own = report.issues.filter((issue) => !known.has(nameOf(issue))).filter((issue) => issue.shotId === shot.id || (issue.overlayId !== undefined && names.has(issue.overlayId)));
      const errors = own.filter((issue) => issue.severity === "error").length;
      scores[index]!.push({ layout: layout.name, errors, warnings: own.length - errors });
    }
    // Nothing is gained by trying more once no shot has anything against it.
    if (scores.every((tried) => tried.some(({ errors, warnings }) => errors + warnings === 0))) break;
  }
  const best = scores.map((tried) => tried.reduce((good, one, i) => (one.errors * 100 + one.warnings < tried[good]!.errors * 100 + tried[good]!.warnings ? i : good), 0));
  const done = await build(best.map((at, index) => choices[index]![at]!));
  const [critique, comparison] = [await critiqueScene({ scene: done }), await compareWithApproval(await approveScene(scene), done, ["format", "camera", "text_style"])];
  return {
    ok: critique.ok && comparison.ok, scene: done,
    shots: all.map(({ shot }, index) => ({ shotId: shot.id, layout: choices[index]![best[index]!]!.name, tried: scores[index]! })),
    issues: critique.issues, unexpected: comparison.notAllowed,
  };
}
