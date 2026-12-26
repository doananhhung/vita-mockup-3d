import { directAd } from "../director/direct.js";
import { approveScene, compareWithApproval } from "../director/approved.js";
import { normalizeScene, type SceneConfigV2Input as Scene } from "../scene/schema.js";
import type { Rules, Request, Problem } from "./contract.js";
import { problem } from "./validate.js";
import { isDeepStrictEqual as same } from "node:util";

export class Refusal extends Error {
  constructor(
    public problems: Problem[],
    public status: "blocked" | "needs_input" | "failed" = "blocked",
  ) {
    super(problems[0]?.code);
  }
}
export function deny(code: Problem["code"], field: string, expected: unknown, actual: unknown): never {
  throw new Refusal([problem(code, field, expected, actual)], code === "ASSET_MISSING" ? "needs_input" : "blocked");
}

/** Only retime a simple intro, device demonstrations and an end card. Never modify a supplied scene. */
export async function fromBrief(brief: Parameters<typeof directAd>[0]["brief"], rules: Rules) {
  const { scene } = await directAd({ brief, search: false });
  const out = rules.output;
  scene.resolution = { width: out.width, height: out.height };
  if (out.safeZone) scene.safeZone = out.safeZone;
  if (out.kind !== "mp4" || rules.windows?.length || !rules.moments?.length) return scene;
  const n = normalizeScene(scene),
    f = n.fps;
  const target = out.timing.exactFrames ?? Math.min(out.timing.maxFrames, n.outputTotalFrames);
  const [first, ...middle] = scene.shots,
    end = middle.pop();
  if (
    first?.kind !== "graphic" ||
    !end ||
    end.id !== "endcard" ||
    !middle.length ||
    n.shots.some((s) => s.transitionIn.overlapFrames)
  )
    return scene;
  const title = scene.overlays?.find((o) => o.shotId === first.id)?.text;
  if (!title) return scene;
  const intro = Math.max(Math.ceil((title.trim().split(/\s+/).length * f) / 4), Math.round(1.7 * f));
  const tail = Math.round(2.5 * f),
    free = target - intro - tail;
  if (free < middle.length) return scene;
  let cursor = intro;
  const edits: Array<() => void> = [];
  for (const [i, s] of middle.entries()) {
    const rule = rules.moments.find((m) => m.shotId === s.id);
    const m = brief.recording.moments?.find((x) => x.id === rule?.momentId);
    const label = scene.overlays?.find((o) => o.id === rule?.labelId);
    const c = s.screenSegment,
      length = Math.floor(free / middle.length) + Number(i < free % middle.length);
    if (!rule || !m || !c || !label || m.startSec < (c.startSec ?? 0)) return scene;
    const at = (t: number) =>
      Math.ceil(((c.playAtSec ?? 0) + (t - (c.startSec ?? 0)) / (c.playbackRate ?? 1)) * f - 1e-6);
    const delay = at(m.startSec),
      start = cursor;
    if ((c.endSec != null && length < at(c.endSec)) || length - delay < rule.minVisibleFrames) return scene;
    edits.push(() => {
      s.durationSec = length / f;
      label.startSec = (start + delay) / f;
      label.endSec = (start + length) / f;
    });
    cursor += length;
  }
  first.durationSec = intro / f;
  for (const k of end.motion?.keyframes ?? []) k.timeSec = Math.round((k.timeSec * tail) / end.durationSec) / f;
  end.durationSec = tail / f;
  edits.forEach((apply) => apply());
  return scene;
}

export function edit(parent: Scene, previous: Rules, q: Extract<Request, { action: "derive" }>) {
  let scene = structuredClone(parent);
  const rules = q.rules ?? previous,
    touched = new Set<string>();
  for (const change of q.changes) {
    if (change.op === "scene") {
      if (q.changes.length !== 1) deny("CONFLICT", "changes", "one whole scene", q.changes.length);
      scene = structuredClone(change.value);
      continue;
    }
    const key = change.op === "copy" ? "copy/" + change.overlayId : "shot/" + change.shotId;
    if (touched.has(key)) deny("DUPLICATE", "changes", "unique target", key);
    touched.add(key);
    if (change.op === "copy") {
      const o = scene.overlays?.find((x) => x.id === change.overlayId);
      if (!o) deny("INVALID_INPUT", "overlayId", "existing", change.overlayId);
      o.text = change.text;
    } else {
      const i = scene.shots.findIndex((x) => x.id === change.shotId);
      if (i < 0 || change.value.id !== change.shotId) deny("INVALID_INPUT", "shotId", "matching", change.shotId);
      scene.shots[i] = change.value;
    }
  }
  const allowed = structuredClone(previous);
  if (allowed.cta && rules.cta && q.allow.some((a) => a === "copy" || a === "copy@" + allowed.cta!.overlayId))
    allowed.cta.text = rules.cta.text;
  if (q.allow.includes("format")) {
    Object.assign(allowed.output, { width: rules.output.width, height: rules.output.height });
    if (rules.output.safeZone) allowed.output.safeZone = rules.output.safeZone;
  }
  if (q.allow.includes("timing") && allowed.output.kind === "mp4" && rules.output.kind === "mp4")
    allowed.output.timing = rules.output.timing;
  if (!same(allowed, rules)) deny("CHANGE_DENIED", "rules", allowed, rules);
  return { scene, rules };
}
export async function enforce(parent: Scene, scene: Scene, allow: Extract<Request, { action: "derive" }>["allow"]) {
  const report = await compareWithApproval(await approveScene(parent), scene, allow);
  if (!report.ok)
    deny(
      "CHANGE_DENIED",
      "changes",
      allow,
      report.notAllowed.map((c) => c.path),
    );
  return report.changedParts;
}
