import { normalizeScene, type SceneConfigV2Input } from "../scene/schema.js";
import type { Problem, Rules } from "./contract.js";
import { rulesSchema } from "./schema.js";

export function problem(
  code: Problem["code"],
  field: string,
  expected: unknown,
  actual: unknown,
  next = "Correct the scene or ask the creator to revise this requirement.",
): Problem {
  return { code, field, expected, actual, next };
}

/** Structural constraints only. Visibility and encoded media require separate checks. */
export function validateProjectScene(scene: SceneConfigV2Input, rules: Rules): Problem[] {
  rulesSchema.parse(rules);
  const n = normalizeScene(scene),
    out = rules.output,
    errors: Problem[] = [];
  function compare(field: string, expected: unknown, actual: unknown, code: Problem["code"] = "FORMAT_CONFLICT") {
    if (expected !== actual) errors.push(problem(code, field, expected, actual));
  }
  for (const items of [n.shots, n.overlays]) {
    if (new Set(items.map((x) => x.id)).size !== items.length)
      errors.push(problem("DUPLICATE", "id", "unique", "duplicate"));
  }
  compare("output.width", out.width, n.resolution.width);
  compare("output.height", out.height, n.resolution.height);
  if (out.safeZone) compare("output.safeZone", out.safeZone, n.safeZone);
  if (rules.deviceId)
    for (const shot of n.shots) for (const d of shot.devices) compare(shot.id + ".device", rules.deviceId, d.deviceId);
  if (rules.deviceId) compare("deviceId", rules.deviceId, n.deviceId);
  if (out.kind === "mp4") {
    compare("output.fps", out.fps, n.fps);
    const { exactFrames, maxFrames } = out.timing;
    if (exactFrames !== undefined)
      compare("output.timing.exactFrames", exactFrames, n.outputTotalFrames, "DURATION_CONFLICT");
    if (maxFrames !== undefined && n.outputTotalFrames > maxFrames)
      errors.push(problem("DURATION_CONFLICT", "output.timing.maxFrames", maxFrames, n.outputTotalFrames));
  } else if (out.frame >= n.outputTotalFrames)
    errors.push(problem("TIMING_CONFLICT", "output.frame", n.outputTotalFrames - 1, out.frame));
  if (rules.cta) {
    const cta = n.overlays.find((o) => o.id === rules.cta!.overlayId);
    compare("cta.text", rules.cta.text, cta?.text ?? null, "CTA_CHANGED");
    if (cta && (cta.opacity === 0 || cta.endSec <= cta.startSec))
      errors.push(problem("UI_HIDDEN", "cta", "visible", cta.id));
  }
  for (const w of rules.windows ?? []) {
    const s = n.shots.find((x) => x.id === w.shotId);
    compare(w.shotId + ".start", w.start, s?.outputStartFrame ?? null, "TIMING_CONFLICT");
    if (s) compare(w.shotId + ".endExclusive", w.endExclusive, s.outputStartFrame + s.frameCount, "TIMING_CONFLICT");
  }
  for (const m of rules.moments ?? []) {
    const i = n.shots.findIndex((s) => s.id === m.shotId),
      shot = n.shots[i],
      clip = shot?.screenSegment;
    const sources = n.recordings
      .filter((r) => r.path === clip?.path)
      .flatMap((r) => r.moments.filter((v) => v.id === m.momentId));
    const source = sources[0],
      field = m.shotId + "." + m.momentId;
    if (!shot || !clip || !source || sources.length !== 1) {
      errors.push(problem("TIMING_CONFLICT", field, "one matching source moment", sources.length));
      continue;
    }
    if (shot.transitionIn.overlapFrames || n.shots[i + 1]?.transitionIn.overlapFrames || clip.playbackRate <= 0) {
      errors.push(problem("UNSUPPORTED", field, "cut and positive fixed rate", "ambiguous mapping"));
      continue;
    }
    const start = shot.outputStartFrame,
      end = start + shot.frameCount;
    const at = (sec: number) =>
      start + Math.ceil(((clip.playAtSec ?? 0) + (sec - clip.startSec) / clip.playbackRate) * n.fps - 1e-6);
    const first = at(Math.max(source.startSec, clip.startSec));
    const limit = Math.min(source.endSec ?? Infinity, clip.endSec ?? Infinity);
    // Open-ended clips run to the shot boundary. Review checks the actual source.
    const last = Math.min(end, at(limit));
    const label = n.overlays.find((o) => o.id === m.labelId);
    if (m.labelId && (!label || (label.shotId && label.shotId !== shot.id) || label.opacity === 0)) {
      errors.push(problem("UI_HIDDEN", field, m.labelId, "missing or hidden"));
      continue;
    }
    const from = label ? Math.ceil(label.startSec * n.fps - 1e-6) : first;
    const until = label ? Math.ceil(label.endSec * n.fps - 1e-6) : last;
    if (from < first || until > end || Math.min(last, until) - from < m.minVisibleFrames)
      errors.push(problem("TIMING_CONFLICT", field, { first, last, min: m.minVisibleFrames }, { from, until }));
  }
  return errors;
}
