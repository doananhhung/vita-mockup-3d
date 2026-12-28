import { resolveRuntimeConfig, type RuntimeConfig } from "../config.js";
import { createLayerClips, prepareDeviceClip, type LayerClip } from "../media/screen.js";
import type { ResolvedDeviceLayer } from "../scene/schema.js";
import { normalizeScene } from "../scene/schema.js";
import type { AnySceneConfigInput } from "../scene/schema.js";
import type { Popout } from "../sequence/schema.js";
import {
  placePopout,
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
  const runtime = resolveRuntimeConfig(options);
  const { timeline } = await applyActions(normalizeScene(scene));
  const shot = timeline.shots[0]!;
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
    const clip = await prepareDeviceClip(prepare, device, model.meta, shot.frameCount, 'shot "' + shot.id + '"');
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
